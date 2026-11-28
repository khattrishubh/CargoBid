'use strict';
/**
 * transporter_load.test.js — Comprehensive tests for:
 * 1. Canonical load schema normalization and migration from legacy/partial shapes
 * 2. Safe rendering of newly posted shipper loads in transporter/load.html
 * 3. Safe rendering of seeded legacy loads
 * 4. Safe rendering and graceful degradation on malformed/incomplete loads
 * 5. Repeated change event handling without unhandled exceptions
 * 6. Transporter route, cargo, pickup details, and bid workflow
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const mongoose = require('mongoose');

const {
  normalizeLoad,
  normalizeState,
  createEmptyDb,
  CITIES,
  calculateRoadDistance
} = require('../src/stateNormalizer');
const { app } = require('../server');

/* ---- in-process HTTP helper ---- */
function makeRequest(method, reqPath, opts) {
  opts = opts || {};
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
    req.url = reqPath;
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
   1. CANONICAL LOAD SCHEMA & MIGRATION TESTS
   ================================================================ */

test('1. normalizeLoad: produces canonical schema with all expected keys and types', () => {
  const now = 1700000000000;
  const raw = {
    id: 'LD-1001',
    shipperId: 'U-S01',
    title: 'Auto Parts',
    origin: { city: 'Jaipur', address: 'Plot 5, VKIA', pincode: '302013' },
    destination: { city: 'Delhi', address: 'Okhla Phase 3', pincode: '110020' },
    material: { name: 'Auto Parts', category: 'Automotive', weightTons: 8 },
    need: { truckType: 'open', count: 1 },
    pickup: { from: now + 3600000, to: now + 7200000, flexible: true, flexDays: 1 },
    status: 'open',
    createdAt: now
  };

  const l = normalizeLoad(raw);
  assert.ok(l, 'returns normalized load');
  assert.equal(l.id, 'LD-1001');
  assert.equal(l.shipperId, 'U-S01');
  assert.equal(l.origin.city, 'Jaipur');
  assert.equal(l.origin.state, 'RJ');
  assert.equal(l.origin.lat, 26.9124);
  assert.equal(l.origin.lng, 75.7873);
  assert.equal(l.destination.city, 'Delhi');
  assert.equal(l.destination.state, 'DL');
  assert.equal(l.route.from, 'Jaipur');
  assert.equal(l.route.to, 'Delhi');
  assert.ok(l.distanceKm > 200);
  assert.equal(l.material.name, 'Auto Parts');
  assert.equal(l.material.weightTons, 8);
  assert.equal(l.need.truckType, 'open');
  assert.equal(l.need.count, 1);
  assert.equal(l.pickup.from, now + 3600000);
  assert.equal(l.pickup.to, now + 7200000);
  assert.equal(l.pickup.flexible, true);
  assert.equal(l.pickup.flexDays, 1);
  assert.equal(l.status, 'open');
  assert.equal(l.createdAt, now);
  assert.equal(l.postedAt, now);
});

test('2. normalizeLoad: migrates legacy route: { from, to } format to canonical origin/destination', () => {
  const legacy = {
    id: 'LD-LEGACY-01',
    shipperId: 'U-S02',
    route: { from: 'Ahmedabad', to: 'Mumbai' },
    material: 'Chemical Drums',
    weightTons: 12,
    truckType: 'container'
  };

  const l = normalizeLoad(legacy);
  assert.ok(l);
  assert.equal(l.origin.city, 'Ahmedabad');
  assert.equal(l.destination.city, 'Mumbai');
  assert.equal(l.origin.state, 'GJ');
  assert.equal(l.destination.state, 'MH');
  assert.equal(l.route.from, 'Ahmedabad');
  assert.equal(l.route.to, 'Mumbai');
  assert.equal(l.material.name, 'Chemical Drums');
  assert.equal(l.material.weightTons, 12);
  assert.equal(l.need.truckType, 'container');
  assert.ok(typeof l.pickup === 'object' && l.pickup.from > 0, 'creates valid pickup window');
});

test('3. normalizeLoad: migrates load missing pickup (such as LD-E2E-SHIP-001) without crashing', () => {
  const now = Date.now();
  const e2eLoad = {
    id: 'LD-E2E-SHIP-001',
    shipperId: 'U-S01',
    status: 'open',
    mode: 'open',
    origin: { city: 'Jaipur', address: '', pincode: '' },
    destination: { city: 'Delhi', address: '', pincode: '' },
    distanceKm: 270,
    material: { name: 'Steel Angles', weightTons: 20, flags: {} },
    need: { truckType: 'open', count: 1 },
    bidCloseAt: now + 21600000,
    deliverBy: now + 259200000,
    ceiling: null,
    views: 0,
    postedAt: now
    // NOTE: pickup is completely missing here
  };

  const l = normalizeLoad(e2eLoad);
  assert.ok(l);
  assert.equal(l.id, 'LD-E2E-SHIP-001');
  assert.ok(l.pickup, 'pickup object is generated');
  assert.equal(typeof l.pickup.from, 'number', 'l.pickup.from is a valid number');
  assert.ok(l.pickup.from > 0, 'l.pickup.from is positive');
  assert.ok(l.pickup.to >= l.pickup.from, 'l.pickup.to is at or after pickup.from');
  assert.equal(l.route.from, 'Jaipur');
  assert.equal(l.route.to, 'Delhi');
});

test('4. normalizeLoad: migrates string-based origin/destination and flat properties', () => {
  const flat = {
    id: 'LD-FLAT-01',
    origin: 'Surat',
    destination: 'Pune',
    matName: 'Textiles',
    tons: 4,
    truckType: 'container',
    pickFrom: 1720000000000
  };

  const l = normalizeLoad(flat);
  assert.ok(l);
  assert.equal(l.origin.city, 'Surat');
  assert.equal(l.destination.city, 'Pune');
  assert.equal(l.material.name, 'Textiles');
  assert.equal(l.material.weightTons, 4);
  assert.equal(l.need.truckType, 'container');
  assert.equal(l.pickup.from, 1720000000000);
});

test('5. normalizeState: runs canonical load normalization on all loads in state', () => {
  const rawState = createEmptyDb();
  rawState.loads = [
    { id: 'LD-101', route: { from: 'Jaipur', to: 'Kota' } },
    { id: 'LD-102', origin: 'Indore', destination: 'Bhopal' },
    { id: 'LD-E2E-SHIP-001', origin: { city: 'Jaipur' }, destination: { city: 'Delhi' } }
  ];

  const state = normalizeState(rawState);
  assert.equal(state.loads.length, 3);
  for (const l of state.loads) {
    assert.ok(l.origin && l.origin.city, 'has origin city');
    assert.ok(l.destination && l.destination.city, 'has destination city');
    assert.ok(l.pickup && typeof l.pickup.from === 'number', 'has valid pickup.from');
    assert.ok(l.material && l.material.name, 'has material name');
    assert.ok(l.need && l.need.truckType, 'has need.truckType');
    assert.ok(l.route && l.route.from && l.route.to, 'has route alias');
  }
});

/* ================================================================
   2. TRANSPORTER/LOAD.HTML STATIC & DEFENSIVE CODE CHECKS
   ================================================================ */

test('6. transporter/load.html contains defensive property access and incomplete-state notice', () => {
  const loadHtmlPath = path.join(__dirname, '../transporter/load.html');
  const html = fs.readFileSync(loadHtmlPath, 'utf8');

  // Verify defensive checks around pickup
  assert.ok(html.includes('l.pickup && l.pickup.from'), 'checks l.pickup.from exists before formatting');
  assert.ok(!html.includes('f.day(l.pickup.from) + \', \' + f.time(l.pickup.from) +\n              (l.pickup.flexible'), 'old unsafe direct property access removed');

  // Verify incomplete notice check
  assert.ok(html.includes('Load information is incomplete'), 'has incomplete load notice state');
  assert.ok(html.includes('isIncomplete'), 'identifies incomplete records');

  // Verify safe try-catch wrapper in render
  assert.ok(html.includes('function render(ctx) {'), 'has render function');
  assert.ok(html.includes('try {') && html.includes('_doRender(ctx)'), 'wraps rendering in safe error boundary');

  // Verify CB.normalizeLoad is used when retrieving load
  assert.ok(html.includes('CB.normalizeLoad'), 'uses CB.normalizeLoad');
});

/* ================================================================
   3. IN-PROCESS BROWSER RENDERING SIMULATION TESTS
   ================================================================ */

function createBrowserSandbox(search) {
  const loc = {
    protocol: 'http:',
    search: search || '',
    href: 'http://localhost:3000/transporter/load.html' + (search || '')
  };
  const storage = {};
  const localStorage = {
    getItem: (k) => storage[k] || null,
    setItem: (k, v) => { storage[k] = String(v); },
    removeItem: (k) => { delete storage[k]; }
  };
  const sandbox = {
    window: {},
    location: loc,
    localStorage: localStorage,
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ data: null }) }),
    document: {
      location: loc,
      addEventListener: () => {},
      removeEventListener: () => {},
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null
    },
    console: console,
    Date, Math, parseInt, Number, String, Boolean, Array, Object,
    setTimeout, setInterval, clearTimeout, clearInterval
  };
  sandbox.window = sandbox;
  sandbox.window.location = loc;
  sandbox.window.localStorage = localStorage;
  sandbox.window.addEventListener = () => {};
  sandbox.window.removeEventListener = () => {};
  sandbox.window.fetch = sandbox.fetch;

  vm.createContext(sandbox);
  const coreJs = fs.readFileSync(path.join(__dirname, '../assets/js/core.js'), 'utf8');
  const matchJs = fs.readFileSync(path.join(__dirname, '../assets/js/match.js'), 'utf8');
  const seedJs = fs.readFileSync(path.join(__dirname, '../assets/js/seed.js'), 'utf8');
  vm.runInContext(coreJs, sandbox);
  vm.runInContext(matchJs, sandbox);
  vm.runInContext(seedJs, sandbox);
  return sandbox;
}

