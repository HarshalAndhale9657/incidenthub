const { Schema, model } = require('mongoose');

const counterSchema = new Schema({ _id: String, seq: { type: Number, default: 0 } }, { versionKey: false });
const Counter = model('Counter', counterSchema);

/** Atomically returns the next number in a named sequence (e.g. incident #42). */
async function nextSequence(name) {
  const doc = await Counter.findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return doc.seq;
}

module.exports = { Counter, nextSequence };
