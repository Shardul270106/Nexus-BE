const test = require('node:test');
const assert = require('node:assert/strict');
const { buildKnowledge, retrieveKnowledge, vectorize } = require('../services/tripKnowledgeService');
const { answerTripQuestion, answerLiveBalances } = require('../services/tripAssistantService');

const trip = {
  _id: 'trip1', name: 'Goa weekend', destination: 'Goa',
  start_date: '2026-07-20', end_date: '2026-07-22', currency: 'INR', budget: 5000
};
const data = {
  trip,
  participants: [
    { _id: 'p1', name: 'Asha', status: 'active', balance: 120 },
    { _id: 'p2', name: 'Ravi', status: 'confirmed', balance: -120 }
  ],
  itineraryBlocks: [{ _id: 'i1', title: 'Beach walk', day_number: 1, date: '2026-07-20', location: 'Goa', category: 'ACTIVITY' }],
  bookings: [{ _id: 'b1', description: 'Morning flight', type: 'transportation', vendor_name: 'Airline', location: 'Goa', start_date: '2026-07-20', end_date: '2026-07-20', status: 'confirmed', total_cost: 2000, currency: 'INR' }],
  expenses: [{ _id: 'e1', description: 'Dinner', merchant: 'Cafe', amount: 240, currency: 'INR', category: 'FOOD', date: '2026-07-20', payerId: 'p1' }]
};

test('builds stable records and vectors from trip data', () => {
  const first = buildKnowledge(data);
  const second = buildKnowledge(data);
  assert.equal(first.length, 6);
  assert.deepEqual(first.map(record => record.contentHash), second.map(record => record.contentHash));
  assert.equal(vectorize('flight').length, 256);
  assert.match(first.find(record => record.sourceId === 'e1').text, /Paid by Asha/);
});

test('retrieves matching activities, bookings and expenses', () => {
  const records = buildKnowledge(data);
  assert.equal(retrieveKnowledge('When is the flight?', records)[0].sourceId, 'b1');
  assert.equal(retrieveKnowledge('Find the beach walk', records)[0].sourceId, 'i1');
  assert.equal(retrieveKnowledge('Who paid for dinner?', records)[0].sourceId, 'e1');
  assert.equal(retrieveKnowledge('quantum zebra', records).length, 0);
});

test('answers balances from current participant values', () => {
  const answer = answerLiveBalances(data, 'Who owes money?');
  assert.match(answer.text, /Ravi owes INR 120.00/);
  assert.match(answer.text, /Asha should receive INR 120.00/);
  assert.equal(answer.mode, 'live');
});

test('returns a clear answer for missing records', async () => {
  const answer = await answerTripQuestion(data, 'quantum zebra');
  assert.match(answer.text, /could not find/i);
  assert.deepEqual(answer.sources, []);
});
