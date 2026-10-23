'use strict';
const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const router = express.Router();
const cookieName = 'cargobid_session';
const cookieOptions = () => ({ httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 8 * 60 * 60 * 1000 });
const usernamePattern = /^[a-z0-9][a-z0-9._-]{2,39}$/;
const normalizeUsername = value => String(value || '').trim().toLowerCase();
const attempts = new Map();

function loginLimit(req, res, next) {
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now(), entry = attempts.get(key);
  if (attempts.size > 5000) for (const [ip, value] of attempts) if (now - value.start > 15 * 60 * 1000) attempts.delete(ip);
  if (!entry || now - entry.start > 15 * 60 * 1000) attempts.set(key, { start: now, count: 1 });
  else if (++entry.count > 20) return res.status(429).json({ error: 'Too many sign-in attempts. Try again in 15 minutes.' });
  next();
}

const demoAccounts = {
  rakesh:     ['U-S01','Rakesh Sharma',       'shipper',     'Sharma Steel Traders',         'Jaipur'],
  meenakshi:  ['U-S02','Meenakshi Iyer',       'shipper',     'Meenakshi Textiles Pvt Ltd',   'Surat'],
  harpreet:   ['U-S03','Harpreet Aggarwal',    'shipper',     'Aggarwal Agro Mills',          'Indore'],
  dev:        ['U-S04','Dev Menon',            'shipper',     'CoolChain Foods',              'Pune'],
  bhavna:     ['U-S05','Bhavna Rathore',       'shipper',     'Rajputana Ceramics',           'Udaipur'],
  sanjay:     ['U-S06','Sanjay Bose',          'shipper',     'Nova Pharma Labs',             'Ahmedabad'],
  nitin:      ['U-S07','Nitin Kapoor',         'shipper',     'Kapoor Distribution House',    'Delhi'],
  vikram:     ['U-T01','Vikram Singh',         'transporter', 'Singh Roadways',               'Jaipur'],
  mohan:      ['U-T02','Mohan Lal Gurjar',     'transporter', 'Gurjar Transport Co.',         'Jaipur'],
  pramod:     ['U-T03','Pramod Jat',           'transporter', 'Marudhara Carriers',           'Jaipur'],
  anil:       ['U-T04','Anil Chaudhary',       'transporter', 'Chaudhary Freight Lines',      'Bhiwadi'],
  satbir:     ['U-T05','Satbir Yadav',         'transporter', 'Yadav Logistics',              'Gurugram'],
  imran:      ['U-T06','Imran Qureshi',        'transporter', 'Crescent Cargo Movers',        'Delhi'],
  deepak:     ['U-T07','Deepak Kumhar',        'transporter', 'Aravalli Goods Carriers',      'Alwar'],
  rajendra:   ['U-T08','Rajendra Meena',       'transporter', 'Meena Roadlines',              'Kota'],
  bharat:     ['U-T09','Bharat Patel',         'transporter', 'Patel Transport Service',      'Surat'],
  kiran:      ['U-T10','Kiran Desai',          'transporter', 'Desai Coldchain',              'Surat'],
  ganesh:     ['U-T11','Ganesh Shinde',        'transporter', 'Shinde Carriers',              'Pune'],
  nilesh:     ['U-T12','Nilesh Bhawsar',       'transporter', 'Malwa Transport Udyog',        'Indore'],
  feroze:     ['U-T13','Feroze Sheikh',        'transporter', 'Sheikh Brothers Cargo',        'Ahmedabad'],
  lakhan:     ['U-T14','Lakhan Bishnoi',       'transporter', 'Bishnoi Speed Carriers',       'Jodhpur'],
  suresh:     ['U-T15','Suresh Rawat',         'transporter', 'Rawat Movers',                 'Jaipur']
};

const getJwtSecret = () => process.env.JWT_SECRET || (process.env.NODE_ENV === 'production' ? null : 'cargobid-development-secret-key-1234567890');

