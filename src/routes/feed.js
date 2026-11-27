const express = require('express');
const { z } = require('zod');
const config = require('../config');
const { query } = require('../db');
const { auth, optionalAuth } = require('../middleware/auth');
const { HttpError, asyncHandler } = require('../errors');

const router = express.Router();

const encode = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function decode(c) {
  try { return JSON.parse(Buffer.from(c, 'base64url').toString()); } catch { throw new HttpError(400, 'Bad cursor'); }
}

// FR-7 + FR-11 + FR-15: personalised feed, re-ranked by mood, cursor-paginated in pages of 20.
// rank = 2 if the pin matches the chosen mood, +1 if it is from someone you follow.
// Ordering by rank first means matching pins fill the feed (FR-11: >= 70% match when enough content exists).
router.get('/', optionalAuth, asyncHandler(async (req, res) => {
  const q = z.object({ mood: z.string().optional(), cursor: z.string().optional() }).parse(req.query);
  const me = req.user?.id ?? null;

  let mood = q.mood || null;
  let calm = null;
  if (me) {
    const u = (await query('SELECT current_mood, calm_scroll, daily_goal_minutes FROM users WHERE id = $1', [me])).rows[0];
    if (!mood) mood = u?.current_mood || null;
    if (u?.calm_scroll) {
      const used = (await query('SELECT COALESCE(seconds,0) AS s FROM usage_daily WHERE user_id = $1 AND day = CURRENT_DATE', [me])).rows[0];
      const minutes = Math.floor((used?.s || 0) / 60);
      calm = { enabled: true, goal_minutes: u.daily_goal_minutes, minutes_today: minutes, take_a_break: minutes >= u.daily_goal_minutes };
    }
  }
  if (mood) {
    const ok = await query('SELECT 1 FROM moods WHERE slug = $1', [mood]);
    if (!ok.rows[0]) throw new HttpError(400, 'Unknown mood');
  }

  const c = q.cursor ? decode(q.cursor) : null;
  const limit = config.limits.feedPageSize;
  const { rows } = await query(
    `SELECT * FROM (
       SELECT p.id, p.owner_id, u.username AS owner_username, p.media_type, p.thumb_url, p.medium_url, p.media_url,
              p.title, p.mood_tags, p.palette, p.created_at, p.created_at::text AS cursor_ts,
              ((CASE WHEN $2::text IS NOT NULL AND $2::text = ANY(p.mood_tags) THEN 2 ELSE 0 END)
               + (CASE WHEN f.follower_id IS NOT NULL THEN 1 ELSE 0 END)) AS rank
       FROM pins p
       JOIN users u ON u.id = p.owner_id
       LEFT JOIN follows f ON f.follower_id = $1::bigint AND f.target_type = 'user' AND f.target_id = p.owner_id
       WHERE p.status = 'active' AND u.status = 'active'
         AND (u.is_private = false OR u.id = $1::bigint OR f.follower_id IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = $1::bigint AND b.blocked_id = p.owner_id)
                                                   OR (b.blocker_id = p.owner_id AND b.blocked_id = $1::bigint))
     ) x
     WHERE ($3::int IS NULL OR (x.rank, x.created_at, x.id) < ($3::int, $4::timestamptz, $5::bigint))
     ORDER BY x.rank DESC, x.created_at DESC, x.id DESC
     LIMIT $6`,
    [me, mood, c?.r ?? null, c?.t ?? null, c?.id ?? null, limit + 1]
  );

  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const out = page.map(({ cursor_ts, rank, ...pin }) => ({ ...pin, mood_match: rank >= 2 }));
  res.json({
    mood, pins: out, calm,
    next_cursor: hasMore ? encode({ r: last.rank, t: last.cursor_ts, id: last.id }) : null,
  });
}));

// Calm Scroll: the app reports time spent (seconds) so we can tell it when the daily goal is reached.
router.post('/usage', auth, asyncHandler(async (req, res) => {
  const { seconds } = z.object({ seconds: z.number().int().min(1).max(3600) }).parse(req.body);
  const { rows } = await query(
    `INSERT INTO usage_daily (user_id, day, seconds) VALUES ($1, CURRENT_DATE, $2)
     ON CONFLICT (user_id, day) DO UPDATE SET seconds = usage_daily.seconds + $2 RETURNING seconds`,
    [req.user.id, seconds]
  );
  const u = (await query('SELECT daily_goal_minutes FROM users WHERE id = $1', [req.user.id])).rows[0];
  const minutes = Math.floor(rows[0].seconds / 60);
  res.json({ minutes_today: minutes, goal_minutes: u.daily_goal_minutes, take_a_break: minutes >= u.daily_goal_minutes });
}));

module.exports = router;
