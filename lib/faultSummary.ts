/**
 * Read-side helpers for the charger fault collections written by server/modules/faultStatus.ts:
 *   `_fault_status`     — latest state, 1 doc per (stationId, connectorId)
 *   `_fault_status_log` — history, 1 doc per message; rows of one Faulted period share `episodeId`
 *
 * Pure functions only (no Mongo): used by /api/faults and /api/faults/[id], and by the tests.
 * "Today" for faults is the Thai calendar day (Asia/Bangkok, UTC+7, no DST).
 */

import type { HeadStateAtFault } from './faultHeadState';
import type { IdTagAtFault } from './ocppLog';

export const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Start of the Bangkok calendar day that contains `now`, as a UTC instant. */
export function bangkokDayStart(now: Date): Date {
  const local = now.getTime() + BANGKOK_OFFSET_MS;
  return new Date(local - (local % DAY_MS) - BANGKOK_OFFSET_MS);
}

/** YYYY-MM-DD of the Bangkok calendar day that contains `d`. */
export function bangkokDateKey(d: Date): string {
  return new Date(d.getTime() + BANGKOK_OFFSET_MS).toISOString().slice(0, 10);
}

/** Start of the Bangkok day YYYY-MM-DD, as a UTC instant. */
export function bangkokDayStartOfKey(key: string): Date {
  return new Date(`${key}T00:00:00+07:00`);
}

export const MAX_FAULT_RANGE_DAYS = 90;

/**
 * Window of the station Fault tab: `from`–`to` (YYYY-MM-DD, Bangkok days, both included) when both are
 * valid dates, else the last `days` days (1–90, default 7) ending today. Dates after today become today,
 * a reversed pair is swapped, and a window longer than 90 days keeps its last 90 days.
 */
export function faultWindow(
  q: { days?: string | null; from?: string | null; to?: string | null },
  now: Date,
): { from: string; to: string; days: number } {
  const today = bangkokDateKey(now);
  const valid = (s?: string | null): s is string =>
    !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(bangkokDayStartOfKey(s).getTime()) && bangkokDateKey(bangkokDayStartOfKey(s)) === s;
  const span = (a: string, b: string) => Math.round((bangkokDayStartOfKey(b).getTime() - bangkokDayStartOfKey(a).getTime()) / DAY_MS) + 1;
  if (valid(q.from) && valid(q.to)) {
    let from = q.from < today ? q.from : today;
    let to = q.to < today ? q.to : today;
    if (from > to) [from, to] = [to, from];
    if (span(from, to) > MAX_FAULT_RANGE_DAYS) {
      from = bangkokDateKey(new Date(bangkokDayStartOfKey(to).getTime() - (MAX_FAULT_RANGE_DAYS - 1) * DAY_MS));
    }
    return { from, to, days: span(from, to) };
  }
  const n = Number(q.days ?? 7);
  const days = Number.isFinite(n) ? Math.min(MAX_FAULT_RANGE_DAYS, Math.max(1, Math.round(n))) : 7;
  return { from: bangkokDateKey(new Date(bangkokDayStart(now).getTime() - (days - 1) * DAY_MS)), to: today, days };
}

/** `_charge_daily.date` is keyed by the UTC date (see server/modules/chargeAggregator.ts). */
export function utcDateKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Display label of a fault: OCPP errorCode plus the vendor code when there is one. */
export function faultLabel(errorCode: string | null | undefined, vendorErrorCode: string | null | undefined): string {
  const e = (errorCode || '').trim();
  const v = (vendorErrorCode || '').trim();
  if (e && v) return `${e} · ${v}`;
  return e || v || 'Unknown';
}

export interface FaultLogRow {
  stationId: string;
  connectorId: number;
  episodeId: Date | null;
  fault: boolean;
  timestamp: Date;
  errorCode?: string | null;
  vendorErrorCode?: string | null;
  info?: string | null;
}

export interface CurrentFault {
  stationId: string;
  connectorId: number;
  fault: boolean;
  faultSince: Date | null;
}

export interface FaultEpisode {
  stationId: string;
  connectorId: number;
  /** = episodeId: timestamp of the first fault:true of the period. */
  start: Date;
  /** fault:false time, or the last message seen when the end was missed; null while still Faulted. */
  end: Date | null;
  /** Still Faulted now (per `_fault_status`). */
  open: boolean;
  /** true when the period ended but its fault:false message was never logged. */
  endUnknown: boolean;
  durationSec: number | null;
  errorCode: string | null;
  vendorErrorCodes: string[];
  info: string | null;
  label: string;
  /** Station Fault tab: 'vsecc' = from the Vector controller's own snapshot (lib/vseccFaults.ts); absent = CP.py / legacy. */
  source?: 'vsecc';
}

