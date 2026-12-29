const mongoose = require('mongoose');

const TripGroupMessageSchema = new mongoose.Schema({
  tripId: { type: mongoose.Schema.Types.ObjectId, ref: 'Trip', required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  senderName: { type: String, required: true },
  text: { type: String, required: true, trim: true },
  pollId: { type: mongoose.Schema.Types.ObjectId, ref: 'TripPoll', default: null }
}, { timestamps: true });

TripGroupMessageSchema.index({ tripId: 1, createdAt: -1 });
module.exports = mongoose.model('TripGroupMessage', TripGroupMessageSchema);
