import assert from 'node:assert/strict';
import test from 'node:test';
import { controllerFaultTopics, controllerStationFromHeartbeat, normalizeControllerFault } from '../lib/controllerFaults';

const NOW = new Date('2026-12-17T02:00:00Z');

test('topics from the heartbeat topic', () => {
  assert.equal(controllerStationFromHeartbeat('OCPP/TestStation/heartbeat'), 'TestStation');
  assert.equal(controllerStationFromHeartbeat('TestStation/heartbeat'), 'TestStation');
  assert.equal(controllerStationFromHeartbeat('OCPP/TestStation/PLC'), null);
  assert.deepEqual(Object.values(controllerFaultTopics('TestStation')), ['TestStation/fault/event', 'TestStation/fault/status']);
});

test('CP.py-like payload passes through', () => {
  const [f] = normalizeControllerFault({ connectorId: 1, fault: true, errorCode: 'GroundFailure', vendorErrorCode: 'EDS_0013', info: 'PE LOSS', timestamp: '2026-12-17T09:00:00+07:00' }, 'event', NOW);
  assert.deepEqual([f.connectorId, f.fault, f.errorCode, f.vendorErrorCode, f.info, f.timestamp], [1, true, 'GroundFailure', 'EDS_0013', 'PE LOSS', '2026-12-17T02:00:00.000Z']);
});

test('other field names, words and epoch time', () => {
  const [a] = normalizeControllerFault({ head: 'H2', state: 'active', code: 'F12', message: 'Over temp', ts: 1797482400 }, 'event', NOW);
  assert.deepEqual([a.connectorId, a.fault, a.errorCode, a.info], [2, true, 'F12', 'Over temp']);
  assert.equal(a.timestamp, new Date(1797482400 * 1000).toISOString());
  const [b] = normalizeControllerFault({ connector: 1, event: 'cleared', code: 'F12' }, 'event', NOW);
  assert.deepEqual([b.fault, b.timestamp], [false, NOW.toISOString()]);
  assert.equal(normalizeControllerFault({ connector: 1, code: 'F12' }, 'event', NOW).length, 0, 'fault on/off unknown');
});

test('status: per-connector object, list of active faults, empty list clears', () => {
  const s = normalizeControllerFault({ timestamp: '2026-12-17T01:00:00Z', connectors: { '1': { status: 'Faulted', errorCode: 'X' }, '2': { status: 'Available' } } }, 'status', NOW);
  assert.deepEqual(s.map(f => [f.connectorId, f.fault, f.timestamp]), [[1, true, '2026-12-17T01:00:00.000Z'], [2, false, '2026-12-17T01:00:00.000Z']]);
  const l = normalizeControllerFault({ connectorId: 1, faults: [{ code: 'A' }, 'B'] }, 'status', NOW);
  assert.deepEqual(l.map(f => [f.connectorId, f.fault, f.errorCode]), [[1, true, 'A'], [1, true, 'B']]);
  const e = normalizeControllerFault({ connectorId: 2, faults: [] }, 'status', NOW);
  assert.deepEqual(e.map(f => [f.connectorId, f.fault]), [[2, false]]);
  assert.deepEqual(normalizeControllerFault([{ connectorId: 1, fault: 1 }, { connectorId: 2, fault: 0 }], 'status', NOW).map(f => f.fault), [true, false]);
  assert.deepEqual(normalizeControllerFault({ fault: true }, 'status', NOW)[0].connectorId, 0, 'no connector → whole cabinet');
  assert.deepEqual(normalizeControllerFault('text', 'event', NOW), []);
});

// Real status payload from the BPC flow (user, 2026-12-17), trimmed.
const bpc = (codes: [number, string, string, string][]) => ({
  timestamp: '2026-12-17T02:21:47.416Z', station: 'BPC_200kW', active: codes.length > 0, error_code_version: 'BPC-EC-1.0',
  faults: codes.map(([c, id, code, ocppErr]) => ({
    code, severity: 'fault', source: 'vsecc active_failures', ...(c ? { connector: c } : { scope: 'station' }),
    error_id: id, short_message: `msg ${code}`, description: 'long description', ocpp_error_code: ocppErr, ocpp_connector_id: c,
    ocpp_1_6j: { connectorId: c, errorCode: ocppErr, vendorErrorCode: id, info: `msg ${code}` },
  })),
  alarms: [],
});

test('BPC status payload: ocpp_1_6j fields, code kept in info', () => {
  const f = normalizeControllerFault(bpc([[0, 'F10001', 'SYS_EMERGENCY_STOP', 'OtherError'], [1, 'F11010', 'VSECC_H1_PE_INOPERATIVE', 'InternalError']]), 'status', NOW);
  assert.deepEqual(f.map(x => [x.connectorId, x.fault, x.errorCode, x.vendorErrorCode, x.info, x.timestamp]), [
    [0, true, 'OtherError', 'F10001', 'msg SYS_EMERGENCY_STOP', '2026-12-17T02:21:47.416Z'],
    [1, true, 'InternalError', 'F11010', 'msg VSECC_H1_PE_INOPERATIVE', '2026-12-17T02:21:47.416Z'],
  ]);
});

