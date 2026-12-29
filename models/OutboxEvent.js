const mongoose = require('mongoose');

const N8nDeliverySchema = new mongoose.Schema({
  status: { type: String, enum: ['queued', 'processing', 'delivered', 'failed'], required: true },
  attempts: { type: Number, default: 0 },
  nextAttemptAt: { type: Date, required: true },
  leaseId: String,
  leaseUntil: Date,
  deliveredAt: Date
}, { _id: false });

const OutboxEventSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  tripId: { type: mongoose.Schema.Types.ObjectId, ref: 'Trip', required: true, index: true },
  type: { type: String, required: true },
  sourceType: { type: String, required: true },
  sourceId: { type: String, required: true },
  payload: { type: mongoose.Schema.Types.Mixed, default: {} },
  status: { type: String, enum: ['queued', 'processing', 'delivered', 'failed'], default: 'queued' },
  attempts: { type: Number, default: 0 },
  nextAttemptAt: { type: Date, default: Date.now },
  leaseUntil: Date,
  leaseId: String,
  deliveredAt: Date,
  lastError: String,
  n8nDelivery: { type: N8nDeliverySchema, default: undefined }
}, { timestamps: true });

OutboxEventSchema.index({ status: 1, nextAttemptAt: 1 });
OutboxEventSchema.index({ 'n8nDelivery.status': 1, 'n8nDelivery.nextAttemptAt': 1 });

module.exports = mongoose.model('OutboxEvent', OutboxEventSchema);
