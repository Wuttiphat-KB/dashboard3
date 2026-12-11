import assert from 'node:assert/strict';
import test from 'node:test';
import { cpFaultName, legacyEpisodes, legacyEventTime, legacyEvents, parseLegacyMessage } from '../lib/legacyFaults';

/** Fake ObjectId: only getTimestamp() is used. */
const oid = (iso: string) => ({ getTimestamp: () => new Date(iso) });
/** A doc as the legacy DB writes it: string timestamp = Thai time labelled "Z". */
const doc = (utcIso: string, message: string) => {
  const local = new Date(new Date(utcIso).getTime() + 7 * 3600_000).toISOString();
  return { _id: oid(utcIso.replace(/\.\d+Z$/, 'Z')), message, timestamp: local };
};

test('parse "Station:Head n: TEXT"', () => {
  assert.deepEqual(parseLegacyMessage('LatPhraoWangHin2:Head 1: PreCharge timeout'), { connectorId: 1, text: 'PreCharge timeout' });
  assert.deepEqual(parseLegacyMessage('Nongki:Head 2: PE CUT'), { connectorId: 2, text: 'PE CUT' });
  assert.deepEqual(parseLegacyMessage('X:head2:INSULATION_FAULT'), { connectorId: 2, text: 'INSULATION_FAULT' });
  assert.deepEqual(parseLegacyMessage('X: EMERGENCY'), { connectorId: 0, text: 'EMERGENCY' });
  assert.equal(parseLegacyMessage('X:Head 1: '), null);
  assert.equal(parseLegacyMessage(42), null);
});

test('timestamp: Thai time labelled Z is corrected with the ObjectId', () => {
  // From the real data: _id 04:46:24Z, timestamp "11:46:24.545Z"
  const t = legacyEventTime({ _id: oid('2026-12-09T04:46:24Z'), timestamp: '2026-12-09T11:46:24.545Z' });
  assert.equal(t?.toISOString(), '2026-12-09T04:46:24.545Z');
  // A correct UTC string is kept
  assert.equal(legacyEventTime({ _id: oid('2026-12-09T04:46:24Z'), timestamp: '2026-12-09T04:46:24.545Z' })?.toISOString(), '2026-12-09T04:46:24.545Z');
  // Unrelated string → ObjectId time; no string → ObjectId time
  assert.equal(legacyEventTime({ _id: oid('2026-12-09T04:46:24Z'), timestamp: '2020-01-01T00:00:00Z' })?.toISOString(), '2026-12-09T04:46:24.000Z');
  assert.equal(legacyEventTime({ _id: oid('2026-12-09T04:46:24Z') })?.toISOString(), '2026-12-09T04:46:24.000Z');
});

test('one message = one row (rising edge), no end, never "Faulted now"; old names → CP.py names', () => {
  const events = legacyEvents([
    doc('2026-12-10T04:40:22.000Z', 'Samutprakan5:Head 2: CP MEASURES ONLY 0V'),
    doc('2026-12-10T04:40:16.000Z', 'Samutprakan5:Head 2: INACTIVE'),
    doc('2026-12-10T00:02:43.000Z', 'Samutprakan5:Head 1: PE CUT'),
    { ...doc('2026-12-10T05:00:00.000Z', 'Samutprakan5:Head 1: CP LOSS'), code: 'EDS_0015' },   // new format
  ]);
  const { episodes, current } = legacyEpisodes('S5', events);
  assert.deepEqual(episodes.map(e => [e.start.toISOString(), e.connectorId, e.errorCode, e.vendorErrorCodes[0], e.label]), [
    ['2026-12-10T05:00:00.000Z', 1, 'CP LOSS', 'EDS_0015', 'CP LOSS · EDS_0015'],
    ['2026-12-10T04:40:22.000Z', 2, 'CP SHORT', 'EDS_0014', 'CP SHORT · EDS_0014'],
    ['2026-12-10T04:40:16.000Z', 2, 'CP LOSS', 'EDS_0015', 'CP LOSS · EDS_0015'],
    ['2026-12-10T00:02:43.000Z', 1, 'PE LOSS', 'EDS_0013', 'PE LOSS · EDS_0013'],
  ]);
  assert.ok(episodes.every(e => e.end === null && e.durationSec === null && !e.open && e.endUnknown));
  assert.deepEqual(current.map(c => [c.connectorId, c.fault]), [[1, false], [2, false]]);
});

