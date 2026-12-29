const mongoose = require('mongoose');

const AssistantMessageSchema = new mongoose.Schema({
  tripId: { type: mongoose.Schema.Types.ObjectId, ref: 'Trip', required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  role: { type: String, enum: ['user', 'assistant'], required: true },
  text: { type: String, required: true },
  sources: [{ _id: false, type: { type: String }, id: String }],
  mode: { type: String, default: '' }
}, { timestamps: true });

AssistantMessageSchema.index({ tripId: 1, userId: 1, createdAt: -1 });

module.exports = mongoose.model('AssistantMessage', AssistantMessageSchema);
