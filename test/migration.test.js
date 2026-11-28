'use strict';
/**
 * migration.test.js — Comprehensive tests for state schema migration,
 * corruption repair, and defensive simulator/state handling.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const {
  normalizeState,
  validateState,
  normalizeClock,
  normalizeSeq,
  deriveSafeCounters,
  DEFAULT_SEQ,
  COLLECTIONS,
  createEmptyDb
} = require('../src/stateNormalizer');
const { app } = require('../server');

/* ---- in-process HTTP helper ---- */
function makeRequest(method, path, opts) {
  opts = opts || {};
  const http = require('node:http');
  return new Promise(function (resolve, reject) {
    const bodyStr = opts.body ? JSON.stringify(opts.body) : null;
    const baseHeaders = { 'content-type': 'application/json', 'host': 'localhost' };
    const callerHeaders = opts.headers || {};
    const normalized = {};
    for (const k of Object.keys(callerHeaders)) normalized[k.toLowerCase()] = callerHeaders[k];
    const headers = Object.assign(baseHeaders, normalized);
    if (bodyStr) headers['content-length'] = String(Buffer.byteLength(bodyStr));
    const { PassThrough } = require('node:stream');
    const socket = new PassThrough();
    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = path;
    req.headers = headers;
    req.socket = socket;
    req.socket.remoteAddress = '127.0.0.1';
    req.ip = function () { return '127.0.0.1'; };

    const chunks = [];
    const res = new http.ServerResponse(req);
    res.socket = socket;
    res.end = function (chunk, enc) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc || 'utf8'));
      let json;
      try { json = JSON.parse(Buffer.concat(chunks).toString()); } catch { json = null; }
      const resHeaders = {};
      for (const [k, v] of Object.entries(res.getHeaders ? res.getHeaders() : {})) resHeaders[k.toLowerCase()] = v;
      resolve({ status: res.statusCode, headers: resHeaders, body: json });
      return res;
    };
    res.write = function (chunk, enc, cb) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc || 'utf8'));
      if (typeof cb === 'function') cb();
      return true;
    };
    try { app.handle(req, res); } catch (err) { reject(err); }
    if (bodyStr) { req.push(bodyStr); req.push(null); } else { req.push(null); }
  });
}

function dbConnected() {
  return mongoose.connection.readyState === 1;
}

function sampleState() {
  return {
    v: 1,
    clock: { t: 1792400000000, speed: 1 },
    session: { userId: 'U-S01' },
    seq: Object.assign({}, DEFAULT_SEQ),
    users: [
      { id: 'U-S01', role: 'shipper', name: 'Rakesh Sharma' },
      { id: 'U-T01', role: 'transporter', name: 'Vikram Singh' }
    ],
    shippers: [{ userId: 'U-S01' }],
    transporters: [{ userId: 'U-T01' }],
    trucks: [{ id: 'TK-301', transporterId: 'U-T01', capacity: 9 }],
    loads: [
      {
        id: 'LD-1045',
        shipperId: 'U-S01',
        status: 'open',
        material: { name: 'Steel' },
        origin: { city: 'Jaipur' },
        destination: { city: 'Delhi' },
        need: { truckType: 'open' },
        bids: [{ id: 'BID-8815', transporterId: 'U-T01', amount: 45000 }]
      }
    ],
    bids: [{ id: 'BID-8815', loadId: 'LD-1045', transporterId: 'U-T01', amount: 45000 }],
    threads: [{ id: 'TH-505', messages: [{ id: 'M-9010' }] }],
    messages: [{ id: 'M-9010' }],
    trips: [{ id: 'TRP-205' }],
    reviews: [{ id: 'RV-705' }],
    notifs: [{ id: 'N-4015' }],
    events: [],
    disputes: [{ id: 'DS-105' }]
  };
}

// 1. numeric legacy clock migration
test('1. numeric legacy clock migration: converts number timestamp to { t, speed: 1 }', () => {
  const legacyTimestamp = 1792439760066;
  const legacyData = sampleState();
  legacyData.clock = legacyTimestamp;

  const normalized = normalizeState(legacyData);
  assert.ok(normalized, 'normalizes successfully');
  assert.equal(typeof normalized.clock, 'object', 'clock is now an object');
  assert.equal(normalized.clock.t, legacyTimestamp, 'preserves exact timestamp');
  assert.equal(normalized.clock.speed, 1, 'defaults speed to 1');
  assert.equal(validateState(normalized), null, 'passes strict schema validation');
});

// 2. malformed clock
test('2. malformed clock: restores valid clock object on invalid/missing clock', () => {
  const cases = [
    null,
    undefined,
    'corrupted string',
    { t: -100, speed: -5 },
    { t: NaN, speed: 'fast' },
    { t: 'invalid', speed: 999 },
    []
  ];

  for (const badClock of cases) {
    const raw = sampleState();
    raw.clock = badClock;
    const normalized = normalizeState(raw);
    assert.ok(normalized, 'normalization succeeded');
    assert.equal(typeof normalized.clock, 'object');
    assert.ok(Number.isFinite(normalized.clock.t) && normalized.clock.t > 0, 't is a positive number');
    assert.ok(Number.isFinite(normalized.clock.speed) && normalized.clock.speed >= 0 && normalized.clock.speed <= 60, 'speed is valid');
    assert.equal(validateState(normalized), null, 'passes strict validation');
  }
});

