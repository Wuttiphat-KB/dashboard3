import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PM_BOOT_GRACE_MS,
  PM_DROP_CONFIRM_MS,
  countFromDetail,
  countFromGroup,
  rawPmCount,
  resolvePmCount,
  type HeadPmState,
  type RawPmCount,
} from '../lib/vectorPmCount';

/** power_module as Monitor v9 sends it for a Sinexcel cabinet. */
const sxPm = (g1: object, g2: object = g1, detail: object | null = null) => ({
  status: 'operative',
  modules: { source: 'sinexcel', configured_total: 6, per_group: { '1': g1, '2': g2 } },
  detail,
});
const idleGroup  = { configured: 3, online: 0, online_mask: 3, reporting: 0, active: 0, voltage: null, current: null };
const liveGroup  = (online: number) => ({ configured: 3, online, online_mask: 3, reporting: online, active: 0, voltage: 0.4, current: 0 });
const mod = (name: string, bus: 'CN1' | 'CN2', view: string, ac_on: boolean | null) =>
  ({ name, addr: 1, bus, ac_feed: bus === 'CN1' ? 'R1' : 'R2', ac_on, state: view, view });
const detail = (modules: object[], health = 'ready') => ({ source: 'pm_debug_monitor', health, modules });

const COUNT = (count: number): RawPmCount => ({ kind: 'count', count, from: 'group' });
const OFF: RawPmCount = { kind: 'unpowered', why: 'ac_off' };

test('per_group: Sinexcel v9 idle (voltage null) is "unpowered", not 0 modules', () => {
  assert.deepEqual(countFromGroup(sxPm(idleGroup), 1), { kind: 'unpowered', why: 'silent' });
  assert.deepEqual(countFromGroup(sxPm(liveGroup(2)), 1), { kind: 'count', count: 2, from: 'group' });
  // per_group voltage 0 (pre-v9 Sinexcel) is a reading, not "silent"
  assert.deepEqual(countFromGroup(sxPm({ online: 3, voltage: 0, current: 0 }), 2), { kind: 'count', count: 3, from: 'group' });
});

test('per_group: other sources unchanged; missing group = none', () => {
  const tonhe = { modules: { source: 'tonhe', per_group: { '1': { online: 4, voltage: null } } } };
  assert.deepEqual(countFromGroup(tonhe, 1), { kind: 'count', count: 4, from: 'group' });
  assert.deepEqual(countFromGroup(tonhe, 2), { kind: 'none' });
  assert.deepEqual(countFromGroup(undefined, 1), { kind: 'none' });
});

test('detail: AC off / booting / unknown-and-silent are "unpowered"', () => {
  const off = detail([mod('PM1', 'CN1', 'AC_OFF', false), mod('PM2', 'CN1', 'AC_OFF', false)], 'ac_off');
  assert.deepEqual(countFromDetail(off, 1), { kind: 'unpowered', why: 'ac_off' });
  const boot = detail([mod('PM1', 'CN1', 'READY', true), mod('PM2', 'CN1', 'BOOTING', true)], 'booting');
  assert.deepEqual(countFromDetail(boot, 1), { kind: 'unpowered', why: 'booting' });
  const unknown = detail([mod('PM1', 'CN1', 'NO_COMM', null), mod('PM2', 'CN1', 'NO_DATA', null)], 'no_comm');
  assert.deepEqual(countFromDetail(unknown, 1), { kind: 'unpowered', why: 'silent' });
});

test('detail: AC on — NO_COMM / NO_DATA / FAULT are not counted; bus picks the head', () => {
  const d = detail([
    mod('PM1', 'CN1', 'DELIVERING', true), mod('PM2', 'CN1', 'NO_COMM', true), mod('PM3', 'CN1', 'READY', true),
    mod('PM4', 'CN2', 'FAULT', true),      mod('PM5', 'CN2', 'READY', true),   mod('PM6', 'CN2', 'NO_DATA', true),
  ], 'fault');
  assert.deepEqual(countFromDetail(d, 1), { kind: 'count', count: 2, from: 'detail' });
  assert.deepEqual(countFromDetail(d, 2), { kind: 'count', count: 1, from: 'detail' });
  // AC on and every module silent = all modules missing (real fault)
  const dead = detail([mod('PM1', 'CN1', 'NO_COMM', true), mod('PM2', 'CN1', 'NO_COMM', true)], 'no_comm');
  assert.deepEqual(countFromDetail(dead, 1), { kind: 'count', count: 0, from: 'detail' });
});

