/**
 * Charger QR codes — the text / URL printed as a QR sticker on each charger head
 * (the code drivers scan with the charging app to start a session).
 *
 * Stored on the station as `qrCodes: string[]`, one entry per head:
 *   qrCodes[0] = head 1, qrCodes[1] = head 2, ...   '' = not set for that head.
 * The dashboard draws the QR image itself from this text (components/ui/ChargerQrCode.tsx),
 * so only the text is saved — no image files.
 *
 * Shared validation for the /config editor and POST /api/stations/save.
 * Omitted (undefined) means "leave the saved value alone"; [] clears every head.
 */
export const QR_CODE_MAX_LENGTH = 512;   // well inside QR capacity at error-correction level M
export const QR_CODE_MAX_HEADS  = 8;     // matches the Charger Heads input (1–8)

// Control characters (incl. newline / tab) make a QR that scanners read differently.
const CONTROL_RE = /[\u0000-\u001F\u007F]/;

export function validateQrCode(value: unknown, head: number): string | null {
  if (typeof value !== 'string') return `QR code for head ${head} must be text`;
  const text = value.trim();
  if (text === '') return null;
  if (text.length > QR_CODE_MAX_LENGTH) {
    return `QR code for head ${head} must be ${QR_CODE_MAX_LENGTH} characters or fewer`;
  }
  if (CONTROL_RE.test(text)) {
    return `QR code for head ${head} must be a single line (no line breaks or tabs)`;
  }
  return null;
}

export function validateQrCodes(value: unknown): string | null {
  if (value === undefined) return null;
  if (!Array.isArray(value)) return 'QR codes must be a list (one per charger head)';
  if (value.length > QR_CODE_MAX_HEADS) return `At most ${QR_CODE_MAX_HEADS} QR codes (one per charger head)`;
  for (let i = 0; i < value.length; i++) {
    const err = validateQrCode(value[i], i + 1);
    if (err) return err;
  }
  return null;
}

/**
 * Trim every entry, keep only the station's heads, and drop trailing blanks
 * so `[ 'A', '' ]` is stored as `[ 'A' ]` and an all-blank list as `[]`.
 */
export function normalizeQrCodes(codes: readonly (string | null | undefined)[] | undefined, heads: number): string[] {
  const max = Math.max(0, Math.min(QR_CODE_MAX_HEADS, Math.floor(heads) || 0));
  const out = (codes ?? []).slice(0, max).map(c => (typeof c === 'string' ? c.trim() : ''));
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out;
}

/** QR text for a head (1-based); '' when not set. */
export function qrCodeForHead(codes: readonly string[] | undefined, head: number): string {
  return codes?.[head - 1]?.trim() ?? '';
}

/**
 * Download file name. Uses the QR text when it is short and file-safe, like the
 * sticker template ("qrcode_684-200-101.png"); otherwise falls back to the
 * station and head ("qrcode_BKK-003_head1.png").
 */
export function qrFileName(value: string, stationName: string, head: number): string {
  const safe = (s: string) => (s || '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  const v = safe(value);
  if (v && v.length <= 40 && /^[A-Za-z0-9_-]+$/.test(value.trim())) return `qrcode_${v}.png`;
  return `qrcode_${safe(stationName) || 'station'}_head${head}.png`;
}