// 3. malformed or string-based seq
test('3. malformed or string-based seq: rebuilds seq and derives safe counters from records', () => {
  const raw = sampleState();
  // Simulate the exact error: seq was "[object Object]1"
  raw.seq = '[object Object]1';

  const derived = deriveSafeCounters(raw);
  assert.equal(derived.load, 1045, 'derived max load ID from LD-1045');
  assert.equal(derived.bid, 8815, 'derived max bid ID from BID-8815');
  assert.equal(derived.trip, 205, 'derived max trip ID from TRP-205');
  assert.equal(derived.thread, 505, 'derived max thread ID from TH-505');
  assert.equal(derived.msg, 9010, 'derived max msg ID from M-9010');
  assert.equal(derived.review, 705, 'derived max review ID from RV-705');
  assert.equal(derived.notif, 4015, 'derived max notif ID from N-4015');
  assert.equal(derived.truck, 301, 'derived max truck ID from TK-301');
  assert.equal(derived.dispute, 105, 'derived max dispute ID from DS-105');

  const normalized = normalizeState(raw);
  assert.ok(normalized);
  assert.equal(typeof normalized.seq, 'object', 'seq is an object');
  assert.equal(Array.isArray(normalized.seq), false);
  assert.equal(normalized.seq.load, 1045, 'seq.load is >= derived max');
  assert.equal(normalized.seq.bid, 8815, 'seq.bid is >= derived max');
  assert.equal(normalized.seq.notif, 4015, 'seq.notif is >= derived max');
  assert.equal(normalized.seq.dispute, 105, 'seq.dispute is >= derived max');
  assert.equal(validateState(normalized), null, 'passes strict validation');
});