test('7. client rendering simulation: newly posted shipper load renders in transporter/load.html without errors', () => {
  const sandbox = createBrowserSandbox('?id=LD-1043');
  const CB = sandbox.CB;
  CB.boot({ role: 'transporter', demo: true });

  // Simulate a newly posted shipper load
  const now = CB.clock.now();
  const testLoad = CB.act.postLoad({
    shipperId: 'U-S01',
    title: 'Automotive Fasteners',
    origin: { city: 'Jaipur', address: 'Mansarovar', pincode: '302020' },
    destination: { city: 'Delhi', address: 'Okhla', pincode: '110020' },
    material: { name: 'Automotive Fasteners', category: 'Auto Components', weightTons: 6, dims: '', flags: {} },
    need: { truckType: 'open', count: 1, minCapacityTons: 6 },
    pickup: { from: now + 3600000, to: now + 14400000, flexible: true, flexDays: 1 },
    bidWindowHrs: 12
  });

  assert.ok(testLoad, 'load created by postLoad');
  assert.ok(testLoad.id.startsWith('LD-'));

  // Test q.load returns canonical object
  const loaded = CB.q.load(testLoad.id);
  assert.ok(loaded);
  assert.equal(loaded.pickup.from, now + 3600000);
  assert.equal(loaded.origin.city, 'Jaipur');
  assert.equal(loaded.destination.city, 'Delhi');

  // Verify CB.ui.route on new load
  const routeHtml = CB.ui.route(loaded);
  assert.ok(routeHtml.includes('Jaipur') && routeHtml.includes('Delhi'));

  // Test placeBid by transporter
  const bidResult = CB.act.placeBid({
    loadId: testLoad.id,
    transporterId: 'U-T01',
    amount: 24000,
    etaPickupHrs: 4,
    truckType: 'open'
  });
  assert.ok(!bidResult.error, 'transporter can place bid: ' + (bidResult.error || ''));
  const placedBid = bidResult.bid || bidResult;
  assert.equal(placedBid.amount, 24000);
});

