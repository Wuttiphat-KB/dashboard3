import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PendingCalls,
  buildTxModel,
  idTagsAtFault,
  parseOcppLog,
  txRecord,
  type TxRow,
} from '../lib/ocppLog';

// Examples from the cabinet spec (log OCPP บน MQTT, 2026-12-15).
const startCall = {
  timestamp: '2026-12-15T10:20:12.100+07:00', station: 'EDS_150_3', level: 'INFO', direction: 'send',
  uniqueId: 'c1a7e0d2-0003', action: 'StartTransaction',
  message: [2, 'c1a7e0d2-0003', 'StartTransaction', { connectorId: 1, idTag: '04A1B2C3D4', meterStart: 9860, timestamp: '2026-12-15T03:20:12.004Z' }],
};
const startResult = {
  timestamp: '2026-12-15T10:20:12.400+07:00', station: 'EDS_150_3', level: 'INFO', direction: 'receive', uniqueId: 'c1a7e0d2-0003',
  message: [3, 'c1a7e0d2-0003', { idTagInfo: { status: 'Accepted' }, transactionId: 5116886 }],
};
const stopCall = {
  timestamp: '2026-12-15T10:50:03.200+07:00', station: 'EDS_150_3', level: 'INFO', direction: 'send',
  uniqueId: 'c1a7e0d2-0006', action: 'StopTransaction',
  message: [2, 'c1a7e0d2-0006', 'StopTransaction', { idTag: '04A1B2C3D4', meterStop: 32410, timestamp: '2026-12-15T03:50:03.120Z', transactionId: 5116886, reason: 'Remote' }],
};

test('parses calls, answers, errors; rejects messages without a timestamp', () => {
  const c = parseOcppLog(startCall);
  assert.equal(c?.type, 2);
  assert.equal(c?.action, 'StartTransaction');
  assert.equal(c?.at.toISOString(), '2026-12-15T03:20:12.100Z');
  const r = parseOcppLog(startResult);
  assert.equal(r?.type, 3);
  assert.equal(r?.action, null);
  const e = parseOcppLog({ timestamp: '2026-12-15T10:00:00+07:00', direction: 'receive', message: [4, 'x1', 'NotImplemented', 'no', {}] });
  assert.equal(e?.type, 4);
  assert.equal(e?.errorCode, 'NotImplemented');
  assert.equal(parseOcppLog({ direction: 'send', message: [2, 'a', 'Heartbeat', {}] }), null);
  const warn = parseOcppLog({ timestamp: '2026-12-15T10:00:00+07:00', direction: null, level: 'WARNING', text: 'reconnect' });
  assert.equal(warn?.type, null);
  assert.equal(parseOcppLog('broken'), null);
});

test('keeps only the transaction actions and pairs answers by uniqueId', () => {
  const pending = new PendingCalls();
  const hb = parseOcppLog({ timestamp: '2026-12-15T10:00:00+07:00', direction: 'send', message: [2, 'h1', 'Heartbeat', {}] })!;
  assert.equal(txRecord('S1', hb, null), null);

  const c = parseOcppLog(startCall)!;
  const call = txRecord('S1', c, null)!;
  assert.equal(call.kind, 'call');
  assert.equal(call.at.toISOString(), '2026-12-15T03:20:12.004Z', 'StartTransaction time = OCPP timestamp');
  assert.equal(call.idTag, '04A1B2C3D4');
  assert.equal(call.connectorId, 1);
  assert.equal(call.meterStart, 9860);
  pending.remember('S1', c.uniqueId!, { action: 'StartTransaction', at: c.at, data: c.data });

  const r = parseOcppLog(startResult)!;
  assert.equal(pending.take('S2', r.uniqueId!), null, 'another station');
  const got = pending.take('S1', r.uniqueId!);
  const res = txRecord('S1', r, got)!;
  assert.equal(res.action, 'StartTransaction');
  assert.equal(res.kind, 'result');
  assert.equal(res.transactionId, 5116886);
  assert.equal(res.status, 'Accepted');
  assert.equal(res.idTag, '04A1B2C3D4', 'copied from the call');
  assert.equal(pending.take('S1', r.uniqueId!), null, 'taken once');
  assert.equal(txRecord('S1', r, null), null, 'unmatched answer');
});

test('pending calls expire', () => {
  const p = new PendingCalls(1_000);
  p.remember('S', 'u', { action: 'Authorize', at: new Date(), data: null }, 0);
  assert.equal(p.take('S', 'u', 5_000), null);
});

function rows(...msgs: unknown[]): TxRow[] {
  const pending = new PendingCalls();
  const out: TxRow[] = [];
  for (const raw of msgs) {
    const m = parseOcppLog(raw)!;
    let call = null;
    if (m.type === 2 && m.uniqueId && m.action) pending.remember('S', m.uniqueId, { action: m.action as never, at: m.at, data: m.data });
    else if (m.uniqueId) call = pending.take('S', m.uniqueId);
    const r = txRecord('S', m, call);
    if (r) out.push(r);
  }
  return out;
}

