/**
 * OCPP 1.6J message log of a cabinet — MQTT `OCPP/<OCPPSTATION>/log` (cabinet code `helpf/ocpp_log_mqtt.py`,
 * `[OCPP-LOG-MQTT]`; spec "log OCPP บน MQTT สำหรับทีม dashboard", 2026-12-15).
 *
 * The cabinet publishes every OCPP message it exchanges with the CSMS, one JSON per MQTT message, QoS 1
 * (spec 2026-12-17; QoS 0 before — the backend subscribes with QoS 1),
 * NOT retained: what arrives while the backend is down is lost, so the dashboard keeps what it needs itself.
 *
 *   payload  { timestamp: "2026-12-15T10:20:00.500+07:00", station, level, direction: "send" | "receive" | null,
 *              uniqueId?, action?, message?: [2, id, action, payload] | [3, id, payload] | [4, id, code, desc, details],
 *              text? }
 *   Outer `timestamp` = cabinet clock with +07:00; times inside `message` are UTC (OCPP). Answers (3 / 4) carry
 *   no action: it is taken from the call with the same uniqueId (sent by the other side, < 1 s before).
 *
 * Kept (backend server/modules/ocppLog.ts), DB `Station`:
 *   `_ocpp_tx_log`      1 doc per message of Authorize, StartTransaction, StopTransaction, RemoteStartTransaction,
 *                       RemoteStopTransaction (call, answer or error) — who charged, which transaction, kWh, why it stopped.
 *   `_ocpp_log_status`  1 doc per station: first / last log message seen (any action), so the page knows since when
 *                       a station is covered.
 * Heartbeat, MeterValues, StatusNotification … are not stored. `event` messages sent while the cabinet is cut off
 * from the CSMS (offlineStart … offlineEnd) → `_ocpp_offline_log`, see lib/ocppOffline.ts.
 *
 * Pure functions (no Mongo): used by the backend, /api/faults/[id] and tests/ocppLog.test.ts.
 */
import type { CreateIndexesOptions, Db } from 'mongodb';

export const OCPP_LOG_KEY = 'ocppLog';
export const COL_OCPP_TX_LOG = '_ocpp_tx_log';
export const COL_OCPP_LOG_STATUS = '_ocpp_log_status';

export const TX_ACTIONS = ['Authorize', 'StartTransaction', 'StopTransaction', 'RemoteStartTransaction', 'RemoteStopTransaction'] as const;
export type TxAction = typeof TX_ACTIONS[number];
export const isTxAction = (a: unknown): a is TxAction => typeof a === 'string' && (TX_ACTIONS as readonly string[]).includes(a);

export function ocppLogTopic(ocppStation: string): string {
  return `OCPP/${ocppStation}/log`;
}

// ── Parsing ──────────────────────────────────────────────────────────────

