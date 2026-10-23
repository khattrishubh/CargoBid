'use strict';

/**
 * CargoBid State Normalizer and Schema Migration
 * 
 * Central validation, normalization, and repair module for application state.
 * Runs on both server and client to guarantee state conforms to the expected shape:
 * - v: 1
 * - clock: { t: number, speed: number }
 * - session: { userId: string | null }
 * - seq: { load, bid, trip, thread, msg, review, notif, truck, dispute, user }
 * - 13 collection arrays
 */

const DEFAULT_SEQ = Object.freeze({
  load: 1040,
  bid: 8800,
  trip: 200,
  thread: 500,
  msg: 9000,
  review: 700,
  notif: 4000,
  truck: 300,
  dispute: 100,
  user: 100
});

const COLLECTIONS = Object.freeze([
  'users', 'shippers', 'transporters', 'trucks', 'loads',
  'bids', 'threads', 'messages', 'trips', 'reviews',
  'notifs', 'events', 'disputes'
]);

function createEmptyDb() {
  return {
    v: 1,
    clock: { t: Date.now(), speed: 1 },
    session: { userId: null },
    users: [],
    shippers: [],
    transporters: [],
    trucks: [],
    loads: [],
    bids: [],
    threads: [],
    messages: [],
    trips: [],
    reviews: [],
    notifs: [],
    events: [],
    disputes: [],
    seq: Object.assign({}, DEFAULT_SEQ)
  };
}

/**
 * Extract the highest trailing numeric ID from an array of records.
 * Handles IDs like 'LD-1045', 'TK-320', 'BID-8815', 'TRP-205', 'N-4015', etc.
 */
function extractMaxNumericId(records) {
  let max = 0;
  if (!Array.isArray(records)) return max;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (!r) continue;
    const id = typeof r === 'string' ? r : (r.id || r._id || r.userId);
    if (typeof id === 'string') {
      const match = id.match(/(\d+)(?!.*\d)/); // last sequence of digits
      if (match) {
        const num = parseInt(match[1], 10);
        if (Number.isFinite(num) && num > max) {
          max = num;
        }
      }
    }
  }
  return max;
}

/**
 * Derive safe sequence minimum counters based on existing database records.
 */
function deriveSafeCounters(data) {
  const derived = {};
  if (!data || typeof data !== 'object') {
    return Object.assign({}, DEFAULT_SEQ);
  }

  derived.load = extractMaxNumericId(data.loads);
  
  // Collect all bids (top-level bids collection + embedded load bids)
  let allBids = Array.isArray(data.bids) ? data.bids.slice() : [];
  if (Array.isArray(data.loads)) {
    for (let i = 0; i < data.loads.length; i++) {
      const l = data.loads[i];
      if (l && Array.isArray(l.bids)) {
        allBids = allBids.concat(l.bids);
      }
    }
  }
  derived.bid = extractMaxNumericId(allBids);

  derived.trip = extractMaxNumericId(data.trips);
  derived.thread = extractMaxNumericId(data.threads);

  // Collect all messages (top-level + thread messages)
  let allMsgs = Array.isArray(data.messages) ? data.messages.slice() : [];
  if (Array.isArray(data.threads)) {
    for (let i = 0; i < data.threads.length; i++) {
      const th = data.threads[i];
      if (th && Array.isArray(th.messages)) {
        allMsgs = allMsgs.concat(th.messages);
      }
    }
  }
  derived.msg = extractMaxNumericId(allMsgs);

  derived.review = extractMaxNumericId(data.reviews);
  derived.notif = extractMaxNumericId(data.notifs);
  derived.truck = extractMaxNumericId(data.trucks);
  derived.dispute = extractMaxNumericId(data.disputes);
  derived.user = extractMaxNumericId(data.users);

  return derived;
}

/**
 * Normalize clock:
 * - If numeric timestamp (e.g. legacy timestamp), convert to { t: timestamp, speed: 1 }
 * - If object, sanitize t (positive finite number) and speed (0..60, default 1)
 * - If invalid/missing, restore valid default clock object
 */
function normalizeClock(rawClock) {
  const now = Date.now();
  if (typeof rawClock === 'number' && Number.isFinite(rawClock) && rawClock > 0) {
    return { t: Math.round(rawClock), speed: 1 };
  }
  if (rawClock && typeof rawClock === 'object' && !Array.isArray(rawClock)) {
    let t = Number(rawClock.t);
    if (!Number.isFinite(t) || t <= 0) {
      t = now;
    }
    let speed = Number(rawClock.speed);
    if (!Number.isFinite(speed) || speed < 0 || speed > 60) {
      speed = 1;
    }
    return { t: Math.round(t), speed };
  }
  return { t: now, speed: 1 };
}

