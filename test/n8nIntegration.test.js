const test = require('node:test');
const assert = require('node:assert/strict');
const OutboxEvent = require('../models/OutboxEvent');
const { enqueueEvent } = require('../services/outboxService');
const { shouldQueueN8n, buildN8nEvent, readN8nResponse } = require('../services/n8nEventContract');
const { deliverToN8n, finishN8nEvent } = require('../services/n8nWorker');
const workflow = require('../n8n/confirmed-actions.json');

function exampleEvent() {
  return {
    _id: 'event1', key: 'action:draft1', tripId: 'trip1', type: 'assistant.action.executed',
    sourceType: 'action_draft', sourceId: 'draft1', payload: { actionType: 'expense.create' },
    createdAt: new Date('2026-01-01T12:00:00Z'), n8nDelivery: { attempts: 1, leaseId: 'lease1' }
  };
}

test('only supported confirmed assistant actions are queued and payloads stay minimal', () => {
  const event = exampleEvent();
  assert.equal(shouldQueueN8n(event), true);
  assert.equal(shouldQueueN8n({ ...event, sourceType: 'itinerary' }), false);
  assert.equal(shouldQueueN8n({ ...event, payload: { actionType: 'unknown' } }), false);
  const output = buildN8nEvent({ ...event, payload: { ...event.payload, privateText: 'not sent' } });
  assert.equal(output.actionType, 'expense.create');
  assert.equal(output.privateText, undefined);
  assert.equal(output.occurredAt, '2026-01-01T12:00:00.000Z');
});

test('outbox adds independent delivery state only when configured', async t => {
  const previous = process.env.N8N_WEBHOOK_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.N8N_WEBHOOK_URL;
    else process.env.N8N_WEBHOOK_URL = previous;
  });
  const updates = [];
  const { n8nDelivery, ...newEvent } = exampleEvent();
  t.mock.method(OutboxEvent, 'findOneAndUpdate', async (_, update) => { updates.push(update); });
  delete process.env.N8N_WEBHOOK_URL;
  await enqueueEvent(newEvent);
  process.env.N8N_WEBHOOK_URL = 'https://example.invalid/webhook';
  await enqueueEvent(newEvent);
  assert.equal(updates[0].$setOnInsert.n8nDelivery, undefined);
  assert.equal(updates[1].$setOnInsert.n8nDelivery.status, 'queued');
  assert.equal(updates[1].$setOnInsert.n8nDelivery.attempts, 0);
});

test('webhook delivery validates the response and never calls a real service', async () => {
  const result = await deliverToN8n(exampleEvent(), 'https://example.invalid', async (_, options) => {
    assert.equal(options.method, 'POST');
    assert.equal(JSON.parse(options.body).eventId, 'event1');
    return { ok: true, json: async () => ({ accepted: true, title: ' Expense ', message: ' Confirmed ' }) };
  });
  assert.deepEqual(result, { title: 'Expense', message: 'Confirmed' });
  await assert.rejects(deliverToN8n(exampleEvent(), 'https://example.invalid', async () => ({ ok: false })));
  assert.throws(() => readN8nResponse({ accepted: true }));
  assert.throws(() => readN8nResponse({ accepted: true, title: 'x'.repeat(101), message: 'ok' }));
});

test('delivery retries with a lease guard and stops after eight attempts', async t => {
  const calls = [];
  t.mock.method(OutboxEvent, 'updateOne', async (...args) => { calls.push(args); });
  const event = exampleEvent();
  const now = new Date('2026-01-01T12:00:00Z');
  await finishN8nEvent(event, false, now);
  await finishN8nEvent({ ...event, n8nDelivery: { attempts: 8, leaseId: 'lease1' } }, false, now);
  await finishN8nEvent(event, true, now);
  assert.equal(calls[0][0]['n8nDelivery.leaseId'], 'lease1');
  assert.equal(calls[0][1].$set['n8nDelivery.status'], 'queued');
  assert.equal(calls[0][1].$set['n8nDelivery.nextAttemptAt'].getTime(), now.getTime() + 60000);
  assert.equal(calls[1][1].$set['n8nDelivery.status'], 'failed');
  assert.equal(calls[2][1].$set['n8nDelivery.status'], 'delivered');
});

test('the importable workflow routes all supported actions to a webhook response', () => {
  const route = workflow.nodes.find(node => node.name === 'Route action');
  const actions = route.parameters.rules.values.map(rule => rule.conditions.conditions[0].rightValue);
  assert.deepEqual(actions.sort(), ['document.import', 'expense.create', 'itinerary.add']);
  assert.equal(workflow.nodes.find(node => node.name === 'NexusTrip Webhook').parameters.responseMode, 'responseNode');
  assert.ok(workflow.nodes.some(node => node.type === 'n8n-nodes-base.respondToWebhook'));
});
