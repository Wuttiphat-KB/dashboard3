import assert from 'node:assert/strict';
import test from 'node:test';
import {
  METER_ANOMALY_LIMITS,
  analyzeMeterDocs,
  applyAcks,
  configFindings,
  describeFinding,
  parseMeterTime,
  type MeterDocLike,
  type MeterStationLike,
} from '../lib/meterAnomaly';

const H = 3_600_000;
const MIN = 60_000;
const NOW = Date.parse('2026-12-14T13:00:00.000Z');   // 20:00 Bangkok

/** Charger local time (Asia/Bangkok, no zone, 6-digit fraction) as CP.py writes timestampN. */
const local = (ms: number) => new Date(ms + 7 * H).toISOString().slice(0, 23) + '456';
const utc = (ms: number) => new Date(ms).toISOString();

const ST: MeterStationLike = {
  id: 'ST1', name: 'ST1', chargerHeads: 2,
  mqttTopics: { meter: 'OCPP/ST1/meter', heartbeat: 'OCPP/ST1/heartbeat' },
  mongoCollections: { meter: 'ST1' },
};

/**
 * Build the messages CP.py would send: each entry = one head stopping at `at` with its new value.
 * The other head repeats its last value and time. `clockMs` shifts the charger clock.
 */
function cpStream(stops: { at: number; head: 1 | 2; wh: number }[], start = { wh1: 1_000_000, wh2: 2_000_000, at: NOW - 5 * 86_400_000 }, clockMs = 0): MeterDocLike[] {
  let m1 = start.wh1, m2 = start.wh2, t1 = local(start.at + clockMs), t2 = local(start.at + clockMs);
  return stops.map((s, i) => {
    if (s.head === 1) { m1 = s.wh; t1 = local(s.at + clockMs); } else { m2 = s.wh; t2 = local(s.at + clockMs); }
    return {
      _id: `id${i}`,
      receivedAt: new Date(s.at),
      payload: { meter1: m1, meter2: m2, timestamp1: t1, timestamp2: t2, timestamp: utc(s.at + clockMs) },
    };
  });
}

const rules = (docs: MeterDocLike[], st = ST) => analyzeMeterDocs(st, docs, NOW).findings.map(f => `${f.rule}${f.head ?? ''}`).sort();

test('parseMeterTime: zone-less strings are Bangkok time, Z is UTC, long fractions parse', () => {
  assert.equal(parseMeterTime('2026-12-14T20:00:00.123456'), Date.parse('2026-12-14T13:00:00.123Z'));
  assert.equal(parseMeterTime('2026-12-14T13:00:00.123Z'), Date.parse('2026-12-14T13:00:00.123Z'));
  assert.equal(parseMeterTime('2026-12-14 20:00:00'), Date.parse('2026-12-14T13:00:00Z'));
  assert.equal(parseMeterTime(''), null);
  assert.equal(parseMeterTime('nonsense'), null);
});

test('normal sessions on both heads: no findings; the idle head has no extra readings', () => {
  const docs = cpStream([
    { at: NOW - 30 * H, head: 1, wh: 1_040_000 },
    { at: NOW - 26 * H, head: 2, wh: 2_050_000 },
    { at: NOW - 20 * H, head: 1, wh: 1_085_000 },
    { at: NOW - 10 * H, head: 1, wh: 1_120_000 },
  ]);
  const a = analyzeMeterDocs(ST, docs, NOW);
  assert.deepEqual(a.findings, []);
  assert.equal(a.periodic, false);
  assert.equal(a.readings[1].length, 3);                       // first message (start) + 2 sessions
  assert.equal(a.readings[2].length, 2);                       // start + its one session
  assert.equal(a.readings[1][0].deltaWh, 35_000);              // newest first
  assert.equal(a.readings[1][0].result, 'ok');
});

