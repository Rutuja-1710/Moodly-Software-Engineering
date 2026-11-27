const express = require('express');
const { z } = require('zod');
const { query } = require('../db');
const { auth } = require('../middleware/auth');
const { HttpError, asyncHandler } = require('../errors');

const router = express.Router();

router.get('/', asyncHandler(async (_req, res) => {
  res.json({ moods: (await query('SELECT slug, label FROM moods ORDER BY label')).rows });
}));

// Mood Mode: remember the mood the user picked. Pass null to switch it off.
router.put('/current', auth, asyncHandler(async (req, res) => {
  const { mood } = z.object({ mood: z.string().nullable() }).parse(req.body);
  if (mood) {
    const ok = await query('SELECT 1 FROM moods WHERE slug = $1', [mood]);
    if (!ok.rows[0]) throw new HttpError(400, 'Unknown mood');
  }
  await query('UPDATE users SET current_mood = $2 WHERE id = $1', [req.user.id, mood]);
  res.json({ current_mood: mood });
}));

module.exports = router;
