const crypto = require('crypto');
const Incident = require('../models/Incident');
const User = require('../models/User');
const { nextSequence } = require('../models/Counter');
const AppError = require('../utils/AppError');
const { z } = require('../utils/validators');
const { SEVERITY_RANK, RECENT_ALERTS_LIMIT } = require('../utils/constants');
const { onCallAt } = require('./oncall');
const { logEvent } = require('./timeline');
const { notifyInBackground } = require('./notifier');
const actions = require('./incidentActions');

const MAX_EVENTS_PER_REQUEST = 100;

// Monitoring tools use many names for severity; map them to our four levels.
const SEVERITY_ALIASES = {
  critical: 'critical', crit: 'critical', fatal: 'critical', emergency: 'critical', page: 'critical', p1: 'critical', sev1: 'critical',
  high: 'high', error: 'high', major: 'high', p2: 'high', sev2: 'high',
  medium: 'medium', warning: 'medium', warn: 'medium', minor: 'medium', p3: 'medium', sev3: 'medium',
  low: 'low', info: 'low', informational: 'low', notice: 'low', p4: 'low', p5: 'low', sev4: 'low',
};

function normalizeSeverity(value) {
  return SEVERITY_ALIASES[String(value || '').toLowerCase().trim()] || 'high';
}

/** Same alert => same fingerprint. An explicit dedupKey always wins. */
function computeFingerprint({ dedupKey, title, source }) {
  if (dedupKey) return `k:${dedupKey}`;
  const basis = `${String(title).trim().toLowerCase()}|${String(source || '').trim().toLowerCase()}`;
  return `h:${crypto.createHash('sha1').update(basis).digest('hex')}`;
}

// ---- Payload formats -------------------------------------------------------

const nativeEventSchema = z
  .object({
    action: z.enum(['trigger', 'resolve']).default('trigger'),
    title: z.string().trim().min(1).max(300).optional(),
    summary: z.string().trim().min(1).max(300).optional(),
    severity: z.string().max(30).optional(),
    source: z.string().trim().max(200).optional(),
    dedupKey: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(5000).optional(),
    details: z.record(z.string(), z.any()).optional(),
  })
  .refine((e) => e.title || e.summary || e.dedupKey, { message: 'title (or dedupKey for resolve) is required' })
  .refine((e) => e.action === 'resolve' || e.title || e.summary, { message: 'title is required to trigger an alert' });

const alertmanagerSchema = z.object({
  alerts: z
    .array(
      z.object({
        status: z.enum(['firing', 'resolved']),
        labels: z.record(z.string(), z.string()).default({}),
        annotations: z.record(z.string(), z.string()).default({}),
        fingerprint: z.string().optional(),
        startsAt: z.string().optional(),
        generatorURL: z.string().optional(),
      }),
    )
    .min(1)
    .max(MAX_EVENTS_PER_REQUEST),
});

function formatIssues(error, prefix = '') {
  return error.issues.map((i) => ({ path: prefix + i.path.join('.'), message: i.message }));
}

/**
 * Accepts three shapes and converts them into a list of normalized events:
 *  1. IncidentHub native: a single event object
 *  2. IncidentHub native batch: { events: [...] }
 *  3. Prometheus Alertmanager / Grafana webhook: { alerts: [...] }
 */
function normalizePayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'Request body must be a JSON object');
  }

  if (Array.isArray(body.alerts)) {
    const parsed = alertmanagerSchema.safeParse(body);
    if (!parsed.success) throw new AppError(400, 'Invalid Alertmanager payload', formatIssues(parsed.error));
    return parsed.data.alerts.map((a) => {
      const title = a.annotations.summary || a.labels.alertname || 'Unnamed alert';
      return {
        action: a.status === 'resolved' ? 'resolve' : 'trigger',
        title: title.slice(0, 300),
        severity: normalizeSeverity(a.labels.severity),
        source: a.labels.instance || a.labels.job || 'alertmanager',
        description: a.annotations.description || '',
        // Alertmanager's fingerprint is stable per label set, so it is the ideal dedup key.
        dedupKey: a.fingerprint || undefined,
        details: { labels: a.labels, annotations: a.annotations, startsAt: a.startsAt, generatorURL: a.generatorURL },
      };
    });
  }

  const list = Array.isArray(body.events) ? body.events : [body];
  if (!list.length) throw new AppError(400, 'events must not be empty');
  if (list.length > MAX_EVENTS_PER_REQUEST) throw new AppError(400, `At most ${MAX_EVENTS_PER_REQUEST} events per request`);

  return list.map((raw, i) => {
    const parsed = nativeEventSchema.safeParse(raw);
    if (!parsed.success) {
      throw new AppError(400, 'Invalid alert payload', formatIssues(parsed.error, list.length > 1 ? `events.${i}.` : ''));
    }
    const e = parsed.data;
    return {
      action: e.action,
      title: e.title || e.summary || '',
      severity: normalizeSeverity(e.severity),
      source: e.source || '',
      description: e.description || '',
      dedupKey: e.dedupKey,
      details: e.details,
    };
  });
}

