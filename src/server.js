const http = require('http');
const config = require('./config');
const app = require('./app');
const { pool } = require('./db');
const { initRealtime } = require('./realtime');
const { startJobs } = require('./jobs/scheduler');

(async () => {
  try {
    await pool.query('SELECT 1');
  } catch (err) {
    console.error('Cannot connect to PostgreSQL. Is it running, and is DATABASE_URL correct?\n', err.message);
    process.exit(1);
  }
  const server = http.createServer(app);
  initRealtime(server);
  startJobs();
  server.listen(config.port, () => console.log(`Moodly API running at http://localhost:${config.port}  (health: /health)`));

  const stop = () => server.close(() => pool.end().then(() => process.exit(0)));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
})();
