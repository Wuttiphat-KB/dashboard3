import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPlcView } from '../lib/plcView';
test('live Vector-shaped payload', () => {
  const v = buildPlcView({ chargeState1: 'Charging', powerKw1: 49.37, SOC1: 63, presentVoltage1: 402.5, presentCurrent1: 122.6, targetVoltage1: 410, targetCurrent1: 125, usl1: 13, emergencyActive: false, PLC1_status: 'Active', timestamp: '2026-12-14T16:51:02.123' }, null);
  assert.equal(v.live, true);
  assert.equal(v.head1.chargeState, 'Charging');
  assert.equal(v.head1.powerKw, 49.37);
  assert.equal(v.head1.usl, 13);
  assert.equal(v.emergencyStop, false);
  assert.equal(v.plc1Status, 'Active');
  assert.equal(v.timestamp, '2026-12-14T16:51:02.123');
});
test('stale → blank values + reason', () => {
  const v = buildPlcView({ chargeState1: 'Charging', powerKw1: 49, timestamp: 't' }, 'Offline');
  assert.equal(v.live, false);
  assert.equal(v.head1.chargeState, 'Offline');
  assert.equal(v.head1.powerKw, 0);
  assert.equal(v.emergencyStop, null);
  assert.equal(v.timestamp, 't');
});
test('Phoenix estop bit 32', () => {
  const bits = '0'.repeat(32) + '1' + '000';
  const v = buildPlcView({ faultAlarmOcpp1: bits, faultAlarmOcpp2: '0'.repeat(40) }, null);
  assert.equal(v.emergencyStop, true);
  assert.deepEqual(v.emergencyHeads, [1]);
});
