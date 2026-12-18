/*
 * DIN 70121 / SupportedAppProtocol EXI → JSON, for the dashboard (WebAssembly, no libc).
 * Decoding is done by EVerest libcbv2g (Apache-2.0). This file only turns the decoded structs into JSON.
 * Exports: v2g_in() → input buffer (64 KB), v2g_out() → output buffer, v2g_decode(len, kind) → JSON length or < 0.
 *   kind 0 = DIN 70121 V2G_Message, 1 = supportedAppProtocol (app handshake).
 * Physical values are written as {"v":Value,"m":Multiplier,"u":"V"}; the caller scales them (v × 10^m).
 */
#include <stdint.h>
#include <stddef.h>
#include "cbv2g/common/exi_bitstream.h"
#include "cbv2g/din/din_msgDefDecoder.h"
#include "cbv2g/app_handshake/appHand_Decoder.h"

#define OUT_SIZE (64 * 1024)
static uint8_t in_buf[65536];
static char out_buf[OUT_SIZE];
static int out_len;
static int overflow;
static struct din_exiDocument din_doc;
static struct appHand_exiDocument app_doc;

/* the compiler may emit calls to these */
void* memset(void* d, int c, size_t n) { uint8_t* p = d; while (n--) *p++ = (uint8_t)c; return d; }
void* memcpy(void* d, const void* s, size_t n) { uint8_t* a = d; const uint8_t* b = s; while (n--) *a++ = *b++; return d; }
void* memmove(void* d, const void* s, size_t n) {
    uint8_t* a = d; const uint8_t* b = s;
    if (a < b) { while (n--) *a++ = *b++; } else { a += n; b += n; while (n--) *--a = *--b; }
    return d;
}
int memcmp(const void* x, const void* y, size_t n) { const uint8_t* a = x; const uint8_t* b = y; for (; n; n--, a++, b++) if (*a != *b) return *a - *b; return 0; }

static void put(const char* s) { while (*s) { if (out_len < OUT_SIZE - 1) out_buf[out_len++] = *s; else overflow = 1; s++; } }
static void putc_(char c) { if (out_len < OUT_SIZE - 1) out_buf[out_len++] = c; else overflow = 1; }
static void put_int(int64_t v) {
    char t[24]; int n = 0; uint64_t u;
    if (v < 0) { putc_('-'); u = (uint64_t)(-(v + 1)) + 1; } else u = (uint64_t)v;
    do { t[n++] = (char)('0' + (u % 10)); u /= 10; } while (u);
    while (n) putc_(t[--n]);
}
static int first;
static void key(const char* k) { if (!first) putc_(','); first = 0; putc_('"'); put(k); put("\":"); }
static void open_obj(void) { putc_('{'); first = 1; }
static void close_obj(void) { putc_('}'); first = 0; }
static void kv_str(const char* k, const char* v) { key(k); putc_('"'); put(v); putc_('"'); }
static void kv_int(const char* k, int64_t v) { key(k); put_int(v); }
static void kv_bool(const char* k, int v) { key(k); put(v ? "true" : "false"); }
static void kv_hex(const char* k, const uint8_t* b, int n) {
    static const char h[] = "0123456789abcdef";
    key(k); putc_('"'); for (int i = 0; i < n; i++) { putc_(h[b[i] >> 4]); putc_(h[b[i] & 15]); } putc_('"');
}
static void kv_chars(const char* k, const char* c, int n) {
    key(k); putc_('"');
    for (int i = 0; i < n; i++) { char x = c[i]; if (x == '"' || x == '\\') putc_('\\'); if ((unsigned char)x >= 32) putc_(x); }
    putc_('"');
}

