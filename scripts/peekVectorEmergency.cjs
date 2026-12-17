// Read-only: show the raw emergency fields a Vector cabinet sends on its vectorState topic.
// Run:  node scripts/peekVectorEmergency.cjs Bhutan_Kaja_Throm        (topic OCPP/<name>/PLC)
//       node scripts/peekVectorEmergency.cjs OCPP/Some_Station/PLC     (any full topic)
// Prints up to 3 messages (waits at most 30 s): emergency / estop_active as sent (value + type), how
// server/modules/vector.ts reads them (PLC tab banner) and how lib/vseccFaults.ts reads them (Fault tab),
// plus each head's cp_state / session_state / power_kw. Writes nothing (no publish, no DB).
const fs = require('fs');
const path = require('path');
const root = process.cwd();

function env(name) {
  if (process.env[name]) return process.env[name];
  for (const f of ['.env.local', '.env']) {
    try {
      const m = fs.readFileSync(path.join(root, f), 'utf8').match(new RegExp(`^${name}\\s*=\\s*(.+)$`, 'm'));
      if (m) return m[1].trim().replace(/^["']|["']$/g, '');
    } catch { /* no file */ }
  }
  return null;
}

const arg = process.argv[2];
if (!arg) { console.log('usage: node scripts/peekVectorEmergency.cjs <station name | full topic>'); process.exit(1); }
const topic = arg.includes('/') ? arg : `OCPP/${arg}/PLC`;
const MQTT_URL = env('MQTT_URL');
if (!MQTT_URL) { console.log('no MQTT_URL in .env.local'); process.exit(1); }
const mqtt = require(path.join(root, 'node_modules/mqtt'));

const show = (v) => (v === undefined ? '(not sent)' : `${JSON.stringify(v)}  [${v === null ? 'null' : typeof v}]`);
const MAX = 3;
let n = 0;
const cl = mqtt.connect(MQTT_URL, { connectTimeout: 8000, reconnectPeriod: 0, clean: true });
const stop = (msg) => { if (msg) console.log(msg); try { cl.end(true); } catch { /* ignore */ } process.exit(0); };
setTimeout(() => stop(n ? null : `no message on ${topic} within 30 s`), 30000);
cl.on('error', (e) => stop(`broker error: ${e.message}`));
cl.on('connect', () => { console.log(`subscribed ${topic} (broker ${MQTT_URL.replace(/\/\/[^@]*@/, '//***@')})\n`); cl.subscribe(topic); });
cl.on('message', (_t, buf) => {
  n++;
  let p;
  try { p = JSON.parse(buf.toString()); } catch { console.log(`#${n} not JSON: ${buf.toString().slice(0, 200)}`); return; }
  const dashEstop = p.estop_active === true || Number(p.emergency) === 0;                       // vector.ts
  const faultEstop = p.estop_active === true || p.emergency === 0 || p.emergency === '0';        // vseccFaults.ts
  console.log(`#${n}  received ${new Date().toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' })}  ts=${p.ts ?? '-'}  charger=${p.charger ?? '-'}`);
  console.log(`  emergency     = ${show(p.emergency)}`);
  console.log(`  estop_active  = ${show(p.estop_active)}`);
  const extra = Object.keys(p).filter((k) => /emerg|estop|e_stop|safety|loop/i.test(k) && k !== 'emergency' && k !== 'estop_active');
  for (const k of extra) console.log(`  ${k.padEnd(13)} = ${show(p[k])}`);
  console.log(`  PLC tab (vector.ts)        → ${dashEstop ? 'EMERGENCY STOP PRESSED' : 'not pressed'}`);
  console.log(`  Fault tab (vseccFaults.ts) → ${faultEstop ? 'E-stop episode' : 'no E-stop'}`);
  for (const h of ['1', '2']) {
    const c = p.connectors?.[h];
    if (c) console.log(`  head ${h}: cp_state=${c.cp_state ?? '-'}  session_state=${c.session_state ?? '-'}  power_kw=${c.power_kw ?? '-'}`);
  }
  console.log('');
  if (n >= MAX) stop();
});
