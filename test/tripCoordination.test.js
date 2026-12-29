const test = require('node:test');
const assert = require('node:assert/strict');
const { eligibleIds, pollOutcome, itineraryConflict, voteOnPoll, VOTING_WINDOW_MS } = require('../services/tripCoordinationService');
const { answerPacking } = require('../services/tripAssistantService');
const TripPoll = require('../models/TripPoll');

test('voting eligibility is frozen to distinct registered participants and organizer', () => {
  assert.deepEqual(eligibleIds([
    { user_id: 'host', status: 'active' }, { user_id: 'p1', status: 'confirmed' },
    { user_id: 'left', status: 'left' }, { status: 'active' }
  ], 'host'), ['host', 'p1']);
  assert.equal(VOTING_WINDOW_MS, 48 * 60 * 60 * 1000);
});

test('place approval uses the eligible count and selected rule', () => {
  const poll = { kind: 'place', approvalMode: 'majority', eligibleUserIds: ['a', 'b', 'c', 'd'], votes: [{ option: 'yes' }, { option: 'yes' }] };
  assert.equal(pollOutcome(poll).status, 'rejected');
  poll.votes.push({ option: 'yes' });
  assert.equal(pollOutcome(poll).status, 'approved');
  assert.equal(pollOutcome({ ...poll, approvalMode: 'both', organizerDecision: null }).status, 'rejected');
  assert.equal(pollOutcome({ ...poll, approvalMode: 'organizer', organizerDecision: 'approve', votes: [] }).status, 'approved');
});

test('general poll ties and empty votes have no winner', () => {
  const poll = { kind: 'poll', options: ['A', 'B'], votes: [{ option: 'A' }, { option: 'B' }] };
  assert.equal(pollOutcome(poll).winner, '');
  assert.equal(pollOutcome({ ...poll, votes: [] }).winner, '');
  assert.equal(pollOutcome({ ...poll, votes: [{ option: 'A' }, { option: 'A' }, { option: 'B' }] }).winner, 'A');
});

test('detects duplicate titles and overlapping times', () => {
  const blocks = [{ title: 'Museum', date: '2026-07-21', start_time: '10:00', end_time: '11:00', status: 'PLANNED' }];
  assert.match(itineraryConflict({ title: 'museum', date: '2026-07-21' }, blocks), /already exists/);
  assert.match(itineraryConflict({ title: 'Lunch', date: '2026-07-21', startTime: '10:30', endTime: '11:30' }, blocks), /overlaps/);
  assert.equal(itineraryConflict({ title: 'Lunch', date: '2026-07-22', startTime: '10:30' }, blocks), '');
});

test('a participant can change one vote before closing', async t => {
  const session = { withTransaction: async fn => fn(), endSession: async () => {} };
  const poll = {
    status: 'open', closesAt: new Date('2026-07-22T00:00:00Z'), eligibleUserIds: ['a'],
    options: ['yes', 'no'], votes: [{ userId: 'a', option: 'yes' }], save: async () => {}
  };
  t.mock.method(TripPoll, 'startSession', async () => session);
  t.mock.method(TripPoll, 'findOne', () => ({ session: async () => poll }));
  await voteOnPoll({ tripId: 'trip', pollId: 'poll', userId: 'a', option: 'no', now: new Date('2026-07-21T00:00:00Z') });
  assert.equal(poll.votes.length, 1);
  assert.equal(poll.votes[0].option, 'no');
  await assert.rejects(voteOnPoll({ tripId: 'trip', pollId: 'poll', userId: 'a', option: 'yes', now: new Date('2026-07-23T00:00:00Z') }), /closed/);
});

test('packing suggestions use itinerary activities', () => {
  const answer = answerPacking({
    trip: { destination: 'Goa' },
    itineraryBlocks: [{ _id: 'i1', title: 'Beach walk', category: 'ACTIVITY' }]
  }, 'What should I pack?');
  assert.match(answer.text, /Swimwear/);
  assert.equal(answer.mode, 'suggestion');
});
