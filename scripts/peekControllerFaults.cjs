// Read-only: which <id>/fault/status and <id>/fault/event topics are on the central broker right now
// (Node-RED flow "External Fault MQTT"), and does the dashboard listen to them?
// Run:  node scripts/peekControllerFaults.cjs                 (all ids)
//       node scripts/peekControllerFaults.cjs TestStation     (also checks the topic the dashboard expects)
// The dashboard subscribes <STATION>/fault/status + /fault/event, <STATION> = middle part of the station's
// heartbeat topic OCPP/<STATION>/heartbeat in /config — case-sensitive (TestStation ≠ teststation).
// Listens 20 s. Writes nothing (no publish, no DB).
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

const station = process.argv[2] || null;
const MQTT_URL = env('MQTT_URL');
if (!MQTT_URL) { console.log('no MQTT_URL in .env.local'); process.exit(1); }
const mqtt = require(path.join(root, 'node_modules/mqtt'));
const SUBS = ['+/fault/status', '+/fault/event', 'OCPP/+/fault/status', 'OCPP/+/fault/event'];
const WAIT_S = 20;
const seen = new Map();   // topic → { n, retained, last }
const th = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' });

const cl = mqtt.connect(MQTT_URL, { connectTimeout: 8000, reconnectPeriod: 0, clean: true });
cl.on('error', (e) => { console.log(`broker error: ${e.message}`); process.exit(1); });
cl.on('connect', () => {
  console.log(`listening ${WAIT_S} s on ${SUBS.join(', ')} (broker ${MQTT_URL.replace(/\/\/[^@]*@/, '//***@')})\n`);
  cl.subscribe(SUBS);
  setTimeout(report, WAIT_S * 1000);
});
cl.on('message', (topic, buf, packet) => {
  let p = null;
  try { p = JSON.parse(buf.toString()); } catch { /* not JSON */ }
  const e = seen.get(topic) || { n: 0, retained: false, last: null, text: null };
  e.n++; e.retained = e.retained || !!packet.retain; e.last = p; e.text = p ? null : buf.toString().slice(0, 120);
  seen.set(topic, e);
});

function report() {
  if (!seen.size) console.log('nothing on any */fault/* topic — flow not deployed, central broker node not connected, or it publishes elsewhere.');
  for (const [topic, e] of [...seen].sort()) {
    const p = e.last || {};
    console.log(`${topic}   ${e.n} msg${e.retained ? ' (retained copy seen)' : ''}`);
    if (e.text) { console.log(`   not JSON: ${e.text}`); continue; }
    console.log(`   charger=${p.charger ?? '-'}  station=${p.station ?? '-'}  timestamp=${p.timestamp ? th(p.timestamp) : '-'}`);
    if (topic.endsWith('/status')) {
      const codes = Array.isArray(p.faults) ? p.faults.map((f) => `${f.error_id ?? '?'} ${f.code}`) : [];
      console.log(`   faults=${p.fault_count ?? codes.length}  alarms=${p.alarm_count ?? '-'}  ${codes.slice(0, 6).join(' | ')}${codes.length > 6 ? ' …' : ''}`);
    } else {
      console.log(`   event=${p.event ?? '-'}  ${p.error_id ?? ''} ${p.code ?? ''}`);
    }
  }
  if (station) {
    const want = [`${station}/fault/status`, `${station}/fault/event`];
    console.log(`\ndashboard listens to: ${want.join(' , ')}`);
    for (const w of want) {
      if (seen.has(w)) { console.log(`  ✓ ${w} is on the broker`); continue; }
      const ci = [...seen.keys()].filter((t) => t.toLowerCase() === w.toLowerCase() || t.toLowerCase() === `ocpp/${w.toLowerCase()}`);
      console.log(ci.length ? `  ✗ ${w} not seen — but ${ci.join(', ')} is (case / prefix differs, MQTT topics are case-sensitive)` : `  ✗ ${w} not seen`);
    }
  }
  const shared = [...seen.keys()].filter((t) => /^(vsecc|c0|c\d+|localhost|node-red)\/fault\//i.test(t));
  if (shared.length) console.log(`\n⚠ ${shared.join(', ')}: auto-detected charger id (hostname), the same on every cabinet → cabinets overwrite each other and match no station. Set the topic per cabinet.`);
  try { cl.end(true); } catch { /* ignore */ }
  process.exit(0);
}
