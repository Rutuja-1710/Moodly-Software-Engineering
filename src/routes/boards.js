const express = require('express');
const { z } = require('zod');
const { query, tx } = require('../db');
const { auth, optionalAuth } = require('../middleware/auth');
const { HttpError, asyncHandler } = require('../errors');
const { notify } = require('../services/notify');
const { getBoard, canView, canEdit, isLocked, addPinToBoard } = require('../services/boards');

const router = express.Router();

const boardSchema = z.object({
  title: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).default(''),
  visibility: z.enum(['public', 'private', 'shared']).default('public'),
  is_time_capsule: z.boolean().default(false),
  unlock_at: z.coerce.date().nullable().optional(),
  capsule_note: z.string().max(2000).nullable().optional(),
});

// FR-5 + FR-12: create a board (optionally a time capsule).
router.post('/', auth, asyncHandler(async (req, res) => {
  const b = boardSchema.parse(req.body);
  if (b.is_time_capsule && (!b.unlock_at || b.unlock_at <= new Date())) {
    throw new HttpError(400, 'A time capsule needs an unlock_at date in the future');
  }
  const { rows } = await query(
    `INSERT INTO boards (owner_id, title, description, visibility, is_time_capsule, unlock_at, capsule_note)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [req.user.id, b.title, b.description, b.visibility, b.is_time_capsule, b.is_time_capsule ? b.unlock_at : null, b.is_time_capsule ? b.capsule_note ?? null : null]
  );
  res.status(201).json({ board: rows[0] });
}));

// My boards (including boards shared with me).
router.get('/', auth, asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT b.id, b.title, b.description, b.visibility, b.is_time_capsule, b.unlock_at, b.owner_id,
            (SELECT COUNT(*)::int FROM board_pins bp WHERE bp.board_id = b.id) AS pin_count
     FROM boards b
     WHERE b.owner_id = $1 OR EXISTS (SELECT 1 FROM board_collaborators c WHERE c.board_id = b.id AND c.user_id = $1)
     ORDER BY b.created_at DESC`,
    [req.user.id]
  );
  res.json({ boards: rows });
}));

