import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { signToken, SESSION_COOKIE, getExpectedCredentials } from '../lib/auth';
import {
  normalizeQrCodes, qrCodeForHead, qrFileName, validateQrCodes,
  QR_CODE_MAX_HEADS, QR_CODE_MAX_LENGTH,
} from '../lib/chargerQr';

test('validateQrCodes accepts blank/valid lists and rejects bad ones', () => {
  for (const ok of [
    undefined, [], [''], ['  '], ['https://app.example.com/c/EGAT-BKK-003-1', 'EGAT-BKK-003-2'],
    ['ตู้ชาร์จ บางนา หัว 1'], ['x'.repeat(QR_CODE_MAX_LENGTH)], Array(QR_CODE_MAX_HEADS).fill('A'),
  ]) {
    assert.equal(validateQrCodes(ok), null, `expected ${JSON.stringify(ok)} to be valid`);
  }
  for (const bad of [
    null, 'abc', 123, {}, [123], [null], ['x'.repeat(QR_CODE_MAX_LENGTH + 1)],
    ['line1\nline2'], ['tab\there'], Array(QR_CODE_MAX_HEADS + 1).fill('A'),
  ]) {
    assert.notEqual(validateQrCodes(bad), null, `expected ${JSON.stringify(bad)} to be rejected`);
  }
});

test('normalizeQrCodes trims, keeps only the station heads and drops trailing blanks', () => {
  assert.deepEqual(normalizeQrCodes([' A ', ' B '], 2), ['A', 'B']);
  assert.deepEqual(normalizeQrCodes(['A', 'B'], 1), ['A']);          // heads reduced 2 → 1
  assert.deepEqual(normalizeQrCodes(['A', '  '], 2), ['A']);
  assert.deepEqual(normalizeQrCodes(['', 'B'], 2), ['', 'B']);       // head 1 empty, head 2 set
  assert.deepEqual(normalizeQrCodes(['', ' '], 2), []);
  assert.deepEqual(normalizeQrCodes(undefined, 2), []);
  assert.equal(qrCodeForHead(['A', 'B'], 2), 'B');
  assert.equal(qrCodeForHead(['A'], 2), '');
  assert.equal(qrCodeForHead(undefined, 1), '');
  assert.equal(qrFileName('684-200-101', 'PHRAE-HUB', 1), 'qrcode_684-200-101.png');
  assert.equal(qrFileName('https://app.example.com/c/1', 'BKK-003', 1), 'qrcode_BKK-003_head1.png');
  assert.equal(qrFileName('บางนา 1', 'บางนา 1', 2), 'qrcode_1_head2.png');
  assert.equal(qrFileName('a b', '', 1), 'qrcode_station_head1.png');
});

test('QR codes survive station add, reload, edit and clearing, and bad values are rejected', async () => {
  process.env.MONGO_URI = 'mongodb://localhost:27017/chargerqr-test';
  process.env.CONFIG_PIN = '';
  type Doc = Record<string, unknown>;
  const collections = new Map<string, Doc[]>();
  const collection = (name: string) => {
    if (!collections.has(name)) collections.set(name, []);
    const docs = collections.get(name)!;
    return {
      findOne: async (query: Doc) => docs.find(doc => Object.entries(query).every(([key, value]) => doc[key] === value)) ?? null,
      find: () => {
        const cursor = { maxTimeMS: () => cursor, toArray: async () => docs.map(doc => structuredClone(doc)) };
        return cursor;
      },
      updateOne: async (query: Doc, update: { $set: Doc }) => {
        const existing = docs.find(doc => doc.id === query.id);
        if (existing) Object.assign(existing, structuredClone(update.$set));
        else docs.push(structuredClone(update.$set));
      },
    };
  };
  const globals = globalThis as typeof globalThis & { __mongoClient?: unknown };
  const previousClient = globals.__mongoClient;
  globals.__mongoClient = { db: () => ({ collection }) };

  try {
    const { POST } = await import('../app/api/stations/save/route');
    const { GET } = await import('../app/api/stations/route');
    const { invalidateStationsCache } = await import('../lib/stationsCache');
    invalidateStationsCache();
    const token = await signToken({ username: getExpectedCredentials().username, role: 'admin' as const });
    const read = () => GET(new NextRequest('http://localhost/api/stations', { headers: { Cookie: `${SESSION_COOKIE}=${token}` } }));
    const save = (doc: Doc) => POST(new NextRequest('http://localhost/api/stations/save', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `${SESSION_COOKIE}=${token}` }, body: JSON.stringify(doc),
    }));
    const stored = async () => (await (await read()).json())[0].qrCodes;

    const station = { id: 'TEST-QR', name: 'TEST-QR', chargerHeads: 2, qrCodes: [' https://app.example.com/c/1 ', 'EGAT-QR-2'] };
    const added = await save(station);
    assert.equal(added.status, 200);
    assert.deepEqual(collections.get(station.name)?.[0].qrCodes, ['https://app.example.com/c/1', 'EGAT-QR-2']);
    assert.deepEqual(collections.get('_stations')?.[0].qrCodes, ['https://app.example.com/c/1', 'EGAT-QR-2']);
    assert.deepEqual(await stored(), ['https://app.example.com/c/1', 'EGAT-QR-2']);

    assert.equal((await save({ ...station, qrCodes: ['', 'EGAT-QR-2b'] })).status, 200);
    assert.deepEqual(await stored(), ['', 'EGAT-QR-2b']);

    // Clients that don't send the field (older pages) must not erase saved codes.
    assert.equal((await save({ id: station.id, name: station.name })).status, 200);
    assert.deepEqual(await stored(), ['', 'EGAT-QR-2b']);

    // Invalid values are refused and leave the saved codes untouched.
    for (const qrCodes of [null, 'text', [42], ['a\nb'], ['x'.repeat(QR_CODE_MAX_LENGTH + 1)], Array(QR_CODE_MAX_HEADS + 1).fill('A')]) {
      assert.equal((await save({ ...station, qrCodes })).status, 400, `expected 400 for ${JSON.stringify(qrCodes)}`);
    }
    assert.deepEqual(await stored(), ['', 'EGAT-QR-2b']);

    // Empty list clears them.
    assert.equal((await save({ ...station, qrCodes: [] })).status, 200);
    assert.deepEqual(await stored(), []);
  } finally {
    globals.__mongoClient = previousClient;
  }
});
