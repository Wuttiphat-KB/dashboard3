/**
 * V2G summary of a vSECC session pcap (classic pcap, Ethernet link type) — SLAC, SDP, TCP and the NAME of every
 * V2GTP/EXI message, without an EXI library. Only the DIN 70121 message type is read from the EXI header (6-bit body
 * element index after the SessionID); field values (V, A, ResponseCode, EVSEProcessing) need a real EXI codec.
 * Pure (no Node APIs): used by lib/v2gPcapStore.ts and tests. Checked on 17 real pcaps of EDSFACTORY240 (2026-12-16).
 *
 * One pcap can hold more than one V2G session (the tail of the previous one, the start of the next one). Every TCP
 * connection is one V2G session; `summarizeV2gPcap(bytes, sessionStartMs)` picks the first one that starts no earlier
 * than 15 s before the session's start (else the first that has supportedAppProtocol, else the first).
 */
import { V2G_STATES } from './v2gSession';

export const V2G_PCAP_PARSER_VERSION = 3; // 2: fmtSec no longer prints "2:60" · 3: slacStartS, sdpReqS, tcpOpenS

/** DIN 70121 BodyElement substitution group, alphabetical = EXI event code order. */
export const DIN_BODY = [
  'BodyElement', 'CableCheckReq', 'CableCheckRes', 'CertificateInstallationReq', 'CertificateInstallationRes',
  'CertificateUpdateReq', 'CertificateUpdateRes', 'ChargeParameterDiscoveryReq', 'ChargeParameterDiscoveryRes',
  'ChargingStatusReq', 'ChargingStatusRes', 'ContractAuthenticationReq', 'ContractAuthenticationRes',
  'CurrentDemandReq', 'CurrentDemandRes', 'MeteringReceiptReq', 'MeteringReceiptRes', 'PaymentDetailsReq',
  'PaymentDetailsRes', 'PowerDeliveryReq', 'PowerDeliveryRes', 'PreChargeReq', 'PreChargeRes', 'ServiceDetailReq',
  'ServiceDetailRes', 'ServiceDiscoveryReq', 'ServiceDiscoveryRes', 'ServicePaymentSelectionReq',
  'ServicePaymentSelectionRes', 'SessionSetupReq', 'SessionSetupRes', 'SessionStopReq', 'SessionStopRes',
  'WeldingDetectionReq', 'WeldingDetectionRes',
] as const;

/**
 * Message name of one EXI body: 'supportedAppProtocolReq|Res', a DIN_BODY name, or 'unknown' (not DIN 70121,
 * e.g. ISO 15118-2, or a header with Notification/Signature).
 * Layout: 0x80 header · 7 bits SE(V2G_Message)=77 · 3 bits · 8-bit SessionID length · SessionID · 1 bit ·
 * 2 bits (2 = EE Header) · 1 bit SE(Body) · 6 bits body element.
 */
export function exiMessageName(b: Uint8Array): string {
  if (b.length < 2 || b[0] !== 0x80) return 'unknown';
  if (b[1] === 0x00) return 'supportedAppProtocolReq';
  if (b[1] === 0x40) return 'supportedAppProtocolRes';
  if (b[1] !== 0x9a) return 'unknown';
  let pos = 0;
  const read = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const byte = b[1 + (pos >> 3)];
      if (byte === undefined) throw new RangeError('short');
      v = (v << 1) | ((byte >> (7 - (pos & 7))) & 1);
      pos++;
    }
    return v;
  };
  try {
    if (read(7) !== 77) return 'unknown';
    read(3);
    const n = read(8);
    if (n > 8) return 'unknown';
    pos += 8 * n;
    read(1);
    if (read(2) !== 2) return 'unknown';
    read(1);
    return DIN_BODY[read(6)] ?? 'unknown';
  } catch { return 'unknown'; }
}

const STEP_STATE: Record<string, number> = {
  supportedAppProtocol: 4, SessionSetup: 5, ServiceDiscovery: 6, ServiceDetail: 6, ServicePaymentSelection: 7,
  ContractAuthentication: 8, PaymentDetails: 8, CertificateInstallation: 8, CertificateUpdate: 8,
  ChargeParameterDiscovery: 9, CableCheck: 10, PreCharge: 11, PowerDelivery: 12, CurrentDemand: 13,
  ChargingStatus: 13, MeteringReceipt: 13, WeldingDetection: 14, SessionStop: 15,
};

