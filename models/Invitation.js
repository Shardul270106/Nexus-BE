const mongoose = require('mongoose');

const InvitationSchema = new mongoose.Schema({
  tripId: { type: mongoose.Schema.Types.ObjectId, ref: 'Trip', required: true, index: true },
  email: { type: String, required: true, lowercase: true, trim: true },
  costTier: { type: String, default: 'STANDARD' },
  multiplier: { type: Number, default: 1, min: 0.01 },
  status: { type: String, enum: ['pending', 'accepted', 'declined', 'expired', 'cancelled'], default: 'pending' },
  expiresAt: { type: Date, required: true },
  reminderAt: { type: Date, required: true },
  remindedAt: Date,
  respondedAt: Date,
  addedDirectly: { type: Boolean, default: false },
  dismissedAt: Date,
  responderName: String,
  ownerNotifiedAt: Date,
  participantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Participant' }
}, { timestamps: true });

InvitationSchema.index({ tripId: 1, email: 1 }, { unique: true, partialFilterExpression: { status: 'pending' } });
InvitationSchema.index({ status: 1, expiresAt: 1 });
module.exports = mongoose.model('Invitation', InvitationSchema);
