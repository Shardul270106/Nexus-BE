const test = require('node:test');
const assert = require('node:assert/strict');
const Participant = require('../models/Participant');
const { activateTripParticipant } = require('../services/tripMembership');

test('links a registered account to an active trip participant', async t => {
  t.mock.method(Participant, 'findOne', async () => null);
  t.mock.method(Participant.prototype, 'save', async function () { return this; });
  const trip = { _id: '507f1f77bcf86cd799439011', start_date: new Date('2027-01-01'), end_date: new Date('2027-01-05') };
  const user = { _id: '507f1f77bcf86cd799439012', name: 'Member' };
  const participant = await activateTripParticipant({ trip, user, email: 'member@example.com', multiplier: 1.5, costTier: 'STANDARD' });
  assert.equal(String(participant.user_id), user._id);
  assert.equal(participant.status, 'active');
  assert.equal(participant.tier_multiplier, 1.5);
  assert.equal(participant.arrival_date.getTime(), trip.start_date.getTime());
});

test('reuses a previous participant when rejoining', async t => {
  const previous = { _id: 'existing', status: 'removed', save: async function () { return this; } };
  t.mock.method(Participant, 'findOne', async () => previous);
  const participant = await activateTripParticipant({ trip: { _id: 'trip' },
    user: { userId: 'user', name: 'Member' }, email: 'member@example.com', multiplier: 1, costTier: 'STANDARD' });
  assert.equal(participant, previous);
  assert.equal(participant.status, 'active');
  assert.equal(participant.user_id, 'user');
});
