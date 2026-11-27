// Scheduled jobs (SRS: "Cron or a job scheduler for Time Capsule unlocks ... and cleanup").
const cron = require('node-cron');
const { query } = require('../db');
const { notify } = require('../services/notify');

// FR-12: every minute, unlock due capsules and notify the owner and collaborators (once).
async function unlockCapsules() {
  const { rows } = await query(
    `UPDATE boards SET unlock_notified = TRUE
     WHERE is_time_capsule AND NOT unlock_notified AND unlock_at <= now()
     RETURNING id, owner_id, title, capsule_note`
  );
  for (const b of rows) {
    const collabs = await query('SELECT user_id FROM board_collaborators WHERE board_id = $1', [b.id]);
    const people = [b.owner_id, ...collabs.rows.map((c) => c.user_id)];
    for (const uid of people) {
      await notify(uid, 'capsule_unlocked', { board_id: b.id, title: b.title, note: uid === b.owner_id ? b.capsule_note : undefined });
    }
    console.log(`[jobs] Time capsule unlocked: board ${b.id}`);
  }
}

async function cleanup() {
  await query('DELETE FROM refresh_tokens WHERE expires_at < now()');
  await query('DELETE FROM password_resets WHERE expires_at < now()');
  await query('DELETE FROM otps WHERE expires_at < now()');
  await query(`DELETE FROM usage_daily WHERE day < CURRENT_DATE - 30`);
}

function startJobs() {
  const run = (name, fn) => () => fn().catch((e) => console.error(`[jobs] ${name} failed:`, e.message));
  cron.schedule('* * * * *', run('unlockCapsules', unlockCapsules));
  cron.schedule('0 3 * * *', run('cleanup', cleanup));
  run('unlockCapsules', unlockCapsules)();   // catch up after downtime
}

module.exports = { startJobs };