static const char* RC[] = { "OK", "OK_NewSessionEstablished", "OK_OldSessionJoined", "OK_CertificateExpiresSoon", "FAILED",
    "FAILED_SequenceError", "FAILED_ServiceIDInvalid", "FAILED_UnknownSession", "FAILED_ServiceSelectionInvalid",
    "FAILED_PaymentSelectionInvalid", "FAILED_CertificateExpired", "FAILED_SignatureError", "FAILED_NoCertificateAvailable",
    "FAILED_CertChainError", "FAILED_ChallengeInvalid", "FAILED_ContractCanceled", "FAILED_WrongChargeParameter",
    "FAILED_PowerDeliveryNotApplied", "FAILED_TariffSelectionInvalid", "FAILED_ChargingProfileInvalid",
    "FAILED_EVSEPresentVoltageToLow", "FAILED_MeteringSignatureNotValid", "FAILED_WrongEnergyTransferType" };
static const char* STATUS[] = { "EVSE_NotReady", "EVSE_Ready", "EVSE_Shutdown", "EVSE_UtilityInterruptEvent",
    "EVSE_IsolationMonitoringActive", "EVSE_EmergencyShutdown", "EVSE_Malfunction", "Reserved_8", "Reserved_9",
    "Reserved_A", "Reserved_B", "Reserved_C" };
static const char* ISO[] = { "Invalid", "Valid", "Warning", "Fault" };
static const char* PROC[] = { "Finished", "Ongoing" };
static const char* UNIT[] = { "h", "m", "s", "A", "Ah", "V", "VA", "W", "W_s", "Wh" };
static const char* EVERR[] = { "NO_ERROR", "FAILED_RESSTemperatureInhibit", "FAILED_EVShiftPosition",
    "FAILED_ChargerConnectorLockFault", "FAILED_EVRESSMalfunction", "FAILED_ChargingCurrentdifferential",
    "FAILED_ChargingVoltageOutOfRange", "Reserved_A", "Reserved_B", "Reserved_C", "FAILED_ChargingSystemIncompatibility", "NoData" };
static const char* NOTIF[] = { "None", "StopCharging", "ReNegotiation" };
#define ENUM(tbl, v) (((unsigned)(v) < sizeof(tbl) / sizeof(tbl[0])) ? tbl[(unsigned)(v)] : "?")

static void kv_rc(din_responseCodeType v) { kv_str("ResponseCode", ENUM(RC, v)); }
static void kv_pv(const char* k, const struct din_PhysicalValueType* p) {
    key(k); open_obj(); kv_int("v", p->Value); kv_int("m", p->Multiplier);
    if (p->Unit_isUsed) kv_str("u", ENUM(UNIT, p->Unit));
    close_obj();
}
static void kv_evse_status(const struct din_DC_EVSEStatusType* s) {
    key("DC_EVSEStatus"); open_obj();
    if (s->EVSEIsolationStatus_isUsed) kv_str("EVSEIsolationStatus", ENUM(ISO, s->EVSEIsolationStatus));
    kv_str("EVSEStatusCode", ENUM(STATUS, s->EVSEStatusCode));
    kv_str("EVSENotification", ENUM(NOTIF, s->EVSENotification));
    kv_int("NotificationMaxDelay", s->NotificationMaxDelay);
    close_obj();
}
static void kv_ev_status(const struct din_DC_EVStatusType* s) {
    key("DC_EVStatus"); open_obj();
    kv_bool("EVReady", s->EVReady);
    kv_str("EVErrorCode", ENUM(EVERR, s->EVErrorCode));
    kv_int("EVRESSSOC", s->EVRESSSOC);
    if (s->EVCabinConditioning_isUsed) kv_bool("EVCabinConditioning", s->EVCabinConditioning);
    if (s->EVRESSConditioning_isUsed) kv_bool("EVRESSConditioning", s->EVRESSConditioning);
    close_obj();
}

