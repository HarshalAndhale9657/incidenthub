const crypto = require('crypto');

/** Integration keys are shown once; only a SHA-256 hash is stored. */
function generateApiKey() {
  const key = `ih_${crypto.randomBytes(24).toString('base64url')}`;
  return { key, hash: hashApiKey(key), prefix: key.slice(0, 10) };
}

function hashApiKey(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex');
}

module.exports = { generateApiKey, hashApiKey };
