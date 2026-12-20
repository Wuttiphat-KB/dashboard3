/**
 * Charging overview — per-head snapshot served by /api/charging, built from the
 * PLC topic payload (Phoenix shape; the Vector handler writes the same keys).
 * Pure helpers only: imported by the API route and by the page.
 */
import type { StationStatus } from './liveData';
import { NO_DATA, isNoDataState } from './noDataLabels';

export interface ChargingHead {
  head: number;
  /** PLC chargeState, or 'Offline' / a NO_DATA label when the payload isn't live. */
  state: string;
  soc: number;            // %
  powerKw: number;
  maxPowerKw: number;     // head's current power ceiling (PLC maxPower, W → kW); 0 = not reported
  voltage: number;        // presentVoltage, V
  current: number;        // presentCurrent, A
  targetVoltage: number;  // requested by the vehicle, V
  targetCurrent: number;  // requested by the vehicle, A
  cableTempC: number;     // hotter of the two connector sensors
  activeModules: number;  // activeMld
  finishing: boolean;
  evStopped: boolean;     // LX_EvStoppedCharging
  evseStopped: boolean;   // LX_EvseStoppedCharging
  insulationFault: boolean;
  error: string;          // errorMessage while headError ≠ 0
  /**
   * CP (control pilot) state letter A–F now, from `icp<h>` / `CPStatus<h>` (Phoenix eMobCHARGE CpState)
   * or `cpState<h>` (Vector cp_state, e.g. "state_e"). null = not live, not sent, or a value with no letter.
   * E = CP at 0 V (CP shorted to PE / no supply), F = EVSE not available.
   */
  cp: CpLetter | null;
  /** The value `cp` was read from, e.g. "icp 9" or "state_e" ('' when none). */
  cpRaw: string;
}

export type CpLetter = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

/** eMobCHARGE CpState (PLC iCpStateCcs) → letter; same table as components/PlcPanel.tsx (0 = not active → none). */
const CP_NUM: Record<number, CpLetter> = { 1: 'A', 5: 'A', 2: 'B', 6: 'B', 3: 'C', 7: 'C', 9: 'E', 10: 'F' };

/** One head's CP state from a live PLC payload (Phoenix number or Vector "state_x"). */
export function cpStateFromPlc(p: Record<string, unknown>, h: number): { cp: CpLetter | null; raw: string } {
  const vector = p[`cpState${h}`];
  if (typeof vector === 'string' && vector.trim()) {
    const m = /^state_([a-f])$/i.exec(vector.trim());
    return { cp: m ? (m[1].toUpperCase() as CpLetter) : null, raw: vector.trim() };
  }
  for (const k of [`icp${h}`, `CPStatus${h}`]) {
    const v = p[k];
    if (v === undefined || v === null || String(v).trim() === '') continue;
    const n = Number(String(v).trim());
    if (!Number.isFinite(n)) continue;
    return { cp: CP_NUM[n] ?? null, raw: `${k.replace(/\d+$/, '')} ${n}` };
  }
  return { cp: null, raw: '' };
}

export interface ChargingStation {
  /** `zerotierIp` is '' / absent when none is configured — ZerotierCopy then renders nothing. */
  station: {
    id: string; name: string; displayName: string; chargerHeads: number; zerotierIp?: string;
    /** Warranty inputs (see lib/warranty.ts); '' / null when not set. */
    commissioningDate?: string; warrantyYears?: number | null;
  };
  status: StationStatus;
  /** False → station offline or PLC payload stale; head values are blanked. */
  live: boolean;
  /** When the backend last received a PLC payload (ISO), if ever. */
  updatedAt: string | null;
  heads: ChargingHead[];
}

/** PLC values arrive as strings ("43", "360.6") and sometimes "var not found" / null. */
function num(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').trim());
  return Number.isFinite(n) ? n : 0;
}
function flag(v: unknown): boolean {
  return num(v) === 1;
}

/**
 * One head's snapshot. `p` is the PLC payload, or null when it isn't live — then
 * every value is blank and `deadState` ('Offline' or a NO_DATA label) is the state.
 */