static void din_body(const struct din_BodyType* b) {
#define MSG(name) if (b->name##_isUsed) { kv_str("name", #name); key("fields"); open_obj();
#define END close_obj(); return; }
    MSG(SessionSetupReq) kv_hex("EVCCID", b->SessionSetupReq.EVCCID.bytes, b->SessionSetupReq.EVCCID.bytesLen); END
    MSG(SessionSetupRes) kv_rc(b->SessionSetupRes.ResponseCode);
        kv_hex("EVSEID", b->SessionSetupRes.EVSEID.bytes, b->SessionSetupRes.EVSEID.bytesLen);
        if (b->SessionSetupRes.DateTimeNow_isUsed) kv_int("DateTimeNow", b->SessionSetupRes.DateTimeNow); END
    MSG(ServiceDiscoveryReq) END
    MSG(ServiceDiscoveryRes) kv_rc(b->ServiceDiscoveryRes.ResponseCode); END
    MSG(ServicePaymentSelectionReq) kv_int("SelectedPaymentOption", b->ServicePaymentSelectionReq.SelectedPaymentOption); END
    MSG(ServicePaymentSelectionRes) kv_rc(b->ServicePaymentSelectionRes.ResponseCode); END
    MSG(ContractAuthenticationReq) END
    MSG(ContractAuthenticationRes) kv_rc(b->ContractAuthenticationRes.ResponseCode);
        kv_str("EVSEProcessing", ENUM(PROC, b->ContractAuthenticationRes.EVSEProcessing)); END
    MSG(ChargeParameterDiscoveryReq)
        const struct din_ChargeParameterDiscoveryReqType* r = &b->ChargeParameterDiscoveryReq;
        kv_int("EVRequestedEnergyTransferType", r->EVRequestedEnergyTransferType);
        if (r->DC_EVChargeParameter_isUsed) {
            const struct din_DC_EVChargeParameterType* p = &r->DC_EVChargeParameter;
            kv_ev_status(&p->DC_EVStatus);
            kv_pv("EVMaximumCurrentLimit", &p->EVMaximumCurrentLimit);
            if (p->EVMaximumPowerLimit_isUsed) kv_pv("EVMaximumPowerLimit", &p->EVMaximumPowerLimit);
            kv_pv("EVMaximumVoltageLimit", &p->EVMaximumVoltageLimit);
            if (p->EVEnergyCapacity_isUsed) kv_pv("EVEnergyCapacity", &p->EVEnergyCapacity);
            if (p->EVEnergyRequest_isUsed) kv_pv("EVEnergyRequest", &p->EVEnergyRequest);
            if (p->FullSOC_isUsed) kv_int("FullSOC", p->FullSOC);
            if (p->BulkSOC_isUsed) kv_int("BulkSOC", p->BulkSOC);
        } END
    MSG(ChargeParameterDiscoveryRes)
        const struct din_ChargeParameterDiscoveryResType* r = &b->ChargeParameterDiscoveryRes;
        kv_rc(r->ResponseCode); kv_str("EVSEProcessing", ENUM(PROC, r->EVSEProcessing));
        if (r->DC_EVSEChargeParameter_isUsed) {
            const struct din_DC_EVSEChargeParameterType* p = &r->DC_EVSEChargeParameter;
            kv_evse_status(&p->DC_EVSEStatus);
            kv_pv("EVSEMaximumCurrentLimit", &p->EVSEMaximumCurrentLimit);
            if (p->EVSEMaximumPowerLimit_isUsed) kv_pv("EVSEMaximumPowerLimit", &p->EVSEMaximumPowerLimit);
            kv_pv("EVSEMaximumVoltageLimit", &p->EVSEMaximumVoltageLimit);
            kv_pv("EVSEMinimumCurrentLimit", &p->EVSEMinimumCurrentLimit);
            kv_pv("EVSEMinimumVoltageLimit", &p->EVSEMinimumVoltageLimit);
            if (p->EVSECurrentRegulationTolerance_isUsed) kv_pv("EVSECurrentRegulationTolerance", &p->EVSECurrentRegulationTolerance);
            kv_pv("EVSEPeakCurrentRipple", &p->EVSEPeakCurrentRipple);
            if (p->EVSEEnergyToBeDelivered_isUsed) kv_pv("EVSEEnergyToBeDelivered", &p->EVSEEnergyToBeDelivered);
        } END
    MSG(CableCheckReq) kv_ev_status(&b->CableCheckReq.DC_EVStatus); END
    MSG(CableCheckRes) kv_rc(b->CableCheckRes.ResponseCode); kv_evse_status(&b->CableCheckRes.DC_EVSEStatus);
        kv_str("EVSEProcessing", ENUM(PROC, b->CableCheckRes.EVSEProcessing)); END
    MSG(PreChargeReq) kv_ev_status(&b->PreChargeReq.DC_EVStatus);
        kv_pv("EVTargetVoltage", &b->PreChargeReq.EVTargetVoltage); kv_pv("EVTargetCurrent", &b->PreChargeReq.EVTargetCurrent); END
    MSG(PreChargeRes) kv_rc(b->PreChargeRes.ResponseCode); kv_evse_status(&b->PreChargeRes.DC_EVSEStatus);
        kv_pv("EVSEPresentVoltage", &b->PreChargeRes.EVSEPresentVoltage); END
    MSG(PowerDeliveryReq)
        const struct din_PowerDeliveryReqType* r = &b->PowerDeliveryReq;
        kv_bool("ReadyToChargeState", r->ReadyToChargeState);
        if (r->DC_EVPowerDeliveryParameter_isUsed) {
            kv_ev_status(&r->DC_EVPowerDeliveryParameter.DC_EVStatus);
            if (r->DC_EVPowerDeliveryParameter.BulkChargingComplete_isUsed) kv_bool("BulkChargingComplete", r->DC_EVPowerDeliveryParameter.BulkChargingComplete);
            kv_bool("ChargingComplete", r->DC_EVPowerDeliveryParameter.ChargingComplete);
        } END
    MSG(PowerDeliveryRes) kv_rc(b->PowerDeliveryRes.ResponseCode);
        if (b->PowerDeliveryRes.DC_EVSEStatus_isUsed) kv_evse_status(&b->PowerDeliveryRes.DC_EVSEStatus); END
    MSG(CurrentDemandReq)
        const struct din_CurrentDemandReqType* r = &b->CurrentDemandReq;
        kv_ev_status(&r->DC_EVStatus);
        kv_pv("EVTargetCurrent", &r->EVTargetCurrent);
        kv_pv("EVTargetVoltage", &r->EVTargetVoltage);
        if (r->EVMaximumVoltageLimit_isUsed) kv_pv("EVMaximumVoltageLimit", &r->EVMaximumVoltageLimit);
        if (r->EVMaximumCurrentLimit_isUsed) kv_pv("EVMaximumCurrentLimit", &r->EVMaximumCurrentLimit);
        if (r->EVMaximumPowerLimit_isUsed) kv_pv("EVMaximumPowerLimit", &r->EVMaximumPowerLimit);
        if (r->BulkChargingComplete_isUsed) kv_bool("BulkChargingComplete", r->BulkChargingComplete);
        kv_bool("ChargingComplete", r->ChargingComplete);
        if (r->RemainingTimeToFullSoC_isUsed) kv_pv("RemainingTimeToFullSoC", &r->RemainingTimeToFullSoC);
        if (r->RemainingTimeToBulkSoC_isUsed) kv_pv("RemainingTimeToBulkSoC", &r->RemainingTimeToBulkSoC); END
    MSG(CurrentDemandRes)
        const struct din_CurrentDemandResType* r = &b->CurrentDemandRes;
        kv_rc(r->ResponseCode); kv_evse_status(&r->DC_EVSEStatus);
        kv_pv("EVSEPresentVoltage", &r->EVSEPresentVoltage);
        kv_pv("EVSEPresentCurrent", &r->EVSEPresentCurrent);
        kv_bool("EVSECurrentLimitAchieved", r->EVSECurrentLimitAchieved);
        kv_bool("EVSEVoltageLimitAchieved", r->EVSEVoltageLimitAchieved);
        kv_bool("EVSEPowerLimitAchieved", r->EVSEPowerLimitAchieved);
        if (r->EVSEMaximumVoltageLimit_isUsed) kv_pv("EVSEMaximumVoltageLimit", &r->EVSEMaximumVoltageLimit);
        if (r->EVSEMaximumCurrentLimit_isUsed) kv_pv("EVSEMaximumCurrentLimit", &r->EVSEMaximumCurrentLimit);
        if (r->EVSEMaximumPowerLimit_isUsed) kv_pv("EVSEMaximumPowerLimit", &r->EVSEMaximumPowerLimit); END
    MSG(WeldingDetectionReq) kv_ev_status(&b->WeldingDetectionReq.DC_EVStatus); END
    MSG(WeldingDetectionRes) kv_rc(b->WeldingDetectionRes.ResponseCode); kv_evse_status(&b->WeldingDetectionRes.DC_EVSEStatus);
        kv_pv("EVSEPresentVoltage", &b->WeldingDetectionRes.EVSEPresentVoltage); END
    MSG(SessionStopReq) END
    MSG(SessionStopRes) kv_rc(b->SessionStopRes.ResponseCode); END
#undef MSG
#undef END
    kv_str("name", "other");
}

