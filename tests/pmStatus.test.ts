import assert from 'node:assert/strict';
import test from 'node:test';
import { isPmStale, pmSilentFor, pmTempFromPayload, PM_STALE_MS } from '../lib/pmStatus';

const NOW = Date.parse('2026-12-11T03:00:00Z');
const HOUR = 3_600_000;

// PM timestamps arrive as local time without a timezone ("2026-12-11T10:13:09.123"),
// read the same way the card's timeSince reads them.
function local(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.123456`;
}

test('a head is stale only when its last PM report is over a day old', () => {
  assert.equal(isPmStale(local(NOW - 10 * HOUR), NOW), false);           // sends every few hours: fine
  assert.equal(isPmStale(local(NOW - PM_STALE_MS + 60_000), NOW), false);
  assert.equal(isPmStale(local(NOW - PM_STALE_MS - 60_000), NOW), true);
  assert.equal(isPmStale(local(NOW - 40 * 24 * HOUR), NOW), true);       // Banbueng9 head 1, 11 Dec 2026
  assert.equal(isPmStale(new Date(NOW - 123 * 24 * HOUR).toISOString(), NOW), true);  // explicit timezone
  // No timestamp at all (cabinet not in service yet) is "no data", not "stale".
  assert.equal(isPmStale('', NOW), false);
  assert.equal(isPmStale(undefined, NOW), false);
  assert.equal(isPmStale('not a date', NOW), false);
});

test('pmSilentFor says how long the head has been silent', () => {
  assert.equal(pmSilentFor(local(NOW - 40 * 24 * HOUR - 5 * HOUR), NOW), '40 วัน');
  assert.equal(pmSilentFor(local(NOW - 5 * HOUR - 60_000), NOW), '5 ชม.');
  assert.equal(pmSilentFor('', NOW), '');
});

test('PM temperature: numbers and numeric strings pass, 0 / missing / junk are no reading', () => {
  assert.equal(pmTempFromPayload({ tempPowerModule1: '47.5' }, 1), 47.5);
  assert.equal(pmTempFromPayload({ tempPowerModule2: 63 }, 2), 63);
  assert.equal(pmTempFromPayload({ 'H1 tempPowerModule': '51' }, 1), 51);
  assert.equal(pmTempFromPayload({ tempPowerModule1: '0' }, 1), null);   // Pi5 script: PLC read failed
  assert.equal(pmTempFromPayload({ tempPowerModule1: 0 }, 1), null);     // Vector: no PM temperature
  assert.equal(pmTempFromPayload({ tempPowerModule1: 'var not found' }, 1), null);
  assert.equal(pmTempFromPayload({ tempPowerModule1: '' }, 1), null);
  assert.equal(pmTempFromPayload({}, 1), null);
  assert.equal(pmTempFromPayload(undefined, 1), null);
});
