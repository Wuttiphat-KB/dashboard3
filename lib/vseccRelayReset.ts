/**
 * "Reset relay vSECC" for Vector stations — server-side only.
 * Spec: edgebox README_RELAY_RESET_DASHBOARD.md `[RELAY-RESET]` (2026-12-14).
 *
 * The edgebox stops charging on every head, cuts the Vector's power for 10 s and powers it back on.
 *
 * One topic for command AND replies:  OCPP/<OCPPSTATION>/RelayResetVSECC   (case-sensitive)
 *   broker   = MQTT_URL (same broker as heartbeat / meter / log)
 *   command  {"type":"RelayResetVSECC","id":"dash-…"}     QoS 1, retain FALSE (the edgebox ignores retained),
 *            never a `status` field (messages with `status` are replies)
 *   replies  {"type":"RelayResetVSECC","status":"Accepted"|"Done"|"Rejected"|"Error","id":…,…}
 *            Accepted at once → Done after ~1 min (up to 4–5 min); final = Done / Rejected / Error.
 *
 * Flow here: subscribe first → publish → keep listening in this server process until a final reply for
 * our id or RELAY_RESET_TIMEOUT_SEC (default 300). Our own command comes back on the topic (no `status`)
 * and replies for other ids are skipped. The UI polls the job (GET /api/vsecc-relay-reset).
 *
 * <OCPPSTATION> = middle part of the station's heartbeat topic OCPP/<OCPPSTATION>/heartbeat
 * (same rule as the charger fault topics, lib/chargerFaults.ts). No other fallback: a wrong topic
 * would just never get an answer.
 */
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

export function buildCommand(id: string): string {
  return JSON.stringify({ type: RELAY_TYPE, id });
}

/** ISO time in Thai time with +07:00 (the dashboard's fmtTs shows the digits as written, no zone shift). */
export function thaiIso(ms = Date.now()): string {
  return new Date(ms + 7 * 3_600_000).toISOString().replace('Z', '+07:00');
}

export function relayTimeoutMs(): number {
  const s = Number(process.env.RELAY_RESET_TIMEOUT_SEC);
  return (Number.isFinite(s) && s >= 10 ? s : 300) * 1000;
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
const RELISTEN_DELAY_MS = 3_000;

/**
 * Subscribe, publish the command once, and resolve as soon as the broker has it (PUBACK).
 * Keeps listening in the background; `onFinal` runs once when the job ends (audit).
 * Rejects only when the command was certainly NOT sent (no MQTT_URL, broker unreachable, subscribe failed).
 */
export function startRelayReset(
  opts: { stationId: string; topic: string; by: string; reason: string; charging: boolean; onFinal?: (job: RelayJob) => void },
): Promise<RelayJob> {
  const url = process.env.MQTT_URL;
  if (!url) return Promise.reject(new RelayResetError('MQTT_URL is not set in .env.local', 500));
  const running = jobs.get(opts.stationId);
  if (running && !isFinal(running.phase)) {
    return Promise.reject(new RelayResetError(`Relay reset ${running.id} for this station is still running`, 409));
  }

  const now = () => thaiIso();
  const t0 = Date.now();
  const id = newCommandId();
  const job: RelayJob = {
    id, stationId: opts.stationId, topic: opts.topic, by: opts.by, reason: opts.reason, charging: opts.charging,
    startedAt: now(), sentAt: null, acceptedAt: null, finishedAt: null,
    deadline: thaiIso(t0 + relayTimeoutMs()),
    phase: 'sending', reply: null, note: null,
  };
  jobs.set(opts.stationId, job);

  let client: MqttClient | null = null;
  let published = false;
  let ended = false;
  let relisten: ReturnType<typeof setTimeout> | null = null;

  const finish = (phase?: Phase, note?: string) => {
    if (ended) return;
    ended = true;
    if (phase && !isFinal(job.phase)) { job.phase = phase; job.finishedAt = now(); }
    if (note) job.note = note;
    clearTimeout(deadline);
    if (relisten) clearTimeout(relisten);
    client?.end(true);
    try { opts.onFinal?.(job); } catch { /* audit must not break the runner */ }
  };
  const deadline = setTimeout(() => finish('timeout', `ตู้ไม่ตอบภายใน ${Math.round(relayTimeoutMs() / 1000)} วินาที`), relayTimeoutMs());

  return new Promise<RelayJob>((resolve, reject) => {
    let settled = false;
    const ok = () => { if (!settled) { settled = true; resolve(job); } };
    const fail = (msg: string) => {
      if (settled) return;
      settled = true;
      finish('send_failed', msg);
      reject(new RelayResetError(msg));
    };
    const sendTimer = setTimeout(() => { if (!published) fail(`MQTT broker did not answer within ${CONNECT_TIMEOUT_MS / 1000} s`); }, CONNECT_TIMEOUT_MS + 2_000);

    const open = (withPublish: boolean) => {
      const c = connect(url, {
        clientId: `ev-dashboard-relay-${Math.random().toString(16).slice(2, 10)}`,
        connectTimeout: CONNECT_TIMEOUT_MS,
        reconnectPeriod: 0,            // never let the library re-send the command on its own
        clean: true,
      });
      client = c;
      c.on('connect', () => {
        c.subscribe(opts.topic, { qos: 1 }, (err) => {
          if (err) {
            if (withPublish) fail(`MQTT subscribe failed: ${err.message}`);
            return;
          }
          if (!withPublish) { job.note = null; return; }   // listening again after a dropped connection
          published = true;
          c.publish(opts.topic, buildCommand(id), { qos: 1, retain: false }, (perr) => {
            clearTimeout(sendTimer);
            if (perr) job.note = `ไม่ได้รับ PUBACK (${perr.message}) — คำสั่งอาจถึงหรือไม่ถึงตู้ กำลังรอคำตอบ`;
            else if (job.phase === 'sending') job.phase = 'sent';
            job.sentAt = now();
            ok();
          });
        });
      });
      c.on('message', (_topic, buf) => {
        const r = parseReply(buf.toString(), id);
        if (r && applyReply(job, r, now())) finish();
      });
      c.on('error', (err) => {
        if (!published) fail(`MQTT error: ${err.message}`);   // message only — MQTT_URL may hold credentials
      });
      c.on('close', () => {
        if (ended || c !== client) return;
        if (!published) { fail('MQTT connection closed before the command was sent'); return; }
        // Lost the broker while waiting: listen again (no second publish) until the deadline.
        job.note = 'การเชื่อมต่อ MQTT หลุดระหว่างรอ — กำลังต่อใหม่เพื่อฟังคำตอบ';
        relisten = setTimeout(() => { if (!ended) open(false); }, RELISTEN_DELAY_MS);
      });
    };
    open(true);
  });
}
