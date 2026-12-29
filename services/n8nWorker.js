const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const OutboxEvent = require('../models/OutboxEvent');
const Trip = require('../models/Trip');
const User = require('../models/User');
const Notification = require('../models/Notification');
const { retryDelayMs } = require('./outboxService');
const { buildN8nEvent, readN8nResponse } = require('./n8nEventContract');

const MAX_ATTEMPTS = 8;

async function claimN8nEvent(now = new Date()) {
  const leaseId = randomUUID();
  return OutboxEvent.findOneAndUpdate({
    $or: [
      { 'n8nDelivery.status': 'queued', 'n8nDelivery.nextAttemptAt': { $lte: now } },
      { 'n8nDelivery.status': 'processing', 'n8nDelivery.leaseUntil': { $lte: now } }
    ]
  }, {
    $set: {
      'n8nDelivery.status': 'processing', 'n8nDelivery.leaseId': leaseId,
      'n8nDelivery.leaseUntil': new Date(now.getTime() + 120000)
    },
    $inc: { 'n8nDelivery.attempts': 1 }
  }, { new: true, sort: { createdAt: 1 } });
}

async function deliverToN8n(event, url, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(buildN8nEvent(event)), signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error('Automation request failed.');
  return readN8nResponse(await response.json());
}

// The workflow returns notification text. Only the trip's current organizer
// receives it, and the unique key makes repeated delivery safe.
async function saveOrganizerNotification(event, notification) {
  const trip = await Trip.findById(event.tripId).select('organizer_id').lean();
  if (!trip) return;
  const user = await User.findById(trip.organizer_id).select('email').lean();
  if (!user?.email) return;
  const key = 'n8n:' + event.key + ':organizer';
  await Notification.findOneAndUpdate({ key }, { $setOnInsert: {
    key, tripId: event.tripId, userId: user._id, email: user.email,
    ...notification, path: '/trip/' + event.tripId + '?tab=assistant',
    inApp: true, delivery: 'in_app_only'
  } }, { upsert: true, new: true });
}

async function finishN8nEvent(event, success, now = new Date()) {
  const attempts = event.n8nDelivery.attempts;
  const status = success ? 'delivered' : attempts >= MAX_ATTEMPTS ? 'failed' : 'queued';
  const fields = { 'n8nDelivery.status': status };
  if (success) fields['n8nDelivery.deliveredAt'] = now;
  if (status === 'queued') fields['n8nDelivery.nextAttemptAt'] = new Date(now.getTime() + retryDelayMs(attempts));
  return OutboxEvent.updateOne({
    _id: event._id, 'n8nDelivery.status': 'processing', 'n8nDelivery.leaseId': event.n8nDelivery.leaseId
  }, { $set: fields, $unset: { 'n8nDelivery.leaseId': 1, 'n8nDelivery.leaseUntil': 1 } });
}

async function processN8nEvent(url) {
  const event = await claimN8nEvent();
  if (!event) return false;
  try {
    // A worker may have stopped after claiming its final attempt.
    if (event.n8nDelivery.attempts > MAX_ATTEMPTS) throw new Error('Attempts exhausted.');
    const notification = await deliverToN8n(event, url);
    await saveOrganizerNotification(event, notification);
    await finishN8nEvent(event, true);
  } catch {
    await finishN8nEvent(event, false);
    console.warn('[n8n] Delivery failed for event:', String(event._id));
  }
  return true;
}

function startN8nWorker() {
  const url = String(process.env.N8N_WEBHOOK_URL || '').trim();
  if (!url) return null;
  let running = false;
  const run = async () => {
    if (running || mongoose.connection.readyState !== 1) return;
    running = true;
    try {
      for (let i = 0; i < 25; i++) if (!await processN8nEvent(url)) break;
    } catch {
      console.warn('[n8n] Could not process the automation queue.');
    } finally { running = false; }
  };
  run();
  const timer = setInterval(run, 60000);
  timer.unref();
  return timer;
}

module.exports = { claimN8nEvent, deliverToN8n, saveOrganizerNotification, finishN8nEvent, processN8nEvent, startN8nWorker };
