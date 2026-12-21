import './testEnv';   // sets MONGO_URI before the route modules below load
import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { getExpectedCredentials, signToken, verifyToken, SESSION_COOKIE } from '../lib/auth';
import { requireOperator } from '../lib/authorization';
import { proxy } from '../proxy';
import { POST as login } from '../app/api/auth/login/route';
import { GET as sessionInfo } from '../app/api/auth/session/route';
import { GET as checkPin, POST as unlockConfig } from '../app/api/auth/config-pin/route';
import { hashPassword, invalidateUserCache } from '../lib/users';

type Doc = Record<string, any>;
const CS = { username: 'cs.user', role: 'cs' as const };
const ADMIN = () => ({ username: getExpectedCredentials().username, role: 'admin' as const });

function request(path: string, method = 'GET', token?: string, body?: unknown) {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Cookie: `${SESSION_COOKIE}=${token ?? ''}; cfg_pin=1234`,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const passes = (res: Response) => res.headers.get('x-middleware-next') === '1';

/** Minimal in-memory Mongo with just the user, audit and alert collections. */
async function withFakeUsers(users: Doc[], fn: (audit: Doc[]) => Promise<void>) {
  process.env.MONGO_URI ??= 'mongodb://localhost:27017/users-test';
  const audit: Doc[] = [];
  const globals = globalThis as typeof globalThis & { __mongoClient?: unknown };
  const previous = globals.__mongoClient;
  globals.__mongoClient = {
    db: () => ({
      collection: (name: string) => ({
        createIndex: async () => 'ok',
        findOne: async (q: Doc) => {
          if (name !== '_users') return null;
          const u = users.find(x => x.username === q.username);
          return u ? structuredClone(u) : null;
        },
        updateOne: async () => ({ matchedCount: 1 }),
        updateMany: async () => ({ matchedCount: 1, modifiedCount: 1 }),
        insertOne: async (doc: Doc) => { if (name === '_audit_log') audit.push(doc); return { acknowledged: true }; },
      }),
    }),
  };
  invalidateUserCache();
  try { await fn(audit); } finally { globals.__mongoClient = previous; invalidateUserCache(); }
}

test('database users log in as admin or cs; wrong passwords, disabled and leftover customer accounts are rejected', async () => {
  const users = [
    { username: 'cs.user', role: 'cs', passwordHash: await hashPassword('correct-horse') },
    { username: 'ops.admin', role: 'admin', passwordHash: await hashPassword('admin-pass-1') },
    { username: 'gone', role: 'cs', disabled: true, passwordHash: await hashPassword('whatever-1') },
    { username: 'pt.user', role: 'customer', customer: 'PT', passwordHash: await hashPassword('old-customer-1') },
  ];
  await withFakeUsers(users, async audit => {
    const res = await login(request('/api/auth/login', 'POST', undefined, { username: 'CS.User', password: 'correct-horse' }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.role, 'cs');
    assert.equal('customer' in body, false);
    const token = res.cookies.get(SESSION_COOKIE)?.value;
    assert.equal((await verifyToken(token))?.role, 'cs');
    assert.equal(res.cookies.get('cfg_pin')?.maxAge, 0);
    const info = await sessionInfo(request('/api/auth/session', 'GET', token));
    assert.equal(info.status, 200);
    assert.deepEqual(await info.json(), { username: 'cs.user', role: 'cs' });

    for (const [username, password] of [['cs.user', 'wrong'], ['nobody', 'x'], ['gone', 'whatever-1'], ['pt.user', 'old-customer-1']]) {
      assert.equal((await login(request('/api/auth/login', 'POST', undefined, { username, password }))).status, 401, username);
    }

    const dbAdmin = await login(request('/api/auth/login', 'POST', undefined, { username: 'ops.admin', password: 'admin-pass-1' }));
    assert.equal((await verifyToken(dbAdmin.cookies.get(SESSION_COOKIE)?.value))?.role, 'admin');
    const envAdmin = await login(request('/api/auth/login', 'POST', undefined, getExpectedCredentials()));
    assert.equal(envAdmin.status, 200);
    assert.equal((await verifyToken(envAdmin.cookies.get(SESSION_COOKIE)?.value))?.role, 'admin');

    await new Promise(r => setTimeout(r, 20));
    assert.ok(audit.some(e => e.action === 'login' && e.username === 'cs.user'));
    assert.ok(audit.some(e => e.action === 'login_failed' && e.username === 'cs.user' && e.ok === false));
  });
});

test('proxy: cs browses everything and may call only the on-site action APIs; admin pages and other writes are blocked', async () => {
  const token = await signToken(CS);
  for (const path of ['/', '/station/BKK-001', '/maps', '/charging', '/statistics/energy', '/api/fleet', '/api/stations', '/api/energy/export', '/api/logvector/sessions?stationId=X',
    '/config', '/config?edit=BKK-001']) {   // Station Config opens for cs; the page offers only ZeroTier + CBID
    assert.ok(passes(await proxy(request(path, 'GET', token))), path);
  }
  for (const path of ['/settings', '/users', '/audit']) {
    assert.equal((await proxy(request(path, 'GET', token))).headers.get('location'), 'http://localhost/', path);
  }
  for (const path of ['/api/users', '/api/users/someone', '/api/audit', '/api/customers', '/api/health']) {
    assert.equal((await proxy(request(path, 'GET', token))).status, 403, path);
  }
  // On-site actions (lib/roles OPERATOR_APIS) pass, exact path + method only.
  for (const [method, path] of [['PATCH', '/api/alerts'], ['POST', '/api/meter-anomalies'], ['POST', '/api/zerotier'], ['POST', '/api/vsecc-relay-reset'], ['POST', '/api/stations/network']]) {
    assert.ok(passes(await proxy(request(path, method, token))), `${method} ${path}`);
  }
  for (const [method, path] of [
    ['POST', '/api/stations/save'], ['PUT', '/api/stations/save'], ['PATCH', '/api/stations/save'], ['DELETE', '/api/stations/save'],
    ['POST', '/api/stations/delete'], ['POST', '/api/auth/config-pin'], ['POST', '/api/vsecc-reboot'],
    ['DELETE', '/api/alerts'], ['POST', '/api/alerts'], ['POST', '/api/zerotier/extra'],
  ]) {
    assert.equal((await proxy(request(path, method, token))).status, 403, `${method} ${path}`);
  }
  assert.ok(passes(await proxy(request('/api/auth/logout', 'POST', token))));
  assert.equal((await proxy(request('/api/stations'))).status, 401);

  const adminToken = await signToken(ADMIN());
  for (const [method, path] of [['GET', '/config'], ['GET', '/users'], ['POST', '/api/stations/save'], ['POST', '/api/vsecc-reboot']]) {
    assert.ok(passes(await proxy(request(path, method, adminToken))), `admin ${method} ${path}`);
  }
});

test('endpoints check the role themselves: admin-only routes refuse cs, on-site actions accept it', async () => {
  await withFakeUsers([{ username: 'cs.user', role: 'cs' }], async () => {
    const { POST: save } = await import('../app/api/stations/save/route');
    const { POST: remove } = await import('../app/api/stations/delete/route');
    const { PATCH: acknowledge } = await import('../app/api/alerts/route');
    const { GET: listUsers, POST: createUser } = await import('../app/api/users/route');
    const { GET: auditLog } = await import('../app/api/audit/route');
    const { GET: health } = await import('../app/api/health/route');
    const token = await signToken(CS);
    for (const [path, method, handler] of [
      ['/api/stations/save', 'POST', save],
      ['/api/stations/delete', 'POST', remove],
      ['/api/auth/config-pin', 'POST', unlockConfig],
      ['/api/auth/config-pin', 'GET', checkPin],
      ['/api/users', 'GET', listUsers],
      ['/api/users', 'POST', createUser],
      ['/api/audit', 'GET', auditLog],
      ['/api/health', 'GET', health],
    ] as const) {
      assert.equal((await (handler as any)(request(path, method, token, method === 'GET' ? undefined : { pin: '1234' }))).status, 403, `${method} ${path}`);
      assert.equal((await (handler as any)(request(path, method))).status, 401, `${method} ${path} anonymous`);
    }
    const ack = await acknowledge(request('/api/alerts', 'PATCH', token, { ids: ['a1'] }));
    assert.equal(ack.status, 200);
    assert.equal((await acknowledge(request('/api/alerts', 'PATCH', undefined, { ids: ['a1'] }))).status, 401);
    assert.equal(await requireOperator(request('/api/zerotier', 'POST', token)), null);
    assert.equal((await requireOperator(request('/api/zerotier', 'POST')))?.status, 401);
  });
});

test('cs changes only Display Name, ZeroTier and ChargeBox ID through /api/stations/network', async () => {
  process.env.MONGO_URI ??= 'mongodb://localhost:27017/users-test';
  const stations: Doc[] = [{ id: 'BKK-001', name: 'BKK001', displayName: 'Old Name', zerotierIp: '10.0.0.1', chargeBoxId: 'OLD', controllerType: 'vector', customer: { name: 'PT' } }];
  const perStation: Doc[] = [structuredClone(stations[0])];
  const users: Doc[] = [{ username: 'cs.user', role: 'cs' }];
  const globals = globalThis as typeof globalThis & { __mongoClient?: unknown };
  const previous = globals.__mongoClient;
  const docsOf = (name: string) => name === '_stations' ? stations : name === 'BKK001' ? perStation : [];
  globals.__mongoClient = {
    db: () => ({
      collection: (name: string) => ({
        createIndex: async () => 'ok',
        findOne: async (q: Doc) => name === '_users'
          ? structuredClone(users.find(u => u.username === q.username) ?? null)
          : structuredClone(docsOf(name).find(d => d.id === q.id) ?? null),
        updateOne: async (q: Doc, u: { $set: Doc }) => {
          const doc = docsOf(name).find(d => d.id === q.id);
          if (doc) Object.assign(doc, u.$set);
          return { matchedCount: doc ? 1 : 0 };
        },
        insertOne: async () => ({ acknowledged: true }),
      }),
    }),
  };
  invalidateUserCache();
  try {
    const { POST: network } = await import('../app/api/stations/network/route');
    const token = await signToken(CS);
    const ok = await network(request('/api/stations/network', 'POST', token, {
      id: 'BKK-001', zerotierIp: ' 8056c2e21c000001 ', chargeBoxId: ' NEW-CBID ', controllerType: 'phoenix', name: 'HACK',
    }));
    assert.equal(ok.status, 200);
    for (const doc of [stations[0], perStation[0]]) {
      assert.equal(doc.zerotierIp, '8056c2e21c000001');
      assert.equal(doc.chargeBoxId, 'NEW-CBID');
      assert.equal(doc.controllerType, 'vector');   // other fields are ignored
      assert.equal(doc.name, 'BKK001');
    }
    assert.equal((await network(request('/api/stations/network', 'POST', token, { id: 'BKK-001', chargeBoxId: 'has space' }))).status, 400);
    assert.equal((await network(request('/api/stations/network', 'POST', token, { id: 'BKK-001', zerotierIp: '10.0.0 .1' }))).status, 400);
    assert.equal((await network(request('/api/stations/network', 'POST', token, { id: 'NOPE', chargeBoxId: 'X' }))).status, 404);
    assert.equal((await network(request('/api/stations/network', 'POST', token, { id: 'BKK-001' }))).status, 400);
    assert.equal((await network(request('/api/stations/network', 'POST', undefined, { id: 'BKK-001', chargeBoxId: 'X' }))).status, 401);
    const cleared = await network(request('/api/stations/network', 'POST', token, { id: 'BKK-001', zerotierIp: '' }));
    assert.equal(cleared.status, 200);
    assert.equal(stations[0].zerotierIp, '');
    assert.equal(stations[0].chargeBoxId, 'NEW-CBID');   // omitted field left alone

    // Display Name: trimmed, inner double spaces collapsed; name / id untouched; blank or multi-line refused.
    const renamed = await network(request('/api/stations/network', 'POST', token, { id: 'BKK-001', displayName: '  บางนา  สาขา 1 ' }));
    assert.equal(renamed.status, 200);
    for (const doc of [stations[0], perStation[0]]) {
      assert.equal(doc.displayName, 'บางนา สาขา 1');
      assert.equal(doc.name, 'BKK001');
      assert.equal(doc.id, 'BKK-001');
    }
    assert.equal(stations[0].chargeBoxId, 'NEW-CBID');
    for (const bad of ['', '   ', 'a\nb', 'x'.repeat(121), 42]) {
      assert.equal((await network(request('/api/stations/network', 'POST', token, { id: 'BKK-001', displayName: bad }))).status, 400, String(bad));
    }
    assert.equal(stations[0].displayName, 'บางนา สาขา 1');
  } finally {
    globals.__mongoClient = previous;
    invalidateUserCache();
  }
});

test('disabled, deleted or role-changed users lose API access even with a still-valid token', async () => {
  const users: Doc[] = [{ username: 'cs.user', role: 'cs' }];
  await withFakeUsers(users, async () => {
    const token = await signToken(CS);
    assert.equal((await sessionInfo(request('/api/auth/session', 'GET', token))).status, 200);
    users[0].disabled = true; invalidateUserCache();
    assert.equal((await sessionInfo(request('/api/auth/session', 'GET', token))).status, 401);
    users[0].disabled = false; users[0].role = 'admin'; invalidateUserCache();
    assert.equal((await sessionInfo(request('/api/auth/session', 'GET', token))).status, 401);
    users.length = 0; invalidateUserCache();
    assert.equal((await sessionInfo(request('/api/auth/session', 'GET', token))).status, 401);
  });
});

test('expired, forged, legacy and malformed tokens are rejected', async () => {
  assert.equal(await verifyToken(await signToken(CS, Date.now() - 1)), null);
  assert.equal(await verifyToken(await signToken({ username: 'x', role: 'customer' as never })), null);  // removed role
  assert.equal(await verifyToken(await signToken({ username: 'x', role: 'viewer' as never })), null);    // unknown role
  const csToken = await signToken(CS);
  const [v, payload, sig] = csToken.split('.');
  const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  const forgedPayload = Buffer.from(JSON.stringify({ ...json, r: 'admin' })).toString('base64url');
  assert.equal(await verifyToken(`${v}.${forgedPayload}.${sig}`), null);
  assert.equal(await verifyToken(btoa(`${getExpectedCredentials().username}:${Date.now() + 1e6}:deadbeef`)), null); // old v1 format
  assert.equal(await verifyToken('garbage'), null);
});