test('decrease: value going down is a critical event, gone after 7 days', () => {
  const docs = cpStream([
    { at: NOW - 20 * H, head: 2, wh: 2_050_000 },
    { at: NOW - 10 * H, head: 2, wh: 0 },
  ]);
  const a = analyzeMeterDocs(ST, docs, NOW, { withRaw: true });
  assert.deepEqual(a.findings.map(f => f.rule), ['decrease']);
  const f = a.findings[0];
  assert.equal(f.head, 2);
  assert.equal(f.fromWh, 2_050_000);
  assert.equal(f.toWh, 0);
  assert.ok(f.raw);
  assert.match(describeFinding(f).detail, /2,050\.00 → 0\.00 kWh/);
  assert.equal(a.readings[2][0].result, 'decrease');

  assert.deepEqual(rules(docs.map(d => ({ ...d })), ST).length, 1);
  const old = analyzeMeterDocs(ST, docs, NOW + 8 * 86_400_000);
  assert.deepEqual(old.findings, []);                          // outside the window
});

test('jump: more energy than the head can deliver in the time since its last session', () => {
  const docs = cpStream([
    { at: NOW - 3 * H, head: 1, wh: 1_040_000 },
    { at: NOW - 3 * H + 18 * MIN, head: 1, wh: 1_040_000 + 655_360 },   // torn 16-bit word
  ]);
  const a = analyzeMeterDocs(ST, docs, NOW);
  assert.deepEqual(a.findings.map(f => f.rule), ['jump']);
  assert.ok(a.findings[0].impliedKw! > 2000);

  // 60 kWh in one hour is a normal session.
  assert.deepEqual(rules(cpStream([
    { at: NOW - 3 * H, head: 1, wh: 1_040_000 },
    { at: NOW - 2 * H, head: 1, wh: 1_100_000 },
  ])), []);

  // More than 300 kWh in one session, however long the gap.
  assert.deepEqual(rules(cpStream([
    { at: NOW - 100 * H, head: 1, wh: 1_040_000 },
    { at: NOW - 2 * H, head: 1, wh: 1_400_000 },
  ])), ['jump1']);
});

test('jump: the gap is measured from the head\'s own last reading, not the last message', () => {
  // Head 2 stopped at -8 h. Head 1 stops at -3 h (message repeats head 2). Head 2 stops at -2h55m
  // with 100 kWh: 100 kWh over 5 h 5 min = ~20 kW, fine (from the last message it would be 1,200 kW).
  const docs = cpStream([
    { at: NOW - 8 * H, head: 2, wh: 2_050_000 },
    { at: NOW - 3 * H, head: 1, wh: 1_040_000 },
    { at: NOW - 3 * H + 5 * MIN, head: 2, wh: 2_150_000 },
  ]);
  assert.deepEqual(rules(docs), []);
});

test('frozen: three finished sessions in a row with no increase', () => {
  const stops = [
    { at: NOW - 30 * H, head: 1 as const, wh: 1_040_000 },
    { at: NOW - 20 * H, head: 1 as const, wh: 1_040_000 },
    { at: NOW - 15 * H, head: 1 as const, wh: 1_040_000 },
    { at: NOW - 10 * H, head: 1 as const, wh: 1_040_000 },
  ];
  const a = analyzeMeterDocs(ST, cpStream(stops), NOW);
  assert.deepEqual(a.findings.map(f => `${f.rule}${f.head}`), ['frozen1']);
  assert.equal(a.findings[0].count, 3);
  assert.equal(a.readings[1][0].result, 'zero');

  // Three within minutes (failed starts) → not frozen.
  assert.deepEqual(rules(cpStream([
    { at: NOW - 30 * H, head: 1, wh: 1_040_000 },
    { at: NOW - 60 * MIN, head: 1, wh: 1_040_000 },
    { at: NOW - 50 * MIN, head: 1, wh: 1_040_000 },
    { at: NOW - 40 * MIN, head: 1, wh: 1_040_000 },
  ])), []);
  // Two only → nothing; an increase ends the streak.
  assert.deepEqual(rules(cpStream(stops.slice(0, 3))), []);
  assert.deepEqual(rules(cpStream([...stops, { at: NOW - 5 * H, head: 1, wh: 1_060_000 }])), []);
});

test('frozen: a value repeated after a CP.py restart is not a session', () => {
  // Head 2's time changes (restart) but its value is read long before the message: carry, not zero.
  const base = cpStream([{ at: NOW - 30 * H, head: 2, wh: 2_050_000 }]);
  const restarts = [20, 15, 10, 5].map((h, i) => ({
    _id: `r${i}`,
    receivedAt: new Date(NOW - h * H),
    payload: {
      meter1: 1_000_000 + i * 10_000, meter2: 2_050_000,
      timestamp1: local(NOW - h * H), timestamp2: local(NOW - h * H - 2 * H),   // CP.py start time
      timestamp: utc(NOW - h * H),
    },
  }));
  const a = analyzeMeterDocs(ST, [...base, ...restarts], NOW);
  assert.deepEqual(a.findings, []);
  assert.equal(a.readings[2][0].result, 'carry');
});

