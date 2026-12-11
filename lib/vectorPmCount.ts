/**
 * Power-module count for Vector cabinets (Node-RED "Monitor" payload, topic vectorState).
 *
 * Monitor v9 (2026-12-09) counts a Sinexcel module as online only while it answers
 * (~3 s). When the cabinet is idle the Mag cuts the modules' AC, so
 * `power_module.modules.per_group[n].online` drops to 0 and `voltage` / `current`
 * become null. That is "AC off", not "modules missing".
 *
 * Rule: a head's module count is only taken while its modules are powered and have had
 * time to boot. Otherwise the last count taken while powered is kept. So the PM-count
 * alert and the station page do not flap with every charging session, and a module that
 * is really dead stays reported until a later session sees it again.
 *
 * Sources, best first:
 *   1. `power_module.detail` (PM Debug Monitor, Sinexcel 3-PM base): one view per module
 *      and DC bus (CN1 -> head 1, CN2 -> head 2), with the AC feed command (R1 / R2).
 *   2. `power_module.modules.per_group[n].online`. For Sinexcel v9 a null `voltage`
 *      means no module of the group answered (AC off, or silent).
 * TonHe / Phoenix CHARX payloads and pre-v9 Sinexcel never send a null voltage, so for
 * them only the boot grace after a backend restart changes anything.
 *
 * Pure (no imports): used by server/modules/vector.ts and tests/vectorPmCount.test.ts.
 */

/** A head's count is ignored for this long after its modules start answering (they boot one by one). */
export const PM_BOOT_GRACE_MS = 30_000;
/** A count lower than the kept one must hold this long before it replaces it (a module can miss a poll). */
export const PM_DROP_CONFIRM_MS = 10_000;

/** PM Debug Monitor views that mean "this module is not available". */
const NOT_AVAILABLE = new Set(['NO_COMM', 'NO_DATA', 'FAULT', 'AC_OFF']);
/** Views of a module that is not answering. */
const SILENT = new Set(['NO_COMM', 'NO_DATA', 'AC_OFF']);

export type RawPmCount =
  | { kind: 'count'; count: number; from: 'detail' | 'group' }
  | { kind: 'unpowered'; why: 'ac_off' | 'booting' | 'silent' }
  | { kind: 'none' };   // the payload has no per_group entry for this head

function num(v: unknown): number {
  if (v == null) return 0;
  const n = Number(v);
  return isNaN(n) ? 0 : n;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null;

/** From `power_module.detail`; null when there is no usable detail for this head. */
export function countFromDetail(detail: unknown, head: number): RawPmCount | null {
  if (!isObj(detail) || !Array.isArray(detail.modules)) return null;
  if (detail.health === 'stale') return null;            // PM Debug Monitor not running
  const bus = head === 1 ? 'CN1' : 'CN2';
  const mods = (detail.modules as unknown[]).filter(isObj).filter(m => m.bus === bus);
  if (!mods.length) return null;
  if (mods.some(m => m.ac_on === false)) return { kind: 'unpowered', why: 'ac_off' };
  if (mods.some(m => m.view === 'BOOTING')) return { kind: 'unpowered', why: 'booting' };
  // AC command unknown (no R1/R2 seen) and every module silent: AC off and dead look the same.
  if (!mods.some(m => m.ac_on === true) && mods.every(m => SILENT.has(String(m.view)))) {
    return { kind: 'unpowered', why: 'silent' };
  }
  return { kind: 'count', count: mods.filter(m => !NOT_AVAILABLE.has(String(m.view))).length, from: 'detail' };
}

/** From `power_module.modules.per_group[head]`. */
export function countFromGroup(pm: unknown, head: number): RawPmCount {
  const modules: Obj = isObj(pm) && isObj(pm.modules) ? pm.modules : {};
  const groups: Obj = isObj(modules.per_group) ? modules.per_group : {};
  const g = groups[String(head)];
  if (!isObj(g)) return { kind: 'none' };
  // Monitor v9 Sinexcel: voltage is null when no module of the group answered recently.
  if (modules.source === 'sinexcel' && g.voltage === null) return { kind: 'unpowered', why: 'silent' };
  return { kind: 'count', count: num(g.online), from: 'group' };
}

/** What this payload says about one head's modules. */
export function rawPmCount(vp: unknown, head: number): RawPmCount {
  const pm = isObj(vp) ? vp.power_module : undefined;
  const fromGroup = countFromGroup(pm, head);
  if (fromGroup.kind === 'none') return fromGroup;
  return countFromDetail(isObj(pm) ? pm.detail : undefined, head) ?? fromGroup;
}

/** Per (station, head) memory between payloads. */
export interface HeadPmState {
  /** Last count taken while powered: the value to store and alert on. */
  lastKnown?: number;
  /** When the modules started answering this time; undefined while unpowered. */
  liveSince?: number;
  /** When the count first went below lastKnown; undefined while it is not lower. */
  lowerSince?: number;
}

/**
 * Feed one payload's result for a head. Returns the count to store
 * (undefined = nothing known yet: leave the stored count alone). Mutates `st`.
 */
export function resolvePmCount(
  st: HeadPmState, raw: RawPmCount, now: number,
  graceMs = PM_BOOT_GRACE_MS, dropConfirmMs = PM_DROP_CONFIRM_MS,
): number | undefined {
  if (raw.kind !== 'count') {
    st.liveSince = undefined;
    st.lowerSince = undefined;
    return st.lastKnown;
  }
  if (st.liveSince === undefined) st.liveSince = now;
  if (now - st.liveSince < graceMs) return st.lastKnown;

  if (st.lastKnown === undefined || raw.count >= st.lastKnown) {
    st.lastKnown = raw.count;
    st.lowerSince = undefined;
  } else {
    if (st.lowerSince === undefined) st.lowerSince = now;
    if (now - st.lowerSince >= dropConfirmMs) {
      st.lastKnown = raw.count;
      st.lowerSince = undefined;
    }
  }
  return st.lastKnown;
}
