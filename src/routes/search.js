const express = require('express');
const { z } = require('zod');
const { query } = require('../db');
const { optionalAuth } = require('../middleware/auth');
const { asyncHandler } = require('../errors');

const router = express.Router();

const likeEscape = (s) => s.replace(/[\\%_]/g, '\\$&');

// FR-8: keyword search with filters (type, colour, mood). Simple ILIKE search over Postgres;
// swap for Elasticsearch/OpenSearch when data grows (as the SRS describes).
router.get('/', optionalAuth, asyncHandler(async (req, res) => {
  const q = z.object({
    q: z.string().trim().max(100).optional(),
    type: z.enum(['image', 'video']).optional(),
    mood: z.string().optional(),
    color: z.string().regex(/^#?[0-9a-fA-F]{6}$/).optional(),
    page: z.coerce.number().int().min(1).default(1),
  }).parse(req.query);
  const limit = 20;

  let r = null, g = null, b = null;
  if (q.color) {
    const h = q.color.replace('#', '');
    r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16);
  }
  const pattern = q.q ? `%${likeEscape(q.q)}%` : null;

  const { rows } = await query(
    `SELECT p.id, p.title, p.media_type, p.thumb_url, p.medium_url, p.mood_tags, p.palette, u.username AS owner_username
     FROM pins p JOIN users u ON u.id = p.owner_id
     WHERE p.status = 'active' AND u.status = 'active' AND (u.is_private = false OR u.id = $1::bigint)
       AND ($2::text IS NULL OR p.title ILIKE $2 OR p.description ILIKE $2
            OR EXISTS (SELECT 1 FROM unnest(p.tags) t WHERE t ILIKE $2))
       AND ($3::text IS NULL OR p.media_type = $3)
       AND ($4::text IS NULL OR $4 = ANY(p.mood_tags))
       AND ($5::int IS NULL OR EXISTS (
            SELECT 1 FROM unnest(p.palette) c
            WHERE sqrt(power(('x' || substr(c, 2, 2))::bit(8)::int - $5::int, 2)
                     + power(('x' || substr(c, 4, 2))::bit(8)::int - $6::int, 2)
                     + power(('x' || substr(c, 6, 2))::bit(8)::int - $7::int, 2)) < 70))
       AND NOT EXISTS (SELECT 1 FROM blocks bl WHERE bl.blocker_id = $1::bigint AND bl.blocked_id = p.owner_id)
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT $8 OFFSET $9`,
    [req.user?.id ?? null, pattern, q.type ?? null, q.mood ?? null, r, g, b, limit, (q.page - 1) * limit]
  );
  res.json({ page: q.page, results: rows, has_more: rows.length === limit });
}));

// Auto-suggestions: tags and titles that start with what the user has typed.
router.get('/suggest', asyncHandler(async (req, res) => {
  const { q } = z.object({ q: z.string().trim().min(1).max(50) }).parse(req.query);
  const p = `${likeEscape(q)}%`;
  const { rows } = await query(
    `SELECT s FROM (
       SELECT DISTINCT t AS s FROM pins, unnest(tags) t WHERE status = 'active' AND t ILIKE $1
       UNION
       SELECT DISTINCT title AS s FROM pins WHERE status = 'active' AND title ILIKE $1
     ) x ORDER BY length(s), s LIMIT 8`,
    [p]
  );
  res.json({ suggestions: rows.map((r) => r.s) });
}));

module.exports = router;
