/**
 * Station field `displayName`: the name shown on the dashboard (station header, overview, fault list…).
 * Required when it is changed on its own (cs edit via /api/stations/network): one line, Thai allowed.
 */
export const MAX_DISPLAY_NAME_LENGTH = 120;

/** Returns an error message, or null when the value is acceptable. */
export function validateDisplayName(v: unknown): string | null {
  if (typeof v !== 'string') return 'Display Name must be text';
  const s = v.trim();
  if (!s) return 'Display Name must not be empty';
  if (s.length > MAX_DISPLAY_NAME_LENGTH) return `Display Name must be ${MAX_DISPLAY_NAME_LENGTH} characters or fewer`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(s)) return 'Display Name must be a single line';
  return null;
}

/** Trims surrounding spaces and collapses runs of spaces inside. */
export function normalizeDisplayName(v: string): string {
  return v.trim().replace(/ {2,}/g, ' ');
}
