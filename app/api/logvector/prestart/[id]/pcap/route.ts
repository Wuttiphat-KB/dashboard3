import { NextRequest, NextResponse } from 'next/server';
import { Readable } from 'node:stream';
import { getMongoClient } from '@/lib/mongoClient';
import { getRequestSession, visibleStationIds } from '@/lib/authorization';
import { LogvectorInputError, logvectorDb, openPcap, stationKeys } from '@/lib/logvector';
import { ocppStationFromHeartbeat } from '@/lib/chargerFaults';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/logvector/prestart/<id>/pcap — download the pcap (GridFS `_logvector_pcap`).
 * 200 file · 404 no such id (or not your station) · 410 no file (JSON { status }: purged | no_pcap | no_packets | …) · 400 bad id.
 * pcap holds the car's MAC address and ISO 15118 / SLAC traffic: logged-in users only, customers only their own stations.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  try {
    const r = await openPcap(await logvectorDb(), 'prestart', decodeURIComponent(id));
    if (!r) return NextResponse.json({ error: 'not_found' }, { status: 404 });
    const client = await getMongoClient();
    const allowed = await visibleStationIds(session, client);
    const sid = r.stationId ?? '';
    const ok = allowed === null || (sid !== '' && (await client.db('Station').collection('_stations')
      .find({ id: { $in: allowed } }, { projection: { _id: 0, id: 1, name: 1, 'mqttTopics.heartbeat': 1 } }).toArray())
      .some(st => stationKeys(String(st.id), typeof st.name === 'string' ? st.name : null,
        ocppStationFromHeartbeat((st.mqttTopics as { heartbeat?: unknown } | undefined)?.heartbeat)).includes(sid)));
    if (!ok) {
      if ('stream' in r) r.stream.destroy();
      return NextResponse.json({ error: 'not_found' }, { status: 404 });
    }
    if (!('stream' in r)) return NextResponse.json({ status: r.status }, { status: 410 });
    req.signal.addEventListener('abort', () => r.stream.destroy(), { once: true });
    return new Response(Readable.toWeb(r.stream) as ReadableStream<Uint8Array>, {
      status: 200,
      headers: {
        'Content-Type': r.contentType,
        'Content-Disposition': `attachment; filename="${r.filename}"`,
        'Content-Length': String(r.length),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
        ...(r.sha256 ? { 'X-Pcap-Sha256': r.sha256 } : {}),
      },
    });
  } catch (e) {
    if (e instanceof LogvectorInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error('[logvector] pcap', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'internal' }, { status: 500 });
  }
}
