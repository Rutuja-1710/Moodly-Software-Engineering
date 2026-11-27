const { query } = require('../db');
const { HttpError } = require('../errors');

async function getBoard(boardId) {
  const { rows } = await query('SELECT * FROM boards WHERE id = $1', [boardId]);
  if (!rows[0]) throw new HttpError(404, 'Board not found');
  return rows[0];
}

async function isCollaborator(boardId, userId) {
  if (!userId) return false;
  const { rows } = await query('SELECT 1 FROM board_collaborators WHERE board_id = $1 AND user_id = $2', [boardId, userId]);
  return rows.length > 0;
}

// Public: anyone. Shared: owner + collaborators. Private: owner only.
async function canView(board, userId) {
  if (board.visibility === 'public') return true;
  if (!userId) return false;
  if (board.owner_id === userId) return true;
  return board.visibility === 'shared' && (await isCollaborator(board.id, userId));
}

// Owner and collaborators may add pins.
async function canEdit(board, userId) {
  if (!userId) return false;
  return board.owner_id === userId || (await isCollaborator(board.id, userId));
}

const isLocked = (board) => board.is_time_capsule && board.unlock_at && new Date(board.unlock_at) > new Date();

async function addPinToBoard(boardId, pinId, userId) {
  const { rows } = await query('SELECT 1 FROM pins WHERE id = $1 AND status = $2', [pinId, 'active']);
  if (!rows[0]) throw new HttpError(404, 'Pin not found');
  await query(
    `INSERT INTO board_pins (board_id, pin_id, position, added_by)
     VALUES ($1, $2, COALESCE((SELECT MAX(position) + 1 FROM board_pins WHERE board_id = $1), 0), $3)
     ON CONFLICT DO NOTHING`,
    [boardId, pinId, userId]
  );
}

module.exports = { getBoard, isCollaborator, canView, canEdit, isLocked, addPinToBoard };
