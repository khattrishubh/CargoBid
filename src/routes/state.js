'use strict';
const express = require('express');
const mongoose = require('mongoose');
const AppState = require('../models/AppState');
const User = require('../models/User');
const { normalizeState, validateState, createEmptyDb } = require('../stateNormalizer');

const router = express.Router();

/* Patch sparse user records in a state snapshot with full profile data from
   the users collection. Called before returning state to the client so the
   browser never receives id+role-only stubs that would break the shell. */
async function enrichUsers(data) {
  if (!data || !data.users || !data.users.length) return;
  const sparseIds = data.users.filter(u => u && u.id && !u.name).map(u => u.id);
  if (!sparseIds.length) return;
  const dbUsers = await User.find({ userId: { $in: sparseIds } }).select('userId name role company city').lean();
  const byId = {};
  dbUsers.forEach(u => { byId[u.userId] = u; });
  for (let i = 0; i < data.users.length; i++) {
    const u = data.users[i];
    if (u && u.id && !u.name && byId[u.id]) {
      const src = byId[u.id];
      data.users[i] = Object.assign({}, u, { name: src.name, company: src.company || src.name, city: src.city || '', avatarSeed: u.id });
    }
  }
}

/* Sanitize the session: if session.userId points to a user not in the users
   array, clear it so the client boots into a signed-out state rather than
   crashing or looping. */
function sanitizeSession(data) {
  if (!data || !data.session || !data.session.userId) return;
  const exists = (data.users || []).some(u => u && u.id === data.session.userId);
  if (!exists) data.session = Object.assign({}, data.session, { userId: null });
}

router.get('/', async (req, res, next) => {
  try {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database is disconnected.' });
    }
    const state = await AppState.findOne({ key: 'main' }).lean();
    if (!state) return res.status(404).json({ error: 'No saved application data.' });

    // Normalize and repair any malformed fields in stored state
    const normalized = normalizeState(state.data);
    if (!normalized) {
      console.error('CargoBid: unrepairable corrupted state detected in database key "main".');
      return res.status(500).json({
        error: 'Database state is severely corrupted and cannot be repaired.',
        recoverable: false,
        resetAvailable: true
      });
    }

    // Check if state had to be repaired (e.g. clock was number or seq was string)
    const clockWasNumber = typeof (state.data && state.data.clock) === 'number';
    const seqWasNotObject = typeof (state.data && state.data.seq) !== 'object' || Array.isArray(state.data && state.data.seq);
    if (clockWasNumber || seqWasNotObject) {
      try {
        await AppState.updateOne(
          { key: 'main' },
          { $set: { data: normalized, version: 1 } }
        );
        console.info('CargoBid: repaired and migrated legacy/corrupted state in MongoDB.');
      } catch (saveErr) {
        console.warn('CargoBid: notice: failed to update repaired state to DB:', saveErr.message);
      }
    }

    // Enrich any sparse user records before sending to client.
    await enrichUsers(normalized);
    sanitizeSession(normalized);
    res.json({ revision: state.revision, data: normalized });
  } catch (err) { next(err); }
});

router.put('/', async (req, res, next) => {
  try {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database is disconnected.' });
    }

    const rawData = req.body && req.body.data;
    if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
      return res.status(400).json({ error: 'State must be an object.' });
    }

    // Normalize incoming data before validation
    const normalized = normalizeState(rawData);
    if (!normalized) {
      return res.status(400).json({ error: 'Invalid state document.' });
    }

    // Validate normalized state against strict schema
    const validationError = validateState(normalized);
    if (validationError) {
      return res.status(400).json({ error: validationError });
    }

    const existing = await AppState.findOne({ key: 'main' }).select('revision').lean();
    const expected = req.body.revision;
    if (existing && Number.isInteger(expected) && expected !== existing.revision) {
      return res.status(409).json({
        error: 'Application data changed in another session. Reload before saving.',
        revision: existing.revision
      });
    }

    const state = await AppState.findOneAndUpdate(
      { key: 'main' },
      {
        $set: { version: 1, data: normalized, updatedBy: (req.auth && req.auth.userId) || 'system' },
        $inc: { revision: 1 }
      },
      { returnDocument: 'after', upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );

    res.json({ revision: state.revision });
  } catch (err) { next(err); }
});

// Explicit reset/reseed endpoint with backup
router.post('/reset', async (req, res, next) => {
  try {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database is disconnected.' });
    }

    const existing = await AppState.findOne({ key: 'main' }).lean();
    if (existing && existing.data) {
      // Create backup of old state so user data is never lost silently
      const backupKey = `backup-${Date.now()}`;
      await AppState.create({
        key: backupKey,
        version: 1,
        revision: existing.revision,
        data: existing.data,
        updatedBy: (req.auth && req.auth.userId) || 'reset-backup'
      }).catch(bErr => console.warn('Could not store backup:', bErr.message));
    }

    const fresh = createEmptyDb();
    const updated = await AppState.findOneAndUpdate(
      { key: 'main' },
      {
        $set: { version: 1, data: fresh, updatedBy: (req.auth && req.auth.userId) || 'reset' },
        $inc: { revision: 1 }
      },
      { returnDocument: 'after', upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );

    res.json({ ok: true, revision: updated.revision, data: fresh });
  } catch (err) { next(err); }
});

module.exports = router;
module.exports.validateState = validateState;
module.exports.normalizeState = normalizeState;
module.exports.enrichUsers = enrichUsers;
module.exports.sanitizeSession = sanitizeSession;
