import assert from 'node:assert/strict';
import test from 'node:test';
import { FAULT_CATALOG, bitRanges, describeFault, describeLabel, meaningText } from '../lib/faultCatalog';
import { DISPLAY_NAMES } from '../lib/legacyFaults';

test('catalog: 45 bits, names equal the dashboard names', () => {
  assert.equal(FAULT_CATALOG.length, 45);
  assert.deepEqual(FAULT_CATALOG.map(e => e.name), DISPLAY_NAMES);
});

test('every bit has a meaning, a source label and references', () => {
  assert.ok(FAULT_CATALOG.every(e => e.meaning && e.sourceLabel && e.refs));
  const bySource = (s: string) => FAULT_CATALOG.filter(e => e.source === s).map(e => e.bit);
  assert.deepEqual(bySource('charx'), [15, 16, 17, 18, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
  assert.deepEqual(bySource('library'), [10, 12, 31, 32, 34, 43, 44]);
  assert.deepEqual(bySource('team'), [13, 14, 35, 36, 37, 38, 41]);
  assert.deepEqual(bySource('inferred'), [19]);
  assert.equal(bySource('name').length, 15);
});

test('describeFault by name (legacy) and by code (new source)', () => {
  const fan = describeFault('POWER MODULE FAN ERROR');
  assert.deepEqual([fan?.bit, fan?.sourceLabel], ['21', 'CHARX Status 1 bit 3']);
  assert.equal(describeFault('cp  loss')?.bit, '40');
  assert.equal(describeFault('CP LOSS')?.source, 'name');
  assert.match(meaningText(describeFault('CP LOSS')), /CP หาย/);
  const proto = describeFault('PROTOCOL ERROR');
  assert.deepEqual([proto?.bit, proto?.meaning, proto?.sourceLabel], ['14', 'power module ไม่พร้อม', 'ทีมระบุ']);
  assert.equal(describeFault('POWER MODULE ERROR')?.source, 'inferred');   // bit 19: mapping not confirmed
  assert.equal(describeFault('POWER MODULE ERROR หรือ PROTOCOL ERROR (บิต 19 / 14)')?.bit, '14 / 19');
  assert.equal(describeFault('OtherError', ['EDS_0015'])?.bit, '40');
  const grp = describeFault('InternalError', ['EDS_0017']);
  assert.deepEqual([grp?.bit, grp?.meaning, grp?.sourceLabel], ['14–21, 24–26, 30', null, null]);
  assert.match(meaningText(grp), /รวมหลายบิต/);
  assert.equal(describeFault('OtherError', ['EDS_0023'])?.bit, '35–38');
  assert.equal(describeFault('GroundFailure', ['F52001']), null);
  assert.equal(meaningText(null), '—');
  assert.equal(describeLabel('PMU OVER TEMPERATURE · EDS_0019')?.sourceLabel, 'CHARX Status 1 bit 4');
  assert.equal(describeLabel('InternalError · EDS_0016')?.bit, '12');
});

test('bitRanges', () => {
  assert.equal(bitRanges([30, 14, 15, 16, 17, 18, 19, 20, 21, 24, 25, 26]), '14–21, 24–26, 30');
  assert.equal(bitRanges([1, 2]), '1, 2');
  assert.equal(bitRanges([7]), '7');
});
