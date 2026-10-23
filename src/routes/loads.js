'use strict';
const express = require('express');
const mongoose = require('mongoose');
const AppState = require('../models/AppState');
const { normalizeState, normalizeLoad, validateState, createEmptyDb } = require('../stateNormalizer');

const router = express.Router();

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

const TRUCK_COMPATIBLE = {
  open:      ['open', 'trailer'],
  container: ['container', 'reefer'],
  reefer:    ['reefer'],
  trailer:   ['trailer'],
  tipper:    ['tipper']
};

function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function calculateRoadKm(oCity, dCity, oLat, oLng, dLat, dLng) {
  let lat1 = oLat, lon1 = oLng, lat2 = dLat, lon2 = dLng;
  if (lat1 == null || lon1 == null) {
    const c1 = CITIES[oCity];
    if (c1) { lat1 = c1.lat; lon1 = c1.lng; }
  }
  if (lat2 == null || lon2 == null) {
    const c2 = CITIES[dCity];
    if (c2) { lat2 = c2.lat; lon2 = c2.lng; }
  }
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return 250;
  const dist = haversine(lat1, lon1, lat2, lon2);
  return Math.round(dist * 1.22);
}

function extractMaxLoadNum(loads) {
  let max = 1000;
  if (!Array.isArray(loads)) return max;
  for (const l of loads) {
    if (!l || !l.id) continue;
    const m = String(l.id).match(/(\d+)$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > max) max = n;
    }
  }
  return max;
}

function matchTransporters(transporters, trucks, load, users) {
  if (!Array.isArray(transporters)) return [];
  const truckList = Array.isArray(trucks) ? trucks : [];
  const userList = Array.isArray(users) ? users : [];
  const oCity = load.origin && load.origin.city;
  const oLat = load.origin && load.origin.lat;
  const oLng = load.origin && load.origin.lng;
  const needType = load.need && load.need.truckType;
  const minCap = load.material && Number(load.material.weightTons) || 1;

  const notified = [];

  for (const t of transporters) {
    if (!t || !t.userId) continue;
    const u = userList.find(x => x && (x.id === t.userId || x.userId === t.userId));
    const radius = t.radiusKm || 400;

    // Check reach
    let inRange = false;
    const baseCity = t.currentCity || t.homeBase || (u && u.city) || 'Jaipur';
    if (baseCity && oCity && baseCity.toLowerCase() === oCity.toLowerCase()) {
      inRange = true;
    } else {
      const baseCoords = CITIES[baseCity];
      if (baseCoords && oLat != null && oLng != null) {
        const d = haversine(baseCoords.lat, baseCoords.lng, oLat, oLng);
        if (d <= radius) inRange = true;
      } else if (baseCoords && oCity && CITIES[oCity]) {
        const oCoords = CITIES[oCity];
        const d = haversine(baseCoords.lat, baseCoords.lng, oCoords.lat, oCoords.lng);
        if (d <= radius) inRange = true;
      }
    }
    if (!inRange) continue;

    // Check truck capability
    const compatibleTypes = TRUCK_COMPATIBLE[needType] || [needType];
    const userTrucks = truckList.filter(tk => tk && (tk.transporterId === t.userId || tk.ownerId === t.userId));
    const hasTruck = userTrucks.some(tk =>
      compatibleTypes.includes(tk.type) &&
      (Number(tk.capacityTons || tk.capacity || 0) >= minCap)
    );

    if (hasTruck || userTrucks.length === 0 || truckList.length === 0) {
      notified.push(t.userId);
    }
  }

  return notified;
}

// ---- GET /api/loads ---------------------------------------------------------
router.get('/', async (req, res, next) => {
  try {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database is disconnected.' });
    }
    const state = await AppState.findOne({ key: 'main' }).lean();
    if (!state || !state.data || !Array.isArray(state.data.loads)) {
      return res.json({ loads: [] });
    }
    let loads = (state.data.loads || []).map(normalizeLoad).filter(Boolean);
    if (req.query.shipperId) {
      loads = loads.filter(l => l && l.shipperId === req.query.shipperId);
    }
    if (req.query.status) {
      loads = loads.filter(l => l && l.status === req.query.status);
    }
    res.json({ loads });
  } catch (err) { next(err); }
});

// ---- GET /api/loads/:id -----------------------------------------------------
router.get('/:id', async (req, res, next) => {
  try {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database is disconnected.' });
    }
    const state = await AppState.findOne({ key: 'main' }).lean();
    if (!state || !state.data || !Array.isArray(state.data.loads)) {
      return res.status(404).json({ error: 'Load not found.' });
    }
    const load = state.data.loads.find(l => l && l.id === req.params.id);
    if (!load) return res.status(404).json({ error: 'Load not found.' });
    res.json({ load: normalizeLoad(load) });
  } catch (err) { next(err); }
});

