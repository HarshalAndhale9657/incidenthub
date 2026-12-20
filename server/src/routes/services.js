const express = require('express');
const Service = require('../models/Service');
const Incident = require('../models/Incident');
const Event = require('../models/Event');
const User = require('../models/User');
const AppError = require('../utils/AppError');
const validate = require('../middleware/validate');
const { z, objectId } = require('../utils/validators');
const { generateApiKey } = require('../utils/apiKey');
const { OPEN_STATUSES } = require('../utils/constants');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { onCallAt, nextHandoff } = require('../services/oncall');
const { sendWebhook, buildPayload } = require('../services/notifier');

const router = express.Router();
router.use(requireAuth);

const webhookSchema = z.object({
  url: z.union([
    z.literal(''),
    z.string().trim().url('Webhook must be a valid URL').refine((u) => /^https?:\/\//i.test(u), 'Webhook must use http(s)'),
  ]),
  kind: z.enum(['slack', 'discord', 'generic']).default('slack'),
});

const fields = {
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(60)
    .regex(/^[\w .-]+$/, 'Use letters, numbers, spaces, dots, dashes or underscores'),
  description: z.string().trim().max(500),
  onCall: z.array(objectId).max(20).refine((a) => new Set(a).size === a.length, 'A person can only appear once in the rotation'),
  rotationStart: z.coerce.date(),
  rotationPeriodDays: z.coerce.number().int().min(1).max(90),
  ackTimeoutMinutes: z.coerce.number().int().min(0).max(1440),
  webhook: webhookSchema,
};
const createSchema = z.object(fields).partial().required({ name: true });
const updateSchema = z.object(fields).partial();
const idParam = z.object({ id: objectId });

async function assertUsersExist(ids) {
  if (!ids || !ids.length) return;
  const count = await User.countDocuments({ _id: { $in: ids } });
  if (count !== ids.length) throw new AppError(400, 'On-call rotation contains an unknown user');
}

/**
 * Webhook URLs make the server send outbound requests, so only admins may set or change them
 * (a member could otherwise point one at internal addresses - SSRF, found in a Code0 review).
 */
function assertCanSetWebhook(req, current) {
  const url = req.body.webhook && req.body.webhook.url;
  if (url === undefined || req.user.role === 'admin') return;
  const currentUrl = (current && current.webhook && current.webhook.url) || '';
  if (url !== currentUrl) throw new AppError(403, 'Only admins can change the webhook URL');
}

/** Adds computed on-call info and open incident counts for the UI. */
async function present(services) {
  const ids = services.map((s) => s._id);
  const counts = await Incident.aggregate([
    { $match: { service: { $in: ids }, status: { $in: OPEN_STATUSES } } },
    { $group: { _id: '$service', open: { $sum: 1 } } },
  ]);
  const openBy = Object.fromEntries(counts.map((c) => [String(c._id), c.open]));
  const now = new Date();
  return services.map((s) => ({
    ...s.toJSON(),
    currentOnCall: onCallAt(s, 0, now),
    nextHandoffAt: nextHandoff(s, now),
    openIncidents: openBy[String(s._id)] || 0,
  }));
}

async function loadService(id) {
  const service = await Service.findById(id).populate('onCall', 'name email');
  if (!service) throw new AppError(404, 'Service not found');
  return service;
}

router.get('/', async (_req, res) => {
  const services = await Service.find().sort({ name: 1 }).populate('onCall', 'name email');
  res.json({ services: await present(services) });
});

router.post('/', validate(createSchema), async (req, res) => {
  assertCanSetWebhook(req);
  await assertUsersExist(req.body.onCall);
  const { key, hash, prefix } = generateApiKey();
  const created = await Service.create({ ...req.body, apiKeyHash: hash, apiKeyPrefix: prefix, createdBy: req.user._id });
  const [service] = await present([await loadService(created._id)]);
  // The plain key is returned only once; we store just its hash.
  res.status(201).json({ service, apiKey: key });
});

router.get('/:id', validate(idParam, 'params'), async (req, res) => {
  const [service] = await present([await loadService(req.params.id)]);
  res.json({ service });
});

router.patch('/:id', validate(idParam, 'params'), validate(updateSchema), async (req, res) => {
  await assertUsersExist(req.body.onCall);
  const service = await Service.findById(req.params.id);
  if (!service) throw new AppError(404, 'Service not found');
  assertCanSetWebhook(req, service);
  Object.assign(service, req.body);
  await service.save();
  const [presented] = await present([await loadService(service._id)]);
  res.json({ service: presented });
});

router.delete('/:id', requireAdmin, validate(idParam, 'params'), async (req, res) => {
  const service = await Service.findById(req.params.id);
  if (!service) throw new AppError(404, 'Service not found');
  const incidentIds = await Incident.find({ service: service._id }).distinct('_id');
  await Event.deleteMany({ incident: { $in: incidentIds } });
  await Incident.deleteMany({ service: service._id });
  await service.deleteOne();
  res.status(204).end();
});

router.post('/:id/rotate-key', requireAdmin, validate(idParam, 'params'), async (req, res) => {
  const { key, hash, prefix } = generateApiKey();
  const service = await Service.findByIdAndUpdate(
    req.params.id,
    { apiKeyHash: hash, apiKeyPrefix: prefix },
    { new: true },
  );
  if (!service) throw new AppError(404, 'Service not found');
  res.json({ apiKey: key, apiKeyPrefix: prefix });
});

router.post('/:id/test-notification', validate(idParam, 'params'), async (req, res) => {
  const service = await Service.findById(req.params.id);
  if (!service) throw new AppError(404, 'Service not found');
  if (!service.webhook || !service.webhook.url) throw new AppError(400, 'No webhook configured for this service');
  const sample = { _id: 'test', number: 0, title: 'Test notification from IncidentHub', severity: 'low', status: 'triggered' };
  const result = await sendWebhook(service.webhook.url, buildPayload(service.webhook.kind, 'test', sample, service.name));
  if (!result.ok) throw new AppError(502, `Webhook test failed: ${result.error}`);
  res.json({ ok: true });
});

module.exports = router;
