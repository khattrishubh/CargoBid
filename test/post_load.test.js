'use strict';
/**
 * post_load.test.js — comprehensive tests for the shipper "Post a Load" workflow:
 * - Geolocation endpoint & reverse geocoding fallback
 * - POST /api/loads authentication and role authorization
 * - Payload validation and deduplication
 * - Persistence in MongoDB AppState
 * - Visibility in transporter marketplace and bidding
 * - Database error handling (503)
 * - HTML structure & client validation in shipper/post-load.html
 */
const test     = require('node:test');
const assert   = require('node:assert/strict');
const http     = require('node:http');
const fs       = require('node:fs');
const path     = require('node:path');
const mongoose = require('mongoose');
const { app }  = require('../server');

/* ---- in-process request helper (no port binding needed) ---- */
function makeRequest(method, reqPath, opts) {
  opts = opts || {};
  return new Promise(function (resolve, reject) {
    const bodyStr = opts.body ? JSON.stringify(opts.body) : null;
    const baseHeaders = { 'content-type': 'application/json', 'host': 'localhost' };
    const callerHeaders = opts.headers || {};
    const normalizedCallerHeaders = {};
    for (const k of Object.keys(callerHeaders)) normalizedCallerHeaders[k.toLowerCase()] = callerHeaders[k];
    const headers = Object.assign(baseHeaders, normalizedCallerHeaders);
    if (bodyStr) headers['content-length'] = String(Buffer.byteLength(bodyStr));

    const { PassThrough } = require('node:stream');
    const socket = new PassThrough();
    const req = new http.IncomingMessage(socket);
    req.method  = method;
    req.url     = reqPath;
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

/* ================================================================
   1. GEOLOCATION & REVERSE GEOCODING PROXY
   ================================================================ */

test('GET /api/auth/geocode requires authenticated session and lat/lon params', async (t) => {
  if (!await ensureMongoose(t)) return;

  // 1. Unauthenticated -> 401
  const unauthRes = await makeRequest('GET', '/api/auth/geocode');
  assert.equal(unauthRes.status, 401);

  // Authenticate as shipper Rakesh
  const shLogin = await makeRequest('POST', '/api/auth/login', { body: { username: 'rakesh', password: 'cargobid' } });
  const cookie = extractCookie(shLogin.headers);

  // 2. Authenticated but missing query parameters -> 400
  const noParamsRes = await makeRequest('GET', '/api/auth/geocode', { headers: { cookie } });
  assert.equal(noParamsRes.status, 400);
  assert.ok(noParamsRes.body.error);

  // 3. Valid coordinates near Jaipur (26.9124, 75.7873) -> 200 with geocoded info
  const geoRes = await makeRequest('GET', '/api/auth/geocode?lat=26.9124&lon=75.7873', { headers: { cookie } });
  assert.equal(geoRes.status, 200);
  assert.ok(geoRes.body.city, 'should return city name');
  assert.ok(geoRes.body.city.toLowerCase().includes('jaipur'));
  assert.equal(geoRes.body.lat, 26.9124);
  assert.equal(geoRes.body.lng, 75.7873);
});

/* ================================================================
   2. POST /api/loads AUTHENTICATION & ROLE CHECKS
   ================================================================ */

test('POST /api/loads rejects unauthenticated requests with 401', async () => {
  const res = await makeRequest('POST', '/api/loads', {
    body: { originCity: 'Jaipur', destinationCity: 'Delhi', truckType: 'open', count: 1, materialName: 'Steel', weightTons: 8 }
  });
  assert.equal(res.status, 401);
});

test('POST /api/loads rejects transporter user with 403', async (t) => {
  if (!await ensureMongoose(t)) return;
  // Login as transporter Vikram
  const tpLogin = await makeRequest('POST', '/api/auth/login', {
    body: { username: 'vikram', password: 'cargobid' }
  });
  assert.equal(tpLogin.status, 200);
  const cookie = extractCookie(tpLogin.headers);

  const res = await makeRequest('POST', '/api/loads', {
    headers: { cookie },
    body: { originCity: 'Jaipur', destinationCity: 'Delhi', truckType: 'open', count: 1, materialName: 'Steel', weightTons: 8 }
  });
  assert.equal(res.status, 403);
  assert.ok(res.body.error.includes('Only signed-in shippers'));
});

test('POST /api/loads rejects shipper attempting to create load for another shipper ID', async (t) => {
  if (!await ensureMongoose(t)) return;
  // Login as shipper Rakesh (U-S01)
  const shLogin = await makeRequest('POST', '/api/auth/login', {
    body: { username: 'rakesh', password: 'cargobid' }
  });
  assert.equal(shLogin.status, 200);
  const cookie = extractCookie(shLogin.headers);

  const res = await makeRequest('POST', '/api/loads', {
    headers: { cookie },
    body: {
      shipperId: 'U-S02', // Mismatch! Rakesh is U-S01
      originCity: 'Jaipur',
      destinationCity: 'Delhi',
      truckType: 'open',
      count: 1,
      materialName: 'Steel',
      weightTons: 8
    }
  });
  assert.equal(res.status, 403);
  assert.ok(res.body.error.includes('Cannot post loads for another shipper'));
});

/* ================================================================
   3. POST /api/loads PAYLOAD VALIDATION
   ================================================================ */

test('POST /api/loads rejects missing or invalid fields with 400', async (t) => {
  if (!await ensureMongoose(t)) return;
  const shLogin = await makeRequest('POST', '/api/auth/login', {
    body: { username: 'rakesh', password: 'cargobid' }
  });
  const cookie = extractCookie(shLogin.headers);

  // Same pickup and delivery city
  const sameCityRes = await makeRequest('POST', '/api/loads', {
    headers: { cookie },
    body: { originCity: 'Jaipur', destinationCity: 'Jaipur', truckType: 'open', count: 1, materialName: 'Steel', weightTons: 8 }
  });
  assert.equal(sameCityRes.status, 400);
  assert.ok(sameCityRes.body.error.includes('Pickup and delivery locations must be different'));

  // Zero weight
  const zeroWeightRes = await makeRequest('POST', '/api/loads', {
    headers: { cookie },
    body: { originCity: 'Jaipur', destinationCity: 'Delhi', truckType: 'open', count: 1, materialName: 'Steel', weightTons: 0 }
  });
  assert.equal(zeroWeightRes.status, 400);
  assert.ok(zeroWeightRes.body.error.includes('Weight must be greater than zero'));

  // Missing truck type
  const missingTruckRes = await makeRequest('POST', '/api/loads', {
    headers: { cookie },
    body: { originCity: 'Jaipur', destinationCity: 'Delhi', count: 1, materialName: 'Steel', weightTons: 8 }
  });
  assert.equal(missingTruckRes.status, 400);
  assert.ok(missingTruckRes.body.error.includes('Truck type is required'));
});

/* ================================================================
   4. SUCCESSFUL LOAD CREATION, DEDUPLICATION & PERSISTENCE
   ================================================================ */

test('POST /api/loads creates load, saves to MongoDB AppState, and returns 201', async (t) => {
  if (!await ensureMongoose(t)) return;
  const shLogin = await makeRequest('POST', '/api/auth/login', {
    body: { username: 'rakesh', password: 'cargobid' }
  });
  const cookie = extractCookie(shLogin.headers);

  const payload = {
    shipperId: 'U-S01',
    origin: {
      city: 'Jaipur',
      address: 'Plot 42, Vishwakarma Industrial Area',
      pincode: '302013',
      lat: 26.9124,
      lng: 75.7873
    },
    destination: {
      city: 'Mumbai',
      address: 'JNPT Port Area, Nhava Sheva',
      pincode: '400707',
      lat: 18.9499,
      lng: 72.9511
    },
    material: {
      name: 'Auto Components',
      category: 'Auto Parts',
      weightTons: 8
    },
    need: {
      truckType: 'open',
      count: 1
    },
    mode: 'open',
    ceiling: 65000,
    bidWindowHrs: 24
  };

  const createRes = await makeRequest('POST', '/api/loads', {
    headers: { cookie },
    body: payload
  });

  assert.equal(createRes.status, 201, 'returns 201 on success');
  assert.equal(createRes.body.ok, true);
  const load = createRes.body.load;
  assert.ok(load, 'returns created load object');
  assert.ok(load.id.startsWith('LD-'), 'generated valid load id');
  assert.equal(load.shipperId, 'U-S01');
  assert.equal(load.status, 'open');
  assert.equal(load.origin.city, 'Jaipur');
  assert.equal(load.origin.address, 'Plot 42, Vishwakarma Industrial Area');
  assert.equal(load.origin.pincode, '302013');
  assert.equal(load.origin.lat, 26.9124);
  assert.equal(load.origin.lng, 75.7873);
  assert.equal(load.destination.city, 'Mumbai');
  assert.equal(load.material.name, 'Auto Components');
  assert.equal(load.material.weightTons, 8);
  assert.equal(load.need.truckType, 'open');
  assert.equal(load.need.count, 1);
  assert.equal(load.ceiling, 65000);
  assert.ok(load.distanceKm > 1000, 'calculated road distance between Jaipur and Mumbai');

  // Verify Deduplication (immediate retry with exact payload within 30s)
  const dupRes = await makeRequest('POST', '/api/loads', {
    headers: { cookie },
    body: payload
  });
  assert.equal(dupRes.status, 200, 'returns 200 for duplicate submission');
  assert.equal(dupRes.body.duplicate, true);
  assert.equal(dupRes.body.load.id, load.id, 'returns the existing load without creating duplicate');

  // Verify persistence via GET /api/loads/:id
  const getLoadRes = await makeRequest('GET', `/api/loads/${load.id}`, { headers: { cookie } });
  assert.equal(getLoadRes.status, 200);
  assert.equal(getLoadRes.body.load.id, load.id);

  // Verify persistence via GET /api/loads
  const getAllLoadsRes = await makeRequest('GET', '/api/loads', { headers: { cookie } });
  assert.equal(getAllLoadsRes.status, 200);
  const foundInList = getAllLoadsRes.body.loads.find(l => l.id === load.id);
  assert.ok(foundInList, 'load exists in /api/loads');

  // Verify persistence via GET /api/state (which powers the frontend)
  const getStateRes = await makeRequest('GET', '/api/state', { headers: { cookie } });
  assert.equal(getStateRes.status, 200);
  const foundInState = (getStateRes.body.data.loads || []).find(l => l.id === load.id);
  assert.ok(foundInState, 'load persisted in AppState data.loads');
  assert.equal(foundInState.id, load.id);

  // Verify notifications were created for transporters
  const notifs = getStateRes.body.data.notifs || [];
  const loadNotif = notifs.find(n => n.targetId === load.id && n.type === 'load_posted');
  assert.ok(loadNotif, 'notification generated for new load');
});

/* ================================================================
   5. TRANSPORTER MARKETPLACE VISIBILITY & BIDDING
   ================================================================ */

test('transporter can view new load in marketplace and place a bid', async (t) => {
  if (!await ensureMongoose(t)) return;

  // Shipper posts load
  const shLogin = await makeRequest('POST', '/api/auth/login', { body: { username: 'rakesh', password: 'cargobid' } });
  const shCookie = extractCookie(shLogin.headers);
  const createRes = await makeRequest('POST', '/api/loads', {
    headers: { cookie: shCookie },
    body: {
      originCity: 'Jaipur',
      destinationCity: 'Delhi',
      materialName: 'TMT Steel Bars',
      weightTons: 8,
      truckType: 'open',
      count: 1,
      ceiling: 35000
    }
  });
  assert.equal(createRes.status, 201);
  const newLoad = createRes.body.load;

  // Transporter logs in
  const tpLogin = await makeRequest('POST', '/api/auth/login', { body: { username: 'vikram', password: 'cargobid' } });
  const tpCookie = extractCookie(tpLogin.headers);

  // Transporter fetches state
  const tpStateRes = await makeRequest('GET', '/api/state', { headers: { cookie: tpCookie } });
  assert.equal(tpStateRes.status, 200);
  const marketLoad = (tpStateRes.body.data.loads || []).find(l => l.id === newLoad.id);
  assert.ok(marketLoad, 'transporter sees the new load in state');
  assert.equal(marketLoad.status, 'open');

  // Transporter places a bid
  const currentRevision = tpStateRes.body.revision;
  const bidId = 'BD-TEST-' + Date.now();
  const newBid = {
    id: bidId,
    loadId: newLoad.id,
    transporterId: 'U-T01',
    amount: 32000,
    status: 'active',
    truckId: 'TK-1',
    placedAt: Date.now()
  };
  const updatedData = Object.assign({}, tpStateRes.body.data, {
    bids: [...(tpStateRes.body.data.bids || []), newBid]
  });

  const putRes = await makeRequest('PUT', '/api/state', {
    headers: { cookie: tpCookie },
    body: { data: updatedData, revision: currentRevision }
  });
  assert.equal(putRes.status, 200, 'bid submitted successfully');

  // Shipper refreshes state and sees the bid
  const shStateRes = await makeRequest('GET', '/api/state', { headers: { cookie: shCookie } });
  assert.equal(shStateRes.status, 200);
  const foundBid = (shStateRes.body.data.bids || []).find(b => b.id === bidId);
  assert.ok(foundBid, 'shipper sees the placed bid on their load');
  assert.equal(foundBid.amount, 32000);
  assert.equal(foundBid.loadId, newLoad.id);
});

/* ================================================================
   6. DATABASE DISCONNECTED (503)
   ================================================================ */

test('POST /api/loads returns 503 when database is disconnected', async () => {
  // Login with dev shortcut token
  const devAuth = await makeRequest('GET', '/api/auth/me?as=U-S01');
  const cookie = extractCookie(devAuth.headers);

  // Temporarily stub mongoose readyState to 0 (disconnected)
  Object.defineProperty(mongoose.connection, 'readyState', { value: 0, writable: true, configurable: true });

  try {
    const res = await makeRequest('POST', '/api/loads', {
      headers: { cookie },
      body: { originCity: 'Jaipur', destinationCity: 'Delhi', materialName: 'Steel', weightTons: 8, truckType: 'open' }
    });
    assert.equal(res.status, 503);
    assert.ok(res.body.error.includes('Database is disconnected'));
  } finally {
    delete mongoose.connection.readyState;
  }
});

/* ================================================================
   7. POST-LOAD HTML & CLIENT INTEGRATION CHECKS
   ================================================================ */

test('shipper/post-load.html contains geolocation button, status feedback, and coordinates', () => {
  const htmlPath = path.join(__dirname, '../shipper/post-load.html');
  const html = fs.readFileSync(htmlPath, 'utf8');

  // Geolocation button
  assert.ok(html.includes('id="btn-detect-loc"'), 'includes Detect my location button');
  assert.ok(html.includes('Detect my location'), 'button text present');

  // Status message
  assert.ok(html.includes('id="detect-loc-msg"'), 'includes location detection status message');

  // Hidden coordinate fields
  assert.ok(html.includes('name="originLat"'), 'includes originLat hidden input');
  assert.ok(html.includes('name="originLng"'), 'includes originLng hidden input');

  // Submission to /loads via CB.api.request
  assert.ok(html.includes("CB.api.request('/loads'"), 'calls CB.api.request for /loads');
  assert.ok(html.includes('load.html?id='), 'navigates to load detail after success');
  assert.ok(html.includes('id="pl-post"'), 'has submit button #pl-post');
});

test.after(async () => {
  if (mongoose.connection && mongoose.connection.readyState === 1) {
    await mongoose.disconnect();
  }
});