// ---- POST /api/loads --------------------------------------------------------
router.post('/', async (req, res, next) => {
  try {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database is disconnected. Cannot save load.' });
    }

    // Role check: Only shippers can post loads
    if (!req.auth || req.auth.role !== 'shipper') {
      return res.status(403).json({ error: 'Only signed-in shippers can post loads.' });
    }

    const body = req.body || {};

    // Prevent creating loads for another shipper
    if (body.shipperId && body.shipperId !== req.auth.userId) {
      return res.status(403).json({ error: 'Cannot post loads for another shipper.' });
    }

    // Validate origin and destination (accepts nested or flat structure)
    const origin = body.origin || {};
    const destination = body.destination || {};
    const originCity = String(origin.city || body.originCity || '').trim();
    const destCity = String(destination.city || body.destinationCity || '').trim();
    const originAddr = String(origin.address || body.originAddress || body.originAddr || '').trim();
    const destAddr = String(destination.address || body.destinationAddress || body.destAddr || '').trim();
    const originPin = String(origin.pincode || body.originPincode || body.originPin || '').trim();
    const destPin = String(destination.pincode || body.destinationPincode || body.destPin || '').trim();
    const originLat = origin.lat != null ? Number(origin.lat) : (body.originLat != null ? Number(body.originLat) : undefined);
    const originLng = origin.lng != null ? Number(origin.lng) : (body.originLng != null ? Number(body.originLng) : undefined);
    const destLat = destination.lat != null ? Number(destination.lat) : (body.destinationLat != null ? Number(body.destinationLat) : undefined);
    const destLng = destination.lng != null ? Number(destination.lng) : (body.destinationLng != null ? Number(body.destinationLng) : undefined);

    if (!originCity) return res.status(400).json({ error: 'Pickup city is required.' });
    if (!destCity) return res.status(400).json({ error: 'Delivery city is required.' });
    if (originCity.toLowerCase() === destCity.toLowerCase()) {
      return res.status(400).json({ error: 'Pickup and delivery locations must be different.' });
    }

    // Validate material
    const material = body.material || {};
    const matName = String(material.name || body.materialName || body.matName || '').trim();
    const rawWeight = material.weightTons != null ? material.weightTons : (body.weightTons != null ? body.weightTons : body.tons);
    const weightTons = Number(rawWeight);
    if (!matName) return res.status(400).json({ error: 'Material name is required.' });
    if (isNaN(weightTons) || weightTons <= 0) {
      return res.status(400).json({ error: 'Weight must be greater than zero.' });
    }

    // Validate need
    const need = body.need || {};
    const truckType = String(need.truckType || body.truckType || '').trim();
    if (!truckType) return res.status(400).json({ error: 'Truck type is required.' });
    const count = Math.max(1, parseInt(need.count || body.count || 1, 10));

    // Validate pickup dates
    const pickup = body.pickup || {};
    let pickFrom = Number(pickup.from || body.pickFrom || body.pickupFrom);
    if (!pickFrom || isNaN(pickFrom)) {
      pickFrom = Date.now() + 2 * 3600000;
    }
    let pickTo = Number(pickup.to || body.pickTo || body.pickupTo);
    if (!pickTo || isNaN(pickTo) || pickTo < pickFrom) {
      pickTo = pickFrom + 4 * 3600000;
    }

    // Load state from DB
    let stateDoc = await AppState.findOne({ key: 'main' });
    if (!stateDoc) {
      const fresh = createEmptyDb();
      stateDoc = await AppState.create({
        key: 'main',
        version: 1,
        revision: 0,
        data: fresh,
        updatedBy: req.auth.userId
      });
    }

    const state = normalizeState(stateDoc.data) || createEmptyDb();

    // Idempotency / Duplicate Check (within last 30 seconds)
    const now = Date.now();
    const recentDuplicate = state.loads.find(l =>
      l &&
      l.shipperId === req.auth.userId &&
      l.origin && l.origin.city.toLowerCase() === originCity.toLowerCase() &&
      l.destination && l.destination.city.toLowerCase() === destCity.toLowerCase() &&
      l.material && l.material.name.toLowerCase() === matName.toLowerCase() &&
      Math.abs((l.pickup ? l.pickup.from : 0) - pickFrom) < 60000 &&
      (now - (l.createdAt || 0)) < 30000
    );

    if (recentDuplicate) {
      return res.status(200).json({
        ok: true,
        load: recentDuplicate,
        revision: stateDoc.revision,
        duplicate: true
      });
    }

    // Coordinates and distance
    const oCoords = CITIES[originCity] || {};
    const dCoords = CITIES[destCity] || {};
    const finalOriginLat = originLat != null && !isNaN(Number(originLat)) ? Number(originLat) : (oCoords.lat || 0);
    const finalOriginLng = originLng != null && !isNaN(Number(originLng)) ? Number(originLng) : (oCoords.lng || 0);
    const finalDestLat = destLat != null && !isNaN(Number(destLat)) ? Number(destLat) : (dCoords.lat || 0);
    const finalDestLng = destLng != null && !isNaN(Number(destLng)) ? Number(destLng) : (dCoords.lng || 0);

    const distanceKm = calculateRoadKm(originCity, destCity, finalOriginLat, finalOriginLng, finalDestLat, finalDestLng);

    // ID generation
    const maxId = Math.max(extractMaxLoadNum(state.loads), (state.seq && state.seq.load) || 1000);
    const newSeq = maxId + 1;
    state.seq = Object.assign({}, state.seq, { load: newSeq });
    const loadId = `LD-${newSeq}`;

    const bidWindowHrs = Number(body.bidWindowHrs) || 6;
    const bidCloseAt = now + bidWindowHrs * 3600000;

    const newLoad = {
      id: loadId,
      shipperId: req.auth.userId,
      title: String(body.title || matName).trim(),
      origin: {
        city: originCity,
        state: origin.state || oCoords.state || '',
        pincode: originPin,
        address: originAddr,
        lat: finalOriginLat,
        lng: finalOriginLng
      },
      destination: {
        city: destCity,
        state: destination.state || dCoords.state || '',
        pincode: destPin,
        address: destAddr,
        lat: finalDestLat,
        lng: finalDestLng
      },
      distanceKm: distanceKm,
      material: {
        name: matName,
        category: String(material.category || 'General freight').trim(),
        weightTons: weightTons,
        dims: String(material.dims || '').trim(),
        flags: material.flags || {}
      },
      need: {
        truckType: truckType,
        minCapacityTons: Number(need.minCapacityTons) || weightTons,
        bodyFt: Number(need.bodyFt) || null,
        count: Math.max(1, parseInt(need.count, 10) || 1)
      },
      pickup: {
        from: pickFrom,
        to: pickTo,
        flexible: !!pickup.flexible,
        flexDays: Number(pickup.flexDays) || 0
      },
      deliverBy: body.deliverBy ? Number(body.deliverBy) : null,
      mode: body.mode === 'blind' ? 'blind' : 'open',
      targetPrice: body.targetPrice ? Number(body.targetPrice) : null,
      ceiling: body.ceiling ? Number(body.ceiling) : null,
      bidCloseAt: bidCloseAt,
      status: 'open',
      awardedBidId: null,
      notified: [],
      views: 0,
      createdAt: now
    };

    // Match transporters to notify
    newLoad.notified = matchTransporters(state.transporters, state.trucks, newLoad, state.users);

    // Create notifications for matched transporters
    if (Array.isArray(newLoad.notified) && newLoad.notified.length > 0) {
      if (!Array.isArray(state.notifs)) state.notifs = [];
      let notifSeq = (state.seq && state.seq.notif) || 4000;
      for (const tpId of newLoad.notified) {
        notifSeq += 1;
        state.notifs.push({
          id: `N-${notifSeq}`,
          userId: tpId,
          targetId: newLoad.id,
          type: 'load_posted',
          kind: 'new-load',
          title: `New load: ${originCity} → ${destCity}`,
          body: `${weightTons}t ${matName} · ${truckType}`,
          href: `transporter/load.html?id=${newLoad.id}`,
          channel: 'app',
          at: now,
          read: false
        });
      }
      state.seq = Object.assign({}, state.seq, { notif: notifSeq });
      if (state.notifs.length > 400) state.notifs.splice(0, state.notifs.length - 400);
    }

    // Add event log
    if (!Array.isArray(state.events)) state.events = [];
    state.events.push({
      kind: 'load',
      text: `${newLoad.id} posted · ${originCity} → ${destCity} · notified ${newLoad.notified.length}`,
      at: now
    });
    if (state.events.length > 120) state.events.splice(0, state.events.length - 120);

    // Add canonical load to state
    const canonicalLoad = normalizeLoad(newLoad) || newLoad;
    state.loads.push(canonicalLoad);

    // Update shipper profile's loadsPosted
    if (Array.isArray(state.shippers)) {
      const sh = state.shippers.find(s => s && s.userId === req.auth.userId);
      if (sh) {
        sh.loadsPosted = (sh.loadsPosted || 0) + 1;
      }
    }

    // Save to MongoDB
    const updatedDoc = await AppState.findOneAndUpdate(
      { key: 'main' },
      {
        $set: {
          version: 1,
          data: state,
          updatedBy: req.auth.userId
        },
        $inc: { revision: 1 }
      },
      { returnDocument: 'after', upsert: true, runValidators: true }
    );

    res.status(201).json({
      ok: true,
      load: canonicalLoad,
      revision: updatedDoc.revision
    });
  } catch (err) { next(err); }
});

module.exports = router;