test('periodic publisher: no frozen and no burst for an idle head sent every minute', () => {
  const docs: MeterDocLike[] = [];
  for (let i = 0; i < 300; i++) {
    const at = NOW - (300 - i) * MIN;
    docs.push({ _id: `p${i}`, receivedAt: new Date(at), payload: { meter1: 1_000_000, meter2: 2_000_000 + i * 100, timestamp1: local(at), timestamp2: local(at), timestamp: utc(at) } });
  }
  const a = analyzeMeterDocs(ST, docs, NOW);
  assert.equal(a.periodic, true);
  assert.deepEqual(a.findings, []);
});

test('equal heads: meter1 == meter2 > 0 in the last 3 messages; not on a one-head station', () => {
  const docs = [0, 1, 2].map(i => ({
    _id: `e${i}`, receivedAt: new Date(NOW - (10 - i) * H),
    payload: { meter1: 5_000_000 + i, meter2: 5_000_000 + i, timestamp1: local(NOW - (10 - i) * H), timestamp2: local(NOW - (10 - i) * H), timestamp: utc(NOW - (10 - i) * H) },
  }));
  assert.deepEqual(rules(docs), ['equalHeads']);
  assert.deepEqual(rules(docs, { ...ST, chargerHeads: 1 }), []);
  assert.deepEqual(rules(docs.slice(1)), []);
});

test('clock: charger time 7 h behind the server', () => {
  const docs = cpStream([
    { at: NOW - 20 * H, head: 1, wh: 1_040_000 },
    { at: NOW - 10 * H, head: 1, wh: 1_080_000 },
  ], undefined, -7 * H);
  const a = analyzeMeterDocs(ST, docs, NOW);
  assert.deepEqual(a.findings.map(f => f.rule), ['clock']);
  assert.ok(Math.abs(a.findings[0].skewMs! + 7 * H) < 1000);
  assert.match(describeFinding(a.findings[0]).detail, /ช้ากว่า server 7 ชม\./);
  assert.match(describeFinding(a.findings[0]).hint, /พอดี 7 ชม\./);
});

test('burst: many messages in the last hour against a quiet baseline', () => {
  const stops = [];
  for (let i = 0; i < 10; i++) stops.push({ at: NOW - (100 - i * 8) * H, head: 1 as const, wh: 1_000_000 + i * 20_000 });
  for (let i = 0; i < 20; i++) stops.push({ at: NOW - 50 * MIN + i * 2 * MIN, head: (i % 2 ? 1 : 2) as 1 | 2, wh: (i % 2 ? 1_200_000 : 2_000_000) + i * 1000 });
  const a = analyzeMeterDocs(ST, cpStream(stops), NOW);
  const burst = a.findings.find(f => f.rule === 'burst');
  assert.ok(burst);
  assert.equal(burst!.perHour, 20);
});

test('config: no topic, topic not matching the heartbeat, no collection', () => {
  assert.deepEqual(configFindings({ id: 'A', mqttTopics: { meter: '', heartbeat: 'OCPP/26003/heartbeat' }, mongoCollections: { meter: 'x' } }).map(f => f.rule), ['noTopic']);
  const mis = configFindings({ id: 'Sangkha3', mqttTopics: { meter: 'OCPP/Sangkha3/meter', heartbeat: 'OCPP/PT_Sangkha3/heartbeat' }, mongoCollections: { meter: 'Sangkha3' } });
  assert.deepEqual(mis.map(f => f.rule), ['topicMismatch']);
  assert.equal(mis[0].heartbeatTopic, 'OCPP/PT_Sangkha3/heartbeat');
  assert.deepEqual(configFindings({ id: 'B', mqttTopics: { meter: 'OCPP/amphawa/meter', heartbeat: 'OCPP/amphawa/heartbeat' }, mongoCollections: { meter: '' } }).map(f => f.rule), ['noCollection']);
  assert.deepEqual(configFindings(ST), []);
  // A topic in another form is not compared.
  assert.deepEqual(configFindings({ ...ST, mqttTopics: { meter: 'site/meter', heartbeat: 'OCPP/ST1/heartbeat' } }), []);
});

