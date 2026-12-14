/**
 * V2G (DIN 70121 / ISO 15118-2) communication state of a head — the 15 states the
 * Phoenix PLC reports as `usiLinkStateCcs` (Pi5 payload key uslN; table from the
 * user, 2026-12-11). 0 / anything else = not in a V2G session.
 * Pure helpers: used by the dashboard API, the PLC tab and the Vector handler.
 */

export interface V2gState { n: number; name: string; short: string; th: string }

export const V2G_STATES: V2gState[] = [
  { n: 1,  name: 'SLAC',                     short: 'SLAC', th: 'จับคู่การสื่อสาร PLC ระหว่าง EV กับ EVSE' },
  { n: 2,  name: 'SDP',                      short: 'SDP', th: 'ค้นหา IPv6 Address และ Port ของ SECC' },
  { n: 3,  name: 'TCP Connection',           short: 'TCP', th: 'สร้างการเชื่อมต่อ TCP' },
  { n: 4,  name: 'SupportedAppProtocol',     short: 'SupportedApp Protocol', th: 'ตกลงเลือกมาตรฐานการสื่อสาร' },
  { n: 5,  name: 'SessionSetup',             short: 'Session Setup', th: 'สร้าง Session ID' },
  { n: 6,  name: 'ServiceDiscovery',         short: 'Service Discovery', th: 'ตรวจสอบบริการที่ตู้ชาร์จรองรับ' },
  { n: 7,  name: 'ServicePaymentSelection',  short: 'Payment Selection', th: 'เลือกบริการและวิธีการยืนยันสิทธิ์' },
  { n: 8,  name: 'ContractAuthentication',   short: 'Contract Auth', th: 'ตรวจสอบสิทธิ์การชาร์จ' },
  { n: 9,  name: 'ChargeParameterDiscovery', short: 'Charge Parameter', th: 'แลกเปลี่ยนข้อจำกัดแรงดัน กระแส และกำลัง' },
  { n: 10, name: 'CableCheck',               short: 'Cable Check', th: 'ตรวจสอบความต้านทานฉนวน' },
  { n: 11, name: 'PreCharge',                short: 'Pre Charge', th: 'ปรับแรงดันให้ใกล้เคียงกับแบตเตอรี่รถ' },
  { n: 12, name: 'PowerDelivery',            short: 'Power Delivery', th: 'อนุญาตให้เริ่มจ่ายพลังงาน' },
  { n: 13, name: 'CurrentDemand',            short: 'Current Demand', th: 'จ่ายกระแสตามที่รถร้องขอภายใต้ข้อจำกัดของระบบ' },
  { n: 14, name: 'WeldingDetection',         short: 'Welding Detection', th: 'ตรวจสอบการเชื่อมติดของ Contactor ฝั่งรถ หากรถร้องขอ' },
  { n: 15, name: 'SessionStop',              short: 'Session Stop', th: 'สิ้นสุดการสื่อสาร V2G' },
];

/** Groups shown above the dots in the stepper. */
export const V2G_GROUPS: { label: string; states: number[] }[] = [
  { label: 'Link',    states: [1, 2, 3] },
  { label: 'Setup',   states: [4, 5] },
  { label: 'Auth',    states: [6, 7, 8] },
  { label: 'Params',  states: [9] },
  { label: 'Cable',   states: [10] },
  { label: 'PreChg',  states: [11] },
  { label: 'Charge',  states: [12, 13] },
  { label: 'Stop',    states: [14, 15] },
];

export function v2gState(n: number): V2gState | null {
  return V2G_STATES.find(s => s.n === n) ?? null;
}

/**
 * Fault_Alarm_OCPP timeout bits 0–9 (Auto_reset_plc.py FAULT_MAP) → the state that timed out.
 * 0 SDP · 1 SupportedAppProtocol · 2 SessionSetup · 3 ServiceDiscovery · 4 ServicePaymentSelection ·
 * 5 ContractAuthentication · 6 ChargeParameterDiscovery · 7 CableCheck · 8 PreCharge · 9 PowerDelivery
 */
export const TIMEOUT_BIT_STATE: Record<number, number> = { 0: 2, 1: 4, 2: 5, 3: 6, 4: 7, 5: 8, 6: 9, 7: 10, 8: 11, 9: 12 };

/** First timeout bit (0–9) set in a Fault_Alarm_OCPP bit string (index = bit), or null. */
export function firstTimeoutBit(bits: unknown): number | null {
  const s = String(bits ?? '').trim();
  if (s.length < 10) return null;           // a failed PLC read sends "0"
  for (let i = 0; i <= 9; i++) if (s[i] === '1') return i;
  return null;
}

const NAME_TO_STATE: [string, number][] = [
  ['slac', 1], ['sdp', 2], ['tcp', 3], ['supportedappprotocol', 4], ['sessionsetup', 5],
  ['servicediscovery', 6], ['servicepaymentselection', 7], ['paymentserviceselection', 7],
  ['contractauthentication', 8], ['authorization', 8], ['chargeparameterdiscovery', 9],
  ['cablecheck', 10], ['precharge', 11], ['powerdelivery', 12], ['currentdemand', 13],
  ['weldingdetection', 14], ['sessionstop', 15],
];

/** Vector `connectors[n].session_state` ("CurrentDemand", …) → 1–15, 0 when idle / unknown. */
export function v2gStateFromName(name: unknown): number {
  const k = String(name ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (!k) return 0;
  const hit = NAME_TO_STATE.find(([key]) => k.startsWith(key));
  return hit ? hit[1] : 0;
}
