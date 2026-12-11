"""
Fault Monitor — อ่านสถานะ fault จาก PLC (Phoenix Contact ILR) ผ่าน HTTP
ตรวจจับ rising edge (0 -> 1) แล้ว:
  1) เขียนลง MongoDB 45.91.135.9  (collection = ชื่อสถานี)
  2) publish ขึ้น MQTT topic: OCPP/{station}/error
  3) แจ้งเตือน Telegram
(เขียนเฉพาะ 45 — ตัดการเขียน 203.154.130.132 ออก เหมือน 7Eleven)

วิธีใช้ต่อสถานี: ตั้ง env var PLC_STATION, SN, PLC_HEAD1_IP, PLC_HEAD2_IP
หรือแก้ค่า default ด้านล่าง
"""
import os
import re
import json
import time
import pytz
import requests
from datetime import datetime
import paho.mqtt.client as mqtt
from pymongo import MongoClient
import sdnotify   # systemd watchdog (pip install sdnotify)

# ──────────────────────────────────────────────────────────────
# Config  (ตั้งผ่าน env var ได้ ไม่ต้องแก้โค้ดเวลาเปลี่ยนสถานี)
# ──────────────────────────────────────────────────────────────
PLC_STATION = os.getenv("PLC_STATION", "7Eleven_Banklangmueang")        # << เปลี่ยนตามสถานี
SN          = os.getenv("SN", "F1500425005")             # << เปลี่ยนตามสถานี

PLC_HEAD1_IP = os.getenv("PLC_HEAD1_IP", "192.168.0.8")
PLC_HEAD2_IP = os.getenv("PLC_HEAD2_IP", "192.168.0.9")

MQTT_BROKER = os.getenv("MQTT_BROKER", "212.80.215.42")
MQTT_PORT   = int(os.getenv("MQTT_PORT", "1883"))

# Mongo 45 — เขียน collection ชื่อสถานี (เหมือนของเดิม)
MONGO_URI = os.getenv("MONGO_URI", "mongodb://EDS:EV1@45.91.135.9:27017/")

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "7123174895:AAEjj8bwA_pqsQciC1HpI9i1ypKQSDwmflU")
TELEGRAM_CHAT_ID   = os.getenv("TELEGRAM_CHAT_ID", "-4941054176")

POLL_INTERVAL = int(os.getenv("POLL_INTERVAL", "3"))      # วินาที
PLC_TIMEOUT   = 5                                          # timeout อ่าน PLC (วินาที)

