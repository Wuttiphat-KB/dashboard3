/**
 * DIN 70121 / SupportedAppProtocol EXI → plain object, through WebAssembly (public/v2g/v2g_din.wasm).
 * The decoder is EVerest libcbv2g (Apache-2.0) + a small JSON writer (tools/v2g-wasm/v2g_json.c, build.sh there).
 * Works in the browser (fetches the .wasm) and in Node tests (pass the bytes). No Node APIs here.
 *
 * Decoded shape: { SessionID, name, fields } — fields as in the DIN schema; physical values are { v, m, u? }
 * (value × 10^multiplier, unit) → use pv() / fmtPv(). { error } when the stream does not decode.
 */

export interface PhysicalValue { v: number; m: number; u?: string }
export interface ExiDecoded { SessionID?: string; name?: string; fields?: Record<string, unknown>; error?: number }
interface Exports { memory: WebAssembly.Memory; v2g_in: () => number; v2g_out: () => number; v2g_decode: (len: number, kind: number) => number }

export const V2G_WASM_URL = '/v2g/v2g_din.wasm';
let cached: Promise<Exports> | null = null;

/** Load (once) the decoder. `bytes` for tests; the browser fetches V2G_WASM_URL. */
export function loadV2gExi(bytes?: ArrayBuffer | Uint8Array): Promise<Exports> {
  if (bytes) return WebAssembly.instantiate(bytes as BufferSource, {}).then(r => r.instance.exports as unknown as Exports);
  cached ??= fetch(V2G_WASM_URL, { cache: 'force-cache' })
    .then(r => { if (!r.ok) throw new Error(`โหลดตัวถอด EXI ไม่ได้ (HTTP ${r.status})`); return r.arrayBuffer(); })
    .then(b => WebAssembly.instantiate(b, {}))
    .then(r => r.instance.exports as unknown as Exports)
    .catch(e => { cached = null; throw e; });
  return cached;
}

const fromHex = (hex: string) => {
  const out = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
};

/** Decode one EXI body (hex). supportedAppProtocol messages use the app-handshake schema. */
export function decodeExi(e: Exports, hex: string, messageName?: string): ExiDecoded {
  const b = fromHex(hex);
  if (b.length === 0 || b.length > 65536) return { error: -1 };
  new Uint8Array(e.memory.buffer, e.v2g_in(), b.length).set(b);
  const app = messageName ? messageName.startsWith('supportedAppProtocol') : b[1] === 0x00 || b[1] === 0x40;
  const n = e.v2g_decode(b.length, app ? 1 : 0);
  if (n < 0) return { error: n };
  const text = new TextDecoder().decode(new Uint8Array(e.memory.buffer, e.v2g_out(), n));
  return JSON.parse(text) as ExiDecoded;
}

const isPv = (x: unknown): x is PhysicalValue => !!x && typeof x === 'object' && typeof (x as PhysicalValue).v === 'number' && typeof (x as PhysicalValue).m === 'number';

/** Physical value → number (value × 10^multiplier), or null. */
export function pv(x: unknown): number | null {
  if (!isPv(x)) return null;
  return Math.round(x.v * 10 ** x.m * 1e6) / 1e6;
}

/** "386 V", "135.08 A", "200 kW" … */
export function fmtPv(x: unknown, fallbackUnit = ''): string {
  if (!isPv(x)) return '—';
  const n = pv(x)!;
  const u = x.u ?? fallbackUnit;
  if (u === 'W' && Math.abs(n) >= 1000) return `${+(n / 1000).toFixed(2)} kW`;
  if (u === 'Wh' && Math.abs(n) >= 1000) return `${+(n / 1000).toFixed(2)} kWh`;
  return `${+n.toFixed(2)}${u ? ` ${u}` : ''}`;
}

export const isPhysical = isPv;

/** Field by dotted path, e.g. 'DC_EVSEStatus.EVSEStatusCode'. */
export function field(d: ExiDecoded | null | undefined, path: string): unknown {
  let cur: unknown = d?.fields;
  for (const k of path.split('.')) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

/** Unit from the field name when the message leaves Unit out (it is optional in DIN). */
export function unitOf(key: string): string {
  if (/Voltage/i.test(key)) return 'V';
  if (/Current(?!Demand)/i.test(key) || /Ripple/i.test(key)) return 'A';
  if (/Power/i.test(key)) return 'W';
  if (/Energy/i.test(key)) return 'Wh';
  if (/Time/i.test(key)) return 's';
  return '';
}
