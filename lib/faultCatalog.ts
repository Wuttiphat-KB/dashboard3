/**
 * Fault bits of the PLC variable `@GV.Fault_Alarm_OCPP`: one row per bit, with a meaning for every bit.
 * Same content as the "สรุปสั้น" sheet of Fault_codes_summary.xlsx (both generated from one table).
 * `source` says how far the meaning can be trusted:
 *   charx    — Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4, page 8
 *   library  — matches an input / error code of Phoenix's eMobCHARGE library (manual V3001)
 *   name     — matched by name to a standard / document step (DIN SPEC 70121, IEC 61851, …)
 *   inferred — inferred from bit order, not confirmed (bit 19)
 *   team     — meaning given by the team (10 Dec 2026), no document yet
 * `refs` lists the documents (tooltip). `name` equals DISPLAY_NAMES in lib/legacyFaults.ts; `code` is
 * the EDS vendorErrorCode CP.py sends.
 */

export const FAULT_DOC = 'CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4';

export type FaultSource = 'charx' | 'library' | 'name' | 'inferred' | 'team';

export interface FaultCatalogEntry {
  bit: number;
  name: string;
  code: string | null;
  group: string;
  meaning: string;
  source: FaultSource;
  /** Short line under the meaning, e.g. "CHARX Status 1 bit 3", "eMobCHARGE", "ทีมระบุ". */
  sourceLabel: string;
  /** Documents behind the meaning (tooltip). */
  refs: string;
}

