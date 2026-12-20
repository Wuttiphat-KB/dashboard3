import { NextRequest, NextResponse } from 'next/server';
import { getMongoClient } from '@/lib/mongoClient';
import { getRequestSession, visibleStationIds } from '@/lib/authorization';
import { COL_FAULT_LOG, COL_FAULT_STATUS } from '@/lib/chargerFaults';
import {
  bangkokDateKey,
  bangkokDayStart,
  buildEpisodes,
  labelBreakdown,
  episodeToJson,
  faultLabel,
  utcDateKey,
  type CurrentFault,
  type FaultEpisode,
  type FaultLogRow,
  type FaultedHeadNow,
  type FleetFaultStation,
  type FleetFaultSummary,
} from '@/lib/faultSummary';
import { legacyEpisodes } from '@/lib/legacyFaults';
import { legacyCollectionFor, legacyCollections, readLegacyEventsIncremental, stationNameSet } from '@/lib/legacyFaultStore';

const STATION_DB = 'Station';
const FRESH_MS = 15_000;

/**
 * Response cache per customer scope, stale-while-revalidate: a request gets the last summary at once;
 * if it is older than FRESH_MS one background rebuild starts (never two at a time). Only the very
 * first request (or the first after midnight) waits for a build.
 */
// On globalThis so the cache survives `next dev` recompiles / HMR (same as lib/apiCache).
const G = globalThis as typeof globalThis & {
  __faultSummaryCache?: Map<string, { at: number; body: FleetFaultSummary; refreshing: boolean }>;
  __faultSummaryBuilding?: Map<string, Promise<FleetFaultSummary>>;
};
const cache = (G.__faultSummaryCache ??= new Map());
const building = (G.__faultSummaryBuilding ??= new Map());

function build(key: string, allowedIds: string[] | null): Promise<FleetFaultSummary> {
  let p = building.get(key);
  if (!p) {
    p = buildSummary(allowedIds)
      .then(body => { cache.set(key, { at: Date.now(), body, refreshing: false }); return body; })
      .finally(() => building.delete(key));
    building.set(key, p);
  }
  return p;
}

/**
 * GET /api/faults — fleet fault summary for the Overview page.
 *
 * Two sources, one per station:
 *   - new:    Station._fault_status / _fault_status_log (CP.py `OCPP/<station>/FaultStatus`)
 *   - legacy: FaultStatus.<station name> (older stations' fault_status script), used only for
 *             stations that have no `_fault_status` doc
 * Per station: fault data or not, Faulted periods started today (Bangkok day), connectors Faulted now,
 * today's kWh from `_charge_daily`. Plus counts per fault code today and the newest periods.
 */
export async function GET(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const client = await getMongoClient();
    const allowedIds = await visibleStationIds(session, client);
    const key = allowedIds === null ? '*' : [...allowedIds].sort().join(',');
    const today = bangkokDateKey(new Date());

    const hit = cache.get(key);
    let body: FleetFaultSummary;
    if (hit && hit.body.date === today) {
      body = hit.body;
      if (Date.now() - hit.at > FRESH_MS && !hit.refreshing) {
        hit.refreshing = true;
        build(key, allowedIds).catch(err => {
          hit.refreshing = false;
          console.error('[api/faults] background refresh failed:', err instanceof Error ? err.message : err);
        });
      }
    } else {
      body = await build(key, allowedIds);
    }
    return NextResponse.json(body, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[api/faults GET] error:', message);
    return NextResponse.json({ error: message || 'Unknown error' }, { status: 500 });
  }
}

