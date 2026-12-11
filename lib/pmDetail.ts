/**
 * Per-module power-module data for Vector cabinets: `power_module.detail` in the Node-RED
 * Monitor v9 payload. It is filled from "PM Debug Monitor" (Sinexcel 3-PM cabinets) and is
 * null on cabinets that don't run it.
 *
 * server/modules/vector.ts stores normalizePmDetail(...) in Station._pm_data.detail together
 * with the PM head cache (about every 5 s); /api/dashboard/[id] returns it through
 * pmDetailView(); components/PowerModulePanel.tsx shows one row per module under its head.
 *
 * Pure (no imports): used by the backend, the API route, the client and tests.
 */

export interface PmModule {
  name:     string;          // "PM1"
  addr:     number | null;   // CAN address
  bus:      string | null;   // DC bus: "CN1" -> head 1, "CN2" -> head 2
  acFeed:   string | null;   // "R1" / "R2"
  acOn:     boolean | null;  // last AC command on that feed (not contactor feedback); null = unknown
  state:    string | null;   // as PM Debug Monitor reports it
  view:     string | null;   // state, but NO_COMM / NO_DATA read AC_OFF while AC is off, BOOTING just after
  v:        number | null;
  i:        number | null;
  kw:       number | null;
  loadPct:  number | null;
  faults:   string[];
  warnings: string[];
  ageS:     number | null;   // age of the module's last answer, seconds
}

export interface PmDetail {
  health:       string | null;  // stale | fault | no_comm | delivering | ac_off | booting | ready
  delivering:   number;
  total:        number;
  totalKw:      number | null;
  totalA:       number | null;
  r6Closed:     boolean | null; // true = CN1 and CN2 buses joined: modules of both buses can feed one head
  problems:     string[];
  snapshotAgeS: number | null;
  timeTh:       string | null;  // PM Debug Monitor snapshot time, site time (UTC+7)
  modules:      PmModule[];
}

/** What the API sends: the stored detail, when it was stored, and whether it is current. */
export interface PmDetailView extends PmDetail {
  receivedAt: string | null;
  live:       boolean;
}

/** Stored detail older than this is shown as not current. */
export const PM_DETAIL_FRESH_MS = 30_000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null;

function numOrNull(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
const strOrNull = (v: unknown): string | null => (v == null || v === '' ? null : String(v));
const boolOrNull = (v: unknown): boolean | null => (v === true ? true : v === false ? false : null);
const strList = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.filter(x => x != null && x !== '').map(x => (typeof x === 'string' ? x : JSON.stringify(x)))
    : [];

/** Monitor v9 `power_module.detail` (snake_case) → PmDetail; null when absent or malformed. */
export function normalizePmDetail(raw: unknown): PmDetail | null {
  if (!isObj(raw) || !Array.isArray(raw.modules)) return null;
  const modules: PmModule[] = (raw.modules as unknown[]).filter(isObj).map((m, idx) => ({
    name:     strOrNull(m.name) ?? `PM${idx + 1}`,
    addr:     numOrNull(m.addr),
    bus:      strOrNull(m.bus),
    acFeed:   strOrNull(m.ac_feed),
    acOn:     boolOrNull(m.ac_on),
    state:    strOrNull(m.state),
    view:     strOrNull(m.view ?? m.state),
    v:        numOrNull(m.v),
    i:        numOrNull(m.i),
    kw:       numOrNull(m.kw),
    loadPct:  numOrNull(m.load_pct),
    faults:   strList(m.faults),
    warnings: strList(m.warnings),
    ageS:     numOrNull(m.age_s),
  }));
  return {
    health:       strOrNull(raw.health),
    delivering:   numOrNull(raw.delivering) ?? modules.filter(m => m.view === 'DELIVERING').length,
    total:        numOrNull(raw.total) ?? modules.length,
    totalKw:      numOrNull(raw.total_kw),
    totalA:       numOrNull(raw.total_a),
    r6Closed:     boolOrNull(raw.r6_closed),
    problems:     strList(raw.problems),
    snapshotAgeS: numOrNull(raw.snapshot_age_s),
    timeTh:       strOrNull(raw.time_th),
    modules,
  };
}

/** Stored detail (already normalised) + when it was stored → what the API sends. */
export function pmDetailView(
  stored: unknown,
  storedAt: Date | string | null | undefined,
  stationOffline: boolean,
  now: number = Date.now(),
): PmDetailView | null {
  if (!isObj(stored) || !Array.isArray(stored.modules)) return null;
  const detail = stored as unknown as PmDetail;
  const t = storedAt ? new Date(storedAt).getTime() : NaN;
  const live = !stationOffline && !isNaN(t) && now - t < PM_DETAIL_FRESH_MS && detail.health !== 'stale';
  return { ...detail, receivedAt: isNaN(t) ? null : new Date(t).toISOString(), live };
}

/** Client side: the API's pmDetail, or null when absent or malformed. */
export function asPmDetailView(raw: unknown): PmDetailView | null {
  return isObj(raw) && Array.isArray(raw.modules) ? (raw as unknown as PmDetailView) : null;
}

/** Head a module's DC bus feeds (CN1 -> 1, CN2 -> 2); null when unknown. */
export function headOfBus(bus: string | null): number | null {
  const m = /^CN(\d+)$/i.exec(bus ?? '');
  return m ? Number(m[1]) : null;
}

export function modulesOfHead(detail: PmDetail, head: number): PmModule[] {
  return detail.modules.filter(m => headOfBus(m.bus) === head);
}

/** Sum of the modules' kW, 2 decimals; null when none reports kW. */
export function sumKw(mods: PmModule[]): number | null {
  const vals = mods.map(m => m.kw).filter((k): k is number => k !== null);
  return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) * 100) / 100 : null;
}
