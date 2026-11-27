const express = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const { query } = require('../db');
const { auth, requireRole } = require('../middleware/auth');
const { HttpError, asyncHandler } = require('../errors');
const { notify } = require('../services/notify');

const router = express.Router();
const mod = [auth, requireRole('moderator', 'admin')];

// FR-17: report content / users.
router.post('/reports', auth, asyncHandler(async (req, res) => {
  const b = z.object({
    target_type: z.enum(['pin', 'comment', 'user']),
    target_id: z.coerce.number().int().positive(),
    reason: z.string().trim().min(3).max(500),
  }).parse(req.body);
  const { rows } = await query(
    'INSERT INTO reports (reporter_id, target_type, target_id, reason) VALUES ($1,$2,$3,$4) RETURNING id',
    [req.user.id, b.target_type, b.target_id, b.reason]
  );
  res.status(201).json({ report_id: rows[0].id });
}));

// FR-17: block / unblock users.
router.get('/blocks', auth, asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT u.id, u.username FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = $1`, [req.user.id]);
  res.json({ blocked: rows });
}));
router.post('/blocks/:userId(\\d+)', auth, asyncHandler(async (req, res) => {
  const id = Number(req.params.userId);
  if (id === req.user.id) throw new HttpError(400, 'You cannot block yourself');
  await query('INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.user.id, id]);
  // Blocking also removes follows in both directions.
  await query(`DELETE FROM follows WHERE target_type='user' AND ((follower_id=$1 AND target_id=$2) OR (follower_id=$2 AND target_id=$1))`, [req.user.id, id]);
  res.json({ blocked: true });
}));
router.delete('/blocks/:userId(\\d+)', auth, asyncHandler(async (req, res) => {
  await query('DELETE FROM blocks WHERE blocker_id = $1 AND blocked_id = $2', [req.user.id, req.params.userId]);
  res.json({ blocked: false });
}));

// FR-18: copyright takedown requests (anyone may file; moderators must handle within 48 hours).
router.post('/copyright-claims',
  rateLimit({ windowMs: 60 * 60 * 1000, limit: 10 }),
  asyncHandler(async (req, res) => {
    const b = z.object({
      pin_id: z.coerce.number().int().positive(),
      claimant_name: z.string().trim().min(1).max(100),
      claimant_email: z.string().trim().email(),
      details: z.string().trim().min(10).max(2000),
    }).parse(req.body);
    const { rows } = await query(
      'INSERT INTO copyright_claims (pin_id, claimant_name, claimant_email, details) VALUES ($1,$2,$3,$4) RETURNING id, due_at',
      [b.pin_id, b.claimant_name, b.claimant_email, b.details]
    );
    res.status(201).json({ claim_id: rows[0].id, respond_by: rows[0].due_at });
  }));

// ---- Moderator tools ----

router.get('/mod/queue', ...mod, asyncHandler(async (_req, res) => {
  const [reports, held, claims] = await Promise.all([
    query(`SELECT * FROM reports WHERE status = 'open' ORDER BY created_at LIMIT 100`),
    query(`SELECT id, owner_id, title, media_url, created_at FROM pins WHERE status = 'held' ORDER BY created_at LIMIT 100`),
    query(`SELECT *, due_at < now() AS overdue FROM copyright_claims WHERE status = 'open' ORDER BY due_at LIMIT 100`),
  ]);
  res.json({ reports: reports.rows, held_pins: held.rows, copyright_claims: claims.rows });
}));

router.post('/mod/pins/:id(\\d+)/approve', ...mod, asyncHandler(async (req, res) => {
  await query(`UPDATE pins SET status = 'active' WHERE id = $1 AND status = 'held'`, [req.params.id]);
  await query(`UPDATE reports SET status = 'resolved' WHERE target_type = 'pin' AND target_id = $1`, [req.params.id]);
  res.json({ ok: true });
}));

router.post('/mod/pins/:id(\\d+)/remove', ...mod, asyncHandler(async (req, res) => {
  const { rows } = await query(`UPDATE pins SET status = 'removed' WHERE id = $1 RETURNING owner_id, title`, [req.params.id]);
  if (!rows[0]) throw new HttpError(404, 'Pin not found');
  await query(`UPDATE reports SET status = 'resolved' WHERE target_type = 'pin' AND target_id = $1`, [req.params.id]);
  await query(`UPDATE copyright_claims SET status = 'resolved' WHERE pin_id = $1`, [req.params.id]);
  await notify(rows[0].owner_id, 'content_removed', { pin_id: Number(req.params.id), title: rows[0].title });
  res.json({ ok: true });
}));

router.delete('/mod/comments/:id(\\d+)', ...mod, asyncHandler(async (req, res) => {
  await query('DELETE FROM comments WHERE id = $1', [req.params.id]);
  await query(`UPDATE reports SET status = 'resolved' WHERE target_type = 'comment' AND target_id = $1`, [req.params.id]);
  res.status(204).end();
}));

router.post('/mod/users/:id(\\d+)/warn', ...mod, asyncHandler(async (req, res) => {
  const { message } = z.object({ message: z.string().trim().min(3).max(500) }).parse(req.body);
  await notify(Number(req.params.id), 'warning', { message });
  res.json({ ok: true });
}));

router.post('/mod/users/:id(\\d+)/suspend', ...mod, asyncHandler(async (req, res) => {
  const target = (await query('SELECT role FROM users WHERE id = $1', [req.params.id])).rows[0];
  if (!target) throw new HttpError(404, 'User not found');
  if (['moderator', 'admin'].includes(target.role) && req.user.role !== 'admin') throw new HttpError(403, 'Only admins can suspend staff');
  await query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [req.params.id]);
  await query('DELETE FROM refresh_tokens WHERE user_id = $1', [req.params.id]);
  res.json({ ok: true });
}));

router.post('/mod/users/:id(\\d+)/reinstate', ...mod, asyncHandler(async (req, res) => {
  await query(`UPDATE users SET status = 'active' WHERE id = $1`, [req.params.id]);
  res.json({ ok: true });
}));

router.post('/mod/reports/:id(\\d+)/resolve', ...mod, asyncHandler(async (req, res) => {
  await query(`UPDATE reports SET status = 'resolved' WHERE id = $1`, [req.params.id]);
  res.json({ ok: true });
}));

// Admins manage moods / categories.
router.post('/admin/moods', auth, requireRole('admin'), asyncHandler(async (req, res) => {
  const b = z.object({ slug: z.string().regex(/^[a-z0-9_-]{2,30}$/), label: z.string().trim().min(1).max(40) }).parse(req.body);
  await query('INSERT INTO moods (slug, label) VALUES ($1,$2)', [b.slug, b.label]);
  res.status(201).json({ ok: true });
}));

router.post('/admin/users/:id(\\d+)/role', auth, requireRole('admin'), asyncHandler(async (req, res) => {
  const { role } = z.object({ role: z.enum(['user', 'creator', 'moderator', 'admin']) }).parse(req.body);
  await query('UPDATE users SET role = $2 WHERE id = $1', [req.params.id, role]);
  res.json({ ok: true });
}));

module.exports = router;
