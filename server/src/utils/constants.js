const SEVERITIES = ['critical', 'high', 'medium', 'low'];
const SEVERITY_RANK = { critical: 4, high: 3, medium: 2, low: 1 };
const STATUSES = ['triggered', 'acknowledged', 'resolved'];
const OPEN_STATUSES = ['triggered', 'acknowledged'];
const EVENT_TYPES = [
  'triggered', 'acknowledged', 'resolved', 'reopened', 'assigned', 'note',
  'escalated', 'severity_changed', 'postmortem', 'notification_failed',
];
// Stop escalating after this many rounds; the incident stays triggered and visible.
const MAX_ESCALATIONS = 3;
// How many raw alerts to keep on each incident for context.
const RECENT_ALERTS_LIMIT = 20;

module.exports = {
  SEVERITIES, SEVERITY_RANK, STATUSES, OPEN_STATUSES, EVENT_TYPES, MAX_ESCALATIONS, RECENT_ALERTS_LIMIT,
};
