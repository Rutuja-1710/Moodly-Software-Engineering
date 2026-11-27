const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { z } = require('zod');
const { query } = require('../db');
const { HttpError, asyncHandler } = require('../errors');
const { sha256, randomToken, issueTokens, publicUser } = require('../services/auth');

const router = express.Router();

const registerSchema = z.object({
  name: z.string().trim().min(1).max(80),
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{3,30}$/, '3-30 letters, numbers or underscores'),
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8).max(100),
  birth_year: z.number().int().min(1900).max(new Date().getFullYear()),
});

// FR-1: register with email + password. No under-13 accounts; under-18 are flagged as minors (DPDP Act).
router.post('/register', asyncHandler(async (req, res) => {
  const b = registerSchema.parse(req.body);
  const age = new Date().getFullYear() - b.birth_year;
  if (age < 13) throw new HttpError(403, 'You must be at least 13 years old to join Moodly');
  const hash = await bcrypt.hash(b.password, 12);
  const { rows } = await query(
    `INSERT INTO users (name, username, email, password_hash, is_minor) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [b.name, b.username, b.email, hash, age < 18]
  );
  res.status(201).json({ user: publicUser(rows[0]), ...(await issueTokens(rows[0])) });
}));

router.post('/login', asyncHandler(async (req, res) => {
  const b = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string() }).parse(req.body);
  const { rows } = await query('SELECT * FROM users WHERE email = $1', [b.email]);
  const user = rows[0];
  const ok = user && user.password_hash && (await bcrypt.compare(b.password, user.password_hash));
  if (!ok) throw new HttpError(401, 'Wrong email or password');
  if (user.status === 'suspended') throw new HttpError(403, 'Account suspended');
  res.json({ user: publicUser(user), ...(await issueTokens(user)) });
}));

// Refresh-token rotation: each refresh token works once.
router.post('/refresh', asyncHandler(async (req, res) => {
  const { refresh_token } = z.object({ refresh_token: z.string() }).parse(req.body);
  const { rows } = await query(
    `DELETE FROM refresh_tokens WHERE token_hash = $1 AND expires_at > now() RETURNING user_id`,
    [sha256(refresh_token)]
  );
  if (!rows[0]) throw new HttpError(401, 'Invalid refresh token');
  const u = await query('SELECT * FROM users WHERE id = $1', [rows[0].user_id]);
  if (!u.rows[0] || u.rows[0].status === 'suspended') throw new HttpError(403, 'Account unavailable');
  res.json(await issueTokens(u.rows[0]));
}));

router.post('/logout', asyncHandler(async (req, res) => {
  const { refresh_token } = z.object({ refresh_token: z.string() }).parse(req.body);
  await query('DELETE FROM refresh_tokens WHERE token_hash = $1', [sha256(refresh_token)]);
  res.json({ ok: true });
}));

// Password reset. Always answers 200 so emails cannot be probed.
router.post('/forgot-password', asyncHandler(async (req, res) => {
  const { email } = z.object({ email: z.string().trim().toLowerCase().email() }).parse(req.body);
  const { rows } = await query('SELECT id FROM users WHERE email = $1', [email]);
  if (rows[0]) {
    const token = randomToken();
    await query(
      `INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '30 minutes')`,
      [rows[0].id, sha256(token)]
    );
    // Production: email this link. For development it is printed to the console.
    console.log(`[DEV] Password reset token for ${email}: ${token}`);
  }
  res.json({ ok: true, message: 'If that email exists, a reset link has been sent.' });
}));

router.post('/reset-password', asyncHandler(async (req, res) => {
  const b = z.object({ token: z.string(), password: z.string().min(8).max(100) }).parse(req.body);
  const { rows } = await query(
    `DELETE FROM password_resets WHERE token_hash = $1 AND expires_at > now() RETURNING user_id`,
    [sha256(b.token)]
  );
  if (!rows[0]) throw new HttpError(400, 'Reset link is invalid or expired');
  await query('UPDATE users SET password_hash = $1 WHERE id = $2', [await bcrypt.hash(b.password, 12), rows[0].user_id]);
  await query('DELETE FROM refresh_tokens WHERE user_id = $1', [rows[0].user_id]); // log out everywhere
  res.json({ ok: true });
}));

// Phone OTP login / sign-up (FR-1). The code is printed to the console in development;
// plug an SMS gateway in at the marked line for production.
router.post('/otp/request', asyncHandler(async (req, res) => {
  const { phone } = z.object({ phone: z.string().regex(/^\+?[0-9]{10,15}$/) }).parse(req.body);
  const code = String(crypto.randomInt(100000, 1000000));
  await query(
    `INSERT INTO otps (phone, code_hash, attempts, expires_at) VALUES ($1, $2, 0, now() + interval '5 minutes')
     ON CONFLICT (phone) DO UPDATE SET code_hash = $2, attempts = 0, expires_at = now() + interval '5 minutes'`,
    [phone, sha256(code)]
  );
  console.log(`[DEV] OTP for ${phone}: ${code}`); // <- send via SMS gateway in production
  res.json({ ok: true });
}));

router.post('/otp/verify', asyncHandler(async (req, res) => {
  const b = z.object({
    phone: z.string().regex(/^\+?[0-9]{10,15}$/),
    code: z.string().length(6),
    name: z.string().trim().min(1).max(80).optional(),
    birth_year: z.number().int().min(1900).max(new Date().getFullYear()).optional(),
  }).parse(req.body);

  const { rows } = await query('SELECT * FROM otps WHERE phone = $1 AND expires_at > now()', [b.phone]);
  const otp = rows[0];
  if (!otp || otp.attempts >= 5) throw new HttpError(400, 'Code expired. Request a new one.');
  if (otp.code_hash !== sha256(b.code)) {
    await query('UPDATE otps SET attempts = attempts + 1 WHERE phone = $1', [b.phone]);
    throw new HttpError(400, 'Wrong code');
  }
  await query('DELETE FROM otps WHERE phone = $1', [b.phone]);

  let u = (await query('SELECT * FROM users WHERE phone = $1', [b.phone])).rows[0];
  if (!u) {
    if (!b.birth_year) throw new HttpError(400, 'birth_year is required for new accounts');
    const age = new Date().getFullYear() - b.birth_year;
    if (age < 13) throw new HttpError(403, 'You must be at least 13 years old to join Moodly');
    u = (await query(
      `INSERT INTO users (name, username, phone, is_minor) VALUES ($1, $2, $3, $4) RETURNING *`,
      [b.name || 'Moodly user', 'user_' + crypto.randomBytes(4).toString('hex'), b.phone, age < 18]
    )).rows[0];
  }
  if (u.status === 'suspended') throw new HttpError(403, 'Account suspended');
  res.json({ user: publicUser(u), ...(await issueTokens(u)) });
}));

// Google / Apple sign-in: verify the provider's ID token here (google-auth-library / apple-signin-auth),
// then find-or-create the user by email and call issueTokens(). Needs your own client IDs, so not included.

module.exports = router;