test('acks hide an event up to its time; a later event shows again', () => {
  const docs = cpStream([
    { at: NOW - 20 * H, head: 2, wh: 2_050_000 },
    { at: NOW - 10 * H, head: 2, wh: 0 },
  ]);
  const fs = analyzeMeterDocs(ST, docs, NOW).findings;
  const ack = { stationId: 'ST1', rule: 'decrease' as const, head: 2, upTo: fs[0].at! };
  assert.deepEqual(applyAcks(fs, [ack]), []);
  assert.equal(applyAcks(fs, [{ ...ack, upTo: new Date(NOW - 11 * H) }]).length, 1);
  assert.equal(applyAcks(fs, [{ ...ack, head: 1 }]).length, 1);
});

test('only the newest maxDocs messages are used', () => {
  assert.equal(METER_ANOMALY_LIMITS.maxDocs, 300);
  const docs: MeterDocLike[] = [];
  for (let i = 0; i < 400; i++) docs.push({ _id: `d${i}`, receivedAt: new Date(NOW - (400 - i) * 30 * MIN), payload: { meter1: 1_000_000 + i * 1000, meter2: 2_000_000, timestamp1: local(NOW - (400 - i) * 30 * MIN), timestamp2: local(NOW - 300 * H), timestamp: utc(NOW - (400 - i) * 30 * MIN) } });
  assert.equal(analyzeMeterDocs(ST, docs, NOW).docsChecked, 300);
});

test('restartZero: SKY_Phraeksa2 14 Dec — 0 sent for the idle head after program restarts', () => {
  const at = (s: string) => Date.parse(s + '+07:00');
  const msg = (id: string, rx: string, m1: number, t1: string, m2: number, t2: string): MeterDocLike => ({
    _id: id, receivedAt: new Date(at(rx)),
    payload: { meter1: m1, meter2: m2, timestamp1: t1 + '.123456', timestamp2: t2 + '.123456', timestamp: utc(at(rx)) },
  });
  const now = at('2026-12-14T21:00:00');
  const docs = [
    msg('a', '2026-12-13T22:46:43', 863_740, '2026-12-13T22:46:43', 765_460, '2026-12-13T17:27:04'),
    msg('b', '2026-12-14T10:19:42', 0,       '2026-12-14T00:45:48', 786_170, '2026-12-14T10:19:42'),
    msg('c', '2026-12-14T11:53:23', 886_910, '2026-12-14T11:53:23', 0,       '2026-12-14T10:44:43'),
    msg('d', '2026-12-14T13:09:00', 907_750, '2026-12-14T13:09:00', 0,       '2026-12-14T10:44:43'),
    msg('e', '2026-12-14T20:40:09', 1_065_070, '2026-12-14T20:40:09', 0,     '2026-12-14T10:44:43'),
  ];
  const a = analyzeMeterDocs(ST, docs, now);
  assert.deepEqual(a.findings.map(f => `${f.rule}${f.head}`).sort(), ['restartZero1', 'restartZero2']);
  const h1 = a.findings.find(f => f.head === 1)!;
  const h2 = a.findings.find(f => f.head === 2)!;
  assert.equal(h1.fromWh, 863_740);
  assert.equal(h1.ongoing, false);                     // head 1 has real values again
  assert.equal(h2.fromWh, 786_170);
  assert.equal(h2.ongoing, true);                      // head 2 is still sent as 0
  assert.equal(h2.startedAt, new Date(at('2026-12-14T10:44:43.123')).toISOString());
  assert.match(describeFinding(h2).detail, /ส่ง 0 แทน 786\.17 kWh · โปรแกรมบนตู้เริ่มเมื่อ 14\/12 10:44/);
  // Head 1's next real value is compared with 863.74, not with the 0: +23.17 kWh, no jump.
  const r = a.readings[1].find(x => x.docId === 'c')!;
  assert.equal(r.deltaWh, 23_170);
  assert.equal(r.result, 'ok');
  assert.equal(a.readings[1].find(x => x.docId === 'b')!.result, 'restartZero');
});

