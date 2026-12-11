/**
 * Labels shown instead of the old catch-all "Unknown" — each one names the
 * reason the dashboard has no value (Thai, as asked on 1 Dec 2026).
 *
 * Shared by the Next.js API, the pages and the backend (server/), so this file
 * must not import anything.
 */
export const NO_DATA = {
  /** Station reachable, but no PLC payload within the live window (PLC script / Pi5 down). */
  plcStale:     'PLC ไม่ส่งข้อมูล',
  /** Station reachable, and no PLC payload was ever received. */
  plcNever:     'ยังไม่เคยได้ข้อมูล PLC',
  /** A live PLC payload arrived, but it has no chargeState for this head. */
  noStateField: 'ไม่มีค่าสถานะ',
  /** Vector: the controller sent no cp_state for this head. */
  noCp:         'ไม่มีค่า CP',
  /** A device status (HMI / PLC / LEM) is not in the payload. */
  notReported:  'ไม่ได้รายงาน',
} as const;

const CP_UNMAPPED_PREFIX = 'CP ไม่รู้จัก';

/** Vector: a cp_state value the dashboard has no mapping for — the raw value is kept. */
export function cpUnmapped(cp: string): string {
  return `${CP_UNMAPPED_PREFIX} (${cp})`;
}

const LABELS = new Set<string>(Object.values(NO_DATA));

/**
 * True for "we have no value" states: the labels above, plus the old
 * 'Unknown' / empty that may still sit in stored payloads.
 * 'N/A' is NOT included — callers that treat it as no-data check it themselves.
 */
export function isNoDataState(s: string | null | undefined): boolean {
  const v = String(s ?? '').trim();
  if (!v || v.toLowerCase() === 'unknown') return true;
  return LABELS.has(v) || v.startsWith(CP_UNMAPPED_PREFIX);
}
