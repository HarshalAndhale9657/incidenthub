const Incident = require('../models/Incident');
const Service = require('../models/Service');
const User = require('../models/User');
const AppError = require('../utils/AppError');
const { OPEN_STATUSES } = require('../utils/constants');
const { logEvent } = require('./timeline');
const { notifyInBackground } = require('./notifier');

/*
 * Incident state machine:
 *   triggered -> acknowledged -> resolved
 *   triggered -> resolved
 *   resolved  -> triggered   (reopen)
 * Each transition is a single conditional update (filter on current status), so two
 * responders clicking at the same moment cannot both succeed.
 */

async function failTransition(id, action) {
  const current = await Incident.findById(id).select('status');
  if (!current) throw new AppError(404, 'Incident not found');
  throw new AppError(409, `Cannot ${action} an incident that is ${current.status}`);
}

async function acknowledge(id, user) {
  const incident = await Incident.findOneAndUpdate(
    { _id: id, status: 'triggered' },
    [
      {
        $set: {
          status: 'acknowledged',
          acknowledgedAt: '$$NOW',
          acknowledgedBy: user._id,
          // Whoever acknowledges an unassigned incident becomes its owner.
          assignee: { $ifNull: ['$assignee', user._id] },
        },
      },
      { $unset: 'nextEscalationAt' },
    ],
    // Pipeline update so "assign to me if unassigned" happens in the same atomic write.
    { new: true, updatePipeline: true },
  );
  if (!incident) return failTransition(id, 'acknowledge');
  await logEvent(incident._id, 'acknowledged', `Acknowledged by ${user.name}`, user._id);
  return incident;
}

async function resolve(id, user, { note, auto = false } = {}) {
  const set = { status: 'resolved', resolvedAt: new Date(), autoResolved: auto };
  if (user) set.resolvedBy = user._id;
  const incident = await Incident.findOneAndUpdate(
    { _id: id, status: { $in: OPEN_STATUSES } },
    { $set: set, $unset: { openKey: 1, nextEscalationAt: 1 } },
    { new: true },
  );
  if (!incident) return failTransition(id, 'resolve');

  const who = auto ? 'automatically (the monitoring source reported recovery)' : `by ${user.name}`;
  await logEvent(incident._id, 'resolved', `Resolved ${who}${note ? ` - ${note}` : ''}`, user && user._id);
  const service = await Service.findById(incident.service);
  if (service) notifyInBackground(service, incident, 'resolved');
  return incident;
}

async function reopen(id, user) {
  const existing = await Incident.findById(id);
  if (!existing) throw new AppError(404, 'Incident not found');
  if (existing.status !== 'resolved') throw new AppError(409, `Cannot reopen an incident that is ${existing.status}`);

  const service = await Service.findById(existing.service);
  const timeout = service ? service.ackTimeoutMinutes : 0;
  const openKey = `${existing.service}:${existing.fingerprint}`;
  const set = { status: 'triggered', openKey, escalationLevel: 0, autoResolved: false };
  if (timeout) set.nextEscalationAt = new Date(Date.now() + timeout * 60000);

  let incident;
  try {
    incident = await Incident.findOneAndUpdate(
      { _id: id, status: 'resolved' },
      { $set: set, $unset: { acknowledgedAt: 1, acknowledgedBy: 1, resolvedAt: 1, resolvedBy: 1 } },
      { new: true },
    );
  } catch (err) {
    if (err.code === 11000) {
      const open = await Incident.findOne({ openKey }).select('number');
      throw new AppError(409, `Incident #${open ? open.number : '?'} is already open for the same alert`);
    }
    throw err;
  }
  if (!incident) return failTransition(id, 'reopen');
  await logEvent(incident._id, 'reopened', `Reopened by ${user.name}`, user._id);
  return incident;
}

async function update(id, user, { assignee, severity }) {
  const incident = await Incident.findById(id);
  if (!incident) throw new AppError(404, 'Incident not found');
  const events = [];

  if (assignee !== undefined && String(assignee) !== String(incident.assignee || null)) {
    if (assignee === null) {
      incident.assignee = undefined;
      events.push(['assigned', `Unassigned by ${user.name}`]);
    } else {
      const target = await User.findById(assignee).select('name');
      if (!target) throw new AppError(400, 'Assignee does not exist');
      incident.assignee = target._id;
      events.push(['assigned', `Assigned to ${target.name} by ${user.name}`]);
    }
  }
  if (severity && severity !== incident.severity) {
    events.push(['severity_changed', `Severity changed from ${incident.severity} to ${severity} by ${user.name}`]);
    incident.severity = severity;
  }

  await incident.save();
  for (const [type, message] of events) await logEvent(incident._id, type, message, user._id);
  return incident;
}

async function addNote(id, user, message) {
  if (!(await Incident.exists({ _id: id }))) throw new AppError(404, 'Incident not found');
  return logEvent(id, 'note', message, user._id);
}

async function savePostmortem(id, user, data) {
  const incident = await Incident.findById(id);
  if (!incident) throw new AppError(404, 'Incident not found');
  if (incident.status !== 'resolved') {
    throw new AppError(409, 'A post-mortem can only be written after the incident is resolved');
  }
  const isNew = !incident.postmortem || !incident.postmortem.updatedAt;
  incident.postmortem = { ...data, updatedAt: new Date(), updatedBy: user._id };
  await incident.save();
  await logEvent(incident._id, 'postmortem', `Post-mortem ${isNew ? 'written' : 'updated'} by ${user.name}`, user._id);
  return incident;
}

module.exports = { acknowledge, resolve, reopen, update, addNote, savePostmortem };