test('jump: gap counts from the last increase — Samutsongkhram4 14 Dec, 0-kWh stops before a real session', () => {
  // Real: start 21:57:30 at 76,704.76, stop 22:19:49 at 76,728.55 (+23.79 kWh in 22 min, max 83 kW).
  // Between, head 1 had readings with no increase (StopTransaction with transactionId 0 and others).
  const at = (s: string) => Date.parse(s + '+07:00');
  const stop1 = (id: string, t: string, wh: number): MeterDocLike => ({
    _id: id, receivedAt: new Date(at(t)),
    payload: { meter1: wh, meter2: 80_685_690, timestamp1: t + '.123456', timestamp2: '2026-12-14T18:00:00.000000', timestamp: utc(at(t)) },
  });
  const docs = [
    stop1('a', '2026-12-14T18:27:51', 76_669_320),
    stop1('b', '2026-12-14T20:29:04', 76_704_760),
    stop1('c', '2026-12-14T20:34:49', 76_704_760),
    stop1('d', '2026-12-14T20:43:00', 76_704_760),
    stop1('e', '2026-12-14T21:19:29', 76_704_760),
    stop1('f', '2026-12-14T22:17:16', 76_704_760),
    stop1('g', '2026-12-14T22:19:49', 76_728_550),
  ];
  const a = analyzeMeterDocs(ST, docs, at('2026-12-14T22:30:00'));
  assert.deepEqual(a.findings.filter(f => f.rule === 'jump'), []);
  assert.deepEqual(a.findings, []);       // 0-kWh stops minutes apart are not a stuck meter
  const r = a.readings[1][0];
  assert.equal(r.deltaWh, 23_790);
  assert.equal(r.result, 'ok');
  assert.ok(r.gapMs! > 110 * MIN && r.minKw! < 20);     // from 20:29:04 (last increase), ~13 kW
});

test('otherHead: Wachirabarami1 — head 1 value sent as head 2 after restarts', () => {
  const at = (s: string) => Date.parse(s + '+07:00');
  const msg = (id: string, rx: string, m1: number, t1: string, m2: number, t2: string): MeterDocLike => ({
    _id: id, receivedAt: new Date(at(rx)),
    payload: { meter1: m1, meter2: m2, timestamp1: t1 + '.1', timestamp2: t2 + '.1', timestamp: utc(at(rx)) },
  });
  const docs = [
    msg('a', '2026-12-13T20:23:41', 74_526_690, '2026-12-13T17:55:50', 24_156_170, '2026-12-13T20:23:41'),
    msg('b', '2026-12-13T20:26:49', 74_566_880, '2026-12-13T20:26:49', 24_156_170, '2026-12-13T20:23:41'),
    msg('c', '2026-12-13T21:21:23', 74_581_520, '2026-12-13T21:21:23', 74_581_520, '2026-12-13T21:21:23'),
    msg('d', '2026-12-13T21:44:41', 74_605_340, '2026-12-13T21:44:41', 74_581_520, '2026-12-13T21:21:23'),
    msg('e', '2026-12-14T12:56:04', 74_611_240, '2026-12-14T12:56:04', 74_611_240, '2026-12-14T12:56:04'),
    msg('f', '2026-12-14T13:28:58', 74_639_440, '2026-12-14T13:28:58', 74_611_240, '2026-12-14T12:56:04'),
    msg('g', '2026-12-14T13:31:09', 74_639_440, '2026-12-14T13:28:58', 24_156_260, '2026-12-14T13:31:09'),
  ];
  const a = analyzeMeterDocs(ST, docs, at('2026-12-14T23:00:00'));
  assert.deepEqual(a.findings.map(f => `${f.rule}${f.head}`), ['otherHead2']);
  const f = a.findings[0];
  assert.equal(f.count, 2);
  assert.equal(f.sourceHead, 1);
  assert.equal(f.toWh, 74_611_240);
  assert.equal(f.fromWh, 24_156_170);
  assert.match(describeFinding(f).title, /ตู้ส่งค่าจากหัว 1 มา/);
  // Head 2's real value afterwards is compared with its own last real value: +0.09 kWh, ok.
  const g = a.readings[2].find(r => r.docId === 'g')!;
  assert.equal(g.deltaWh, 90);
  assert.equal(g.result, 'ok');
});
