const path = require('path');
require('dotenv').config();

const env = process.env.NODE_ENV || 'development';
if (env === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in production');
}

module.exports = {
  env,
  port: Number(process.env.PORT) || 4000,
  databaseUrl: process.env.DATABASE_URL || 'postgres://moodly:moodly@localhost:5432/moodly',
  jwtSecret: process.env.JWT_SECRET || 'dev-only-secret',
  accessTtl: '15m',
  refreshDays: 30,
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000',
  publicUrl: process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 4000}`,
  uploadDir: path.resolve(process.env.UPLOAD_DIR || './uploads'),
  limits: {                     // SRS 2.2 constraints
    imageBytes: 20 * 1024 * 1024,
    videoBytes: 200 * 1024 * 1024,
    feedPageSize: 20,           // FR-15 / FR-7
    roomMaxParticipants: 20,    // FR-13
  },
};
