const OutboxEvent = require('../models/OutboxEvent');
const { randomUUID } = require('node:crypto');
const { shouldQueueN8n } = require('./n8nEventContract');

function retryDelayMs(attempt) {
  return Math.min(3600000, 60000 * Math.pow(2, Math.min(Math.max(attempt - 1, 0), 6)));
}

async function enqueueEvent(event, options = {}) {
  const insert = shouldQueueN8n(event) && String(process.env.N8N_WEBHOOK_URL || '').trim()
    ? { ...event, n8nDelivery: { status: 'queued', attempts: 0, nextAttemptAt: new Date() } }
    : event;
  return OutboxEvent.findOneAndUpdate(
    { key: event.key }, { $setOnInsert: insert },
    { upsert: true, new: true, ...options }
  );
}

async function claimEvent(now = new Date(), types = null) {
  const leaseId = randomUUID();
  return OutboxEvent.findOneAndUpdate({
    ...(types ? { type: { $in: types } } : {}),
    $or: [
      { status: 'queued', nextAttemptAt: { $lte: now } },
      { status: 'processing', leaseUntil: { $lte: now } }
    ]
  }, {
    $set: { status: 'processing', leaseId, leaseUntil: new Date(now.getTime() + 120000) },
    $inc: { attempts: 1 }
  }, { new: true, sort: { createdAt: 1 } });
}

async function completeEvent(event) {
  return OutboxEvent.updateOne(
    { _id: event._id, status: 'processing', leaseId: event.leaseId },
    { $set: { status: 'delivered', deliveredAt: new Date() }, $unset: { leaseId: 1, leaseUntil: 1, lastError: 1 } }
  );
}

async function retryEvent(event, now = new Date()) {
  const failed = event.attempts >= 8;
  return OutboxEvent.updateOne(
    { _id: event._id, status: 'processing', leaseId: event.leaseId },
    {
      $set: { status: failed ? 'failed' : 'queued', nextAttemptAt: new Date(now.getTime() + retryDelayMs(event.attempts)) },
      $unset: { leaseId: 1, leaseUntil: 1 }
    }
  );
}

// A worker can call this with a registered event handler. Delivery handlers
// must tolerate retries because a worker can stop after handling an event.
async function processNextEvent(handler, types = null) {
  if (typeof handler !== 'function') throw new Error('An event handler is required.');
  const event = await claimEvent(new Date(), types);
  if (!event) return false;
  try {
    await handler(event);
    await completeEvent(event);
  } catch (error) {
    await retryEvent(event);
    throw error;
  }
  return true;
}

module.exports = { enqueueEvent, claimEvent, completeEvent, retryEvent, retryDelayMs, processNextEvent };
