import { NextRequest, NextResponse } from 'next/server';
import { getMongoClient } from '@/lib/mongoClient';
import { getRequestSession, visibleStationIds } from '@/lib/authorization';
import { LogvectorInputError, listSessions, logvectorDb, resolveStationNames } from '@/lib/logvector';
import { v2gSummaries } from '@/lib/v2gPcapStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/logvector/v2g?stationId=X&from=ISO&to=ISO&limit=200 — V2G summary (from the pcap) of each of the
 * station's vSECC sessions, keyed by session id: { summaries: { [id]: V2gSummary | { error } }, pending }.
 * Same sessions and access rules as /api/logvector/sessions. New pcaps are parsed on request (≤ 20 per call,
 * stored in Station._v2g_pcap_summary); `pending` > 0 means call again. See lib/v2gPcap.ts.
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
    const { aliases } = await resolveStationNames(client, stationId);
    const db = await logvectorDb();
    const sessions = await listSessions(db, { stationId, aliases, from: sp.get('from'), to: sp.get('to'), limit: sp.get('limit') });
    const { summaries, pending } = await v2gSummaries(db, sessions.map(s => ({
      id: String(s.id), stationId: typeof s.stationId === 'string' ? s.stationId : undefined, startAt: s.startAt,
      pcap: s.pcap as { available?: boolean; sha256?: string | null } | undefined,
    })));
    return NextResponse.json({ generatedAt: new Date().toISOString(), summaries, pending },
      { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e) {
    if (e instanceof LogvectorInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error('[logvector] v2g', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: e instanceof Error ? e.message : 'internal' }, { status: 500 });
  }
}
