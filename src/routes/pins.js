const express = require('express');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { z } = require('zod');
const config = require('../config');
const { query } = require('../db');
const { auth, optionalAuth } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { HttpError, asyncHandler } = require('../errors');
const { autoTagMoods } = require('../services/mood');
const { extractPalette } = require('../services/palette');
const { scanUpload } = require('../services/moderation');
const { notify } = require('../services/notify');

const router = express.Router();
const url = (file) => `${config.publicUrl}/uploads/${file}`;
const rm = (file) => fs.promises.unlink(path.join(config.uploadDir, file)).catch(() => {});
const fileOf = (u) => (u ? path.basename(u) : null);

// "a, b, c" or ["a","b"] -> clean lowercase array (max 20)
function parseList(v) {
  if (v == null || v === '') return [];
  let arr = v;
  if (typeof v === 'string') {
    try { arr = JSON.parse(v); } catch { arr = v.split(','); }
  }
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((s) => String(s).trim().toLowerCase()).filter(Boolean))].slice(0, 20);
}

const fieldsSchema = z.object({
  title: z.string().trim().min(1).max(100),
  description: z.string().trim().max(1000).optional().default(''),
  link: z.string().trim().url().max(500).optional().or(z.literal('')),
});

async function validMoods(list) {
  if (!list.length) return [];
  const { rows } = await query('SELECT slug FROM moods WHERE slug = ANY($1::text[])', [list]);
  return rows.map((r) => r.slug);
}

const PIN_COLUMNS = `p.id, p.owner_id, u.username AS owner_username, p.media_type, p.media_url, p.thumb_url, p.medium_url,
  p.title, p.description, p.link, p.tags, p.mood_tags, p.palette, p.status, p.created_at`;

// FR-4: upload image/video with title, description, link and tags.
router.post('/', auth, upload.single('media'), asyncHandler(async (req, res) => {
  const file = req.file;
  if (!file) throw new HttpError(400, 'Attach a file in the "media" field');
  let thumbName = null, mediumName = null;
  const cleanup = () => Promise.all([rm(file.filename), thumbName && rm(thumbName), mediumName && rm(mediumName)]);
  try {
    const f = fieldsSchema.parse(req.body);
    const isImage = file.mimetype.startsWith('image/');
    if (isImage && file.size > config.limits.imageBytes) throw new HttpError(413, 'Images can be at most 20 MB');

    let palette = [];
    if (isImage) {
      // FR-6: compress and create multiple resolutions. sharp also rejects files that are not real images.
      const base = path.parse(file.filename).name;
      thumbName = `${base}_thumb.webp`;
      mediumName = `${base}_medium.webp`;
      try {
        await sharp(file.path).rotate().resize({ width: 320, withoutEnlargement: true }).webp({ quality: 75 }).toFile(path.join(config.uploadDir, thumbName));
        await sharp(file.path).rotate().resize({ width: 1080, withoutEnlargement: true }).webp({ quality: 80 }).toFile(path.join(config.uploadDir, mediumName));
        palette = await extractPalette(file.path, 5);
      } catch {
        await rm(thumbName); await rm(mediumName);
        throw new HttpError(400, 'File is not a valid image');
      }
    } else {
      // Quick MP4 sanity check: bytes 4-8 of an MP4 are "ftyp".
      const head = Buffer.alloc(12);
      const fd = await fs.promises.open(file.path, 'r');
      await fd.read(head, 0, 12, 0); await fd.close();
      if (head.toString('ascii', 4, 8) !== 'ftyp') throw new HttpError(400, 'File is not a valid MP4');
      // 60-second limit: check with ffprobe in production (not done here).
    }

    const tags = parseList(req.body.tags);
    // Moods: creator override wins (FR-11), otherwise auto-tag.
    let moods = await validMoods(parseList(req.body.mood_tags));
    if (!moods.length) moods = autoTagMoods({ title: f.title, description: f.description, tags });

    const scan = await scanUpload({ title: f.title, description: f.description, tags });
    const status = scan.flagged ? 'held' : 'active';   // FR-16

    const { rows } = await query(
      `INSERT INTO pins (owner_id, media_type, media_url, thumb_url, medium_url, title, description, link, tags, mood_tags, palette, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id, status, mood_tags, palette`,
      [req.user.id, isImage ? 'image' : 'video', url(file.filename), thumbName && url(thumbName), mediumName && url(mediumName),
       f.title, f.description, f.link || null, tags, moods, palette, status]
    );
    if (scan.flagged) {
      await query(`INSERT INTO reports (reporter_id, target_type, target_id, reason) VALUES (NULL, 'pin', $1, $2)`, [rows[0].id, `Auto-scan: ${scan.reason}`]);
    }
    res.status(201).json({
      pin: rows[0],
      message: scan.flagged ? 'Your pin is on hold while our moderators review it.' : 'Pin created',
    });
  } catch (err) {
    await cleanup();
    throw err;
  }
}));

