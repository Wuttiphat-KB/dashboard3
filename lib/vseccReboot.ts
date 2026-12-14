/**
 * "Reboot controller" for Vector stations — server-side only.
 *
 * Path: dashboard server → ZeroTier (joins the station's network automatically, see lib/zerotier.ts)
 *       → vSECC REST API in the cabinet LAN (192.168.3.11 / .12) → POST <reboot endpoint>.
 *
 * The reboot endpoint is NOT guessed. It is the request the vSECC WebUI sends when you press
 * [Reboot vSECC] (open the WebUI, F12 → Network, press the button, copy method + path after /api):
 *   VSECC_REBOOT_PATH      e.g. /…   (required — without it the button stays disabled)
 *   VSECC_REBOOT_METHOD    POST (default) | PUT | PATCH
 *   VSECC_REBOOT_BODY      optional JSON body, e.g. {"type":"hard"}
 *   VSECC_ADMIN_USERNAME   WebUI account allowed to reboot (falls back to VSECC_USERNAME, the log account)
 *   VSECC_ADMIN_PASSWORD
 *   VSECC_REBOOT_COOLDOWN_SEC  per vSECC, default 180 (a reboot takes up to ~2 min)
 *
 * Only one vSECC is ever touched per request: the one picked in the UI. There is no fallback to
 * the other address (a cabinet may have two vSECCs; rebooting the wrong one must not happen).
 */
import { isNetworkId, withStationNetwork } from './zerotier';
import { vseccBaseCandidates, vseccAdminCreds, vseccLogin, vseccSend, VseccError } from './vsecc';
import { controllerKey } from './vseccStore';

const METHODS = ['POST', 'PUT', 'PATCH'];

export type RebootConfig =
  | { ok: true; method: string; path: string; body?: string }
  | { ok: false; reason: string };

export function rebootConfig(): RebootConfig {
  const path = (process.env.VSECC_REBOOT_PATH || '').trim();
  if (!path) return { ok: false, reason: 'VSECC_REBOOT_PATH is not set in .env.local' };
  if (!/^\/[\w\-./]*(\?[\w\-.=&]*)?$/.test(path) || path.includes('..')) {
    return { ok: false, reason: 'VSECC_REBOOT_PATH must start with / and be the part after /api (e.g. /something/reboot)' };
  }
  const method = (process.env.VSECC_REBOOT_METHOD || 'POST').trim().toUpperCase();
  if (!METHODS.includes(method)) return { ok: false, reason: `VSECC_REBOOT_METHOD must be one of ${METHODS.join(', ')}` };
  const body = process.env.VSECC_REBOOT_BODY?.trim();
  if (body) {
    try { JSON.parse(body); } catch { return { ok: false, reason: 'VSECC_REBOOT_BODY is not valid JSON' }; }
  }
  return { ok: true, method, path, ...(body ? { body } : {}) };
}

export interface RebootTarget { key: string; base: string }