# ──────────────────────────────────────────────────────────────
# Fault index -> (ชื่อ, vendorErrorCode)
#   ใช้ชื่อ / รหัส EDS ชุดเดียวกับ CP.py (StatusNotification ที่ส่งไป CSMS)
#   บิตที่ CP.py ไม่ได้ส่ง (comment ไว้) ใช้ชื่อเดิม และไม่มีรหัส (None)
#   ชื่อเดิมก่อนแก้ (10 ธ.ค. 2569) เขียนไว้ใน comment ท้ายบรรทัด
# ──────────────────────────────────────────────────────────────
FAULT_MAP = {
    0:  ("DISCOVERY PROTOCOL (SDP) TIMEOUT",     "EDS_0001"),  # เดิม: SDP timeout
    1:  ("SUPPORTED APP PROTOCOL (SAP) TIMEOUT", "EDS_0002"),  # เดิม: supportedAppProtocol timeout
    2:  ("SESSION SETUP TIMEOUT",                "EDS_0003"),  # เดิม: SessionSetup timeout
    3:  ("SERVICE DISCOVERY TIMEOUT",            "EDS_0004"),  # เดิม: ServiceDiscovery timeout
    4:  ("SERVICE PAYMENT SELECTION TIMEOUT",    "EDS_0005"),  # เดิม: ServicePaymentSelection timeout
    5:  ("CONTRACT AUTHENTICATION TIMEOUT",      "EDS_0006"),  # เดิม: ContractAuthentication timeout
    6:  ("CHARGE PARAMETER DISCOVERY TIMEOUT",   "EDS_0007"),  # เดิม: ChargeParameterDiscovery timeout
    7:  ("CABLE CHECK TIMEOUT",                  "EDS_0008"),  # เดิม: CableCheck timeout
    8:  ("PRE CHARGE TIMEOUT",                   "EDS_0009"),  # เดิม: PreCharge timeout
    9:  ("POWER DELIVERY TIMEOUT",               "EDS_0010"),  # เดิม: PowerDelivery timeout
    10: ("INSULATION FAULT",                     "EDS_0011"),  # เดิม: INSULATION_FAULT
    11: ("CAN COMMUNICATION ERROR",              None),        # CP.py ไม่ส่ง
    12: ("ALL PMU NOT READY",                    "EDS_0016"),  # เดิม: POWER UNITS NOT READY
    13: ("NO. ACTIVE POWER MODULE",              "EDS_0018"),  # CP.py ส่งเป็นข้อมูลจำนวน PM (status Preparing/Charging) ไม่ใช่ Faulted
    14: ("PMU ERROR",                            "EDS_0017"),  # เดิม: POWER MODULE ERROR
    15: ("PMU ERROR",                            "EDS_0017"),  # เดิม: OUTPUT SHORT CIRCUIT
    16: ("PMU ERROR",                            "EDS_0017"),  # เดิม: INTERNAL COMMUNICATION LOSS
    17: ("PMU ERROR",                            "EDS_0017"),  # เดิม: PFC CIRCUIT ABNORMAL
    18: ("PMU ERROR",                            "EDS_0017"),  # เดิม: DISCHARGE ABNORMAL
    19: ("PMU ERROR",                            "EDS_0017"),  # เดิม: POWER MODULE ERROR
    20: ("PMU ERROR",                            "EDS_0017"),  # เดิม: MODULE PROTECTION
    21: ("PMU ERROR",                            "EDS_0017"),  # เดิม: POWER MODULE FAN ERROR
    22: ("PMU OVER TEMPERATURE",                 "EDS_0019"),  # เดิม: OVER TEMPERATURE
    23: ("PMU OUTPUT OVER VOLTAGE",              "EDS_0020"),  # เดิม: OUTPUT OVER VOLTAGE
    24: ("PMU ERROR",                            "EDS_0017"),  # เดิม: CAN ERROR
    25: ("PMU ERROR",                            "EDS_0017"),  # เดิม: DUPLICATE MODULE ID
    26: ("PMU ERROR",                            "EDS_0017"),  # เดิม: LOAD DISTRIBUTION
    27: ("PMU INPUT PHASE LOST",                 "EDS_0021"),  # เดิม: INPUT PHASE LOST
    28: ("INPUT ASYMMETRIC",                     None),        # CP.py ไม่ส่ง
    29: ("PMU INPUT UNDER VOLTAGE",              "EDS_0022"),  # เดิม: INPUT UNDER VOLTAGE
    30: ("PMU ERROR",                            "EDS_0017"),  # เดิม: PFC CIRCUIT DISABLED
    31: ("USER ERROR SHUTDOWN",                  None),        # CP.py ไม่ส่ง
    32: ("EMERGENCY STOP ACTIVIVE",              None),        # CP.py ส่งจาก @GV.Emergency_stop แยกต่างหาก (EmergencyButtonPressed)
    33: ("IMD NOT ACTIVE",                       "EDS_0012"),  # เดิม: IMD SELF CHECK
    34: ("NO ISOLATION FAULT",                   None),        # CP.py ไม่ส่ง
    35: ("PLC ERROR",                            "EDS_0023"),  # เดิม: ERROR
    36: ("PLC ERROR",                            "EDS_0023"),  # เดิม: STUCK IN INITIALIZATION STATE
    37: ("PLC ERROR",                            "EDS_0023"),  # เดิม: STUCK IN INITIALIZATION SECC OK
    38: ("PLC ERROR",                            "EDS_0023"),  # เดิม: STUCK IN INITIALIZATION CONTRACT
    39: ("CP SHORT",                             "EDS_0014"),  # เดิม: CP MEASURES ONLY 0V
    40: ("CP LOSS",                              "EDS_0015"),  # เดิม: INACTIVE
    41: ("EV CAN CURRENT RANGE",                 None),        # CP.py ไม่ส่ง
    42: ("PE LOSS",                              "EDS_0013"),  # เดิม: PE CUT
    43: ("CONNECTOR HIGH TEMP +",                "EDS_0024"),  # เดิม: CHARGING CONNECTOR TEMPERATURE 1
    44: ("CONNECTOR HIGH TEMP -",                "EDS_0025"),  # เดิม: CHARGING CONNECTOR TEMPERATURE 2 (CP.py มีเว้นวรรค 2 ช่อง)
}

# ──────────────────────────────────────────────────────────────
# MongoDB (45) — collection ชื่อสถานี
# ──────────────────────────────────────────────────────────────
_mongo = MongoClient(MONGO_URI)
collection = _mongo["FaultStatus"][PLC_STATION]

# ──────────────────────────────────────────────────────────────
# Telegram
# ──────────────────────────────────────────────────────────────
def telegram_notify(message: str):
    if not TELEGRAM_BOT_TOKEN:
        return  # ไม่ได้ตั้ง token -> ข้ามการแจ้งเตือน
    try:
        url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendMessage"
        requests.post(url, data={"chat_id": TELEGRAM_CHAT_ID, "text": message}, timeout=5)
    except Exception as e:
        print("Telegram error:", e)

