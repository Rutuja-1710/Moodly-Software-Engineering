const express = require('express');
const { z } = require('zod');
const { query } = require('../db');
const { auth } = require('../middleware/auth');
const { HttpError, asyncHandler } = require('../errors');
const { notify } = require('../services/notify');

const router = express.Router();
const idParam = z.coerce.number().int().positive();

// FR-9: follow users and boards.
router.post('/users/:id(\\d+)/follow', auth, asyncHandler(async (req, res) => {
  const id = idParam.parse(req.params.id);
  if (id === req.user.id) throw new HttpError(400, 'You cannot follow yourself');
  const u = (await query(`SELECT id FROM users WHERE id = $1 AND status = 'active'`, [id])).rows[0];
  if (!u) throw new HttpError(404, 'User not found');
  const blocked = await query('SELECT 1 FROM blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)', [req.user.id, id]);
  if (blocked.rows[0]) throw new HttpError(403, 'You cannot follow this user');
  const r = await query(`INSERT INTO follows (follower_id, target_type, target_id) VALUES ($1,'user',$2) ON CONFLICT DO NOTHING RETURNING 1`, [req.user.id, id]);
  if (r.rows[0]) await notify(id, 'follow', { by: req.user.id }, req.user.id);
  res.json({ following: true });
}));
router.delete('/users/:id(\\d+)/follow', auth, asyncHandler(async (req, res) => {
  await query(`DELETE FROM follows WHERE follower_id = $1 AND target_type = 'user' AND target_id = $2`, [req.user.id, req.params.id]);
  res.json({ following: false });
}));

router.post('/boards/:id(\\d+)/follow', auth, asyncHandler(async (req, res) => {
  const b = (await query(`SELECT id, owner_id FROM boards WHERE id = $1 AND visibility = 'public'`, [req.params.id])).rows[0];
  if (!b) throw new HttpError(404, 'Board not found');
  const r = await query(`INSERT INTO follows (follower_id, target_type, target_id) VALUES ($1,'board',$2) ON CONFLICT DO NOTHING RETURNING 1`, [req.user.id, b.id]);
  if (r.rows[0]) await notify(b.owner_id, 'follow', { by: req.user.id, board_id: b.id }, req.user.id);
  res.json({ following: true });
}));
router.delete('/boards/:id(\\d+)/follow', auth, asyncHandler(async (req, res) => {
  await query(`DELETE FROM follows WHERE follower_id = $1 AND target_type = 'board' AND target_id = $2`, [req.user.id, req.params.id]);
  res.json({ following: false });
}));

// FR-10: notifications.
router.get('/notifications', auth, asyncHandler(async (req, res) => {
  const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
  const { rows } = await query(
    `SELECT id, type, data, is_read, created_at FROM notifications WHERE user_id = $1 AND id < $2 ORDER BY id DESC LIMIT 30`,
    [req.user.id, before]
  );
  const unread = (await query('SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND NOT is_read', [req.user.id])).rows[0].n;
  res.json({ unread, notifications: rows });
}));

router.post('/notifications/read', auth, asyncHandler(async (req, res) => {
  const { ids } = z.object({ ids: z.array(z.number().int()).optional() }).parse(req.body);
  await query(
    `UPDATE notifications SET is_read = TRUE WHERE user_id = $1 AND ($2::bigint[] IS NULL OR id = ANY($2::bigint[]))`,
    [req.user.id, ids ?? null]
  );
  res.json({ ok: true });
}));

module.exports = router;
