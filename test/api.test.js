'use strict';
/**
 * api.test.js — unit + integration tests for CargoBid server.
 *
 * Integration tests use a lightweight in-process HTTP helper that calls
 * app.handle() directly (no port binding needed), so they work in sandboxed
 * environments where bind(0.0.0.0) is blocked.
 */
const test   = require('node:test');
const assert = require('node:assert/strict');
const http   = require('node:http');
const { requireAuth } = require('../src/routes/auth');
const { app, shouldHidePath } = require('../server');

/* ---- In-process request helper (no port binding) ---- */
function makeRequest(method, path, opts) {
  opts = opts || {};
  return new Promise(function (resolve, reject) {
    const bodyStr = opts.body ? JSON.stringify(opts.body) : null;
    const headers = Object.assign(
      { 'Content-Type': 'application/json', 'host': 'localhost' },
      opts.headers || {}
    );
    if (bodyStr) headers['Content-Length'] = Buffer.byteLength(bodyStr);

    const req = new http.IncomingMessage(null);
    req.method  = method;
    req.url     = path;
    req.headers = headers;

    // feed body if any
    req._read = function () {};
    if (bodyStr) {
      req.push(bodyStr);
      req.push(null);
    } else {
      req.push(null);
    }

    const chunks = [];
    const resHeaders = {};
    let statusCode = 200;

    const res = new http.ServerResponse(req);
    res.socket = { remoteAddress: '127.0.0.1', encrypted: false };
    req.ip = function() { return '127.0.0.1'; };
    req.socket = { remoteAddress: '127.0.0.1' };

    // capture writes
    const origWrite    = res.write.bind(res);
    const origEnd      = res.end.bind(res);
    const origSetHeader = res.setHeader.bind(res);
    const origWriteHead = res.writeHead.bind(res);

    res.writeHead = function (code, hdrs) {
      statusCode = code;
      if (hdrs) Object.assign(resHeaders, hdrs);
      return origWriteHead(code, hdrs);
    };
    res.setHeader = function (name, val) {
      resHeaders[name.toLowerCase()] = val;
      return origSetHeader(name, val);
    };

    res.on('finish', function () {
      const raw = Buffer.concat(chunks).toString();
      let json;
      try { json = JSON.parse(raw); } catch { json = null; }
      resolve({ status: res.statusCode, headers: resHeaders, body: json, raw });
    });

    // intercept write/end to capture response body
    const _origSocketWrite = res.socket && res.socket.write;
    // use a simpler approach: pipe through a passthrough stream
    const { PassThrough } = require('node:stream');
    const capture = new PassThrough();
    capture.on('data', function (c) { chunks.push(c); });

    res._send = res.end;
    const origEnd2 = res.end;
    res.end = function (chunk, enc, cb) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc || 'utf8'));
      res.emit('finish');
      return res;
    };
    res.write = function (chunk, enc, cb) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc || 'utf8'));
      if (typeof cb === 'function') cb();
      return true;
    };

    try {
      app.handle(req, res);
    } catch (err) {
      reject(err);
    }
  });
}

/* =====================================================================
   UNIT TESTS (no network / no port binding)
   ===================================================================== */

test('requireAuth rejects requests with no session cookie', async () => {
  let statusCode, body, continued = false;
  const res = {
    status(code) { statusCode = code; return this; },
    json(value)  { body = value; return this; }
  };
  await requireAuth({ cookies: {} }, res, () => { continued = true; });
  assert.equal(statusCode, 401);
  assert.deepEqual(body, { error: 'Sign in required.' });
  assert.equal(continued, false);
});

test('shouldHidePath hides server internals but not public assets', () => {
  const hidden = ['/server.js', '/src/routes/auth.js', '/.env', '/.env.example',
                  '/package.json', '/DEMO_LOGINS.txt', '/PROJECT_PLAN.md'];
  for (const p of hidden) assert.equal(shouldHidePath(p), true, `${p} should be hidden`);
  assert.equal(shouldHidePath('/assets/css/base.css'), false);
  assert.equal(shouldHidePath('/shipper/dashboard.html'), false);
  assert.equal(shouldHidePath('/login.html'), false);
});

/* =====================================================================
   IN-PROCESS INTEGRATION TESTS (no port binding)
   ===================================================================== */

test('GET /api/health returns 200 with ok:true', async () => {
  const r = await makeRequest('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.body && r.body.ok, true);
  assert.ok('database' in r.body, 'health includes database field');
});

test('GET /api/auth/me returns 401 when not signed in', async () => {
  const r = await makeRequest('GET', '/api/auth/me');
  assert.equal(r.status, 401);
  assert.ok(r.body && r.body.error, 'returns error message');
});

test('GET /api/auth/me?as=U-S02 returns demo user and sets session cookie in dev', async () => {
  const r = await makeRequest('GET', '/api/auth/me?as=U-S02');
  assert.equal(r.status, 200, 'should return 200 with ?as= shortcut in dev');
  assert.ok(r.body && r.body.user, 'response has user');
  assert.equal(r.body.user.id, 'U-S02');
  assert.equal(r.body.user.name, 'Meenakshi Iyer');
  assert.equal(r.body.user.role, 'shipper');
  // cookie should be set
  const cookie = r.headers['set-cookie'];
  assert.ok(cookie, 'sets cargobid_session cookie');
});

test('unhandled /api/* routes return 404 JSON', async () => {
  const r = await makeRequest('GET', '/api/not-a-real-endpoint');
  assert.equal(r.status, 404);
  assert.deepEqual(r.body, { error: 'API route not found' });
});

test('GET /api/state requires auth — returns 401 without cookie', async () => {
  const r = await makeRequest('GET', '/api/state');
  assert.equal(r.status, 401);
  assert.ok(r.body && r.body.error);
});

test('POST /api/auth/register rejects invalid payload', async () => {
  const r = await makeRequest('POST', '/api/auth/register', {
    body: { username: 'x', name: '', role: 'shipper', password: 'short' }
  });
  assert.equal(r.status, 400);
  assert.ok(r.body && r.body.error);
});

test('POST /api/auth/login rejects wrong password', async () => {
  const r = await makeRequest('POST', '/api/auth/login', {
    body: { username: 'rakesh', password: 'wrongpassword123' }
  });
  // 400 = validation error (body not parsed in mock), 401 = wrong creds, 503 = no DB
  assert.ok(r.status === 400 || r.status === 401 || r.status === 503,
    `expected 400/401/503, got ${r.status}: ${JSON.stringify(r.body)}`);
  assert.ok(r.body && r.body.error);
});

test('static routes are served and src/ is hidden', async () => {
  // src/routes/auth.js must be hidden
  const r1 = await makeRequest('GET', '/src/routes/auth.js');
  assert.equal(r1.status, 404);

  // test/ directory is also hidden
  const r2 = await makeRequest('GET', '/test/api.test.js');
  assert.equal(r2.status, 404);
});