export interface V2gStep {
  step: string;            // message name without Req/Res
  state: number | null;    // 1–15 (lib/v2gSession V2G_STATES)
  from: number; to: number; // seconds from the first packet
  req: number; res: number;
  resVariants: number;     // distinct response bodies (1 over many rounds = the answer never changed)
  maxLatencyMs: number | null;
}
export type V2gVerdict = 'ok' | 'fail' | 'abort' | 'partial' | 'empty' | 'unknown';
export interface V2gClose { t: number; by: 'evse' | 'ev'; how: 'FIN' | 'RST' }

export interface V2gSummary {
  v: number;
  packets: number;
  firstTs: number;          // epoch ms of the first packet
  spanS: number;            // seconds first → last packet
  slacStartS: number | null; // first CM_SLAC_PARAM.REQ of this session
  slacMatchS: number | null;
  sdpReqS: number | null;     // SDP request answered by `sdp`
  tcpOpenS: number | null;    // first packet of the TCP connection (SYN when captured)
  tcpSyn: boolean;            // the SYN is in the file
  sdp: { t: number; tls: boolean; port: number } | null;
  sessionsInFile: number;   // V2G sessions (TCP connections) in the file
  picked: number;           // index of the one summarised (−1: none)
  standard: string | null;  // 'DIN 70121' when names could be read
  steps: V2gStep[];
  close: V2gClose | null;   // first FIN/RST of the picked connection
  chargeS: number | null;   // CurrentDemand duration
  seen: number[];           // states (1–15) seen
  verdict: V2gVerdict;
  stopState: number | null; // last state reached
  badState: number | null;  // state where it failed (fail)
  label: string;            // one line, Thai
  detail: string | null;
  messages?: V2gMessage[];  // only with { messages: true } (detail page); never stored
}

/** One V2GTP/EXI message of the picked session (detail page). `hex` = EXI body. */
export interface V2gMessage { t: number; dir: 'ev' | 'evse'; name: string; len: number; hex: string }

interface Msg { t: number; name: string; fromEvse: boolean; body: string }
interface Conn {
  ports: [number, number];
  syn: boolean;
  firstT: number; lastT: number;
  msgs: Msg[];
  closes: { t: number; port: number; how: 'FIN' | 'RST' }[];
  dir: Map<number, { next: number | null; buf: Uint8Array }>; // key = source port
  evsePort: number | null;
}

