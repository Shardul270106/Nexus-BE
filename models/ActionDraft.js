const mongoose = require('mongoose');

const ActionDraftSchema = new mongoose.Schema({
  tripId: { type: mongoose.Schema.Types.ObjectId, ref: 'Trip', required: true, index: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  type: {
    type: String,
    enum: ['expense.create', 'itinerary.add', 'itinerary.update', 'booking.add', 'poll.create', 'reminder.send', 'document.import'],
    required: true
  },
  payload: { type: mongoose.Schema.Types.Mixed, required: true },
  targetVersion: { type: String, default: null },
  shareToGroup: { type: Boolean, default: false },
  expiresAt: { type: Date, required: true },
  status: {
    type: String,
    enum: ['pending', 'executing', 'executed', 'failed', 'cancelled', 'expired'],
    default: 'pending'
  },
  result: { type: mongoose.Schema.Types.Mixed, default: null },
  executedAt: Date
}, { timestamps: true });

ActionDraftSchema.index({ tripId: 1, createdBy: 1, createdAt: -1 });

module.exports = mongoose.model('ActionDraft', ActionDraftSchema);
