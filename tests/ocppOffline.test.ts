import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOfflinePeriods, offlineEventDoc, offlineEventKey, thaiDuration } from '../lib/ocppOffline';

const RX = new Date('2026-12-17T01:45:14Z');
const ev = (timestamp: string, event: string, extra: Record<string, unknown> = {}) =>
  offlineEventDoc('st1', { timestamp, station: 'EDS_150_3', level: 'INFO', direction: null, event, text: `${event} ${timestamp}`, buffered: true, ...extra }, RX)!;

// spec 5.7 example, times +07:00
const sample = () => [
  ev('2026-12-17T08:40:00.000+07:00', 'offlineStart', {
    level: 'WARNING',
    data: {
      reason: 'ConnectionClosedError: ... keepalive ping timeout',
      lastCsmsMessage: '2026-12-17T08:39:22.000+07:00',
      connectors: [{ connectorId: 1, status: 'Charging', transactionId: 5116801 }, { connectorId: 2, status: 'Available' }],
    },
  }),
  ev('2026-12-17T08:40:05.000+07:00', 'meter', { connectorId: 1, data: { voltage: 398.6, current: 120.4, powerKW: 48.0, energyKWh: 31.95, soc: 76.0, transactionId: 5116801 } }),
  ev('2026-12-17T08:40:41.000+07:00', 'offlineError', { data: { reason: 'OSError: [Errno 101] Network is unreachable', attempt: 3 } }),
  ev('2026-12-17T08:41:20.000+07:00', 'meter', { connectorId: 1, data: { powerKW: 47.2, energyKWh: 32.95, soc: 78, transactionId: 5116801 } }),
  ev('2026-12-17T08:41:58.000+07:00', 'status', { connectorId: 1, data: { from: 'Charging', to: 'Finishing', cpState: 'state_b', sessionState: null, transactionId: 5116801 } }),
  ev('2026-12-17T08:42:00.000+07:00', 'meter', { connectorId: 1, data: { powerKW: 0, energyKWh: 33.42, soc: 78, transactionId: 5116801 } }),
  ev('2026-12-17T08:42:30.000+07:00', 'card', { connectorId: 2, data: { idTag: '04C2D1E0F9' } }),
  ev('2026-12-17T08:42:31.000+07:00', 'local', { connectorId: 2 }),
  ev('2026-12-17T08:45:12.000+07:00', 'offlineEnd', {
    buffered: undefined,
    data: {
      offlineSince: '2026-12-17T08:40:00.000+07:00', durationSeconds: 312.0, attempts: 14, reason: 'ConnectionClosedError: ...',
      connectors: [{ connectorId: 1, statusBefore: 'Charging', statusNow: 'Finishing', energyKWh: 1.47 }, { connectorId: 2, statusBefore: 'Available', statusNow: 'Available' }],
    },
  }),
];

test('offlineEventDoc: only event messages, timestamp with offset', () => {
  const d = ev('2026-12-17T08:40:00.000+07:00', 'offlineStart');
  assert.equal(d.at.toISOString(), '2026-12-17T01:40:00.000Z');
  assert.equal(d.buffered, true);
  assert.equal(d.connectorId, null);
  assert.equal(offlineEventDoc('s', { timestamp: '2026-12-17T08:40:00+07:00', direction: 'send', message: [2, 'a', 'Heartbeat', {}] }, RX), null);
  assert.equal(offlineEventDoc('s', { timestamp: '2026-12-17T08:40:00+07:00', direction: null, text: 'Received a CALLError' }, RX), null);
  assert.equal(offlineEventDoc('s', { direction: null, event: 'meter' }, RX), null);
  assert.equal(offlineEventDoc('s', '[1,2]', RX), null);
});

test('dedupe key: same event twice → same key, different text → different key', () => {
  const a = ev('2026-12-17T08:40:05.000+07:00', 'meter', { connectorId: 1 });
  const b = ev('2026-12-17T08:40:05.000+07:00', 'meter', { connectorId: 1 });
  assert.equal(a.key, b.key);
  const at = new Date('2026-12-17T01:40:05Z');
  assert.notEqual(offlineEventKey(at, 'meter', 1, 'x'), offlineEventKey(at, 'meter', 1, 'y'));
  assert.notEqual(offlineEventKey(at, 'meter', 1, 'x'), offlineEventKey(at, 'meter', 2, 'x'));
});

