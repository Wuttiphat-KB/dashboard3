import { NextResponse, type NextRequest } from 'next/server';
import { SESSION_COOKIE, verifyToken } from './auth';
import type { VerifiedSession } from './auth';
import type { MongoClient } from 'mongodb';
import { loadStations } from './stationRepository';
import { canViewStation } from './stationAccess';
import { sessionStillValid } from './users';
import { canOperate, isAccountRole } from './roles';

/**
 * Verified session for an API request. Besides the signature/expiry check the
 * user record is re-read (cached 30 s), so disabling a user, changing their
 * role, or deleting them logs them out of every API within ~30 s.
 */
export async function getRequestSession(req: NextRequest): Promise<VerifiedSession | null> {
  const session = await verifyToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session) return null;
  try {
    return (await sessionStillValid(session)) ? session : null;
  } catch (err: any) {
    console.error('[auth] user re-validation failed:', err?.message || err);
    return null;   // fail closed if the user store is unreachable
  }
}

/**
 * null means unrestricted; an empty list must still restrict queries.
 * admin and cs see every station (customer scoping was removed 2026-12-17);
 * anything else falls through to canViewStation, which allows nothing.
 */
export async function visibleStationIds(session: VerifiedSession, client: MongoClient): Promise<string[] | null> {
  if (isAccountRole(session.role)) return null;
  return (await loadStations(client)).filter(station => canViewStation(session, station)).map(station => station.id);
}

/** Admin-only gate for mutation endpoints (checked here as well as in the proxy). */
export async function requireAdmin(req: NextRequest): Promise<NextResponse | null> {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session.role !== 'admin') return NextResponse.json({ error: 'Admins only' }, { status: 403 });
  return null;
}

/**
 * Gate for on-site action buttons (admin + cs): acknowledge alerts / meter findings,
 * ZeroTier connect, Vector relay reset. The proxy lets cs through only for the routes
 * in lib/roles OPERATOR_APIS, so a new operator route must be added there too.
 */
export async function requireOperator(req: NextRequest): Promise<NextResponse | null> {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!canOperate(session.role)) return NextResponse.json({ error: 'Not allowed for this account' }, { status: 403 });
  return null;
}