const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const date = (v: unknown): Date | null => {
  if (typeof v !== 'string' || !v.trim()) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

export interface OcppLogMessage {
  /** Outer `timestamp`: when the cabinet logged the message (cabinet clock). */
  at: Date;
  direction: 'send' | 'receive' | null;
  /** 2 = call, 3 = answer, 4 = error answer; null = no OCPP frame (broken message or a program warning in `text`). */
  type: 2 | 3 | 4 | null;
  uniqueId: string | null;
  action: string | null;
  /** Payload of a call or an answer. */
  data: Record<string, unknown> | null;
  /** Error code of an error answer. */
  errorCode: string | null;
}

/** null = not a usable log message (not an object, or no valid `timestamp`). */
export function parseOcppLog(payload: unknown): OcppLogMessage | null {
  const p = obj(payload);
  if (!p) return null;
  const at = date(p.timestamp);
  if (!at) return null;
  const direction = p.direction === 'send' || p.direction === 'receive' ? p.direction : null;
  const out: OcppLogMessage = {
    at, direction, type: null, uniqueId: text(p.uniqueId), action: text(p.action), data: null, errorCode: null,
  };
  const m = p.message;
  if (!Array.isArray(m)) return out;
  if (m[0] === 2) {
    out.type = 2;
    out.uniqueId = text(m[1]) ?? out.uniqueId;
    out.action = text(m[2]) ?? out.action;
    out.data = obj(m[3]);
  } else if (m[0] === 3) {
    out.type = 3;
    out.uniqueId = text(m[1]) ?? out.uniqueId;
    out.data = obj(m[2]);
  } else if (m[0] === 4) {
    out.type = 4;
    out.uniqueId = text(m[1]) ?? out.uniqueId;
    out.errorCode = text(m[2]) ?? 'CALLERROR';
  }
  return out;
}

// ── Pairing answers with their call ──────────────────────────────────────

export interface PendingCall {
  action: TxAction;
  at: Date;
  data: Record<string, unknown> | null;
}

/**
 * Calls of the kept actions waiting for their answer, per (station, uniqueId). A call not answered within
 * `ttlMs` is forgotten (cabinets that number their messages may reuse an id after a restart).
 */
export class PendingCalls {
  private readonly calls = new Map<string, PendingCall & { t: number }>();
  constructor(private readonly ttlMs = 2 * 60_000, private readonly max = 20_000) {}

  remember(stationId: string, uniqueId: string, call: PendingCall, now = Date.now()): void {
    if (this.calls.size >= this.max) this.prune(now);
    if (this.calls.size >= this.max) this.calls.delete(this.calls.keys().next().value as string);
    this.calls.set(`${stationId}|${uniqueId}`, { ...call, t: now });
  }

  /** The call this answer belongs to (and forgets it), or null. */
  take(stationId: string, uniqueId: string, now = Date.now()): PendingCall | null {
    const k = `${stationId}|${uniqueId}`;
    const c = this.calls.get(k);
    if (!c) return null;
    this.calls.delete(k);
    if (now - c.t > this.ttlMs) return null;
    return { action: c.action, at: c.at, data: c.data };
  }

  get size(): number { return this.calls.size; }

  private prune(now: number): void {
    for (const [k, c] of this.calls) if (now - c.t > this.ttlMs) this.calls.delete(k);
  }
}

// ── What is stored ───────────────────────────────────────────────────────

/** One `_ocpp_tx_log` doc (the backend adds `receivedAt`, server clock). */
export interface TxRecord {
  stationId: string;
  action: TxAction;
  kind: 'call' | 'result' | 'error';
  direction: 'send' | 'receive' | null;
  uniqueId: string;
  /**
   * Cabinet-clock time of the event: the OCPP `timestamp` of Start/StopTransaction (when the transaction
   * started / stopped), else when the cabinet logged the message.
   */
  at: Date;
  /** Outer `timestamp` of the log message. */
  logAt: Date;
  connectorId?: number;
  idTag?: string;
  transactionId?: number;
  /** Answer: idTagInfo.status (Authorize / Start / Stop) or status (RemoteStart / RemoteStop); error: the error code. */
  status?: string;
  /** Wh, as in OCPP StartTransaction / StopTransaction. */
  meterStart?: number;
  meterStop?: number;
  reason?: string;
}

function pick(rec: TxRecord, data: Record<string, unknown> | null): void {
  if (!data) return;
  const c = num(data.connectorId);
  if (c !== null) rec.connectorId = c;
  const tag = text(data.idTag);
  if (tag !== null) rec.idTag = tag;
  const tx = num(data.transactionId);
  if (tx !== null) rec.transactionId = tx;
}

/**
 * The doc to keep for a log message, or null when it is not one of the kept actions. `call` = the call an
 * answer belongs to (PendingCalls.take), null for a call or an unmatched answer.
 */
export function txRecord(stationId: string, msg: OcppLogMessage, call: PendingCall | null): TxRecord | null {
  if (!msg.uniqueId) return null;
  if (msg.type === 2) {
    if (!isTxAction(msg.action)) return null;
    const d = msg.data;
    const own = msg.action === 'StartTransaction' || msg.action === 'StopTransaction' ? date(d?.timestamp) : null;
    const rec: TxRecord = {
      stationId, action: msg.action, kind: 'call', direction: msg.direction, uniqueId: msg.uniqueId,
      at: own ?? msg.at, logAt: msg.at,
    };
    pick(rec, d);
    const ms = num(d?.meterStart);
    if (ms !== null) rec.meterStart = ms;
    const me = num(d?.meterStop);
    if (me !== null) rec.meterStop = me;
    const reason = text(d?.reason);
    if (reason !== null) rec.reason = reason;
    return rec;
  }
  if ((msg.type === 3 || msg.type === 4) && call) {
    const rec: TxRecord = {
      stationId, action: call.action, kind: msg.type === 3 ? 'result' : 'error', direction: msg.direction,
      uniqueId: msg.uniqueId, at: msg.at, logAt: msg.at,
    };
    pick(rec, call.data);   // the call's connector / idTag, so an answer row can be read on its own
    if (msg.type === 3) {
      const tx = num(msg.data?.transactionId);
      if (tx !== null) rec.transactionId = tx;
      const status = text(obj(msg.data?.idTagInfo)?.status) ?? text(msg.data?.status);
      if (status !== null) rec.status = status;
    } else if (msg.errorCode) {
      rec.status = msg.errorCode;
    }
    return rec;
  }
  return null;
}

type Env = Record<string, string | undefined>;

export interface OcppIndexSpec {
  collection: string;
  keys: Record<string, 1 | -1>;
  options: CreateIndexesOptions & { name: string };
}

export function ocppLogIndexes(env: Env = process.env): OcppIndexSpec[] {
  const ttl = Math.max(1, Number(env.OCPP_TX_LOG_RETENTION_DAYS) || 365) * 86_400;
  return [
    { collection: COL_OCPP_TX_LOG, keys: { stationId: 1, at: -1 }, options: { name: 'station_time' } },
    { collection: COL_OCPP_TX_LOG, keys: { stationId: 1, transactionId: 1 }, options: { name: 'station_txn' } },
    { collection: COL_OCPP_TX_LOG, keys: { receivedAt: 1 }, options: { expireAfterSeconds: ttl, name: 'ttl_received' } },
    { collection: COL_OCPP_LOG_STATUS, keys: { stationId: 1 }, options: { unique: true, name: 'station' } },
  ];
}

/** Idempotent. Returns the specs that could not be created. */
export async function createOcppLogIndexes(db: Db, env: Env = process.env): Promise<{ ok: number; failed: string[] }> {
  let ok = 0;
  const failed: string[] = [];
  for (const spec of ocppLogIndexes(env)) {
    try {
      await db.collection(spec.collection).createIndex(spec.keys, spec.options);
      ok++;
    } catch (err) {
      failed.push(`${spec.collection}.${spec.options.name}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return { ok, failed };
}

// ── Read side: sessions and the idTag at a fault ─────────────────────────

/** A `_ocpp_tx_log` doc as read back (fields may be missing or null). */
export interface TxRow {
  action: string;
  kind: string;
  uniqueId?: string | null;
  at: Date;
  connectorId?: number | null;
  idTag?: string | null;
  transactionId?: number | null;
  status?: string | null;
  meterStart?: number | null;
  meterStop?: number | null;
  reason?: string | null;
}

export interface OcppSession {
  connectorId: number | null;
  idTag: string | null;
  transactionId: number | null;
  /** Cabinet clock (OCPP timestamps of Start / StopTransaction). */
  start: Date;
  stop: Date | null;
  meterStart: number | null;
  meterStop: number | null;
  reason: string | null;
  /** idTagInfo.status the CSMS answered to StartTransaction (null = answer not seen). */
  status: string | null;
}

export interface OcppAttempt {
  action: 'Authorize' | 'RemoteStartTransaction';
  /** RemoteStartTransaction may name the connector; Authorize never does. */
  connectorId: number | null;
  idTag: string;
  at: Date;
  /** Authorize: idTagInfo.status · RemoteStart: Accepted / Rejected (null = answer not seen). */
  status: string | null;
}

export interface TxModel { sessions: OcppSession[]; attempts: OcppAttempt[] }

const v = <T>(x: T | null | undefined): T | null => (x === undefined ? null : x);

/** Rows (any order) → transactions and start requests. StopTransaction with id 0 or of an unseen start is ignored. */
export function buildTxModel(rows: TxRow[]): TxModel {
  const sorted = [...rows].sort((a, b) => a.at.getTime() - b.at.getTime());
  const sessions: OcppSession[] = [];
  const startByUid = new Map<string, OcppSession>();
  const attemptByUid = new Map<string, OcppAttempt>();
  const attempts: OcppAttempt[] = [];

  for (const r of sorted) {
    if (r.kind !== 'call') continue;
    if (r.action === 'StartTransaction') {
      const s: OcppSession = {
        connectorId: v(r.connectorId), idTag: v(r.idTag), transactionId: null, start: r.at, stop: null,
        meterStart: v(r.meterStart), meterStop: null, reason: null, status: null,
      };
      sessions.push(s);
      if (r.uniqueId) startByUid.set(r.uniqueId, s);
    } else if ((r.action === 'Authorize' || r.action === 'RemoteStartTransaction') && r.idTag) {
      const a: OcppAttempt = {
        action: r.action, connectorId: r.action === 'RemoteStartTransaction' ? v(r.connectorId) : null,
        idTag: r.idTag, at: r.at, status: null,
      };
      attempts.push(a);
      if (r.uniqueId) attemptByUid.set(r.uniqueId, a);
    }
  }
  for (const r of sorted) {
    if (r.kind === 'call' || !r.uniqueId) continue;
    if (r.action === 'StartTransaction') {
      const s = startByUid.get(r.uniqueId);
      if (!s) continue;
      if (r.kind === 'result' && r.transactionId != null) s.transactionId = r.transactionId;
      s.status = v(r.status);
    } else {
      const a = attemptByUid.get(r.uniqueId);
      if (a) a.status = v(r.status);
    }
  }
  for (const r of sorted) {
    if (r.kind !== 'call' || r.action !== 'StopTransaction' || !r.transactionId) continue;
    const t = r.at.getTime();
    let best: OcppSession | null = null;
    for (const s of sessions) {
      if (s.transactionId !== r.transactionId || s.stop || s.start.getTime() > t + 60_000) continue;
      if (!best || s.start > best.start) best = s;
    }
    if (!best) continue;
    best.stop = r.at;
    best.meterStop = v(r.meterStop);
    best.reason = v(r.reason);
    if (!best.idTag && r.idTag) best.idTag = r.idTag;
  }
  return { sessions, attempts };
}

/** A fault seen up to this long after a StopTransaction still belongs to that session (the fault often ends it). */
export const SESSION_STOP_GRACE_MS = 60_000;
/** A StartTransaction logged up to this long after the fault time still counts (clocks, logging order). */
export const SESSION_START_GRACE_MS = 5_000;
/** A session without StopTransaction counts as running for at most this long (or until the next start on its head). */
export const SESSION_OPEN_MAX_MS = 24 * 60 * 60_000;
/** Authorize / RemoteStartTransaction this long before a fault, with no transaction started since, is shown. */
export const ATTEMPT_WINDOW_MS = 10 * 60_000;

export interface IdTagAtFault {
  idTag: string;
  connectorId: number | null;
  /** session = a transaction was running · remoteStart / authorize = a start was asked shortly before, no transaction yet. */
  via: 'session' | 'remoteStart' | 'authorize';
  /** Session start, or when the start was asked (ISO, cabinet clock). */
  at: string;
  transactionId?: number | null;
  /** CSMS answer: idTagInfo.status (session / Authorize) or Accepted / Rejected (RemoteStart). */
  status?: string | null;
  stop?: string | null;
  /** (meterStop − meterStart) / 1000 when the session has both. */
  kwh?: number | null;
  reason?: string | null;
}

const onHead = (c: number | null, connectorId: number) => c !== null && (connectorId === 0 ? c >= 0 : c === connectorId);

/**
 * Who was at the charger when a fault started on `connectorId` (0 = whole cabinet → every head) at `at`:
 * the transaction running on that head (one per head), else the newest Authorize / RemoteStartTransaction of the
 * last 10 minutes that no transaction followed. [] = nothing found.
 */
export function idTagsAtFault(model: TxModel, connectorId: number, at: Date): IdTagAtFault[] {
  const t = at.getTime();
  const startedBetween = (from: number, test: (s: OcppSession) => boolean) =>
    model.sessions.some(s => s.start.getTime() > from && s.start.getTime() <= t + SESSION_START_GRACE_MS && test(s));

  const running = new Map<number, OcppSession>();
  for (const s of model.sessions) {
    if (!s.idTag || !onHead(s.connectorId, connectorId)) continue;
    const st = s.start.getTime();
    if (st > t + SESSION_START_GRACE_MS) continue;
    if (s.stop) {
      if (s.stop.getTime() < t - SESSION_STOP_GRACE_MS) continue;
    } else if (t - st > SESSION_OPEN_MAX_MS || startedBetween(st, o => o !== s && o.connectorId === s.connectorId && o.start.getTime() <= t)) {
      continue;
    }
    const prev = running.get(s.connectorId as number);
    if (!prev || s.start > prev.start) running.set(s.connectorId as number, s);
  }
  if (running.size) {
    return [...running.values()]
      .sort((a, b) => (a.connectorId ?? 0) - (b.connectorId ?? 0))
      .map(s => ({
        idTag: s.idTag as string,
        connectorId: s.connectorId,
        via: 'session' as const,
        at: s.start.toISOString(),
        transactionId: s.transactionId,
        status: s.status,
        stop: s.stop ? s.stop.toISOString() : null,
        kwh: s.meterStart !== null && s.meterStop !== null && s.meterStop >= s.meterStart ? (s.meterStop - s.meterStart) / 1000 : null,
        reason: s.reason,
      }));
  }

  let best: OcppAttempt | null = null;
  for (const a of model.attempts) {
    const at0 = a.at.getTime();
    if (at0 > t + SESSION_START_GRACE_MS || at0 < t - ATTEMPT_WINDOW_MS) continue;
    if (a.action === 'RemoteStartTransaction') {
      if (a.connectorId !== null && connectorId !== 0 && a.connectorId !== connectorId) continue;
      const head = a.connectorId ?? (connectorId || null);
      if (startedBetween(at0, s => head === null || s.connectorId === head)) continue;
    } else if (startedBetween(at0, s => s.idTag === a.idTag)) {
      continue;
    }
    if (!best || a.at > best.at) best = a;
  }
  if (!best) return [];
  return [{
    idTag: best.idTag,
    connectorId: best.connectorId,
    via: best.action === 'Authorize' ? 'authorize' : 'remoteStart',
    at: best.at.toISOString(),
    status: best.status,
  }];
}