test('status snapshots: only changes are passed on', async () => {
  const { ControllerFaultState, payloadTime } = await import('../lib/controllerFaults');
  const st = new ControllerFaultState();
  const run = (p: ReturnType<typeof bpc>) => st.changes('S', normalizeControllerFault(p, 'status', NOW), payloadTime(p, NOW)).map(x => `${x.connectorId}:${x.fault ? x.vendorErrorCode : 'clear'}`);
  const all = bpc([[0, 'F10001', 'SYS_EMERGENCY_STOP', 'OtherError'], [1, 'F11010', 'A', 'InternalError'], [2, 'F12010', 'B', 'InternalError']]);
  assert.deepEqual(run(all), ['0:F10001', '1:F11010', '2:F12010']);
  assert.deepEqual(run(all), [], 'same picture again: nothing');
  assert.deepEqual(run(bpc([[1, 'F11010', 'A', 'InternalError'], [2, 'F12010', 'B', 'InternalError']])), ['0:clear'], 'E-stop released');
  assert.deepEqual(run(bpc([])), ['1:clear', '2:clear']);
  const fresh = new ControllerFaultState();
  assert.deepEqual(fresh.changes('S', [], payloadTime(bpc([]), NOW)).map(x => `${x.connectorId}:${x.fault}`), ['0:false', '1:false', '2:false'], 'first snapshot after a restart clears heads');
});

// Event payloads as built by the BPC flow "External Fault MQTT" (Fault_Status_temp70_central.json, 2026-12-17).
const nestedFault = (c: number, id: string | null, code: string, ocppErr: string | null) => ({
  code, severity: 'fault', source: 'vsecc active_failures', description: 'vSECC active failure', connector: c, error_id: id,
  ...(ocppErr ? { short_message: `msg ${code}`, ocpp_error_code: ocppErr, ocpp_connector_id: c, ocpp_1_6j: { connectorId: c, errorCode: ocppErr, vendorErrorCode: id, info: `msg ${code}` } } : { error_id_status: 'UNMAPPED' }),
});
const raised = (c: number, id: string | null, code: string, ocppErr: string | null) => {
  const f = nestedFault(c, id, code, ocppErr);
  return { station: 'BPC_200kW', charger: 'vsecc', timestamp: '2026-12-17T05:00:00.000Z', event: 'raised', error_code_version: 'BPC-EC-1.0', error_id: id, code, short_message: (f as { short_message?: string }).short_message ?? f.description, ocpp_1_6j: (f as { ocpp_1_6j?: unknown }).ocpp_1_6j ?? null, ocpp_send_policy: ocppErr ? 'send' : 'unmapped', fault: f };
};
const cleared = (c: number, id: string, code: string, ocppErr: string) => ({
  station: 'BPC_200kW', charger: 'vsecc', timestamp: '2026-12-17T05:01:00.000Z', event: 'cleared', error_code_version: 'BPC-EC-1.0', error_id: id, code,
  short_message: `Issue ${id} cleared.`, ocpp_1_6j_clear_candidate: { connectorId: c, errorCode: 'NoError', vendorErrorCode: id, info: `Issue ${id} cleared.` },
  ocpp_clear_rule: 'Send NoError only when no active issue remains for the same connector.', fault: nestedFault(c, id, code, ocppErr),
});

test('BPC event payload: nested fault object does not hide event raised / cleared', () => {
  const [r] = normalizeControllerFault(raised(1, 'F11010', 'VSECC_H1_PE_INOPERATIVE', 'InternalError'), 'event', NOW);
  assert.deepEqual([r.connectorId, r.fault, r.errorCode, r.vendorErrorCode, r.info, r.timestamp], [1, true, 'InternalError', 'F11010', 'msg VSECC_H1_PE_INOPERATIVE', '2026-12-17T05:00:00.000Z']);
  const [c] = normalizeControllerFault(cleared(1, 'F11010', 'VSECC_H1_PE_INOPERATIVE', 'InternalError'), 'event', NOW);
  assert.deepEqual([c.connectorId, c.fault, c.vendorErrorCode], [1, false, 'F11010']);
  const [u] = normalizeControllerFault(raised(2, null, 'VSECC_H2_SOMETHING_NEW', null), 'event', NOW);
  assert.deepEqual([u.connectorId, u.fault, u.errorCode], [2, true, 'VSECC_H2_SOMETHING_NEW'], 'unmapped code: head from the nested fault');
});

test('event gate: one cleared code does not clear the head', async () => {
  const { ControllerEventGate } = await import('../lib/controllerFaults');
  const ev = (p: unknown) => normalizeControllerFault(p, 'event', NOW);
  const withStatus = new ControllerEventGate();
  assert.equal(withStatus.filter('S', ev(raised(1, 'F11010', 'A', 'InternalError')), true).length, 1, 'raised passes');
  assert.equal(withStatus.filter('S', ev(cleared(1, 'F11010', 'A', 'InternalError')), true).length, 0, 'status topic decides clears');
  const noStatus = new ControllerEventGate();
  noStatus.filter('S', ev(raised(1, 'F11010', 'A', 'InternalError')), false);
  noStatus.filter('S', ev(raised(1, 'F11004', 'B', 'PowerMeterFailure')), false);
  assert.equal(noStatus.filter('S', ev(cleared(1, 'F11010', 'A', 'InternalError')), false).length, 0, 'B still active on head 1');
  const [last] = noStatus.filter('S', ev(cleared(1, 'F11004', 'B', 'PowerMeterFailure')), false);
  assert.deepEqual([last.connectorId, last.fault, last.errorCode, last.vendorErrorCode], [1, false, 'NoError', null]);
});

test('alarm / status severity is not a fault (events and lists)', () => {
  const alarm = raised(1, 'A83101', 'PM_G1_A1_ACF2_B01', 'UnderVoltage');
  (alarm.fault as { severity: string }).severity = 'alarm';
  assert.deepEqual(normalizeControllerFault(alarm, 'event', NOW), []);
  assert.deepEqual(normalizeControllerFault({ faults: [{ code: 'X', severity: 'status' }, { code: 'Y', severity: 'fault', connector: 2 }] }, 'status', NOW).map(f => f.errorCode), ['Y']);
});
