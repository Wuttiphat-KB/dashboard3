// ใส่วันที่ commissioning + ปีรับประกัน จากไฟล์ FLEXXFAST Running no. for Invoice_2026_R1 (30 พ.ย. 2026)
// วิธีใช้ใน MongoDB Compass: เปิดแท็บ ">_MONGOSH" ด้านล่าง แล้ววางสคริปต์นี้ทั้งไฟล์ กด Enter
//   รอบแรก DRY_RUN = true  -> แสดงผลอย่างเดียว ไม่เขียนอะไร
//   รอบสอง เปลี่ยนเป็น DRY_RUN = false -> เขียนจริง (สำรองค่าเดิมไว้ใน Station._warranty_backup_20261130 ก่อน)
// OVERWRITE = false: เติมเฉพาะช่องที่ยังว่าง ค่าที่ตั้งไว้แล้วและต่างจากไฟล์จะไม่ถูกแตะ (แสดงเป็น conflict)
var DRY_RUN = true;
var OVERWRITE = false;

var ROWS = [
{"id":"7ELEVEN_BANKLANGMUEANG","match":null,"date":"2025-08-27","years":5,"src":"INV_2025 r39"},
{"id":"7ELEVEN_LATPHRAO126","match":null,"date":"2025-08-28","years":5,"src":"INV_2025 r40"},
{"id":"7ELEVEN_YAEKPINKLAO","match":null,"date":"2025-12-18","years":5,"src":"INV_2025 r62"},
{"id":"AMPHAWA1","match":null,"date":"2024-04-01","years":5,"src":"INV_2024 r23"},
{"id":"AYUTHAYA3","match":null,"date":"2024-07-15","years":5,"src":"INV_2024 r45"},
{"id":"BANBUENG1","match":null,"date":"2024-07-29","years":5,"src":"INV_2024 r58"},
{"id":"BANBUENG10","match":null,"date":"2024-07-17","years":5,"src":"INV_2024 r49"},
{"id":"BANBUENG9","match":null,"date":"2024-07-28","years":5,"src":"INV_2024 r56"},
{"id":"BANGBUATONG12","match":null,"date":"2024-12-16","years":5,"src":"INV_2024 r155"},
{"id":"BANGBUATHONG4","match":null,"date":"2024-12-17","years":5,"src":"INV_2024 r156"},
{"id":"BANGBUATHONG9","match":null,"date":"2024-12-26","years":5,"src":"INV_2024 r188"},
{"id":"BANGKHLA4","match":null,"date":"2024-08-08","years":5,"src":"INV_2024 r67"},
{"id":"BANGKHUNTHIAN1","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r241"},
{"id":"BANGLAMUUNG11","match":null,"date":"2024-12-26","years":5,"src":"INV_2024 r192"},
{"id":"BANGNATRAD1","match":null,"date":"2024-10-11","years":5,"src":"INV_2024 r99"},
{"id":"BANGNATRAD2","match":null,"date":"2024-12-26","years":5,"src":"INV_2024 r186"},
{"id":"BANGPAHAN","match":null,"date":"2024-10-11","years":5,"src":"INV_2024 r103"},
{"id":"BANGPAHAN4","match":null,"date":"2024-07-26","years":5,"src":"INV_2024 r54"},
{"id":"BANGPAHAN42","match":null,"date":"2026-09-02","years":5,"src":"INV_2026 r73"},
{"id":"BANGPAHAN43","match":null,"date":"2026-09-02","years":5,"src":"INV_2026 r74"},
{"id":"BANGPAIN3","match":null,"date":"2024-08-20","years":5,"src":"INV_2024 r69"},
{"id":"BANGPAKONG","match":null,"date":"2024-12-26","years":5,"src":"INV_2024 r190"},
{"id":"BANGPOKONG2","match":null,"date":"2024-07-29","years":5,"src":"INV_2024 r59"},
{"id":"BANGPAKONG3","match":null,"date":"2024-07-28","years":5,"src":"INV_2024 r57"},
{"id":"BANGPHRA2","match":null,"date":"2024-07-30","years":5,"src":"INV_2024 r60"},
{"id":"BANGPHRA3","match":null,"date":"2024-06-27","years":5,"src":"INV_2024 r32"},
{"id":"BANGPRA","match":null,"date":"2025-10-21","years":5,"src":"INV_2025 r46"},
{"id":"BANKHAI5","match":null,"date":"2024-10-23","years":5,"src":"INV_2024 r126"},
{"id":"BANNADOEM","match":null,"date":"2024-03-27","years":5,"src":"INV_2024 r18"},
{"id":"BANPHOTPHISAI3","match":null,"date":"2024-10-17","years":5,"src":"INV_2024 r121"},
{"id":"BANPO3","match":null,"date":"2024-12-26","years":5,"src":"INV_2024 r194"},
{"id":"BANTAI","match":null,"date":"2025-10-31","years":5,"src":"INV_2025 r49"},
{"id":"BANTAK1","match":null,"date":"2024-12-05","years":5,"src":"INV_2024 r151"},
{"id":"BDMS_PATTAYA","match":null,"date":"2025-10-31","years":5,"src":"INV_2025 r53"},
{"id":"26006","match":null,"date":"2026-09-09","years":2,"src":"INV_2026 r85"},
{"id":"26003","match":null,"date":"2026-09-09","years":2,"src":"INV_2026 r82"},
{"id":"26005","match":null,"date":"2026-09-09","years":2,"src":"INV_2026 r84"},
{"id":"26004","match":null,"date":"2026-09-09","years":2,"src":"INV_2026 r83"},
{"id":"BOROM2","match":null,"date":"2025-10-04","years":5,"src":"INV_2025 r43"},
{"id":"BUENGKUM3","match":null,"date":"2025-02-10","years":5,"src":"INV_2025 r6"},
{"id":"CHACHOENGSAO10","match":null,"date":"2024-03-26","years":5,"src":"INV_2024 r16"},
{"id":"CHACHOENGSAO9","match":null,"date":"2024-08-21","years":5,"src":"INV_2024 r72"},
{"id":"CHALONGKRUNG1","match":null,"date":"2024-03-29","years":5,"src":"INV_2024 r10"},
{"id":"CHALONGKRUNG2","match":null,"date":"2024-12-25","years":5,"src":"INV_2024 r180"},
{"id":"CHANTHABURI","match":null,"date":"2024-10-12","years":5,"src":"INV_2024 r111"},
{"id":"CHAROENRAT","match":null,"date":"2024-12-20","years":5,"src":"INV_2024 r163"},
{"id":"CHATTURAT","match":null,"date":"2024-10-10","years":5,"src":"INV_2024 r81"},
{"id":"CHIANGMAI1","match":null,"date":"2024-12-25","years":5,"src":"INV_2024 r168"},
{"id":"CHIANGRAI7","match":null,"date":"2024-12-25","years":5,"src":"INV_2024 r170"},
{"id":"EDS_WANGNOI","match":null,"date":"2023-01-15","years":5,"src":"INV_2024 r7"},
{"id":"EGCO","match":null,"date":"2023-12-15","years":2,"src":"INV_2024 r3"},
{"id":"EVSPACENAKHONSITHAMMARAT1","match":null,"date":"2026-09-29","years":2,"src":"INV_2026 r95"},
{"id":"EVSPACENAKHONSITHAMMARAT2","match":null,"date":"2026-09-29","years":2,"src":"INV_2026 r96"},
{"id":"EVSPACENAKHONSITHAMMARAT3","match":null,"date":"2026-09-29","years":2,"src":"INV_2026 r97"},
{"id":"EVSPACENAKHONSITHAMMARAT4","match":null,"date":"2026-09-29","years":2,"src":"INV_2026 r98"},
{"id":"EVSPACENAKHONSITHAMMARAT5","match":null,"date":"2026-09-29","years":2,"src":"INV_2026 r99"},
{"id":"HANGCHAT2","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r228"},
{"id":"HANGDONG7","match":null,"date":"2024-07-01","years":5,"src":"INV_2024 r40"},
{"id":"HOMEPRO_HATYAI1","match":null,"date":"2026-04-03","years":5,"src":"INV_2026 r13"},
{"id":"HOMEPRO_LATKRABANG","match":null,"date":"2025-11-28","years":5,"src":"INV_2025 r55"},
{"id":"HOMEPRO_NAKHONRATCHASIMA1","match":null,"date":"2026-04-20","years":5,"src":"INV_2026 r15"},
{"id":"HOMEPRO_SUKHOTHAI1","match":null,"date":"2026-04-29","years":5,"src":"INV_2026 r16"},
{"id":"HUAIPHUENG","match":null,"date":"2024-10-10","years":5,"src":"INV_2024 r85"},
{"id":"IMPACTNOVOTEL","match":null,"date":"2025-10-14","years":5,"src":"INV_2025 r44"},
{"id":"JPARK1","match":null,"date":"2024-04-23","years":5,"src":"INV_2024 r25"},
{"id":"JUNJIRA1","match":null,"date":"2026-09-04","years":2,"src":"INV_2026 r75"},
{"id":"JUNJIRA2","match":null,"date":"2026-09-04","years":2,"src":"INV_2026 r75"},
{"id":"JUNJIRA3","match":null,"date":"2026-09-04","years":2,"src":"INV_2026 r75"},
{"id":"KABINBURI7","match":null,"date":"2024-12-25","years":5,"src":"INV_2024 r174"},
{"id":"KABINBURI9","match":null,"date":"2024-12-25","years":5,"src":"INV_2024 r176"},
{"id":"KAENGKHOI2","match":null,"date":"2024-12-25","years":5,"src":"INV_2024 r172"},
{"id":"KAMPHAENGPHET","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r230"},
{"id":"KAMPHAENGPHET2","match":null,"date":"2024-12-25","years":5,"src":"INV_2024 r178"},
{"id":"KANCHANAPISEK1","match":null,"date":"2024-09-30","years":5,"src":"INV_2024 r79"},
{"id":"KANCHANAPISEK2","match":null,"date":"2024-10-07","years":5,"src":"INV_2024 r80"},
{"id":"KHAOKHANSONG","match":null,"date":"2024-08-06","years":5,"src":"INV_2024 r63"},
{"id":"KHAOYOI","match":null,"date":"2025-10-31","years":5,"src":"INV_2025 r48"},
{"id":"KINGKAEW2","match":null,"date":"2025-02-26","years":5,"src":"INV_2025 r15"},
{"id":"KLAENG11","match":null,"date":"2024-08-08","years":5,"src":"INV_2024 r68"},
{"id":"KLAENG12","match":null,"date":"2024-03-28","years":5,"src":"INV_2024 r14"},
{"id":"KLONG4","match":null,"date":"2024-11-19","years":5,"src":"INV_2024 r134"},
{"id":"KLONGLUANG10","match":null,"date":"2024-09-24","years":5,"src":"INV_2024 r77"},
{"id":"KLONGLUANG3","match":null,"date":"2024-07-15","years":5,"src":"INV_2024 r46"},
{"id":"KLONGLUANG4","match":null,"date":"2024-07-16","years":5,"src":"INV_2024 r48"},
{"id":"KHLONGLUANG6","match":null,"date":"2024-06-29","years":5,"src":"INV_2024 r35"},
{"id":"KROKPHRA2","match":null,"date":"2024-06-29","years":5,"src":"INV_2024 r36"},
{"id":"KRUNGTHEPKREETHA2","match":null,"date":"2024-07-23","years":5,"src":"INV_2024 r52"},
{"id":"KUIBURI","match":null,"date":"2024-03-29","years":5,"src":"INV_2024 r15"},
{"id":"KUNGPHATTHANA","match":null,"date":"2025-02-25","years":2,"src":"INV_2025 r14"},
{"id":"LAMAE3","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r212"},
{"id":"LAMLUKKA8","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r216"},
{"id":"LAMPHUN2","match":null,"date":"2024-03-26","years":5,"src":"INV_2024 r21"},
{"id":"LTK1","match":null,"date":"2026-10-15","years":5,"src":"INV_2026 r109"},
{"id":"LATKRABANG6","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r214"},
{"id":"LATLUMKAEO6","match":null,"date":"2024-12-14","years":5,"src":"INV_2024 r154"},
{"id":"LATPHRAOWANGHIN1","match":null,"date":"2025-06-23","years":5,"src":"INV_2025 r29"},
{"id":"LATPHRAOWANGHIN2","match":null,"date":"2025-06-23","years":5,"src":"INV_2025 r30"},
{"id":"LATPHRAOWANGHIN3","match":null,"date":"2025-06-23","years":5,"src":"INV_2025 r31"},
{"id":"LATPHRAOWANGHIN4","match":null,"date":"2025-06-23","years":5,"src":"INV_2025 r32"},
{"id":"LATPHRAOWANGHIN5","match":null,"date":"2025-06-23","years":5,"src":"INV_2025 r33"},
{"id":"LATPLADUK2","match":null,"date":"2024-11-29","years":5,"src":"INV_2024 r145"},
{"id":"LIANGMUANGCHON1","match":null,"date":"2024-08-08","years":5,"src":"INV_2024 r66"},
{"id":"MAECHAN","match":null,"date":"2024-12-01","years":5,"src":"INV_2024 r146"},
{"id":"MAHASARAKHAM","match":null,"date":"2024-10-10","years":5,"src":"INV_2024 r91"},
{"id":"MAHASARAKHAM1","match":null,"date":"2024-08-29","years":5,"src":"INV_2024 r73"},
{"id":"MAHASARAKHAM2","match":null,"date":"2024-08-29","years":5,"src":"INV_2024 r74"},
{"id":"MANOROM2","match":null,"date":"2024-11-26","years":5,"src":"INV_2024 r141"},
{"id":"MUKDAHAN1","match":null,"date":"2024-03-13","years":5,"src":"INV_2024 r11"},
{"id":"NAKHONCHAISI11_1","match":null,"date":"2025-06-04","years":5,"src":"INV_2025 r25"},
{"id":"NAKHONCHAISI11_2","match":null,"date":"2025-06-04","years":5,"src":"INV_2025 r27"},
{"id":"NAKHONCHAISI11_3","match":null,"date":"2025-06-04","years":5,"src":"INV_2025 r28"},
{"id":"NAKHONLUANG4","match":null,"date":"2024-11-20","years":5,"src":"INV_2024 r135"},
{"id":"NAKHONPATHOM9","match":null,"date":"2024-10-12","years":5,"src":"INV_2024 r113"},
{"id":"NAKHONRATCHASIMA12","match":null,"date":"2024-12-25","years":5,"src":"INV_2024 r184"},
{"id":"NAKHONRATCHASIMA8","match":null,"date":"2024-08-21","years":5,"src":"INV_2024 r71"},
{"id":"NAKHONSAWAN2","match":null,"date":"2024-03-27","years":5,"src":"INV_2024 r17"},
{"id":"NAMPHONG","match":null,"date":"2024-10-10","years":5,"src":"INV_2024 r83"},
{"id":"NP1","match":null,"date":"2026-02-11","years":5,"src":"INV_2026 r6"},
{"id":"NHAO","match":null,"date":"2024-10-16","years":5,"src":"INV_2024 r117"},
{"id":"NIKOMPATTANA5","match":null,"date":"2024-07-18","years":5,"src":"INV_2024 r50"},
{"id":"NIMITMAI2","match":null,"date":"2024-06-29","years":5,"src":"INV_2024 r37"},
{"id":"NONGBUNMAK2","match":null,"date":"2024-10-10","years":5,"src":"INV_2024 r87"},
{"id":"NONGKHAE","match":null,"date":"2024-10-12","years":5,"src":"INV_2024 r105"},
{"id":"NONGKHAE5","match":null,"date":"2024-07-15","years":5,"src":"INV_2024 r44"},
{"id":"NONGKHAEM","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r243"},
{"id":"NONGKI","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r226"},
{"id":"NONGRUEA4","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r224"},
{"id":"NONSUNG3","match":null,"date":"2024-10-10","years":5,"src":"INV_2024 r93"},
{"id":"NONTHABURIBRIDGE","match":null,"date":"2025-03-03","years":5,"src":"INV_2025 r19"},
{"id":"PAI1_SILHOUETTE","match":null,"date":"2024-05-08","years":5,"src":"INV_2024 r12"},
{"id":"PAIN1","match":null,"date":"2024-11-25","years":5,"src":"INV_2024 r140"},
{"id":"PAKCHONG2","match":null,"date":"2024-03-31","years":5,"src":"INV_2024 r20"},
{"id":"PAKCHONG3","match":null,"date":"2025-10-17","years":5,"src":"INV_2025 r45"},
{"id":"PAKCHONG5","match":null,"date":"2024-12-26","years":5,"src":"INV_2024 r202"},
{"id":"PAKTHONGCHAI2","match":null,"date":"2024-03-26","years":5,"src":"INV_2024 r19"},
{"id":"PHANATNIKHOM3","match":null,"date":"2024-08-06","years":5,"src":"INV_2024 r64"},
{"id":"PHANATNIKHOM7","match":null,"date":"2024-10-15","years":5,"src":"INV_2024 r115"},
{"id":"PHANOMSARAKHAM2","match":null,"date":"2024-08-07","years":5,"src":"INV_2024 r65"},
{"id":"PHANTHONG3","match":null,"date":"2024-09-10","years":5,"src":"INV_2024 r75"},
{"id":"PHATTHANANIKHOM1","match":null,"date":"2024-10-12","years":5,"src":"INV_2024 r107"},
{"id":"PHATTHANANIKHOM2","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r208"},
{"id":"PHAYUHAKHIRI2","match":null,"date":"2025-10-24","years":5,"src":"INV_2025 r47"},
{"id":"PHETCHABUN1","match":null,"date":"2024-10-16","years":5,"src":"INV_2024 r119"},
{"id":"PHITSANULOK3","match":null,"date":"2024-07-23","years":5,"src":"INV_2024 r51"},
{"id":"PHITSANULOK5","match":null,"date":"2024-10-18","years":5,"src":"INV_2024 r122"},
{"id":"PHRAE1240","match":null,"date":"2026-09-19","years":2,"src":"INV_2026 r90"},
{"id":"PHRAE2240","match":null,"date":"2026-09-19","years":2,"src":"INV_2026 r91"},
{"id":"PHRAE1","match":null,"date":"2025-12-18","years":2.5,"src":"INV_2025 r61"},
{"id":"PHRAEKKASA","match":null,"date":"2025-02-19","years":5,"src":"INV_2025 r12"},
{"id":"PHRATEP1","match":null,"date":"2023-12-29","years":5,"src":"INV_2024 r6"},
{"id":"PHROMBURI2","match":null,"date":"2024-10-29","years":5,"src":"INV_2024 r130"},
{"id":"PHROMPHIRAM6","match":null,"date":"2024-06-27","years":5,"src":"INV_2024 r31"},
{"id":"PHUTTHAMONTHON3","match":null,"date":"2025-03-01","years":5,"src":"INV_2025 r17"},
{"id":"PHUTTHAMONTHON4","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r210"},
{"id":"PHUTTHAMONTHON5","match":null,"date":"2024-06-29","years":5,"src":"INV_2024 r38"},
{"id":"PRANBURI2","match":null,"date":"2024-12-26","years":5,"src":"INV_2024 r198"},
{"id":"PRASAT6","match":null,"date":"2024-12-26","years":5,"src":"INV_2024 r200"},
{"id":"PRAWET4","match":null,"date":"2024-12-26","years":5,"src":"INV_2024 r196"},
{"id":"RAMA2KM26","match":null,"date":"2024-12-26","years":5,"src":"INV_2024 r204"},
{"id":"RAMA2KM53","match":null,"date":"2024-12-26","years":5,"src":"INV_2024 r206"},
{"id":"RAMINTHRA40","match":null,"date":"2024-12-18","years":5,"src":"INV_2024 r159"},
{"id":"RANONG1","match":null,"date":"2026-01-27","years":5,"src":"INV_2026 r4"},
{"id":"RATCHABURI7","match":null,"date":"2024-09-28","years":5,"src":"INV_2024 r78"},
{"id":"RATCHAPHRUEK","match":null,"date":"2024-12-19","years":5,"src":"INV_2024 r162"},
{"id":"SAMKHOK3","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r239"},
{"id":"SAMROIYOT1","match":null,"date":"2024-11-28","years":5,"src":"INV_2024 r143"},
{"id":"SAMUTPRAKAN2","match":null,"date":"2024-12-18","years":5,"src":"INV_2024 r160"},
{"id":"SAMUTPRAKAN5","match":null,"date":"2024-09-23","years":5,"src":"INV_2024 r76"},
{"id":"SAMUTSONGKHRAM4","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r220"},
{"id":"SANKAMPHAENG6","match":null,"date":"2024-06-30","years":5,"src":"INV_2024 r39"},
{"id":"SANSAI4","match":null,"date":"2024-04-08","years":5,"src":"INV_2024 r24"},
{"id":"SAPHANSUNG","match":null,"date":"2024-10-22","years":5,"src":"INV_2024 r123"},
{"id":"SARAPHI2","match":null,"date":"2024-06-29","years":5,"src":"INV_2024 r33"},
{"id":"SIKHIO1","match":null,"date":"2024-10-10","years":5,"src":"INV_2024 r89"},
{"id":"SIKHIO6","match":null,"date":"2024-08-20","years":5,"src":"INV_2024 r70"},
{"id":"SIRACHA7","match":null,"date":"2024-08-06","years":5,"src":"INV_2024 r62"},
{"id":"SIRACHA8","match":null,"date":"2024-07-30","years":5,"src":"INV_2024 r61"},
{"id":"SIRIBAIBUN1","match":null,"date":"2025-07-22","years":2,"src":"INV_2025 r36"},
{"id":"SIRIBAIBUN2","match":null,"date":"2025-07-22","years":2,"src":"INV_2025 r37"},
{"id":"SRT1","match":null,"date":"2026-02-12","years":5,"src":"INV_2026 r8"},
{"id":null,"match":"SKY Srinakharin(ตู้1)","date":"2026-07-30","years":2,"src":"INV_2026 r60"},
{"id":null,"match":"SKY Srinakharin(ตู้2)","date":"2026-07-30","years":2,"src":"INV_2026 r61"},
{"id":"BKN1","match":null,"date":"2026-04-30","years":2,"src":"INV_2026 r22"},
{"id":"BKN2","match":null,"date":"2026-04-30","years":2,"src":"INV_2026 r22"},
{"id":"BKN3","match":null,"date":"2026-04-30","years":2,"src":"INV_2026 r22"},
{"id":"BKN4","match":null,"date":"2026-04-30","years":2,"src":"INV_2026 r22"},
{"id":"BKN5","match":null,"date":"2026-04-30","years":2,"src":"INV_2026 r22"},
{"id":"BKN6","match":null,"date":"2026-04-30","years":2,"src":"INV_2026 r22"},
{"id":"SKYCHUMPOHON1","match":null,"date":"2026-07-30","years":2,"src":"INV_2026 r52"},
{"id":"SKYCHUMPOHON2","match":null,"date":"2026-07-30","years":2,"src":"INV_2026 r53"},
{"id":"SKYCHUMPOHON3","match":null,"date":"2026-07-30","years":2,"src":"INV_2026 r54"},
{"id":"SKYCHUMPOHON4","match":null,"date":"2026-07-30","years":2,"src":"INV_2026 r55"},
{"id":"SKYEARLYBIRD1","match":null,"date":"2026-07-30","years":2,"src":"INV_2026 r56"},
{"id":"SKYEARLYBIRD2","match":null,"date":"2026-07-30","years":2,"src":"INV_2026 r57"},
{"id":"SKYPHRAEKSA1","match":null,"date":"2026-07-30","years":2,"src":"INV_2026 r58"},
{"id":"SKYPHRAEKSA2","match":null,"date":"2026-07-30","years":2,"src":"INV_2026 r59"},
{"id":null,"match":"SKY_Rattanathibet1(ตู้1)","date":"2026-07-31","years":2,"src":"INV_2026 r62"},
{"id":null,"match":"SKY_Rattanathibet1(ตู้2)","date":"2026-07-31","years":2,"src":"INV_2026 r63"},
{"id":null,"match":"SKY_Rattanathibet2(ตู้1)","date":"2026-07-31","years":2,"src":"INV_2026 r64"},
{"id":null,"match":"SKY_Rattanathibet2(ตู้2)","date":"2026-07-31","years":2,"src":"INV_2026 r65"},
{"id":"SOPPRAP","match":null,"date":"2024-07-03","years":5,"src":"INV_2024 r41"},
{"id":"SNR1","match":null,"date":"2023-12-25","years":5,"src":"INV_2024 r4"},
{"id":"BKNPATTANA1","match":null,"date":"2026-08-11","years":2,"src":"INV_2026 r68"},
{"id":"BKNPATTANA2","match":null,"date":"2026-08-11","years":2,"src":"INV_2026 r69"},
{"id":"SUWINTHAWONKM28","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r222"},
{"id":"SWANGWEERAWONG","match":null,"date":"2024-11-15","years":5,"src":"INV_2024 r132"},
{"id":"TACT30KW","match":null,"date":"2025-08-28","years":1,"src":"INV_2025 r41"},
{"id":"TAK","match":null,"date":"2024-12-25","years":5,"src":"INV_2024 r166"},
{"id":"TAK2","match":null,"date":"2024-12-06","years":5,"src":"INV_2024 r153"},
{"id":"TAPHONG3","match":null,"date":"2024-10-12","years":5,"src":"INV_2024 r109"},
{"id":"TASAI2","match":null,"date":"2024-12-23","years":5,"src":"INV_2024 r165"},
{"id":"THAMAKA3","match":null,"date":"2024-12-04","years":5,"src":"INV_2024 r149"},
{"id":"THANONCHAN","match":null,"date":"2024-03-21","years":5,"src":"INV_2024 r13"},
{"id":"THANONCHAOKHUNTHAHAN3","match":null,"date":"2025-02-13","years":5,"src":"INV_2025 r8"},
{"id":"THANONPHUTTHABUCHA1","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r242"},
{"id":"THANONRATUTHIT2","match":null,"date":"2024-11-25","years":5,"src":"INV_2024 r139"},
{"id":"THANONSUKPRAYU1","match":null,"date":"2024-07-28","years":5,"src":"INV_2024 r55"},
{"id":"THEPHARAK2","match":null,"date":"2024-12-20","years":5,"src":"INV_2024 r164"},
{"id":"THEPHARAK4","match":null,"date":"2025-04-03","years":5,"src":"INV_2025 r23"},
{"id":"THOEN3","match":null,"date":"2024-06-29","years":5,"src":"INV_2024 r34"},
{"id":"THUNGTAKO1","match":null,"date":"2024-12-25","years":5,"src":"INV_2024 r182"},
{"id":"UDONTHANI","match":null,"date":"2024-10-11","years":5,"src":"INV_2024 r101"},
{"id":"UTHAI","match":null,"date":"2024-07-16","years":5,"src":"INV_2024 r47"},
{"id":"UTTARADIT","match":null,"date":"2024-07-24","years":5,"src":"INV_2024 r53"},
{"id":"VRK1","match":null,"date":"2025-10-31","years":5,"src":"INV_2025 r50"},
{"id":"VRK","match":null,"date":"2026-04-01","years":5,"src":"INV_2026 r12"},
{"id":"VIBHAVADIRANGSIT1","match":null,"date":"2023-12-28","years":5,"src":"INV_2024 r5"},
{"id":"WACHIRABARAMI1","match":null,"date":"2024-10-23","years":5,"src":"INV_2024 r124"},
{"id":"WANGNOI3","match":null,"date":"2024-12-27","years":5,"src":"INV_2024 r218"},
{"id":"WANGNOI4","match":null,"date":"2024-10-11","years":5,"src":"INV_2024 r95"},
{"id":"WATTANANAKHON3","match":null,"date":"2024-10-24","years":5,"src":"INV_2024 r128"},
{"id":"YASOTHON","match":null,"date":"2024-10-11","years":5,"src":"INV_2024 r97"},
{"id":"RATCHAPHRUEK2","match":null,"date":"2026-11-02","years":5,"src":"INV_2026 r111"},
{"id":"BANGBUATHONG42","match":null,"date":"2026-11-02","years":5,"src":"INV_2026 r112"},
{"id":"KLONGLUANG42","match":null,"date":"2026-11-04","years":5,"src":"INV_2026 r113"},
{"id":"KLONGLUANG43","match":null,"date":"2026-11-04","years":5,"src":"INV_2026 r114"}
];

