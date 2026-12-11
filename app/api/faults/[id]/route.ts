import { NextRequest, NextResponse } from 'next/server';
import { getMongoClient } from '@/lib/mongoClient';
import { getRequestSession, visibleStationIds } from '@/lib/authorization';
import { COL_FAULT_LOG, COL_FAULT_STATUS } from '@/lib/chargerFaults';
import {
  bangkokDayStart,
  buildEpisodes,
  countByLabel,
  episodeToJson,
  episodesPerDayFrom,
  faultWindow,
  bangkokDayStartOfKey,
  type CurrentFault,
  type FaultDataSource,
  type FaultEpisode,
  type FaultLogRow,
  type StationFaultConnector,
  type StationFaultDetail,
} from '@/lib/faultSummary';
import { legacyEpisodes } from '@/lib/legacyFaults';
import { legacyCollections, readLegacyEvents } from '@/lib/legacyFaultStore';
import { headFromPlc, liveHeadFault } from '@/lib/charging';
import { isRecent, stalePlcState, stationStatus } from '@/lib/liveData';
import { NO_DATA } from '@/lib/noDataLabels';

const STATION_DB = 'Station';
const DAY_MS = 24 * 60 * 60 * 1000;

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/**
 * GET /api/faults/<stationId>?days=7 or ?from=YYYY-MM-DD&to=YYYY-MM-DD — the station page's Fault tab.
 * Source: the new `_fault_status*` collections, or — when the station has none — the legacy
 * `FaultStatus.<station name>` collection. Latest state per connector, Faulted periods started in the
 * window (the last `days` Bangkok days, or `from`–`to` both included; at most 90 days, see faultWindow),
 * counts per day and per fault code.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const { id } = await params;
    const stationId = decodeURIComponent(id);
    const sp = new URL(req.url).searchParams;
    const now = new Date();
    const win = faultWindow({ days: sp.get('days'), from: sp.get('from'), to: sp.get('to') }, now);

    const client = await getMongoClient();
    const allowedIds = await visibleStationIds(session, client);
    if (allowedIds !== null && !allowedIds.includes(stationId)) {
      return NextResponse.json({ error: 'Station not found' }, { status: 404 });
    }

    const windowStart = bangkokDayStartOfKey(win.from);
    const windowEnd = new Date(bangkokDayStartOfKey(win.to).getTime() + DAY_MS);   // exclusive
    const db = client.db(STATION_DB);
    const statusDocs = await db.collection(COL_FAULT_STATUS).find({ stationId }, { maxTimeMS: 20_000 }).sort({ connectorId: 1 }).toArray();

    let source: FaultDataSource | null = null;
    let connectors: StationFaultConnector[] = [];
    let current: CurrentFault[] = [];
    let rows: FaultLogRow[] = [];
    let legacy: FaultEpisode[] | null = null;
    let log: StationFaultDetail['log'];

    if (statusDocs.length > 0) {
      source = 'ocpp';
      const logDocs = await db.collection(COL_FAULT_LOG)
        .find({ stationId, timestamp: { $gte: windowStart } }, {
          projection: { _id: 0, stationId: 1, connectorId: 1, episodeId: 1, fault: 1, timestamp: 1, errorCode: 1, vendorErrorCode: 1, info: 1 },
          maxTimeMS: 20_000,
        })
        .limit(20_000)
        .toArray();
      connectors = statusDocs.map(d => ({
        connectorId: Number(d.connectorId),
        fault: d.fault === true,
        status: str(d.status),
        errorCode: str(d.errorCode),
        vendorErrorCode: str(d.vendorErrorCode),
        info: str(d.info),
        faultSince: iso(d.faultSince),
        timestamp: iso(d.timestamp),
        updatedAt: iso(d.updatedAt),
      }));
      current = statusDocs.map(d => ({
        stationId,
        connectorId: Number(d.connectorId),
        fault: d.fault === true,
        faultSince: d.faultSince instanceof Date ? d.faultSince : null,
      }));
      rows = logDocs.map(d => ({
        stationId,
        connectorId: Number(d.connectorId),
        episodeId: d.episodeId instanceof Date ? d.episodeId : null,
        fault: d.fault === true,
        timestamp: d.timestamp instanceof Date ? d.timestamp : new Date(d.timestamp),
        errorCode: d.errorCode ?? null,
        vendorErrorCode: d.vendorErrorCode ?? null,
        info: d.info ?? null,
      }));
    } else {
      const st = await db.collection('_stations').findOne({ id: stationId }, { projection: { _id: 0, name: 1, hasPi5: 1 } });
      const names = await legacyCollections(client).catch(() => new Set<string>());
      const col = st?.name && names.has(String(st.name)) ? String(st.name) : names.has(stationId) ? stationId : null;
      if (col) {
        source = 'legacy';
        const events = ((await readLegacyEvents(client, [col], windowStart, { perCollection: 20_000, until: windowEnd })).get(col) ?? [])
          .filter(e => e.at >= windowStart && e.at < windowEnd);
        const res = legacyEpisodes(stationId, events);
        const msgs = events.filter(e => !e.activeBits);   // snapshots are bookkeeping, not messages
        const durationAtEnd = new Map(res.episodes
          .filter(e => e.end && !e.endUnknown)
          .map(e => [`${e.connectorId}|${e.end!.getTime()}|${e.errorCode}`, e.durationSec]));
        log = [...msgs].reverse().map(e => ({
          at: e.at.toISOString(),
          connectorId: e.connectorId,
          text: e.text,
          fault: !e.clear,
          ...(e.tracked && e.clear
            ? { kind: 'clear' as const, durationSec: durationAtEnd.get(`${e.connectorId}|${e.at.getTime()}|${e.text}`) ?? null }
            : {}),
        }));
        legacy = res.episodes;
        current = res.current;
        // Live PLC payload, same liveness rules as /api/charging: the head's state now, for heads whose
        // script does not record when a fault goes off.
        const [devDocs, plcDoc] = await Promise.all([
          db.collection('_device_status').find({ stationId }, { projection: { _id: 0, device: 1, lastSeen: 1 }, maxTimeMS: 10_000 }).toArray().catch(() => []),
          db.collection('_plc_data').findOne({ stationId }, { maxTimeMS: 10_000 }).catch(() => null),
        ]);
        const lastSeen = new Map(devDocs.map(d => [String(d.device), d.lastSeen]));
        const on = (device: string) => isRecent(lastSeen.get(device), now.getTime());
        const status = stationStatus(st?.hasPi5 !== false
          ? [on('heartbeat'), on('heartbeatPi5'), on('router')]
          : [on('heartbeat'), on('router')]);
        const deadState = stalePlcState(status, plcDoc?.updatedAt, now.getTime());
        const payload = deadState ? null : ((plcDoc?.payload as Record<string, unknown> | undefined) ?? null);
        // Old script: only "fault came on" messages → state from the live PLC payload when there is one,
        // else unknown. New script (fault on and off recorded): the real state from the messages.
        connectors = current.map(c => {
          const head = c.connectorId >= 1 && c.connectorId <= 2 ? headFromPlc(payload, c.connectorId, deadState ?? NO_DATA.plcNever) : null;
          const live = head ? liveHeadFault(head) : { known: false, fault: false };
          const byScript = res.tracked.includes(c.connectorId);
          const liveState = head ? (head.error ? `${head.state} · ${head.error}` : head.state) : null;
          const rev = [...msgs].reverse();
          const last = rev.find(e => e.connectorId === c.connectorId);
          const lastFault = rev.find(e => e.connectorId === c.connectorId && !e.clear);
          return {
            connectorId: c.connectorId,
            fault: byScript ? c.fault : live.fault,
            status: last ? (last.tracked && last.clear ? `${last.text} - หายแล้ว` : last.text) : null,
            errorCode: lastFault?.text ?? null,
            vendorErrorCode: null,
            info: null,
            faultSince: c.fault && c.faultSince ? c.faultSince.toISOString() : lastFault ? lastFault.at.toISOString() : null,
            timestamp: last ? last.at.toISOString() : null,
            updatedAt: last ? last.at.toISOString() : null,
            stateKnown: byScript || live.known,
            ...(byScript ? { stateSource: 'script' as const } : live.known ? { stateSource: 'plc' as const } : {}),
            liveState,
          };
        });
      }
    }

    // Counted by start: a period that started before the window (or after its end) is left out. New source:
    // rows are read up to now so a period that ended after the window still gets its real end.
    const episodes = (legacy ?? buildEpisodes(rows, current, now)).filter(e => e.start >= windowStart && e.start < windowEnd);
    const todayStart = bangkokDayStart(now);

    const body: StationFaultDetail = {
      generatedAt: now.toISOString(),
      stationId,
      hasFaultData: source !== null,
      source,
      days: win.days,
      from: win.from,
      to: win.to,
      connectors,
      perDay: episodesPerDayFrom(episodes, win.from, win.days),
      byLabel: countByLabel(episodes, 5),
      episodes: episodes.map(episodeToJson),
      todayCount: episodes.filter(e => e.start >= todayStart).length,
      ...(log ? { log } : {}),
    };
    return NextResponse.json(body, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[api/faults/[id] GET] error:', message);
    return NextResponse.json({ error: message || 'Unknown error' }, { status: 500 });
  }
}
