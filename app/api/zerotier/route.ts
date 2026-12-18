import { NextRequest, NextResponse } from 'next/server';
import { getMongoClient } from '@/lib/mongoClient';
import { getRequestSession, requireOperator, visibleStationIds } from '@/lib/authorization';
import { loadStations } from '@/lib/stationRepository';
import { audit } from '@/lib/audit';
import {
  ZeroTierError,
  isNetworkId,
  withStationNetwork,
  zerotierBusyWithOther,
  zerotierConfigured,
  zerotierIdleState,
  zerotierLive,
  zerotierStatus,
} from '@/lib/zerotier';

/**
 * ZeroTier join status of a station's network, for the pages that reach the cabinet through it
 * (Manager Log, Reset relay vSECC).
 *
 * GET  ?stationId=<id>  → mode (network / ip / none), what the local ZeroTier service says now
 *                         (joined, status, address, routes), the last join attempt recorded by
 *                         lib/zerotier.ts (step, error, times), queue and idle-leave info.
 * POST {stationId}      → join now and wait until connected (same path as the real features:
 *                         leave other station networks, join, self-authorise, wait for the route).
 *                         Admin only, audited (`zerotier_join`).
 */

interface StationLike { id: string; name?: string; zerotierIp?: string; vseccApiUrl?: string }

async function findStation(req: NextRequest, stationId: string) {
  const session = await getRequestSession(req);
  if (!session) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  const client = await getMongoClient();
  const stations = (await loadStations(client)) as StationLike[];
  const st = stations.find(s => s.id === stationId || s.name === stationId);
  const allowed = await visibleStationIds(session, client);
  if (!st || (allowed !== null && !allowed.includes(st.id))) {
    return { error: NextResponse.json({ error: `Station ${stationId} not found` }, { status: 404 }) };
  }
  return { session, st, stations };
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function GET(req: NextRequest) {
  const stationId = new URL(req.url).searchParams.get('stationId') || '';
  if (!stationId) return NextResponse.json({ error: 'stationId required' }, { status: 400 });
  try {
    const found = await findStation(req, stationId);
    if ('error' in found) return found.error;
    const field = String(found.st.zerotierIp || '').trim();
    const headers = { 'Cache-Control': 'private, no-store' };
    if (!isNetworkId(field)) {
      return NextResponse.json({ mode: field ? 'ip' : 'none', address: field || null, configured: zerotierConfigured() }, { headers });
    }
    const nwid = field.toLowerCase();
    let live: Awaited<ReturnType<typeof zerotierLive>> | null = null;
    let liveError: string | null = null;
    try {
      live = await zerotierLive(nwid);
    } catch (err) {
      liveError = errText(err);
    }
    const idle = zerotierIdleState();
    return NextResponse.json({
      mode: 'network',
      networkId: nwid,
      configured: zerotierConfigured(),
      live,
      liveError,
      last: zerotierStatus(nwid),
      busyWithOther: zerotierBusyWithOther(nwid),
      leavesInMs: idle.nwid === nwid ? idle.leavesInMs : null,
      now: Date.now(),
    }, { headers });
  } catch (err) {
    console.error('[api/zerotier GET] error:', errText(err));
    return NextResponse.json({ error: errText(err) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const denied = await requireOperator(req);   // admin + cs
  if (denied) return denied;
  const body = await req.json().catch(() => null) as { stationId?: unknown } | null;
  const stationId = typeof body?.stationId === 'string' ? body.stationId.trim() : '';
  if (!stationId) return NextResponse.json({ error: 'stationId required' }, { status: 400 });
  const found = await findStation(req, stationId);
  if ('error' in found) return found.error;
  const field = String(found.st.zerotierIp || '').trim();
  if (!isNetworkId(field)) {
    return NextResponse.json({ error: 'สถานีนี้ไม่ได้ตั้ง ZeroTier network ID ใน Config' }, { status: 400 });
  }
  const nwid = field.toLowerCase();
  const ids = found.stations.map(s => s.zerotierIp).filter(isNetworkId);
  const started = Date.now();
  try {
    await withStationNetwork(nwid, ids, async () => undefined);
    const last = zerotierStatus(nwid);
    void audit(found.session, 'zerotier_join', { req, target: found.st.id, ok: true, details: { nwid, address: last?.address, ms: Date.now() - started } });
    return NextResponse.json({ ok: true, last, ms: Date.now() - started });
  } catch (err) {
    const status = err instanceof ZeroTierError ? err.status : 502;
    void audit(found.session, 'zerotier_join', { req, target: found.st.id, ok: false, details: { nwid, error: errText(err).slice(0, 300) } });
    return NextResponse.json({ ok: false, error: errText(err), last: zerotierStatus(nwid) }, { status });
  }
}
