import assert from 'node:assert/strict';
import test from 'node:test';
import { headStateAt, headStateFromPlc, headsOf, withVehicle, type PlcSnapshot } from '../lib/faultHeadState';

const T = new Date('2026-12-13T10:00:00Z');
const snap = (secBefore: number, p: Record<string, unknown>): PlcSnapshot => ({ at: new Date(T.getTime() - secBefore * 1000), payload: p });

test('maps PLC chargeState to Available / Preparing / Charging', () => {
  assert.equal(headStateFromPlc({ chargeState1: 'Charging' }, 1)?.state, 'Charging');
  assert.equal(headStateFromPlc({ chargeState1: 'Ready' }, 1)?.state, 'Available');
  assert.equal(headStateFromPlc({ chargeState2: 'Available' }, 2)?.state, 'Available');
  assert.equal(headStateFromPlc({ chargeState1: 'Connected' }, 1)?.state, 'Preparing');
  assert.equal(headStateFromPlc({ chargeState1: 'PreCharge' }, 1)?.state, 'Preparing');
  assert.equal(headStateFromPlc({ chargeState1: 'Finishing' }, 1)?.state, 'Finishing');
  assert.equal(headStateFromPlc({ chargeState1: 'Fault' }, 1)?.state, 'Faulted');
});

test('power flowing means Charging whatever the state string', () => {
  const r = headStateFromPlc({ chargeState1: 'CurrentDemand', powerKw1: '42.5' }, 1);
  assert.equal(r?.state, 'Charging');
});

test('no usable state: "0" / Unknown / missing → CP state, else null', () => {
  assert.equal(headStateFromPlc({ chargeState1: '0' }, 1), null);
  assert.equal(headStateFromPlc({ chargeState1: 'Unknown' }, 1), null);
  assert.equal(headStateFromPlc({ chargeState1: 'Unknown', icp1: 7 }, 1)?.state, 'Charging');
  assert.equal(headStateFromPlc({ chargeState1: '0', icp1: '2' }, 1)?.state, 'Preparing');
  assert.equal(headStateFromPlc({ icp1: 1 }, 1)?.state, 'Available');
});

test('takes the newest snapshot before the fault', () => {
  const s = [snap(300, { chargeState1: 'Ready' }), snap(120, { chargeState1: 'PreCharge' }), snap(30, { chargeState1: 'Charging' })];
  const r = headStateAt(s, 1, T);
  assert.equal(r?.state, 'Charging');
  assert.equal(r?.raw, 'Charging');
});

test('skips the same fault seen by the PLC just before OCPP', () => {
  const s = [snap(200, { chargeState1: 'Charging' }), snap(3, { chargeState1: 'Fault' })];
  assert.equal(headStateAt(s, 1, T)?.state, 'Charging');
});

test('an older Faulted snapshot means the head was already faulted', () => {
  const s = [snap(600, { chargeState1: 'Fault' })];
  assert.equal(headStateAt(s, 1, T)?.state, 'Faulted');
});

test('ignores snapshots after the fault and older than 15 min', () => {
  assert.equal(headStateAt([snap(-30, { chargeState1: 'Charging' })], 1, T), null);
  assert.equal(headStateAt([snap(16 * 60, { chargeState1: 'Charging' })], 1, T), null);
  assert.equal(headStateAt([snap(-1, { chargeState1: 'Charging' })], 1, T)?.state, 'Charging');   // clock skew
});

test('heads of a connector; connector 0 = every head', () => {
  assert.deepEqual(headsOf(2), [2]);
  assert.deepEqual(headsOf(0, 2), [1, 2]);
  assert.deepEqual(headsOf(0, 1), [1]);
  assert.equal(withVehicle('Preparing'), true);
  assert.equal(withVehicle('Available'), false);
});
