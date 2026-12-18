import { NextRequest, NextResponse } from 'next/server';
import { getMongoClient } from '@/lib/mongoClient';
import { getRequestSession, visibleStationIds } from '@/lib/authorization';
import { ocppStationFromHeartbeat } from '@/lib/chargerFaults';
import { COL_OCPP_LOG_STATUS, ocppLogTopic } from '@/lib/ocppLog';
import { COL_OCPP_OFFLINE_LOG, buildOfflinePeriods, type OcppOfflineEventDoc, type OcppOfflineResponse } from '@/lib/ocppOffline';

const STATION_DB = 'Station';
const DAY_MS = 24 * 60 * 60 * 1000;
/** Events read per answer (a long outage: one meter event per charging head every 60–90 s). */
const MAX_EVENTS = 20_000;

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : null);

/**
 * GET /api/ocpp-offline/<stationId>?days=7 — periods when the cabinet was cut off from the CSMS, from the
 * `event` messages of OCPP/<seg>/log kept in `Station._ocpp_offline_log` (server/modules/ocppLog.ts).
 * `days` 1–90 (default 7): periods that ended, or are still open, inside the last `days` days.
 * Events are read from one day before the window, so a period that started before it is complete.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const { id } = await params;
    const stationId = decodeURIComponent(id);
    const daysRaw = Number(new URL(req.url).searchParams.get('days'));
    const days = Number.isFinite(daysRaw) && daysRaw >= 1 ? Math.min(90, Math.floor(daysRaw)) : 7;

    const client = await getMongoClient();
    const allowedIds = await visibleStationIds(session, client);
    if (allowedIds !== null && !allowedIds.includes(stationId)) {
      return NextResponse.json({ error: 'Station not found' }, { status: 404 });
    }

    const db = client.db(STATION_DB);
    const now = new Date();
    const from = new Date(now.getTime() - days * DAY_MS);
    const col = db.collection<OcppOfflineEventDoc>(COL_OCPP_OFFLINE_LOG);

    const [st, logStatus, oldest, docs] = await Promise.all([
      db.collection('_stations').findOne({ id: stationId }, { projection: { _id: 0, 'mqttTopics.heartbeat': 1 }, maxTimeMS: 10_000 }),
      db.collection(COL_OCPP_LOG_STATUS).findOne({ stationId }, { projection: { _id: 0, firstSeenAt: 1, lastSeenAt: 1 }, maxTimeMS: 10_000 }).catch(() => null),
      col.find({ stationId }, { projection: { _id: 0, at: 1 }, maxTimeMS: 10_000 }).sort({ at: 1 }).limit(1).next().catch(() => null),
      col.find(
        { stationId, at: { $gte: new Date(from.getTime() - DAY_MS), $lte: new Date(now.getTime() + DAY_MS) } },
        { projection: { _id: 0, event: 1, at: 1, connectorId: 1, level: 1, text: 1, data: 1, buffered: 1, receivedAt: 1 }, maxTimeMS: 20_000 },
      ).sort({ at: -1 }).limit(MAX_EVENTS).toArray(),
    ]);

    const seg = ocppStationFromHeartbeat((st?.mqttTopics as { heartbeat?: unknown } | undefined)?.heartbeat);
    const periods = buildOfflinePeriods(
      docs.map(d => ({
        event: String(d.event),
        at: new Date(d.at),
        connectorId: typeof d.connectorId === 'number' ? d.connectorId : null,
        level: typeof d.level === 'string' ? d.level : 'INFO',
        text: typeof d.text === 'string' ? d.text : '',
        data: d.data && typeof d.data === 'object' ? d.data : null,
        buffered: d.buffered === true,
        receivedAt: d.receivedAt instanceof Date ? d.receivedAt : new Date(d.at),
      })),
      { now },
    ).filter(p => {
      const last = p.end ?? p.events[p.events.length - 1]?.at ?? p.start;
      return p.ongoing || new Date(last).getTime() >= from.getTime();
    });

    const body: OcppOfflineResponse = {
      stationId,
      topic: seg ? ocppLogTopic(seg) : null,
      days,
      from: from.toISOString(),
      generatedAt: now.toISOString(),
      logStatus: logStatus ? { firstSeenAt: iso(logStatus.firstSeenAt), lastSeenAt: iso(logStatus.lastSeenAt) } : null,
      eventsSince: iso(oldest?.at),
      periods,
      truncated: docs.length >= MAX_EVENTS,
    };
    return NextResponse.json(body, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[api/ocpp-offline/[id] GET] error:', message);
    return NextResponse.json({ error: message || 'Unknown error' }, { status: 500 });
  }
}
