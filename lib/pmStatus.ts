/**
 * Rules for the Power Module overview card (/overview/powermodule). The card
 * and the page's summary counts both use these, so they can't disagree.
 */
import { ageMs } from './formatTime';

/**
 * A head whose last PM report is older than this is "stale": its pmCount is
 * the last known value, not a current one. Some stations send PM1/PM2 only
 * every few hours, so this is a day, not minutes.
 */
export const PM_STALE_MS = 24 * 3_600_000;

/** PM temperature at or above this is a warning — same threshold as the station page's PLC tab. */
export const PM_TEMP_WARN_C = 60;

/** True when the head has a PM timestamp and it is older than PM_STALE_MS. */
export function isPmStale(timestamp: string | null | undefined, now: number = Date.now()): boolean {
  const age = ageMs(timestamp, now);
  return age !== null && age > PM_STALE_MS;
}

/** How long the head has gone without a PM report: "40 วัน", or "5 ชม." under a day. '' = no timestamp. */
export function pmSilentFor(timestamp: string | null | undefined, now: number = Date.now()): string {
  const age = ageMs(timestamp, now);
  if (age === null) return '';
  const hours = Math.floor(Math.max(age, 0) / 3_600_000);
  return hours >= 24 ? `${Math.floor(hours / 24)} วัน` : `${hours} ชม.`;
}

/**
 * PM temperature (°C) of one head from a live PLC payload (`tempPowerModule1/2`).
 * null = no usable reading: missing, not a number, or 0. 0 is never a real
 * reading here — the Phoenix Pi5 script (PLCParameter.py) sends "0" when its
 * PLC read fails, and Vector has no PM temperature and always writes 0.
 */
export function pmTempFromPayload(payload: Record<string, unknown> | null | undefined, head: number): number | null {
  if (!payload) return null;
  const raw = payload[`tempPowerModule${head}`] ?? payload[`H${head} tempPowerModule`];
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n !== 0 ? n : null;
}
