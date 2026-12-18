require('../config/db'); // registers the JSON-sanitizing plugin before the model is compiled
const { Schema, model } = require('mongoose');

const serviceSchema = new Schema(
  {
    name: { type: String, required: true, unique: true, trim: true, maxlength: 60 },
    description: { type: String, default: '', maxlength: 500 },
    apiKeyHash: { type: String, required: true, unique: true, select: false },
    apiKeyPrefix: { type: String, required: true },
    // Ordered on-call rotation. The current responder changes every rotationPeriodDays.
    onCall: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    rotationStart: { type: Date, default: Date.now },
    rotationPeriodDays: { type: Number, default: 7, min: 1, max: 90 },
    // Escalate if a new incident is not acknowledged within this many minutes (0 = never).
    ackTimeoutMinutes: { type: Number, default: 15, min: 0, max: 1440 },
    webhook: {
      url: { type: String, default: '' },
      kind: { type: String, enum: ['slack', 'discord', 'generic'], default: 'slack' },
    },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

module.exports = model('Service', serviceSchema);