export const FAULT_CATALOG: FaultCatalogEntry[] = [
  { bit: 0, name: "DISCOVERY PROTOCOL (SDP) TIMEOUT", code: "EDS_0001", group: "รถกับตู้คุยกันไม่ผ่าน", meaning: "หมดเวลาในขั้น SDP: รถส่ง SECCDiscoveryReq กระจายซ้ำเพื่อหาตู้และแลก IP address จนกว่าตู้จะตอบ", source: "name", sourceLabel: "เทียบจากชื่อ", refs: "ที่มา: MiniV2G (arXiv 2101.11720) · eMobCHARGE V3001 manual" },
  { bit: 1, name: "SUPPORTED APP PROTOCOL (SAP) TIMEOUT", code: "EDS_0002", group: "รถกับตู้คุยกันไม่ผ่าน", meaning: "หมดเวลาในขั้น supportedAppProtocol: รถกับตู้ตกลงเวอร์ชัน protocol (DIN / ISO)", source: "name", sourceLabel: "เทียบจากชื่อ", refs: "ที่มา: Typhoon HIL: DIN 70121 Protocol" },
  { bit: 2, name: "SESSION SETUP TIMEOUT", code: "EDS_0003", group: "รถกับตู้คุยกันไม่ผ่าน", meaning: "หมดเวลาในขั้น SessionSetup: ตู้กำหนดเลข session ให้การสื่อสาร", source: "name", sourceLabel: "เทียบจากชื่อ", refs: "ที่มา: Typhoon HIL: DIN 70121 Protocol · eMobCHARGE help (PC Worx) (state 4)" },
  { bit: 3, name: "SERVICE DISCOVERY TIMEOUT", code: "EDS_0004", group: "รถกับตู้คุยกันไม่ผ่าน", meaning: "หมดเวลาในขั้น ServiceDiscovery: รถถามว่าตู้มีบริการอะไร", source: "name", sourceLabel: "เทียบจากชื่อ", refs: "ที่มา: Typhoon HIL: DIN 70121 Protocol · eMobCHARGE help (PC Worx) (state 6)" },
  { bit: 4, name: "SERVICE PAYMENT SELECTION TIMEOUT", code: "EDS_0005", group: "รถกับตู้คุยกันไม่ผ่าน", meaning: "หมดเวลาในขั้น ServicePaymentSelection: รถส่งวิธีชำระเงิน (DIN ใช้ได้แค่ ExternalPayment)", source: "name", sourceLabel: "เทียบจากชื่อ", refs: "ที่มา: Typhoon HIL: DIN 70121 Protocol · eMobCHARGE help (PC Worx) (state 9)" },
  { bit: 5, name: "CONTRACT AUTHENTICATION TIMEOUT", code: "EDS_0006", group: "รถกับตู้คุยกันไม่ผ่าน", meaning: "หมดเวลาในขั้น ContractAuthentication: รอยืนยันสิทธิ์ · CharIN: ไม่เสร็จใน 150 วินาที การสื่อสารหยุด", source: "name", sourceLabel: "เทียบจากชื่อ", refs: "ที่มา: Typhoon HIL: DIN 70121 Protocol · CharIN DC CCS 1.0 Guideline v1.6 · eMobCHARGE help (PC Worx) (state 10)" },
  { bit: 6, name: "CHARGE PARAMETER DISCOVERY TIMEOUT", code: "EDS_0007", group: "รถกับตู้คุยกันไม่ผ่าน", meaning: "หมดเวลาในขั้น ChargeParameterDiscovery: รถส่งความต้องการพลังงาน ตู้ตอบขีดจำกัดกำลัง", source: "name", sourceLabel: "เทียบจากชื่อ", refs: "ที่มา: Typhoon HIL: DIN 70121 Protocol · eMobCHARGE help (PC Worx) (state 14)" },
  { bit: 7, name: "CABLE CHECK TIMEOUT", code: "EDS_0008", group: "รถกับตู้คุยกันไม่ผ่าน", meaning: "หมดเวลาในขั้น CableCheck: ตู้เร่งแรงดันแล้วตรวจฉนวนก่อนจ่ายไฟ · DIN SPEC 70121: ไม่เกิน 40 วินาที · eMobCHARGE ตรวจฉนวน 8 วินาที", source: "name", sourceLabel: "เทียบจากชื่อ", refs: "ที่มา: ChargeX Timeouts Best Practices · eMobCHARGE V3001 manual · eMobCHARGE help (PC Worx) (state 16)" },
  { bit: 8, name: "PRE CHARGE TIMEOUT", code: "EDS_0009", group: "รถกับตู้คุยกันไม่ผ่าน", meaning: "หมดเวลาในขั้น PreCharge: ตู้ปรับแรงดันให้เท่าแบตรถก่อนรถปิดคอนแทคเตอร์ · ไม่เกิน 7 วินาที", source: "name", sourceLabel: "เทียบจากชื่อ", refs: "ที่มา: ChargeX Timeouts Best Practices · eMobCHARGE V3001 manual · eMobCHARGE help (PC Worx) (state 17)" },
  { bit: 9, name: "POWER DELIVERY TIMEOUT", code: "EDS_0010", group: "รถกับตู้คุยกันไม่ผ่าน", meaning: "หมดเวลาในขั้น PowerDelivery: รถขอให้ตู้เริ่ม (หรือหยุด) จ่ายไฟ", source: "name", sourceLabel: "เทียบจากชื่อ", refs: "ที่มา: Typhoon HIL: DIN 70121 Protocol · eMobCHARGE help (PC Worx) (state 18)" },
  { bit: 10, name: "INSULATION FAULT", code: "EDS_0011", group: "ความปลอดภัย / ฉนวน", meaning: "IMD ตรวจพบฉนวนรั่ว: ตอน Cable Check (error 16#0006 หยุดแบบ error) หรือระหว่างจ่ายไฟ (16#E005 หยุดฉุกเฉิน ต้องรีเซ็ต)", source: "library", sourceLabel: "eMobCHARGE", refs: "ที่มา: eMobCHARGE V3001 manual" },
  { bit: 11, name: "CAN COMMUNICATION ERROR", code: null, group: "Power module", meaning: "CAN ระหว่าง controller กับ power module ผิดปกติ → module แจ้ง alarm และ LED เหลือง", source: "name", sourceLabel: "เทียบจากชื่อ", refs: "ที่มา: CHARX PS-M2 datasheet 110335_en_00" },
  { bit: 12, name: "ALL PMU NOT READY", code: "EDS_0016", group: "Power module", meaning: "power unit ไม่พร้อมระหว่างชาร์จ (input IN_LX_PowerUnitsReady = FALSE → error 16#0009 หยุดแบบ error)", source: "library", sourceLabel: "eMobCHARGE", refs: "ที่มา: eMobCHARGE V3001 manual" },
  { bit: 13, name: "NO. ACTIVE POWER MODULE", code: "EDS_0018", group: "Power module", meaning: "power module ไม่ทำงาน", source: "team", sourceLabel: "ทีมระบุ", refs: "ทีมระบุความหมาย 10 ธ.ค. 2569 — ยังไม่มีเอกสาร" },
  { bit: 14, name: "PROTOCOL ERROR", code: "EDS_0017", group: "Power module", meaning: "power module ไม่พร้อม", source: "team", sourceLabel: "ทีมระบุ", refs: "ทีมระบุความหมาย 10 ธ.ค. 2569 — ยังไม่มีเอกสาร" },
  { bit: 15, name: "OUTPUT SHORT CIRCUIT", code: "EDS_0017", group: "Power module", meaning: "Output short circuit: Vo < 25 V และ Io > 10% นาน 2 วินาที · module OFF · LED แดง", source: "charx", sourceLabel: "CHARX Status 0 bit 0", refs: "ที่มา: Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4 · Status 0 bit 0" },
  { bit: 16, name: "INTERNAL COMMUNICATION LOSS", code: "EDS_0017", group: "Power module", meaning: "Internal communication interruption: PFC กับ DC สื่อสารกันไม่ได้ · module OFF · LED เหลือง (แดงถ้าเกิน 2 นาที)", source: "charx", sourceLabel: "CHARX Status 0 bit 2", refs: "ที่มา: Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4 · Status 0 bit 2" },
  { bit: 17, name: "PFC CIRCUIT ABNORMAL", code: "EDS_0017", group: "Power module", meaning: "PFC circuit abnormal: Vbus เกิน/ต่ำ หรือ Vin เกิน/ต่ำ หรือร้อนเกิน · module OFF · LED เหลือง", source: "charx", sourceLabel: "CHARX Status 0 bit 3", refs: "ที่มา: Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4 · Status 0 bit 3" },
  { bit: 18, name: "DISCHARGE ABNORMAL", code: "EDS_0017", group: "Power module", meaning: "Discharge abnormal: Vo > 50 V หลังสั่ง OFF 2 วินาที · module ON · LED เหลือง", source: "charx", sourceLabel: "CHARX Status 0 bit 5", refs: "ที่มา: Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4 · Status 0 bit 5" },
  { bit: 19, name: "POWER MODULE ERROR", code: "EDS_0017", group: "Power module", meaning: "(ยังไม่ยืนยัน) อาจเป็น Module error ของ power module (Status 1 bit 1) — อนุมานจากลำดับบิต", source: "inferred", sourceLabel: "อนุมาน · ยังไม่ยืนยัน", refs: "ที่มา: CHARX PS-M2 GCP Protocol V1.10 §3.4 (อนุมานจากลำดับบิต)" },
  { bit: 20, name: "MODULE PROTECTION", code: "EDS_0017", group: "Power module", meaning: "Module protection: input undervoltage หรือ input overvoltage หรือ overtemperature · module OFF · LED เหลือง", source: "charx", sourceLabel: "CHARX Status 1 bit 2", refs: "ที่มา: Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4 · Status 1 bit 2" },
  { bit: 21, name: "POWER MODULE FAN ERROR", code: "EDS_0017", group: "Power module", meaning: "Fan error: มีสัญญาณ fan error · module OFF · LED แดงกะพริบ", source: "charx", sourceLabel: "CHARX Status 1 bit 3", refs: "ที่มา: Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4 · Status 1 bit 3" },
  { bit: 22, name: "PMU OVER TEMPERATURE", code: "EDS_0019", group: "Power module", meaning: "Temperature threshold exceeded: อุณหภูมิแวดล้อม > 80°C หรือ PCB > 100°C (ค่าอ้างอิง) · module OFF · LED เหลือง", source: "charx", sourceLabel: "CHARX Status 1 bit 4", refs: "ที่มา: Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4 · Status 1 bit 4" },
  { bit: 23, name: "PMU OUTPUT OVER VOLTAGE", code: "EDS_0020", group: "Power module", meaning: "Overvoltage at the output: Vo เกินจุด overvoltage · module OFF · LED เหลือง", source: "charx", sourceLabel: "CHARX Status 1 bit 5", refs: "ที่มา: Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4 · Status 1 bit 5" },
  { bit: 24, name: "CAN ERROR", code: "EDS_0017", group: "Power module", meaning: "CAN command interruption: ไม่มีสัญญาณ CAN จาก charging controller 10 วินาที · module OFF · LED เหลืองกะพริบ", source: "charx", sourceLabel: "CHARX Status 1 bit 7", refs: "ที่มา: Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4 · Status 1 bit 7" },
  { bit: 25, name: "DUPLICATE MODULE ID", code: "EDS_0017", group: "Power module", meaning: "Module ID repetition: barcode หรือ address ซ้ำ · module OFF · LED แดง", source: "charx", sourceLabel: "CHARX Status 2 bit 1", refs: "ที่มา: Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4 · Status 2 bit 1" },
  { bit: 26, name: "LOAD DISTRIBUTION", code: "EDS_0017", group: "Power module", meaning: "Load sharing: Iavg ของระบบ > 20% แต่ I0 < 2% · module ON · LED แดง", source: "charx", sourceLabel: "CHARX Status 2 bit 2", refs: "ที่มา: Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4 · Status 2 bit 2" },
  { bit: 27, name: "PMU INPUT PHASE LOST", code: "EDS_0021", group: "Power module", meaning: "Input phase lost: ไฟเข้าหาย 1 เฟส · module OFF · LED เหลือง", source: "charx", sourceLabel: "CHARX Status 2 bit 3", refs: "ที่มา: Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4 · Status 2 bit 3" },
  { bit: 28, name: "INPUT ASYMMETRIC", code: null, group: "Power module", meaning: "Input asymmetry: เอกสารไม่ระบุเงื่อนไข", source: "charx", sourceLabel: "CHARX Status 2 bit 4", refs: "ที่มา: Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4 · Status 2 bit 4" },
  { bit: 29, name: "PMU INPUT UNDER VOLTAGE", code: "EDS_0022", group: "Power module", meaning: "Undervoltage at the input: Vin < 255 V (กลับปกติเมื่อ > 275 V) · module OFF · LED เหลือง", source: "charx", sourceLabel: "CHARX Status 2 bit 5", refs: "ที่มา: Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4 · Status 2 bit 5" },
  { bit: 30, name: "PFC CIRCUIT DISABLED", code: "EDS_0017", group: "Power module", meaning: "PFC circuit is OFF: วงจร PFC ปิด · module OFF", source: "charx", sourceLabel: "CHARX Status 2 bit 7", refs: "ที่มา: Phoenix Contact CHARX PS-M2 CAN bus GCP Protocol V1.10 (109960_en_01) §3.4 · Status 2 bit 7" },
  { bit: 31, name: "USER ERROR SHUTDOWN", code: null, group: "PLC / ขั้นเตรียมการ", meaning: "โปรแกรม PLC สั่งหยุดแบบ error เอง (input IN_LX_ErrorShutdown → error 16#0001) · รีเซ็ตเองเมื่อถอดหัว", source: "library", sourceLabel: "eMobCHARGE", refs: "ที่มา: eMobCHARGE V3001 manual" },
  { bit: 32, name: "EMERGENCY STOP ACTIVIVE", code: null, group: "ความปลอดภัย / ฉนวน", meaning: "สั่งหยุดฉุกเฉินจากปุ่มฉุกเฉินของตู้ (input IN_LX_EmergencyShutdown → error 16#E001) · ต้องรีเซ็ต", source: "library", sourceLabel: "eMobCHARGE", refs: "ที่มา: eMobCHARGE V3001 manual · ปุ่มฉุกเฉิน @GV.Emergency_stop" },
  { bit: 33, name: "IMD NOT ACTIVE", code: "EDS_0012", group: "ความปลอดภัย / ฉนวน", meaning: "อุปกรณ์ตรวจฉนวน (IMD) ไม่ทำงาน · IEC 61851-23 กำหนดให้ตู้ต้องเฝ้าดูฉนวนตลอดการจ่ายไฟ", source: "name", sourceLabel: "เทียบจากชื่อ", refs: "ที่มา: IEC 61851-23:2023 · IEC 61557-18" },
  { bit: 34, name: "NO ISOLATION FAULT", code: null, group: "ความปลอดภัย / ฉนวน", meaning: "สัญญาณ digital จาก IMD (input IN_LX_NoIsolationFault; FALSE = IMD แจ้งเตือน)", source: "library", sourceLabel: "eMobCHARGE", refs: "ที่มา: eMobCHARGE V3001 manual" },
  { bit: 35, name: "PLC ERROR", code: "EDS_0023", group: "PLC / ขั้นเตรียมการ", meaning: "error ทั่วไปของ PLC", source: "team", sourceLabel: "ทีมระบุ", refs: "ทีมระบุความหมาย 10 ธ.ค. 2569 — ยังไม่มีเอกสาร" },
  { bit: 36, name: "STUCK IN INITIALIZATION STATE", code: "EDS_0023", group: "PLC / ขั้นเตรียมการ", meaning: "ค้างขั้นเตรียมการ ยังไม่เริ่มคุยกับรถ", source: "team", sourceLabel: "ทีมระบุ", refs: "ทีมระบุความหมาย 10 ธ.ค. 2569 — ยังไม่มีเอกสาร" },
  { bit: 37, name: "STUCK IN INITIALIZATION SECC OK", code: "EDS_0023", group: "PLC / ขั้นเตรียมการ", meaning: "โมดูลสื่อสาร (SECC) พร้อมแล้ว แต่ session ไม่ไปต่อ", source: "team", sourceLabel: "ทีมระบุ", refs: "ทีมระบุความหมาย 10 ธ.ค. 2569 — ยังไม่มีเอกสาร" },
  { bit: 38, name: "STUCK IN INITIALIZATION CONTRACT", code: "EDS_0023", group: "PLC / ขั้นเตรียมการ", meaning: "ค้างขั้นยืนยันสิทธิ์", source: "team", sourceLabel: "ทีมระบุ", refs: "ทีมระบุความหมาย 10 ธ.ค. 2569 — ยังไม่มีเอกสาร" },
  { bit: 39, name: "CP SHORT", code: "EDS_0014", group: "สาย CP / หัวชาร์จ", meaning: "CP อยู่สถานะ E (0 V) = สาย CP ช็อตลง PE → หยุดจ่ายไฟ", source: "name", sourceLabel: "เทียบจากชื่อ", refs: "ที่มา: IEC 61851-1 Annex A · CharIN CCS Design Guide V7 · eMobCHARGE help (PC Worx) (CpState 9)" },
  { bit: 40, name: "CP LOSS", code: "EDS_0015", group: "สาย CP / หัวชาร์จ", meaning: "สัญญาณ CP หาย (CP lost) → หยุดจ่ายไฟ", source: "name", sourceLabel: "เทียบจากชื่อ", refs: "ที่มา: CharIN CCS Design Guide V7 · eMobCHARGE help (PC Worx)" },
  { bit: 41, name: "EV CAN CURRENT RANGE", code: null, group: "สาย CP / หัวชาร์จ", meaning: "รถขอกระแสสูงเกินเกณฑ์", source: "team", sourceLabel: "ทีมระบุ", refs: "ทีมระบุความหมาย 10 ธ.ค. 2569 — ยังไม่มีเอกสาร" },
  { bit: 42, name: "PE LOSS", code: "EDS_0013", group: "ความปลอดภัย / ฉนวน", meaning: "ตรวจความต่อเนื่องของสายดิน PE ไม่ผ่าน (อาจเป็น error 16#E006 Continuity check failed, หยุดฉุกเฉิน)", source: "name", sourceLabel: "เทียบจากชื่อ", refs: "ที่มา: eMobCHARGE V3001 manual · IEC 61851-23:2023" },
  { bit: 43, name: "CONNECTOR HIGH TEMP +", code: "EDS_0024", group: "สาย CP / หัวชาร์จ", meaning: "ขั้ว DC+ ของหัวชาร์จร้อน (Pt1000): error 16#0003 > 90 °C นานเกิน 8 วินาที, 16#0004 > 95 °C นานเกิน 1 วินาที, 16#0002 ค่าเซนเซอร์ผิดปกติ", source: "library", sourceLabel: "eMobCHARGE", refs: "ที่มา: eMobCHARGE V3001 manual · Phoenix CHARX connect cable datasheet" },
  { bit: 44, name: "CONNECTOR HIGH TEMP -", code: "EDS_0025", group: "สาย CP / หัวชาร์จ", meaning: "ขั้ว DC− ของหัวชาร์จร้อน (Pt1000): error เดียวกับบิต 43 (16#0002–0004)", source: "library", sourceLabel: "eMobCHARGE", refs: "ที่มา: eMobCHARGE V3001 manual · Phoenix CHARX connect cable datasheet" },
];