// Public boards of a user.
router.get('/by-user/:username', optionalAuth, asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT b.id, b.title, b.description, b.is_time_capsule, b.unlock_at,
            (SELECT COUNT(*)::int FROM board_pins bp WHERE bp.board_id = b.id) AS pin_count
     FROM boards b JOIN users u ON u.id = b.owner_id
     WHERE u.username = $1 AND b.visibility = 'public' AND u.status = 'active' ORDER BY b.created_at DESC`,
    [req.params.username.toLowerCase()]
  );
  res.json({ boards: rows });
}));

// View a board. FR-12: while a capsule is locked only title and pin count are shown (even to the owner).
router.get('/:id(\\d+)', optionalAuth, asyncHandler(async (req, res) => {
  const board = await getBoard(req.params.id);
  if (!(await canView(board, req.user?.id))) throw new HttpError(404, 'Board not found');
  const count = (await query('SELECT COUNT(*)::int AS n FROM board_pins WHERE board_id = $1', [board.id])).rows[0].n;

  if (isLocked(board)) {
    return res.json({ board: { id: board.id, title: board.title, is_time_capsule: true, locked: true, unlock_at: board.unlock_at, pin_count: count } });
  }
  const pins = await query(
    `SELECT p.id, p.title, p.media_type, p.thumb_url, p.medium_url, p.media_url, p.mood_tags, p.palette, bp.position, bp.added_by
     FROM board_pins bp JOIN pins p ON p.id = bp.pin_id
     WHERE bp.board_id = $1 AND p.status = 'active' ORDER BY bp.position, bp.added_at`,
    [board.id]
  );
  const collaborators = await query(
    `SELECT u.id, u.username FROM board_collaborators c JOIN users u ON u.id = c.user_id WHERE c.board_id = $1`, [board.id]
  );
  const full = { ...board, locked: false, pin_count: count, pins: pins.rows, collaborators: collaborators.rows };
  // The note to your future self is revealed only after unlock.
  res.json({ board: full });
}));

router.patch('/:id(\\d+)', auth, asyncHandler(async (req, res) => {
  const board = await getBoard(req.params.id);
  if (board.owner_id !== req.user.id) throw new HttpError(403, 'Only the owner can edit this board');
  const b = boardSchema.partial().parse(req.body);
  if (board.is_time_capsule && isLocked(board) && b.unlock_at && b.unlock_at < new Date(board.unlock_at)) {
    throw new HttpError(400, 'A sealed capsule can only be extended, not opened earlier');
  }
  const { rows } = await query(
    `UPDATE boards SET title = COALESCE($2, title), description = COALESCE($3, description),
       visibility = COALESCE($4, visibility),
       unlock_at = CASE WHEN is_time_capsule THEN COALESCE($5::timestamptz, unlock_at) ELSE unlock_at END,
       capsule_note = CASE WHEN is_time_capsule THEN COALESCE($6, capsule_note) ELSE capsule_note END
     WHERE id = $1 RETURNING *`,
    [board.id, b.title ?? null, b.description ?? null, b.visibility ?? null, b.unlock_at ?? null, b.capsule_note ?? null]
  );
  res.json({ board: rows[0] });
}));

router.delete('/:id(\\d+)', auth, asyncHandler(async (req, res) => {
  const board = await getBoard(req.params.id);
  if (board.owner_id !== req.user.id) throw new HttpError(403, 'Only the owner can delete this board');
  await query('DELETE FROM boards WHERE id = $1', [board.id]);
  res.status(204).end();
}));

// Save a pin to a board.
router.post('/:id(\\d+)/pins', auth, asyncHandler(async (req, res) => {
  const { pin_id } = z.object({ pin_id: z.coerce.number().int().positive() }).parse(req.body);
  const board = await getBoard(req.params.id);
  if (!(await canEdit(board, req.user.id))) throw new HttpError(403, 'You cannot add pins to this board');
  await addPinToBoard(board.id, pin_id, req.user.id);
  const pin = (await query('SELECT owner_id FROM pins WHERE id = $1', [pin_id])).rows[0];
  await notify(pin.owner_id, 'save', { pin_id, board_id: board.id, by: req.user.id }, req.user.id);
  res.status(201).json({ ok: true });
}));

router.delete('/:id(\\d+)/pins/:pinId(\\d+)', auth, asyncHandler(async (req, res) => {
  const board = await getBoard(req.params.id);
  if (!(await canEdit(board, req.user.id))) throw new HttpError(403, 'Not allowed');
  await query('DELETE FROM board_pins WHERE board_id = $1 AND pin_id = $2', [board.id, req.params.pinId]);
  res.status(204).end();
}));

// FR-5: reorder pins. Send the full ordered list of pin ids.
router.put('/:id(\\d+)/pins/order', auth, asyncHandler(async (req, res) => {
  const { pin_ids } = z.object({ pin_ids: z.array(z.coerce.number().int().positive()).min(1).max(1000) }).parse(req.body);
  const board = await getBoard(req.params.id);
  if (!(await canEdit(board, req.user.id))) throw new HttpError(403, 'Not allowed');
  await tx(async (c) => {
    for (let i = 0; i < pin_ids.length; i++) {
      await c.query('UPDATE board_pins SET position = $3 WHERE board_id = $1 AND pin_id = $2', [board.id, pin_ids[i], i]);
    }
  });
  res.json({ ok: true });
}));

// Invite a collaborator (shared boards, Co-Pin Rooms).
router.post('/:id(\\d+)/collaborators', auth, asyncHandler(async (req, res) => {
  const { username } = z.object({ username: z.string().trim().toLowerCase() }).parse(req.body);
  const board = await getBoard(req.params.id);
  if (board.owner_id !== req.user.id) throw new HttpError(403, 'Only the owner can invite people');
  const u = (await query(`SELECT id FROM users WHERE username = $1 AND status = 'active'`, [username])).rows[0];
  if (!u) throw new HttpError(404, 'User not found');
  const blocked = await query('SELECT 1 FROM blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)', [req.user.id, u.id]);
  if (blocked.rows[0]) throw new HttpError(403, 'You cannot invite this user');
  await query('INSERT INTO board_collaborators (board_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [board.id, u.id]);
  await notify(u.id, 'invite', { board_id: board.id, title: board.title, by: req.user.id }, req.user.id);
  res.status(201).json({ ok: true });
}));

router.delete('/:id(\\d+)/collaborators/:userId(\\d+)', auth, asyncHandler(async (req, res) => {
  const board = await getBoard(req.params.id);
  const self = Number(req.params.userId) === req.user.id;
  if (board.owner_id !== req.user.id && !self) throw new HttpError(403, 'Not allowed');
  await query('DELETE FROM board_collaborators WHERE board_id = $1 AND user_id = $2', [board.id, req.params.userId]);
  res.status(204).end();
}));

module.exports = router;