test('detail not usable → per_group is used', () => {
  const stale = detail([mod('PM1', 'CN1', 'AC_OFF', false)], 'stale');
  assert.equal(countFromDetail(stale, 1), null);
  assert.equal(countFromDetail(detail([mod('PM1', 'CN1', 'READY', true)]), 2), null);   // no CN2 module
  assert.equal(countFromDetail(null, 1), null);
  assert.deepEqual(rawPmCount({ power_module: sxPm(liveGroup(3), liveGroup(3), stale) }, 1), { kind: 'count', count: 3, from: 'group' });
  // usable detail wins over per_group
  const d = detail([mod('PM1', 'CN1', 'AC_OFF', false)], 'ac_off');
  assert.deepEqual(rawPmCount({ power_module: sxPm(liveGroup(3), liveGroup(3), d) }, 1), { kind: 'unpowered', why: 'ac_off' });
  // no per_group entry → none, even with detail (head skipped as before)
  assert.deepEqual(rawPmCount({ power_module: { modules: { per_group: {} }, detail: d } }, 1), { kind: 'none' });
});

test('session: idle keeps the count, boot is ignored, a dead module is reported and stays', () => {
  const st: HeadPmState = { lastKnown: 3 };
  let t = 0;
  // idle, AC off
  assert.equal(resolvePmCount(st, OFF, t), 3);
  // AC on: modules come up one by one inside the grace window
  t += 2_000;  assert.equal(resolvePmCount(st, COUNT(1), t), 3);
  t += 10_000; assert.equal(resolvePmCount(st, COUNT(2), t), 3);
  t += PM_BOOT_GRACE_MS; assert.equal(resolvePmCount(st, COUNT(3), t), 3);
  // one module drops: kept until the drop has held PM_DROP_CONFIRM_MS
  t += 2_000;  assert.equal(resolvePmCount(st, COUNT(2), t), 3);
  t += PM_DROP_CONFIRM_MS - 1; assert.equal(resolvePmCount(st, COUNT(2), t), 3);
  t += 1;      assert.equal(resolvePmCount(st, COUNT(2), t), 2);
  // session ends, AC off: still 2 (the alert stays, no flapping)
  t += 60_000; assert.equal(resolvePmCount(st, OFF, t), 2);
  // next session, module back: taken right after the grace
  t += 60_000; assert.equal(resolvePmCount(st, COUNT(3), t), 2);
  t += PM_BOOT_GRACE_MS; assert.equal(resolvePmCount(st, COUNT(3), t), 3);
});

test('end of session: counts falling while modules go stale do not replace the count', () => {
  const st: HeadPmState = { lastKnown: 3, liveSince: 0 };
  let t = 100_000;
  assert.equal(resolvePmCount(st, COUNT(3), t), 3);
  t += 1_000; assert.equal(resolvePmCount(st, COUNT(2), t), 3);
  t += 1_000; assert.equal(resolvePmCount(st, COUNT(1), t), 3);
  t += 1_000; assert.equal(resolvePmCount(st, OFF, t), 3);
});

test('a single missed poll does not lower the count', () => {
  const st: HeadPmState = { lastKnown: 3, liveSince: 0 };
  let t = 100_000;
  assert.equal(resolvePmCount(st, COUNT(2), t), 3);
  t += 2_000; assert.equal(resolvePmCount(st, COUNT(3), t), 3);
  t += 9_000; assert.equal(resolvePmCount(st, COUNT(2), t), 3);   // new drop, timer restarted
  t += 2_000; assert.equal(resolvePmCount(st, COUNT(2), t), 3);
});

test('nothing known yet: undefined until the first count after the grace', () => {
  const st: HeadPmState = {};
  assert.equal(resolvePmCount(st, OFF, 0), undefined);
  assert.equal(resolvePmCount(st, COUNT(3), 1_000), undefined);
  assert.equal(resolvePmCount(st, COUNT(3), 1_000 + PM_BOOT_GRACE_MS), 3);
});