function issue(user, res) {
  const secret = getJwtSecret();
  if (!secret) throw new Error('JWT_SECRET must be configured in production.');
  const token = jwt.sign({ sub: user.userId, role: user.role }, secret, { expiresIn: process.env.JWT_EXPIRES_IN || '8h', issuer: 'cargobid' });
  res.cookie(cookieName, token, cookieOptions());
  res.json({ user: { id: user.userId, name: user.name, role: user.role, company: user.company, city: user.city, location: user.location, phone: user.phone, email: user.email } });
}

// ---- REGISTER ---------------------------------------------------------------
router.post('/register', async (req, res, next) => {
  try {
    const { name, company, city, location, phone, email, role, password } = req.body || {};
    const username = normalizeUsername(req.body && req.body.username);
    if (!usernamePattern.test(username) ||
        typeof name !== 'string' || name.trim().length < 2 || name.length > 120 ||
        !['shipper', 'transporter'].includes(role) ||
        typeof password !== 'string' || password.length < 10 || password.length > 128) {
      return res.status(400).json({ error: 'Provide a valid username, name, role and password (10–128 characters).' });
    }

    // Check uniqueness
    const conflict = await User.exists({ $or: [{ username }, { userId: username }] });
    if (conflict) return res.status(409).json({ error: 'That username is already registered.' });

    if (email) {
      const emailConflict = await User.exists({ email: email.toLowerCase().trim() });
      if (emailConflict) return res.status(409).json({ error: 'An account with that email address already exists.' });
    }

    const userId = `U-${role === 'shipper' ? 'S' : 'T'}-${require('node:crypto').randomBytes(8).toString('hex')}`;
    const userDoc = {
      userId,
      username,
      name: name.trim(),
      company: String(company || name).trim().slice(0, 160),
      city: String(city || '').trim().slice(0, 100),
      location: location ? String(location).trim().slice(0, 200) : undefined,
      phone: phone ? String(phone).trim().slice(0, 20) : undefined,
      email: email ? email.toLowerCase().trim().slice(0, 120) : undefined,
      role,
      passwordHash: await bcrypt.hash(password, 12)
    };
    // remove undefined keys so mongoose strict mode doesn't throw
    Object.keys(userDoc).forEach(k => { if (userDoc[k] === undefined) delete userDoc[k]; });
    const user = await User.create(userDoc);
    res.status(201);
    issue(user, res);
  } catch (err) { next(err); }
});

// ---- LOGIN ------------------------------------------------------------------
router.post('/login', loginLimit, async (req, res, next) => {
  try {
    const login = normalizeUsername(req.body && req.body.username);
    const password = req.body && req.body.password;
    if (!login || typeof password !== 'string' || password.length > 128) return res.status(400).json({ error: 'Username and password are required.' });

    const demoEntry = Object.entries(demoAccounts).find(([name, data]) =>
      name === login || data[0].toLowerCase() === login ||
      (login.includes('@') && name === login.split('@')[0]));
    const isDemoPassword = password === (process.env.DEMO_PASSWORD || 'cargobid');
    const dbConnected = require('mongoose').connection.readyState === 1;

    if (!dbConnected) {
      if (demoEntry && isDemoPassword) {
        const [, [userId, name, role, company, city]] = demoEntry;
        return issue({ userId, name, role, company, city }, res);
      }
      return res.status(503).json({ error: 'Database is disconnected. Sign in with a demo account or start MongoDB.' });
    }

    let user = await User.findOne({ $or: [{ username: login }, { userId: login.toUpperCase() }] }).select('+passwordHash');
    if (!user && process.env.NODE_ENV !== 'production' && isDemoPassword && demoEntry) {
      const [username, [userId, name, role, company, city]] = demoEntry;
      const passwordHash = await bcrypt.hash(password, 12);
      user = await User.findOneAndUpdate(
        { userId },
        { $setOnInsert: { userId, username, name, role, company, city, passwordHash } },
        { upsert: true, returnDocument: 'after', runValidators: true }
      ).select('+passwordHash');
    }
    if (!user || !user.active || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }
    issue(user, res);
  } catch (err) { next(err); }
});

