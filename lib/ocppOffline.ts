/**
 * OCPP "offline" events of a cabinet — MQTT `OCPP/<OCPPSTATION>/log` ([OFFLINE-LOG], cabinet `helpf/offline_log.py`,
 * spec "log OCPP บน MQTT สำหรับทีม dashboard" 2026-12-17, section 5.7).
 *
 * While the cabinet is cut off from the CSMS it has no OCPP traffic to report, so it publishes `event`
 * messages instead: direction = null, Thai `text`, numeric `data`, `connectorId` for head events.
 *   offlineStart · offlineError · status · meter · card · button · local · offlineEnd
 * When the cabinet's own network was down they arrive later, in order, with `buffered: true` and the real
 * time in `timestamp` (+07:00) — so everything here is ordered by `at` (cabinet clock), never by arrival.
 *
 * Kept (backend server/modules/ocppLog.ts), DB `Station`:
 *   `_ocpp_offline_log`  1 doc per event, unique per (stationId, key) so a message the cabinet sends twice
 *                        (power cut at the wrong moment) is stored once. TTL on receivedAt
 *                        (OCPP_OFFLINE_LOG_RETENTION_DAYS, default 365).
 * Read by GET /api/ocpp-offline/<stationId> (buildOfflinePeriods) → station page tab "OCPP Log".
 *
 * Pure (no Mongo calls except createOcppOfflineIndexes): tests/ocppOffline.test.ts.
 */
import type { Db } from 'mongodb';
import type { OcppIndexSpec } from './ocppLog';

export const COL_OCPP_OFFLINE_LOG = '_ocpp_offline_log';

type Env = Record<string, string | undefined>;

export function ocppOfflineIndexes(env: Env = process.env): OcppIndexSpec[] {
  const ttl = Math.max(1, Number(env.OCPP_OFFLINE_LOG_RETENTION_DAYS) || 365) * 86_400;
  return [
    { collection: COL_OCPP_OFFLINE_LOG, keys: { stationId: 1, key: 1 }, options: { unique: true, name: 'station_key' } },
    { collection: COL_OCPP_OFFLINE_LOG, keys: { stationId: 1, at: -1 }, options: { name: 'station_time' } },
    { collection: COL_OCPP_OFFLINE_LOG, keys: { receivedAt: 1 }, options: { expireAfterSeconds: ttl, name: 'ttl_received' } },
  ];
}

