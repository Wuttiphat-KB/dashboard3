import assert from 'node:assert/strict';
import test from 'node:test';
import {
  relayResetTopic, newCommandId, buildCommand, parseReply, applyReply, brokerTarget, brokerErrorText, type RelayJob,
  relayViaSetting, chooseVia, centralBrokerConfig, signCommand, signatureBase,
} from '../lib/vseccRelayReset';
import { isChargingNow } from '../lib/charging';

const job = (): RelayJob => ({
  id: 'dash-1', stationId: 'S', topic: 'OCPP/X/RelayResetVSECC', by: 'u', reason: 'r', charging: false,
  startedAt: 't0', sentAt: 't0', acceptedAt: null, finishedAt: null, deadline: 't9', phase: 'sent', reply: null, note: null,
  broker: '192.168.3.12:1883', via: 'cabinet', station: null, replyStation: null, brokerDown: false,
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

test('command carries the station when given', () => {
  assert.deepEqual(JSON.parse(buildCommand('dash-1', 'TestStation')), { type: 'RelayResetVSECC', id: 'dash-1', station: 'TestStation' });
  assert.equal(parseReply(buildCommand('dash-1', 'TestStation'), 'dash-1'), null);   // own echo skipped
});

test('reply station is kept (the runner flags a different one)', () => {
  const raw = (o: object) => JSON.stringify({ type: 'RelayResetVSECC', id: 'dash-1', ...o });
  assert.equal(parseReply(raw({ status: 'Done', verified: true, station: 'OtherStation' }), 'dash-1')?.station, 'OtherStation');
  assert.equal(parseReply(raw({ status: 'Accepted' }), 'dash-1')?.station, null);
  assert.equal(parseReply(raw({ status: 'Rejected', reason: 'station mismatch' }), 'dash-1')?.reason, 'station mismatch');
});

test('channel per station: auto follows relayResetCentral, a forced setting wins', () => {
  assert.equal(chooseVia('auto', true), 'central');
  assert.equal(chooseVia('auto', false), 'cabinet');
  assert.equal(chooseVia('auto', null), 'cabinet');
  assert.equal(chooseVia('cabinet', true), 'cabinet');
  assert.equal(chooseVia('central', null), 'central');
});

test('relayViaSetting / centralBrokerConfig from env', () => {
  const keep = { ...process.env };
  try {
    delete process.env.RELAY_RESET_VIA;
    assert.equal(relayViaSetting(), 'auto');
    process.env.RELAY_RESET_VIA = 'Central';
    assert.equal(relayViaSetting(), 'central');
    process.env.RELAY_RESET_VIA = 'cabinet';
    assert.equal(relayViaSetting(), 'cabinet');
    process.env.RELAY_RESET_VIA = 'whatever';
    assert.equal(relayViaSetting(), 'auto');

    delete process.env.RELAY_CENTRAL_MQTT_URL; delete process.env.MQTT_URL;
    assert.equal(centralBrokerConfig().ok, false);
    process.env.MQTT_URL = 'mqtt://u1:p%401@212.80.215.42:1883';
    assert.deepEqual(centralBrokerConfig(), { ok: true, host: '212.80.215.42', port: 1883, secure: false, username: 'u1', password: 'p@1' });
    process.env.RELAY_CENTRAL_MQTT_URL = 'mqtts://broker.example';
    process.env.RELAY_CENTRAL_MQTT_USERNAME = 'dash'; process.env.RELAY_CENTRAL_MQTT_PASSWORD = 'pw';
    assert.deepEqual(centralBrokerConfig(), { ok: true, host: 'broker.example', port: 8883, secure: true, username: 'dash', password: 'pw' });
    process.env.RELAY_CENTRAL_MQTT_URL = 'http://x';
    assert.equal(centralBrokerConfig().ok, false);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
  }
});

test('central broker errors are worded for the central broker', () => {
  assert.match(brokerErrorText({ message: 'Connection refused: Not authorized' }, '212.80.215.42:1883', 'central'), /broker กลาง.*RELAY_CENTRAL_MQTT_USERNAME/);
  assert.match(brokerErrorText({ message: 'connect ETIMEDOUT' }, '212.80.215.42:1883', 'central'), /ไปไม่ถึง broker กลาง/);
});

test('signed command: ts + sig = HMAC-SHA256(secret, "RelayResetVSECC|id|station|ts")', () => {
  // Test vector shared with the edgebox team (RelayResetVSECC_HMAC_request.md).
  assert.equal(signatureBase('dash-test-1', 'TestStation', 1765771200), 'RelayResetVSECC|dash-test-1|TestStation|1765771200');
  const sig = signCommand('test-secret', 'dash-test-1', 'TestStation', 1765771200);
  assert.equal(sig, 'fd28b351270bb72a961092c43b14363f812ae462ac53201d8c52b7aa80c41d39');   // same in Python hmac
  const cmd = JSON.parse(buildCommand('dash-test-1', 'TestStation', 'test-secret', 1765771200));
  assert.deepEqual(cmd, { type: 'RelayResetVSECC', id: 'dash-test-1', station: 'TestStation', ts: 1765771200, sig });
  assert.notEqual(signCommand('test-secret', 'dash-test-1', 'OtherStation', 1765771200), sig);   // station is signed
  assert.notEqual(signCommand('other-secret', 'dash-test-1', 'TestStation', 1765771200), sig);
  assert.equal('sig' in JSON.parse(buildCommand('dash-test-1', 'TestStation')), false);       // no secret → unsigned
  assert.equal(parseReply(buildCommand('dash-1', 'TestStation', 'k'), 'dash-1'), null);       // own echo still skipped
});