// ---- LOGOUT -----------------------------------------------------------------
router.post('/logout', (req, res) => {
  res.clearCookie(cookieName, { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/' });
  res.status(204).end();
});

// ---- ME (session restore) ---------------------------------------------------
router.get('/me', async (req, res, next) => {
  try {
    let token = req.cookies && req.cookies[cookieName];
    const asUser = req.query && req.query.as;

    // Dev-only ?as= shortcut: issues a JWT for any demo account without a password
    if (process.env.NODE_ENV !== 'production' && asUser) {
      const demoEntry = Object.entries(demoAccounts).find(([name, data]) =>
        name === asUser.toLowerCase() || data[0].toLowerCase() === asUser.toLowerCase());
      if (demoEntry) {
        const [, [userId, name, role, company, city]] = demoEntry;
        let needsNewToken = !token;
        if (token) {
          try {
            const existing = jwt.verify(token, getJwtSecret(), { issuer: 'cargobid' });
            if (existing.sub !== userId) needsNewToken = true;
          } catch { needsNewToken = true; }
        }
        if (needsNewToken) {
          return issue({ userId, name, role, company, city }, res);
        }
      }
    }

    if (!token) return res.status(401).json({ error: 'Sign in required.' });
    const secret = getJwtSecret();
    if (!secret) return res.status(401).json({ error: 'Session verification unavailable.' });
    const claims = jwt.verify(token, secret, { issuer: 'cargobid' });

    if (require('mongoose').connection.readyState === 1) {
      let user = await User.findOne({ userId: claims.sub, active: true })
        .select('userId name role company city location phone email');
      if (!user && process.env.NODE_ENV !== 'production') {
        const demoEntry = Object.values(demoAccounts).find(d => d[0] === claims.sub);
        if (demoEntry) {
          const [userId, name, role, company, city] = demoEntry;
          const passwordHash = await bcrypt.hash(process.env.DEMO_PASSWORD || 'cargobid', 12);
          const username = Object.keys(demoAccounts).find(k => demoAccounts[k][0] === userId) || userId.toLowerCase();
          user = await User.findOneAndUpdate(
            { userId },
            { $setOnInsert: { userId, username, name, role, company, city, passwordHash } },
            { upsert: true, returnDocument: 'after', runValidators: true }
          ).select('userId name role company city location phone email');
        }
      }
      if (!user) return res.status(401).json({ error: 'Session is no longer valid.' });
      return res.json({ user: { id: user.userId, name: user.name, role: user.role, company: user.company, city: user.city, location: user.location, phone: user.phone, email: user.email } });
    }

    // DB not connected — fall back to JWT claims + demo data
    const demo = Object.values(demoAccounts).find(d => d[0] === claims.sub);
    if (demo) {
      return res.json({ user: { id: demo[0], name: demo[1], role: demo[2], company: demo[3], city: demo[4] } });
    }
    res.json({ user: { id: claims.sub, role: claims.role } });
  } catch (err) {
    if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    next(err);
  }
});

// ---- PROFILE UPDATE ---------------------------------------------------------
router.put('/profile', requireAuthInline, async (req, res, next) => {
  try {
    if (require('mongoose').connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database is disconnected. Cannot save profile.' });
    }
    const { name, company, city, location, phone, email } = req.body || {};
    const updates = {};
    if (typeof name === 'string' && name.trim().length >= 2) updates.name = name.trim().slice(0, 120);
    if (typeof company === 'string') updates.company = company.trim().slice(0, 160);
    if (typeof city === 'string') updates.city = city.trim().slice(0, 100);
    if (typeof location === 'string') updates.location = location.trim().slice(0, 200);
    if (typeof phone === 'string') updates.phone = phone.trim().slice(0, 20);
    if (typeof email === 'string') {
      const norm = email.toLowerCase().trim();
      if (norm) {
        // Check email uniqueness (excluding self)
        const clash = await User.findOne({ email: norm, userId: { $ne: req.auth.userId } }).select('userId');
        if (clash) return res.status(409).json({ error: 'That email address is already in use.' });
        updates.email = norm.slice(0, 120);
      } else {
        updates.email = '';
      }
    }
    if (!Object.keys(updates).length) return res.status(400).json({ error: 'No valid fields to update.' });

    const user = await User.findOneAndUpdate(
      { userId: req.auth.userId, active: true },
      { $set: updates },
      { returnDocument: 'after', runValidators: true }
    ).select('userId name role company city location phone email');

    if (!user) return res.status(404).json({ error: 'User not found.' });
    res.json({ user: { id: user.userId, name: user.name, role: user.role, company: user.company, city: user.city, location: user.location, phone: user.phone, email: user.email } });
  } catch (err) { next(err); }
});

const CITIES = [
  { name: 'Jaipur', state: 'RJ', lat: 26.9124, lng: 75.7873 },
  { name: 'Delhi', state: 'DL', lat: 28.6139, lng: 77.2090 },
  { name: 'Gurugram', state: 'HR', lat: 28.4595, lng: 77.0266 },
  { name: 'Noida', state: 'UP', lat: 28.5355, lng: 77.3910 },
  { name: 'Faridabad', state: 'HR', lat: 28.4089, lng: 77.3178 },
  { name: 'Bhiwadi', state: 'RJ', lat: 28.2100, lng: 76.8600 },
  { name: 'Alwar', state: 'RJ', lat: 27.5530, lng: 76.6346 },
  { name: 'Kota', state: 'RJ', lat: 25.2138, lng: 75.8648 },
  { name: 'Udaipur', state: 'RJ', lat: 24.5854, lng: 73.7125 },
  { name: 'Jodhpur', state: 'RJ', lat: 26.2389, lng: 73.0243 },
  { name: 'Ajmer', state: 'RJ', lat: 26.4499, lng: 74.6399 },
  { name: 'Ahmedabad', state: 'GJ', lat: 23.0225, lng: 72.5714 },
  { name: 'Surat', state: 'GJ', lat: 21.1702, lng: 72.8311 },
  { name: 'Vadodara', state: 'GJ', lat: 22.3072, lng: 73.1812 },
  { name: 'Rajkot', state: 'GJ', lat: 22.3039, lng: 70.8022 },
  { name: 'Mumbai', state: 'MH', lat: 19.0760, lng: 72.8777 },
  { name: 'Pune', state: 'MH', lat: 18.5204, lng: 73.8567 },
  { name: 'Nashik', state: 'MH', lat: 19.9975, lng: 73.7898 },
  { name: 'Nagpur', state: 'MH', lat: 21.1458, lng: 79.0882 },
  { name: 'Aurangabad', state: 'MH', lat: 19.8762, lng: 75.3433 },
  { name: 'Indore', state: 'MP', lat: 22.7196, lng: 75.8577 },
  { name: 'Bhopal', state: 'MP', lat: 23.2599, lng: 77.4126 },
  { name: 'Gwalior', state: 'MP', lat: 26.2183, lng: 78.1828 },
  { name: 'Raipur', state: 'CG', lat: 21.2514, lng: 81.6296 },
  { name: 'Hyderabad', state: 'TS', lat: 17.3850, lng: 78.4867 },
  { name: 'Bengaluru', state: 'KA', lat: 12.9716, lng: 77.5946 },
  { name: 'Chennai', state: 'TN', lat: 13.0827, lng: 80.2707 },
  { name: 'Kolkata', state: 'WB', lat: 22.5726, lng: 88.3639 },
  { name: 'Lucknow', state: 'UP', lat: 26.8467, lng: 80.9462 },
  { name: 'Chandigarh', state: 'CH', lat: 30.7333, lng: 76.7794 }
];

function calcDistanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function findClosestCity(lat, lon) {
  let closest = null;
  let minDist = Infinity;
  for (const c of CITIES) {
    const d = calcDistanceKm(lat, lon, c.lat, c.lng);
    if (d < minDist) {
      minDist = d;
      closest = Object.assign({}, c, { distanceKm: d });
    }
  }
  return closest;
}

// ---- GEOCODE PROXY (keeps API key server-side) ------------------------------
// Uses Nominatim API with fallback to built-in Indian city grid.
router.get('/geocode', requireAuthInline, async (req, res, next) => {
  try {
    const lat = req.query.lat;
    const lon = req.query.lon || req.query.lng;
    const latN = parseFloat(lat), lonN = parseFloat(lon);
    if (isNaN(latN) || isNaN(lonN) || Math.abs(latN) > 90 || Math.abs(lonN) > 180) {
      return res.status(400).json({ error: 'Invalid coordinates.' });
    }
    const url = `https://nominatim.openstreetmap.org/reverse?lat=${latN}&lon=${lonN}&format=json&addressdetails=1`;
    let data = null;
    try {
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'CargoBid/1.0 (contact: admin@cargobid.in)' },
        signal: AbortSignal.timeout(3500)
      });
      if (resp.ok) data = await resp.json();
    } catch {
      // Fallback below
    }

    if (data && data.address) {
      const addr = data.address;
      const city = addr.city || addr.town || addr.village || addr.municipality || addr.county || addr.state_district || '';
      const state = addr.state || '';
      const pincode = addr.postcode || '';
      const road = addr.road || '';
      const suburb = addr.suburb || addr.neighbourhood || addr.industrial || addr.commercial || '';
      const address = [road, suburb].filter(Boolean).join(', ') || data.display_name || '';
      const location = [city, state].filter(Boolean).join(', ') || data.display_name || '';
      return res.json({ location, city, state, pincode, address, lat: latN, lng: lonN });
    }

    const fallbackCity = findClosestCity(latN, lonN);
    if (fallbackCity && fallbackCity.distanceKm <= 350) {
      return res.json({
        location: `${fallbackCity.name}, ${fallbackCity.state}`,
        city: fallbackCity.name,
        state: fallbackCity.state,
        pincode: '',
        address: '',
        lat: latN,
        lng: lonN,
        fallback: true
      });
    }

    res.status(502).json({ error: 'Location lookup failed. Try entering your city manually.' });
  } catch (err) { next(err); }
});

