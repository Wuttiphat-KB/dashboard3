/**
 * Overview card "หัวที่ Faulted ตอนนี้" → list of the heads Faulted now, CP State E first.
 * Pure helpers (no React, no Mongo): the page joins /api/faults `faultedHeads` with /api/charging heads.
 */
import type { ChargingStation, CpLetter } from './charging';
import type { FaultedHeadNow } from './faultSummary';

/** One head's CP state now, or why there is none. */
export interface HeadCp { head: number; cp: CpLetter | null; raw: string; reason: string }

export interface FaultedRow extends FaultedHeadNow {
  name: string;
  /** CP of the head (both heads for connector 0); null = /api/charging not loaded or station not in it. */
  cps: HeadCp[] | null;
  /** Sort group: 0 = State E, 1 = State F, 2 = other CP state, 3 = CP not known. */
  rank: number;
}

/** CP of the head(s) a faulted connector concerns (connector 0 = whole cabinet → every head). */
export function headCps(st: ChargingStation | undefined, connectorId: number): HeadCp[] | null {
  if (!st) return null;
  const heads = connectorId === 0 ? st.heads : st.heads.filter(h => h.head === connectorId);
  return heads.map(h => ({
    head: h.head, cp: h.cp, raw: h.cpRaw,
    // Why there is no letter: payload not live (state is the reason), or the PLC sends no usable CP value.
    reason: !st.live ? h.state : h.cpRaw ? `ค่า CP ${h.cpRaw} ไม่ตรงกับ State ใด` : 'PLC ไม่ได้ส่งค่า CP',
  }));
}

/** 0 = a head in State E, 1 = State F, 2 = another known state, 3 = not known. */
export function cpRank(cps: HeadCp[] | null): number {
  const letters = (cps ?? []).map(c => c.cp);
  if (letters.includes('E')) return 0;
  if (letters.includes('F')) return 1;
  return letters.some(Boolean) ? 2 : 3;
}

/**
 * Rows for the list: State E first, then F, other states, unknown; in a group the newest fault first
 * (no start time last), then station name A-Z, then head.
 * `charging` empty = /api/charging not loaded yet → every CP unknown (cps null).
 */
export function faultedRows(
  heads: FaultedHeadNow[],
  charging: ChargingStation[],
  nameOf: (stationId: string) => string | undefined,
): FaultedRow[] {
  const byId = new Map(charging.map(s => [s.station.id, s]));
  const since = (r: FaultedRow) => (r.since ? new Date(r.since).getTime() : 0);
  return heads.map(h => {
    const cps = charging.length ? headCps(byId.get(h.stationId), h.connectorId) : null;
    return { ...h, name: nameOf(h.stationId) || h.stationId, cps, rank: cpRank(cps) };
  }).sort((a, b) =>
    a.rank - b.rank
    || since(b) - since(a)
    || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })
    || a.connectorId - b.connectorId);
}
