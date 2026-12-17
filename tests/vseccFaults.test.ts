import assert from 'node:assert/strict';
import test from 'node:test';
import { VseccFaultTracker, conditionKey, vseccConditions, vseccEpisode } from '../lib/vseccFaults';

const snap = (over: Record<string, unknown> = {}) => ({
  connectors: {
    '1': { cp_state: 'state_c', err_code: 'VSECCLIB_DC_EVERROR_CODE_TYPE_NO_ERROR', active_failures: [] },
    '2': { cp_state: 'state_a', err_code: 'VSECCLIB_DC_EVERROR_CODE_TYPE_NO_ERROR', active_failures: [] },
  },
  isolation: { iso1: 1, iso2: 1, imd_status: 'operative' },
  temps: { t1: 30, t2: 31, t3: 29, t4: 30, faulty: null },
  emergency: 1,
  estop_active: false,
  ...over,
});

test('healthy snapshot: no condition', () => {
  assert.deepEqual(vseccConditions(snap()), []);
  assert.deepEqual(vseccConditions(null), []);
  assert.deepEqual(vseccConditions({}), []);
});

test('reads err_code, active_failures, E-stop, isolation, IMD, broken sensors', () => {
  const c = vseccConditions(snap({
    connectors: {
      '1': { err_code: 'VSECCLIB_DC_EVERROR_CODE_TYPE_FAILED_RESSTemperatureInhibit', active_failures: ['PE_LOSS', { code: 'F123' }, 'PE_LOSS'] },
      '2': { err_code: '', active_failures: [{ name: 'OverCurrent' }] },
    },
    isolation: { iso1: 0, iso2: 1, imd_status: 'Fault' },
    temps: { faulty: ['t3'] },
    estop_active: true,
  })).map(conditionKey).sort();
  assert.deepEqual(c, [
    '0|estop|EMERGENCY_STOP',
    '0|imd|IMD_FAULT',
    '1|err_code|VSECCLIB_DC_EVERROR_CODE_TYPE_FAILED_RESSTemperatureInhibit',
    '1|failure|F123',
    '1|failure|PE_LOSS',
    '1|isolation|ISOLATION_FAULT',
    '2|failure|OverCurrent',
    '2|temp_sensor|TEMP_SENSOR_T3',
  ]);
  assert.equal(vseccConditions(snap({ emergency: 0, estop_active: false })).length, 1, 'emergency loop 0 = tripped');
  assert.equal(vseccConditions(snap({ isolation: { imd_status: 'idle' } })).length, 0, 'iso missing, IMD idle: not a fault');
});

test('opens after 2 snapshots in a row, closes after 2 without', () => {
  const t = new VseccFaultTracker();
  const bad = vseccConditions(snap({ estop_active: true }));
  const T = Date.UTC(2026, 11, 15, 10, 0, 0);
  assert.deepEqual(t.update('S', bad, T).opened, []);
  const o = t.update('S', bad, T + 2_000);
  assert.equal(o.opened.length, 1);
  assert.equal(o.opened[0].start.getTime(), T, 'start = first snapshot that had it');
  assert.deepEqual(t.update('S', bad, T + 4_000), { opened: [], closed: [] });
  assert.deepEqual(t.update('S', [], T + 6_000).closed, [], 'one snapshot without it is not enough');
  const c = t.update('S', [], T + 8_000).closed;
  assert.equal(c.length, 1);
  assert.equal(c[0].end.getTime(), T + 6_000, 'end = first snapshot without it');
  assert.equal(c[0].endUnknown, false);
});

test('a single glitch snapshot opens nothing; a one-snapshot gap does not close', () => {
  const t = new VseccFaultTracker();
  const bad = vseccConditions(snap({ estop_active: true }));
  const T = 1_000_000;
  t.update('S', bad, T);
  assert.deepEqual(t.update('S', [], T + 2_000), { opened: [], closed: [] });
  assert.deepEqual(t.update('S', bad, T + 4_000).opened, []);
  assert.equal(t.update('S', bad, T + 6_000).opened.length, 1);
  t.update('S', [], T + 8_000);
  assert.deepEqual(t.update('S', bad, T + 10_000), { opened: [], closed: [] });
  assert.deepEqual(t.openKeys('S'), ['0|estop|EMERGENCY_STOP']);
});

test('stale retained snapshot followed by one hours later does not open with the old start', () => {
  const t = new VseccFaultTracker();
  const bad = vseccConditions(snap({ estop_active: true }));
  const T = 5_000_000;
  t.update('S', bad, T);                          // retained copy from an offline cabinet
  assert.deepEqual(t.update('S', bad, T + 3 * 3600e3).opened, []);
  const o = t.update('S', bad, T + 3 * 3600e3 + 2_000).opened;
  assert.equal(o[0]?.start.getTime(), T + 3 * 3600e3);
});

test('seeded open period closes after a restart, end marked unknown after a long silence', () => {
  const t = new VseccFaultTracker();
  const cond = { connectorId: 1, kind: 'err_code' as const, code: 'X' };
  t.seedOpen('S', cond, new Date(0), new Date(10_000));
  t.update('S', [], 600_000);
  const c = t.update('S', [], 602_000).closed;
  assert.equal(c.length, 1);
  assert.equal(c[0].start.getTime(), 0);
  assert.equal(c[0].endUnknown, true);
});

test('episode shape for the Fault tab', () => {
  const e = vseccEpisode({ stationId: 'S', connectorId: 1, kind: 'err_code', code: 'VSECCLIB_DC_EVERROR_CODE_TYPE_X', start: new Date(0), end: new Date(60_000), open: false }, new Date(120_000));
  assert.equal(e.label, 'vSECC · EVERROR_CODE_TYPE_X');
  assert.equal(e.durationSec, 60);
  assert.equal(e.source, 'vsecc');
  assert.equal(e.endUnknown, false);
  const open = vseccEpisode({ stationId: 'S', connectorId: 0, kind: 'estop', code: 'EMERGENCY_STOP', start: new Date(0), end: null, open: true }, new Date(30_000));
  assert.equal(open.open, true);
  assert.equal(open.durationSec, 30);
});