const concat = (a: Uint8Array, b: Uint8Array) => {
  if (!a.length) return b;
  const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o;
};
const hex = (b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0'); return s; };

export function fmtSec(s: number | null | undefined): string {
  if (s === null || s === undefined || !Number.isFinite(s)) return '—';
  if (s < 59.95) return `${s.toFixed(1)} วิ`;
  const total = Math.round(s), m = Math.floor(total / 60), r = total % 60;
  return `${m}:${String(r).padStart(2, '0')} นาที`;
}

/** Thresholds for "stuck" when the file ends in the middle of a step (normal CableCheck ≈ 16 s, PreCharge ≈ 1–4 s). */
const STUCK_S: Record<string, number> = { CableCheck: 30, PreCharge: 7, CurrentDemand: Infinity };

export function summarizeV2gPcap(bytes: Uint8Array, sessionStartMs?: number | null, opts: { messages?: boolean } = {}): V2gSummary {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 24) throw new Error('ไฟล์สั้นเกินไป ไม่ใช่ pcap');
  const magic = dv.getUint32(0, false);
  let le: boolean, nano = false;
  if (magic === 0xd4c3b2a1) le = true;
  else if (magic === 0xa1b2c3d4) le = false;
  else if (magic === 0x4d3cb2a1) { le = true; nano = true; }
  else if (magic === 0xa1b23c4d) { le = false; nano = true; }
  else throw new Error('ไม่ใช่ไฟล์ pcap แบบ classic (pcapng ยังไม่รองรับ)');
  const linktype = dv.getUint32(20, le);
  if (linktype !== 1) throw new Error(`link type ${linktype} (รองรับแค่ Ethernet)`);

  let off = 24, packets = 0, t0: number | null = null, tLast = 0;
  const slacMatches: number[] = [];
  const slacParams: number[] = [];
  const sdpReqs: number[] = [];
  const sdps: { t: number; tls: boolean; port: number }[] = [];
  const conns: Conn[] = [];
  const open = new Map<string, Conn>();

  while (off + 16 <= bytes.length) {
    const sec = dv.getUint32(off, le), frac = dv.getUint32(off + 4, le), incl = dv.getUint32(off + 8, le);
    const p = off + 16, end = p + incl;
    off = end;
    if (end > bytes.length) break;
    const abs = sec + frac / (nano ? 1e9 : 1e6);
    if (t0 === null) t0 = abs;
    const t = abs - t0;
    tLast = t;
    packets++;
    if (incl < 14) continue;
    const et = dv.getUint16(p + 12, false);
    if (et === 0x88e1) {
      if (incl >= 17) {
        const mm = dv.getUint16(p + 15, true);
        if (mm === 0x607d) slacMatches.push(t);
        else if (mm === 0x6064) slacParams.push(t);
      }
      continue;
    }
    if (et !== 0x86dd || incl < 54) continue;
    const nh = bytes[p + 20], l4 = p + 54;
    if (nh === 17 && end - l4 >= 8) {
      const sp = dv.getUint16(l4, false), dport = dv.getUint16(l4 + 2, false);
      const pl = l4 + 8;
      if ((sp === 15118 || dport === 15118) && end - pl >= 8 && bytes[pl] === 0x01 && bytes[pl + 1] === 0xfe
        && dv.getUint16(pl + 2, false) === 0x9001 && end - pl >= 8 + 20) {
        sdps.push({ t, port: dv.getUint16(pl + 8 + 16, false), tls: bytes[pl + 8 + 18] === 0x00 });
      } else if ((sp === 15118 || dport === 15118) && end - pl >= 8 && bytes[pl] === 0x01 && bytes[pl + 1] === 0xfe
        && dv.getUint16(pl + 2, false) === 0x9000) {
        sdpReqs.push(t);
      }
      continue;
    }
    if (nh !== 6 || end - l4 < 20) continue;
    const sp = dv.getUint16(l4, false), dport = dv.getUint16(l4 + 2, false);
    const seq = dv.getUint32(l4 + 4, false);
    const doff = (bytes[l4 + 12] >> 4) * 4, flags = bytes[l4 + 13];
    const key = sp < dport ? `${sp}-${dport}` : `${dport}-${sp}`;
    let c = open.get(key);
    const syn = (flags & 0x02) !== 0 && (flags & 0x10) === 0;
    if (!c || (syn && c.msgs.length > 0)) {
      c = { ports: [sp, dport], syn, firstT: t, lastT: t, msgs: [], closes: [], dir: new Map(), evsePort: null };
      conns.push(c);
      open.set(key, c);
    }
    c.lastT = t;
    if (flags & 0x01) c.closes.push({ t, port: sp, how: 'FIN' });
    if (flags & 0x04) c.closes.push({ t, port: sp, how: 'RST' });
    const data = bytes.subarray(l4 + doff, end);
    if (!data.length) continue;
    let d = c.dir.get(sp);
    if (!d) { d = { next: null, buf: new Uint8Array(0) }; c.dir.set(sp, d); }
    let seg = data;
    if (d.next !== null) {
      const diff = (seq - d.next) | 0;
      if (diff < 0) { if (-diff >= seg.length) continue; seg = seg.subarray(-diff); }
      else if (diff > 0) d.buf = new Uint8Array(0); // gap in the capture: resync on the next V2GTP header
    }
    d.next = (seq + data.length) >>> 0;
    let buf = concat(d.buf, seg);
    while (buf.length >= 8) {
      if (buf[0] !== 0x01 || buf[1] !== 0xfe) { buf = new Uint8Array(0); break; }
      const len = ((buf[4] << 24) | (buf[5] << 16) | (buf[6] << 8) | buf[7]) >>> 0;
      if (len > 65536) { buf = new Uint8Array(0); break; }
      if (buf.length < 8 + len) break;
      const type = (buf[2] << 8) | buf[3];
      const body = buf.subarray(8, 8 + len);
      buf = buf.subarray(8 + len);
      if (type !== 0x8001) continue;
      const name = exiMessageName(body);
      const fromEvse = name.endsWith('Res');
      if (name !== 'unknown') c.evsePort = fromEvse ? sp : dport;
      c.msgs.push({ t, name, fromEvse, body: hex(body) });
    }
    d.buf = buf.length ? buf.slice() : new Uint8Array(0);
  }
  if (t0 === null) throw new Error('ไม่มีแพ็กเก็ตในไฟล์');

  const v2g = conns.filter(c => c.msgs.length > 0);
  const firstMsgAbs = (c: Conn) => t0! + c.msgs[0].t;
  let idx = -1;
  if (v2g.length) {
    if (sessionStartMs) idx = v2g.findIndex(c => firstMsgAbs(c) * 1000 >= sessionStartMs - 15_000);
    if (idx < 0) idx = v2g.findIndex(c => c.msgs[0].name.startsWith('supportedAppProtocol'));
    if (idx < 0) idx = 0;
  }
  const conn = idx >= 0 ? v2g[idx] : null;
  const prevEnd = idx > 0 ? v2g[idx - 1].lastT : -Infinity;
  const startT = conn ? conn.msgs[0].t : tLast;
  const sdp = [...sdps].reverse().find(s => s.t <= startT + 0.001 && s.t > prevEnd) ?? null;
  const slacT = [...slacMatches].reverse().find(x => x <= (sdp?.t ?? startT) && x > prevEnd) ?? null;
  const slacStart = slacT === null ? null : slacParams.find(x => x > prevEnd && x <= slacT) ?? null;
  const sdpReq = sdp ? [...sdpReqs].reverse().find(x => x <= sdp.t && x > prevEnd) ?? null : null;

  // steps
  const steps: V2gStep[] = [];
  let pendingReq: { t: number; step: V2gStep } | null = null;
  const lat: Map<V2gStep, number[]> = new Map();
  const bodies: Map<V2gStep, Set<string>> = new Map();
  for (const m of conn?.msgs ?? []) {
    const base = m.name.replace(/(Req|Res)$/, '');
    let s = steps[steps.length - 1];
    if (!s || s.step !== base) {
      s = { step: base, state: STEP_STATE[base] ?? null, from: m.t, to: m.t, req: 0, res: 0, resVariants: 0, maxLatencyMs: null };
      steps.push(s); lat.set(s, []); bodies.set(s, new Set());
    }
    s.to = m.t;
    if (m.name.endsWith('Req')) { s.req++; pendingReq = { t: m.t, step: s }; }
    else if (m.name.endsWith('Res')) {
      s.res++; bodies.get(s)!.add(m.body);
      if (pendingReq && pendingReq.step === s) { lat.get(s)!.push((m.t - pendingReq.t) * 1000); pendingReq = null; }
    }
  }
  for (const s of steps) {
    s.resVariants = bodies.get(s)!.size;
    const l = lat.get(s)!;
    s.maxLatencyMs = l.length ? Math.round(Math.max(...l)) : null;
    s.from = round(s.from); s.to = round(s.to);
  }

  const seen = new Set<number>();
  if (slacT !== null) seen.add(1);
  if (sdp) seen.add(2);
  if (conn) seen.add(3);
  for (const s of steps) if (s.state) seen.add(s.state);

  const c0 = conn?.closes[0];
  const close: V2gClose | null = c0 && conn ? { t: round(c0.t), how: c0.how, by: conn.evsePort !== null && c0.port === conn.evsePort ? 'evse' : 'ev' } : null;
  const known = steps.filter(s => s.step !== 'unknown');
  const standard = known.some(s => s.state && s.state >= 5) ? 'DIN 70121' : null;

  const base = {
    v: V2G_PCAP_PARSER_VERSION, packets, firstTs: Math.round(t0 * 1000), spanS: round(tLast),
    slacStartS: slacStart === null ? null : round(slacStart), slacMatchS: slacT === null ? null : round(slacT),
    sdpReqS: sdpReq === null ? null : round(sdpReq),
    tcpOpenS: conn ? round(conn.firstT) : null, tcpSyn: !!conn?.syn, sdp: sdp ? { ...sdp, t: round(sdp.t) } : null,
    sessionsInFile: v2g.length, picked: idx, standard, steps: steps.slice(0, 80), close,
    seen: [...seen].sort((a, b) => a - b),
    ...(opts.messages ? {
      messages: (conn?.msgs ?? []).map(m => ({ t: round(m.t), dir: m.fromEvse ? 'evse' as const : 'ev' as const, name: m.name, len: m.body.length / 2, hex: m.body })),
    } : {}),
  };
  const out = (o: Pick<V2gSummary, 'verdict' | 'label'> & Partial<V2gSummary>): V2gSummary =>
    ({ ...base, chargeS: null, stopState: null, badState: null, detail: null, ...o });

  if (sdp?.tls) return out({ verdict: 'unknown', label: 'เข้ารหัส TLS — อ่านข้อความ V2G ไม่ได้', stopState: 2 });
  if (!conn) {
    const what = slacT !== null ? (sdp ? 'ผ่าน SLAC และ SDP แต่ไม่มีข้อความ V2G' : 'ผ่าน SLAC แต่ไม่มี SDP') : 'ไม่มี SLAC / ข้อความ V2G ในไฟล์';
    return out({ verdict: 'empty', label: what, stopState: slacT !== null ? (sdp ? 2 : 1) : null });
  }
  if (!standard) return out({ verdict: 'unknown', label: 'อ่านชื่อข้อความไม่ได้ (ไม่ใช่ DIN 70121?)', stopState: 4 });

  const last = steps[steps.length - 1];
  const stopReq = steps.find(s => s.step === 'SessionStop');
  const cdIdx = steps.map(s => s.step).lastIndexOf('CurrentDemand');
  const lastMsgT = conn.msgs[conn.msgs.length - 1].t;
  const cutBy = close ? (close.by === 'evse' ? 'ตู้' : 'รถ') : '';

  if (cdIdx >= 0) {
    const cd = steps[cdIdx];
    const chargeS = round(cd.to - cd.from);
    const after = steps.slice(cdIdx + 1);
    const pdStop = after.find(s => s.step === 'PowerDelivery');
    if (stopReq && stopReq.res > 0) {
      return out({ verdict: 'ok', chargeS, stopState: 15, label: `จบครบขั้น · ชาร์จ ${fmtSec(chargeS)}`,
        detail: pdStop?.maxLatencyMs != null ? `PowerDelivery (stop) ตอบใน ${fmtSec(pdStop.maxLatencyMs / 1000)}` : null });
    }
    if (close && close.by === 'evse' && !(pdStop && pdStop.res > 0)) {
      const rst = conn.closes.find(x => x.how === 'RST' && x.port === conn.evsePort);
      return out({
        verdict: 'abort', chargeS, stopState: 13,
        label: `ชาร์จ ${fmtSec(chargeS)} → ตู้ปิด TCP${pdStop && pdStop.req > 0 ? ' ไม่ตอบ PowerDelivery' : ''}`,
        detail: `ตู้ส่ง ${close.how} ที่ T+${close.t.toFixed(2)} วิ${rst && rst !== conn.closes[0] ? ` · RST ${round(rst.t).toFixed(2)}` : ''} · ไม่มี SessionStop`,
      });
    }
    const where = last.step === 'CurrentDemand' ? `ระหว่างชาร์จ · เห็น ${fmtSec(chargeS)}`
      : last.step === 'SessionStop' ? `ตอน SessionStop · ชาร์จ ${fmtSec(chargeS)}`
        : `หลัง ${last.step} · ชาร์จ ${fmtSec(chargeS)}`;
    return out({ verdict: 'partial', chargeS, stopState: last.state ?? 13, label: `pcap จบ${where}`,
      detail: idx > 0 ? 'ต้นไฟล์มีท้ายของ session ก่อนหน้าติดมา' : null });
  }

  // did not reach CurrentDemand: where did it stop?
  const stuck = [...steps].reverse().find(s => s.step !== 'SessionStop' && s.step !== 'unknown') ?? last;
  const dur = round(stuck.to - stuck.from);
  const ended = !!stopReq || !!close;
  const stillOpen = !ended && tLast - lastMsgT < 5;
  const long = dur >= (STUCK_S[stuck.step] ?? 5);
  if (!ended && !long) {
    return out({ verdict: 'partial', stopState: stuck.state, label: `pcap จบที่ ${stuck.step}${stillOpen ? '' : ' (ไม่มีข้อความต่อ)'}` });
  }
  const notes: string[] = [];
  if (stuck.res > 0 && stuck.resVariants === 1 && stuck.res >= 4) notes.push('ตู้ตอบเหมือนเดิมทุกรอบ');
  if (stuck.res < stuck.req) notes.push(`ตู้ไม่ตอบ ${stuck.req - stuck.res} รอบ`);
  if (!ended) notes.push('pcap จบระหว่างที่ยังค้างอยู่');
  const tail = stopReq ? ' → รถสั่งหยุด' : close ? ` → ${cutBy}ปิดการเชื่อมต่อ` : '';
  return out({
    verdict: 'fail', stopState: stuck.state, badState: stuck.state,
    label: `ค้าง ${stuck.step} ${fmtSec(dur)} (${stuck.req} รอบ)${tail}`,
    detail: notes.join(' · ') || null,
  });
}

const round = (x: number) => Math.round(x * 1000) / 1000;

/** 15 cells for the V2G bar: 'ok' | 'bad' | 'warn' | 'skip' | 'none'. */
export function v2gBar(s: Pick<V2gSummary, 'seen' | 'verdict' | 'badState'>): ('ok' | 'bad' | 'warn' | 'skip' | 'none')[] {
  const seen = new Set(s.seen);
  return V2G_STATES.map(({ n }) => {
    if (s.verdict === 'fail' && n === s.badState) return 'bad';
    if (s.verdict === 'abort' && n >= 14) return 'warn';
    if (s.verdict === 'fail' && s.badState !== null && n > s.badState) return 'none';
    if (seen.has(n)) return 'ok';
    if (s.verdict === 'ok' && n === 14) return 'skip';
    return 'none';
  });
}
