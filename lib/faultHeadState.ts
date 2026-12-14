/**
 * "What was the head doing when the fault started?" — Available / Preparing / Charging — for the
 * station Fault tab. Pure helpers (no Mongo): imported by the API (lib/faultHeadStateStore.ts) and the page.
 *
 * Source: the station's `StatePLC.<collection>` history. The backend inserts a PLC payload there only
 * when a value changes (server/modules/scriptHb.ts, vector.ts), so the newest snapshot before an instant
 * is the head's state at that instant.
 */
import { classifyState } from './charging';

/** Head state shown in the Fault tab (OCPP-like names, as on the Charging page). */
export type HeadStateName = 'Available' | 'Preparing' | 'Charging' | 'Finishing' | 'Faulted';

export interface HeadStateAtFault {
  head: number;
  state: HeadStateName;
  /** The PLC value it was read from, e.g. "Charging", "PreCharge", "Connected" or "CP 7". */
  raw: string;
  /** Server time of the StatePLC snapshot used (ISO). */
  at: string;
}

/** One StatePLC document (only the fields used). */
export interface PlcSnapshot {
  at: Date;
  payload: Record<string, unknown>;
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').trim());
  return Number.isFinite(n) ? n : NaN;
};

/** eMobCHARGE CpState (PLC iCpStateCcs → icp1/icp2), same table as components/PlcPanel.tsx. */
function fromCpState(cp: number): HeadStateName | null {
  if (cp === 1 || cp === 5) return 'Available';      // A · unplugged
  if (cp === 2 || cp === 3 || cp === 6) return 'Preparing';   // B / C1 · plugged in, not charging yet
  if (cp === 7) return 'Charging';                   // C2 · charging
  if (cp === 9 || cp === 10) return 'Faulted';       // E / F
  return null;
}

/**
 * One head's state in one PLC payload, or null when the payload says nothing usable
 * (no state, "Unknown", "0" = Pi5 failed to read the PLC, "N/A").
 */
export function headStateFromPlc(p: Record<string, unknown>, h: number): { state: HeadStateName; raw: string } | null {
  const raw = String(p[`chargeState${h}`] ?? p[`H${h} chargeState`] ?? '').trim();
  const kw = num(p[`powerKw${h}`] ?? p[`H${h} powerKw`]);
  const cls = raw && raw !== '0' ? classifyState(raw) : 'unknown';
  if (cls === 'charging') return { state: 'Charging', raw };
  if (cls === 'fault') return { state: 'Faulted', raw };
  // Energy flowing whatever the state string says (e.g. a PLC state name the dashboard does not know).
  if (kw > 0.5 && cls !== 'offline') return { state: 'Charging', raw: raw ? `${raw} · ${kw} kW` : `${kw} kW` };
  if (cls === 'ready') return { state: 'Available', raw };
  if (cls === 'session') {
    return { state: /finish|stop|complete|end/i.test(raw) ? 'Finishing' : 'Preparing', raw };
  }
  // No usable chargeState → the CP state, when the payload has it.
  const cp = num(p[`icp${h}`] ?? p[`CPStatus${h}`]);
  const byCp = Number.isFinite(cp) ? fromCpState(cp) : null;
  return byCp ? { state: byCp, raw: `CP ${cp}` } : null;
}

/** How far back a snapshot may be and still count as "the state at the fault". */
export const HEAD_STATE_LOOKBACK_MS = 15 * 60 * 1000;
/** Snapshots up to this long after the fault time still count (PLC / OCPP / server clocks differ a little). */
export const HEAD_STATE_AFTER_MS = 2_000;
/**
 * A Faulted snapshot this close before the fault is the same fault seen first by the PLC: skipped, so the
 * state *before* it is shown. An older Faulted snapshot means the head was already faulted.
 */
export const HEAD_STATE_SAME_FAULT_MS = 60_000;

/**
 * The head's state when a fault started at `at`, from snapshots near that time (any order).
 * null = no usable snapshot in the lookback window (station offline, no StatePLC data).
 */
export function headStateAt(snapshots: PlcSnapshot[], h: number, at: Date): HeadStateAtFault | null {
  const t = at.getTime();
  const sorted = snapshots
    .filter(s => s.at.getTime() <= t + HEAD_STATE_AFTER_MS && s.at.getTime() >= t - HEAD_STATE_LOOKBACK_MS)
    .sort((a, b) => b.at.getTime() - a.at.getTime());
  for (const s of sorted) {
    const r = headStateFromPlc(s.payload, h);
    if (!r) continue;
    if (r.state === 'Faulted' && s.at.getTime() >= t - HEAD_STATE_SAME_FAULT_MS) continue;
    return { head: h, state: r.state, raw: r.raw, at: s.at.toISOString() };
  }
  return null;
}

/** Heads a fault concerns: its own head, or both for connector 0 (whole cabinet). */
export function headsOf(connectorId: number, chargerHeads = 2): number[] {
  if (connectorId >= 1) return [connectorId];
  return Array.from({ length: Math.max(1, chargerHeads) }, (_, i) => i + 1);
}

/** A vehicle was plugged in / charging — the fault hit a customer session. */
export function withVehicle(s: HeadStateName): boolean {
  return s === 'Charging' || s === 'Preparing' || s === 'Finishing';
}
