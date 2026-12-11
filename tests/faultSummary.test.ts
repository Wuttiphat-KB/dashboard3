import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bangkokDateKey,
  bangkokDayStart,
  buildEpisodes,
  connectorLabel,
  countByLabel,
  episodesPerDay,
  faultLabel,
  formatDurationTh,
  type CurrentFault,
  type FaultLogRow,
} from '../lib/faultSummary';

const at = (s: string) => new Date(s);
const row = (over: Partial<FaultLogRow>): FaultLogRow => ({
  stationId: 'S1', connectorId: 1, episodeId: at('2026-12-09T10:00:00+07:00'), fault: true,
  timestamp: at('2026-12-09T10:00:00+07:00'), errorCode: 'GroundFailure', vendorErrorCode: 'F52001', info: null, ...over,
});

test('Bangkok day boundaries', () => {
  // 06:59 Bangkok on 9 Dec is still 8 Dec 23:59 UTC
  assert.equal(bangkokDayStart(at('2026-12-09T06:59:00+07:00')).toISOString(), '2026-12-08T17:00:00.000Z');
  assert.equal(bangkokDayStart(at('2026-12-08T23:30:00Z')).toISOString(), '2026-12-08T17:00:00.000Z');
  assert.equal(bangkokDateKey(at('2026-12-08T17:00:00Z')), '2026-12-09');
  assert.equal(bangkokDateKey(at('2026-12-08T16:59:59Z')), '2026-12-08');
});

test('closed episode: several codes, duration from fault:false', () => {
  const rows = [
    row({}),
    row({ timestamp: at('2026-12-09T10:00:05+07:00'), vendorErrorCode: 'F52004' }),
    row({ timestamp: at('2026-12-09T10:12:00+07:00'), fault: false, errorCode: 'NoError', vendorErrorCode: null }),
  ];
  const [e] = buildEpisodes(rows, [], at('2026-12-09T11:00:00+07:00'));
  assert.equal(e.open, false);
  assert.equal(e.endUnknown, false);
  assert.equal(e.durationSec, 720);
  assert.deepEqual(e.vendorErrorCodes, ['F52001', 'F52004']);
  assert.equal(e.errorCode, 'GroundFailure');
  assert.equal(e.label, 'GroundFailure · F52001');
});

test('open episode only when _fault_status says Faulted with the same faultSince', () => {
  const now = at('2026-12-09T10:30:00+07:00');
  const cur: CurrentFault[] = [{ stationId: 'S1', connectorId: 1, fault: true, faultSince: at('2026-12-09T10:00:00+07:00') }];
  const [open] = buildEpisodes([row({})], cur, now);
  assert.equal(open.open, true);
  assert.equal(open.end, null);
  assert.equal(open.durationSec, 1800);

  // Connector is fine now but the fault:false was never logged: end = last message seen
  const [missed] = buildEpisodes([row({}), row({ timestamp: at('2026-12-09T10:02:00+07:00') })],
    [{ ...cur[0], fault: false, faultSince: null }], now);
  assert.equal(missed.open, false);
  assert.equal(missed.endUnknown, true);
  assert.equal(missed.durationSec, 120);
});

test('rows without episodeId are ignored; episodes sorted newest first; per connector', () => {
  const eps = buildEpisodes([
    row({ episodeId: null, fault: false }),
    row({ connectorId: 2, episodeId: at('2026-12-09T09:00:00+07:00'), timestamp: at('2026-12-09T09:00:00+07:00') }),
    row({}),
  ], [], at('2026-12-09T11:00:00+07:00'));
  assert.equal(eps.length, 2);
  assert.equal(eps[0].connectorId, 1);
  assert.equal(eps[1].connectorId, 2);
});

test('per-day counts are zero-filled, oldest first, by Bangkok day', () => {
  const now = at('2026-12-09T08:00:00+07:00');
  const eps = buildEpisodes([
    row({ episodeId: at('2026-12-09T00:30:00+07:00'), timestamp: at('2026-12-09T00:30:00+07:00') }),
    row({ episodeId: at('2026-12-07T23:59:00+07:00'), timestamp: at('2026-12-07T23:59:00+07:00') }),
  ], [], now);
  assert.deepEqual(episodesPerDay(eps, 3, now), [
    { date: '2026-12-07', count: 1 }, { date: '2026-12-08', count: 0 }, { date: '2026-12-09', count: 1 },
  ]);
});

