const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const env = require('../config/env');
const { hashApiKey } = require('../utils/apiKey');

const skip = () => env.NODE_ENV === 'test';

// Slows down password guessing.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip,
  message: { error: 'Too many attempts, please try again in a few minutes' },
});

// Protects the database from a misconfigured integration flooding alerts.
// Keyed per API key (hashed, so raw keys are never held in the limiter store), falling back to client IP.
const ingestLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 600,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip,
  keyGenerator: (req) => {
    const key = req.headers['x-api-key'] || req.headers.authorization;
    return key ? `key:${hashApiKey(key)}` : `ip:${ipKeyGenerator(req.ip)}`;
  },
  message: { error: 'Rate limit exceeded for this integration (600 requests/minute)' },
});

module.exports = { authLimiter, ingestLimiter };
