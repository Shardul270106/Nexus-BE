const Participant = require('../models/Participant');

async function activateTripParticipant({ trip, user, email, multiplier, costTier }) {
  let participant = await Participant.findOne({ trip_id: trip._id, email });
  if (!participant) participant = new Participant({ trip_id: trip._id, email });
  participant.user_id = user._id || user.userId;
  participant.name = user.name;
  participant.status = 'active';
  participant.cost_tier = costTier;
  participant.tier_multiplier = multiplier;
  participant.arrival_date = trip.start_date;
  participant.departure_date = trip.end_date;
  participant.leftDate = undefined;
  participant.removed_at = undefined;
  await participant.save();
  return participant;
}

module.exports = { activateTripParticipant };
