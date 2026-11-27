const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { query } = require('../db');
const { auth, optionalAuth, requireRole } = require('../middleware/auth');
const { HttpError, asyncHandler } = require('../errors');
const { publicUser } = require('../services/auth');

const router = express.Router();

router.get('/me', auth, asyncHandler(async (req, res) => {
  const { rows } = await query('SELECT * FROM users WHERE id = $1', [req.user.id]);
  if (!rows[0]) throw new HttpError(404, 'User not found');
  res.json({ user: publicUser(rows[0]) });
}));

// FR-2: edit profile, privacy; FR-10 notification settings; FR-15 calm scroll settings
const patchSchema = z.object({
  name: z.string().trim().min(1).max(80),
  bio: z.string().max(300),
  avatar_url: z.string().url().max(500).nullable(),
  is_private: z.boolean(),
  calm_scroll: z.boolean(),
  daily_goal_minutes: z.number().int().min(5).max(600),
  notif_prefs: z.object({ follows: z.boolean(), comments: z.boolean(), saves: z.boolean(), invites: z.boolean() }).partial(),
}).partial();

router.patch('/me', auth, asyncHandler(async (req, res) => {
  const b = patchSchema.parse(req.body);
  const { rows } = await query(
    `UPDATE users SET
       name = COALESCE($2, name), bio = COALESCE($3, bio),
       avatar_url = CASE WHEN $4::boolean THEN $5::text ELSE avatar_url END,
       is_private = COALESCE($6, is_private), calm_scroll = COALESCE($7, calm_scroll),
       daily_goal_minutes = COALESCE($8, daily_goal_minutes),
       notif_prefs = notif_prefs || COALESCE($9::jsonb, '{}'::jsonb)
     WHERE id = $1 RETURNING *`,
    [req.user.id, b.name ?? null, b.bio ?? null, 'avatar_url' in b, b.avatar_url ?? null,
     b.is_private ?? null, b.calm_scroll ?? null, b.daily_goal_minutes ?? null,
     b.notif_prefs ? JSON.stringify(b.notif_prefs) : null]
  );
  res.json({ user: publicUser(rows[0]) });
}));

// FR-3: delete account and all associated data (foreign keys cascade).
router.delete('/me', auth, asyncHandler(async (req, res) => {
  const { password } = z.object({ password: z.string() }).parse(req.body);
  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  if (rows[0]?.password_hash && !(await bcrypt.compare(password, rows[0].password_hash))) {
    throw new HttpError(401, 'Wrong password');
  }
  await query('DELETE FROM users WHERE id = $1', [req.user.id]);
  res.status(204).end();
}));

// DPDP Act: data export.
router.get('/me/export', auth, asyncHandler(async (req, res) => {
  const id = req.user.id;
  const [user, pins, boards, comments, likes, follows, notifications] = await Promise.all([
    query('SELECT * FROM users WHERE id = $1', [id]),
    query('SELECT * FROM pins WHERE owner_id = $1', [id]),
    query('SELECT * FROM boards WHERE owner_id = $1', [id]),
    query('SELECT * FROM comments WHERE user_id = $1', [id]),
    query('SELECT pin_id FROM likes WHERE user_id = $1', [id]),
    query('SELECT target_type, target_id FROM follows WHERE follower_id = $1', [id]),
    query('SELECT type, data, created_at FROM notifications WHERE user_id = $1', [id]),
  ]);
  res.setHeader('Content-Disposition', 'attachment; filename="moodly-data-export.json"');
  res.json({
    exported_at: new Date().toISOString(), user: publicUser(user.rows[0]), pins: pins.rows, boards: boards.rows,
    comments: comments.rows, likes: likes.rows, follows: follows.rows, notifications: notifications.rows,
  });
}));

router.post('/me/become-creator', auth, asyncHandler(async (req, res) => {
  const { rows } = await query(`UPDATE users SET role = 'creator' WHERE id = $1 AND role = 'user' RETURNING role`, [req.user.id]);
  res.json({ role: rows[0]?.role || req.user.role, note: 'Log in again (or refresh your token) to receive the new role.' });
}));

// FR-19: creator dashboard (impressions, saves, follower growth).
router.get('/me/dashboard', auth, requireRole('creator', 'moderator', 'admin'), asyncHandler(async (req, res) => {
  const id = req.user.id;
  const [totals, saves, growth, top] = await Promise.all([
    query(`SELECT COUNT(*)::int AS pins, COALESCE(SUM(impressions),0)::int AS impressions FROM pins WHERE owner_id = $1 AND status <> 'removed'`, [id]),
    query(`SELECT COUNT(*)::int AS saves FROM board_pins bp JOIN pins p ON p.id = bp.pin_id WHERE p.owner_id = $1`, [id]),
    query(`SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, COUNT(*)::int AS new_followers
           FROM follows WHERE target_type = 'user' AND target_id = $1 AND created_at > now() - interval '30 days'
           GROUP BY 1 ORDER BY 1`, [id]),
    query(`SELECT p.id, p.title, p.impressions, (SELECT COUNT(*) FROM board_pins bp WHERE bp.pin_id = p.id)::int AS saves
           FROM pins p WHERE p.owner_id = $1 AND p.status = 'active' ORDER BY p.impressions DESC LIMIT 5`, [id]),
  ]);
  res.json({ ...totals.rows[0], ...saves.rows[0], follower_growth_30d: growth.rows, top_pins: top.rows });
}));

// Public profile. Private profiles only show name/username to others.
router.get('/:username', optionalAuth, asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT u.id, u.name, u.username, u.bio, u.avatar_url, u.is_private, u.role, u.status,
            (SELECT COUNT(*)::int FROM follows WHERE target_type='user' AND target_id=u.id) AS followers,
            (SELECT COUNT(*)::int FROM follows WHERE follower_id=u.id AND target_type='user') AS following,
            EXISTS (SELECT 1 FROM follows WHERE follower_id = $2::bigint AND target_type='user' AND target_id=u.id) AS followed_by_me
     FROM users u WHERE u.username = $1`,
    [req.params.username.toLowerCase(), req.user?.id ?? null]
  );
  const u = rows[0];
  if (!u || u.status === 'suspended') throw new HttpError(404, 'User not found');
  const own = req.user?.id === u.id;
  if (u.is_private && !own && !u.followed_by_me) {
    return res.json({ user: { id: u.id, name: u.name, username: u.username, is_private: true, followers: u.followers, followed_by_me: false } });
  }
  delete u.status;
  res.json({ user: u });
}));

module.exports = router;
