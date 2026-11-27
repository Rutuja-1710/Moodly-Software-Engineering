const { query } = require('../db');

// Which user preference switch controls which notification type (FR-10).
// Types not listed here (e.g. warnings, capsule unlocks) are always delivered.
const PREF_KEY = { follow: 'follows', comment: 'comments', save: 'saves', invite: 'invites' };

async function notify(userId, type, data = {}, actorId = null) {
  if (!userId || userId === actorId) return;
  const key = PREF_KEY[type];
  if (key) {
    const { rows } = await query('SELECT notif_prefs FROM users WHERE id = $1', [userId]);
    if (!rows[0] || rows[0].notif_prefs[key] === false) return;
  }
  await query('INSERT INTO notifications (user_id, type, data) VALUES ($1, $2, $3)', [userId, type, data]);
  // Production: also send push (FCM/APNs) or email/SMS here.
}

module.exports = { notify };
