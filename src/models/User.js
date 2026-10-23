'use strict';
const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  userId:       { type: String, required: true, unique: true, trim: true, maxlength: 64 },
  username:     { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 80 },
  name:         { type: String, required: true, trim: true, maxlength: 120 },
  company:      { type: String, trim: true, maxlength: 160 },
  city:         { type: String, trim: true, maxlength: 100 },
  // Full location: stored as "City, State" or whatever the user types / geocodes
  location:     { type: String, trim: true, maxlength: 200 },
  // Contact details
  phone:        { type: String, trim: true, maxlength: 20 },
  email:        { type: String, trim: true, lowercase: true, maxlength: 120 },
  role:         { type: String, enum: ['shipper', 'transporter', 'admin'], required: true },
  passwordHash: { type: String, required: true, select: false },
  active:       { type: Boolean, default: true }
}, { timestamps: true, strict: 'throw' });

module.exports = mongoose.model('User', userSchema);
