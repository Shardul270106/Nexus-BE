const mongoose = require('mongoose');

const TripGroupMessageSchema = new mongoose.Schema({
  tripId: { type: mongoose.Schema.Types.ObjectId, ref: 'Trip', required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  senderName: { type: String, required: true },
  kind: { type: String, enum: ['message', 'assistant', 'activity'], default: 'message' },
  text: { type: String, required: true, trim: true },
  sources: [{ _id: false, type: { type: String }, id: String }],
  actionType: String,
  actionId: { type: mongoose.Schema.Types.ObjectId, ref: 'ActionDraft' },
  documentId: { type: mongoose.Schema.Types.ObjectId, ref: 'TripDocument' },
  documentName: String,
  pollId: { type: mongoose.Schema.Types.ObjectId, ref: 'TripPoll', default: null }
}, { timestamps: true });

TripGroupMessageSchema.index({ tripId: 1, createdAt: -1 });
module.exports = mongoose.model('TripGroupMessage', TripGroupMessageSchema);
