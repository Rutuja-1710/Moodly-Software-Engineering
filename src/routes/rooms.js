const express = require('express');
const { z } = require('zod');
const { query } = require('../db');
const { auth } = require('../middleware/auth');
const { HttpError, asyncHandler } = require('../errors');
const { getBoard, isLocked } = require('../services/boards');
const { getRoom, assertCanJoin, roomState } = require('../services/rooms');

const router = express.Router();

// FR-13: create a Co-Pin Room on a board you own. Invite friends first with POST /boards/:id/collaborators.
router.post('/', auth, asyncHandler(async (req, res) => {
  const { board_id } = z.object({ board_id: z.coerce.number().int().positive() }).parse(req.body);
  const board = await getBoard(board_id);
  if (board.owner_id !== req.user.id) throw new HttpError(403, 'Only the board owner can open a room');
  if (isLocked(board)) throw new HttpError(409, 'A sealed time capsule cannot have a live room');
  const { rows } = await query('INSERT INTO rooms (board_id, owner_id) VALUES ($1,$2) RETURNING *', [board_id, req.user.id]);
  res.status(201).json({ room: rows[0], socket_hint: 'Connect with Socket.IO and emit "room:join" with { room_id }' });
}));

router.get('/:id(\\d+)', auth, asyncHandler(async (req, res) => {
  const room = await getRoom(req.params.id);
  await assertCanJoin(room, req.user.id);
  res.json({ room, ...(await roomState(room.id)) });
}));

router.post('/:id(\\d+)/close', auth, asyncHandler(async (req, res) => {
  const room = await getRoom(req.params.id);
  if (room.owner_id !== req.user.id) throw new HttpError(403, 'Only the owner can close the room');
  await query(`UPDATE rooms SET status = 'closed' WHERE id = $1`, [room.id]);
  res.json({ ok: true, ...(await roomState(room.id)) });   // final ranked shortlist
}));

module.exports = router;