/** Builds the summary from Mongo (both sources). */
async function buildSummary(allowedIds: string[] | null): Promise<FleetFaultSummary> {
  const now = new Date();
  const dayStart = bangkokDayStart(now);
  const energyDate = utcDateKey(now);

  const client = await getMongoClient();
  const scope = allowedIds === null ? {} : { stationId: { $in: allowedIds } };
  const db = client.db(STATION_DB);

  const [statusDocs, logDocs, energyDocs, stationDocs, legacyNames] = await Promise.all([
    db.collection(COL_FAULT_STATUS)
      .find(scope, { projection: { _id: 0, stationId: 1, connectorId: 1, fault: 1, faultSince: 1, errorCode: 1, vendorErrorCode: 1 }, maxTimeMS: 20_000 })
      .toArray(),
    // Every row of a period that started today is timestamped today too (uses the `time` index).
    db.collection(COL_FAULT_LOG)
      .find({ ...scope, timestamp: { $gte: dayStart } }, {
        projection: { _id: 0, stationId: 1, connectorId: 1, episodeId: 1, fault: 1, timestamp: 1, errorCode: 1, vendorErrorCode: 1, info: 1 },
        maxTimeMS: 20_000,
      })
      .limit(50_000)
      .toArray(),
    db.collection('_charge_daily')
      .find({ ...scope, date: energyDate }, { projection: { _id: 0, stationId: 1, head1: 1, head2: 1 }, maxTimeMS: 20_000 })
      .toArray(),
    // All stations (names / ids keep a legacy fallback from taking another station's collection); scope applied below.
    db.collection('_stations')
      .find({}, { projection: { _id: 0, id: 1, name: 1, displayName: 1, 'mqttTopics.faultStatus': 1, 'mongoCollections.statePlc': 1 }, maxTimeMS: 20_000 })
      .toArray(),
    legacyCollections(client).catch(err => {
      console.warn('[api/faults] legacy FaultStatus DB unavailable:', err instanceof Error ? err.message : err);
      return new Set<string>();
    }),
  ]);

  // ── New source ──
  const current: CurrentFault[] = statusDocs.map(d => ({
    stationId: String(d.stationId),
    connectorId: Number(d.connectorId),
    fault: d.fault === true,
    faultSince: d.faultSince instanceof Date ? d.faultSince : null,
  }));
  const rows: FaultLogRow[] = logDocs.map(d => ({
    stationId: String(d.stationId),
    connectorId: Number(d.connectorId),
    episodeId: d.episodeId instanceof Date ? d.episodeId : null,
    fault: d.fault === true,
    timestamp: d.timestamp instanceof Date ? d.timestamp : new Date(d.timestamp),
    errorCode: d.errorCode ?? null,
    vendorErrorCode: d.vendorErrorCode ?? null,
    info: d.info ?? null,
  }));
  const ocppStations = new Set(current.map(c => c.stationId));
  // Name of each connector's current fault (`_fault_status` keeps the latest errorCode / vendorErrorCode).
  const labelNow = new Map<string, string>();
  for (const d of statusDocs) {
    if (d.fault === true) labelNow.set(`${d.stationId}#${Number(d.connectorId)}`, faultLabel(d.errorCode, d.vendorErrorCode));
  }
  const episodes: FaultEpisode[] = buildEpisodes(rows, current, now).filter(e => e.start >= dayStart);

  // ── Legacy source: stations without new data that have a collection named like them ──
  const legacyFor = new Map<string, string>(); // collection name → station id
  const taken = stationNameSet(stationDocs);
  const visible = allowedIds === null ? null : new Set(allowedIds);
  for (const s of stationDocs) {
    const id = String(s.id);
    if (visible && !visible.has(id)) continue;
    if (ocppStations.has(id)) continue;
    const col = legacyCollectionFor(s, legacyNames, taken);
    if (col && !legacyFor.has(col)) legacyFor.set(col, id);
  }
  const legacyCurrent: CurrentFault[] = [];
  let legacyTracked = 0;
  if (legacyFor.size) {
    const events = await readLegacyEventsIncremental(client, [...legacyFor.keys()], dayStart);
    for (const [col, list] of events) {
      const stationId = legacyFor.get(col)!;
      const { episodes: le, current: lc, tracked } = legacyEpisodes(stationId, list);
      legacyCurrent.push(...lc);
      // Open episodes name a legacy head's current fault(s): one per bit still on.
      for (const e of le) {
        if (!e.open) continue;
        const k = `${stationId}#${e.connectorId}`;
        const prev = labelNow.get(k);
        if (!prev) labelNow.set(k, e.label);
        else if (!prev.split(', ').includes(e.label)) labelNow.set(k, `${prev}, ${e.label}`);
      }
      if (tracked.length) legacyTracked++;
      episodes.push(...le.filter(e => e.start >= dayStart));
    }
  }
  episodes.sort((a, b) => b.start.getTime() - a.start.getTime());

  // ── Per station ──
  const byStation = new Map<string, FleetFaultStation>();
  const entry = (stationId: string): FleetFaultStation => {
    let s = byStation.get(stationId);
    if (!s) {
      s = { stationId, source: null, hasFaultData: false, faultsToday: 0, faultedNow: [], lastFault: null, kwhToday: null };
      byStation.set(stationId, s);
    }
    return s;
  };
  for (const id of ocppStations) Object.assign(entry(id), { source: 'ocpp', hasFaultData: true });
  for (const id of legacyFor.values()) Object.assign(entry(id), { source: 'legacy', hasFaultData: true });
  const faultedHeads: FaultedHeadNow[] = [];
  for (const c of [...current, ...legacyCurrent]) {
    if (c.fault) {
      const s = entry(c.stationId);
      if (!s.faultedNow.includes(c.connectorId)) {
        s.faultedNow.push(c.connectorId);
        faultedHeads.push({
          stationId: c.stationId,
          connectorId: c.connectorId,
          since: c.faultSince ? c.faultSince.toISOString() : null,
          label: labelNow.get(`${c.stationId}#${c.connectorId}`) ?? null,
          source: ocppStations.has(c.stationId) ? 'ocpp' : 'legacy',
        });
      }
    }
  }
  // episodes are newest first, so the first one seen per station is its latest fault today.
  for (const e of episodes) {
    const s = entry(e.stationId);
    s.faultsToday++;
    if (!s.lastFault) s.lastFault = { connectorId: e.connectorId, label: e.label, start: e.start.toISOString(), open: e.open };
  }
  for (const d of energyDocs) {
    const kwh = Number(d.head1?.totalKwh ?? 0) + Number(d.head2?.totalKwh ?? 0);
    entry(String(d.stationId)).kwhToday = Math.round(kwh * 10) / 10;
  }
  const stations = [...byStation.values()];
  for (const s of stations) s.faultedNow.sort((a, b) => a - b);

  const body: FleetFaultSummary = {
    generatedAt: now.toISOString(),
    date: bangkokDateKey(now),
    energyDate,
    stations,
    totals: {
      faultsToday: episodes.length,
      stationsWithFaultToday: stations.filter(s => s.faultsToday > 0).length,
      faultedConnectorsNow: stations.reduce((n, s) => n + s.faultedNow.length, 0),
      kwhToday: Math.round(stations.reduce((n, s) => n + (s.kwhToday ?? 0), 0)),
      stationsWithFaultData: stations.filter(s => s.hasFaultData).length,
      stationsOcpp: ocppStations.size,
      stationsLegacy: legacyFor.size,
      stationsLegacyTracked: legacyTracked,
    },
    byLabel: labelBreakdown(episodes, 100),
    recent: episodes.slice(0, 10).map(episodeToJson),
    faultedHeads,
  };
  return body;
}