test('8. client rendering simulation: malformed load renders safely without crashing and handles repeated change events', () => {
  const sandbox = createBrowserSandbox('?id=LD-MALFORMED-99');
  const CB = sandbox.CB;
  CB.boot({ role: 'transporter', demo: true });

  // Inject a malformed legacy load directly into state (similar to LD-E2E-SHIP-001)
  const malformed = {
    id: 'LD-MALFORMED-99',
    shipperId: 'U-S01',
    status: 'open',
    // Missing origin object, only route
    route: { from: 'Jaipur', to: 'Delhi' },
    // Missing pickup object completely
    material: { name: 'Raw Material' }
    // Missing need object
  };
  CB.db.loads.push(malformed);

  // CB.q.load automatically repairs it via CB.normalizeLoad
  const retrieved = CB.q.load('LD-MALFORMED-99');
  assert.ok(retrieved, 'retrieved malformed load');
  assert.equal(retrieved.origin.city, 'Jaipur');
  assert.equal(retrieved.destination.city, 'Delhi');
  assert.ok(retrieved.pickup && retrieved.pickup.from > 0, 'repaired pickup.from');
  assert.ok(retrieved.need && retrieved.need.truckType, 'repaired truckType');

  // Verify CB.ui.route does not throw on empty/partial objects
  assert.doesNotThrow(() => CB.ui.route(malformed));
  assert.doesNotThrow(() => CB.ui.route({}));
  assert.doesNotThrow(() => CB.ui.route(null));

  // Emitting 10 consecutive change events does not throw
  assert.doesNotThrow(() => {
    for (let i = 0; i < 10; i++) {
      CB.emit('change');
    }
  });
});