test('cpFaultName: one distinct name per bit (old docs, new docs with bit)', () => {
  assert.deepEqual(cpFaultName('PreCharge timeout'), { name: 'PRE CHARGE TIMEOUT', code: 'EDS_0009' });
  assert.deepEqual(cpFaultName('INACTIVE'), { name: 'CP LOSS', code: 'EDS_0015' });
  assert.deepEqual(cpFaultName('STUCK IN INITIALIZATION CONTRACT'), { name: 'STUCK IN INITIALIZATION CONTRACT', code: 'EDS_0023' });
  assert.deepEqual(cpFaultName('ERROR'), { name: 'PLC ERROR', code: 'EDS_0023' });
  assert.deepEqual(cpFaultName('POWER MODULE FAN ERROR'), { name: 'POWER MODULE FAN ERROR', code: 'EDS_0017' });
  assert.deepEqual(cpFaultName('POWER MODULE ERROR'), { name: 'POWER MODULE ERROR หรือ PROTOCOL ERROR (บิต 19 / 14)', code: 'EDS_0017' });
  // new-format docs: grouped text + bit
  assert.deepEqual(cpFaultName('PMU ERROR', 21), { name: 'POWER MODULE FAN ERROR', code: 'EDS_0017' });
  assert.deepEqual(cpFaultName('PMU ERROR', 14), { name: 'PROTOCOL ERROR', code: 'EDS_0017' });
  assert.deepEqual(cpFaultName('PROTOCOL ERROR', 14), { name: 'PROTOCOL ERROR', code: 'EDS_0017' });
  assert.deepEqual(cpFaultName('Protocol Error'), { name: 'PROTOCOL ERROR', code: 'EDS_0017' });
  assert.deepEqual(cpFaultName('PMU ERROR', 19), { name: 'POWER MODULE ERROR', code: 'EDS_0017' });
  assert.deepEqual(cpFaultName('PLC ERROR', 38), { name: 'STUCK IN INITIALIZATION CONTRACT', code: 'EDS_0023' });
  assert.deepEqual(cpFaultName('PLC ERROR', 35), { name: 'PLC ERROR', code: 'EDS_0023' });
  assert.deepEqual(cpFaultName('CP LOSS', 40), { name: 'CP LOSS', code: 'EDS_0015' });
  assert.deepEqual(cpFaultName('PLC ERROR', 21), { name: 'PLC ERROR', code: 'EDS_0023' });     // bit doesn't match the text
  assert.deepEqual(cpFaultName('PMU ERROR'), { name: 'PMU ERROR', code: 'EDS_0017' });         // no bit: can't tell which
  assert.deepEqual(cpFaultName('CONNECTOR  HIGH TEMP -'), { name: 'CONNECTOR HIGH TEMP -', code: 'EDS_0025' });
  assert.deepEqual(cpFaultName('Something new'), { name: 'Something new', code: null });
});

test('DISPLAY_NAMES: 45 bits, no two the same', async () => {
  const { DISPLAY_NAMES } = await import('../lib/legacyFaults');
  assert.equal(DISPLAY_NAMES.length, 45);
  assert.equal(new Set(DISPLAY_NAMES).size, 45);
});

test('timestamp stored as a Date (Thai time saved as UTC) is corrected too', () => {
  const t = legacyEventTime({ _id: oid('2026-12-10T04:40:22Z'), timestamp: new Date('2026-12-10T11:40:22.123Z') });
  assert.equal(t?.toISOString(), '2026-12-10T04:40:22.123Z');
});

