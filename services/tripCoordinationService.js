const TripPoll = require('../models/TripPoll');
const TripGroupMessage = require('../models/TripGroupMessage');
const Trip = require('../models/Trip');
const Participant = require('../models/Participant');
const User = require('../models/User');
const ItineraryBlock = require('../models/ItineraryBlock');
const Notification = require('../models/Notification');
const AuditLog = require('../models/AuditLog');
const { previewItineraryAddition, executeItineraryAddition } = require('./itineraryDraftAction');
const { enqueueEvent } = require('./outboxService');

const VOTING_WINDOW_MS = 48 * 60 * 60 * 1000;

function eligibleIds(participants, organizerId) {
  return [...new Set([
    String(organizerId),
    ...participants.filter(p => ['active', 'confirmed'].includes(p.status) && p.user_id).map(p => String(p.user_id))
  ])];
}

function pollOutcome(poll) {
  if (poll.kind === 'poll') {
    const counts = poll.options.map(option => ({
      option, count: poll.votes.filter(vote => vote.option === option).length
    })).sort((a, b) => b.count - a.count);
    return { status: 'closed', winner: counts[0]?.count > 0 && counts[0].count !== counts[1]?.count ? counts[0].option : '' };
  }
  const yes = poll.votes.filter(vote => vote.option === 'yes').length;
  const majority = yes > poll.eligibleUserIds.length / 2;
  const organizer = poll.organizerDecision === 'approve';
  const approved = poll.approvalMode === 'organizer' ? organizer
    : poll.approvalMode === 'both' ? majority && organizer : majority;
  return { status: approved ? 'approved' : 'rejected', winner: approved ? 'yes' : 'no' };
}

function itineraryConflict(place, blocks) {
  const day = String(place.date).slice(0, 10);
  const sameDay = blocks.filter(block => block.status !== 'CANCELLED' && new Date(block.date).toISOString().slice(0, 10) === day);
  for (const block of sameDay) {
    if (String(block.title).trim().toLowerCase() === String(place.title).trim().toLowerCase()) return 'This activity already exists on the same date.';
    if (place.startTime && block.start_time &&
        (place.startTime === block.start_time ||
          (block.end_time && place.startTime >= block.start_time && place.startTime < block.end_time) ||
          (place.endTime && block.start_time >= place.startTime && block.start_time < place.endTime))) {
      return 'The proposed time overlaps an existing itinerary item.';
    }
  }
  return '';
}

async function inTransaction(work) {
  const session = await TripPoll.startSession();
  try {
    let result;
    await session.withTransaction(async () => { result = await work(session); });
    return result;
  } finally { await session.endSession(); }
}

async function notifyPoll(poll, title, message, stage, session) {
  const users = await User.find({ _id: { $in: poll.eligibleUserIds } }).select('email').session(session);
  for (const user of users) {
    if (!user.email) continue;
    const key = 'poll:' + poll._id + ':' + stage + ':' + user._id;
    await Notification.findOneAndUpdate({ key }, { $setOnInsert: {
      key, tripId: poll.tripId, userId: user._id, email: user.email, title, message,
      path: '/trip/' + poll.tripId + '?tab=group', inApp: true, delivery: 'in_app_only'
    } }, { upsert: true, session });
  }
}

async function createPoll({ trip, participants, actor, isHost, input, now = new Date() }) {
  const kind = input.kind === 'place' ? 'place' : input.kind === 'poll' ? 'poll' : null;
  const title = String(input.title || '').trim();
  if (!kind || !title || title.length > 160) throw new Error('Choose a type and a title up to 160 characters.');
  const mode = input.approvalMode || 'majority';
  if (!['majority', 'organizer', 'both'].includes(mode) || (!isHost && mode !== 'majority')) {
    throw new Error('Only the organizer can choose an organizer approval rule.');
  }
  const options = kind === 'place' ? ['yes', 'no'] : (Array.isArray(input.options) ? input.options.map(v => String(v).trim()) : []);
  if (options.length < 2 || options.length > 6 || options.some(v => !v || v.length > 80) ||
      new Set(options.map(v => v.toLowerCase())).size !== options.length) {
    throw new Error('A poll needs 2 to 6 distinct options.');
  }
  const place = kind === 'place' ? previewItineraryAddition({ ...input.place, title }, trip) : null;
  const ids = eligibleIds(participants, trip.organizer_id?._id || trip.organizer_id);
  return inTransaction(async session => {
    const [poll] = await TripPoll.create([{
      tripId: trip._id, createdBy: actor.userId, kind, title,
      description: String(input.description || '').trim().slice(0, 2000),
      options, place, approvalMode: mode, eligibleUserIds: ids,
      closesAt: new Date(now.getTime() + VOTING_WINDOW_MS)
    }], { session });
    await TripGroupMessage.create([{
      tripId: trip._id, userId: actor.userId, senderName: actor.name || 'Traveler',
      text: title, pollId: poll._id
    }], { session });
    await notifyPoll(poll, kind === 'place' ? 'New place suggestion' : 'New trip poll', title + ' is open for voting.', 'open', session);
    return poll;
  });
}

