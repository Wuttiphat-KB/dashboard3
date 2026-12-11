import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PM_DETAIL_FRESH_MS, asPmDetailView, headOfBus, modulesOfHead, normalizePmDetail, pmDetailView, sumKw,
} from '../lib/pmDetail';

/** power_module.detail as Monitor v9 sends it (snake_case). */
const raw = {
  source: 'pm_debug_monitor', cabinet: 'X', time_th: '2026-12-09 14:30:00', snapshot_age_s: 0.4,
  health: 'delivering', delivering: 2, total: 3, total_a: 117.3, total_kw: 48.1, bus_a: null,
  r6_closed: false, ac: { r1: true, r2: false }, problems: null, r6_alarm: null,
  modules: [
    { name: 'PM1', addr: 1, bus: 'CN1', ac_feed: 'R1', ac_on: true, state: 'DELIVERING', view: 'DELIVERING', v: 410.2, i: 58.8, kw: 24.1, load_pct: 80, faults: null, warnings: ['temp high'], age_s: 0.3 },
    { name: 'PM2', addr: 2, bus: 'CN1', ac_feed: 'R1', ac_on: true, state: 'DELIVERING', view: 'DELIVERING', v: 410.2, i: 58.5, kw: 24.0, load_pct: 80, faults: null, warnings: null, age_s: 0.3 },
    { name: 'PM3', addr: 3, bus: 'CN2', ac_feed: 'R2', ac_on: false, state: 'NO_COMM', view: 'AC_OFF', v: null, i: null, kw: null, load_pct: null, faults: [{ code: 7 }], warnings: null, age_s: null },
  ],
};

test('normalizePmDetail: snake_case → PmDetail, lists always arrays', () => {
  const d = normalizePmDetail(raw)!;
  assert.equal(d.health, 'delivering');
  assert.equal(d.delivering, 2);
  assert.equal(d.total, 3);
  assert.equal(d.totalKw, 48.1);
  assert.equal(d.r6Closed, false);
  assert.deepEqual(d.problems, []);
  assert.deepEqual(d.modules[0], {
    name: 'PM1', addr: 1, bus: 'CN1', acFeed: 'R1', acOn: true, state: 'DELIVERING', view: 'DELIVERING',
    v: 410.2, i: 58.8, kw: 24.1, loadPct: 80, faults: [], warnings: ['temp high'], ageS: 0.3,
  });
  assert.equal(d.modules[2].view, 'AC_OFF');
  assert.equal(d.modules[2].kw, null);
  assert.deepEqual(d.modules[2].faults, ['{"code":7}']);
});

test('normalizePmDetail: absent or malformed → null; missing counts derived', () => {
  assert.equal(normalizePmDetail(null), null);
  assert.equal(normalizePmDetail({ health: 'ready' }), null);
  const d = normalizePmDetail({ modules: [{ view: 'DELIVERING', kw: '5.5' }, {}] })!;
  assert.equal(d.total, 2);
  assert.equal(d.delivering, 1);
  assert.equal(d.modules[0].name, 'PM1');
  assert.equal(d.modules[0].kw, 5.5);
  assert.equal(d.modules[1].name, 'PM2');
});

test('heads, sums', () => {
  const d = normalizePmDetail(raw)!;
  assert.equal(headOfBus('CN1'), 1);
  assert.equal(headOfBus('cn2'), 2);
  assert.equal(headOfBus(null), null);
  assert.deepEqual(modulesOfHead(d, 1).map(m => m.name), ['PM1', 'PM2']);
  assert.deepEqual(modulesOfHead(d, 2).map(m => m.name), ['PM3']);
  assert.equal(sumKw(modulesOfHead(d, 1)), 48.1);
  assert.equal(sumKw(modulesOfHead(d, 2)), null);
});

test('pmDetailView: live only when fresh, station reachable and not stale', () => {
  const stored = normalizePmDetail(raw);
  const now = Date.parse('2026-12-09T07:30:00Z');
  const at = new Date(now - 5_000);
  assert.equal(pmDetailView(stored, at, false, now)?.live, true);
  assert.equal(pmDetailView(stored, at, false, now)?.receivedAt, at.toISOString());
  assert.equal(pmDetailView(stored, at, true, now)?.live, false);                          // station offline
  assert.equal(pmDetailView(stored, new Date(now - PM_DETAIL_FRESH_MS), false, now)?.live, false);   // too old
  assert.equal(pmDetailView({ ...stored, health: 'stale' }, at, false, now)?.live, false); // PM Debug Monitor stopped
  assert.equal(pmDetailView(null, at, false, now), null);
  assert.equal(asPmDetailView({ modules: [] })?.modules.length, 0);
  assert.equal(asPmDetailView('x'), null);
});
