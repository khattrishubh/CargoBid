'use strict';
/**
 * workflow.test.js — end-to-end workflow tests using in-process requests
 * (no port binding — works in sandboxed environments).
 *
 * DB-dependent tests skip gracefully when MongoDB is unreachable.
 */
const test     = require('node:test');
const assert   = require('node:assert/strict');
const http     = require('node:http');
const mongoose = require('mongoose');
const { app }  = require('../server');

/* ---- in-process request helper (no port binding) ---- */
function makeRequest(method, path, opts) {
  opts = opts || {};
  return new Promise(function (resolve, reject) {
    const bodyStr = opts.body ? JSON.stringify(opts.body) : null;
    const baseHeaders = { 'content-type': 'application/json', 'host': 'localhost' };
    // merge caller headers (lowercased so Node's cookie parser sees them)
    const callerHeaders = opts.headers || {};
    const normalizedCallerHeaders = {};
    for (const k of Object.keys(callerHeaders)) normalizedCallerHeaders[k.toLowerCase()] = callerHeaders[k];
    const headers = Object.assign(baseHeaders, normalizedCallerHeaders);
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
      let json; try { json = JSON.parse(Buffer.concat(chunks).toString()); } catch { json = null; }
      const resHeaders = {};
      try {
        const h = res.getHeaders ? res.getHeaders() : {};
        for (const [k, v] of Object.entries(h)) resHeaders[k.toLowerCase()] = v;
      } catch (_) {}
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

/* Extract the bare name=value part from a set-cookie header */
function extractCookie(headers) {
  const raw = headers['set-cookie'];
  const val = Array.isArray(raw) ? raw[0] : raw;
  return val ? val.split(';')[0] : null;
}

function dbConnected() {
  return mongoose.connection.readyState === 1;
}

async function ensureMongoose(t) {
  if (dbConnected()) return true;
  if (!process.env.MONGODB_URI) { t.skip('MONGODB_URI not set; skipping DB test'); return false; }
  try { await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 3000 }); }
  catch { mongoose.connection.readyState = 0; t.skip('MongoDB unreachable; skipping DB test'); return false; }
  return dbConnected();
}

/* ---- state fixtures ---- */
function fullState(overrides) {
  return Object.assign({
    v: 1,
    clock: { t: Date.now(), speed: 1 },
    session: { userId: 'U-S01' },
    seq: { load: 1040, bid: 8800, trip: 200, thread: 500, msg: 9000, review: 700, notif: 4000, truck: 300, dispute: 100 },
    users: [
      { id: 'U-S01', role: 'shipper',     name: 'Rakesh Sharma', company: 'Sharma Steel Traders', city: 'Jaipur', avatarSeed: 'U-S01' },
      { id: 'U-T01', role: 'transporter', name: 'Vikram Singh',  company: 'Singh Roadways',       city: 'Jaipur', avatarSeed: 'U-T01' }
    ],
    shippers:     [{ userId: 'U-S01', gstin: '', loadsPosted: 0, rating: null, sector: 'Steel', featured: false, memberSince: 1640000000000, blurb: '' }],
    transporters: [{ userId: 'U-T01', verified: false, radiusKm: 400, fleetSize: 1, memberSince: 1650000000000, blurb: '',
                     homeBase: 'Jaipur', currentCity: 'Jaipur', availableFrom: 0,
                     docs: { gst: 'none', pan: 'none', rc: 'none' }, docRefs: {},
                     ratings: { punctuality: 0, cargoSafety: 0, communication: 0, count: 0 },
                     deliveries: 0, onTimeDeliveries: 0, lateDeliveries: 0, onTimeRate: 0,
                     cancellations: 0, noShows: 0, bidsPlaced: 0, bidsWon: 0, reliability: 0, truckTypes: [] }],
    trucks:  [{ id: 'TK-1', ownerId: 'U-T01', regNo: 'RJ14CA1234', type: 'open', capacityTons: 20, status: 'idle', bodyFt: 32, currentCity: 'Jaipur' }],
    loads: [], bids: [], threads: [], messages: [], trips: [], reviews: [], notifs: [], events: [], disputes: []
  }, overrides);
}

function openLoad(id, shipperId) {
  const now = Date.now();
  return {
    id, shipperId, status: 'open', mode: 'open',
    origin:      { city: 'Jaipur', address: 'VKIA Phase 1', pincode: '302013' },
    destination: { city: 'Delhi',  address: 'Okhla Phase 3', pincode: '110020' },
    route:       { from: 'Jaipur', to: 'Delhi' },
    distanceKm: 270,
    material:    { name: 'Steel Angles', weightTons: 20, flags: {} },
    need:        { truckType: 'open', count: 1, minCapacityTons: 20 },
    pickup:      { from: now + 7200000, to: now + 21600000, flexible: false, flexDays: 0 },
    bidCloseAt:  now + 21600000,
    deliverBy:   now + 259200000,
    ceiling:     null, views: 0, postedAt: now, createdAt: now
  };
}

/* ================================================================
   UNIT-LEVEL SESSION TEST (no DB needed)
   ================================================================ */

test('session cookie is set on login and accepted by /auth/me', async () => {
  // Auth via dev shortcut (no DB needed when disconnected)
  const r1 = await makeRequest('GET', '/api/auth/me?as=U-S01');
  assert.equal(r1.status, 200);
  assert.equal(r1.body.user.id, 'U-S01');
  assert.equal(r1.body.user.role, 'shipper');

  const cookie = extractCookie(r1.headers);
  assert.ok(cookie, 'session cookie set');

  // Use cookie on a second /auth/me call (no ?as= this time)
  const r2 = await makeRequest('GET', '/api/auth/me', { headers: { cookie } });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.user.id, 'U-S01');
});

