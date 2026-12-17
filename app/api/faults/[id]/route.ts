import { NextRequest, NextResponse } from 'next/server';
import type { MongoClient } from 'mongodb';
import { getMongoClient } from '@/lib/mongoClient';
import { getRequestSession, visibleStationIds } from '@/lib/authorization';
import { COL_FAULT_LOG, COL_FAULT_STATUS, ocppStationFromHeartbeat } from '@/lib/chargerFaults';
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
import { legacyCollectionFor, legacyCollections, readLegacyWindow, stationNameSet } from '@/lib/legacyFaultStore';
import { headFromPlc, liveHeadFault } from '@/lib/charging';
import { isRecent, stalePlcState, stationStatus } from '@/lib/liveData';
import { NO_DATA } from '@/lib/noDataLabels';
import { headsOf } from '@/lib/faultHeadState';
import { headStatesAtFaults, type HeadStateRequest } from '@/lib/faultHeadStateStore';
import { COL_OCPP_LOG_STATUS, COL_OCPP_TX_LOG, buildTxModel, idTagsAtFault, ocppLogTopic, type TxRow } from '@/lib/ocppLog';
import { COL_VSECC_FAULTS, vseccEpisode, type VseccFaultDoc } from '@/lib/vseccFaults';

const STATION_DB = 'Station';
const DAY_MS = 24 * 60 * 60 * 1000;

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

// ── Response cache ───────────────────────────────────────────────────────
// One build per (station, window) at a time: a reload, a second tab or a poll that comes while a build is
// running waits for that build instead of starting another. The answer is kept RESP_TTL_MS (no stale
// serving: a reload never shows data older than that). Not kept while head states are still pending,
// so the page's quick re-poll gets the filled-in rows. On globalThis: survives `next dev` reloads.

interface RespEntry { at: number; body: StationFaultDetail | null; promise: Promise<StationFaultDetail> | null }
const RESP_TTL_MS = 10_000;
const RESP_MAX = 50;
const RG = globalThis as typeof globalThis & { __stationFaultResp?: Map<string, RespEntry> };
const respCache: Map<string, RespEntry> = (RG.__stationFaultResp ??= new Map());

async function cachedDetail(key: string, build: () => Promise<StationFaultDetail>): Promise<{ body: StationFaultDetail; hit: boolean }> {
  let e = respCache.get(key);
  if (e) respCache.delete(key);   // re-inserted: most recently used last
  else e = { at: 0, body: null, promise: null };
  respCache.set(key, e);
  while (respCache.size > RESP_MAX) respCache.delete(respCache.keys().next().value as string);
  if (e.body && Date.now() - e.at < RESP_TTL_MS) return { body: e.body, hit: true };
  let p = e.promise;
  if (!p) {
    const entry = e;
    const started = build().then(body => {
      if (!body.headState?.pending) { entry.body = body; entry.at = Date.now(); }
      return body;
    });
    const clear = () => { if (entry.promise === started) entry.promise = null; };
    started.then(clear, clear);
    entry.promise = p = started;
  }
  return { body: await p, hit: false };
}

