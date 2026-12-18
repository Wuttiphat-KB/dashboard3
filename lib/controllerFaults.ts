/**
 * Fault topics of the new controller (user, 2026-12-17):
 *
 *   <STATION>/fault/event    fault events
 *   <STATION>/fault/status   current fault state
 *
 * e.g. `TestStation/fault/event`. <STATION> = the station's name in its heartbeat topic
 * (`OCPP/<STATION>/heartbeat` or `<STATION>/heartbeat`).
 *
 * The payload format was not known when this was written, so `normalizeControllerFault` accepts the usual
 * shapes and field names and turns each fault into the CP.py FaultStatus shape that lib/chargerFaults.ts
 * already stores (`_fault_status` / `_fault_status_log`, shown in the Fault tab). Every raw message is also
 * kept in `Station._controller_fault_raw` (30 days) so the mapping can be checked against real data.
 *
 * Pure (no Mongo): used by server/modules/controllerFaults.ts and tests/controllerFaults.test.ts.
 */
import type { CreateIndexesOptions } from 'mongodb';

export const CONTROLLER_FAULT_EVENT_KEY = 'controllerFaultEvent';
export const CONTROLLER_FAULT_STATUS_KEY = 'controllerFaultStatus';
export const COL_CONTROLLER_FAULT_RAW = '_controller_fault_raw';

