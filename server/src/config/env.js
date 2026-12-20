require('dotenv').config({ quiet: true });

const env = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: parseInt(process.env.PORT || '5000', 10),
  MONGO_URI: process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/incidenthub',
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '7d',
  // Comma-separated list of origins allowed to call the API from a browser.
  CLIENT_ORIGIN: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  // Public URL of the web app, used for links inside Slack/Discord notifications.
  APP_URL: process.env.APP_URL || 'http://localhost:5173',
  // When false, only the very first user can self-register (becomes admin); others are added by an admin.
  ALLOW_SIGNUP: process.env.ALLOW_SIGNUP === 'true',
  ESCALATION_INTERVAL_MS: parseInt(process.env.ESCALATION_INTERVAL_MS || '60000', 10),
  // Number of reverse-proxy hops to trust for X-Forwarded-For (0 = not behind a proxy).
  TRUST_PROXY: parseInt(process.env.TRUST_PROXY || '0', 10),
};

const PLACEHOLDER_SECRETS = ['change-me-to-a-long-random-string', 'dev-only-insecure-secret'];

if (env.NODE_ENV === 'production'
  && (!env.JWT_SECRET || env.JWT_SECRET.length < 32 || PLACEHOLDER_SECRETS.includes(env.JWT_SECRET))) {
  throw new Error('JWT_SECRET must be set to a random string of at least 32 characters in production');
}

if (!env.JWT_SECRET) {
  env.JWT_SECRET = 'dev-only-insecure-secret';
  console.warn('[config] JWT_SECRET not set - using an insecure development secret');
}

module.exports = env;