// ---- INLINE requireAuth (used only within this router) ----------------------
async function requireAuthInline(req, res, next) {
  try {
    const token = req.cookies && req.cookies[cookieName];
    if (!token) return res.status(401).json({ error: 'Sign in required.' });
    const secret = getJwtSecret();
    if (!secret) return res.status(401).json({ error: 'Session verification unavailable.' });
    const claims = jwt.verify(token, secret, { issuer: 'cargobid' });
    req.auth = { userId: claims.sub, role: claims.role };
    next();
  } catch (err) {
    if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') return res.status(401).json({ error: 'Session expired.' });
    next(err);
  }
}

// ---- EXPORTED requireAuth MIDDLEWARE (used by server.js / state router) -----
async function requireAuth(req, res, next) {
  try {
    const token = req.cookies && req.cookies[cookieName];
    if (!token) return res.status(401).json({ error: 'Sign in required.' });
    const secret = getJwtSecret();
    if (!secret) return res.status(401).json({ error: 'Session verification unavailable.' });
    const claims = jwt.verify(token, secret, { issuer: 'cargobid' });
    if (require('mongoose').connection.readyState === 1) {
      let user = await User.findOne({ userId: claims.sub, active: true }).select('userId role');
      if (!user && process.env.NODE_ENV !== 'production') {
        const demoEntry = Object.values(demoAccounts).find(d => d[0] === claims.sub);
        if (demoEntry) {
          const [userId, name, role, company, city] = demoEntry;
          const passwordHash = await bcrypt.hash(process.env.DEMO_PASSWORD || 'cargobid', 12);
          const username = Object.keys(demoAccounts).find(k => demoAccounts[k][0] === userId) || userId.toLowerCase();
          user = await User.findOneAndUpdate(
            { userId },
            { $setOnInsert: { userId, username, name, role, company, city, passwordHash } },
            { upsert: true, returnDocument: 'after', runValidators: true }
          );
        }
      }
      if (!user) return res.status(401).json({ error: 'Session is no longer valid.' });
      req.auth = { userId: user.userId, role: user.role };
    } else {
      req.auth = { userId: claims.sub, role: claims.role };
    }
    next();
  } catch (err) {
    if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') return res.status(401).json({ error: 'Session expired.' });
    next(err);
  }
}

module.exports = { authRouter: router, requireAuth };
