const mongoose = require('mongoose');

const imageSchema = new mongoose.Schema({
  imageId: { type: String, required: true },
  downloadUrl: String,
  data: Buffer,
  description: String,
  aspect: Number
}, { _id: false });

const cacheSchema = new mongoose.Schema({
  _id: String,
  images: [imageSchema],
  attemptedIds: [String],
  lockUntil: { type: Date, default: null },
  nextAttempt: { type: Date, default: null },
  locationPolicyVersion: { type: Number, default: 0 },
  complete: { type: Boolean, default: false }
}, { timestamps: true });

module.exports = mongoose.model('DestinationPhotoCache', cacheSchema);