uint8_t* v2g_in(void) { return in_buf; }
char* v2g_out(void) { return out_buf; }

int v2g_decode(int len, int kind) {
    if (len <= 0 || len > (int)sizeof(in_buf)) return -1;
    exi_bitstream_t stream;
    exi_bitstream_init(&stream, in_buf, (size_t)len, 0, NULL);
    out_len = 0; overflow = 0;
    open_obj();
    if (kind == 0) {
        memset(&din_doc, 0, sizeof din_doc);
        int rc = decode_din_exiDocument(&stream, &din_doc);
        if (rc != 0) { kv_int("error", rc); close_obj(); out_buf[out_len] = 0; return out_len; }
        kv_hex("SessionID", din_doc.V2G_Message.Header.SessionID.bytes, din_doc.V2G_Message.Header.SessionID.bytesLen);
        din_body(&din_doc.V2G_Message.Body);
    } else {
        memset(&app_doc, 0, sizeof app_doc);
        int rc = decode_appHand_exiDocument(&stream, &app_doc);
        if (rc != 0) { kv_int("error", rc); close_obj(); out_buf[out_len] = 0; return out_len; }
        if (app_doc.supportedAppProtocolReq_isUsed) {
            kv_str("name", "supportedAppProtocolReq"); key("fields"); open_obj(); key("AppProtocol"); putc_('[');
            for (int i = 0; i < app_doc.supportedAppProtocolReq.AppProtocol.arrayLen; i++) {
                const struct appHand_AppProtocolType* a = &app_doc.supportedAppProtocolReq.AppProtocol.array[i];
                if (i) putc_(',');
                open_obj();
                kv_chars("ProtocolNamespace", a->ProtocolNamespace.characters, a->ProtocolNamespace.charactersLen);
                kv_int("VersionNumberMajor", a->VersionNumberMajor); kv_int("VersionNumberMinor", a->VersionNumberMinor);
                kv_int("SchemaID", a->SchemaID); kv_int("Priority", a->Priority);
                close_obj();
            }
            putc_(']'); first = 0; close_obj();
        } else if (app_doc.supportedAppProtocolRes_isUsed) {
            static const char* ARC[] = { "OK_SuccessfulNegotiation", "OK_SuccessfulNegotiationWithMinorDeviation", "Failed_NoNegotiation" };
            kv_str("name", "supportedAppProtocolRes"); key("fields"); open_obj();
            kv_str("ResponseCode", ENUM(ARC, app_doc.supportedAppProtocolRes.ResponseCode));
            if (app_doc.supportedAppProtocolRes.SchemaID_isUsed) kv_int("SchemaID", app_doc.supportedAppProtocolRes.SchemaID);
            close_obj();
        }
    }
    close_obj();
    if (overflow) return -2;
    out_buf[out_len] = 0;
    return out_len;
}