export function headFromPlc(p: Record<string, unknown> | null, h: number, deadState: string): ChargingHead {
  if (!p) {
    return {
      head: h, state: deadState, soc: 0, powerKw: 0, maxPowerKw: 0, voltage: 0, current: 0,
      targetVoltage: 0, targetCurrent: 0, cableTempC: 0, activeModules: 0,
      finishing: false, evStopped: false, evseStopped: false, insulationFault: false, error: '',
      cp: null, cpRaw: '',
    };
  }
  const state = String(p[`chargeState${h}`] ?? p[`H${h} chargeState`] ?? NO_DATA.noStateField).trim() || NO_DATA.noStateField;
  const headError = num(p[`head${h}Error`] ?? p[`H${h} Error`]);
  const cp = cpStateFromPlc(p, h);
  return {
    head: h,
    state,
    soc:           num(p[`SOC${h}`] ?? p[`H${h} SOC`]),
    powerKw:       num(p[`powerKw${h}`] ?? p[`H${h} powerKw`]),
    maxPowerKw:    num(p[`maxPower${h}`]) / 1000,
    voltage:       num(p[`presentVoltage${h}`]),
    current:       num(p[`presentCurrent${h}`]),
    targetVoltage: num(p[`targetVoltage${h}`]),
    targetCurrent: num(p[`targetCurrent${h}`]),
    cableTempC:    Math.max(num(p[`temp1Head${h}`]), num(p[`temp2Head${h}`])),
    activeModules: num(p[`activeMld${h}`]),
    finishing:     flag(p[`finishing${h}`]),
    evStopped:     flag(p[`LX_EvStoppedCharging${h}`]),
    evseStopped:   flag(p[`LX_EvseStoppedCharging${h}`]),
    insulationFault: flag(p[`insulationFault${h}`]),
    error:         headError !== 0 ? String(p[`errorMessage${h}`] ?? '').trim() : '',
    cp:            cp.cp,
    cpRaw:         cp.raw,
  };
}

export type ChargeClass = 'charging' | 'session' | 'ready' | 'fault' | 'offline' | 'unknown';

/**
 * Groups the open-ended PLC state strings:
 *   charging — energy flowing
 *   session  — vehicle connected but not (yet / any more) charging: PreCharge, Connected, Finishing…
 *   ready    — free for the next vehicle
 *   fault, offline, unknown
 */
export function classifyState(state: string): ChargeClass {
  const s = state.trim().toLowerCase();
  if (s === 'charging') return 'charging';
  if (s === 'offline') return 'offline';
  if (s === 'n/a' || isNoDataState(state)) return 'unknown';
  if (s.includes('fault') || s.includes('error')) return 'fault';
  if (s === 'ready' || s === 'available' || s === 'idle') return 'ready';
  return 'session';
}

/**
 * Is the head faulted now, judged from its live PLC payload (chargeState, error flag, insulation flag)?
 * `known` is false when the payload isn't live (station offline, PLC feed stale / missing) or has no state.
 */
export function liveHeadFault(h: ChargingHead): { known: boolean; fault: boolean } {
  const cls = classifyState(h.state);
  if (cls === 'offline' || cls === 'unknown') return { known: false, fault: false };
  return { known: true, fault: cls === 'fault' || h.error !== '' || h.insulationFault };
}

/** A vehicle is connected — SOC, power and voltage/current mean something. */
export function hasSession(cls: ChargeClass): boolean {
  return cls === 'charging' || cls === 'session';
}

/**
 * Energy is flowing on this head right now: state "Charging", or power still above 0.5 kW in any state
 * that comes from a live payload (Finishing, PreCharge…). Offline / no-data heads never count.
 * Used to block the Vector "Reset relay" button while a car is charging.
 */
export function isChargingNow(state: string, powerKw: number): boolean {
  const cls = classifyState(state || '');
  if (cls === 'charging') return true;
  return cls !== 'unknown' && cls !== 'offline' && Number.isFinite(powerKw) && powerKw > 0.5;
}

export interface HeadFlag { label: string; tone: 'error' | 'info' }

/** Conditions worth a chip next to the head, without repeating the state or each other. */
export function headFlags(h: ChargingHead): HeadFlag[] {
  const out: HeadFlag[] = [];
  const add = (label: string, tone: HeadFlag['tone']) => {
    const key = label.trim().toLowerCase();
    if (!key || key === h.state.trim().toLowerCase() || out.some(f => f.label.toLowerCase() === key)) return;
    out.push({ label: label.trim(), tone });
  };
  if (h.error) add(h.error, 'error');
  if (h.insulationFault && !h.error.toLowerCase().includes('insulation')) add('Insulation fault', 'error');
  if (h.finishing)   add('Finishing', 'info');
  if (h.evStopped)   add('EV stopped', 'info');
  if (h.evseStopped) add('EVSE stopped', 'info');
  return out;
}

/** Does any head of this cabinet fall in one of these groups? */
export function stationHas(s: ChargingStation, ...groups: ChargeClass[]): boolean {
  return s.heads.some(h => groups.includes(classifyState(h.state)));
}

/**
 * Counts for the KPI row, per cabinet like the filters (a cabinet with one head
 * charging and one free counts under both).
 */
export function summarizeStations(stations: ChargingStation[]) {
  return {
    stations:  stations.length,
    charging:  stations.filter(s => stationHas(s, 'charging')).length,
    available: stations.filter(s => stationHas(s, 'ready')).length,
    fault:     stations.filter(s => stationHas(s, 'fault')).length,
    noData:    stations.filter(s => stationHas(s, 'offline', 'unknown')).length,
  };
}

/** Power being delivered by a station's charging heads. */
export function stationKw(s: ChargingStation): number {
  return s.heads.reduce((t, h) => t + (classifyState(h.state) === 'charging' ? h.powerKw : 0), 0);
}