export interface FaultInfo {
  /** "21", or several when the source cannot tell which: "14 / 19", "14–21, 24–26, 30". */
  bit: string;
  group: string;
  /** null when one code / old name covers several bits (see note). */
  meaning: string | null;
  source: FaultSource | null;
  sourceLabel: string | null;
  refs: string | null;
  /** Set when one code / old name covers several bits, so no single meaning applies. */
  note?: string;
}

const norm = (t: string) => t.trim().replace(/\s+/g, ' ').toUpperCase();
const BY_NAME = new Map(FAULT_CATALOG.map(e => [norm(e.name), e]));
const BY_CODE = new Map<string, FaultCatalogEntry[]>();
for (const e of FAULT_CATALOG) {
  if (!e.code) continue;
  BY_CODE.set(e.code, [...(BY_CODE.get(e.code) ?? []), e]);
}

/** Bit list as text: [14,15,16,17,18,19,20,21,24,25,26,30] → "14–21, 24–26, 30". */
export function bitRanges(bits: number[]): string {
  const s = [...bits].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < s.length; ) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    out.push(j - i >= 2 ? `${s[i]}–${s[j]}` : s.slice(i, j + 1).join(', '));
    i = j + 1;
  }
  return out.join(', ');
}

const one = (e: FaultCatalogEntry): FaultInfo => ({
  bit: String(e.bit), group: e.group, meaning: e.meaning, source: e.source, sourceLabel: e.sourceLabel, refs: e.refs,
});
const several = (bit: string, group: string, note: string): FaultInfo => ({
  bit, group, meaning: null, source: null, sourceLabel: null, refs: null, note,
});

