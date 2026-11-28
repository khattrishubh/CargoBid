'use strict';
// Exports an existing MongoDB database without changing its records.
require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
const fs = require('node:fs/promises');
const path = require('node:path');

async function main() {
  const destination = process.argv[2];
  if (!destination || !process.env.MONGODB_URI) throw new Error('Specify an output directory and set MONGODB_URI.');
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  try {
    const users = await mongoose.connection.collection('users').find({}).toArray();
    const states = await mongoose.connection.collection('appstates').find({}).toArray();
    await fs.mkdir(destination, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(destination, 'users.json'), JSON.stringify(users), { mode: 0o600, flag: 'wx' });
    await fs.writeFile(path.join(destination, 'state.json'), JSON.stringify(states), { mode: 0o600, flag: 'wx' });
    console.log(`Exported ${users.length} accounts and ${states.length} snapshots.`);
  } finally {
    await mongoose.disconnect();
  }
}
main().catch(() => { console.error('MongoDB export failed. Check connectivity, MONGODB_URI, and that the output files do not already exist.'); process.exitCode = 1; });
