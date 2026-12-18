import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeExi, field, fmtPv, loadV2gExi, pv, unitOf } from '../lib/v2gExi';

const wasm = () => loadV2gExi(readFileSync(new URL('../public/v2g/v2g_din.wasm', import.meta.url)));

test('OpenV2Gx README CurrentDemandRes: 380 V / 20 A', async () => {
  const e = await wasm();
  const d = decodeExi(e, '809a02004080c1014181c210e0004080000193f0080c82800030');
  assert.equal(d.name, 'CurrentDemandRes');
  assert.equal(d.SessionID, '0102030405060708');
  assert.equal(pv(field(d, 'EVSEPresentVoltage')), 380);
  assert.equal(pv(field(d, 'EVSEPresentCurrent')), 20);
  assert.equal(field(d, 'DC_EVSEStatus.EVSEStatusCode'), 'EVSE_Ready');
  assert.equal(field(d, 'ResponseCode'), 'OK');
});

test('real CurrentDemandRes: multiplier and limits', async () => {
  const d = decodeExi(await wasm(), '809a020eed512af7b872fd90e0004080000193d00804988d20000193a01c064900302128270040');
  assert.equal(pv(field(d, 'EVSEPresentCurrent')), 135.08);
  assert.equal(fmtPv(field(d, 'EVSEPresentVoltage'), unitOf('EVSEPresentVoltage')), '372 V');
  assert.equal(fmtPv(field(d, 'EVSEMaximumPowerLimit'), unitOf('EVSEMaximumPowerLimit')), '200 kW');
});

test('real PreCharge pair: EV asks 386 V, EVSE reports 0 V', async () => {
  const e = await wasm();
  const req = decodeExi(e, '809a0221a4ac5790233c7c1151400b80814250780c0c0000');
  const res = decodeExi(e, '809a0221a4ac5790233c7c1160004080000182800000');
  assert.equal(req.name, 'PreChargeReq');
  assert.equal(pv(field(req, 'EVTargetVoltage')), 386);
  assert.equal(field(req, 'DC_EVStatus.EVRESSSOC'), 46);
  assert.equal(res.name, 'PreChargeRes');
  assert.equal(pv(field(res, 'EVSEPresentVoltage')), 0);
});

test('supportedAppProtocol and junk', async () => {
  const e = await wasm();
  const r = decodeExi(e, '8000dbab9371d3234b71d1b981899189d191818991d26b9b3a232b30020000040040', 'supportedAppProtocolReq');
  assert.equal((field(r, 'AppProtocol') as { ProtocolNamespace: string }[])[0].ProtocolNamespace, 'urn:din:70121:2012:MsgDef');
  assert.equal(field(decodeExi(e, '80400040', 'supportedAppProtocolRes'), 'ResponseCode'), 'OK_SuccessfulNegotiation');
  assert.ok(decodeExi(e, '809aff').error !== undefined || decodeExi(e, '809aff').name === 'other');
});
