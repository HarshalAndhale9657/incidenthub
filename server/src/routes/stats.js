const express = require('express');
const Incident = require('../models/Incident');
const validate = require('../middleware/validate');
const { z } = require('../utils/validators');
const { OPEN_STATUSES, SEVERITIES } = require('../utils/constants');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

const isValidTimeZone = (tz) => {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const statsQuery = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  tz: z.string().max(64).refine(isValidTimeZone, 'Unknown time zone').default('UTC'),
});

function dayKey(date, tz) {
  // en-CA formats as YYYY-MM-DD, matching Mongo's %Y-%m-%d.
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

/**
 * Dashboard metrics over the last N days:
 *  - MTTA: mean time from trigger to acknowledgement
 *  - MTTR: mean time from trigger to resolution
 *  - noise reduction: share of raw alerts absorbed by deduplication
 */
router.get('/', validate(statsQuery, 'query'), async (req, res) => {
  const { days, tz } = req.validatedQuery;
  const now = new Date();
  const since = new Date(now.getTime() - days * 86400000);

  const [openAgg, [windowAgg], perDayAgg, perServiceAgg] = await Promise.all([
    Incident.aggregate([
      { $match: { status: { $in: OPEN_STATUSES } } },
      { $group: { _id: { status: '$status', severity: '$severity' }, n: { $sum: 1 } } },
    ]),
    Incident.aggregate([
      { $match: { triggeredAt: { $gte: since } } },
      {
        $group: {
          _id: null,
          incidents: { $sum: 1 },
          alerts: { $sum: '$alertCount' },
          resolved: { $sum: { $cond: [{ $eq: ['$status', 'resolved'] }, 1, 0] } },
          autoResolved: { $sum: { $cond: ['$autoResolved', 1, 0] } },
          mttaMs: { $avg: { $cond: [{ $ifNull: ['$acknowledgedAt', false] }, { $subtract: ['$acknowledgedAt', '$triggeredAt'] }, null] } },
          mttrMs: { $avg: { $cond: [{ $ifNull: ['$resolvedAt', false] }, { $subtract: ['$resolvedAt', '$triggeredAt'] }, null] } },
        },
      },
    ]),
    Incident.aggregate([
      { $match: { triggeredAt: { $gte: since } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$triggeredAt', timezone: tz } }, n: { $sum: 1 } } },
    ]),
    Incident.aggregate([
      { $match: { triggeredAt: { $gte: since } } },
      {
        $group: {
          _id: '$service',
          incidents: { $sum: 1 },
          alerts: { $sum: '$alertCount' },
          open: { $sum: { $cond: [{ $in: ['$status', OPEN_STATUSES] }, 1, 0] } },
          mttrMs: { $avg: { $cond: [{ $ifNull: ['$resolvedAt', false] }, { $subtract: ['$resolvedAt', '$triggeredAt'] }, null] } },
        },
      },
      { $sort: { incidents: -1 } },
      { $limit: 10 },
      { $lookup: { from: 'services', localField: '_id', foreignField: '_id', as: 'service' } },
      { $unwind: '$service' },
      { $project: { _id: 0, serviceId: '$_id', name: '$service.name', incidents: 1, alerts: 1, open: 1, mttrMs: 1 } },
    ]),
  ]);

  const open = { total: 0, triggered: 0, acknowledged: 0, bySeverity: Object.fromEntries(SEVERITIES.map((s) => [s, 0])) };
  for (const { _id, n } of openAgg) {
    open.total += n;
    open[_id.status] += n;
    open.bySeverity[_id.severity] += n;
  }

  const w = windowAgg || { incidents: 0, alerts: 0, resolved: 0, autoResolved: 0, mttaMs: null, mttrMs: null };
  const counts = Object.fromEntries(perDayAgg.map((d) => [d._id, d.n]));
  const perDay = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const key = dayKey(new Date(now.getTime() - i * 86400000), tz);
    perDay.push({ date: key, incidents: counts[key] || 0 });
  }

  res.json({
    days,
    open,
    window: {
      incidents: w.incidents,
      alerts: w.alerts,
      resolved: w.resolved,
      autoResolved: w.autoResolved,
      mttaMs: w.mttaMs,
      mttrMs: w.mttrMs,
      noiseReduction: w.alerts > 0 ? 1 - w.incidents / w.alerts : 0,
    },
    perDay,
    perService: perServiceAgg,
  });
});

module.exports = router;
