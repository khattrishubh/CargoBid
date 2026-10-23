'use strict';
require('dotenv').config();
const path = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const { authRouter, requireAuth } = require('./src/routes/auth');
const stateRouter = require('./src/routes/state');
const loadsRouter = require('./src/routes/loads');

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  if (req.path.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const origin = req.get('origin');
    if (origin && origin !== `${req.protocol}://${req.get('host')}`) return res.status(403).json({ error: 'Cross-origin request denied.' });
  }
  next();
});
app.use(express.json({ limit: '8mb', strict: true }));
app.use((req, res, next) => {
  const cookies = {};
  const raw = String(req.headers.cookie || '');
  if (raw) {
    for (const part of raw.split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const i = trimmed.indexOf('=');
      if (i === -1) continue;
      const key = trimmed.slice(0, i).trim();
      const val = trimmed.slice(i + 1).trim();
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  req.cookies = cookies;
  next();
});
app.use('/api/auth', authRouter);
app.get('/api/health', (req, res) => res.json({ ok: true, database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected' }));
app.use('/api/state', requireAuth, stateRouter);
app.use('/api/loads', requireAuth, loadsRouter);
app.use('/api', (req, res) => res.status(404).json({ error: 'API route not found' }));
function shouldHidePath(pathname) {
  return /^\/(?:src|test|node_modules|\.git)(?:\/|$)/.test(pathname) || pathname.startsWith('/.env') || /^\/(?:server\.js|package(?:-lock)?\.json|DEMO_LOGINS\.txt|PROJECT_PLAN\.md)$/.test(pathname);
}
app.use((req, res, next) => {
  if (shouldHidePath(req.path)) return res.sendStatus(404);
  next();
});
app.use(express.static(__dirname, { dotfiles: 'ignore', etag: true, maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0 }));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || (err.code === 11000 ? 409 : err.name === 'ValidationError' ? 400 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Internal server error' : err.message });
});

function sanitizeMongoUri(uri) {
  if (!uri) return '';
  return String(uri).replace(/\/\/([^:@]+):([^@]+)@/g, '//$1:****@');
}

async function start() {
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  mongoose.connection.on('error', (err) => {
    console.error(`MongoDB error: ${sanitizeMongoUri(err && err.message ? err.message : String(err))}`);
  });
  mongoose.connection.on('disconnected', () => {
    console.warn('MongoDB connection lost.');
  });
  mongoose.connection.on('reconnected', () => {
    console.log('MongoDB reconnected.');
  });

  if (!process.env.MONGODB_URI) {
    if (isProd) throw new Error('MONGODB_URI is required. Configure MongoDB in .env.');
    console.warn('⚠️  MONGODB_URI is not set. Database features disabled; running in local preview mode.');
  } else {
    try {
      await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
      console.log(`✅ Connected to MongoDB (${sanitizeMongoUri(process.env.MONGODB_URI)})`);
    } catch (err) {
      const safeMsg = sanitizeMongoUri(err.message);
      if (isProd) throw new Error(`MongoDB connection failed: ${safeMsg}`);
      console.warn(`⚠️  MongoDB connection failed (${safeMsg}). Database features disabled.`);
    }
  }
  if (isProd && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32 || process.env.JWT_SECRET === 'replace-with-a-long-random-secret')) {
    throw new Error('Set JWT_SECRET to a random value of at least 32 characters in .env.');
  }
  return new Promise((resolve) => {
    const server = app.listen(port, () => {
      console.log(`=================================================`);
      console.log(`🚚 CargoBid is live!`);
      console.log(`Local: http://localhost:${port}`);
      console.log(`=================================================`);
      resolve(server);
    });
  });
}
if (require.main === module) start().catch(err => { console.error(`CargoBid startup failed: ${err.message}`); process.exitCode = 1; });
module.exports = { app, start, shouldHidePath };
