/**
 * Faults reported by the Vector controller itself (vSECC) — fault history from the `vectorState` snapshot.
 *
 * The cabinet's Node-RED "Monitor" flow publishes a snapshot of the vSECC every 2 s (retained; every 1–5 s with the
 * send gate). server/modules/vector.ts keeps only the live values (`_plc_data`, overwritten). This file turns the
 * snapshots into Faulted periods (`Station._vsecc_faults`, 1 doc per period), written by server/modules/vseccFaults.ts
 * and shown in the station Fault tab next to CP.py's FaultStatus (marked "vSECC").
 *
 * Counted as a fault (user's choice 2026-12-15):
 *   err_code      connectors[n].err_code other than VSECCLIB_DC_EVERROR_CODE_TYPE_NO_ERROR      head n
 *   failure       each entry of connectors[n].active_failures                                   head n
 *   estop         estop_active === true or emergency === 0 (emergency loop 1 = OK)             whole cabinet (0)
 *   isolation     isolation.iso<n> present and not 1 (same rule as the PLC tab's insulation fault) head n
 *   imd           isolation.imd_status naming a fault / error / alarm / failure                whole cabinet (0)
 *   temp_sensor   each sensor in temps.faulty (t1, t2 → head 1 · t3, t4 → head 2, as vector.ts maps them)
 *
 * A condition opens a period after it is seen in 2 snapshots in a row (≤ 60 s apart) and closes after it is absent
 * from 2 snapshots in a row: start = first snapshot that had it, end = first snapshot without it. Times are the
 * server's receive times (cabinet clocks can be wrong). A retained snapshot from an offline cabinet opens nothing.
 *
 * Pure (no Mongo): used by the backend module, /api/faults/[id] and tests/vseccFaults.test.ts.
 */
import type { CreateIndexesOptions } from 'mongodb';
import type { FaultEpisode } from './faultSummary';

export const COL_VSECC_FAULTS = '_vsecc_faults';

export type VseccFaultKind = 'err_code' | 'failure' | 'estop' | 'isolation' | 'imd' | 'temp_sensor';

export interface VseccCondition {
  /** 1 / 2 = head, 0 = whole cabinet. */
  connectorId: number;
  kind: VseccFaultKind;
  code: string;
}

export const conditionKey = (c: VseccCondition) => `${c.connectorId}|${c.kind}|${c.code}`;

const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const NO_ERROR = 'VSECCLIB_DC_EVERROR_CODE_TYPE_NO_ERROR';

/** One active_failures entry as a code: a string, a number, or an object's code / name / id / type. */
function failureCode(f: unknown): string | null {
  if (typeof f === 'string') return f.trim() || null;
  if (typeof f === 'number' && Number.isFinite(f)) return String(f);
  const o = obj(f);
  if (!o) return null;
  for (const k of ['code', 'name', 'id', 'type', 'failure', 'error', 'description']) {
    const v = o[k];
    if ((typeof v === 'string' && v.trim()) || (typeof v === 'number' && Number.isFinite(v))) return String(v).trim();
  }
  const s = JSON.stringify(o);
  return s && s !== '{}' ? s.slice(0, 120) : null;
}

const TEMP_HEAD: Record<string, number> = { t1: 1, t2: 1, t3: 2, t4: 2 };

/** Faults present in one vectorState snapshot (deduplicated). */
export function vseccConditions(payload: unknown): VseccCondition[] {
  const vp = obj(payload);
  if (!vp) return [];
  const out = new Map<string, VseccCondition>();
  const add = (c: VseccCondition) => out.set(conditionKey(c), c);
  const connectors = obj(vp.connectors) ?? {};
  for (const n of [1, 2]) {
    const c = obj(connectors[String(n)]);
    if (!c) continue;
    const err = typeof c.err_code === 'string' ? c.err_code.trim() : '';
    if (err && err !== NO_ERROR) add({ connectorId: n, kind: 'err_code', code: err });
    if (Array.isArray(c.active_failures)) {
      for (const f of c.active_failures) {
        const code = failureCode(f);
        if (code) add({ connectorId: n, kind: 'failure', code });
      }
    }
  }
  if (vp.estop_active === true || vp.emergency === 0 || vp.emergency === '0') {
    add({ connectorId: 0, kind: 'estop', code: 'EMERGENCY_STOP' });
  }
  const iso = obj(vp.isolation);
  if (iso) {
    for (const n of [1, 2]) {
      const raw = iso[`iso${n}`];
      const v = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
      if (Number.isFinite(v) && v !== 1) add({ connectorId: n, kind: 'isolation', code: 'ISOLATION_FAULT' });
    }
    if (typeof iso.imd_status === 'string' && /fault|error|alarm|fail/i.test(iso.imd_status)) {
      add({ connectorId: 0, kind: 'imd', code: `IMD_${iso.imd_status.trim().toUpperCase()}` });
    }
  }
  const temps = obj(vp.temps);
  if (temps && Array.isArray(temps.faulty)) {
    for (const t of temps.faulty) {
      const name = String(t).trim().toLowerCase();
      if (!name) continue;
      add({ connectorId: TEMP_HEAD[name] ?? 0, kind: 'temp_sensor', code: `TEMP_SENSOR_${name.toUpperCase()}` });
    }
  }
  return [...out.values()];
}

/** Snapshots further apart than this do not count as "in a row". */
export const VSECC_CONSECUTIVE_MS = 60_000;

interface KeyState {
  cond: VseccCondition;
  firstSeen: number;
  lastSeen: number;
  confirmed: boolean;
  absentAt: number | null;
}