// ---- Processing ------------------------------------------------------------

async function triggerAlert(service, alert, now) {
  const fingerprint = computeFingerprint(alert);
  const openKey = `${service._id}:${fingerprint}`;
  const assignee = onCallAt(service, 0, now);

  const onInsert = {
    service: service._id,
    title: alert.title,
    description: alert.description,
    severity: alert.severity,
    source: alert.source,
    fingerprint,
    status: 'triggered',
    triggeredAt: now,
    escalationLevel: 0,
  };
  if (assignee) onInsert.assignee = assignee;
  if (service.ackTimeoutMinutes) onInsert.nextEscalationAt = new Date(now.getTime() + service.ackTimeoutMinutes * 60000);

  const update = {
    $setOnInsert: onInsert,
    $inc: { alertCount: 1 },
    $set: { lastAlertAt: now },
    $push: {
      recentAlerts: {
        $each: [{ receivedAt: now, title: alert.title, severity: alert.severity, source: alert.source, details: alert.details }],
        $slice: -RECENT_ALERTS_LIMIT,
      },
    },
  };

  // Atomic "find the open incident for this fingerprint, or create it".
  // Two concurrent upserts can still collide on the unique openKey index; the loser retries
  // and then finds the incident the winner created.
  let res;
  for (let attempt = 1; ; attempt += 1) {
    try {
      res = await Incident.findOneAndUpdate({ openKey }, update, {
        upsert: true,
        new: true,
        includeResultMetadata: true,
        setDefaultsOnInsert: false,
      });
      break;
    } catch (err) {
      if (err.code !== 11000 || attempt >= 3) throw err;
    }
  }

  const incident = res.value;
  const created = !res.lastErrorObject.updatedExisting;

  if (created) {
    incident.number = await nextSequence('incident');
    await Incident.updateOne({ _id: incident._id }, { $set: { number: incident.number } });
    await logEvent(incident._id, 'triggered', `Triggered by alert from ${alert.source || 'an integration'}: ${alert.title}`);
    if (assignee) {
      const user = await User.findById(assignee).select('name');
      if (user) await logEvent(incident._id, 'assigned', `Auto-assigned to on-call responder ${user.name}`);
    }
    notifyInBackground(service, incident, 'triggered');
    return { result: 'created', incident };
  }

  // A duplicate with a higher severity raises the incident's severity (never lowers it).
  if (SEVERITY_RANK[alert.severity] > SEVERITY_RANK[incident.severity]) {
    // Filter on "currently lower than the new severity" (not "equal to what we read"), so two
    // concurrent raises (e.g. high + critical) can never end with the lower one winning.
    const lower = Object.keys(SEVERITY_RANK).filter((s) => SEVERITY_RANK[s] < SEVERITY_RANK[alert.severity]);
    const raised = await Incident.findOneAndUpdate(
      { _id: incident._id, severity: { $in: lower } },
      { $set: { severity: alert.severity } },
      { new: true },
    );
    if (raised) {
      await logEvent(incident._id, 'severity_changed', `Severity raised from ${incident.severity} to ${alert.severity} by a new alert`);
      return { result: 'deduplicated', incident: raised };
    }
  }
  return { result: 'deduplicated', incident };
}

async function resolveAlert(service, alert) {
  const openKey = `${service._id}:${computeFingerprint(alert)}`;
  const open = await Incident.findOne({ openKey }).select('_id');
  if (!open) return { result: 'ignored', incident: null };
  try {
    const incident = await actions.resolve(open._id, null, { auto: true });
    return { result: 'resolved', incident };
  } catch (err) {
    if (err.status === 409) return { result: 'ignored', incident: null }; // resolved by someone else meanwhile
    throw err;
  }
}

/** Processes a raw webhook body for a service. Returns a summary suitable for the HTTP response. */
async function ingest(service, body) {
  const events = normalizePayload(body);
  const summary = { received: events.length, created: 0, deduplicated: 0, resolved: 0, ignored: 0, incidents: [] };

  // Sequential on purpose: alerts in one batch often share a fingerprint.
  for (const event of events) {
    const now = new Date();
    const { result, incident } = event.action === 'resolve'
      ? await resolveAlert(service, event)
      : await triggerAlert(service, event, now);
    summary[result] += 1;
    if (incident) {
      summary.incidents.push({ id: incident._id, number: incident.number, status: incident.status, result });
    }
  }
  return summary;
}

module.exports = { ingest, normalizePayload, normalizeSeverity, computeFingerprint };