const key = (stationId: string, connectorId: number) => `${stationId}#${connectorId}`;

/**
 * Groups log rows into Faulted periods. `current` (from `_fault_status`) says which periods are
 * still open: an episode without a fault:false row is open only if its connector is Faulted now with
 * the same faultSince; otherwise its end was missed and the last message seen is used as the end.
 */
export function buildEpisodes(rows: FaultLogRow[], current: CurrentFault[], now: Date): FaultEpisode[] {
  const openNow = new Map<string, number>();
  for (const c of current) {
    if (c.fault && c.faultSince) openNow.set(key(c.stationId, c.connectorId), c.faultSince.getTime());
  }

  interface Acc {
    stationId: string; connectorId: number; start: Date;
    closedAt: Date | null; lastSeen: Date;
    errorCode: string | null; vendor: string[]; info: string | null;
  }
  const groups = new Map<string, Acc>();
  for (const r of rows) {
    if (!r.episodeId) continue;
    const k = `${key(r.stationId, r.connectorId)}#${r.episodeId.getTime()}`;
    let g = groups.get(k);
    if (!g) {
      g = { stationId: r.stationId, connectorId: r.connectorId, start: r.episodeId, closedAt: null, lastSeen: r.timestamp, errorCode: null, vendor: [], info: null };
      groups.set(k, g);
    }
    if (r.timestamp > g.lastSeen) g.lastSeen = r.timestamp;
    if (r.fault) {
      if (!g.errorCode && r.errorCode) g.errorCode = r.errorCode;
      if (r.vendorErrorCode && !g.vendor.includes(r.vendorErrorCode)) g.vendor.push(r.vendorErrorCode);
      if (!g.info && r.info) g.info = r.info;
    } else if (!g.closedAt || r.timestamp > g.closedAt) {
      g.closedAt = r.timestamp;
    }
  }

  const out: FaultEpisode[] = [];
  for (const g of groups.values()) {
    const open = !g.closedAt && openNow.get(key(g.stationId, g.connectorId)) === g.start.getTime();
    const end = open ? null : (g.closedAt ?? g.lastSeen);
    const endRef = end ?? now;
    out.push({
      stationId: g.stationId,
      connectorId: g.connectorId,
      start: g.start,
      end,
      open,
      endUnknown: !open && !g.closedAt,
      durationSec: Math.max(0, Math.round((endRef.getTime() - g.start.getTime()) / 1000)),
      errorCode: g.errorCode,
      vendorErrorCodes: g.vendor,
      info: g.info,
      label: faultLabel(g.errorCode, g.vendor[0]),
    });
  }
  return out.sort((a, b) => b.start.getTime() - a.start.getTime());
}

/** Episodes per Bangkok day, oldest first, for the `days` days ending today (zero-filled). */
export function episodesPerDay(episodes: FaultEpisode[], days: number, now: Date): { date: string; count: number }[] {
  return episodesPerDayFrom(episodes, bangkokDateKey(new Date(bangkokDayStart(now).getTime() - (days - 1) * DAY_MS)), days);
}

/** Episodes per Bangkok day, oldest first, for `days` days starting on `from` (YYYY-MM-DD, zero-filled). */
export function episodesPerDayFrom(episodes: FaultEpisode[], from: string, days: number): { date: string; count: number }[] {
  const start = bangkokDayStartOfKey(from).getTime();
  const out: { date: string; count: number }[] = [];
  const idx = new Map<string, number>();
  for (let i = 0; i < days; i++) {
    const date = bangkokDateKey(new Date(start + i * DAY_MS));
    idx.set(date, out.length);
    out.push({ date, count: 0 });
  }
  for (const e of episodes) {
    const i = idx.get(bangkokDateKey(e.start));
    if (i !== undefined) out[i].count++;
  }
  return out;
}

/** Most frequent labels, highest first (ties: label A-Z). */
export function countByLabel(episodes: FaultEpisode[], limit: number): { label: string; count: number }[] {
  const m = new Map<string, number>();
  for (const e of episodes) m.set(e.label, (m.get(e.label) ?? 0) + 1);
  return [...m.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, limit);
}

