const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config');
const { query } = require('../db');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('hex');

async function issueTokens(user) {
  const access_token = jwt.sign({ role: user.role }, config.jwtSecret, { subject: String(user.id), expiresIn: config.accessTtl });
  const refresh_token = randomToken();
  await query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, now() + make_interval(days => $3::int))`,
    [user.id, sha256(refresh_token), config.refreshDays]
  );
  return { access_token, refresh_token, token_type: 'Bearer', expires_in: 900 };
}

// Strip secrets before sending a user to the client.
const publicUser = (u) => ({
  id: u.id, name: u.name, username: u.username, email: u.email, phone: u.phone, role: u.role,
  bio: u.bio, avatar_url: u.avatar_url, is_private: u.is_private, current_mood: u.current_mood,
  calm_scroll: u.calm_scroll, daily_goal_minutes: u.daily_goal_minutes, notif_prefs: u.notif_prefs,
  created_at: u.created_at,
});

module.exports = { sha256, randomToken, issueTokens, publicUser };