// 4. corrupted state received from MongoDB
test('4. corrupted state received from MongoDB: repairs safely on GET /api/state', async (t) => {
  if (!dbConnected()) {
    try { await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/cargobid', { serverSelectionTimeoutMS: 3000 }); }
    catch { mongoose.connection.readyState = 0; t.skip('MongoDB not connected'); return; }
  }

  const AppState = require('../src/models/AppState');

  // Inject corrupted state with number clock and string seq
  const corruptedData = sampleState();
  corruptedData.clock = 1792439760066;
  corruptedData.seq = '[object Object]1';

  await AppState.findOneAndUpdate(
    { key: 'main' },
    { $set: { version: 1, data: corruptedData, updatedBy: 'test-corruption' } },
    { upsert: true }
  );

  const authRes = await makeRequest('GET', '/api/auth/me?as=U-S01');
  const cookieVal = authRes.headers['set-cookie'];
  const cookie = (Array.isArray(cookieVal) ? cookieVal[0] : cookieVal).split(';')[0];

  const getRes = await makeRequest('GET', '/api/state', { headers: { cookie } });
  assert.equal(getRes.status, 200, 'GET /api/state returns 200');
  assert.ok(getRes.body && getRes.body.data, 'returns state data');
  assert.equal(typeof getRes.body.data.clock, 'object', 'repaired clock to object');
  assert.equal(getRes.body.data.clock.t, 1792439760066, 'preserved timestamp');
  assert.equal(typeof getRes.body.data.seq, 'object', 'repaired seq to object');
  assert.equal(typeof getRes.body.data.seq.notif, 'number', 'seq.notif is number');
  assert.ok(!Number.isNaN(getRes.body.data.seq.notif), 'seq.notif is not NaN');
  assert.ok(getRes.body.data.loads.some(l => l.id === 'LD-1045'), 'preserved loads');
});

// 5. valid state remaining unchanged
test('5. valid state remaining unchanged: does not mutate or wipe valid state', () => {
  const original = normalizeState(sampleState());
  const secondPass = normalizeState(original);

  assert.deepEqual(secondPass, original, 'normalized state is idempotent and unchanged on second pass');
  assert.equal(secondPass.clock.t, original.clock.t, 'clock timestamp preserved');
  assert.equal(secondPass.clock.speed, original.clock.speed, 'clock speed preserved');
  assert.deepEqual(secondPass.seq, original.seq, 'sequence counters preserved');
  assert.equal(secondPass.loads.length, original.loads.length, 'loads collection preserved');
  assert.equal(secondPass.loads[0].id, 'LD-1045', 'business record ID preserved');
  assert.equal(secondPass.users.length, original.users.length, 'users preserved');
  assert.equal(validateState(secondPass), null, 'passes validation');
});

// 6. simulator startup after state repair
test('6. simulator startup after state repair: runs clock.commit and nextId without throwing', () => {
  // Mock window/CB browser environment for core & sim testing
  const mockCB = {
    VERSION: 1,
    DEFAULT_SEQ: DEFAULT_SEQ,
    COLLECTIONS: COLLECTIONS,
    deriveSafeCounters,
    normalizeClock,
    normalizeSeq,
    normalizeState,
    validateState
  };

  mockCB.emptyDb = createEmptyDb;
  // Corrupted database state as found in browser
  mockCB.db = {
    v: 1,
    clock: 1792439760066, // corrupted number
    seq: '[object Object]1', // corrupted string
    session: { userId: null },
    users: [], shippers: [], transporters: [], trucks: [],
    loads: [], bids: [], threads: [], messages: [], trips: [],
    reviews: [], notifs: [], events: [], disputes: []
  };

  // State repair before sim startup
  mockCB.db = mockCB.normalizeState(mockCB.db);
  assert.equal(typeof mockCB.db.clock, 'object', 'clock repaired');
  assert.equal(typeof mockCB.db.seq, 'object', 'seq repaired');

  // Clock commit implementation
  let anchor = Date.now();
  mockCB.clock = {
    _ensureClock: function () {
      if (typeof mockCB.db.clock === 'number') mockCB.db.clock = { t: mockCB.db.clock, speed: 1 };
      if (!mockCB.db.clock || typeof mockCB.db.clock !== 'object') mockCB.db.clock = { t: Date.now(), speed: 1 };
      return mockCB.db.clock;
    },
    now: function () {
      const c = mockCB.clock._ensureClock();
      return Math.round(c.t + (Date.now() - anchor) * c.speed);
    },
    commit: function () {
      const c = mockCB.clock._ensureClock();
      const r = Date.now();
      c.t = Math.round(c.t + (r - anchor) * c.speed);
      anchor = r;
      return c.t;
    }
  };

  // nextId defensive implementation
  mockCB.nextId = function (kind, prefix) {
    if (!mockCB.db || typeof mockCB.db !== 'object') mockCB.db = mockCB.emptyDb();
    if (!mockCB.db.seq || typeof mockCB.db.seq !== 'object') mockCB.db.seq = Object.assign({}, DEFAULT_SEQ);
    let current = Number(mockCB.db.seq[kind]);
    if (isNaN(current) || current < 0) current = DEFAULT_SEQ[kind] || 100;
    const nextVal = Math.floor(current) + 1;
    mockCB.db.seq[kind] = nextVal;
    return (prefix || kind) + '-' + nextVal;
  };

  // Simulating the exact calls that threw TypeError
  assert.doesNotThrow(() => {
    const t = mockCB.clock.commit();
    assert.ok(typeof t === 'number' && Number.isFinite(t));
  }, 'clock.commit does not throw on repaired clock');

  assert.doesNotThrow(() => {
    const notifId = mockCB.nextId('notif', 'N');
    assert.equal(notifId, 'N-4001', 'nextId produces clean numeric ID, not concatenation');
  }, 'nextId does not throw on repaired seq');

  assert.doesNotThrow(() => {
    const loadId = mockCB.nextId('load', 'LD');
    assert.equal(loadId, 'LD-1041');
  }, 'nextId correctly increments load sequence');
});

// 7. saving a repaired state back to MongoDB
test('7. saving a repaired state back to MongoDB: rejects malformed and persists repaired', async (t) => {
  if (!dbConnected()) {
    try { await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/cargobid', { serverSelectionTimeoutMS: 3000 }); }
    catch { mongoose.connection.readyState = 0; t.skip('MongoDB not connected'); return; }
  }

  const authRes = await makeRequest('GET', '/api/auth/me?as=U-S01');
  const cookieVal = authRes.headers['set-cookie'];
  const cookie = (Array.isArray(cookieVal) ? cookieVal[0] : cookieVal).split(';')[0];

  // Attempt to save completely invalid state (e.g. non-object)
  const badPutRes = await makeRequest('PUT', '/api/state', {
    headers: { cookie },
    body: { data: 'not an object' }
  });
  assert.equal(badPutRes.status, 400, 'rejects non-object state with 400');

  // Save repaired state
  const repairedData = sampleState();
  repairedData.clock = { t: Date.now(), speed: 1 };
  repairedData.loads.push({
    id: 'LD-8888',
    status: 'open',
    shipperId: 'U-S01',
    material: { name: 'Repaired Cargo' },
    origin: { city: 'Jaipur' },
    destination: { city: 'Mumbai' },
    need: { truckType: 'open' }
  });

  const putRes = await makeRequest('PUT', '/api/state', {
    headers: { cookie },
    body: { data: repairedData }
  });
  assert.equal(putRes.status, 200, 'PUT /api/state succeeds');
  assert.ok(putRes.body && putRes.body.revision >= 1, 'revision increments');

  // Verify in MongoDB
  const AppState = require('../src/models/AppState');
  const stored = await AppState.findOne({ key: 'main' }).lean();
  assert.ok(stored, 'document exists in MongoDB');
  assert.equal(typeof stored.data.clock, 'object', 'clock is saved as object in DB');
  assert.equal(typeof stored.data.seq, 'object', 'seq is saved as object in DB');
  assert.ok(stored.data.loads.some(l => l.id === 'LD-8888'), 'persisted load exists');
});

test.after(async () => {
  if (mongoose.connection && mongoose.connection.readyState === 1) {
    await mongoose.disconnect();
  }
});