(function () {
  var sdb = db.getSiblingDB('Station');
  var live = sdb.getCollection('_stations').find({}, { _id: 0, id: 1, name: 1, displayName: 1, commissioningDate: 1, warrantyYears: 1 }).toArray();
  var byId = {}; live.forEach(function (s) { byId[s.id] = s; });
  var norm = function (v) { return String(v || '').replace(/\(สถานียังไม่เปิดให้บริการ\)/g, '').replace(/\s+/g, '').toLowerCase(); };
  var blank = function (v) { return v === undefined || v === null || (typeof v === 'string' && v.trim() === ''); };
  var report = { update: [], unchanged: 0, conflict: [], notFound: [] };
  var plan = [];
  var seen = {};
  ROWS.forEach(function (r) {
    var st = r.id ? byId[r.id] : null;
    if (!r.id && r.match) {
      var hits = live.filter(function (s) { return norm(s.displayName || s.name) === norm(r.match); });
      if (hits.length === 1) st = hits[0];
    }
    var label = r.id || r.match;
    if (!st) { report.notFound.push(label + ' (' + r.src + ')'); return; }
    if (seen[st.id]) { report.conflict.push(st.id + ': มีมากกว่า 1 แถวในไฟล์ — ข้าม'); return; }
    seen[st.id] = true;
    var want = { commissioningDate: r.date, warrantyYears: r.years };
    var set = {};
    Object.keys(want).forEach(function (f) {
      var cur = st[f];
      if (blank(cur)) set[f] = want[f];
      else if (cur === want[f]) return;
      else if (OVERWRITE) set[f] = want[f];
      else report.conflict.push(st.id + '.' + f + ': ใน dashboard = ' + JSON.stringify(cur) + ', ในไฟล์ = ' + JSON.stringify(want[f]));
    });
    if (Object.keys(set).length) { plan.push({ st: st, set: set }); report.update.push(st.id); }
    else report.unchanged++;
  });

  var after = live.map(function (s) {
    var p = plan.filter(function (x) { return x.st.id === s.id; })[0];
    return Object.assign({}, s, p ? p.set : {});
  });
  var missing = after.filter(function (s) { return blank(s.commissioningDate) || typeof s.warrantyYears !== 'number'; })
    .map(function (s) { return s.id + ' (' + (s.displayName || s.name) + ')'; });

  print('สถานีใน dashboard: ' + live.length);
  print('จะอัปเดต: ' + report.update.length + ' | ตรงอยู่แล้ว: ' + report.unchanged + ' | ค่าขัดกัน (ไม่แตะ): ' + report.conflict.length + ' | หาสถานีไม่เจอ: ' + report.notFound.length);
  if (report.conflict.length) print('\nค่าขัดกัน:\n  ' + report.conflict.join('\n  '));
  if (report.notFound.length) print('\nหาสถานีไม่เจอ:\n  ' + report.notFound.join('\n  '));
  print('\nหลังอัปเดต ยังไม่มีข้อมูล ' + missing.length + ' สถานี:\n  ' + missing.join('\n  '));

  if (DRY_RUN) { print('\nDRY RUN — ยังไม่ได้เขียนอะไร  เปลี่ยน DRY_RUN = false แล้ววางใหม่เพื่อเขียนจริง'); return; }

  var bad = plan.filter(function (x) { return !/^[A-Za-z0-9_-]{1,80}$/.test(x.st.name) || !sdb.getCollection(x.st.name).findOne({ id: x.st.id }); });
  if (bad.length) { print('หยุด: ไม่พบ config ของ ' + bad.map(function (x) { return x.st.id; }).join(', ') + ' — ยังไม่ได้เขียนอะไร'); return; }

  var stamp = new Date();
  sdb.getCollection('_warranty_backup_20261130').insertMany(plan.map(function (x) {
    var c = sdb.getCollection(x.st.name).findOne({ id: x.st.id }, { _id: 0, commissioningDate: 1, warrantyYears: 1 });
    return { id: x.st.id, name: x.st.name, backedUpAt: stamp,
      mirror: { commissioningDate: x.st.commissioningDate === undefined ? null : x.st.commissioningDate, warrantyYears: x.st.warrantyYears === undefined ? null : x.st.warrantyYears },
      canonical: { commissioningDate: c.commissioningDate === undefined ? null : c.commissioningDate, warrantyYears: c.warrantyYears === undefined ? null : c.warrantyYears } };
  }));

  var fail = [];
  plan.forEach(function (x) {
    var now = new Date();
    sdb.getCollection(x.st.name).updateOne({ id: x.st.id }, { $set: Object.assign({}, x.set, { updatedAt: now }) });
    sdb.getCollection('_stations').updateOne({ id: x.st.id }, { $set: Object.assign({}, x.set, { updatedAt: now, syncedAt: now }) });
    var m = sdb.getCollection('_stations').findOne({ id: x.st.id });
    var c = sdb.getCollection(x.st.name).findOne({ id: x.st.id });
    Object.keys(x.set).forEach(function (f) { if (m[f] !== x.set[f] || c[f] !== x.set[f]) fail.push(x.st.id + '.' + f); });
  });
  print('\nเขียนแล้ว ' + plan.length + ' สถานี, ตรวจกลับไม่ผ่าน ' + fail.length + (fail.length ? ': ' + fail.join(', ') : ''));
  print('ค่าเดิมสำรองไว้ที่ Station._warranty_backup_20261130  (dashboard แสดงค่าใหม่ภายใน ~3 นาที)');
})();