export async function createOcppOfflineIndexes(db: Db, env: Env = process.env): Promise<{ ok: number; failed: string[] }> {
  let ok = 0;
  const failed: string[] = [];
  for (const spec of ocppOfflineIndexes(env)) {
    try {
      await db.collection(spec.collection).createIndex(spec.keys, spec.options);
      ok++;
    } catch (err) {
      failed.push(`${spec.collection}.${spec.options.name}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return { ok, failed };
}

export const OFFLINE_EVENTS = [
  'offlineStart',
  'offlineError',
  'status',
  'meter',
  'card',
  'button',
  'local',
  'offlineEnd',
] as const;
export type OfflineEventName = (typeof OFFLINE_EVENTS)[number];

/** One stored event (collection `_ocpp_offline_log`). */
export interface OcppOfflineEventDoc {
  stationId: string;
  /** dedupe key, unique per station: time + event + connector + hash(text) */
  key: string;
  event: string;
  /** cabinet time of the event (outer `timestamp`, +07:00 → Date) */
  at: Date;
  connectorId: number | null;
  level: string;
  text: string;
  data: Record<string, unknown> | null;
  buffered: boolean;
  /** server time the backend got the MQTT message */
  receivedAt: Date;
}

const toNum = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
};
const toStr = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const toDate = (v: unknown): Date | null => {
  if (typeof v !== 'string' && !(v instanceof Date)) return null;
  const d = new Date(v as string);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** FNV-1a 32-bit, hex. Enough to tell two texts at the same millisecond apart. */
export function textHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function offlineEventKey(at: Date, event: string, connectorId: number | null, text: string): string {
  return `${at.toISOString()}|${event}|${connectorId ?? ''}|${textHash(text)}`;
}

/**
 * MQTT payload (already JSON-parsed) → doc, or null when it is not an offline event
 * (normal OCPP messages have `message`; program warnings have `text` but no `event`).
 */
export function offlineEventDoc(stationId: string, payload: unknown, receivedAt: Date): OcppOfflineEventDoc | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const p = payload as Record<string, unknown>;
  const event = toStr(p.event);
  if (!event) return null;
  if (p.direction !== null && p.direction !== undefined) return null;
  const at = toDate(p.timestamp);
  if (!at) return null;
  const text = typeof p.text === 'string' ? p.text : '';
  const connectorId = toNum(p.connectorId);
  const data = p.data && typeof p.data === 'object' && !Array.isArray(p.data) ? (p.data as Record<string, unknown>) : null;
  return {
    stationId,
    key: offlineEventKey(at, event, connectorId, text),
    event,
    at,
    connectorId,
    level: toStr(p.level) ?? 'INFO',
    text,
    data,
    buffered: p.buffered === true,
    receivedAt,
  };
}

// ---------------------------------------------------------------------------------------------
// Periods

export interface OfflineSegment {
  /** ISO */
  from: string;
  to: string;
  status: string;
}
export interface OfflineMeter {
  at: string;
  voltage: number | null;
  current: number | null;
  powerKW: number | null;
  energyKWh: number | null;
  soc: number | null;
  transactionId: number | null;
  error: string | null;
  suspect: boolean;
}
export interface OfflineConnector {
  connectorId: number;
  statusBefore: string | null;
  statusNow: string | null;
  transactionId: number | null;
  /** kWh delivered while offline (offlineEnd, else first → last meter); null = fewer than 2 readings */
  energyKWh: number | null;
  energySource: 'offlineEnd' | 'meter' | null;
  segments: OfflineSegment[];
  meters: OfflineMeter[];
}
export interface OfflineEventView {
  at: string;
  receivedAt: string;
  event: string;
  connectorId: number | null;
  level: string;
  text: string;
  data: Record<string, unknown> | null;
  buffered: boolean;
}
export interface OfflinePeriod {
  id: string;
  /** ISO, offlineStart time (or offlineSince of offlineEnd, or first event) */
  start: string;
  startKnown: boolean;
  /** ISO or null while open */
  end: string | null;
  /** offlineEnd = reconnected · restart = a new offlineStart came before an end · open = no end seen */
  endKind: 'offlineEnd' | 'restart' | 'open';
  /** open and the cabinet sent an event in the last ONGOING_MS → offline right now */
  ongoing: boolean;
  durationSeconds: number | null;
  /** last message received from the CSMS before the cut (closer to the real cut than `start`) */
  lastCsmsMessage: string | null;
  reason: string | null;
  attempts: number | null;
  /** offlineError: a retry failed for a different reason */
  reasonChanges: { at: string; reason: string | null; attempt: number | null }[];
  cards: number;
  buttons: number;
  locals: number;
  buffered: boolean;
  /** latest time the server received one of this period's events */
  arrivedAt: string | null;
  connectors: OfflineConnector[];
  events: OfflineEventView[];
}

type DocLike = Pick<
  OcppOfflineEventDoc,
  'event' | 'at' | 'connectorId' | 'level' | 'text' | 'data' | 'buffered' | 'receivedAt'
> & { stationId?: string };

interface Working {
  startAt: Date;
  startKnown: boolean;
  docs: DocLike[];
  start?: DocLike;
  end?: DocLike;
  endKind: OfflinePeriod['endKind'];
  endAt: Date | null;
}

const iso = (d: Date) => d.toISOString();

/** An open period counts as "offline now" when its last event is at most this old (meter events come every 60–90 s). */
export const ONGOING_MS = 5 * 60_000;

function connectorsOf(data: Record<string, unknown> | null): Record<string, unknown>[] {
  const c = data?.connectors;
  return Array.isArray(c) ? (c.filter((x) => x && typeof x === 'object') as Record<string, unknown>[]) : [];
}

function meterOf(d: DocLike): OfflineMeter {
  const x = d.data ?? {};
  return {
    at: iso(d.at),
    voltage: toNum(x.voltage),
    current: toNum(x.current),
    powerKW: toNum(x.powerKW),
    energyKWh: toNum(x.energyKWh),
    soc: toNum(x.soc),
    transactionId: toNum(x.transactionId),
    error: toStr(x.error),
    suspect: x.suspect === true,
  };
}

/**
 * Group events into offline periods, newest first.
 * - offlineStart opens a period; another offlineStart before an end closes the open one as `restart`
 *   (the cabinet restarted while offline: its offlineEnd then counts from the restart).
 * - offlineEnd closes it. An offlineEnd with no open period becomes a period from its `offlineSince`.
 * - Events with no open period (offlineStart missed because the backend was down) open a period
 *   with `startKnown: false` at the first such event.
 * `now` closes nothing; it only bounds the last segment of an open period.
 */
export function buildOfflinePeriods(docs: DocLike[], opts: { now?: Date } = {}): OfflinePeriod[] {
  const now = opts.now ?? new Date();
  const sorted = [...docs].sort(
    (a, b) => a.at.getTime() - b.at.getTime() || a.receivedAt.getTime() - b.receivedAt.getTime(),
  );
  const out: Working[] = [];
  let open: Working | null = null;

  for (const d of sorted) {
    if (d.event === 'offlineStart') {
      if (open) {
        open.endKind = 'restart';
        open.endAt = d.at;
        out.push(open);
      }
      open = { startAt: d.at, startKnown: true, docs: [d], start: d, endKind: 'open', endAt: null };
      continue;
    }
    if (d.event === 'offlineEnd') {
      if (!open) {
        const since = toDate(d.data?.offlineSince);
        open = {
          startAt: since && since.getTime() <= d.at.getTime() ? since : d.at,
          startKnown: !!since,
          docs: [],
          endKind: 'open',
          endAt: null,
        };
      }
      open.docs.push(d);
      open.end = d;
      open.endKind = 'offlineEnd';
      open.endAt = d.at;
      out.push(open);
      open = null;
      continue;
    }
    if (!open) open = { startAt: d.at, startKnown: false, docs: [], endKind: 'open', endAt: null };
    open.docs.push(d);
  }
  if (open) out.push(open);

  return out.map((w) => finish(w, now)).reverse();
}

function finish(w: Working, now: Date): OfflinePeriod {
  const startData = w.start?.data ?? null;
  const endData = w.end?.data ?? null;
  const lastAt = w.docs.length ? w.docs[w.docs.length - 1].at : w.startAt;
  // open period: still going if the cabinet sent something recently, else we lost its end
  const ongoing = w.endKind === 'open' && now.getTime() - lastAt.getTime() <= ONGOING_MS;
  const openEnd = w.endAt ?? (ongoing ? now : lastAt);

  // connectors: seed from offlineStart, then status / meter events, then offlineEnd
  const conns = new Map<number, OfflineConnector & { cur: { status: string; since: Date } | null }>();
  const conn = (id: number) => {
    let c = conns.get(id);
    if (!c) {
      c = { connectorId: id, statusBefore: null, statusNow: null, transactionId: null, energyKWh: null, energySource: null, segments: [], meters: [], cur: null };
      conns.set(id, c);
    }
    return c;
  };
  for (const c of connectorsOf(startData)) {
    const id = toNum(c.connectorId);
    if (id === null) continue;
    const x = conn(id);
    x.statusBefore = toStr(c.status);
    x.transactionId = toNum(c.transactionId);
    if (x.statusBefore) x.cur = { status: x.statusBefore, since: w.startAt };
  }
  for (const d of w.docs) {
    if (d.connectorId === null) continue;
    if (d.event === 'status') {
      const x = conn(d.connectorId);
      const from = toStr(d.data?.from);
      const to = toStr(d.data?.to);
      if (!x.cur && from) {
        if (!x.statusBefore) x.statusBefore = from;
        x.cur = { status: from, since: w.startAt };
      }
      if (x.cur && to !== x.cur.status) {
        if (d.at.getTime() > x.cur.since.getTime()) x.segments.push({ from: iso(x.cur.since), to: iso(d.at), status: x.cur.status });
        x.cur = to ? { status: to, since: d.at } : null;
      } else if (!x.cur && to) {
        x.cur = { status: to, since: d.at };
      }
      const txn = toNum(d.data?.transactionId);
      if (txn !== null && x.transactionId === null) x.transactionId = txn;
    } else if (d.event === 'meter') {
      const x = conn(d.connectorId);
      const m = meterOf(d);
      x.meters.push(m);
      if (m.transactionId !== null && x.transactionId === null) x.transactionId = m.transactionId;
    } else {
      conn(d.connectorId);
    }
  }
  for (const c of connectorsOf(endData)) {
    const id = toNum(c.connectorId);
    if (id === null) continue;
    const x = conn(id);
    if (!x.statusBefore) x.statusBefore = toStr(c.statusBefore);
    x.statusNow = toStr(c.statusNow);
    const e = toNum(c.energyKWh);
    if (e !== null) {
      x.energyKWh = e;
      x.energySource = 'offlineEnd';
    }
  }
  const connectors: OfflineConnector[] = [...conns.values()]
    .sort((a, b) => a.connectorId - b.connectorId)
    .map(({ cur, ...x }) => {
      if (cur && openEnd.getTime() > cur.since.getTime()) x.segments.push({ from: iso(cur.since), to: iso(openEnd), status: cur.status });
      if (!x.statusNow && w.endKind === 'offlineEnd' && cur) x.statusNow = cur.status;
      if (x.energyKWh === null) {
        const read = x.meters.filter((m) => m.energyKWh !== null && !m.suspect);
        if (read.length >= 2) {
          x.energyKWh = Math.round((read[read.length - 1].energyKWh! - read[0].energyKWh!) * 1000) / 1000;
          x.energySource = 'meter';
        }
      }
      return x;
    });

  const reasonChanges = w.docs
    .filter((d) => d.event === 'offlineError')
    .map((d) => ({ at: iso(d.at), reason: toStr(d.data?.reason), attempt: toNum(d.data?.attempt) }));
  const count = (e: string) => w.docs.filter((d) => d.event === e).length;
  const received = w.docs.map((d) => d.receivedAt.getTime());
  const duration = toNum(endData?.durationSeconds);

  return {
    id: iso(w.startAt),
    start: iso(w.startAt),
    startKnown: w.startKnown,
    end: w.endAt ? iso(w.endAt) : null,
    endKind: w.endKind,
    ongoing,
    durationSeconds: duration ?? (w.endAt ? Math.round((w.endAt.getTime() - w.startAt.getTime()) / 100) / 10 : null),
    lastCsmsMessage: toStr(startData?.lastCsmsMessage),
    reason: toStr(startData?.reason) ?? toStr(endData?.reason),
    attempts: toNum(endData?.attempts),
    reasonChanges,
    cards: count('card'),
    buttons: count('button'),
    locals: count('local'),
    buffered: w.docs.some((d) => d.buffered),
    arrivedAt: received.length ? iso(new Date(Math.max(...received))) : null,
    connectors,
    events: w.docs.map((d) => ({
      at: iso(d.at),
      receivedAt: iso(d.receivedAt),
      event: d.event,
      connectorId: d.connectorId,
      level: d.level,
      text: d.text,
      data: d.data,
      buffered: d.buffered,
    })),
  };
}

/** GET /api/ocpp-offline/<stationId>?days=7 — station page tab "OCPP Log". */
export interface OcppOfflineResponse {
  stationId: string;
  /** OCPP/<seg>/log of the station, null when its heartbeat topic is not OCPP/<seg>/heartbeat */
  topic: string | null;
  days: number;
  /** window start, ISO: periods that ended (or are still open) after it */
  from: string;
  generatedAt: string;
  /** any log message seen from this station (`_ocpp_log_status`), null = never */
  logStatus: { firstSeenAt: string | null; lastSeenAt: string | null } | null;
  /** oldest offline event kept for the station, null = none at all */
  eventsSince: string | null;
  periods: OfflinePeriod[];
  /** more events than one answer reads: the oldest periods of the window may be missing */
  truncated: boolean;
}

/** 312 → "5 นาที 12 วิ" */
export function thaiDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—';
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h) return `${h} ชม. ${m} นาที`;
  if (m) return r ? `${m} นาที ${r} วิ` : `${m} นาที`;
  return `${r} วิ`;
}
