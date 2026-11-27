const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const config = require('./config');
const { notFound, errorHandler } = require('./middleware/error');

const app = express();
app.set('trust proxy', 1);

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));   // allow the frontend to show uploaded images
app.use(cors({ origin: config.corsOrigin.split(',') }));
app.use(express.json({ limit: '1mb' }));
if (config.env !== 'test') app.use(morgan('dev'));

// Security: API rate limiting (stricter on login endpoints).
app.use('/api', rateLimit({ windowMs: 60 * 1000, limit: 300 }));
app.use('/api/v1/auth', rateLimit({ windowMs: 15 * 60 * 1000, limit: 50 }));

app.use('/uploads', express.static(config.uploadDir, { maxAge: '7d', immutable: true }));   // use S3 + CDN in production

app.get('/health', (_req, res) => res.json({ ok: true }));

const v1 = express.Router();
v1.use('/auth', require('./routes/auth'));
v1.use('/users', require('./routes/users'));
v1.use('/pins', require('./routes/pins'));
v1.use('/boards', require('./routes/boards'));
v1.use('/feed', require('./routes/feed'));
v1.use('/moods', require('./routes/moods'));
v1.use('/search', require('./routes/search'));
v1.use('/rooms', require('./routes/rooms'));
v1.use('/', require('./routes/social'));        // follow + notifications
v1.use('/', require('./routes/moderation'));    // reports, blocks, copyright, /mod/*, /admin/*
app.use('/api/v1', v1);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