test('session persists across multiple /auth/me calls (simulated page navigation)', async () => {
  const r1 = await makeRequest('GET', '/api/auth/me?as=meenakshi');
  assert.equal(r1.status, 200);
  const cookie = extractCookie(r1.headers);
  assert.ok(cookie);

  for (let i = 0; i < 3; i++) {
    const r = await makeRequest('GET', '/api/auth/me', { headers: { cookie } });
    assert.equal(r.status, 200, `call ${i + 1} should return 200`);
    assert.equal(r.body.user.id, 'U-S02', `should still be Meenakshi on call ${i + 1}`);
    assert.equal(r.body.user.role, 'shipper');
  }
});

test('role-based access: shipper token is accepted, returns shipper role', async () => {
  const r = await makeRequest('GET', '/api/auth/me?as=rakesh');
  assert.equal(r.status, 200);
  assert.equal(r.body.user.role, 'shipper');
});

test('role-based access: transporter token is accepted, returns transporter role', async () => {
  const r = await makeRequest('GET', '/api/auth/me?as=vikram');
  assert.equal(r.status, 200);
  assert.equal(r.body.user.role, 'transporter');
});

test('GET /api/state requires valid session (no cookie → 401)', async () => {
  const r = await makeRequest('GET', '/api/state');
  assert.equal(r.status, 401);
});

test('POST /api/auth/register rejects username shorter than 3 chars', async () => {
  const r = await makeRequest('POST', '/api/auth/register', {
    body: { username: 'ab', name: 'Test User', role: 'shipper', password: 'testpassword123' }
  });
  assert.equal(r.status, 400);
  assert.ok(r.body && r.body.error);
});

test('POST /api/auth/register rejects password shorter than 10 chars', async () => {
  const r = await makeRequest('POST', '/api/auth/register', {
    body: { username: 'validuser', name: 'Test User', role: 'shipper', password: 'short' }
  });
  assert.equal(r.status, 400);
  assert.ok(r.body && r.body.error);
});

test('POST /api/auth/register rejects invalid role', async () => {
  const r = await makeRequest('POST', '/api/auth/register', {
    body: { username: 'validuser', name: 'Test User', role: 'admin', password: 'validpassword123' }
  });
  assert.equal(r.status, 400);
  assert.ok(r.body && r.body.error);
});

/* ================================================================
   DB INTEGRATION TESTS (skip when MongoDB is unreachable)
   ================================================================ */

