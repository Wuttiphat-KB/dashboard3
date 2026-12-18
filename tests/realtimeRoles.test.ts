import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { getExpectedCredentials, signToken, SESSION_COOKIE } from '../lib/auth';

test('realtime sockets: anonymous and legacy customer tokens are refused; admin and cs get every station', { timeout: 10000 }, async () => {
  process.env.MONGO_URI = 'mongodb://localhost:27017/realtime-test';
  process.env.MQTT_URL = 'mqtt://localhost:1883';
  const { startWs, broadcast, sendTo } = await import('../server/ws');
  const server = startWs({ port: 0 });
  const sockets: WebSocket[] = [];
  const refused = (url: string, cookie?: string) => {
    const ws = new WebSocket(url, cookie ? { headers: { Cookie: cookie } } : undefined);
    sockets.push(ws);
    ws.on('error', () => {});
    return new Promise<number>(resolve => ws.on('unexpected-response', (_req, res) => { resolve(res.statusCode!); res.resume(); }));
  };
  try {
    if (!server.address()) await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const url = `ws://127.0.0.1:${address.port}`;

    assert.equal(await refused(url), 401);
    // A token signed while the 'customer' role still existed must not open a socket.
    const legacy = await signToken({ username: 'pt.user', role: 'customer' as never });
    assert.equal(await refused(url, `${SESSION_COOKIE}=${legacy}`), 401);

    const cs = new WebSocket(url, { headers: { Cookie: `${SESSION_COOKIE}=${await signToken({ username: 'cs.user', role: 'cs' })}` } });
    const admin = new WebSocket(url, { headers: { Cookie: `${SESSION_COOKIE}=${await signToken({ username: getExpectedCredentials().username, role: 'admin' })}` } });
    sockets.push(cs, admin);
    await Promise.all([once(cs, 'open'), once(admin, 'open')]);
    const got: Record<'cs' | 'admin', string[]> = { cs: [], admin: [] };
    cs.on('message', raw => got.cs.push(JSON.parse(String(raw)).stationId));
    admin.on('message', raw => got.admin.push(JSON.parse(String(raw)).stationId));

    for (const id of ['PT-1', 'OTHER-1', 'UNASSIGNED']) broadcast('meter', id, { id });
    for (const socket of server.clients) sendTo(socket, { stationId: 'SNAPSHOT' });
    const expected = ['PT-1', 'OTHER-1', 'UNASSIGNED', 'SNAPSHOT'];
    for (let i = 0; i < 100 && (got.cs.length < expected.length || got.admin.length < expected.length); i++) {
      await new Promise(r => setTimeout(r, 20));
    }
    assert.deepEqual(got.cs, expected);
    assert.deepEqual(got.admin, expected);
  } finally {
    for (const socket of sockets) { socket.on('error', () => {}); socket.terminate(); }
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