test('labels, counts and formatting', () => {
  assert.equal(faultLabel('OtherError', null), 'OtherError');
  assert.equal(faultLabel(null, 'F1'), 'F1');
  assert.equal(faultLabel(' ', ''), 'Unknown');
  const eps = buildEpisodes([
    row({}), row({ connectorId: 2 }),
    row({ connectorId: 2, episodeId: at('2026-12-09T09:00:00+07:00'), errorCode: 'OverCurrentFailure', vendorErrorCode: null }),
  ], [], at('2026-12-09T11:00:00+07:00'));
  assert.deepEqual(countByLabel(eps, 5), [{ label: 'GroundFailure · F52001', count: 2 }, { label: 'OverCurrentFailure', count: 1 }]);
  assert.equal(formatDurationTh(32), '32 วินาที');
  assert.equal(formatDurationTh(720), '12 นาที');
  assert.equal(formatDurationTh(3900), '1 ชม. 5 นาที');
  assert.equal(formatDurationTh(97200), '1 วัน 3 ชม.');
  assert.equal(formatDurationTh(null), '—');
  assert.equal(connectorLabel(0), 'ทั้งตู้');
  assert.equal(connectorLabel(2), 'H2');
});

test('labelBreakdown: stations per label, counts, connectors, open', async () => {
  const { labelBreakdown } = await import('../lib/faultSummary');
  const now = at('2026-12-09T12:00:00+07:00');
  const cur: CurrentFault[] = [{ stationId: 'B', connectorId: 2, fault: true, faultSince: at('2026-12-09T11:00:00+07:00') }];
  const eps = buildEpisodes([
    row({ stationId: 'A', episodeId: at('2026-12-09T09:00:00+07:00'), timestamp: at('2026-12-09T09:00:00+07:00') }),
    row({ stationId: 'A', connectorId: 2, episodeId: at('2026-12-09T10:00:00+07:00'), timestamp: at('2026-12-09T10:00:00+07:00') }),
    row({ stationId: 'B', connectorId: 2, episodeId: at('2026-12-09T11:00:00+07:00'), timestamp: at('2026-12-09T11:00:00+07:00') }),
    row({ stationId: 'C', episodeId: at('2026-12-09T08:00:00+07:00'), timestamp: at('2026-12-09T08:00:00+07:00'), errorCode: 'PE CUT', vendorErrorCode: null }),
  ], cur, now);
  const [ground, pe] = labelBreakdown(eps, 10);
  assert.equal(ground.label, 'GroundFailure · F52001');
  assert.equal(ground.count, 3);
  assert.deepEqual(ground.stations.map(s => [s.stationId, s.count, s.connectors, s.open]), [['A', 2, [1, 2], false], ['B', 1, [2], true]]);
  assert.equal(ground.stations[0].lastStart, at('2026-12-09T10:00:00+07:00').toISOString());
  assert.deepEqual([pe.label, pe.count, pe.stations.length], ['PE CUT', 1, 1]);
  assert.equal(labelBreakdown(eps, 1).length, 1);
});

test('faultWindow: last N days, or a from–to window (swapped, clamped to today, at most 90 days)', async () => {
  const { faultWindow } = await import('../lib/faultSummary');
  const now = at('2026-12-10T08:00:00+07:00');
  assert.deepEqual(faultWindow({}, now), { from: '2026-12-04', to: '2026-12-10', days: 7 });
  assert.deepEqual(faultWindow({ days: '14' }, now), { from: '2026-11-27', to: '2026-12-10', days: 14 });
  assert.deepEqual(faultWindow({ days: '500' }, now).days, 90);
  assert.deepEqual(faultWindow({ from: '2026-12-01', to: '2026-12-05' }, now), { from: '2026-12-01', to: '2026-12-05', days: 5 });
  assert.deepEqual(faultWindow({ from: '2026-12-05', to: '2026-12-01' }, now), { from: '2026-12-01', to: '2026-12-05', days: 5 });
  assert.deepEqual(faultWindow({ from: '2026-12-08', to: '2026-12-31' }, now), { from: '2026-12-08', to: '2026-12-10', days: 3 });
  assert.deepEqual(faultWindow({ from: '2026-01-01', to: '2026-12-10' }, now), { from: '2026-09-12', to: '2026-12-10', days: 90 });
  assert.deepEqual(faultWindow({ from: '2026-02-31', to: '2026-12-10', days: '7' }, now), { from: '2026-12-04', to: '2026-12-10', days: 7 });
});

test('episodesPerDayFrom: zero-filled days from a start date', async () => {
  const { episodesPerDayFrom } = await import('../lib/faultSummary');
  const now = at('2026-12-10T12:00:00+07:00');
  const eps = buildEpisodes([
    row({ episodeId: at('2026-12-02T23:30:00+07:00'), timestamp: at('2026-12-02T23:30:00+07:00') }),
    row({ connectorId: 2, episodeId: at('2026-12-03T00:10:00+07:00'), timestamp: at('2026-12-03T00:10:00+07:00') }),
  ], [], now);
  assert.deepEqual(episodesPerDayFrom(eps, '2026-12-01', 3), [
    { date: '2026-12-01', count: 0 }, { date: '2026-12-02', count: 1 }, { date: '2026-12-03', count: 1 },
  ]);
});