test('session: idTag of the transaction running on the faulted head', () => {
  const model = buildTxModel(rows(startCall, startResult, stopCall));
  assert.equal(model.sessions.length, 1);
  const s = model.sessions[0];
  assert.equal(s.transactionId, 5116886);
  assert.equal(s.stop?.toISOString(), '2026-12-15T03:50:03.120Z');
  const during = idTagsAtFault(model, 1, new Date('2026-12-15T03:30:00Z'));
  assert.equal(during.length, 1);
  assert.equal(during[0].idTag, '04A1B2C3D4');
  assert.equal(during[0].via, 'session');
  assert.equal(during[0].kwh, 22.55);
  assert.equal(during[0].reason, 'Remote');
  assert.deepEqual(idTagsAtFault(model, 2, new Date('2026-12-15T03:30:00Z')), [], 'other head');
  assert.equal(idTagsAtFault(model, 0, new Date('2026-12-15T03:30:00Z'))[0]?.idTag, '04A1B2C3D4', 'whole cabinet');
  assert.equal(idTagsAtFault(model, 1, new Date('2026-12-15T03:50:40Z')).length, 1, 'fault within 1 min after the stop');
  assert.deepEqual(idTagsAtFault(model, 1, new Date('2026-12-15T03:55:00Z')), [], 'after the session');
  assert.deepEqual(idTagsAtFault(model, 1, new Date('2026-12-15T03:10:00Z')), [], 'before the session');
});

test('open session ends at the next start on the same head; StopTransaction id 0 ignored', () => {
  const a = { ...startCall, uniqueId: 'a', message: [2, 'a', 'StartTransaction', { connectorId: 1, idTag: 'AAA', meterStart: 1, timestamp: '2026-12-15T01:00:00Z' }] };
  const b = { ...startCall, uniqueId: 'b', message: [2, 'b', 'StartTransaction', { connectorId: 1, idTag: 'BBB', meterStart: 2, timestamp: '2026-12-15T02:00:00Z' }] };
  const stop0 = { ...stopCall, uniqueId: 'z', message: [2, 'z', 'StopTransaction', { idTag: 'AAA', meterStop: 5, timestamp: '2026-12-15T01:30:00Z', transactionId: 0 }] };
  const model = buildTxModel(rows(a, stop0, b));
  assert.equal(idTagsAtFault(model, 1, new Date('2026-12-15T01:45:00Z'))[0]?.idTag, 'AAA');
  assert.equal(idTagsAtFault(model, 1, new Date('2026-12-15T02:30:00Z'))[0]?.idTag, 'BBB');
  assert.equal(idTagsAtFault(model, 1, new Date('2026-12-16T03:00:00Z')).length, 0, 'open session counts at most 24 h');
});

test('no transaction yet: newest RemoteStart / Authorize of the last 10 minutes', () => {
  const remote = { timestamp: '2026-12-15T10:00:00+07:00', direction: 'receive', action: 'RemoteStartTransaction',
    message: [2, 'r1', 'RemoteStartTransaction', { connectorId: 2, idTag: 'APPUSER1' }] };
  const remoteOk = { timestamp: '2026-12-15T10:00:00.300+07:00', direction: 'send', message: [3, 'r1', { status: 'Accepted' }] };
  const auth = { timestamp: '2026-12-15T10:05:00+07:00', direction: 'send', action: 'Authorize', message: [2, 'u1', 'Authorize', { idTag: 'CARD9' }] };
  const authBad = { timestamp: '2026-12-15T10:05:00.200+07:00', direction: 'receive', message: [3, 'u1', { idTagInfo: { status: 'Invalid' } }] };
  const model = buildTxModel(rows(remote, remoteOk, auth, authBad));
  assert.equal(model.attempts.length, 2);
  const h2 = idTagsAtFault(model, 2, new Date('2026-12-15T03:03:00Z'));
  assert.deepEqual([h2[0]?.idTag, h2[0]?.via, h2[0]?.status], ['APPUSER1', 'remoteStart', 'Accepted']);
  assert.deepEqual(idTagsAtFault(model, 1, new Date('2026-12-15T03:03:00Z')), [], 'RemoteStart named head 2');
  const later = idTagsAtFault(model, 1, new Date('2026-12-15T03:06:00Z'));
  assert.deepEqual([later[0]?.idTag, later[0]?.via, later[0]?.status], ['CARD9', 'authorize', 'Invalid']);
  assert.deepEqual(idTagsAtFault(model, 2, new Date('2026-12-15T03:30:00Z')), [], 'older than 10 minutes');
});

test('a start request followed by a transaction that already ended is not shown', () => {
  const remote = { timestamp: '2026-12-15T10:00:00+07:00', direction: 'receive', message: [2, 'r1', 'RemoteStartTransaction', { connectorId: 1, idTag: 'U1' }] };
  const start = { timestamp: '2026-12-15T10:00:05+07:00', direction: 'send', message: [2, 's1', 'StartTransaction', { connectorId: 1, idTag: 'U1', meterStart: 0, timestamp: '2026-12-15T03:00:05Z' }] };
  const res = { timestamp: '2026-12-15T10:00:05.300+07:00', direction: 'receive', message: [3, 's1', { transactionId: 7, idTagInfo: { status: 'Accepted' } }] };
  const stop = { timestamp: '2026-12-15T10:02:00+07:00', direction: 'send', message: [2, 'x1', 'StopTransaction', { meterStop: 500, timestamp: '2026-12-15T03:02:00Z', transactionId: 7, reason: 'Local' }] };
  const model = buildTxModel(rows(remote, start, res, stop));
  assert.equal(model.sessions[0].idTag, 'U1');
  assert.deepEqual(idTagsAtFault(model, 1, new Date('2026-12-15T03:05:00Z')), []);
});
