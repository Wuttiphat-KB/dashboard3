import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIN_BODY, exiMessageName, fmtSec, summarizeV2gPcap, v2gBar } from '../lib/v2gPcap';

// ── synthetic pcap builder (no real capture in the repo: those hold the car's MAC) ──────────────────────
const EV = 49153, SECC = 61851;

/** Minimal DIN EXI body: header bits up to the 6-bit body element index (all the parser reads). */
function dinBody(name: string, sid = [1, 2, 3, 4, 5, 6, 7, 8]): Uint8Array {
  const bits: number[] = [];
  const put = (v: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  put(77, 7); put(0, 3); put(sid.length, 8); for (const b of sid) put(b, 8);
  put(0, 1); put(2, 2); put(0, 1); put(DIN_BODY.indexOf(name as typeof DIN_BODY[number]), 6);
  while (bits.length % 8) bits.push(0);
  const out = [0x80];
  for (let i = 0; i < bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  out.push(0x00, 0x00); // some payload after the index
  return Uint8Array.from(out);
}
const body = (name: string) => name === 'supportedAppProtocolReq' ? Uint8Array.from([0x80, 0x00, 0xdb, 0xab])
  : name === 'supportedAppProtocolRes' ? Uint8Array.from([0x80, 0x40, 0x02, 0x80]) : dinBody(name);

class Cap {
  pkts: { t: number; frame: Uint8Array }[] = [];
  seq = new Map<number, number>();
  constructor(public t0 = 1_797_407_482) {}
  private eth(type: number, payload: Uint8Array) {
    const f = new Uint8Array(14 + payload.length);
    f.set([2, 0, 0, 0, 0, 1, 2, 0, 0, 0, 0, 2]); f[12] = type >> 8; f[13] = type & 255; f.set(payload, 14);
    return f;
  }
  private ip6(nh: number, l4: Uint8Array) {
    const h = new Uint8Array(40 + l4.length);
    h[0] = 0x60; h[4] = l4.length >> 8; h[5] = l4.length & 255; h[6] = nh; h[7] = 64; h.set(l4, 40);
    return h;
  }
  slacMatch(t: number) { this.pkts.push({ t, frame: this.eth(0x88e1, Uint8Array.from([1, 0x7d, 0x60, 0, 0])) }); }
  sdpRes(t: number, tls = false) {
    const v = new Uint8Array(8 + 20);
    v.set([1, 0xfe, 0x90, 0x01, 0, 0, 0, 20]);
    v[8 + 16] = SECC >> 8; v[8 + 17] = SECC & 255; v[8 + 18] = tls ? 0x00 : 0x10;
    const u = new Uint8Array(8 + v.length);
    u[0] = 15118 >> 8; u[1] = 15118 & 255; u[2] = EV >> 8; u[3] = EV & 255; u[5] = u.length; u.set(v, 8);
    this.pkts.push({ t, frame: this.eth(0x86dd, this.ip6(17, u)) });
  }
  tcp(t: number, sp: number, dp: number, flags: number, payload = new Uint8Array(0)) {
    const s = this.seq.get(sp) ?? 1000;
    const h = new Uint8Array(20 + payload.length);
    h[0] = sp >> 8; h[1] = sp & 255; h[2] = dp >> 8; h[3] = dp & 255;
    h[4] = (s >>> 24) & 255; h[5] = (s >>> 16) & 255; h[6] = (s >>> 8) & 255; h[7] = s & 255;
    h[12] = 5 << 4; h[13] = flags; h.set(payload, 20);
    this.seq.set(sp, s + payload.length + (flags & 0x03 ? 1 : 0));
    this.pkts.push({ t, frame: this.eth(0x86dd, this.ip6(6, h)) });
  }
  msg(t: number, name: string) {
    const b = body(name);
    const v = new Uint8Array(8 + b.length);
    v.set([1, 0xfe, 0x80, 0x01, 0, 0, b.length >> 8, b.length & 255]); v.set(b, 8);
    const fromEvse = name.endsWith('Res');
    this.tcp(t, fromEvse ? SECC : EV, fromEvse ? EV : SECC, 0x18, v);
  }
  /** Req/Res pairs; `res` false = no answer. */
  step(t: number, name: string, rounds = 1, every = 0.3, res = true) {
    for (let i = 0; i < rounds; i++) { this.msg(t + i * every, `${name}Req`); if (res) this.msg(t + i * every + 0.002, `${name}Res`); }
    return t + rounds * every;
  }
  setup(t: number) {
    this.slacMatch(t); this.sdpRes(t + 1);
    this.tcp(t + 1.1, EV, SECC, 0x02); this.tcp(t + 1.101, SECC, EV, 0x12);
    let x = this.step(t + 1.2, 'supportedAppProtocol');
    for (const s of ['SessionSetup', 'ServiceDiscovery', 'ServicePaymentSelection', 'ContractAuthentication', 'ChargeParameterDiscovery']) x = this.step(x, s);
    return this.step(x, 'CableCheck', 50);
  }
  bytes(): Uint8Array {
    const parts: Uint8Array[] = [];
    const g = new Uint8Array(24); const dv = new DataView(g.buffer);
    dv.setUint32(0, 0xa1b2c3d4, true); dv.setUint16(4, 2, true); dv.setUint16(6, 4, true); dv.setUint32(16, 65535, true); dv.setUint32(20, 1, true);
    parts.push(g);
    for (const p of this.pkts) {
      const h = new Uint8Array(16); const d = new DataView(h.buffer);
      const abs = this.t0 + p.t;
      d.setUint32(0, Math.floor(abs), true); d.setUint32(4, Math.round((abs % 1) * 1e6), true);
      d.setUint32(8, p.frame.length, true); d.setUint32(12, p.frame.length, true);
      parts.push(h, p.frame);
    }
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
}

// ── tests ────────────────────────────────────────────────────────────────────────────────────────────────
test('message names: OpenV2Gx README examples + supportedAppProtocol', () => {
  const h = (x: string) => Uint8Array.from(x.match(/../g)!.map(b => parseInt(b, 16)));
  assert.equal(exiMessageName(h('809a001150400000c80006400000')), 'PreChargeReq');
  assert.equal(exiMessageName(h('809a02004080c1014181c210e0004080000193f0080c82800030')), 'CurrentDemandRes');
  assert.equal(exiMessageName(h('8000dbab9371d3234b71d1b981899189')), 'supportedAppProtocolReq');
  assert.equal(exiMessageName(h('80400280')), 'supportedAppProtocolRes');
  assert.equal(exiMessageName(h('8098')), 'unknown');
  assert.equal(exiMessageName(dinBody('WeldingDetectionRes')), 'WeldingDetectionRes');
});

test('stuck in PreCharge, same answer every round, EV stops → fail at state 11', () => {
  const c = new Cap();
  let t = c.setup(0);
  t = c.step(t + 0.5, 'PreCharge', 65);
  c.step(t, 'SessionStop');
  c.tcp(t + 0.01, SECC, EV, 0x11);
  const s = summarizeV2gPcap(c.bytes());
  assert.equal(s.verdict, 'fail');
  assert.equal(s.badState, 11);
  assert.equal(s.standard, 'DIN 70121');
  assert.match(s.label, /^ค้าง PreCharge 19\.\d วิ \(65 รอบ\) → รถสั่งหยุด$/);
  assert.match(s.detail ?? '', /ตู้ตอบเหมือนเดิมทุกรอบ/);
  assert.deepEqual(s.close && { by: s.close.by, how: s.close.how }, { by: 'evse', how: 'FIN' });
  const cab = s.steps.find(x => x.step === 'CableCheck')!;
  assert.equal(cab.req, 50); assert.equal(cab.res, 50); assert.equal(cab.state, 10);
  assert.ok(s.slacMatchS !== null && s.sdp && !s.sdp.tls && s.sdp.port === SECC);
  assert.equal(s.tcpSyn, true); assert.equal(s.tcpOpenS, 1.1); assert.equal(s.slacStartS, null);
  const bar = v2gBar(s);
  assert.equal(bar[10], 'bad'); assert.equal(bar[9], 'ok'); assert.equal(bar[14], 'none');
});

test('EVSE closes TCP during CurrentDemand and resets the stop request → abort', () => {
  const c = new Cap();
  let t = c.setup(0);
  t = c.step(t, 'PreCharge', 5);
  t = c.step(t, 'PowerDelivery');
  t = c.step(t, 'CurrentDemand', 80);
  c.tcp(t, SECC, EV, 0x11);            // FIN from the charger
  c.msg(t + 0.28, 'PowerDeliveryReq');
  c.tcp(t + 0.281, SECC, EV, 0x04);    // RST
  const s = summarizeV2gPcap(c.bytes());
  assert.equal(s.verdict, 'abort');
  assert.match(s.label, /→ ตู้ปิด TCP ไม่ตอบ PowerDelivery$/);
  assert.match(s.detail ?? '', /FIN .* RST/);
  assert.ok(s.chargeS! > 23 && s.chargeS! < 24);
  assert.deepEqual(v2gBar(s).slice(12), ['ok', 'warn', 'warn']);
});

test('normal end → ok; PowerDelivery stop answered ~1 s', () => {
  const c = new Cap();
  let t = c.setup(0);
  t = c.step(t, 'PreCharge', 5);
  t = c.step(t, 'PowerDelivery');
  t = c.step(t, 'CurrentDemand', 20);
  c.msg(t, 'PowerDeliveryReq'); c.msg(t + 1.005, 'PowerDeliveryRes');
  t = c.step(t + 1.1, 'SessionStop');
  c.tcp(t, SECC, EV, 0x11); c.tcp(t + 0.02, EV, SECC, 0x11);
  const s = summarizeV2gPcap(c.bytes());
  assert.equal(s.verdict, 'ok');
  assert.match(s.label, /^จบครบขั้น · ชาร์จ 5\.\d วิ$/);
  assert.match(s.detail ?? '', /PowerDelivery \(stop\) ตอบใน 1\.0 วิ/);
  assert.equal(v2gBar(s)[13], 'skip');
});

test('file ends while charging → partial; picks the session by start time', () => {
  const c = new Cap();
  // tail of the previous session (no SDP, no SYN), then the real one 30 s later
  c.step(0, 'CurrentDemand', 10);
  c.step(3, 'SessionStop');
  let t = c.setup(30);
  t = c.step(t, 'PreCharge', 5);
  t = c.step(t, 'PowerDelivery');
  c.step(t, 'CurrentDemand', 30);
  const s = summarizeV2gPcap(c.bytes(), (c.t0 + 29) * 1000);
  assert.equal(s.sessionsInFile, 2);
  assert.equal(s.picked, 1);
  assert.equal(s.verdict, 'partial');
  assert.match(s.label, /^pcap จบระหว่างชาร์จ · เห็น 8\.\d วิ$/);
});

test('short stop in CableCheck without an end is partial, not fail; TLS and junk', () => {
  const c = new Cap();
  c.setup(0);
  assert.equal(summarizeV2gPcap(c.bytes()).verdict, 'partial');

  const tls = new Cap();
  tls.slacMatch(0); tls.sdpRes(1, true);
  assert.equal(summarizeV2gPcap(tls.bytes()).verdict, 'unknown');

  const none = new Cap();
  none.slacMatch(0);
  const e = summarizeV2gPcap(none.bytes());
  assert.equal(e.verdict, 'empty');
  assert.equal(e.label, 'ผ่าน SLAC แต่ไม่มี SDP');

  assert.throws(() => summarizeV2gPcap(Uint8Array.from([1, 2, 3])));
  assert.throws(() => summarizeV2gPcap(new Uint8Array(24)));
});

test('fmtSec rounds into the next minute', () => {
  assert.equal(fmtSec(179.6), '3:00 นาที');
  assert.equal(fmtSec(59.96), '1:00 นาที');
  assert.equal(fmtSec(61.4), '1:01 นาที');
});

test('messages only on request, in order, with direction', () => {
  const c = new Cap();
  let t = c.setup(0);
  t = c.step(t + 0.5, 'PreCharge', 3);
  c.step(t, 'SessionStop');
  const b = c.bytes();
  assert.equal(summarizeV2gPcap(b).messages, undefined);
  const m = summarizeV2gPcap(b, null, { messages: true }).messages!;
  assert.equal(m[0].name, 'supportedAppProtocolReq'); assert.equal(m[0].dir, 'ev');
  assert.equal(m[1].dir, 'evse');
  const pre = m.filter(x => x.name.startsWith('PreCharge'));
  assert.equal(pre.length, 6);
  assert.equal(m[m.length - 1].name, 'SessionStopRes');
  assert.ok(m.every(x => x.hex.length === x.len * 2));
});
