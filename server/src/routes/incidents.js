const express = require('express');
const Incident = require('../models/Incident');
const Event = require('../models/Event');
const AppError = require('../utils/AppError');
const validate = require('../middleware/validate');
const { z, objectId, escapeRegex } = require('../utils/validators');
const { SEVERITIES, STATUSES, OPEN_STATUSES } = require('../utils/constants');
const { requireAuth } = require('../middleware/auth');
const actions = require('../services/incidentActions');

const router = express.Router();
router.use(requireAuth);

const csvOf = (allowed) => z
  .string()
  .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
  .refine((list) => list.every((x) => allowed.includes(x)), `Allowed values: ${allowed.join(', ')}`);

const listQuery = z.object({
  status: z.union([z.literal('open'), csvOf(STATUSES)]).optional(),
  severity: csvOf(SEVERITIES).optional(),
  service: objectId.optional(),
  assignee: z.union([z.literal('me'), z.literal('none'), objectId]).optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

const idParam = z.object({ id: objectId });
const updateSchema = z
  .object({ assignee: objectId.nullable().optional(), severity: z.enum(SEVERITIES).optional() })
  .refine((b) => b.assignee !== undefined || b.severity !== undefined, 'Nothing to update');
const resolveSchema = z.object({ note: z.string().trim().max(1000).optional() });
const noteSchema = z.object({ message: z.string().trim().min(1, 'Note cannot be empty').max(5000) });
const postmortemSchema = z.object({
  summary: z.string().trim().max(5000).default(''),
  rootCause: z.string().trim().max(5000).default(''),
  resolution: z.string().trim().max(5000).default(''),
  actionItems: z
    .array(z.object({ text: z.string().trim().min(1).max(300), done: z.boolean().default(false) }))
    .max(50)
    .default([]),
});

const POPULATE = [
  { path: 'service', select: 'name' },
  { path: 'assignee', select: 'name email' },
  { path: 'acknowledgedBy', select: 'name' },
  { path: 'resolvedBy', select: 'name' },
  { path: 'postmortem.updatedBy', select: 'name' },
];

async function detail(id) {
  const incident = await Incident.findById(id).populate(POPULATE);
  if (!incident) throw new AppError(404, 'Incident not found');
  const events = await Event.find({ incident: id }).sort({ createdAt: 1, _id: 1 }).populate('actor', 'name');
  return { incident, events };
}

router.get('/', validate(listQuery, 'query'), async (req, res) => {
  const { status, severity, service, assignee, q, page, limit } = req.validatedQuery;
  const filter = {};
  if (status) filter.status = { $in: status === 'open' ? OPEN_STATUSES : status };
  if (severity) filter.severity = { $in: severity };
  if (service) filter.service = service;
  if (assignee === 'me') filter.assignee = req.user._id;
  else if (assignee === 'none') filter.assignee = { $exists: false };
  else if (assignee) filter.assignee = assignee;
  if (q) {
    const num = Number(q.replace(/^#/, ''));
    filter.$or = [{ title: { $regex: escapeRegex(q), $options: 'i' } }];
    if (Number.isInteger(num) && num > 0) filter.$or.push({ number: num });
  }

  const [items, total] = await Promise.all([
    Incident.find(filter)
      .select('-recentAlerts -postmortem')
      .sort({ triggeredAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate(POPULATE.slice(0, 2)),
    Incident.countDocuments(filter),
  ]);
  res.json({ items, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
});

router.get('/:id', validate(idParam, 'params'), async (req, res) => {
  res.json(await detail(req.params.id));
});

router.patch('/:id', validate(idParam, 'params'), validate(updateSchema), async (req, res) => {
  await actions.update(req.params.id, req.user, req.body);
  res.json(await detail(req.params.id));
});

router.post('/:id/acknowledge', validate(idParam, 'params'), async (req, res) => {
  await actions.acknowledge(req.params.id, req.user);
  res.json(await detail(req.params.id));
});

router.post('/:id/resolve', validate(idParam, 'params'), validate(resolveSchema), async (req, res) => {
  await actions.resolve(req.params.id, req.user, { note: req.body.note });
  res.json(await detail(req.params.id));
});

router.post('/:id/reopen', validate(idParam, 'params'), async (req, res) => {
  await actions.reopen(req.params.id, req.user);
  res.json(await detail(req.params.id));
});

router.post('/:id/notes', validate(idParam, 'params'), validate(noteSchema), async (req, res) => {
  await actions.addNote(req.params.id, req.user, req.body.message);
  res.status(201).json(await detail(req.params.id));
});

router.put('/:id/postmortem', validate(idParam, 'params'), validate(postmortemSchema), async (req, res) => {
  await actions.savePostmortem(req.params.id, req.user, req.body);
  res.json(await detail(req.params.id));
});

module.exports = router;