/** Every vSECC address the station may have; `key` is what the UI sends back (e.g. 192.168.3.12). */
export function rebootTargets(st: { zerotierIp?: string; vseccApiUrl?: string }): RebootTarget[] {
  try {
    return vseccBaseCandidates(st).map(base => ({ key: controllerKey(base), base }));
  } catch {
    return [];                                   // no ZeroTier field / API URL
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any -- station docs are untyped Mongo rows, as in lib/vseccStore.ts */
function inStationNetwork<T>(st: any, allStations: any[], fn: () => Promise<T>): Promise<T> {
  return !st.vseccApiUrl && isNetworkId(st.zerotierIp)
    ? withStationNetwork(st.zerotierIp.trim(), allStations.map((s: any) => s.zerotierIp).filter(isNetworkId), fn)
    : fn();
}

function adminCreds() {
  const creds = vseccAdminCreds();
  if (!creds) throw new VseccError('VSECC_ADMIN_USERNAME / VSECC_ADMIN_PASSWORD (or VSECC_USERNAME / VSECC_PASSWORD) are not set in .env.local', 500);
  return creds;
}

/** Joins ZeroTier if needed, logs in with the reboot account and reads /information. Changes nothing. */
export async function testVsecc(st: any, allStations: any[], target: RebootTarget): Promise<{ ms: number; firmware: string | null }> {
  const creds = adminCreds();
  return inStationNetwork(st, allStations, async () => {
    const t0 = Date.now();
    const cacheKey = `${st.id}|admin`;
    await vseccLogin(target.base, creds, cacheKey);
    let firmware: string | null = null;
    try {
      const res = await vseccSend(target.base, '/information', { method: 'GET', creds, cacheKey, timeoutMs: 15_000 });
      if (res.ok) {
        const j = await res.json().catch(() => null);
        firmware = typeof j?.firmwareVersion === 'string' ? j.firmwareVersion : null;
      }
    } catch { /* login worked — that is what the test is for */ }
    return { ms: Date.now() - t0, firmware };
  });
}

export interface RebootResult {
  /** accepted = vSECC answered 2xx; sent_no_reply = login worked, then the connection dropped (usually: it is already rebooting) */
  result: 'accepted' | 'sent_no_reply';
  httpStatus: number | null;
  ms: number;
  detail: string;
}

export async function rebootVsecc(st: any, allStations: any[], target: RebootTarget): Promise<RebootResult> {
  const cfg = rebootConfig();
  if (!cfg.ok) throw new VseccError(cfg.reason, 501);
  const creds = adminCreds();
  return inStationNetwork(st, allStations, async () => {
    const t0 = Date.now();
    const cacheKey = `${st.id}|admin`;
    await vseccLogin(target.base, creds, cacheKey);          // fails here → nothing was sent
    let res: Response;
    try {
      res = await vseccSend(target.base, cfg.path, { method: cfg.method, body: cfg.body, creds, cacheKey, timeoutMs: 20_000 });
    } catch (err: any) {
      if (err instanceof VseccError && (err.status === 502 || err.status === 504)) {
        return { result: 'sent_no_reply', httpStatus: null, ms: Date.now() - t0, detail: err.message };
      }
      throw err;
    }
    const text = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
    const ms = Date.now() - t0;
    if (res.ok) return { result: 'accepted', httpStatus: res.status, ms, detail: text };
    if (res.status === 404 || res.status === 405) {
      throw new VseccError(`vSECC has no ${cfg.method} ${cfg.path} (HTTP ${res.status}) — check VSECC_REBOOT_PATH / VSECC_REBOOT_METHOD`, 502);
    }
    if (res.status === 401 || res.status === 403) {
      throw new VseccError(`vSECC refused the reboot (HTTP ${res.status}) — the account in VSECC_ADMIN_USERNAME needs a role that may reboot`, 502);
    }
    throw new VseccError(`vSECC answered HTTP ${res.status} to the reboot request${text ? `: ${text}` : ''}`, 502);
  });
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ── One reboot at a time per vSECC, then a cool-down ──
const g = globalThis as any; // eslint-disable-line @typescript-eslint/no-explicit-any
const lastReboot: Map<string, number> = g.__vseccRebootAt ??= new Map();
const busy: Set<string> = g.__vseccRebootBusy ??= new Set();

export function rebootCooldownMs(): number {
  const s = Number(process.env.VSECC_REBOOT_COOLDOWN_SEC);
  return (Number.isFinite(s) && s >= 0 ? s : 180) * 1000;
}

export function cooldownLeftMs(stationId: string, key: string): number {
  const at = lastReboot.get(`${stationId}|${key}`);
  return at ? Math.max(0, at + rebootCooldownMs() - Date.now()) : 0;
}

/** False when a reboot of this vSECC is already running. */
export function claimReboot(stationId: string, key: string): boolean {
  const k = `${stationId}|${key}`;
  if (busy.has(k)) return false;
  busy.add(k);
  return true;
}

export function releaseReboot(stationId: string, key: string, sent: boolean): void {
  const k = `${stationId}|${key}`;
  busy.delete(k);
  if (sent) lastReboot.set(k, Date.now());
}
