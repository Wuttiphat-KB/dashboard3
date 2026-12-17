/**
 * "Reset relay vSECC" for Vector stations — server-side only.
 * Spec: README_RELAY_RESET_DASHBOARD.md `[RELAY-RESET]`, version of 2026-12-14 14:36 (broker inside the cabinet).
 *
 * The edgebox stops charging on every head, cuts the Vector's power for 10 s and powers it back on.
 *
 * Broker = the Vector's own broker INSIDE the cabinet (default 192.168.3.12:1883, user/password from the
 * cabinet team) — not the central broker. The dashboard server reaches it through the station's ZeroTier
 * network (lib/zerotier.ts, joined automatically, same as Manager Log). Because the broker runs on the Vector,
 * it goes down with it during the reset (~40 s): we reconnect every 1.5 s and subscribe again. Done / Error
 * are published RETAINED, so a re-subscribe after the Vector is back still gets the result.
 *
 * One topic for command AND replies:  OCPP/<OCPPSTATION>/RelayResetVSECC   (case-sensitive)
 *   command  {"type":"RelayResetVSECC","id":"dash-…"}     QoS 1, retain FALSE, never a `status` field
 *   replies  {"type":"RelayResetVSECC","status":"Accepted"|"Done"|"Rejected"|"Error","id":…,…}
 *            Accepted at once → broker gone ~40 s → Done ~1 min after the press (up to 4–5 min).
 * Skipped: our own command echo (no `status`), replies for other ids — incl. the retained Done/Error of an
 * earlier press that arrives on every subscribe.
 *
 * <OCPPSTATION> = middle part of the station's heartbeat topic OCPP/<OCPPSTATION>/heartbeat.
 *
 * .env.local:
 *   VECTOR_MQTT_USERNAME / VECTOR_MQTT_PASSWORD   required (Vector broker account)
 *   VECTOR_MQTT_HOST   default 192.168.3.12 (cabinet LAN address of the broker, for ZeroTier network-ID stations)
 *   VECTOR_MQTT_PORT   default 1883
 *   RELAY_RESET_TIMEOUT_SEC  default 300
 *
 * Central broker (edgebox spec [RELAY-RESET-CENTRAL], README_RELAY_RESET_DASHBOARD 2026-12-15):
 *   the edgebox advertises support with `"relayResetCentral": true` in its OCPP heartbeat (the backend keeps the
 *   last value in Station._device_status). RELAY_RESET_VIA:
 *     auto (default)  central when the station's last heartbeat said relayResetCentral:true, otherwise cabinet
 *     central         always the central broker (no ZeroTier, no queue)
 *     cabinet         always the Vector's broker in the cabinet (ZeroTier)
 *   RELAY_CENTRAL_MQTT_URL    default MQTT_URL (mqtt://212.80.215.42:1883); user/password may be in the URL
 *   RELAY_CENTRAL_MQTT_USERNAME / RELAY_CENTRAL_MQTT_PASSWORD   dashboard's own account (ACL: only it may publish)
 * Both channels send `station` (= <OCPPSTATION>) in the command; the edgebox refuses one that is not its own
 * (Rejected "station mismatch"). Replies carry the edgebox's own `station`: Accepted / Done / Error naming another
 * station are SKIPPED (spec step 5) and flagged in job.replyStation so the card can warn.
 *
 * Signature (the central broker has no user/password, so anyone could publish a command):
 *   RELAY_RESET_SECRET   shared with the edgebox. When set, every command also carries
 *     ts  = Unix time in seconds (number)
 *     sig = hex HMAC-SHA256(secret, "RelayResetVSECC|<id>|<station>|<ts>")
 *   The edgebox recomputes sig, refuses a ts more than 120 s off and an id it has already seen
 *   (Rejected "bad signature" / "expired" / "replay"). Spec: RelayResetVSECC_HMAC_request.md.
 */
import { createHmac } from 'node:crypto';
import { connect, type MqttClient } from 'mqtt';
import { ocppStationFromHeartbeat } from './chargerFaults';

export const RELAY_TYPE = 'RelayResetVSECC';

export class RelayResetError extends Error {
  constructor(message: string, public status = 502) { super(message); }
}

export interface RelayTopic { topic: string; ocppStation: string }

