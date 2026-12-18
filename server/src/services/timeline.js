const Event = require('../models/Event');

/** Appends an entry to an incident's timeline. */
function logEvent(incidentId, type, message, actor = null, meta = undefined) {
  return Event.create({ incident: incidentId, type, message, actor: actor || undefined, meta });
}

module.exports = { logEvent };