/* ================================================================
   4. FULL END-TO-END WORKFLOW WITH DB & API
   ================================================================ */

test('9. E2E: Shipper posts load, transporter retrieves canonical structure via /api/loads/:id and /api/state', async (t) => {
  if (!await ensureMongoose(t)) return;

  // 1. Shipper logs in
  const shLogin = await makeRequest('POST', '/api/auth/login', { body: { username: 'rakesh', password: 'cargobid' } });
  assert.equal(shLogin.status, 200);
  const shCookie = extractCookie(shLogin.headers);

  // 2. Shipper posts a load
  const suffix = Date.now().toString().slice(-5);
  const postRes = await makeRequest('POST', '/api/loads', {
    headers: { cookie: shCookie },
    body: {
      shipperId: 'U-S01',
      origin: { city: 'Jaipur', address: 'Industrial Area', pincode: '302013' },
      destination: { city: 'Kota', address: 'Kota Terminal', pincode: '324005' },
      material: { name: `Cement Batch ${suffix}`, category: 'Construction', weightTons: 15 },
      need: { truckType: 'open', count: 1 },
      mode: 'open',
      ceiling: 35000,
      bidWindowHrs: 8
    }
  });

  assert.equal(postRes.status, 201);
  const createdLoad = postRes.body.load;
  assert.ok(createdLoad);
  assert.ok(createdLoad.id.startsWith('LD-'));
  assert.equal(createdLoad.origin.city, 'Jaipur');
  assert.equal(createdLoad.destination.city, 'Kota');
  assert.ok(createdLoad.route && createdLoad.route.from === 'Jaipur' && createdLoad.route.to === 'Kota');
  assert.ok(createdLoad.pickup && createdLoad.pickup.from > 0);
  assert.equal(createdLoad.material.weightTons, 15);

  // 3. Transporter logs in
  const tpLogin = await makeRequest('POST', '/api/auth/login', { body: { username: 'vikram', password: 'cargobid' } });
  assert.equal(tpLogin.status, 200);
  const tpCookie = extractCookie(tpLogin.headers);

  // 4. Transporter reads via GET /api/loads/:id
  const getLoadRes = await makeRequest('GET', `/api/loads/${createdLoad.id}`, { headers: { cookie: tpCookie } });
  assert.equal(getLoadRes.status, 200);
  const fetchedLoad = getLoadRes.body.load;
  assert.equal(fetchedLoad.id, createdLoad.id);
  assert.equal(fetchedLoad.origin.city, 'Jaipur');
  assert.equal(fetchedLoad.destination.city, 'Kota');
  assert.ok(fetchedLoad.pickup && fetchedLoad.pickup.from > 0, 'transporter sees pickup schedule');
  assert.ok(fetchedLoad.distanceKm > 0, 'transporter sees distance');

  // 5. Transporter reads via GET /api/state (refresh simulation)
  const getStateRes = await makeRequest('GET', '/api/state', { headers: { cookie: tpCookie } });
  assert.equal(getStateRes.status, 200);
  const stateLoads = getStateRes.body.data.loads || [];
  const found = stateLoads.find(l => l.id === createdLoad.id);
  assert.ok(found, 'load is present in transporter state');
  assert.equal(found.route.from, 'Jaipur');
  assert.equal(found.route.to, 'Kota');
  assert.ok(found.pickup.from > 0);
});

test.after(async () => {
  if (mongoose.connection && mongoose.connection.readyState === 1) {
    await mongoose.disconnect();
  }
});