export function relayResetTopic(st: { mqttTopics?: { heartbeat?: string } }): RelayTopic | null {
  const s = ocppStationFromHeartbeat(st?.mqttTopics?.heartbeat);
  return s ? { topic: `OCPP/${s}/${RELAY_TYPE}`, ocppStation: s } : null;
}

/** dash-YYYYMMDD-HHMMSS-xxxx in Thai time — unique per press, echoed back in every reply. */
export function newCommandId(now = new Date()): string {
  const t = new Date(now.getTime() + 7 * 3_600_000).toISOString();
  return `dash-${t.slice(0, 10).replace(/-/g, '')}-${t.slice(11, 19).replace(/:/g, '')}-${Math.random().toString(16).slice(2, 6)}`;
}

/** The signed text: "RelayResetVSECC|<id>|<station>|<ts>" (station empty when not sent). */
export function signatureBase(id: string, station: string, ts: number): string {
  return `${RELAY_TYPE}|${id}|${station}|${ts}`;
}

export function signCommand(secret: string, id: string, station: string, ts: number): string {
  return createHmac('sha256', secret).update(signatureBase(id, station, ts), 'utf8').digest('hex');
}

export function relaySecret(): string {
  return (process.env.RELAY_RESET_SECRET || '').trim();
}

/** Command JSON. With a secret: + ts (Unix seconds) + sig. */
export function buildCommand(id: string, station?: string, secret?: string, tsSec = Math.floor(Date.now() / 1000)): string {
  const cmd: Record<string, unknown> = { type: RELAY_TYPE, id };
  if (station) cmd.station = station;
  if (secret) {
    cmd.ts = tsSec;
    cmd.sig = signCommand(secret, id, station || '', tsSec);
  }
  return JSON.stringify(cmd);
}

// ── Which broker ─────────────────────────────────────────────────────────

export type RelayVia = 'cabinet' | 'central';
export type RelayViaSetting = RelayVia | 'auto';

/** RELAY_RESET_VIA: central / cabinet force a channel; anything else (default) = auto. */
export function relayViaSetting(): RelayViaSetting {
  const v = (process.env.RELAY_RESET_VIA || '').trim().toLowerCase();
  return v === 'central' || v === 'cabinet' ? v : 'auto';
}

/** Channel for one station: forced by RELAY_RESET_VIA, else from the edgebox's relayResetCentral flag. */
export function chooseVia(setting: RelayViaSetting, centralFlag: boolean | null | undefined): RelayVia {
  if (setting !== 'auto') return setting;
  return centralFlag === true ? 'central' : 'cabinet';
}

export const brokerLabel = (via: RelayVia) => (via === 'central' ? 'broker กลาง' : 'broker ในตู้');

export type CentralConfig =
  | { ok: true; host: string; port: number; secure: boolean; username: string; password: string }
  | { ok: false; reason: string };

export function centralBrokerConfig(): CentralConfig {
  const raw = (process.env.RELAY_CENTRAL_MQTT_URL || process.env.MQTT_URL || '').trim();
  if (!raw) return { ok: false, reason: 'RELAY_CENTRAL_MQTT_URL (หรือ MQTT_URL) ยังไม่ได้ตั้งใน .env.local' };
  let u: URL;
  try { u = new URL(raw); } catch { return { ok: false, reason: `RELAY_CENTRAL_MQTT_URL อ่านไม่ได้: ${raw.replace(/\/\/[^@/]*@/, '//***@')}` }; }
  const secure = u.protocol === 'mqtts:' || u.protocol === 'ssl:' || u.protocol === 'tls:';
  if (!secure && u.protocol !== 'mqtt:' && u.protocol !== 'tcp:') return { ok: false, reason: `RELAY_CENTRAL_MQTT_URL ต้องขึ้นต้นด้วย mqtt:// หรือ mqtts:// (ตอนนี้ ${u.protocol})` };
  return {
    ok: true,
    host: u.hostname,
    port: Number(u.port) || (secure ? 8883 : 1883),
    secure,
    username: process.env.RELAY_CENTRAL_MQTT_USERNAME || decodeURIComponent(u.username || ''),
    password: process.env.RELAY_CENTRAL_MQTT_PASSWORD || decodeURIComponent(u.password || ''),
  };
}

