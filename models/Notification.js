const mongoose = require('mongoose');

const NotificationSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  tripId: { type: mongoose.Schema.Types.ObjectId, ref: 'Trip' },
  invitationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Invitation' },
  email: { type: String, required: true },
  title: { type: String, required: true },
  message: { type: String, required: true },
  path: { type: String, default: '' },
  inApp: { type: Boolean, default: true },
  readAt: Date,
  delivery: { type: String, enum: ['queued', 'sending', 'sent', 'in_app_only'], default: 'queued' },
  attempts: { type: Number, default: 0 },
  nextAttemptAt: { type: Date, default: Date.now },
  leaseUntil: Date
}, { timestamps: true });

module.exports = mongoose.model('Notification', NotificationSchema);