/** <STATION> from `OCPP/<STATION>/heartbeat` or `<STATION>/heartbeat`; null otherwise. */
export function controllerStationFromHeartbeat(topic: unknown): string | null {
  if (typeof topic !== 'string') return null;
  const m = /^(?:OCPP\/)?([^/+#]+)\/heartbeat$/i.exec(topic.trim());
  return m ? m[1] : null;
}

export function controllerFaultTopics(station: string): Record<string, string> {
  return {
    [CONTROLLER_FAULT_EVENT_KEY]: `${station}/fault/event`,
    [CONTROLLER_FAULT_STATUS_KEY]: `${station}/fault/status`,
  };
}

// ── Payload → CP.py FaultStatus shape ────────────────────────────────────

/** The shape lib/chargerFaults.ts parseFaultMessage reads. */
export interface NormalizedFault {
  connectorId: number;
  fault: boolean;
  timestamp: string;
  status: string | null;
  errorCode: string | null;
  info: string | null;
  vendorId: string | null;
  vendorErrorCode: string | null;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);

/** First present field among `keys` (case-insensitive). */
function field(o: Obj, keys: string[]): unknown {
  const lower = new Map(Object.keys(o).map(k => [k.toLowerCase(), k]));
  for (const k of keys) {
    const real = lower.get(k.toLowerCase());
    if (real !== undefined && o[real] !== null && o[real] !== undefined && o[real] !== '') return o[real];
  }
  return undefined;
}

const text = (v: unknown): string | null =>
  typeof v === 'string' ? (v.trim() || null) : typeof v === 'number' && Number.isFinite(v) ? String(v) : null;

function connectorOf(v: unknown): number | null {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return v;
  if (typeof v === 'string') {
    const m = /(\d+)/.exec(v);   // "1", "H1", "head2", "connector-2"
    if (m) return Number(m[1]);
  }
  return null;
}

const CLEAR_RE = /^(false|0|off|no|clear|cleared|resolved|recovered|normal|ok|inactive|available|end|ended|gone|reset)$/i;
const FAULT_RE = /^(true|1|on|yes|fault|faulted|active|raised|raise|set|alarm|error|start|started|occurred|trip|tripped)$/i;

/** true / false from a boolean, 0/1 or a word; null = cannot tell. */
function faultFlag(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v === 0 ? false : v === 1 ? true : null;
  if (typeof v === 'string') {
    const s = v.trim();
    if (CLEAR_RE.test(s)) return false;
    if (FAULT_RE.test(s)) return true;
  }
  return null;
}

function timeOf(v: unknown, fallback: Date): string {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
    const ms = v < 1e12 ? v * 1000 : v;   // epoch seconds or ms
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof v === 'string' && v.trim()) {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return fallback.toISOString();
}

const K = {
  connector: ['connectorId', 'connector_id', 'ocpp_connector_id', 'connector', 'head', 'headId', 'gun', 'outlet', 'evse', 'evseId', 'evse_id', 'port'],
  fault: ['fault', 'faulted', 'isFault', 'active', 'isActive', 'alarm', 'state', 'event', 'action', 'type'],
  status: ['status', 'connectorStatus', 'chargeState'],
  errorCode: ['errorCode', 'error_code', 'ocpp_error_code', 'error', 'code', 'faultCode', 'fault_code', 'alarmCode'],
  vendorErrorCode: ['vendorErrorCode', 'vendor_error_code', 'vendorCode', 'vendor_code', 'error_id', 'errorId', 'subCode', 'sub_code'],
  info: ['info', 'short_message', 'shortMessage', 'message', 'msg', 'description', 'desc', 'text', 'name', 'faultName', 'fault_name', 'detail'],
  vendorId: ['vendorId', 'vendor_id', 'vendor'],
  time: ['timestamp', 'ts', 'time', 'datetime', 'dateTime', 'date', 'at', 'eventTime', 'event_time'],
};

/**
 * One fault object → NormalizedFault. `inherit` = fields of the enclosing object (connector, time) and
 * `defaultFault` = what to assume when the object does not say (true inside a list of active faults).
 */
function one(o: Obj, inherit: { connectorId: number | null; time: unknown }, defaultFault: boolean | null, now: Date): NormalizedFault | null {
  // BPC event: { event: "raised" | "cleared", code, error_id, ocpp_1_6j, fault: { connector, ocpp_1_6j, ... } } —
  // the nested fault object holds the head (connector) and, on "cleared", the only ocpp_1_6j. Outer fields win.
  const nested = obj(o.fault);
  if (nested) {
    const { fault: _drop, ...outer } = o;
    void _drop;
    o = { ...nested, ...Object.fromEntries(Object.entries(outer).filter(([, v]) => v !== null && v !== undefined)) };
  }
  // BPC flow (error_code_version BPC-EC-1.0): `ocpp_1_6j` holds the exact StatusNotification fields; the
  // controller's own `code` (e.g. VSECC_H1_PE_INOPERATIVE) is kept in info.
  // Not a fault: BPC alarms / status flags (the status topic keeps them out of `faults`, but the flow also sends
  // raised / cleared events for alarms, e.g. AC undervoltage while Mag is open, every few seconds).
  const severity = text(o.severity);
  if (severity && /^(alarm|status|warning|info)$/i.test(severity)) return null;
  const ocpp = obj(o.ocpp_1_6j);
  if (ocpp) {
    const ownCode = text(o.code);
    const merged: Obj = { ...o, ...ocpp };
    const msg = text(ocpp.info) ?? text(field(o, K.info));
    merged.info = ownCode && msg && !msg.includes(ownCode) ? `${msg} (${ownCode})` : msg ?? ownCode;
    delete merged.code;
    delete merged.ocpp_1_6j;
    o = merged;
  }
  const status = text(field(o, K.status));
  let fault: boolean | null = null;
  for (const k of K.fault) {   // first readable one: e.g. `fault: {...}` (object) must not hide `event: "raised"`
    fault = faultFlag(field(o, [k]));
    if (fault !== null) break;
  }
  if (fault === null && status) fault = faultFlag(status) ?? (/fault|error|alarm/i.test(status) ? true : null);
  if (fault === null) fault = defaultFault;
  if (fault === null) return null;
  const connectorId = connectorOf(field(o, K.connector)) ?? inherit.connectorId ?? 0;
  const errorCode = text(field(o, K.errorCode));
  return {
    connectorId,
    fault,
    timestamp: timeOf(field(o, K.time) ?? inherit.time, now),
    status: status ?? (fault ? 'Faulted' : null),
    errorCode: errorCode && errorCode !== 'NoError' ? errorCode : fault ? 'OtherError' : 'NoError',
    info: text(field(o, K.info)),
    vendorId: text(field(o, K.vendorId)),
    vendorErrorCode: text(field(o, K.vendorErrorCode)),
  };
}

/** Lists of active faults, in order of preference (BPC: `faults` = severity fault; `alarms` / `issues` are not used). */
const LIST_KEYS = ['faults', 'activeFaults', 'active_faults', 'errors', 'items', 'events', 'alarms'];

/**
 * Any controller fault payload → the faults in it (CP.py shape), in order. Accepts a single object, an array,
 * `{ connectors: [...] | { "1": {...} } }`, and lists of active faults (`faults`, `active_faults`, `alarms` …,
 * each counted as Faulted unless it says otherwise). An empty list of active faults on the status topic clears
 * the connector it belongs to. Missing connector → 0 (whole cabinet); missing time → `now` (server time).
 */
export function normalizeControllerFault(payload: unknown, kind: 'event' | 'status', now = new Date()): NormalizedFault[] {
  const out: NormalizedFault[] = [];
  const walk = (v: unknown, inherit: { connectorId: number | null; time: unknown }, defaultFault: boolean | null) => {
    if (Array.isArray(v)) { for (const x of v) walk(x, inherit, defaultFault); return; }
    const o = obj(v);
    if (!o) return;
    const here = {
      connectorId: connectorOf(field(o, K.connector)) ?? inherit.connectorId,
      time: field(o, K.time) ?? inherit.time,
    };
    const conns = field(o, ['connectors', 'heads', 'guns', 'evses']);
    if (Array.isArray(conns)) { walk(conns, here, defaultFault); return; }
    const connObj = obj(conns);
    if (connObj) {
      for (const [id, c] of Object.entries(connObj)) walk(c, { connectorId: connectorOf(id) ?? here.connectorId, time: here.time }, defaultFault);
      return;
    }
    const listKey = LIST_KEYS.find(k => Array.isArray(field(o, [k])));
    if (listKey) {
      const list = field(o, [listKey]) as unknown[];
      if (list.length === 0 && kind === 'status') {
        out.push({
          connectorId: here.connectorId ?? 0, fault: false, timestamp: timeOf(here.time, now),
          status: text(field(o, K.status)), errorCode: 'NoError', info: null, vendorId: text(field(o, K.vendorId)), vendorErrorCode: null,
        });
        return;
      }
      for (const x of list) {
        const xo = obj(x) ?? (text(x) ? { code: text(x) } : null);   // ["F01", "F02"]
        if (xo) { const f = one(xo, here, true, now); if (f) out.push(f); }
      }
      return;
    }
    const f = one(o, here, defaultFault, now);
    if (f) out.push(f);
  };
  walk(payload, { connectorId: null, time: undefined }, null);
  return out;
}

export function controllerFaultRawIndexes(env: Record<string, string | undefined> = process.env): { collection: string; keys: Record<string, 1 | -1>; options: CreateIndexesOptions & { name: string } }[] {
  const ttl = Math.max(1, Number(env.CONTROLLER_FAULT_RAW_RETENTION_DAYS) || 30) * 86_400;
  return [
    { collection: COL_CONTROLLER_FAULT_RAW, keys: { stationId: 1, receivedAt: -1 }, options: { name: 'station_time' } },
    { collection: COL_CONTROLLER_FAULT_RAW, keys: { receivedAt: 1 }, options: { expireAfterSeconds: ttl, name: 'ttl_received' } },
  ];
}

/** Time of a whole payload (its top-level timestamp, else `now`). */
export function payloadTime(payload: unknown, now = new Date()): string {
  const o = obj(payload);
  return timeOf(o ? field(o, K.time) : undefined, now);
}

/**
 * The status topic repeats the whole picture every few seconds. Only changes are passed on, as CP.py would send
 * them: fault:true when a (connector, vendorErrorCode / errorCode) appears, fault:false once when a connector has
 * no fault left. The first snapshot after a backend start passes every active fault and clears heads 0–2 that have
 * none (closes periods that ended while the backend was down).
 */
export class ControllerFaultState {
  private readonly active = new Map<string, Map<number, Set<string>>>();
  constructor(private readonly heads: number[] = [0, 1, 2]) {}

  static codeOf(f: NormalizedFault): string {
    return f.vendorErrorCode ?? f.errorCode ?? f.info ?? '?';
  }

  /** A status snapshot of this station has been seen since the backend started. */
  seen(stationId: string): boolean {
    return this.active.has(stationId);
  }

  changes(stationId: string, faults: NormalizedFault[], snapshotTime: string): NormalizedFault[] {
    const first = !this.active.has(stationId);
    const prev = this.active.get(stationId) ?? new Map<number, Set<string>>();
    const next = new Map<number, Set<string>>();
    const out: NormalizedFault[] = [];
    for (const f of faults) {
      if (!f.fault) continue;
      const code = ControllerFaultState.codeOf(f);
      let set = next.get(f.connectorId);
      if (!set) { set = new Set(); next.set(f.connectorId, set); }
      if (set.has(code)) continue;
      set.add(code);
      if (!prev.get(f.connectorId)?.has(code)) out.push(f);
    }
    const heads = new Set([...this.heads, ...prev.keys()]);
    for (const h of heads) {
      if (next.get(h)?.size) continue;
      if (first || prev.get(h)?.size) {
        out.push({ connectorId: h, fault: false, timestamp: snapshotTime, status: 'Available', errorCode: 'NoError', info: null, vendorId: null, vendorErrorCode: null });
      }
    }
    this.active.set(stationId, next);
    return out;
  }
}

/**
 * Event topic → what to pass on. An event reports ONE code; a head is clear only when no code is left on it
 * (the BPC flow's own rule: "Send NoError only when no active issue remains for the same connector").
 * - raised: always passed (the matching status-snapshot row has the same timestamp + vendorErrorCode, so the
 *   `dedupe_message` index keeps one).
 * - cleared: dropped while the station's status topic is seen (the snapshot decides when a head is clear);
 *   without status, passed only when no raised code is left on that connector.
 */
export class ControllerEventGate {
  private readonly active = new Map<string, Map<number, Set<string>>>();

  filter(stationId: string, faults: NormalizedFault[], statusSeen: boolean): NormalizedFault[] {
    let byConn = this.active.get(stationId);
    if (!byConn) { byConn = new Map(); this.active.set(stationId, byConn); }
    const out: NormalizedFault[] = [];
    for (const f of faults) {
      const code = ControllerFaultState.codeOf(f);
      let set = byConn.get(f.connectorId);
      if (!set) { set = new Set(); byConn.set(f.connectorId, set); }
      if (f.fault) { set.add(code); out.push(f); continue; }
      set.delete(code);
      if (!statusSeen && set.size === 0) out.push({ ...f, status: 'Available', errorCode: 'NoError', vendorErrorCode: null, info: null });
    }
    return out;
  }
}