export interface LabelStation {
  stationId: string;
  /** Faulted periods with this label. */
  count: number;
  /** Connectors these periods happened on, e.g. [1, 2]. */
  connectors: number[];
  /** One of these periods is still Faulted. */
  open: boolean;
  /** Start of the newest period (ISO). */
  lastStart: string;
}

export interface LabelBreakdown {
  label: string;
  count: number;
  /** Stations that had this label, most periods first (ties: newest first). */
  stations: LabelStation[];
}

/** Like countByLabel, plus which stations had each label and how often. */
export function labelBreakdown(episodes: FaultEpisode[], limit: number): LabelBreakdown[] {
  const byLabel = new Map<string, Map<string, LabelStation>>();
  for (const e of episodes) {
    let st = byLabel.get(e.label);
    if (!st) { st = new Map(); byLabel.set(e.label, st); }
    let s = st.get(e.stationId);
    if (!s) {
      s = { stationId: e.stationId, count: 0, connectors: [], open: false, lastStart: e.start.toISOString() };
      st.set(e.stationId, s);
    }
    s.count++;
    if (!s.connectors.includes(e.connectorId)) s.connectors.push(e.connectorId);
    if (e.open) s.open = true;
    if (e.start.toISOString() > s.lastStart) s.lastStart = e.start.toISOString();
  }
  return [...byLabel.entries()]
    .map(([label, st]) => {
      const stations = [...st.values()]
        .map(s => ({ ...s, connectors: [...s.connectors].sort((a, b) => a - b) }))
        .sort((a, b) => b.count - a.count || b.lastStart.localeCompare(a.lastStart));
      return { label, count: stations.reduce((n, s) => n + s.count, 0), stations };
    })
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, limit);
}

