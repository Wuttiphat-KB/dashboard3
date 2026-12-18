import { NextRequest, NextResponse } from 'next/server';
import { getMongoClient } from '@/lib/mongoClient';
import { getRequestSession, requireOperator, visibleStationIds } from '@/lib/authorization';
import { audit } from '@/lib/audit';
import { cachedResponse } from '@/lib/apiCache';

const STATION_DB = 'Station';
// Unscoped (admin) reads are shared: one Mongo query per TTL however many pages poll.
const ALERTS_TTL_MS = 10_000;
const ALERTS_MAX_STALE_MS = 300_000;
const ALERTS_QUERY_MS = 20_000;

export async function GET(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const url = new URL(req.url);
    const onlyUnack = url.searchParams.get('unack') === '1';
    // ?limit=N (1–200, default 200): the Overview needs only the newest few.
    const limitParam = Number(url.searchParams.get('limit') ?? 200);
    const limit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, Math.round(limitParam))) : 200;

    const client = await getMongoClient();
    const allowedIds = await visibleStationIds(session, client);
    const query = () => client.db(STATION_DB).collection('_alerts')
      .find({ ...(onlyUnack ? { acknowledged: false } : {}), ...(allowedIds === null ? {} : { stationId: { $in: allowedIds } }) })
      .sort({ timestamp: -1 })
      .limit(limit)
      .maxTimeMS(ALERTS_QUERY_MS)
      .toArray();
    if (allowedIds !== null) {
      return NextResponse.json(await query(), { headers: { 'Cache-Control': 'private, no-store' } });
    }
    const { data, state, ageMs } = await cachedResponse(`alerts:${onlyUnack ? 'unack' : 'all'}:${limit}`, ALERTS_TTL_MS, ALERTS_MAX_STALE_MS, query);
    return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store', 'X-Alerts-Cache': `${state};age=${ageMs}ms` } });
  } catch (err: any) {
    console.error('[api/alerts GET] error:', err?.message || err);
    return NextResponse.json({ error: err?.message || 'Unknown error' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const denied = await requireOperator(req);   // admin + cs
  if (denied) return denied;
  try {
    const body = await req.json();
    const ids: string[] = body.ids;
    if (!Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json({ error: 'ids array required' }, { status: 400 });
    }
    const client = await getMongoClient();
    const result = await client.db(STATION_DB).collection('_alerts').updateMany(
      { id: { $in: ids } },
      { $set: { acknowledged: true, acknowledgedAt: new Date() } },
    );
    const actor = await getRequestSession(req);
    void audit(actor, 'alert_ack', { req, target: ids.length === 1 ? ids[0] : `${ids.length} alerts`, details: { ids: ids.slice(0, 50), modified: result.modifiedCount } });
    return NextResponse.json({ matched: result.matchedCount, modified: result.modifiedCount });
  } catch (err: any) {
    console.error('[api/alerts PATCH] error:', err?.message || err);
    return NextResponse.json({ error: err?.message || 'Unknown error' }, { status: 500 });
  }
}
