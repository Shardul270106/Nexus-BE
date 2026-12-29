const mongoose = require('mongoose');

const KnowledgeChunkSchema = new mongoose.Schema({
  tripId: { type: mongoose.Schema.Types.ObjectId, ref: 'Trip', required: true },
  sourceType: { type: String, required: true },
  sourceId: { type: String, required: true },
  text: { type: String, required: true },
  contentHash: { type: String, required: true },
  vector: { type: [Number], default: [] }
}, { timestamps: true });

KnowledgeChunkSchema.index({ tripId: 1, sourceType: 1, sourceId: 1 }, { unique: true });

module.exports = mongoose.model('KnowledgeChunk', KnowledgeChunkSchema);
