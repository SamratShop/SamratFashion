/**
 * SECURITY WARNING:
 * This script dumps administrator account details and password hashes to stdout.
 * It is strictly for local diagnostic development.
 * DO NOT execute this script on production servers or in CI/CD pipeline logs.
 */
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

async function findAdmins() {
  if ((process.env.NODE_ENV || '').toLowerCase() === 'production') {
    console.error('Refusing to run get-admin.js in production.');
    process.exit(1);
  }

  const mongoUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/samrat_fashion';
  await mongoose.connect(mongoUri);
  
  const db = mongoose.connection.db;
  const users = await db.collection('users').find({ role: { $in: ['ADMIN', 'SUPER_ADMIN'] } }).toArray();
  
  if (users.length === 0) {
    console.log("No admins found.");
  } else {
    users.forEach(u => {
      console.log(`Email: ${u.email}, Role: ${u.role}, HasPassword: ${Boolean(u.passwordHash || u.password)}`);
    });
  }
  
  await mongoose.disconnect();
  process.exit(0);
}

findAdmins().catch(console.error);