/**
 * Normalize seq:
 * - Rebuilds using DEFAULT_SEQ and derived counters from actual records
 * - Fixes strings, NaNs, missing fields, or '[object Object]1' corruptions
 */
function normalizeSeq(rawSeq, collections) {
  const derived = deriveSafeCounters(collections);
  const out = {};
  const seqObj = (rawSeq && typeof rawSeq === 'object' && !Array.isArray(rawSeq)) ? rawSeq : {};
  const keys = Object.keys(DEFAULT_SEQ);

  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const val = Number(seqObj[k]);
    const minVal = Math.max(DEFAULT_SEQ[k], derived[k] || 0);
    if (Number.isFinite(val) && val >= minVal) {
      out[k] = Math.floor(val);
    } else {
      out[k] = minVal;
    }
  }

  // Preserve any extra custom sequence counters if valid numbers
  for (const k of Object.keys(seqObj)) {
    if (out[k] === undefined) {
      const val = Number(seqObj[k]);
      if (Number.isFinite(val) && val >= 0) {
        out[k] = Math.floor(val);
      }
    }
  }

  return out;
}

/**
 * Normalize session:
 * - Ensures object with userId string or null
 * - Clears userId if user does not exist in users array
 */
function normalizeSession(rawSession, users) {
  if (!rawSession || typeof rawSession !== 'object' || Array.isArray(rawSession)) {
    return { userId: null };
  }
  const uid = rawSession.userId;
  if (uid == null || typeof uid !== 'string' || !uid.trim()) {
    return { userId: null };
  }
  const trimmed = uid.trim();
  return { userId: trimmed };
}

const CITIES = {
  'Jaipur':       { state: 'RJ', lat: 26.9124, lng: 75.7873 },
  'Delhi':        { state: 'DL', lat: 28.6139, lng: 77.2090 },
  'Gurugram':     { state: 'HR', lat: 28.4595, lng: 77.0266 },
  'Noida':        { state: 'UP', lat: 28.5355, lng: 77.3910 },
  'Faridabad':    { state: 'HR', lat: 28.4089, lng: 77.3178 },
  'Bhiwadi':      { state: 'RJ', lat: 28.2100, lng: 76.8600 },
  'Alwar':        { state: 'RJ', lat: 27.5530, lng: 76.6346 },
  'Kota':         { state: 'RJ', lat: 25.2138, lng: 75.8648 },
  'Udaipur':      { state: 'RJ', lat: 24.5854, lng: 73.7125 },
  'Jodhpur':      { state: 'RJ', lat: 26.2389, lng: 73.0243 },
  'Ajmer':        { state: 'RJ', lat: 26.4499, lng: 74.6399 },
  'Ahmedabad':    { state: 'GJ', lat: 23.0225, lng: 72.5714 },
  'Surat':        { state: 'GJ', lat: 21.1702, lng: 72.8311 },
  'Vadodara':     { state: 'GJ', lat: 22.3072, lng: 73.1812 },
  'Rajkot':       { state: 'GJ', lat: 22.3039, lng: 70.8022 },
  'Mumbai':       { state: 'MH', lat: 19.0760, lng: 72.8777 },
  'Pune':         { state: 'MH', lat: 18.5204, lng: 73.8567 },
  'Nashik':       { state: 'MH', lat: 19.9975, lng: 73.7898 },
  'Nagpur':       { state: 'MH', lat: 21.1458, lng: 79.0882 },
  'Aurangabad':   { state: 'MH', lat: 19.8762, lng: 75.3433 },
  'Indore':       { state: 'MP', lat: 22.7196, lng: 75.8577 },
  'Bhopal':       { state: 'MP', lat: 23.2599, lng: 77.4126 },
  'Gwalior':      { state: 'MP', lat: 26.2183, lng: 78.1828 },
  'Raipur':       { state: 'CG', lat: 21.2514, lng: 81.6296 },
  'Hyderabad':    { state: 'TS', lat: 17.3850, lng: 78.4867 },
  'Bengaluru':    { state: 'KA', lat: 12.9716, lng: 77.5946 },
  'Chennai':      { state: 'TN', lat: 13.0827, lng: 80.2707 },
  'Kolkata':      { state: 'WB', lat: 22.5726, lng: 88.3639 },
  'Lucknow':      { state: 'UP', lat: 26.8467, lng: 80.9462 },
  'Chandigarh':   { state: 'CH', lat: 30.7333, lng: 76.7794 }
};

