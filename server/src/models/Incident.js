require('../config/db'); // registers the JSON-sanitizing plugin before the model is compiled
const { Schema, model } = require('mongoose');
const { SEVERITIES, STATUSES } = require('../utils/constants');

const alertSchema = new Schema(
  {
    receivedAt: Date,
    title: String,
    severity: String,
    source: String,
    details: Schema.Types.Mixed,
  },
  { _id: false },
);

const actionItemSchema = new Schema({
  text: { type: String, required: true, maxlength: 300 },
  done: { type: Boolean, default: false },
});

const incidentSchema = new Schema(
  {
    number: { type: Number, index: true },
    service: { type: Schema.Types.ObjectId, ref: 'Service', required: true, index: true },
    title: { type: String, required: true, maxlength: 300 },
    description: { type: String, default: '', maxlength: 5000 },
    severity: { type: String, enum: SEVERITIES, default: 'high' },
    status: { type: String, enum: STATUSES, default: 'triggered', index: true },
    source: { type: String, default: '' },
    fingerprint: { type: String, required: true },
    // "<serviceId>:<fingerprint>" while the incident is open, unset once resolved.
    // A unique index on it guarantees at most one open incident per alert fingerprint,
    // even when duplicate alerts arrive concurrently.
    openKey: { type: String },
    alertCount: { type: Number, default: 0 },
    lastAlertAt: Date,
    recentAlerts: { type: [alertSchema], default: undefined },
    assignee: { type: Schema.Types.ObjectId, ref: 'User' },
    escalationLevel: { type: Number, default: 0 },
    nextEscalationAt: { type: Date, index: true },
    triggeredAt: { type: Date, default: Date.now, index: true },
    acknowledgedAt: Date,
    acknowledgedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    resolvedAt: Date,
    resolvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    autoResolved: { type: Boolean, default: false },
    postmortem: {
      summary: { type: String, maxlength: 5000 },
      rootCause: { type: String, maxlength: 5000 },
      resolution: { type: String, maxlength: 5000 },
      actionItems: [actionItemSchema],
      updatedAt: Date,
      updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    },
  },
  { timestamps: true },
);

incidentSchema.index(
  { openKey: 1 },
  { unique: true, partialFilterExpression: { openKey: { $type: 'string' } } },
);

module.exports = model('Incident', incidentSchema);
