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
    const service = incident.service;
    if (!service) continue;

    const level = incident.escalationLevel + 1;
    const target = onCallAt(service, level, now);
    const set = { escalationLevel: level };
    const update = { $set: set };
    if (target) set.assignee = target;
    if (level >= MAX_ESCALATIONS || !service.ackTimeoutMinutes) {
      update.$unset = { nextEscalationAt: 1 };
    } else {
      set.nextEscalationAt = new Date(now.getTime() + service.ackTimeoutMinutes * 60000);
    }

    // Conditional on status + level so a concurrent acknowledge or a second worker cannot double-escalate.
    const updated = await Incident.findOneAndUpdate(
      { _id: incident._id, status: 'triggered', escalationLevel: incident.escalationLevel },
      update,
      { new: true },
    );
    if (!updated) continue;

    const targetUser = target ? await User.findById(target).select('name') : null;
    await logEvent(
      incident._id,
      'escalated',
      `Not acknowledged within ${service.ackTimeoutMinutes} min - escalated to level ${level}`
        + (targetUser ? ` and reassigned to ${targetUser.name}` : ''),
    );
    await notify(service, updated, 'escalated');
    escalated += 1;
  }
  return escalated;
}

function startEscalationJob() {
  const timer = setInterval(() => {
    runEscalations().catch((err) => console.error('[escalation]', err));
  }, env.ESCALATION_INTERVAL_MS);
  timer.unref();
  return timer;
}

module.exports = { runEscalations, startEscalationJob };
