const { query } = require('../db');
const { HttpError } = require('../errors');
const { getBoard, canEdit, addPinToBoard } = require('./boards');

async function getRoom(roomId) {
  const { rows } = await query('SELECT * FROM rooms WHERE id = $1', [roomId]);
  if (!rows[0]) throw new HttpError(404, 'Room not found');
  return rows[0];
}

// Only the board owner and invited collaborators may take part.
async function assertCanJoin(room, userId) {
  const board = await getBoard(room.board_id);
  if (!(await canEdit(board, userId))) throw new HttpError(403, 'You are not invited to this room');
  return board;
}

// Full room state, including the ranked shortlist (most votes first, then most reactions).
async function roomState(roomId) {
  const { rows } = await query(
    `SELECT p.id AS pin_id, p.title, p.thumb_url, p.medium_url, bp.added_by,
            (SELECT COUNT(*)::int FROM room_votes v WHERE v.room_id = $1 AND v.pin_id = p.id) AS votes,
            COALESCE((SELECT json_object_agg(emoji, n) FROM (
               SELECT emoji, COUNT(*)::int AS n FROM room_reactions r WHERE r.room_id = $1 AND r.pin_id = p.id GROUP BY emoji) e), '{}'::json) AS reactions,
            (SELECT COUNT(*)::int FROM room_reactions r WHERE r.room_id = $1 AND r.pin_id = p.id) AS reaction_total
     FROM rooms rm
     JOIN board_pins bp ON bp.board_id = rm.board_id
     JOIN pins p ON p.id = bp.pin_id AND p.status = 'active'
     WHERE rm.id = $1
     ORDER BY votes DESC, reaction_total DESC, bp.added_at`,
    [roomId]
  );
  return { room_id: Number(roomId), shortlist: rows };
}

async function addPin(room, userId, pinId) {
  if (room.status !== 'open') throw new HttpError(409, 'Room is closed');
  await addPinToBoard(room.board_id, pinId, userId);
}

async function toggleVote(room, userId, pinId) {
  if (room.status !== 'open') throw new HttpError(409, 'Room is closed');
  const del = await query('DELETE FROM room_votes WHERE room_id=$1 AND pin_id=$2 AND user_id=$3 RETURNING 1', [room.id, pinId, userId]);
  if (!del.rows[0]) await query('INSERT INTO room_votes (room_id, pin_id, user_id) VALUES ($1,$2,$3)', [room.id, pinId, userId]);
}

async function toggleReaction(room, userId, pinId, emoji) {
  if (room.status !== 'open') throw new HttpError(409, 'Room is closed');
  const del = await query('DELETE FROM room_reactions WHERE room_id=$1 AND pin_id=$2 AND user_id=$3 AND emoji=$4 RETURNING 1', [room.id, pinId, userId, emoji]);
  if (!del.rows[0]) await query('INSERT INTO room_reactions (room_id, pin_id, user_id, emoji) VALUES ($1,$2,$3,$4)', [room.id, pinId, userId, emoji]);
}

module.exports = { getRoom, assertCanJoin, roomState, addPin, toggleVote, toggleReaction };
