import { NextRequest, NextResponse } from 'next/server';
import { getMongoClient } from '@/lib/mongoClient';
import { getRequestSession, visibleStationIds } from '@/lib/authorization';
import { LogvectorInputError, listLogStations, listPrestart, listSessions, logvectorDb, resolveStationNames } from '@/lib/logvector';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/logvector/sessions?stationId=X&from=ISO&to=ISO&limit=200 — the station's vSECC charging sessions
 * (`_logvector_sessions`) and pre-start pcaps (`_logvector_pcap_prestart`). Logged-in users only; customers only
 * their own stations. Read-only. See lib/logvector.ts.
 */
export async function GET(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const sp = req.nextUrl.searchParams;
  const stationId = sp.get('stationId') ?? '';
  try {
    const client = await getMongoClient();
    const allowed = await visibleStationIds(session, client);
    if (allowed !== null && !allowed.includes(stationId)) return NextResponse.json({ error: 'Station not found' }, { status: 404 });
    // The cabinet's STATION (Session Log tab) may be the dashboard id, the station name or the OCPP name.
    const { aliases, keys } = await resolveStationNames(client, stationId);
    const db = await logvectorDb();
    const q = { stationId, aliases, from: sp.get('from'), to: sp.get('to'), limit: sp.get('limit') };
    const [sessions, prestart] = await Promise.all([listSessions(db, q), listPrestart(db, { ...q, limit: '100' })]);
    // Nothing for this station: say which names the log does have (admins see all, customers none of others').
    const logStations = sessions.length === 0 && allowed === null ? await listLogStations(db) : undefined;
    return NextResponse.json({
      generatedAt: new Date().toISOString(), sessions, prestart, matchedNames: keys,
      ...(logStations ? { logStations } : {}),
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e) {
    if (e instanceof LogvectorInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error('[logvector] sessions', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: e instanceof Error ? e.message : 'internal' }, { status: 500 });
  }
}