test('spec example → one closed period with summary, segments and energy', () => {
  const [p, ...rest] = buildOfflinePeriods(sample());
  assert.equal(rest.length, 0);
  assert.equal(p.start, '2026-12-17T01:40:00.000Z');
  assert.equal(p.end, '2026-12-17T01:45:12.000Z');
  assert.equal(p.endKind, 'offlineEnd');
  assert.equal(p.ongoing, false);
  assert.equal(p.durationSeconds, 312);
  assert.equal(p.attempts, 14);
  assert.equal(p.lastCsmsMessage, '2026-12-17T08:39:22.000+07:00');
  assert.match(p.reason!, /keepalive/);
  assert.deepEqual(p.reasonChanges.map((r) => r.attempt), [3]);
  assert.equal(p.cards, 1);
  assert.equal(p.locals, 1);
  assert.equal(p.buffered, true);
  assert.equal(p.events.length, 9);
  const [c1, c2] = p.connectors;
  assert.equal(c1.statusBefore, 'Charging');
  assert.equal(c1.statusNow, 'Finishing');
  assert.equal(c1.transactionId, 5116801);
  assert.equal(c1.energyKWh, 1.47);
  assert.equal(c1.energySource, 'offlineEnd');
  assert.deepEqual(c1.segments.map((s) => s.status), ['Charging', 'Finishing']);
  assert.equal(c1.segments[0].to, '2026-12-17T01:41:58.000Z');
  assert.equal(c1.segments[1].to, '2026-12-17T01:45:12.000Z');
  assert.equal(c1.meters.length, 3);
  assert.equal(c2.statusNow, 'Available');
  assert.deepEqual(c2.segments.map((s) => s.status), ['Available']);
});

test('energy from meter readings when offlineEnd has none', () => {
  const docs = sample().slice(0, 6); // no offlineEnd → open
  const [p] = buildOfflinePeriods(docs, { now: new Date('2026-12-17T01:43:00Z') });
  assert.equal(p.endKind, 'open');
  assert.equal(p.ongoing, true);
  assert.equal(p.end, null);
  assert.equal(p.connectors[0].energyKWh, 1.47);
  assert.equal(p.connectors[0].energySource, 'meter');
  // still offline: last segment runs to now
  assert.equal(p.connectors[0].segments.at(-1)!.to, '2026-12-17T01:43:00.000Z');
});

test('open period with nothing recent is not "ongoing" and stops at its last event', () => {
  const [p] = buildOfflinePeriods(sample().slice(0, 6), { now: new Date('2026-12-17T05:00:00Z') });
  assert.equal(p.ongoing, false);
  assert.equal(p.connectors[0].segments.at(-1)!.to, '2026-12-17T01:42:00.000Z');
});

test('restart while offline: second offlineStart closes the first as restart', () => {
  const docs = [
    ev('2026-12-17T08:40:00+07:00', 'offlineStart', { data: { connectors: [{ connectorId: 1, status: 'Available' }] } }),
    ev('2026-12-17T08:41:00+07:00', 'card', { connectorId: 1 }),
    ev('2026-12-17T08:43:00+07:00', 'offlineStart', { data: { connectors: [{ connectorId: 1, status: 'Available' }] } }),
    ev('2026-12-17T08:44:00+07:00', 'offlineEnd', { data: { offlineSince: '2026-12-17T08:43:00+07:00', durationSeconds: 60, attempts: 2 } }),
  ];
  const ps = buildOfflinePeriods(docs);
  assert.equal(ps.length, 2);
  assert.equal(ps[1].endKind, 'restart'); // older one (newest first)
  assert.equal(ps[1].end, '2026-12-17T01:43:00.000Z');
  assert.equal(ps[0].endKind, 'offlineEnd');
  assert.equal(ps[0].durationSeconds, 60);
});

test('missed offlineStart: offlineEnd alone → period from offlineSince; stray events → startKnown false', () => {
  const [p] = buildOfflinePeriods([ev('2026-12-17T08:45:12+07:00', 'offlineEnd', { data: { offlineSince: '2026-12-17T08:40:00+07:00', durationSeconds: 312 } })]);
  assert.equal(p.start, '2026-12-17T01:40:00.000Z');
  assert.equal(p.startKnown, true);
  const [q] = buildOfflinePeriods([ev('2026-12-17T08:41:20+07:00', 'meter', { connectorId: 1, data: { energyKWh: 1 } })], { now: new Date('2026-12-17T01:42:00Z') });
  assert.equal(q.startKnown, false);
  assert.equal(q.start, '2026-12-17T01:41:20.000Z');
});

test('out-of-order arrival is sorted by cabinet time; newest period first', () => {
  const s = sample();
  const later = [
    ev('2026-12-17T10:00:00+07:00', 'offlineStart'),
    ev('2026-12-17T10:01:00+07:00', 'offlineEnd', { data: { durationSeconds: 60 } }),
  ];
  const ps = buildOfflinePeriods([...later, ...s.reverse()]);
  assert.equal(ps.length, 2);
  assert.equal(ps[0].start, '2026-12-17T03:00:00.000Z');
  assert.equal(ps[1].events[0].event, 'offlineStart');
});

test('thaiDuration', () => {
  assert.equal(thaiDuration(312), '5 นาที 12 วิ');
  assert.equal(thaiDuration(45), '45 วิ');
  assert.equal(thaiDuration(3720), '1 ชม. 2 นาที');
  assert.equal(thaiDuration(null), '—');
});