async function voteOnPoll({ tripId, pollId, userId, option, decision = false, isHost, now = new Date() }) {
  return inTransaction(async session => {
    const poll = await TripPoll.findOne({ _id: pollId, tripId }).session(session);
    if (!poll || poll.status !== 'open' || poll.closesAt <= now) throw new Error('Voting is closed.');
    if (!poll.eligibleUserIds.some(id => String(id) === String(userId))) throw new Error('You were not eligible when this poll opened.');
    if (decision) {
      if (!isHost || poll.kind !== 'place' || poll.approvalMode === 'majority' || !['approve', 'reject'].includes(option)) {
        throw new Error('An organizer decision is unavailable for this poll.');
      }
      poll.organizerDecision = option;
    } else {
      if (!poll.options.includes(option)) throw new Error('Choose an available option.');
      poll.votes = poll.votes.filter(vote => String(vote.userId) !== String(userId));
      poll.votes.push({ userId, option, votedAt: now });
    }
    await poll.save({ session });
    return poll;
  });
}

async function addPlace(poll, trip, session) {
  const result = await executeItineraryAddition({ payload: poll.place }, session, trip);
  poll.itineraryBlockId = result.id;
  poll.status = 'approved';
  poll.conflict = '';
  await AuditLog.create([{
    tripId: trip._id, action: 'POLL_PLACE_ADDED', actorName: 'System',
    target: { type: 'ITINERARY', id: result.id }, reason: poll.title
  }], { session });
  await enqueueEvent({
    key: 'poll:' + poll._id + ':itinerary', tripId: trip._id,
    type: 'assistant.action.executed', sourceType: 'itinerary', sourceId: result.id,
    payload: { actionType: 'itinerary.add' }
  }, { session });
}

async function closePoll(pollId, now = new Date()) {
  return inTransaction(async session => {
    const poll = await TripPoll.findById(pollId).session(session);
    if (!poll || poll.status !== 'open' || poll.closesAt > now) return null;
    const trip = await Trip.findById(poll.tripId).session(session);
    if (!trip) return null;
    const outcome = pollOutcome(poll);
    poll.status = outcome.status;
    poll.winningOption = outcome.winner;
    if (poll.kind === 'place' && outcome.status === 'approved') {
      const blocks = await ItineraryBlock.find({ trip_id: trip._id }).session(session);
      let conflict = itineraryConflict(poll.place, blocks);
      try { previewItineraryAddition(poll.place, trip); } catch (error) { conflict = error.message; }
      if (conflict) { poll.status = 'needs_review'; poll.conflict = conflict; }
      else await addPlace(poll, trip, session);
    }
    await poll.save({ session });
    await notifyPoll(poll, 'Trip poll ended', poll.title + ' · ' + poll.status, 'closed', session);
    return poll;
  });
}

async function resolvePlace({ tripId, pollId, accept }) {
  return inTransaction(async session => {
    const poll = await TripPoll.findOne({ _id: pollId, tripId, status: 'needs_review' }).session(session);
    const trip = await Trip.findById(tripId).session(session);
    if (!poll || !trip) throw new Error('Place is not awaiting review.');
    if (accept) await addPlace(poll, trip, session);
    else { poll.status = 'rejected'; poll.conflict = ''; }
    await poll.save({ session });
    await notifyPoll(poll, 'Place suggestion resolved', poll.title + ' · ' + poll.status, 'resolved', session);
    return poll;
  });
}

module.exports = { eligibleIds, pollOutcome, itineraryConflict, createPoll, voteOnPoll, closePoll, resolvePlace, VOTING_WINDOW_MS };
