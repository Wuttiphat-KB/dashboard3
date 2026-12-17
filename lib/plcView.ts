/**
 * PLC payload (Phoenix PLCParameter.py shape, or Vector mapped to it by server/modules/vector.ts)
 * → the `plcData` object of /api/dashboard/[id]. Pure — used by the API route AND by the station
 * page for live WebSocket 'plc' messages (lib/hooks/dataCache.ts), so both show the same thing.
 *
 * `plcStale` = 'Offline' / a NO_DATA label when the payload is not live (then values are blank),
 * null when it is live.
 */
import { NO_DATA } from './noDataLabels';
import { firstTimeoutBit } from './v2gSession';

/** A status string from the PLC payload, or NO_DATA.notReported when the key is missing. */
const devStatus = (p: Record<string, unknown>, key: string): string =>
  p[key] != null ? String(p[key]) : NO_DATA.notReported;

/** PLC values arrive as strings ("360.6") and sometimes null / "var not found" → 0. */
const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').trim());
  return Number.isFinite(n) ? n : 0;
};

/* eslint-disable @typescript-eslint/no-explicit-any -- payload keys are dynamic */
const optNum = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function buildPlcView(lastPlc: any, plcStale: string | null) {
  const p = plcStale ? {} : lastPlc;
  // Emergency stop. Vector: emergencyActive (estop pressed or loop broken, server/modules/vector.ts).
  // Phoenix: bit 32 "EMERGENCY STOP" of the Fault_Alarm_OCPP bit string that the Pi5 sends as
  // faultAlarmOcppN (string index = bit number, as Auto_reset_plc.py reads it).
  // null = unknown: not live, or the string is too short (a failed PLC read sends "0").
  const pr = p as Record<string, unknown>;
  const estopBit = (h: number): boolean | null => {
    const bits = String(pr[`faultAlarmOcpp${h}`] ?? '').trim();
    return bits.length > 32 ? bits[32] === '1' : null;
  };
  let emergencyStop: boolean | null = null;
  let emergencyHeads: number[] = [];
  if (!plcStale) {
    if (typeof pr.emergencyActive === 'boolean') {
      emergencyStop = pr.emergencyActive;
    } else {
      const bits = [estopBit(1), estopBit(2)];
      if (bits.some(b => b !== null)) {
        emergencyHeads = bits.flatMap((b, i) => (b ? [i + 1] : []));
        emergencyStop = emergencyHeads.length > 0;
      }
    }
  }
  return {
    emergencyStop,
    emergencyHeads,
    live: !plcStale,
    head1: {
      head: 1,
      chargeState:     plcStale ?? String(p['chargeState1'] ?? p['H1 chargeState'] ?? NO_DATA.noStateField),
      soc:             Number(p['SOC1'] ?? p['H1 SOC'] ?? 0),
      powerKw:         Number(p['powerKw1'] ?? p['H1 powerKw'] ?? 0),
      presentVoltage:  Number(p['presentVoltage1'] ?? 0),
      presentCurrent:  Number(p['presentCurrent1'] ?? 0),
      targetVoltage:   Number(p['targetVoltage1'] ?? 0),
      targetCurrent:   Number(p['targetCurrent1'] ?? 0),
      maxPower:        Number(p['maxPower1'] ?? 0),
      // Keys as PLCParameter.py (Pi5) sends them; Vector cabinets send none of these → 0.
      maxVoltage:        num(p['maxVoltage1']),
      maxCurrent:        num(p['maxCurrent1']),
      powerLimit:        num(p['powerLimit1']),   // GV.Powerout
      dynamicMaxCurrent: num(p['dynamicMaxCurrent1']),
      measuredVoltage:   num(p['measuredVoltage1']),
      measuredCurrent:   num(p['measuredCurrent1']),
      iRessState:        num(p['iRessState1']),
      cpStatus:          num(p['CPStatus1'] ?? p['icp1']),
      icp:               num(p['icp1']),
      usl:               num(p['usl1']),
      insulationFault:   num(p['insulationFault1']),
      warningInsulation: num(p['warningInsulation1']),
      // V2G state is usl1 (usiLinkStateCcs, 1–15); this is the stage that timed out, if any.
      sessionFaultBit:   plcStale ? null : firstTimeoutBit(pr['faultAlarmOcpp1']),
      temp1Head:       Number(p['temp1Head1'] ?? 0),
      temp2Head:       Number(p['temp2Head1'] ?? 0),
      tempPowerModule: Number(p['tempPowerModule1'] ?? 0),
      fanStatus:       Number(p['fanStatus1'] ?? 0),
      headError:       Number(p['head1Error'] ?? p['H1 Error'] ?? 0),
      errorMessage:    String(p['errorMessage1'] ?? ''),
      activeMld:       Number(p['activeMld1'] ?? 0),
    },
    head2: {
      head: 2,
      chargeState:     plcStale ?? String(p['chargeState2'] ?? p['H2 chargeState'] ?? NO_DATA.noStateField),
      soc:             Number(p['SOC2'] ?? p['H2 SOC'] ?? 0),
      powerKw:         Number(p['powerKw2'] ?? p['H2 powerKw'] ?? 0),
      presentVoltage:  Number(p['presentVoltage2'] ?? 0),
      presentCurrent:  Number(p['presentCurrent2'] ?? 0),
      targetVoltage:   Number(p['targetVoltage2'] ?? 0),
      targetCurrent:   Number(p['targetCurrent2'] ?? 0),
      maxPower:        Number(p['maxPower2'] ?? 0),
      // Keys as PLCParameter.py (Pi5) sends them; Vector cabinets send none of these → 0.
      maxVoltage:        num(p['maxVoltage2']),
      maxCurrent:        num(p['maxCurrent2']),
      powerLimit:        num(p['powerLimit2']),   // GV.Powerout
      dynamicMaxCurrent: num(p['dynamicMaxCurrent2']),
      measuredVoltage:   num(p['measuredVoltage2']),
      measuredCurrent:   num(p['measuredCurrent2']),
      iRessState:        num(p['iRessState2']),
      cpStatus:          num(p['CPStatus2'] ?? p['icp2']),
      icp:               num(p['icp2']),
      usl:               num(p['usl2']),
      insulationFault:   num(p['insulationFault2']),
      warningInsulation: num(p['warningInsulation2']),
      // V2G state is usl2 (usiLinkStateCcs, 1–15); this is the stage that timed out, if any.
      sessionFaultBit:   plcStale ? null : firstTimeoutBit(pr['faultAlarmOcpp2']),
      temp1Head:       Number(p['temp1Head2'] ?? 0),
      temp2Head:       Number(p['temp2Head2'] ?? 0),
      tempPowerModule: Number(p['tempPowerModule2'] ?? 0),
      fanStatus:       Number(p['fanStatus2'] ?? 0),
      headError:       Number(p['head2Error'] ?? p['H2 Error'] ?? 0),
      errorMessage:    String(p['errorMessage2'] ?? ''),
      activeMld:       Number(p['activeMld2'] ?? 0),
    },
    // HMI / PLC statuses for the PLC tab — same payload keys as /api/fleet's
    // deviceStatus. Not live → the reason; key missing → "not reported".
    hmiStatus:  plcStale ?? devStatus(p, 'HMI_status'),
    plc1Status: plcStale ?? devStatus(p, 'PLC1_status'),
    plc2Status: plcStale ?? devStatus(p, 'PLC2_status'),
    lem1Status: plcStale ?? devStatus(p, 'LEM1_status'),
    lem2Status: plcStale ?? devStatus(p, 'LEM2_status'),
    // BME280 in the cabinet + Pi5 CPU (PLCParameter.py); 0 when not sent.
    ambientTemp:     num(p['ambientTemp']),
    ambientHum:      num(p['ambientHum']),
    ambientPressure: num(p['ambientPressure']),
    pi5Temp:         num(p['pi5_temp']),
    // Vector only (Monitor `ts` / `stale_s`): cabinet → backend ms (null = cabinet clock not synced)
    // and the age in s of the newest vSECC value per head. Missing for Phoenix.
    cabinetLagMs: optNum(pr['cabinetLagMs']),
    vseccStale:   [optNum(pr['vseccStale1']), optNum(pr['vseccStale2'])] as [number | null, number | null],
    timestamp: lastPlc?.timestamp || '',
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