/**
 * Fault name (dashboard name, as the legacy source gives it) and/or EDS code (new source) → bit and
 * meaning. null when the fault is not a known bit (e.g. Vector vendor codes).
 */
export function describeFault(name: string | null | undefined, codes?: (string | null | undefined)[] | null): FaultInfo | null {
  if (name) {
    const k = norm(name);
    const e = BY_NAME.get(k);
    if (e) return one(e);
    if (k.startsWith('POWER MODULE ERROR หรือ PROTOCOL ERROR')) {
      return several('14 / 19', 'Power module', 'ข้อความเก่าแยกบิต 14 กับ 19 ไม่ได้');
    }
  }
  for (const c of codes ?? []) {
    const list = c ? BY_CODE.get(c.trim().toUpperCase()) : undefined;
    if (!list) continue;
    if (list.length === 1) return one(list[0]);
    return several(bitRanges(list.map(e => e.bit)), list[0].group, `${c} รวมหลายบิต แยกไม่ได้ว่าเป็นบิตไหน`);
  }
  return null;
}

/** Same lookup from an episode label "NAME · CODE" (lib/faultSummary.ts faultLabel). */
export function describeLabel(label: string): FaultInfo | null {
  const [name, code] = label.split(' · ');
  return describeFault(name, [code]);
}

/** One line for the UI: the meaning, why there is none, or "—" for a fault that is not a PLC bit. */
export function meaningText(info: FaultInfo | null): string {
  if (!info) return '—';
  return info.meaning ?? info.note ?? '—';
}
