require('../config/db'); // registers the JSON-sanitizing plugin before the model is compiled
const { Schema, model } = require('mongoose');
const { EVENT_TYPES } = require('../utils/constants');

/** One entry in an incident's timeline. */
const eventSchema = new Schema(
  {
    incident: { type: Schema.Types.ObjectId, ref: 'Incident', required: true, index: true },
    type: { type: String, enum: EVENT_TYPES, required: true },
    message: { type: String, required: true, maxlength: 5000 },
    actor: { type: Schema.Types.ObjectId, ref: 'User' },
    meta: Schema.Types.Mixed,
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

module.exports = model('Event', eventSchema);