/**
 * GET /api/faults/<stationId>?days=7 or ?from=YYYY-MM-DD&to=YYYY-MM-DD — the station page's Fault tab.
 * Source: the new `_fault_status*` collections, or — when the station has none — the legacy
 * `FaultStatus.<station name>` collection. Latest state per connector, Faulted periods started in the
 * window (the last `days` Bangkok days, or `from`–`to` both included; at most 90 days, see faultWindow),
 * counts per day and per fault code. Header `X-Faults-Cache`: hit = served from the 10 s cache.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const { id } = await params;
    const stationId = decodeURIComponent(id);
    const sp = new URL(req.url).searchParams;
    const win = faultWindow({ days: sp.get('days'), from: sp.get('from'), to: sp.get('to') }, new Date());

    const client = await getMongoClient();
    const allowedIds = await visibleStationIds(session, client);
    if (allowedIds !== null && !allowedIds.includes(stationId)) {
      return NextResponse.json({ error: 'Station not found' }, { status: 404 });
    }

    const { body, hit } = await cachedDetail(`${stationId}|${win.from}|${win.to}`, () => buildDetail(client, stationId, win));
    return NextResponse.json(body, { headers: { 'Cache-Control': 'private, no-store', 'X-Faults-Cache': hit ? 'hit' : 'miss' } });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[api/faults/[id] GET] error:', message);
    return NextResponse.json({ error: message || 'Unknown error' }, { status: 500 });
  }
}

async function buildDetail(client: MongoClient, stationId: string, win: { from: string; to: string; days: number }): Promise<StationFaultDetail> {
  const now = new Date();
  const windowStart = bangkokDayStartOfKey(win.from);
  const windowEnd = new Date(bangkokDayStartOfKey(win.to).getTime() + DAY_MS);   // exclusive
  const db = client.db(STATION_DB);
  // Read together with the status docs (indexed, empty for legacy stations): saves a round trip.
  const logDocsP = db.collection(COL_FAULT_LOG)
    .find({ stationId, timestamp: { $gte: windowStart } }, {
      projection: { _id: 0, stationId: 1, connectorId: 1, episodeId: 1, fault: 1, timestamp: 1, errorCode: 1, vendorErrorCode: 1, info: 1, receivedAt: 1, source: 1 },
      maxTimeMS: 20_000,
    })
    .limit(20_000)
    .toArray();
  logDocsP.catch(() => {});   // awaited only for OCPP stations
  // vSECC fault periods (Vector stations, server/modules/vseccFaults.ts), counted by start like the others.
  const vseccP = db.collection(COL_VSECC_FAULTS)
    .find({ stationId, start: { $gte: windowStart, $lt: windowEnd } }, {
      projection: { _id: 0, stationId: 1, connectorId: 1, kind: 1, code: 1, start: 1, end: 1, open: 1, endUnknown: 1 },
      maxTimeMS: 10_000,
    })
    .sort({ start: -1 })
    .limit(5_000)
    .toArray()
    .catch(() => []);
  // The cabinet's OCPP log (idTag column): from 1 day before the window, since a session may have started then.
  const ocppP = Promise.all([
    db.collection(COL_OCPP_LOG_STATUS).findOne({ stationId }, { projection: { _id: 0, firstSeenAt: 1, lastSeenAt: 1 }, maxTimeMS: 10_000 }).catch(() => null),
    db.collection(COL_OCPP_TX_LOG)
      .find({ stationId, at: { $gte: new Date(windowStart.getTime() - DAY_MS), $lt: new Date(windowEnd.getTime() + 60 * 60_000) } }, {
        projection: { _id: 0, action: 1, kind: 1, uniqueId: 1, at: 1, connectorId: 1, idTag: 1, transactionId: 1, status: 1, meterStart: 1, meterStop: 1, reason: 1 },
        maxTimeMS: 10_000,
      })
      .limit(20_000)
      .toArray()
      .catch(() => []),
  ]);
  const [statusDocs, st] = await Promise.all([
    db.collection(COL_FAULT_STATUS).find({ stationId }, { maxTimeMS: 20_000 }).sort({ connectorId: 1 }).toArray(),
    db.collection('_stations').findOne({ id: stationId }, { projection: { _id: 0, id: 1, name: 1, displayName: 1, hasPi5: 1, chargerHeads: 1, 'mongoCollections.statePlc': 1, 'mqttTopics.heartbeat': 1, 'mqttTopics.faultStatus': 1, controllerType: 1 } }),
  ]);
  /** Server-clock start of each OCPP Faulted period (`connectorId|episodeId ms`), see headStates below. */
  const serverStart = new Map<string, Date>();

  let source: FaultDataSource | null = null;
  let connectors: StationFaultConnector[] = [];
  let current: CurrentFault[] = [];
  let rows: FaultLogRow[] = [];
  let legacy: FaultEpisode[] | null = null;
  let log: StationFaultDetail['log'];

  // CP.py source: latest-state docs, or log rows alone (a cabinet whose retained FaultStatus/<n> never arrived).
  const logDocs = statusDocs.length > 0 ? await logDocsP : await logDocsP.catch(() => []);
  if (statusDocs.length > 0 || logDocs.length > 0) {
    source = 'ocpp';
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
    // When the backend received the period's first event (its own clock, like StatePLC). Retained
    // copies are left out: they may arrive long after (backend restart).
    for (const d of logDocs) {
      if (d.fault !== true || d.source === 'retained' || !(d.episodeId instanceof Date) || !(d.receivedAt instanceof Date)) continue;
      const k = `${Number(d.connectorId)}|${d.episodeId.getTime()}`;
      const prev = serverStart.get(k);
      if (!prev || d.receivedAt < prev) serverStart.set(k, d.receivedAt);
    }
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
    const names = await legacyCollections(client).catch(() => new Set<string>());
    const ref = { ...(st ?? {}), id: stationId };
    let col = legacyCollectionFor(ref, names, new Set());   // name / id first (no lookup needed)
    if (col && col !== String(st?.name ?? '') && col !== stationId) {
      // A fallback (script name ≠ station name): make sure it is not another station's name or id.
      const all = await db.collection('_stations').find({}, { projection: { _id: 0, id: 1, name: 1 }, maxTimeMS: 10_000 }).toArray().catch(() => []);
      col = legacyCollectionFor(ref, names, stationNameSet(all.filter(d => d.id !== stationId)));
    }
    if (col) {
      source = 'legacy';
      // Live PLC payload, read while the messages load (used below).
      const liveP = Promise.all([
        db.collection('_device_status').find({ stationId }, { projection: { _id: 0, device: 1, lastSeen: 1 }, maxTimeMS: 10_000 }).toArray().catch(() => []),
        db.collection('_plc_data').findOne({ stationId }, { maxTimeMS: 10_000 }).catch(() => null),
      ]);
      const events = (await readLegacyWindow(client, col, windowStart, windowEnd, 20_000))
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
      const [devDocs, plcDoc] = await liveP;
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
  const baseEpisodes = (legacy ?? buildEpisodes(rows, current, now)).filter(e => e.start >= windowStart && e.start < windowEnd);
  // vSECC fault periods join the list (marked "vSECC" in the table, counted in the per-day chart and frequent codes).
  const isVector = st?.controllerType === 'vector';
  const vsecc = ((await vseccP) as unknown as VseccFaultDoc[]).filter(d => d.start instanceof Date).map(d => vseccEpisode(d, now));
  if (source === null && (isVector || vsecc.length > 0)) source = 'vsecc';
  const episodes = [...baseEpisodes, ...vsecc].sort((a, b) => b.start.getTime() - a.start.getTime());
  if (source === 'legacy' && log && vsecc.length) {
    // The legacy table lists messages: each vSECC period appears as one row at its start.
    log = [...log, ...vsecc.map(e => ({ at: e.start.toISOString(), connectorId: e.connectorId, text: e.errorCode ?? e.label, fault: true, source: 'vsecc' as const }))]
      .sort((a, b) => b.at.localeCompare(a.at));
  }
  const todayStart = bangkokDayStart(now);

  // Head state when each fault started (Available / Preparing / Charging), from StatePLC history.
  const statePlc = str((st?.mongoCollections as { statePlc?: unknown } | undefined)?.statePlc);
  const chargerHeads = Number(st?.chargerHeads) > 0 ? Number(st?.chargerHeads) : 2;
  const episodeJson = episodes.map(episodeToJson);
  let headState: StationFaultDetail['headState'];
  if (source !== null) {
    if (!statePlc) {
      headState = { collection: null, note: 'สถานีนี้ไม่ได้ตั้ง collection StatePLC (/config) จึงไม่มีประวัติสถานะหัว' };
    } else {
      const logFaults = (log ?? []).filter(r => r.fault);
      const reqs: HeadStateRequest[] = [
        ...episodes.map(e => ({
          at: (source === 'ocpp' ? serverStart.get(`${e.connectorId}|${e.start.getTime()}`) : null) ?? e.start,
          heads: headsOf(e.connectorId, chargerHeads),
        })),
        ...logFaults.map(r => ({ at: new Date(r.at), heads: headsOf(r.connectorId, chargerHeads) })),
      ];
      // Waits at most HEAD_STATE_BUDGET_MS; rows still being read are marked pending (filled in on the next poll).
      const res = await headStatesAtFaults(client, statePlc, reqs);
      episodeJson.forEach((e, i) => {
        const v = res.states[i];
        if (v) e.headStates = v;
        else if (res.pending.has(i)) e.headStatesPending = true;
      });
      logFaults.forEach((r, i) => {
        const k = episodes.length + i;
        const v = res.states[k];
        if (v) r.headStates = v;
        else if (res.pending.has(k)) r.headStatesPending = true;
      });
      headState = { collection: statePlc, ...(res.pending.size ? { pending: res.pending.size } : {}) };
    }
  }

  // idTag at each fault, from the cabinet's OCPP log (only faults after the backend started keeping it).
  const [logStatus, txDocs] = await ocppP;
  let ocppLog: StationFaultDetail['ocppLog'];
  if (source !== null) {
    const seg = ocppStationFromHeartbeat((st?.mqttTopics as { heartbeat?: unknown } | undefined)?.heartbeat);
    const topic = seg ? ocppLogTopic(seg) : null;
    const firstSeen = logStatus?.firstSeenAt instanceof Date ? logStatus.firstSeenAt : null;
    const lastSeen = logStatus?.lastSeenAt instanceof Date ? logStatus.lastSeenAt : null;
    ocppLog = {
      topic,
      firstSeenAt: firstSeen ? firstSeen.toISOString() : null,
      lastSeenAt: lastSeen ? lastSeen.toISOString() : null,
      ...(firstSeen ? {} : {
        note: topic
          ? `ยังไม่ได้รับ ${topic} จากตู้นี้ (ตู้ต้องส่ง log OCPP ขึ้น MQTT และ backend ต้องเป็นรุ่นที่เก็บ log นี้)`
          : 'สถานีนี้ไม่มี heartbeat topic แบบ OCPP/<ตู้>/heartbeat จึงไม่รู้ว่า log OCPP ของตู้อยู่ topic ไหน',
      }),
    };
    if (firstSeen) {
      const model = buildTxModel(txDocs as unknown as TxRow[]);
      const covered = (t: Date) => t.getTime() >= firstSeen.getTime() - 60_000;
      episodes.forEach((e, i) => { if (covered(e.start)) episodeJson[i].idTags = idTagsAtFault(model, e.connectorId, e.start); });
      for (const r of log ?? []) {
        const at = new Date(r.at);
        if (r.fault && covered(at)) r.idTags = idTagsAtFault(model, r.connectorId, at);
      }
    }
  }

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
    episodes: episodeJson,
    todayCount: episodes.filter(e => e.start >= todayStart).length,
    ...(log ? { log } : {}),
    ...(headState ? { headState } : {}),
    ...(ocppLog ? { ocppLog } : {}),
    ...(isVector ? { vsecc: { tracked: true as const } } : {}),
  };
  return body;
}
