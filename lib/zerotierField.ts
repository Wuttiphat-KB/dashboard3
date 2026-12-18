/** Station field `zerotierIp`: an IP (10.147.20.13) or a 16-hex ZeroTier network ID; optional. */
export const MAX_ZEROTIER_LENGTH = 100;

/** Returns an error message, or null when the value is acceptable ('' / missing = not set). */
export function validateZerotierField(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') return 'ZeroTier must be text';
  const s = v.trim();
  if (s.length > MAX_ZEROTIER_LENGTH) return `ZeroTier must be ${MAX_ZEROTIER_LENGTH} characters or fewer`;
  if (/\s/.test(s)) return 'ZeroTier must not contain spaces';
  return null;
}
