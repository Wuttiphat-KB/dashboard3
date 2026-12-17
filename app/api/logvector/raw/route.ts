import { NextRequest, NextResponse } from 'next/server';
import { getMongoClient } from '@/lib/mongoClient';
import { getRequestSession, visibleStationIds } from '@/lib/authorization';
import { LogvectorInputError, checkStationId, listRawDocs, logCollectionSummary, logvectorDb, resolveStationNames } from '@/lib/logvector';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Raw view of every `Station._logvector_*` collection for one station (read-only).
 *   GET /api/logvector/raw?stationId=X              → { matchedNames, collections: [{ name, total, matched, lastAt }] }
 *   GET /api/logvector/raw?stationId=X&coll=NAME    → { coll, docs: [{ t, doc }] } newest first (limit ≤ 300, default 50)
 * Station match / time rules: lib/logvector.ts (stationFilter, docTime). Logged-in users only; customers only their stations.
 */
export async function GET(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const sp = req.nextUrl.searchParams;
  try {
    const stationId = checkStationId(sp.get('stationId') ?? '');
    const client = await getMongoClient();
    const allowed = await visibleStationIds(session, client);
    if (allowed !== null && !allowed.includes(stationId)) return NextResponse.json({ error: 'Station not found' }, { status: 404 });
    const { keys } = await resolveStationNames(client, stationId);
    const db = await logvectorDb();
    const coll = sp.get('coll');
    const headers = { 'Cache-Control': 'private, no-store' };
    if (coll) {
      const docs = await listRawDocs(db, coll, keys, sp.get('limit'));
      return NextResponse.json({ generatedAt: new Date().toISOString(), coll, matchedNames: keys, docs }, { headers });
    }
    const collections = await logCollectionSummary(db, keys);
    return NextResponse.json({ generatedAt: new Date().toISOString(), matchedNames: keys, collections }, { headers });
  } catch (e) {
    if (e instanceof LogvectorInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error('[logvector] raw', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: e instanceof Error ? e.message : 'internal' }, { status: 500 });
  }
}
