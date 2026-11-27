const jwt = require('jsonwebtoken');
const config = require('../config');
const { HttpError } = require('../errors');

function readToken(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

// Requires a valid access token.
function auth(req, _res, next) {
  const token = readToken(req);
  if (!token) return next(new HttpError(401, 'Login required'));
  try {
    const p = jwt.verify(token, config.jwtSecret);
    req.user = { id: Number(p.sub), role: p.role };
    next();
  } catch {
    next(new HttpError(401, 'Invalid or expired token'));
  }
}

// Guests allowed: sets req.user if a valid token is present, otherwise continues.
function optionalAuth(req, _res, next) {
  const token = readToken(req);
  if (token) {
    try {
      const p = jwt.verify(token, config.jwtSecret);
      req.user = { id: Number(p.sub), role: p.role };
    } catch { /* treat as guest */ }
  }
  next();
}

// Role-based access: requireRole('moderator', 'admin')
const requireRole = (...roles) => (req, _res, next) =>
  roles.includes(req.user?.role) ? next() : next(new HttpError(403, 'Not allowed for your role'));

module.exports = { auth, optionalAuth, requireRole };