async function loadPin(id, viewer) {
  const { rows } = await query(
    `SELECT ${PIN_COLUMNS}, u.is_private AS owner_private,
        (SELECT COUNT(*)::int FROM likes l WHERE l.pin_id = p.id) AS like_count,
        (SELECT COUNT(*)::int FROM comments c WHERE c.pin_id = p.id) AS comment_count,
        (SELECT COUNT(*)::int FROM board_pins bp WHERE bp.pin_id = p.id) AS save_count,
        EXISTS (SELECT 1 FROM likes l WHERE l.pin_id = p.id AND l.user_id = $2::bigint) AS liked_by_me
     FROM pins p JOIN users u ON u.id = p.owner_id WHERE p.id = $1`,
    [id, viewer?.id ?? null]
  );
  const pin = rows[0];
  if (!pin) throw new HttpError(404, 'Pin not found');
  const privileged = viewer && (viewer.id === pin.owner_id || ['moderator', 'admin'].includes(viewer.role));
  if (pin.status !== 'active' && !privileged) throw new HttpError(404, 'Pin not found');
  if (pin.owner_private && !privileged) {
    const f = viewer && (await query(`SELECT 1 FROM follows WHERE follower_id=$1 AND target_type='user' AND target_id=$2`, [viewer.id, pin.owner_id]));
    if (!f || !f.rows[0]) throw new HttpError(404, 'Pin not found');
  }
  delete pin.owner_private;
  return pin;
}

router.get('/:id(\\d+)', optionalAuth, asyncHandler(async (req, res) => {
  const pin = await loadPin(req.params.id, req.user);
  if (pin.status === 'active') query('UPDATE pins SET impressions = impressions + 1 WHERE id = $1', [pin.id]).catch(() => {});
  res.json({ pin });
}));

router.patch('/:id(\\d+)', auth, asyncHandler(async (req, res) => {
  const b = fieldsSchema.partial().parse(req.body);
  const own = await query('SELECT owner_id FROM pins WHERE id = $1', [req.params.id]);
  if (!own.rows[0]) throw new HttpError(404, 'Pin not found');
  if (own.rows[0].owner_id !== req.user.id) throw new HttpError(403, 'You can only edit your own pins');
  const tags = req.body.tags !== undefined ? parseList(req.body.tags) : null;
  const moods = req.body.mood_tags !== undefined ? await validMoods(parseList(req.body.mood_tags)) : null; // creator override
  const { rows } = await query(
    `UPDATE pins SET title = COALESCE($2, title), description = COALESCE($3, description),
       link = CASE WHEN $4::boolean THEN NULLIF($5::text, '') ELSE link END,
       tags = COALESCE($6::text[], tags), mood_tags = COALESCE($7::text[], mood_tags)
     WHERE id = $1 RETURNING id, title, description, link, tags, mood_tags`,
    [req.params.id, b.title ?? null, b.description ?? null, 'link' in b, b.link ?? null, tags, moods]
  );
  res.json({ pin: rows[0] });
}));