/** ISO time in Thai time with +07:00 (the dashboard's fmtTs shows the digits as written, no zone shift). */
export function thaiIso(ms = Date.now()): string {
  return new Date(ms + 7 * 3_600_000).toISOString().replace('Z', '+07:00');
}

export function relayTimeoutMs(): number {
  const s = Number(process.env.RELAY_RESET_TIMEOUT_SEC);
  return (Number.isFinite(s) && s >= 10 ? s : 300) * 1000;
}

// ── Broker in the cabinet ────────────────────────────────────────────────

export type BrokerConfig =
  | { ok: true; username: string; password: string; lanHost: string; port: number }
  | { ok: false; reason: string };

export function vectorBrokerConfig(): BrokerConfig {
  const username = process.env.VECTOR_MQTT_USERNAME || '';
  const password = process.env.VECTOR_MQTT_PASSWORD || '';
  if (!username || !password) {
    return { ok: false, reason: 'VECTOR_MQTT_USERNAME / VECTOR_MQTT_PASSWORD (broker ของ Vector ในตู้) ยังไม่ได้ตั้งใน .env.local' };
  }
  const lanHost = (process.env.VECTOR_MQTT_HOST || '192.168.3.12').trim();
  const port = Number(process.env.VECTOR_MQTT_PORT) || 1883;
  return { ok: true, username, password, lanHost, port };
}

export interface BrokerTarget { host: string; port: number; nwid: string | null }

const NETWORK_ID = /^[0-9a-f]{16}$/i;   // same rule as isNetworkId in lib/zerotier.ts

/**
 * Where the station's Vector broker is reached from the dashboard server (same rules as the vSECC API, lib/vsecc.ts):
 *   vSECC API URL set        → that host, no ZeroTier join
 *   ZeroTier field = network → `lanHost` (192.168.3.12) inside the cabinet LAN, after joining that network
 *   ZeroTier field = IP      → that IP
 */
export function brokerTarget(st: { zerotierIp?: string; vseccApiUrl?: string }, lanHost: string, port: number): BrokerTarget | null {
  const api = (st.vseccApiUrl || '').trim();
  if (api) {
    // Accept "192.168.3.11/api" as well as "http://192.168.3.11/api"; an unparseable value falls through to ZeroTier.
    for (const u of [api, `http://${api}`]) {
      try { return { host: new URL(u).hostname, port, nwid: null }; } catch { /* try next */ }
    }
  }
  // Drop invisible characters a copy-paste can bring along (zero-width space, NBSP, quotes…).
  const z = cleanZerotierField(st.zerotierIp);
  if (!z) return null;
  if (NETWORK_ID.test(z)) return { host: lanHost, port, nwid: z.toLowerCase() };
  return /^[\w.-]+$/.test(z) ? { host: z, port, nwid: null } : null;
}

/** ZeroTier field with whitespace and invisible / stray characters removed. */
export function cleanZerotierField(v: unknown): string {
  return String(v ?? '').replace(/[^\w.:-]/g, '');
}

/** mqtt.js error → what to tell the admin (never includes the password). */
export function brokerErrorText(err: { message?: string; code?: unknown }, where: string, via: RelayVia = 'cabinet'): string {
  const m = String(err?.message || err || '');
  if (via === 'central') {
    if (/not authori[sz]ed|bad user ?name|password/i.test(m)) return `broker กลาง (${where}) ไม่รับ user/password — ตรวจ RELAY_CENTRAL_MQTT_USERNAME / PASSWORD`;
    if (/ECONNREFUSED/.test(m)) return `broker กลาง (${where}) ปฏิเสธการเชื่อมต่อ — host/port ผิด หรือ broker ดับ`;
    if (/ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|timeout/i.test(m)) return `ไปไม่ถึง broker กลาง (${where}) — ตรวจอินเทอร์เน็ตของ server`;
    return `MQTT (${where}): ${m}`;
  }
  if (/not authori[sz]ed|bad user ?name|password/i.test(m)) return `broker ในตู้ (${where}) ไม่รับ user/password — ตรวจ VECTOR_MQTT_USERNAME / PASSWORD`;
  if (/ECONNREFUSED/.test(m)) return `broker ในตู้ (${where}) ปฏิเสธการเชื่อมต่อ — Vector ดับอยู่ หรือ host/port ผิด`;
  if (/ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|timeout/i.test(m)) return `ไปไม่ถึง broker ในตู้ (${where}) — ตู้ออฟไลน์ หรือ ZeroTier ไม่มี route`;
  return `MQTT (${where}): ${m}`;
}

