const test = require('node:test');
const assert = require('node:assert/strict');
const { sharedActionSummary } = require('../services/sharedTripChat');
const { answerTripQuestion } = require('../services/tripAssistantService');
const { executeDraft } = require('../services/actionDraftService');
const ActionDraft = require('../models/ActionDraft');
const AuditLog = require('../models/AuditLog');
const OutboxEvent = require('../models/OutboxEvent');
const TripGroupMessage = require('../models/TripGroupMessage');
const TripDocument = require('../models/TripDocument');

test('shared action summaries describe confirmed changes', () => {
  assert.match(sharedActionSummary('expense.create', { description: 'Lunch', amount: 250, currency: 'INR' }), /Lunch.*INR 250.00/);
  assert.match(sharedActionSummary('itinerary.add', { title: 'Museum', date: '2026-12-28' }), /Museum.*2026-12-28/);
  assert.match(sharedActionSummary('document.import', { items: [{}, {}] }), /2 entries/);
});

test('assistant responds to a greeting without needing indexed records', async () => {
  const result = await answerTripQuestion({ trip: { name: 'Family Trip' } }, 'Hi!');
  assert.equal(result.mode, 'greeting');
  assert.match(result.text, /Family Trip/);
});

test('a confirmed shared import creates a group message in the same transaction', async t => {
  const session = { withTransaction: async fn => fn(), endSession: async () => {} };
  const draft = { _id: 'draft1', type: 'document.import', status: 'pending', shareToGroup: true,
    payload: { documentId: 'doc1', items: [{}] }, expiresAt: new Date(Date.now() + 60000), save: async () => {} };
  t.mock.method(ActionDraft, 'startSession', async () => session);
  t.mock.method(ActionDraft, 'findOne', () => ({ session: async () => draft }));
  t.mock.method(TripDocument, 'findById', () => ({ select: () => ({ session: () => ({ lean: async () => ({ originalName: 'trip.pdf' }) }) }) }));
  t.mock.method(AuditLog, 'create', async () => {});
  t.mock.method(OutboxEvent, 'findOneAndUpdate', async () => {});
  let shared;
  t.mock.method(TripGroupMessage, 'create', async (messages, options) => { shared = messages[0]; assert.equal(options.session, session); });
  await executeDraft({ draftId: 'draft1', tripId: 'trip1', actorId: 'user1', actorName: 'Traveler', handler: async () => [] });
  assert.equal(shared.kind, 'activity');
  assert.equal(shared.documentId, 'doc1');
  assert.equal(shared.documentName, 'trip.pdf');
  assert.match(shared.text, /1 entry/);
});
