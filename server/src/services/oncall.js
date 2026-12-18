const DAY_MS = 24 * 60 * 60 * 1000;

function rotationBounds(service, at) {
  const periodMs = (service.rotationPeriodDays || 7) * DAY_MS;
  const start = new Date(service.rotationStart || service.createdAt || 0).getTime();
  const shift = Math.floor(Math.max(0, at.getTime() - start) / periodMs);
  return { periodMs, start, shift };
}

/** Index of the person currently on call in service.onCall, or -1 if nobody is configured. */
function rotationIndex(service, at = new Date()) {
  const n = service.onCall ? service.onCall.length : 0;
  if (!n) return -1;
  return rotationBounds(service, at).shift % n;
}

/**
 * Responder for an escalation level: level 0 is the current on-call,
 * level 1 the next person in the rotation, and so on (wrapping around).
 */
function onCallAt(service, level = 0, at = new Date()) {
  const idx = rotationIndex(service, at);
  if (idx < 0) return null;
  return service.onCall[(idx + level) % service.onCall.length];
}

/** When the current on-call shift ends. */
function nextHandoff(service, at = new Date()) {
  if (!service.onCall || !service.onCall.length) return null;
  const { periodMs, start, shift } = rotationBounds(service, at);
  return new Date(start + (shift + 1) * periodMs);
}

module.exports = { rotationIndex, onCallAt, nextHandoff };
