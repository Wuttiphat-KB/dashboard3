import assert from 'node:assert/strict';
import test from 'node:test';
import { cpStateFromPlc, headFromPlc, type ChargingStation } from '../lib/charging';
import { cpRank, faultedRows, headCps } from '../lib/faultedHeads';
import type { FaultedHeadNow } from '../lib/faultSummary';
import { NO_DATA } from '../lib/noDataLabels';

test('cpStateFromPlc: Phoenix icp / CPStatus number and Vector cp_state → letter', () => {
  assert.deepEqual(cpStateFromPlc({ icp1: '9' }, 1), { cp: 'E', raw: 'icp 9' });
  assert.deepEqual(cpStateFromPlc({ icp2: 10 }, 2), { cp: 'F', raw: 'icp 10' });
  assert.deepEqual(cpStateFromPlc({ icp1: 7 }, 1), { cp: 'C', raw: 'icp 7' });
  assert.deepEqual(cpStateFromPlc({ icp1: 5 }, 1), { cp: 'A', raw: 'icp 5' });
  assert.deepEqual(cpStateFromPlc({ CPStatus1: 2 }, 1), { cp: 'B', raw: 'CPStatus 2' });
  assert.deepEqual(cpStateFromPlc({ icp1: 0 }, 1), { cp: null, raw: 'icp 0' });            // not active
  assert.deepEqual(cpStateFromPlc({ icp1: 'var not found' }, 1), { cp: null, raw: '' });
  assert.deepEqual(cpStateFromPlc({ cpState1: 'state_e' }, 1), { cp: 'E', raw: 'state_e' });
  assert.deepEqual(cpStateFromPlc({ cpState2: 'state_f' }, 2), { cp: 'F', raw: 'state_f' });
  assert.deepEqual(cpStateFromPlc({ cpState1: 'weird' }, 1), { cp: null, raw: 'weird' });
  assert.deepEqual(cpStateFromPlc({}, 1), { cp: null, raw: '' });
  // Not live → no CP whatever the old payload said.
  assert.equal(headFromPlc(null, 1, 'Offline').cp, null);
  assert.equal(headFromPlc({ chargeState1: 'Fault', icp1: 9 }, 1, NO_DATA.plcNever).cp, 'E');
});

const station = (id: string, live: boolean, p: Record<string, unknown>): ChargingStation => ({
  station: { id, name: id, displayName: id, chargerHeads: 2 },
  status: live ? 'online' : 'offline', live, updatedAt: null,
  heads: [1, 2].map(h => headFromPlc(live ? p : null, h, live ? NO_DATA.plcNever : 'Offline')),
} as ChargingStation);

test('headCps / cpRank: connector 0 covers both heads; E beats F beats known beats unknown', () => {
  const st = station('S', true, { icp1: 1, icp2: 9 });
  assert.deepEqual(headCps(st, 2)?.map(c => c.cp), ['E']);
  assert.deepEqual(headCps(st, 0)?.map(c => c.cp), ['A', 'E']);
  assert.equal(cpRank(headCps(st, 0)), 0);
  assert.equal(cpRank(headCps(station('F', true, { icp1: 10 }), 1)), 1);
  assert.equal(cpRank(headCps(station('A', true, { icp1: 1 }), 1)), 2);
  assert.equal(cpRank(headCps(station('N', true, {}), 1)), 3);
  assert.equal(headCps(station('N', true, {}), 1)?.[0].reason, 'PLC ไม่ได้ส่งค่า CP');
  assert.equal(headCps(station('O', false, { icp1: 9 }), 1)?.[0].reason, 'Offline');
  assert.equal(cpRank(null), 3);
  assert.equal(headCps(undefined, 1), null);
});

test('faultedRows: State E first, then F, other, unknown; newest fault first inside a group', () => {
  const charging = [
    station('st-a', true, { icp1: 1, icp2: 9 }),   // H2 in E
    station('st-b', true, { icp1: 10 }),           // H1 in F
    station('st-c', true, { icp1: 9 }),            // H1 in E
    station('st-d', false, {}),                    // offline → unknown
  ];
  const f = (stationId: string, connectorId: number, since: string | null): FaultedHeadNow =>
    ({ stationId, connectorId, since, label: 'X', source: 'ocpp' });
  const rows = faultedRows([
    f('st-d', 1, '2026-12-20T06:00:00Z'),
    f('st-a', 1, '2026-12-20T05:00:00Z'),   // H1 is A → "other"
    f('st-b', 1, '2026-12-20T05:30:00Z'),
    f('st-c', 1, '2026-12-19T01:00:00Z'),
    f('st-a', 2, '2026-12-20T04:00:00Z'),
    f('st-x', 1, null),                      // not in /api/charging → unknown, no time → last
  ], charging, id => ({ 'st-a': 'Alpha' } as Record<string, string>)[id]);
  assert.deepEqual(rows.map(r => `${r.stationId}#${r.connectorId}`),
    ['st-a#2', 'st-c#1', 'st-b#1', 'st-a#1', 'st-d#1', 'st-x#1']);
  assert.equal(rows[0].name, 'Alpha');
  assert.equal(rows[1].name, 'st-c');
  // /api/charging not loaded yet → every CP unknown, order by time only.
  const noPlc = faultedRows([f('st-a', 2, '2026-12-20T04:00:00Z'), f('st-d', 1, '2026-12-20T06:00:00Z')], [], () => undefined);
  assert.deepEqual(noPlc.map(r => [r.stationId, r.cps, r.rank]), [['st-d', null, 3], ['st-a', null, 3]]);
});
