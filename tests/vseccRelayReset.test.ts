import assert from 'node:assert/strict';
import test from 'node:test';
import { relayResetTopic, newCommandId, buildCommand, parseReply, applyReply, type RelayJob } from '../lib/vseccRelayReset';

const job = (): RelayJob => ({
  id: 'dash-1', stationId: 'S', topic: 'OCPP/X/RelayResetVSECC', by: 'u', reason: 'r', charging: false,
  startedAt: 't0', sentAt: 't0', acceptedAt: null, finishedAt: null, deadline: 't9', phase: 'sent', reply: null, note: null,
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
