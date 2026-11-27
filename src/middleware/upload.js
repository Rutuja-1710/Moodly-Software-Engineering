const crypto = require('crypto');
const fs = require('fs');
const multer = require('multer');
const config = require('../config');
const { HttpError } = require('../errors');

fs.mkdirSync(config.uploadDir, { recursive: true });

// Extension comes from the checked MIME type, never from the user's file name.
const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'video/mp4': '.mp4' };

module.exports = multer({
  storage: multer.diskStorage({
    destination: config.uploadDir,
    filename: (_req, file, cb) => cb(null, crypto.randomUUID() + EXT[file.mimetype]),
  }),
  limits: { fileSize: config.limits.videoBytes },
  fileFilter: (_req, file, cb) =>
    EXT[file.mimetype] ? cb(null, true) : cb(new HttpError(415, 'Only JPEG, PNG, WebP images and MP4 videos are allowed')),
});