export interface VseccOpened { cond: VseccCondition; start: Date }
export interface VseccClosed { cond: VseccCondition; start: Date; end: Date; endUnknown: boolean }

/** Per station: conditions pending / open, decided snapshot by snapshot. */
export class VseccFaultTracker {
  private readonly stations = new Map<string, { lastAt: number; keys: Map<string, KeyState> }>();

  private station(id: string) {
    let st = this.stations.get(id);
    if (!st) { st = { lastAt: 0, keys: new Map() }; this.stations.set(id, st); }
    return st;
  }

  /** A period still open in Mongo (backend restart). */
  seedOpen(stationId: string, cond: VseccCondition, start: Date, lastSeen: Date): void {
    this.station(stationId).keys.set(conditionKey(cond), {
      cond, firstSeen: start.getTime(), lastSeen: lastSeen.getTime(), confirmed: true, absentAt: null,
    });
  }

  /** Open periods of a station (for tests / touch updates). */
  openKeys(stationId: string): string[] {
    return [...(this.stations.get(stationId)?.keys.values() ?? [])].filter(k => k.confirmed).map(k => conditionKey(k.cond));
  }

  update(stationId: string, conds: VseccCondition[], now: number): { opened: VseccOpened[]; closed: VseccClosed[] } {
    const st = this.station(stationId);
    const prevAt = st.lastAt;
    const inRow = prevAt > 0 && now - prevAt <= VSECC_CONSECUTIVE_MS;
    const present = new Map(conds.map(c => [conditionKey(c), c]));
    const opened: VseccOpened[] = [];
    const closed: VseccClosed[] = [];

    for (const [key, cond] of present) {
      const ks = st.keys.get(key);
      if (!ks) {
        st.keys.set(key, { cond, firstSeen: now, lastSeen: now, confirmed: false, absentAt: null });
      } else if (ks.confirmed) {
        ks.lastSeen = now;
        ks.absentAt = null;
      } else if (inRow && ks.lastSeen === prevAt) {
        ks.confirmed = true;
        ks.lastSeen = now;
        opened.push({ cond: ks.cond, start: new Date(ks.firstSeen) });
      } else {
        ks.firstSeen = now;
        ks.lastSeen = now;
      }
    }
    for (const [key, ks] of st.keys) {
      if (present.has(key)) continue;
      if (!ks.confirmed) { st.keys.delete(key); continue; }
      if (ks.absentAt === null) { ks.absentAt = now; continue; }
      closed.push({
        cond: ks.cond,
        start: new Date(ks.firstSeen),
        end: new Date(ks.absentAt),
        endUnknown: ks.absentAt - ks.lastSeen > VSECC_CONSECUTIVE_MS,
      });
      st.keys.delete(key);
    }
    st.lastAt = now;
    return { opened, closed };
  }
}

// ── Labels / read side ───────────────────────────────────────────────────

export const VSECC_KIND_TEXT: Record<VseccFaultKind, string> = {
  err_code: 'vSECC err_code ของหัว',
  failure: 'vSECC active_failures',
  estop: 'ปุ่มฉุกเฉิน (E-stop) ถูกกด / วงจรฉุกเฉินตัด',
  isolation: 'ฉนวนผิดปกติ (isolation ของหัว)',
  imd: 'IMD รายงานผิดปกติ',
  temp_sensor: 'เซนเซอร์อุณหภูมิสายชาร์จเสีย',
};

/** Shorter display code: drops the VSECCLIB_ / VSECCLIB_DC_ prefix of err_code values. */
export function vseccShortCode(code: string): string {
  return code.replace(/^VSECCLIB_(DC_)?/, '');
}

/** A `_vsecc_faults` doc as read back. */
export interface VseccFaultDoc {
  stationId: string;
  connectorId: number;
  kind: VseccFaultKind;
  code: string;
  start: Date;
  end?: Date | null;
  open?: boolean;
  endUnknown?: boolean;
}

/** A `_vsecc_faults` doc as a Fault tab episode (label "vSECC · <code>", source 'vsecc'). */
export function vseccEpisode(d: VseccFaultDoc, now: Date): FaultEpisode {
  const open = d.open === true;
  const end = open ? null : d.end instanceof Date ? d.end : null;
  const code = vseccShortCode(d.code);
  return {
    stationId: d.stationId,
    connectorId: d.connectorId,
    start: d.start,
    end,
    open,
    endUnknown: !open && (d.endUnknown === true || !end),
    durationSec: Math.max(0, Math.round(((end ?? now).getTime() - d.start.getTime()) / 1000)),
    errorCode: code,
    vendorErrorCodes: [],
    info: VSECC_KIND_TEXT[d.kind] ?? d.kind,
    label: `vSECC · ${code}`,
    source: 'vsecc',
  };
}

type Env = Record<string, string | undefined>;

export function vseccFaultIndexes(env: Env = process.env): { collection: string; keys: Record<string, 1 | -1>; options: CreateIndexesOptions & { name: string } }[] {
  const ttl = Math.max(1, Number(env.VSECC_FAULT_RETENTION_DAYS) || 365) * 86_400;
  return [
    { collection: COL_VSECC_FAULTS, keys: { stationId: 1, start: -1 }, options: { name: 'station_start' } },
    { collection: COL_VSECC_FAULTS, keys: { stationId: 1, key: 1 }, options: { unique: true, partialFilterExpression: { open: true }, name: 'one_open_per_key' } },
    { collection: COL_VSECC_FAULTS, keys: { open: 1 }, options: { name: 'open' } },
    { collection: COL_VSECC_FAULTS, keys: { start: 1 }, options: { expireAfterSeconds: ttl, name: 'ttl_start' } },
  ];
}