// ── Replies ──────────────────────────────────────────────────────────────

export type ReplyStatus = 'Accepted' | 'Done' | 'Rejected' | 'Error';
const STATUSES: ReplyStatus[] = ['Accepted', 'Done', 'Rejected', 'Error'];

export interface RelayReply {
  status: ReplyStatus;
  id: string | null;
  reason?: string | null;
  error?: string | null;
  verified?: boolean | null;
  vectorBefore?: string | null;
  vectorOffAfterS?: number | null;
  vectorBackAfterS?: number | null;
  pin?: number | null;
  tool?: string | null;
  pinOn?: string | null;
  state?: string | null;
  timestamp?: string | null;
  station?: string | null;
}

const strOrNull = (v: unknown) => (typeof v === 'string' ? v.slice(0, 300) : null);
const numOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** One message from the topic → a reply to `id`, or null (our own command echo, another id, junk). */
export function parseReply(raw: string, id: string): RelayReply | null {
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const o = j as Record<string, unknown>;
  if (typeof o.status !== 'string' || !STATUSES.includes(o.status as ReplyStatus)) return null;   // no status = a command
  if (o.id !== id) return null;
  return {
    status: o.status as ReplyStatus,
    id,
    reason: strOrNull(o.reason),
    error: strOrNull(o.error),
    verified: typeof o.verified === 'boolean' ? o.verified : null,
    vectorBefore: strOrNull(o.vectorBefore),
    vectorOffAfterS: numOrNull(o.vectorOffAfterS),
    vectorBackAfterS: numOrNull(o.vectorBackAfterS),
    pin: numOrNull(o.pin),
    tool: strOrNull(o.tool),
    pinOn: strOrNull(o.pinOn),
    state: strOrNull(o.state),
    timestamp: strOrNull(o.timestamp),
    station: strOrNull(o.station),
  };
}

// ── Job ──────────────────────────────────────────────────────────────────

export type Phase =
  | 'sending'          // connecting / subscribing / waiting for PUBACK
  | 'sent'             // broker has it, no reply yet
  | 'accepted'         // edgebox: Accepted
  | 'done_ok'          // Done + verified:true
  | 'done_unverified'  // Done + verified:false (reason says why)
  | 'rejected' | 'error' | 'timeout' | 'send_failed';

const FINAL: Phase[] = ['done_ok', 'done_unverified', 'rejected', 'error', 'timeout', 'send_failed'];
export const isFinal = (p: Phase) => FINAL.includes(p);

export interface RelayJob {
  id: string;
  stationId: string;
  topic: string;
  by: string;
  reason: string;
  charging: boolean;
  startedAt: string;
  sentAt: string | null;
  acceptedAt: string | null;
  finishedAt: string | null;
  deadline: string;
  phase: Phase;
  reply: RelayReply | null;     // last reply that changed the job
  note: string | null;          // dashboard-side note (send problems, reconnects, timeout)
  broker: string;               // host:port of the broker used
  via: RelayVia;                // cabinet broker (ZeroTier) or central broker
  station: string | null;       // <OCPPSTATION> sent in the command
  replyStation: string | null;  // set when a reply named ANOTHER station (another cabinet answered) — warn
  brokerDown: boolean;          // lost the broker while waiting (normal after Accepted: the Vector is off)
}

/** Apply one reply (pure). Returns true when the job just became final. */
export function applyReply(job: RelayJob, r: RelayReply, now: string): boolean {
  if (isFinal(job.phase)) return false;
  switch (r.status) {
    case 'Accepted':
      if (job.phase === 'sending' || job.phase === 'sent') { job.phase = 'accepted'; job.acceptedAt = now; job.reply = r; }
      return false;
    case 'Rejected':
      // QoS 1 = at least once: a duplicate of our command is rejected as busy while the first copy runs.
      if (r.reason === 'busy' && job.phase === 'accepted') return false;
      job.phase = 'rejected';
      break;
    case 'Done':
      job.phase = r.verified === true ? 'done_ok' : 'done_unverified';
      break;
    case 'Error':
      job.phase = 'error';
      break;
  }
  job.reply = r;
  job.finishedAt = now;
  return true;
}

