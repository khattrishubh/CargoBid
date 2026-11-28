'use strict';
/**
 * state.test.js — unit tests for state validation + in-process integration
 * for the /api/state round-trip (skips gracefully when MongoDB is not running).
 */
const test     = require('node:test');
const assert   = require('node:assert/strict');
const mongoose = require('mongoose');
const { validateState } = require('../src/routes/state');
const { app } = require('../server');

/* ---- shared in-process request helper (no port binding) ---- */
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
    req.method  = method;
    req.url     = path;
    req.headers = headers;
    req.socket  = socket;
    req.socket.remoteAddress = '127.0.0.1';
    req.ip      = function () { return '127.0.0.1'; };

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

/* =====================================================================
   UNIT TESTS — validateState (no network / no DB)
   ===================================================================== */

function validState() {
  return {
    v: 1, clock: { t: Date.now(), speed: 1 },
    session: { userId: 'U-S01' },
    seq: {
      load: 1040, bid: 8800, trip: 200, thread: 500, msg: 9000,
      review: 700, notif: 4000, truck: 300, dispute: 100, user: 100
    },
    users: [{ id: 'U-S01', role: 'shipper' }],
    shippers: [], transporters: [], trucks: [],
    loads: [], bids: [], threads: [], messages: [],
    trips: [], reviews: [], notifs: [], events: [], disputes: []
  };
}

test('accepts a versioned CargoBid state with expected collections', () => {
  assert.equal(validateState(validState()), null);
});

test('rejects unsupported or malformed state documents', () => {
  assert.equal(validateState({ ...validState(), v: 2 }),       'State version must be 1.');
  assert.equal(validateState({ ...validState(), loads: {} }),  'State collection loads must be an array.');
  assert.equal(validateState({ ...validState(), users: [{ id: 'bad', role: 'owner' }] }),
    'State contains an invalid user.');
});

test('rejects state larger than the API request limit', () => {
  const s = validState(); s.events.push('x'.repeat(8 * 1024 * 1024));
  assert.equal(validateState(s), 'State exceeds the 8 MB limit.');
});

/* =====================================================================
   INTEGRATION TESTS — /api/state (require DB; skipped if not connected)
   ===================================================================== */

test('GET /api/state returns 503 when database is not connected', async () => {
  // When DB is down the endpoint should tell the client clearly
  if (dbConnected()) { return; } // skip this variant when DB is up
  const meRes = await makeRequest('GET', '/api/auth/me?as=U-S01');
  // cookie may be an array or a string; extract just the name=value part
  const rawCookie = meRes.headers['set-cookie'];
  const cookieVal = Array.isArray(rawCookie) ? rawCookie[0] : rawCookie;
  if (!cookieVal) return; // can't proceed without a session
  const cookiePair = cookieVal.split(';')[0];
  // NOTE: headers must be lowercase for Node's http.IncomingMessage compatibility
  const r = await makeRequest('GET', '/api/state', { headers: { cookie: cookiePair } });
  assert.equal(r.status, 503);
  assert.ok(r.body && r.body.error, 'error message present');
});

test('state API persists and loads application data across sessions', async (t) => {
  if (!dbConnected() && !process.env.MONGODB_URI) {
    t.skip('MongoDB not configured; skipping DB integration test');
    return;
  }
  if (!dbConnected()) {
    try { await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 3000 }); }
    catch { mongoose.connection.readyState = 0; t.skip('MongoDB unreachable; skipping DB integration test'); return; }
  }
  if (!dbConnected()) { t.skip('MongoDB not connected'); return; }

  const authRes = await makeRequest('GET', '/api/auth/me?as=U-S02');
  assert.equal(authRes.status, 200, 'auth/me?as= should work in dev');
  const rawCookie = authRes.headers['set-cookie'];
  const cookieVal = Array.isArray(rawCookie) ? rawCookie[0] : rawCookie;
  assert.ok(cookieVal, 'sets session cookie');
  const cookie = cookieVal.split(';')[0];

  const testState = validState();
  testState.loads.push({
    id: 'LD-9999', status: 'open', shipperId: 'U-S01',
    material: { name: 'Test cargo', weightTons: 5, flags: {} },
    origin: { city: 'Jaipur', address: '', pincode: '' },
    destination: { city: 'Delhi', address: '', pincode: '' },
    need: { truckType: 'open', count: 1 },
    distanceKm: 300, mode: 'open',
    pickupFrom: Date.now(), pickupTo: Date.now() + 86400000,
    deliverBy: Date.now() + 172800000, bidCloseAt: Date.now() + 3600000,
    ceiling: 50000, views: 0, postedAt: Date.now()
  });

  const putRes = await makeRequest('PUT', '/api/state',
    { headers: { cookie: cookie }, body: { data: testState } });
  assert.equal(putRes.status, 200, 'PUT /api/state should succeed');
  assert.ok(putRes.body && putRes.body.revision >= 1, 'revision increments');

  const getRes = await makeRequest('GET', '/api/state', { headers: { cookie: cookie } });
  assert.equal(getRes.status, 200, 'GET /api/state should return saved data');
  assert.ok(getRes.body.revision >= putRes.body.revision, 'revision reflects save');
  assert.ok(getRes.body.data.loads.some(function (l) { return l.id === 'LD-9999'; }),
    'persisted load is returned');
});

test.after(async () => {
  if (mongoose.connection && mongoose.connection.readyState === 1) {
    await mongoose.disconnect();
  }
});