test('GET /api/state enriches sparse user records with profiles from DB', async (t) => {
  if (!await ensureMongoose(t)) return;

  const authRes = await makeRequest('GET', '/api/auth/me?as=U-S01');
  const cookie = extractCookie(authRes.headers);
  assert.ok(cookie, 'auth cookie required');

  // Fetch current state/revision first
  const curRes = await makeRequest('GET', '/api/state', { headers: { cookie } });
  const revision = curRes.ok ? (curRes.body && curRes.body.revision) : undefined;

  // Save state with a sparse user record (id + role only, no name)
  const sparseState = fullState({ users: [{ id: 'U-S01', role: 'shipper' }], session: { userId: 'U-S01' } });
  await makeRequest('PUT', '/api/state', { headers: { cookie }, body: { data: sparseState, revision } });

  // Fetch back — server should enrich from Users collection
  const getRes = await makeRequest('GET', '/api/state', { headers: { cookie } });
  assert.equal(getRes.status, 200);
  const user = (getRes.body.data.users || []).find(u => u && u.id === 'U-S01');
  assert.ok(user, 'U-S01 present in returned users');
  assert.ok(user.name, `user.name should be enriched, got: ${JSON.stringify(user)}`);
  assert.equal(user.name, 'Rakesh Sharma');
});

test('GET /api/state clears session pointing to non-existent user', async (t) => {
  if (!await ensureMongoose(t)) return;

  const authRes = await makeRequest('GET', '/api/auth/me?as=U-S01');
  const cookie = extractCookie(authRes.headers);
  assert.ok(cookie);

  // Fetch current revision
  const curRes = await makeRequest('GET', '/api/state', { headers: { cookie } });
  const revision = curRes.body && curRes.body.revision;

  const badState = fullState({ session: { userId: 'U-DOESNOTEXIST-abc' } });
  const putRes = await makeRequest('PUT', '/api/state', { headers: { cookie }, body: { data: badState, revision } });
  assert.equal(putRes.status, 200, 'PUT should succeed');

  const getRes = await makeRequest('GET', '/api/state', { headers: { cookie } });
  assert.equal(getRes.status, 200);
  assert.ok(!getRes.body.data.session.userId, 'stale session should be cleared');
});

test('shipper posts a load — transporter can see it in shared state', async (t) => {
  if (!await ensureMongoose(t)) return;

  // Shipper logs in
  const shipperAuth = await makeRequest('POST', '/api/auth/login', {
    body: { username: 'rakesh', password: 'cargobid' }
  });
  assert.equal(shipperAuth.status, 200, 'shipper login');
  const shipperCookie = extractCookie(shipperAuth.headers);

  // Get current revision
  const curRes = await makeRequest('GET', '/api/state', { headers: { cookie: shipperCookie } });
  const revision = curRes.body && curRes.body.revision;

  // Save state with a new load
  const load = openLoad('LD-E2E-SHIP-001', 'U-S01');
  const stateWithLoad = fullState({ loads: [load] });
  const putRes = await makeRequest('PUT', '/api/state', {
    headers: { cookie: shipperCookie },
    body: { data: stateWithLoad, revision }
  });
  assert.equal(putRes.status, 200, 'PUT state with load');

  // Transporter logs in and reads state
  const tpAuth = await makeRequest('POST', '/api/auth/login', {
    body: { username: 'vikram', password: 'cargobid' }
  });
  assert.equal(tpAuth.status, 200, 'transporter login');
  const tpCookie = extractCookie(tpAuth.headers);

  const getRes = await makeRequest('GET', '/api/state', { headers: { cookie: tpCookie } });
  assert.equal(getRes.status, 200);
  const found = (getRes.body.data.loads || []).find(l => l.id === 'LD-E2E-SHIP-001');
  assert.ok(found, 'transporter can see the posted load');
  assert.equal(found.status, 'open');
  assert.equal(found.origin.city, 'Jaipur');
  assert.equal(found.destination.city, 'Delhi');
});

