'use strict';
const mongoose = require('mongoose');
const appStateSchema = new mongoose.Schema({
  key: { type: String, default: 'main', unique: true },
  version: { type: Number, required: true, min: 1 },
  revision: { type: Number, default: 0, min: 0 },
  data: { type: mongoose.Schema.Types.Mixed, required: true },
  updatedBy: { type: String, required: true }
}, { timestamps: true, strict: 'throw', minimize: false });
module.exports = mongoose.model('AppState', appStateSchema);
