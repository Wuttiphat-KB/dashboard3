import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { getExpectedCredentials, signToken, SESSION_COOKIE } from '../lib/auth';
import { canViewStation } from '../lib/stationAccess';

type Doc = Record<string, unknown>;

function matches(doc: Doc, query: Doc): boolean {
  return Object.entries(query).every(([key, value]) => {
    if (key === '$or') return (value as Doc[]).some(part => matches(doc, part));
    const actual = key.split('.').reduce<unknown>((obj, part) => (obj as Doc | undefined)?.[part], doc);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.entries(value as Doc).every(([op, expected]) => {
        if (op === '$in') return (expected as unknown[]).includes(actual);
        if (op === '$gte') return String(actual) >= String(expected);
        if (op === '$lte') return String(actual) <= String(expected);
        if (op === '$exists') return (actual !== undefined) === expected;
        return false;
      });
    }
    return actual === value;
  });
}

// The 'customer' role (stations limited by station.customer.name) was removed 2026-12-17:
// admin and cs both see every station, whatever its customer.
test('cs sees every station across lists, details, alerts, energy and statistics', async () => {
  process.env.MONGO_URI = 'mongodb://localhost:27017/station-visibility-test';
  const stations = [
    { id: 'PT-1', name: 'PT-STATION', customer: { name: 'PT' }, mqttTopics: {} },
    { id: 'OTHER-1', name: 'OTHER-STATION', customer: { name: 'PTG' }, mqttTopics: {} },
    { id: 'UNASSIGNED', name: 'UNASSIGNED', mqttTopics: {} },
  ];
  const data = new Map<string, Doc[]>([
    ['Station._users', [{ username: 'cs.user', role: 'cs' }]],
    ['Station._stations', stations],
    ['Station._alerts', [
      { id: 'pt-alert', stationId: 'PT-1', acknowledged: false },
      { id: 'other-alert', stationId: 'OTHER-1', acknowledged: false },
    ]],
    ['Station._peak_hourly', [
      { stationId: 'PT-1', date: '2026-10-12', hourOfDay: 8, kwh: 10 },
      { stationId: 'OTHER-1', date: '2026-10-12', hourOfDay: 8, kwh: 90 },
    ]],
    ['Station._charge_daily', [
      { stationId: 'PT-1', date: '2026-10-12', head1: { sessions: 1, totalKwh: 5 } },
      { stationId: 'OTHER-1', date: '2026-10-12', head1: { sessions: 9, totalKwh: 99 } },
    ]],
  ]);
  const globals = globalThis as typeof globalThis & { __mongoClient?: unknown };
  const previousClient = globals.__mongoClient;
  globals.__mongoClient = {
    db: (dbName: string) => ({
      collection: (name: string) => {
        const docs = data.get(`${dbName}.${name}`) ?? [];
        return {
          findOne: async (query: Doc = {}) => docs.find(doc => matches(doc, query)) ?? null,
          find: (query: Doc = {}) => {
            let rows = docs.filter(doc => matches(doc, query));
            const cursor = {
              sort: () => cursor,
              maxTimeMS: () => cursor,
              limit: (count: number) => { rows = rows.slice(0, count); return cursor; },
              toArray: async () => structuredClone(rows),
            };
            return cursor;
          },
          listCollections: () => ({ toArray: async () => [] }),
        };
      },
      listCollections: () => ({ toArray: async () => [] }),
    }),
  };
  try {
    const { GET: list } = await import('../app/api/stations/route');
    const { GET: fleet } = await import('../app/api/fleet/route');
    const { GET: dashboard } = await import('../app/api/dashboard/[id]/route');
    const { GET: alerts } = await import('../app/api/alerts/route');
    const { GET: energy } = await import('../app/api/energy/route');
    const { GET: peakHours } = await import('../app/api/statistics/peak-hours/route');
    const { invalidateStationsCache } = await import('../lib/stationsCache');
    const { invalidateFleetCache } = await import('../lib/fleetCache');
    invalidateStationsCache();
    invalidateFleetCache();
    const csToken = await signToken({ username: 'cs.user', role: 'cs' });
    const adminToken = await signToken({ username: getExpectedCredentials().username, role: 'admin' });
    const req = (path: string, token = csToken) => new NextRequest(`http://localhost${path}`, {
      headers: { Cookie: `${SESSION_COOKIE}=${token}` },
    });
    const ids = (rows: Doc[]) => rows.map(st => String(st.id)).sort();

    assert.deepEqual(ids(await (await list(req('/api/stations'))).json()), ['OTHER-1', 'PT-1', 'UNASSIGNED']);
    assert.deepEqual(ids(await (await list(req('/api/stations', adminToken))).json()), ['OTHER-1', 'PT-1', 'UNASSIGNED']);
    assert.deepEqual(ids((await (await fleet(req('/api/fleet'))).json()).map((row: { station: Doc }) => row.station)), ['OTHER-1', 'PT-1', 'UNASSIGNED']);

    for (const id of ['OTHER-1', 'UNASSIGNED', 'PT-STATION']) {
      const res = await dashboard(req(`/api/dashboard/${id}`), { params: Promise.resolve({ id }) });
      assert.equal(res.status, 200, id);
    }
    assert.deepEqual((await (await alerts(req('/api/alerts?unack=1'))).json()).map((a: Doc) => a.id).sort(), ['other-alert', 'pt-alert']);
    const dates = 'start=2026-10-12&end=2026-10-12';
    assert.equal((await (await energy(req(`/api/energy?stationId=OTHER-1&${dates}`))).json())[0].head1.totalKwh, 99);
    const stats = await (await peakHours(req('/api/statistics/peak-hours?from=2026-10-12&to=2026-10-12'))).json();
    assert.equal(stats.totals.totalKwh, 100);
    assert.equal(stats.totals.stationCount, 2);

    assert.equal((await list(new NextRequest('http://localhost/api/stations'))).status, 401);
    assert.equal(canViewStation({ role: 'cs' }, { customer: { name: 'PTG' } }), true);
    assert.equal(canViewStation({ role: 'customer' as never }, { customer: { name: 'PT' } }), false);
    assert.equal(canViewStation({ role: 'admin' }, null), false);
  } finally {
    globals.__mongoClient = previousClient;
  }
});