# ──────────────────────────────────────────────────────────────
# PLC read  (มี timeout + คืน None อย่างปลอดภัย)
# ──────────────────────────────────────────────────────────────
def fault_alarm(ip: str):
    url = f"http://{ip}/cgi-bin/ILRReadValues.exe"
    payload = "<n>@GV.Fault_Alarm_OCPP</n>\r\n"
    try:
        r = requests.post(url, headers={"Content-Type": "text/plain"},
                          data=payload, timeout=PLC_TIMEOUT)
        m = re.search(r"<v>(.*?)</v>", r.text)
        return m.group(1) if m else None
    except Exception as e:
        print(f"PLC read error ({ip}):", e)
        return None

# ──────────────────────────────────────────────────────────────
# MQTT
# ──────────────────────────────────────────────────────────────
def on_connect(client, userdata, flags, reason_code, properties):
    if reason_code == 0:
        print(f"[MQTT] connected to {MQTT_BROKER}:{MQTT_PORT}")
    else:
        print(f"[MQTT] connect failed: {reason_code}")

def on_disconnect(client, userdata, disconnect_flags, reason_code, properties):
    print(f"[MQTT] disconnected: {reason_code} (will auto-reconnect)")

client = mqtt.Client(
    callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
    client_id=f"fault_pub_{PLC_STATION}",   # client_id เฉพาะต่อสถานี กันชนบน broker
)
client.on_connect = on_connect
client.on_disconnect = on_disconnect
client.reconnect_delay_set(min_delay=1, max_delay=30)

def handle_fault(message: str, head: int, bit: int, code):
    """เขียน Mongo 45 + publish MQTT + Telegram"""
    now = datetime.now()

    # 1) เขียน Mongo 45 (collection ชื่อสถานี)
    #    message / timestamp เหมือนเดิม; head, bit, code เพิ่มเพื่อให้ dashboard อ่านง่าย
    try:
        collection.insert_one({"message": message, "timestamp": now,
                               "head": head, "bit": bit, "code": code})
    except Exception as e:
        print("Mongo write error:", e)

    # 2) publish MQTT
    payload = json.dumps({
        "sn": SN,
        "station": PLC_STATION,
        "message": message,
        "head": head,
        "bit": bit,
        "code": code,
        "timestamp": now.isoformat(),
    }, ensure_ascii=False)
    try:
        client.publish(f"OCPP/{PLC_STATION}/faultStatus", payload, qos=1)
        print("Published:", message)
    except Exception as e:
        print("MQTT publish error:", e)

    # 3) Telegram
    telegram_notify(message)

def send_heartbeat(x: int):
    ts = datetime.now(pytz.timezone("Asia/Bangkok")).strftime("%Y-%m-%dT%H:%M:%S.%f")
    try:
        client.publish(f"OCPP/{PLC_STATION}/plc_heartbeat",
                       json.dumps({"heartbeat": x, "timestamp": ts}))
    except Exception as e:
        print("Heartbeat publish error:", e)

# ──────────────────────────────────────────────────────────────
# Edge detection ต่อหัวชาร์จ
#   - แจ้ง/ส่ง ครั้งเดียวตอน 0 -> 1
#   - reset state เมื่อกลับเป็น 0 (พร้อมแจ้งใหม่รอบหน้า)
# ──────────────────────────────────────────────────────────────
def make_state():
    return {i: 0 for i in FAULT_MAP}

def process_head(head_num: int, fault_data, sw_state: dict):
    if not fault_data:
        return  # อ่าน PLC ไม่ได้รอบนี้ ข้ามไป
    for idx, (name, code) in FAULT_MAP.items():
        if idx >= len(fault_data):
            continue  # string สั้นกว่าที่คาด กัน IndexError
        bit = fault_data[idx]
        if sw_state[idx] == 0:
            if bit == "1":
                msg = f"{PLC_STATION}:Head {head_num}: {name}"
                handle_fault(msg, head_num, idx, code)
                sw_state[idx] = 1
        else:
            if bit == "0":
                sw_state[idx] = 0

# ──────────────────────────────────────────────────────────────
# Main
# ──────────────────────────────────────────────────────────────
def main():
    client.connect(MQTT_BROKER, MQTT_PORT, 60)
    client.loop_start()

    sw_h1 = make_state()
    sw_h2 = make_state()

    # systemd watchdog: บอก systemd ว่าเริ่มทำงานแล้ว
    n = sdnotify.SystemdNotifier()
    n.notify("READY=1")

    print(f"Fault monitor started: station={PLC_STATION} sn={SN}")
    while True:
        try:
            h1 = fault_alarm(PLC_HEAD1_IP)
            h2 = fault_alarm(PLC_HEAD2_IP)
            process_head(1, h1, sw_h1)
            process_head(2, h2, sw_h2)
            time.sleep(POLL_INTERVAL)
            send_heartbeat(1)
            n.notify("WATCHDOG=1")   # เตะ watchdog ทุกรอบที่ทำงานปกติ
        except Exception as e:
            print("Main loop error:", e)
            time.sleep(POLL_INTERVAL)
            send_heartbeat(0)

if __name__ == "__main__":
    main()