// ── Runner (one per station, kept in this server process) ────────────────

/* eslint-disable @typescript-eslint/no-explicit-any -- globalThis store survives Next.js dev reloads */
const g = globalThis as any;
const jobs: Map<string, RelayJob> = g.__relayResetJobs ??= new Map();
/* eslint-enable @typescript-eslint/no-explicit-any */

export function relayJob(stationId: string): RelayJob | null {
  return jobs.get(stationId) ?? null;
}

const CONNECT_TIMEOUT_MS = 10_000;
const RELISTEN_CONNECT_MS = 5_000;
const RELISTEN_DELAY_MS = 1_500;      // spec: reconnect after 1–2 s

/**
 * Subscribe, publish the command once, and resolve as soon as the broker has it (PUBACK).
 * Keeps listening in the background (reconnecting while the Vector is off) until a final reply for our id
 * or the timeout; `onFinal` runs once at the end (audit). `wrap` holds the station's ZeroTier network for
 * the whole job. Rejects only when the command was certainly NOT sent.
 */
export function startRelayReset(opts: {
  stationId: string; topic: string; by: string; reason: string; charging: boolean;
  broker: { host: string; port: number; username: string; password: string; secure?: boolean };
  via?: RelayVia;
  station?: string;              // <OCPPSTATION>, sent in the command and checked in replies
  secret?: string;               // RELAY_RESET_SECRET → command gets ts + sig
  wrap?: (fn: () => Promise<void>) => Promise<void>;
  onFinal?: (job: RelayJob) => void;
}): Promise<RelayJob> {
  const running = jobs.get(opts.stationId);
  if (running && !isFinal(running.phase)) {
    return Promise.reject(new RelayResetError(`Relay reset ${running.id} for this station is still running`, 409));
  }

  const now = () => thaiIso();
  const t0 = Date.now();
  const id = newCommandId();
  const where = `${opts.broker.host}:${opts.broker.port}`;
  const via: RelayVia = opts.via ?? 'cabinet';
  const label = brokerLabel(via);
  const job: RelayJob = {
    id, stationId: opts.stationId, topic: opts.topic, by: opts.by, reason: opts.reason, charging: opts.charging,
    startedAt: now(), sentAt: null, acceptedAt: null, finishedAt: null,
    deadline: thaiIso(t0 + relayTimeoutMs()),
    phase: 'sending', reply: null, note: null, broker: where, via,
    station: opts.station ?? null, replyStation: null, brokerDown: false,
  };
  jobs.set(opts.stationId, job);

  let client: MqttClient | null = null;
  let published = false;
  let ended = false;
  let relisten: ReturnType<typeof setTimeout> | null = null;
  let sendTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveDone: () => void = () => {};
  const done = new Promise<void>(r => { resolveDone = r; });
  let settled = false;
  let resolvePost: (j: RelayJob) => void = () => {};
  let rejectPost: (e: Error) => void = () => {};
  const postOk = () => { if (!settled) { settled = true; resolvePost(job); } };

  const finish = (phase?: Phase, note?: string, cause?: Error) => {
    if (ended) return;
    ended = true;
    if (phase && !isFinal(job.phase)) { job.phase = phase; job.finishedAt = now(); }
    if (note) job.note = note;
    job.brokerDown = false;
    clearTimeout(deadline);
    if (relisten) clearTimeout(relisten);
    if (sendTimer) clearTimeout(sendTimer);
    client?.end(true);
    resolveDone();
    if (!settled) {
      settled = true;
      if (published) resolvePost(job);
      else rejectPost(cause ?? new RelayResetError(job.note || 'Relay reset command was not sent'));
    }
    try { opts.onFinal?.(job); } catch { /* audit must not break the runner */ }
  };

  const deadline = setTimeout(() => {
    const secs = Math.round(relayTimeoutMs() / 1000);
    if (published) finish('timeout', `ตู้ไม่ตอบภายใน ${secs} วินาที — ดู cronlog ของตู้ บรรทัด [RELAY]`);
    else finish('send_failed', `ส่งคำสั่งไม่ได้ภายใน ${secs} วินาที (${via === 'central' ? 'รอ broker กลาง' : 'รอ ZeroTier / broker ในตู้'})`);
  }, relayTimeoutMs());

  const open = (withPublish: boolean) => {
    const c = connect(`${opts.broker.secure ? 'mqtts' : 'mqtt'}://${opts.broker.host}:${opts.broker.port}`, {
      clientId: `ev-dashboard-relay-${Math.random().toString(16).slice(2, 10)}`,
      username: opts.broker.username || undefined,   // empty = anonymous (no username flag sent)
      password: opts.broker.password || undefined,
      connectTimeout: withPublish ? CONNECT_TIMEOUT_MS : RELISTEN_CONNECT_MS,
      reconnectPeriod: 0,            // reconnects are done here, without ever re-sending the command
      clean: true,
    });
    client = c;
    c.on('connect', () => {
      c.subscribe(opts.topic, { qos: 1 }, (err) => {
        if (err) {
          if (!published) finish('send_failed', `MQTT subscribe failed: ${err.message}`);
          else c.end(true);          // → close → try again
          return;
        }
        job.brokerDown = false;
        if (!withPublish) { job.note = null; return; }
        published = true;
        c.publish(opts.topic, buildCommand(id, opts.station, opts.secret), { qos: 1, retain: false }, (perr) => {
          if (sendTimer) clearTimeout(sendTimer);
          if (perr) job.note = `ไม่ได้รับ PUBACK (${perr.message}) — คำสั่งอาจถึงหรือไม่ถึงตู้ กำลังรอคำตอบ`;
          else if (job.phase === 'sending') job.phase = 'sent';
          job.sentAt ??= now();
          postOk();
        });
      });
    });
    c.on('message', (_topic, buf) => {
      const r = parseReply(buf.toString(), id);   // retained Done/Error of an earlier press → other id → skipped
      if (!r) return;
      if (opts.station && r.station && r.station !== opts.station) {
        job.replyStation = r.station;
        console.warn(`[relay-reset] ${id}: ${r.status} from station ${r.station}, expected ${opts.station}`);
        // A refusal is safe to show (nothing happened at the cabinet); anything else from another cabinet is skipped.
        if (!(r.status === 'Rejected' && r.reason === 'station mismatch')) return;
      }
      if (applyReply(job, r, now())) finish();
    });
    c.on('error', (err) => {
      if (!published) finish('send_failed', brokerErrorText(err, where, via));
    });
    c.on('close', () => {
      if (ended || c !== client) return;
      if (!published) { finish('send_failed', `การเชื่อมต่อ ${label} (${where}) ปิดก่อนส่งคำสั่ง`); return; }
      job.sentAt ??= now();
      postOk();                      // command went out; the POST must not hang on a lost PUBACK
      job.brokerDown = true;
      job.note = job.phase === 'accepted' && via === 'cabinet'
        ? 'Vector ดับตามที่สั่ง (broker ในตู้ดับไปด้วย) — รอ Vector กลับ …'
        : `หลุดจาก ${label} (${where}) — กำลังต่อใหม่ …`;
      relisten = setTimeout(() => { if (!ended) open(false); }, RELISTEN_DELAY_MS);
    });
  };

  const wrap = opts.wrap ?? ((fn: () => Promise<void>) => fn());
  return new Promise<RelayJob>((resolve, reject) => {
    resolvePost = resolve;
    rejectPost = reject;
    wrap(async () => {
      if (ended) return;             // timed out while waiting for ZeroTier
      sendTimer = setTimeout(() => {
        if (!published) finish('send_failed', `${label} (${where}) ไม่ตอบภายใน ${(CONNECT_TIMEOUT_MS + 2_000) / 1000} วินาที`);
      }, CONNECT_TIMEOUT_MS + 2_000);
      open(true);
      await done;                    // keep the ZeroTier network until the job ends
    }).catch((err: unknown) => {
      const e = err instanceof Error ? err : new Error(String(err));
      finish(published ? 'timeout' : 'send_failed', e.message, e);
    });
  });
}
