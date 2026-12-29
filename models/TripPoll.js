const mongoose = require('mongoose');

const VoteSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  option: { type: String, required: true },
  votedAt: { type: Date, default: Date.now }
}, { _id: false });

const TripPollSchema = new mongoose.Schema({
  tripId: { type: mongoose.Schema.Types.ObjectId, ref: 'Trip', required: true, index: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  kind: { type: String, enum: ['place', 'poll'], required: true },
  title: { type: String, required: true, trim: true },
  description: { type: String, default: '' },
  options: [String],
  place: { type: mongoose.Schema.Types.Mixed, default: null },
  approvalMode: { type: String, enum: ['majority', 'organizer', 'both'], default: 'majority' },
  eligibleUserIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  votes: [VoteSchema],
  organizerDecision: { type: String, enum: ['approve', 'reject', null], default: null },
  closesAt: { type: Date, required: true, index: true },
  status: { type: String, enum: ['open', 'approved', 'rejected', 'closed', 'needs_review'], default: 'open', index: true },
  winningOption: { type: String, default: '' },
  itineraryBlockId: { type: mongoose.Schema.Types.ObjectId, ref: 'ItineraryBlock', default: null },
  conflict: { type: String, default: '' }
}, { timestamps: true });

TripPollSchema.index({ tripId: 1, createdAt: -1 });
module.exports = mongoose.model('TripPoll', TripPollSchema);
