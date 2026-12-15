import assert from 'node:assert/strict';
import test from 'node:test';
import {
  relayResetTopic, newCommandId, buildCommand, parseReply, applyReply, brokerTarget, brokerErrorText, type RelayJob,
} from '../lib/vseccRelayReset';
import { isChargingNow } from '../lib/charging';

const job = (): RelayJob => ({
  id: 'dash-1', stationId: 'S', topic: 'OCPP/X/RelayResetVSECC', by: 'u', reason: 'r', charging: false,
  startedAt: 't0', sentAt: 't0', acceptedAt: null, finishedAt: null, deadline: 't9', phase: 'sent', reply: null, note: null,
  broker: '192.168.3.12:1883', brokerDown: false,
});
const reply = (o: object) => parseReply(JSON.stringify({ type: 'RelayResetVSECC', id: 'dash-1', ...o }), 'dash-1')!;

test('topic comes from the heartbeat topic only', () => {
  assert.equal(relayResetTopic({ mqttTopics: { heartbeat: 'OCPP/EV240-26006/heartbeat' } })?.topic, 'OCPP/EV240-26006/RelayResetVSECC');
  assert.equal(relayResetTopic({ mqttTopics: { heartbeat: 'OCPP/+/heartbeat' } }), null);
  assert.equal(relayResetTopic({ mqttTopics: {} }), null);
});

test('command: type + id, never status', () => {
  const id = newCommandId(new Date('2026-12-14T03:00:00Z'));
  assert.match(id, /^dash-20261214-100000-[0-9a-f]{4}$/);
  assert.deepEqual(JSON.parse(buildCommand(id)), { type: 'RelayResetVSECC', id });
});

test('parseReply skips our own command, other ids and junk', () => {
  assert.equal(parseReply(buildCommand('dash-1'), 'dash-1'), null);
  assert.equal(parseReply('{"status":"Done","id":"other"}', 'dash-1'), null);
  assert.equal(parseReply('{"status":"Weird","id":"dash-1"}', 'dash-1'), null);
  assert.equal(parseReply('not json', 'dash-1'), null);
  assert.equal(reply({ status: 'Done', verified: true, vectorBackAfterS: 45 }).vectorBackAfterS, 45);
});

test('Accepted → Done verified', () => {
  const j = job();
  assert.equal(applyReply(j, reply({ status: 'Accepted' }), 't1'), false);
  assert.equal(j.phase, 'accepted');
  assert.equal(applyReply(j, reply({ status: 'Done', verified: true }), 't2'), true);
  assert.equal(j.phase, 'done_ok');
  assert.equal(j.finishedAt, 't2');
  assert.equal(applyReply(j, reply({ status: 'Error' }), 't3'), false, 'nothing changes after the end');
});

test('busy: duplicate after Accepted is ignored, busy before Accepted is final', () => {
  const a = job();
  applyReply(a, reply({ status: 'Accepted' }), 't1');
  assert.equal(applyReply(a, reply({ status: 'Rejected', reason: 'busy' }), 't2'), false);
  assert.equal(a.phase, 'accepted');
  const b = job();
  assert.equal(applyReply(b, reply({ status: 'Rejected', reason: 'busy' }), 't1'), true);
  assert.equal(b.phase, 'rejected');
});

test('Done not verified and Error are failures', () => {
  const a = job();
  applyReply(a, reply({ status: 'Done', verified: false, reason: 'vector never went offline' }), 't1');
  assert.equal(a.phase, 'done_unverified');
  const b = job();
  applyReply(b, reply({ status: 'Error', reason: 'relay ON failed: x' }), 't1');
  assert.equal(b.phase, 'error');
});

test('broker target: network ID → cabinet LAN host via ZeroTier, IP → that IP, API URL → its host', () => {
  assert.deepEqual(brokerTarget({ zerotierIp: '8056C2E21C000001' }, '192.168.3.12', 1883), { host: '192.168.3.12', port: 1883, nwid: '8056c2e21c000001' });
  assert.deepEqual(brokerTarget({ zerotierIp: '10.147.20.13' }, '192.168.3.12', 1883), { host: '10.147.20.13', port: 1883, nwid: null });
  assert.deepEqual(brokerTarget({ zerotierIp: '8056c2e21c000001', vseccApiUrl: 'http://10.1.2.3/api' }, '192.168.3.12', 1883), { host: '10.1.2.3', port: 1883, nwid: null });
  assert.equal(brokerTarget({}, '192.168.3.12', 1883), null);
});

test('retained Done of an earlier press is skipped', () => {
  assert.equal(parseReply('{"type":"RelayResetVSECC","status":"Done","id":"dash-old","verified":true}', 'dash-1'), null);
});

test('broker errors never echo the password', () => {
  assert.match(brokerErrorText({ message: 'Connection refused: Not authorized' }, '192.168.3.12:1883'), /user\/password/);
  assert.match(brokerErrorText({ message: 'connect ECONNREFUSED 192.168.3.12:1883' }, '192.168.3.12:1883'), /ปฏิเสธ/);
});

test('reset blocked while charging: state Charging, or power flowing in a live state', () => {
  assert.equal(isChargingNow('Charging', 0), true);
  assert.equal(isChargingNow('Finishing', 12.5), true);
  assert.equal(isChargingNow('Preparing', 0), false, 'car plugged in but no energy — a stuck session may need the reset');
  assert.equal(isChargingNow('Ready', 0.2), false);
  assert.equal(isChargingNow('Offline', 50), false);
  assert.equal(isChargingNow('PLC ไม่ส่งข้อมูล', 50), false, 'stale data (hung vSECC) does not block');
});
