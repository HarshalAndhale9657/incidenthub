const jwt = require('jsonwebtoken');
const env = require('../config/env');
const User = require('../models/User');
const Service = require('../models/Service');
const AppError = require('../utils/AppError');
const { hashApiKey } = require('../utils/apiKey');

function signToken(user) {
  return jwt.sign({ sub: String(user._id), role: user.role }, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN });
}

function bearerToken(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : null;
}

/** Requires a valid user JWT; attaches the user document as req.user. */
async function requireAuth(req, _res, next) {
  const token = bearerToken(req);
  if (!token) throw new AppError(401, 'Authentication required');
  let payload;
  try {
    payload = jwt.verify(token, env.JWT_SECRET);
  } catch {
    throw new AppError(401, 'Session expired or invalid - please sign in again');
  }
  const user = await User.findById(payload.sub);
  if (!user) throw new AppError(401, 'Account no longer exists');
  req.user = user;
  next();
}

function requireAdmin(req, _res, next) {
  if (req.user.role !== 'admin') throw new AppError(403, 'Admin access required');
  next();
}

/**
 * Authenticates monitoring integrations by service API key.
 * Accepts "X-API-Key: <key>" or "Authorization: Bearer <key>" (what Alertmanager and Grafana send).
 */
async function requireApiKey(req, _res, next) {
  const key = req.headers['x-api-key'] || bearerToken(req);
  if (!key) throw new AppError(401, 'Missing API key (send X-API-Key header or Authorization: Bearer <key>)');
  const service = await Service.findOne({ apiKeyHash: hashApiKey(key) });
  if (!service) throw new AppError(401, 'Invalid API key');
  req.service = service;
  next();
}

module.exports = { signToken, requireAuth, requireAdmin, requireApiKey };