/** "32 วินาที", "12 นาที", "1 ชม. 5 นาที", "2 วัน 3 ชม." */
export function formatDurationTh(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return '—';
  if (sec < 60) return `${sec} วินาที`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} นาที`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} ชม. ${m % 60} นาที` : `${h} ชม.`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} วัน ${h % 24} ชม.` : `${d} วัน`;
}

/** Connector label: 0 = the whole cabinet (Vector only), else Head n. */
export function connectorLabel(connectorId: number): string {
  return connectorId === 0 ? 'ทั้งตู้' : `H${connectorId}`;
}

// ── JSON shapes served by the API (Dates as ISO strings) ──────────────────

export interface FaultEpisodeJson extends Omit<FaultEpisode, 'start' | 'end'> {
  start: string;
  end: string | null;
  /**
   * Station Fault tab only: the head's state just before the fault started (lib/faultHeadState.ts),
   * one entry per head (two for connector 0). null entry = no PLC snapshot; absent = not looked up.
   */
  headStates?: (HeadStateAtFault | null)[];
  /** Station Fault tab only: the head state is still being read on the server (filled in on a later poll). */
  headStatesPending?: true;
  /**
   * Station Fault tab only: idTag(s) from the cabinet's OCPP log (lib/ocppLog.ts idTagsAtFault) — the transaction
   * running on the head, else a start request just before. [] = log covers the time, nothing found;
   * absent = the fault is older than the log kept for this station (see StationFaultDetail.ocppLog).
   */
  idTags?: IdTagAtFault[];
}

export function episodeToJson(e: FaultEpisode): FaultEpisodeJson {
  return { ...e, start: e.start.toISOString(), end: e.end ? e.end.toISOString() : null };
}

/**
 * Where a station's fault data comes from: the new `_fault_status*` collections (CP.py), the legacy `FaultStatus` DB,
 * or — station Fault tab only, a Vector station without either — only the vSECC snapshot (`_vsecc_faults`).
 */
export type FaultDataSource = 'ocpp' | 'legacy' | 'vsecc';

export interface FleetFaultStation {
  stationId: string;
  /** null = no fault data from either source. */
  source: FaultDataSource | null;
  /** false = neither a `_fault_status` doc nor a legacy `FaultStatus` collection. */
  hasFaultData: boolean;
  faultsToday: number;
  /** Connectors Faulted now, e.g. [1] or [0]. */
  faultedNow: number[];
  /** Newest Faulted period started today (null = none today). */
  lastFault: { connectorId: number; label: string; start: string; open: boolean } | null;
  /** null = no `_charge_daily` doc for today. */
  kwhToday: number | null;
}

/** One connector Faulted now (Overview card "หัวที่ Faulted ตอนนี้" → list). */
export interface FaultedHeadNow {
  stationId: string;
  /** 0 = whole cabinet (Vector), else the head. */
  connectorId: number;
  /** When it went Faulted (ISO); null = not known. */
  since: string | null;
  /** Fault name, e.g. "OtherError · EDS_0014" (several open legacy bits joined with ", "); null = not known. */
  label: string | null;
  source: 'ocpp' | 'legacy';
}

export interface FleetFaultSummary {
  generatedAt: string;
  /** Bangkok date of "today" for fault counts. */
  date: string;
  /** UTC date used for kWh (`_charge_daily` key). */
  energyDate: string;
  stations: FleetFaultStation[];
  totals: {
    faultsToday: number; stationsWithFaultToday: number; faultedConnectorsNow: number; kwhToday: number;
    stationsWithFaultData: number; stationsOcpp: number; stationsLegacy: number;
    /** Legacy stations whose script records fault on and off (state known), from today's messages. */
    stationsLegacyTracked: number;
  };
  /** Every label seen today, most frequent first, with the stations that had it. */
  byLabel: LabelBreakdown[];
  recent: FaultEpisodeJson[];
  /** Connectors Faulted now — the same set `totals.faultedConnectorsNow` counts. Absent in responses cached by an older server. */
  faultedHeads?: FaultedHeadNow[];
}

export interface StationFaultConnector {
  connectorId: number;
  fault: boolean;
  status: string | null;
  errorCode: string | null;
  vendorErrorCode: string | null;
  info: string | null;
  faultSince: string | null;
  timestamp: string | null;
  updatedAt: string | null;
  /**
   * Legacy source only: true when `fault` is the real current state; false/absent = unknown.
   * `stateSource` says how it is known: 'script' = the new Auto_reset_plc.py records fault on and off,
   * 'plc' = the head's live PLC state (chargeState in `_plc_data`, as on the Charging page).
   * `liveState` = that live state, or why there is none ("Offline", "PLC ไม่ส่งข้อมูล", …).
   */
  stateKnown?: boolean;
  stateSource?: 'script' | 'plc';
  liveState?: string | null;
}

export interface StationFaultDetail {
  generatedAt: string;
  stationId: string;
  hasFaultData: boolean;
  source: FaultDataSource | null;
  /** Number of days in the window, and the window itself (YYYY-MM-DD, Bangkok, both included). */
  days: number;
  from: string;
  to: string;
  connectors: StationFaultConnector[];
  perDay: { date: string; count: number }[];
  byLabel: { label: string; count: number }[];
  /** Newest first, all episodes started in the window. */
  episodes: FaultEpisodeJson[];
  todayCount: number;
  /**
   * Legacy source only: every message in the window, newest first, as Telegram shows them —
   * including head status texts such as INACTIVE (`fault: false`, not counted).
   */
  log?: {
    at: string;
    connectorId: number;
    text: string;
    fault: boolean;
    /** 'vsecc' = a vSECC fault period (its start) added to the legacy message list. */
    source?: 'vsecc';
    /** "clear" = the fault went off (new script), with how long it lasted when its start is in the window. */
    kind?: 'clear';
    durationSec?: number | null;
    /** Fault messages only: the head's state just before (see FaultEpisodeJson.headStates). */
    headStates?: (HeadStateAtFault | null)[];
    headStatesPending?: true;
    /** Fault messages only: see FaultEpisodeJson.idTags. */
    idTags?: IdTagAtFault[];
  }[];
  /**
   * Where the "head state at fault" column comes from: the StatePLC collection read, or null with
   * the reason when it could not be read (no StatePLC collection configured for the station).
   * `pending` = rows whose head state was still being read when the response was sent (the page asks
   * again a few seconds later; the server keeps reading in the background and caches the results).
   */
  headState?: { collection: string | null; note?: string; pending?: number };
  /**
   * The cabinet's OCPP log (MQTT `OCPP/<OCPPSTATION>/log`, kept by the backend from the first message it saw):
   * topic, first / last message seen (server clock), and why there is no idTag at all when there is none.
   */
  ocppLog?: { topic: string | null; firstSeenAt: string | null; lastSeenAt: string | null; note?: string };
  /** Vector station: vSECC faults are kept (from the vectorState snapshot) and merged into episodes / log. */
  vsecc?: { tracked: true };
}