router.delete('/:id(\\d+)', auth, asyncHandler(async (req, res) => {
  const { rows } = await query('SELECT owner_id, media_url, thumb_url, medium_url FROM pins WHERE id = $1', [req.params.id]);
  const pin = rows[0];
  if (!pin) throw new HttpError(404, 'Pin not found');
  if (pin.owner_id !== req.user.id && !['moderator', 'admin'].includes(req.user.role)) throw new HttpError(403, 'Not allowed');
  await query('DELETE FROM pins WHERE id = $1', [req.params.id]);
  await Promise.all([pin.media_url, pin.thumb_url, pin.medium_url].filter(Boolean).map((u) => rm(fileOf(u))));
  res.status(204).end();
}));

// FR-7: related pins (shared tags / moods / same owner as tie-breaker).
router.get('/:id(\\d+)/related', optionalAuth, asyncHandler(async (req, res) => {
  const base = await loadPin(req.params.id, req.user);
  const { rows } = await query(
    `SELECT p.id, p.title, p.thumb_url, p.medium_url, p.media_type, p.mood_tags, p.palette,
            (SELECT COUNT(*) FROM unnest(p.tags) t WHERE t = ANY($2::text[])) * 2
          + (SELECT COUNT(*) FROM unnest(p.mood_tags) m WHERE m = ANY($3::text[])) AS score
     FROM pins p JOIN users u ON u.id = p.owner_id
     WHERE p.id <> $1 AND p.status = 'active' AND u.is_private = false AND u.status = 'active'
       AND (p.tags && $2::text[] OR p.mood_tags && $3::text[])
     ORDER BY score DESC, p.created_at DESC LIMIT 20`,
    [base.id, base.tags, base.mood_tags]
  );
  res.json({ pins: rows });
}));

// FR-9: like / unlike
router.post('/:id(\\d+)/like', auth, asyncHandler(async (req, res) => {
  const pin = await loadPin(req.params.id, req.user);
  const r = await query('INSERT INTO likes (user_id, pin_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING 1', [req.user.id, pin.id]);
  if (r.rows[0]) await notify(pin.owner_id, 'like', { pin_id: pin.id, by: req.user.id }, req.user.id);
  res.json({ liked: true });
}));
router.delete('/:id(\\d+)/like', auth, asyncHandler(async (req, res) => {
  await query('DELETE FROM likes WHERE user_id = $1 AND pin_id = $2', [req.user.id, req.params.id]);
  res.json({ liked: false });
}));

// FR-9: share link
router.get('/:id(\\d+)/share', optionalAuth, asyncHandler(async (req, res) => {
  const pin = await loadPin(req.params.id, req.user);
  res.json({ url: `${config.publicUrl}/pins/${pin.id}`, title: pin.title });
}));

// Comments
router.get('/:id(\\d+)/comments', optionalAuth, asyncHandler(async (req, res) => {
  await loadPin(req.params.id, req.user);
  const after = Number(req.query.after) || 0;
  const { rows } = await query(
    `SELECT c.id, c.body, c.created_at, u.username, u.avatar_url FROM comments c JOIN users u ON u.id = c.user_id
     WHERE c.pin_id = $1 AND c.id > $2 AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = $3::bigint AND b.blocked_id = c.user_id))
     ORDER BY c.id LIMIT 50`,
    [req.params.id, after, req.user?.id ?? null]
  );
  res.json({ comments: rows });
}));

router.post('/:id(\\d+)/comments', auth, asyncHandler(async (req, res) => {
  const { body } = z.object({ body: z.string().trim().min(1).max(500) }).parse(req.body);
  const pin = await loadPin(req.params.id, req.user);
  const { rows } = await query('INSERT INTO comments (pin_id, user_id, body) VALUES ($1,$2,$3) RETURNING id, body, created_at', [pin.id, req.user.id, body]);
  await notify(pin.owner_id, 'comment', { pin_id: pin.id, comment_id: rows[0].id, by: req.user.id }, req.user.id);
  res.status(201).json({ comment: rows[0] });
}));

module.exports = router;