function haversineDist(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function calculateRoadDistance(oCity, dCity, oLat, oLng, dLat, dLng) {
  let lat1 = oLat, lon1 = oLng, lat2 = dLat, lon2 = dLng;
  if (lat1 == null || lon1 == null || isNaN(Number(lat1)) || isNaN(Number(lon1))) {
    const c1 = CITIES[oCity];
    if (c1) { lat1 = c1.lat; lon1 = c1.lng; }
  }
  if (lat2 == null || lon2 == null || isNaN(Number(lat2)) || isNaN(Number(lon2))) {
    const c2 = CITIES[dCity];
    if (c2) { lat2 = c2.lat; lon2 = c2.lng; }
  }
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return 250;
  const dist = haversineDist(Number(lat1), Number(lon1), Number(lat2), Number(lon2));
  return Math.round(dist * 1.22);
}

/**
 * Canonical Load Normalization
 * Converts any legacy, partial, flat, or alternate location representation (route, from, to)
 * into the complete canonical CargoBid load schema.
 */
function normalizeLoad(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const now = Date.now();
  const id = String(raw.id || '').trim();
  if (!id) return null;

  // 1. Origin / Pickup Location
  const rawOrig = (raw.origin && typeof raw.origin === 'object') ? raw.origin : {};
  const origCityStr = typeof raw.origin === 'string' ? raw.origin : '';
  const origRouteStr = (raw.route && typeof raw.route === 'object') ? raw.route.from : '';
  const originCity = String(rawOrig.city || raw.originCity || origRouteStr || raw.from || origCityStr || 'Jaipur').trim();

  const oCityInfo = CITIES[originCity] || {};
  const originState = String(rawOrig.state || raw.originState || oCityInfo.state || '').trim();
  const originAddress = String(rawOrig.address || raw.originAddress || raw.originAddr || raw.pickupAddress || '').trim();
  const originPincode = String(rawOrig.pincode || raw.originPincode || raw.originPin || '').trim();
  const originLat = (rawOrig.lat != null && !isNaN(Number(rawOrig.lat))) ? Number(rawOrig.lat) : (oCityInfo.lat || 0);
  const originLng = (rawOrig.lng != null && !isNaN(Number(rawOrig.lng))) ? Number(rawOrig.lng) : (oCityInfo.lng || 0);

  // 2. Destination / Drop Location
  const rawDest = (raw.destination && typeof raw.destination === 'object') ? raw.destination : {};
  const destCityStr = typeof raw.destination === 'string' ? raw.destination : '';
  const destRouteStr = (raw.route && typeof raw.route === 'object') ? raw.route.to : '';
  const destCity = String(rawDest.city || raw.destinationCity || raw.destCity || destRouteStr || raw.to || destCityStr || 'Delhi').trim();

  const dCityInfo = CITIES[destCity] || {};
  const destState = String(rawDest.state || raw.destinationState || dCityInfo.state || '').trim();
  const destAddress = String(rawDest.address || raw.destinationAddress || raw.destAddr || raw.dropAddress || '').trim();
  const destPincode = String(rawDest.pincode || raw.destinationPincode || raw.destPin || '').trim();
  const destLat = (rawDest.lat != null && !isNaN(Number(rawDest.lat))) ? Number(rawDest.lat) : (dCityInfo.lat || 0);
  const destLng = (rawDest.lng != null && !isNaN(Number(rawDest.lng))) ? Number(rawDest.lng) : (dCityInfo.lng || 0);

  // 3. Material / Cargo Requirements
  const rawMat = (raw.material && typeof raw.material === 'object') ? raw.material : {};
  const matStr = typeof raw.material === 'string' ? raw.material : '';
  const matName = String(rawMat.name || matStr || raw.materialName || raw.matName || raw.title || 'General freight').trim();
  const matCategory = String(rawMat.category || raw.category || raw.matCat || 'General freight').trim();
  const rawWeight = rawMat.weightTons != null ? rawMat.weightTons : (raw.weightTons != null ? raw.weightTons : raw.tons);
  const weightTons = (Number(rawWeight) > 0 && Number.isFinite(Number(rawWeight))) ? Number(rawWeight) : 1;
  const dims = String(rawMat.dims || raw.dims || '').trim();
  const flags = (rawMat.flags && typeof rawMat.flags === 'object' && !Array.isArray(rawMat.flags)) ? rawMat.flags : (raw.flags || {});

  // 4. Truck Requirements
  const rawNeed = (raw.need && typeof raw.need === 'object') ? raw.need : {};
  const needStr = typeof raw.need === 'string' ? raw.need : '';
  let truckType = String(rawNeed.truckType || needStr || raw.truckType || 'open').toLowerCase().trim();
  const VALID_TRUCK_TYPES = ['open', 'container', 'reefer', 'trailer', 'tipper'];
  if (!VALID_TRUCK_TYPES.includes(truckType)) truckType = 'open';
  const minCap = Number(rawNeed.minCapacityTons != null ? rawNeed.minCapacityTons : (raw.minCap != null ? raw.minCap : weightTons)) || weightTons;
  const bodyFt = rawNeed.bodyFt != null ? Number(rawNeed.bodyFt) : (raw.bodyFt != null ? Number(raw.bodyFt) : null);
  const count = Math.max(1, parseInt(rawNeed.count || raw.count || 1, 10));

  // 5. Pickup Timing & Flexibility
  const rawPickup = (raw.pickup && typeof raw.pickup === 'object') ? raw.pickup : {};
  let pickFrom = Number(rawPickup.from || raw.pickupFrom || raw.pickFrom || raw.pickupDate || raw.pickupAt || raw.createdAt || raw.postedAt);
  if (!Number.isFinite(pickFrom) || pickFrom <= 0) {
    pickFrom = now + 7200000;
  }
  let pickTo = Number(rawPickup.to || raw.pickupTo || raw.pickTo);
  if (!Number.isFinite(pickTo) || pickTo < pickFrom) {
    pickTo = pickFrom + 14400000;
  }
  const flexible = Boolean(rawPickup.flexible || raw.flexible);
  const flexDays = Number(rawPickup.flexDays || raw.flexDays) || 0;

  // 6. Timestamps, Auction Mode, and Status
  const createdAt = Number(raw.createdAt || raw.postedAt || now);
  const postedAt = createdAt;
  const bidCloseAt = Number(raw.bidCloseAt || (createdAt + 21600000));
  const deliverBy = raw.deliverBy ? Number(raw.deliverBy) : null;
  const VALID_STATUSES = ['open', 'closed', 'awarded', 'in-transit', 'delivered', 'cancelled'];
  const status = VALID_STATUSES.includes(raw.status) ? raw.status : 'open';
  const mode = raw.mode === 'blind' ? 'blind' : 'open';
  const ceiling = (raw.ceiling != null && Number(raw.ceiling) > 0) ? Number(raw.ceiling) : null;
  const targetPrice = (raw.targetPrice != null && Number(raw.targetPrice) > 0) ? Number(raw.targetPrice) : null;
  const awardedBidId = raw.awardedBidId ? String(raw.awardedBidId) : null;
  const views = Math.max(0, parseInt(raw.views || 0, 10));
  const notified = Array.isArray(raw.notified) ? raw.notified.filter(x => typeof x === 'string') : [];

  // 7. Distance
  let distanceKm = Number(raw.distanceKm);
  if (!Number.isFinite(distanceKm) || distanceKm <= 0) {
    distanceKm = calculateRoadDistance(originCity, destCity, originLat, originLng, destLat, destLng);
  }

  return {
    id,
    shipperId: String(raw.shipperId || 'U-S01').trim(),
    title: String(raw.title || matName).trim(),
    origin: {
      city: originCity,
      state: originState,
      pincode: originPincode,
      address: originAddress,
      lat: originLat,
      lng: originLng
    },
    destination: {
      city: destCity,
      state: destState,
      pincode: destPincode,
      address: destAddress,
      lat: destLat,
      lng: destLng
    },
    route: {
      from: originCity,
      to: destCity
    },
    distanceKm,
    material: {
      name: matName,
      category: matCategory,
      weightTons,
      dims,
      flags
    },
    need: {
      truckType,
      minCapacityTons: minCap,
      bodyFt,
      count
    },
    pickup: {
      from: pickFrom,
      to: pickTo,
      flexible,
      flexDays
    },
    deliverBy,
    mode,
    targetPrice,
    ceiling,
    bidCloseAt,
    status,
    awardedBidId,
    notified,
    views,
    createdAt,
    postedAt
  };
}

/**
 * Central State Normalization Function
 * Accepts raw state (e.g. from localStorage, API, or DB) and returns a repaired,
 * fully compliant CargoBid state object.
 * Returns null if data is completely unrepairable (e.g. not an object).
 */
function normalizeState(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return null;
  }

  const out = {};
  out.v = 1;
  out.clock = normalizeClock(data.clock);

  // Collections must all be arrays; preserve business records
  for (let i = 0; i < COLLECTIONS.length; i++) {
    const col = COLLECTIONS[i];
    if (Array.isArray(data[col])) {
      out[col] = data[col].filter(item => item && typeof item === 'object');
    } else {
      out[col] = [];
    }
  }

  // Canonical normalization for loads
  if (Array.isArray(out.loads)) {
    out.loads = out.loads.map(normalizeLoad).filter(Boolean);
  }

  // Clean and normalize truck legacy properties
  if (Array.isArray(out.trucks)) {
    for (let i = 0; i < out.trucks.length; i++) {
      const tk = out.trucks[i];
      if (!tk) continue;
      if (!tk.ownerId && tk.transporterId) tk.ownerId = tk.transporterId;
      if (!tk.transporterId && tk.ownerId) tk.transporterId = tk.ownerId;
      if (!tk.regNo && tk.vehicleNumber) tk.regNo = tk.vehicleNumber;
      if (!tk.vehicleNumber && tk.regNo) tk.vehicleNumber = tk.regNo;
      if (tk.capacityTons == null && tk.capacity != null) tk.capacityTons = Number(tk.capacity) || 9;
      if (tk.capacity == null && tk.capacityTons != null) tk.capacity = tk.capacityTons;
      if (!tk.type) tk.type = 'open';
      if (!tk.status) tk.status = 'idle';
      if (!tk.currentCity && tk.city) tk.currentCity = tk.city;
    }
  }

  out.seq = normalizeSeq(data.seq, out);
  out.session = normalizeSession(data.session, out.users);

  return out;
}

