const express = require('express');
const { requireApiKey } = require('../middleware/auth');
const { ingestLimiter } = require('../middleware/rateLimits');
const { ingest } = require('../services/ingest');

const router = express.Router();

/**
 * Public endpoint for monitoring tools. Authenticated by a per-service API key.
 * Accepts IncidentHub events, batches, or Prometheus Alertmanager / Grafana webhook payloads.
 */
router.post('/', ingestLimiter, requireApiKey, async (req, res) => {
  const summary = await ingest(req.service, req.body);
  res.status(202).json({ service: req.service.name, ...summary });
});

module.exports = router;
