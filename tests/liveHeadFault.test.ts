import assert from 'node:assert/strict';
import test from 'node:test';
import { headFromPlc, liveHeadFault } from '../lib/charging';
import { NO_DATA } from '../lib/noDataLabels';

test('liveHeadFault: live PLC state → faulted / not faulted; no live payload → unknown', () => {
  const live = (p: Record<string, unknown>) => liveHeadFault(headFromPlc(p, 1, NO_DATA.plcNever));
  assert.deepEqual(live({ chargeState1: 'Ready' }), { known: true, fault: false });
  assert.deepEqual(live({ chargeState1: 'Charging' }), { known: true, fault: false });
  assert.deepEqual(live({ chargeState1: 'Preparing' }), { known: true, fault: false });
  assert.deepEqual(live({ chargeState1: 'Fault' }), { known: true, fault: true });
  assert.deepEqual(live({ chargeState1: 'Ready', head1Error: '1', errorMessage1: 'E05 Insulation fault' }), { known: true, fault: true });
  assert.deepEqual(live({ chargeState1: 'Ready', insulationFault1: 1 }), { known: true, fault: true });
  assert.deepEqual(live({}), { known: false, fault: false });                                  // no chargeState field
  assert.deepEqual(liveHeadFault(headFromPlc(null, 1, 'Offline')), { known: false, fault: false });
  assert.deepEqual(liveHeadFault(headFromPlc(null, 1, NO_DATA.plcStale)), { known: false, fault: false });
});
