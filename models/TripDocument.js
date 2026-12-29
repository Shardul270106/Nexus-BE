const mongoose = require('mongoose');

const TripDocumentSchema = new mongoose.Schema({
  tripId: { type: mongoose.Schema.Types.ObjectId, ref: 'Trip', required: true, index: true },
  uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  kind: { type: String, enum: ['receipt', 'itinerary'], required: true },
  originalName: { type: String, required: true },
  contentHash: { type: String, required: true },
  sizeBytes: { type: Number, required: true, min: 0 },
  mediaType: { type: String, required: true },
  storageKey: { type: String, default: '' },
  sharedAt: Date,
  status: { type: String, enum: ['pending', 'processing', 'review', 'imported', 'failed'], default: 'pending' },
  extractedData: { type: mongoose.Schema.Types.Mixed, default: null },
  confirmedData: { type: mongoose.Schema.Types.Mixed, default: null },
  resultRefs: [{ _id: false, type: { type: String }, id: String }],
  importedAt: Date
}, { timestamps: true });

TripDocumentSchema.index({ tripId: 1, contentHash: 1 });
TripDocumentSchema.index({ tripId: 1, contentHash: 1 }, { unique: true, name: 'trip_document_hash_unique' });

module.exports = mongoose.model('TripDocument', TripDocumentSchema);