test('transporter places a bid — shipper sees it after refresh', async (t) => {
  if (!await ensureMongoose(t)) return;

  const shipperAuth = await makeRequest('POST', '/api/auth/login', { body: { username: 'rakesh', password: 'cargobid' } });
  const shipperCookie = extractCookie(shipperAuth.headers);

  const tpAuth = await makeRequest('POST', '/api/auth/login', { body: { username: 'vikram', password: 'cargobid' } });
  const tpCookie = extractCookie(tpAuth.headers);

  // Get current state
  const curRes = await makeRequest('GET', '/api/state', { headers: { cookie: shipperCookie } });
  const { revision, data } = curRes.body;

  const bid = { id: 'BD-E2E-BID-001', loadId: 'LD-E2E-SHIP-001', transporterId: 'U-T01',
                amount: 45000, status: 'active', placedAt: Date.now() };
  const stateWithBid = Object.assign({}, data, {
    bids: [...(data.bids || []), bid],
    session: { userId: 'U-T01' }
  });
  const putRes = await makeRequest('PUT', '/api/state', {
    headers: { cookie: tpCookie }, body: { data: stateWithBid, revision }
  });
  assert.equal(putRes.status, 200);

  // Shipper refreshes
  const getRes = await makeRequest('GET', '/api/state', { headers: { cookie: shipperCookie } });
  const foundBid = (getRes.body.data.bids || []).find(b => b.id === 'BD-E2E-BID-001');
  assert.ok(foundBid, 'shipper sees the bid');
  assert.equal(foundBid.amount, 45000);
});

test('profile update via PUT /api/auth/profile persists name and city', async (t) => {
  if (!await ensureMongoose(t)) return;

  const authRes = await makeRequest('POST', '/api/auth/login', { body: { username: 'rakesh', password: 'cargobid' } });
  assert.equal(authRes.status, 200, 'login');
  const cookie = extractCookie(authRes.headers);

  const updateRes = await makeRequest('PUT', '/api/auth/profile', {
    headers: { cookie },
    body: { name: 'Rakesh Sharma Updated', company: 'Sharma Steel v2', city: 'Jaipur' }
  });
  assert.equal(updateRes.status, 200, 'profile update');
  assert.equal(updateRes.body.user.name, 'Rakesh Sharma Updated');
  assert.equal(updateRes.body.user.company, 'Sharma Steel v2');

  // Verify it persisted: /auth/me should return new name
  const meRes = await makeRequest('GET', '/api/auth/me', { headers: { cookie } });
  assert.equal(meRes.status, 200);
  assert.equal(meRes.body.user.name, 'Rakesh Sharma Updated');

  // Restore original name
  await makeRequest('PUT', '/api/auth/profile', { headers: { cookie }, body: { name: 'Rakesh Sharma', company: 'Sharma Steel Traders' } });
});

test('POST /api/auth/register then login works end-to-end', async (t) => {
  if (!await ensureMongoose(t)) return;

  const unique = 'testuser' + Date.now().toString(36);
  const regRes = await makeRequest('POST', '/api/auth/register', {
    body: { username: unique, name: 'Test Shipper', role: 'shipper', password: 'securepassword123', city: 'Mumbai' }
  });
  assert.equal(regRes.status, 201, 'registration should return 201');
  assert.ok(regRes.body && regRes.body.user, 'register returns user');
  assert.equal(regRes.body.user.role, 'shipper');
  assert.ok(regRes.body.user.id, 'user has id');
  const regCookie = extractCookie(regRes.headers);
  assert.ok(regCookie, 'register sets session cookie');

  // Duplicate username should fail
  const dupRes = await makeRequest('POST', '/api/auth/register', {
    body: { username: unique, name: 'Dup', role: 'transporter', password: 'securepassword456' }
  });
  assert.equal(dupRes.status, 409, 'duplicate username → 409');

  // Login with the new credentials
  const loginRes = await makeRequest('POST', '/api/auth/login', {
    body: { username: unique, password: 'securepassword123' }
  });
  assert.equal(loginRes.status, 200, 'login with new account');
  assert.equal(loginRes.body.user.name, 'Test Shipper');
});

test.after(async () => {
  if (mongoose.connection && mongoose.connection.readyState === 1) {
    await mongoose.disconnect();
  }
});
