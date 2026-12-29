const test = require('node:test');
const assert = require('node:assert/strict');
const { draftStateError, DEFAULT_TTL_MS, executeDraft } = require('../services/actionDraftService');
const { retryDelayMs } = require('../services/outboxService');
const { isFeatureEnabled } = require('../services/assistantFeatures');
const ActionDraft = require('../models/ActionDraft');
const AuditLog = require('../models/AuditLog');
const OutboxEvent = require('../models/OutboxEvent');

test('pending drafts expire at the deadline and closed drafts cannot execute', () => {
  const now = new Date('2026-01-01T12:00:00Z');
  assert.equal(DEFAULT_TTL_MS, 1800000);
  assert.equal(draftStateError('pending', new Date(now.getTime() + 1), now), null);
  assert.match(draftStateError('pending', now, now), /expired/);
  assert.match(draftStateError('cancelled', now, now), /no longer pending/);
});

test('executed drafts return their stored result without running the handler again', async t => {
  const session = {
    withTransaction: async fn => fn(),
    endSession: async () => {}
  };
  t.mock.method(ActionDraft, 'startSession', async () => session);
  t.mock.method(ActionDraft, 'findOne', () => ({
    session: async () => ({ status: 'executed', result: { id: 'existing' } })
  }));
  const result = await executeDraft({
    draftId: 'draft', tripId: 'trip', actorId: 'actor',
    handler: async () => { throw new Error('Handler should not run'); }
  });
  assert.deepEqual(result, { id: 'existing' });
});

test('confirmed draft records an audit and outbox event in the same session', async t => {
  const session = { withTransaction: async fn => fn(), endSession: async () => {} };
  const draft = {
    _id: 'draft', type: 'expense.create', status: 'pending',
    expiresAt: new Date('2026-01-01T12:30:00Z'), save: async options => assert.equal(options.session, session)
  };
  t.mock.method(ActionDraft, 'startSession', async () => session);
  t.mock.method(ActionDraft, 'findOne', () => ({ session: async () => draft }));
  let auditSession;
  let eventSession;
  t.mock.method(AuditLog, 'create', async (_, options) => { auditSession = options.session; });
  t.mock.method(OutboxEvent, 'findOneAndUpdate', async (_, __, options) => { eventSession = options.session; });
  const result = await executeDraft({
    draftId: 'draft', tripId: 'trip', actorId: 'actor', now: new Date('2026-01-01T12:00:00Z'),
    handler: async (_, suppliedSession) => {
      assert.equal(suppliedSession, session);
      return { id: 'expense' };
    }
  });
  assert.deepEqual(result, { id: 'expense' });
  assert.equal(draft.status, 'executed');
  assert.equal(auditSession, session);
  assert.equal(eventSession, session);
});

test('a changed target requires a new preview', async t => {
  const session = { withTransaction: async fn => fn(), endSession: async () => {} };
  t.mock.method(ActionDraft, 'startSession', async () => session);
  t.mock.method(ActionDraft, 'findOne', () => ({
    session: async () => ({
      status: 'pending', expiresAt: new Date('2026-01-01T12:30:00Z'), targetVersion: '2'
    })
  }));
  await assert.rejects(executeDraft({
    draftId: 'draft', tripId: 'trip', actorId: 'actor', now: new Date('2026-01-01T12:00:00Z'),
    getTargetVersion: async () => '3',
    handler: async () => { throw new Error('Handler should not run'); }
  }), /target changed/);
});

test('feature flags default off and retries are capped', () => {
  assert.equal(isFeatureEnabled('assistant', {}), false);
  assert.equal(isFeatureEnabled('assistant', { FEATURE_TRIP_ASSISTANT: 'true' }), true);
  assert.equal(isFeatureEnabled('unknown', { undefined: 'true' }), false);
  assert.equal(retryDelayMs(1), 60000);
  assert.equal(retryDelayMs(100), 3600000);
});
