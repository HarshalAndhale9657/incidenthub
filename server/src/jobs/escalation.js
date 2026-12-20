const Incident = require('../models/Incident');
const User = require('../models/User');
const env = require('../config/env');
const { MAX_ESCALATIONS } = require('../utils/constants');
const { onCallAt } = require('../services/oncall');
const { logEvent } = require('../services/timeline');
const { notify } = require('../services/notifier');

/**
 * Finds triggered incidents whose acknowledgement deadline has passed and escalates them:
 * reassigns to the next responder in the rotation, records it on the timeline and re-notifies.
 * Returns the number of incidents escalated.
 */
async function runEscalations(now = new Date()) {
  const due = await Incident.find({ status: 'triggered', nextEscalationAt: { $lte: now } }).populate('service');
  let escalated = 0;

  for (const incident of due) {
    try {
      if (await escalateOne(incident, now)) escalated += 1;
    } catch (err) {
      // One failing incident must not stop the rest of the run.
      console.error(`[escalation] incident ${incident._id}:`, err);
    }
  }
  return escalated;
}

/**
 * Highest escalation level for a rotation. Escalating past the last *other* person would wrap
 * back to someone already paged, so small rotations stop earlier (found in a Code0 review).
 * With 0 or 1 responders there is nobody else, so we re-notify once and stop.
 */
function maxLevelFor(service) {
  const others = (service.onCall || []).length - 1;
  return Math.min(MAX_ESCALATIONS, Math.max(others, 1));
}

async function escalateOne(incident, now) {
  const service = incident.service;
  if (!service) return false;

  const level = incident.escalationLevel + 1;
  const target = onCallAt(service, level, now);
  const reassign = target && String(target) !== String(incident.assignee || '');
  const set = { escalationLevel: level };
  const update = { $set: set };
  if (reassign) set.assignee = target;
  if (level >= maxLevelFor(service) || !service.ackTimeoutMinutes) {
    update.$unset = { nextEscalationAt: 1 };
  } else {
    set.nextEscalationAt = new Date(now.getTime() + service.ackTimeoutMinutes * 60000);
  }

  // Conditional on status, level and the deadline, so a concurrent acknowledge, a reopen that
  // reset the deadline, or a second worker cannot cause a double or premature escalation.
  const updated = await Incident.findOneAndUpdate(
    {
      _id: incident._id,
      status: 'triggered',
      escalationLevel: incident.escalationLevel,
      nextEscalationAt: { $lte: now },
    },
    update,
    { new: true },
  );
  if (!updated) return false;

  const targetUser = reassign ? await User.findById(target).select('name') : null;
  await logEvent(
    incident._id,
    'escalated',
    `Not acknowledged within ${service.ackTimeoutMinutes} min - escalated to level ${level}`
      + (targetUser ? ` and reassigned to ${targetUser.name}` : ' (no other responder to reassign to)'),
  );
  await notify(service, updated, 'escalated');
  return true;
}

function startEscalationJob() {
  const timer = setInterval(() => {
    runEscalations().catch((err) => console.error('[escalation]', err));
  }, env.ESCALATION_INTERVAL_MS);
  timer.unref();
  return timer;
}

module.exports = { runEscalations, startEscalationJob };