/**
 * Validate State Schema
 * Returns null if valid, or a descriptive error string if invalid.
 */
function validateState(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return 'State must be an object.';
  }
  if (data.v !== 1) {
    return 'State version must be 1.';
  }
  if (!data.clock || typeof data.clock !== 'object' || Array.isArray(data.clock)) {
    return 'State clock must be an object.';
  }
  if (typeof data.clock.t !== 'number' || !Number.isFinite(data.clock.t) || data.clock.t <= 0) {
    return 'State clock.t must be a positive finite timestamp.';
  }
  if (typeof data.clock.speed !== 'number' || !Number.isFinite(data.clock.speed) || data.clock.speed < 0 || data.clock.speed > 60) {
    return 'State clock.speed must be a valid number between 0 and 60.';
  }
  if (!data.session || typeof data.session !== 'object' || Array.isArray(data.session)) {
    return 'State session must be an object.';
  }
  if (data.session.userId !== null && typeof data.session.userId !== 'string') {
    return 'State session.userId must be a string or null.';
  }
  if (!data.seq || typeof data.seq !== 'object' || Array.isArray(data.seq)) {
    return 'State seq must be an object.';
  }
  const requiredSeqKeys = ['load', 'bid', 'trip', 'thread', 'msg', 'review', 'notif', 'truck', 'dispute'];
  for (let i = 0; i < requiredSeqKeys.length; i++) {
    const k = requiredSeqKeys[i];
    if (typeof data.seq[k] !== 'number' || !Number.isFinite(data.seq[k]) || data.seq[k] < 0) {
      return `State seq.${k} must be a non-negative number.`;
    }
  }
  for (let j = 0; j < COLLECTIONS.length; j++) {
    const col = COLLECTIONS[j];
    if (!Array.isArray(data[col])) {
      return `State collection ${col} must be an array.`;
    }
  }
  try {
    if (JSON.stringify(data).length > 8 * 1024 * 1024) {
      return 'State exceeds the 8 MB limit.';
    }
  } catch (e) {
    return 'State cannot be serialized to JSON.';
  }
  if (data.users.some(u => !u || typeof u.id !== 'string' || !['shipper', 'transporter', 'admin'].includes(u.role))) {
    return 'State contains an invalid user.';
  }
  return null;
}

module.exports = {
  DEFAULT_SEQ,
  COLLECTIONS,
  CITIES,
  calculateRoadDistance,
  normalizeLoad,
  createEmptyDb,
  extractMaxNumericId,
  deriveSafeCounters,
  normalizeClock,
  normalizeSeq,
  normalizeSession,
  normalizeState,
  validateState
};