test('unusable docs are skipped; old names match case-insensitively', () => {
  const events = legacyEvents([
    doc('2026-12-09T01:00:00.000Z', 'S:Head 1: OverTemp'),
    doc('2026-12-09T01:05:00.000Z', 'S:Head 1: inactive'),
    { _id: oid('2026-12-09T01:06:00Z'), message: null },
    { message: 'S:Head 1: X' },
  ]);
  assert.equal(events.length, 2); // no message / no time → skipped
  assert.deepEqual(events.map(e => [e.text, e.clear]), [['OverTemp', false], ['CP LOSS', false]]);
});

test('new script: fault on → " - CLEARED" = one period with end and duration; state known', () => {
  const on = (iso: string, msg: string, bit: number, fault: boolean) =>
    ({ ...doc(iso, msg), bit, code: 'EDS_0015', head: Number(msg.match(/Head (\d)/)![1]), fault, event: fault ? 'fault' : 'clear' });
  const events = legacyEvents([
    doc('2026-12-11T01:00:00.000Z', 'S:Head 2: PE CUT'),                                  // old script message
    on('2026-12-11T01:24:48.000Z', 'S:Head 1: CP LOSS', 40, true),
    on('2026-12-11T01:24:51.000Z', 'S:Head 1: CP LOSS', 40, true),                          // repeat (restart)
    on('2026-12-11T01:30:48.000Z', 'S:Head 1: CP LOSS - CLEARED', 40, false),
    on('2026-12-11T01:40:00.000Z', 'S:Head 1: CP LOSS', 40, true),                          // still on
  ]);
  assert.deepEqual(events.map(e => [e.text, e.clear, e.tracked]).slice(1), [
    ['CP LOSS', false, true], ['CP LOSS', false, true], ['CP LOSS', true, true], ['CP LOSS', false, true],
  ]);
  const { episodes, current, tracked } = legacyEpisodes('S', events);
  assert.deepEqual(episodes.map(e => [e.start.toISOString(), e.connectorId, e.open, e.endUnknown, e.durationSec]), [
    ['2026-12-11T01:40:00.000Z', 1, true, false, null],
    ['2026-12-11T01:24:48.000Z', 1, false, false, 360],
    ['2026-12-11T01:00:00.000Z', 2, false, true, null],
  ]);
  assert.deepEqual(tracked, [1]);
  assert.deepEqual(current.map(c => [c.connectorId, c.fault, c.faultSince?.toISOString() ?? null]), [
    [1, true, '2026-12-11T01:40:00.000Z'], [2, false, null],
  ]);
});

test('new script: a startup snapshot closes periods whose bit is no longer on (end unknown)', () => {
  const ev = legacyEvents([
    { ...doc('2026-12-11T01:00:00.000Z', 'S:Head 1: EMERGENCY STOP ACTIVIVE'), bit: 32, head: 1, fault: true, event: 'fault' },
    { ...doc('2026-12-11T01:00:05.000Z', 'S:Head 1: CP LOSS'), bit: 40, head: 1, fault: true, event: 'fault' },
    { ...doc('2026-12-11T02:00:00.000Z', 'S:Head 1: SNAPSHOT'), head: 1, event: 'snapshot', active_bits: [40] },
  ]);
  assert.deepEqual(ev[2].activeBits, [40]);
  const { episodes, current } = legacyEpisodes('S', ev);
  assert.deepEqual(episodes.map(e => [e.errorCode, e.open, e.endUnknown, e.end?.toISOString() ?? null]), [
    ['CP LOSS', true, false, null],
    ['EMERGENCY STOP ACTIVIVE', false, true, '2026-12-11T02:00:00.000Z'],
  ]);
  assert.deepEqual(current.map(c => [c.connectorId, c.fault]), [[1, true]]);
});
