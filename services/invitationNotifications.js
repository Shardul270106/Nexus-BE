const Invitation = require('../models/Invitation');
const Notification = require('../models/Notification');
const Trip = require('../models/Trip');
const User = require('../models/User');
const { sendNotificationEmail, isEmailDeliveryConfigured } = require('./emailService');

async function enqueueNotification(key, data) {
  return Notification.findOneAndUpdate({ key }, { $setOnInsert: { key, ...data } }, { upsert: true, new: true });
}

async function notifyOwner(trip, key, title, message) {
  const owner = await User.findById(trip.organizer_id).select('name email');
  if (!owner) return;
  await enqueueNotification(key, {
    userId: owner._id, tripId: trip._id, email: owner.email, title, message,
    path: '/trip/' + trip._id + '?tab=people'
  });
}

async function queueInvitation(invite, trip, reminder = false) {
  const owner = await User.findById(trip.organizer_id).select('name');
  const title = reminder ? 'Reminder to join ' + trip.name : 'Invitation to ' + trip.name;
  const message = (owner?.name || 'The trip owner') + ' invited you to ' + trip.name +
    '. Open the invitation to accept or decline. It expires on ' + invite.expiresAt.toISOString().slice(0, 10) + '.';
  await enqueueNotification('invite:' + invite._id + (reminder ? ':reminder' : ':initial'), {
    tripId: trip._id, invitationId: invite._id, email: invite.email, title, message,
    path: '/invitations/' + invite._id, inApp: false
  });
}

async function notifyInvitationOutcome(invite, trip) {
  const name = invite.responderName || invite.email;
  const outcomes = {
    accepted: ['Member joined', name + ' joined ' + trip.name + '.'],
    declined: ['Invitation declined', name + ' declined your invitation to ' + trip.name + '.'],
    expired: ['Invitation expired', 'The invitation for ' + invite.email + ' to ' + trip.name + ' expired.']
  };
  if (!outcomes[invite.status]) return;
  const [title, message] = outcomes[invite.status];
  await notifyOwner(trip, 'invite:' + invite._id + ':' + invite.status, title, message);
  await Invitation.updateOne({ _id: invite._id }, { ownerNotifiedAt: new Date() });
}

let running = false;
async function processInvitationWork() {
  if (running) return;
  running = true;
  try {
    const now = new Date();
    const expired = await Invitation.find({ status: 'pending', expiresAt: { $lte: now } });
    for (const invite of expired) {
      const updated = await Invitation.findOneAndUpdate({ _id: invite._id, status: 'pending' },
        { status: 'expired', respondedAt: now }, { new: true });
      if (!updated) continue;
      const trip = await Trip.findById(invite.tripId);
      if (trip) await notifyInvitationOutcome(updated, trip);
    }
    const outcomes = await Invitation.find({
      ownerNotifiedAt: null,
      $or: [{ status: 'declined' }, { status: 'expired' }, { status: 'accepted', participantId: { $ne: null } }]
    });
    for (const invite of outcomes) {
      const trip = await Trip.findById(invite.tripId);
      if (trip) await notifyInvitationOutcome(invite, trip);
    }
    // Recover invitations created before their initial email was queued.
    const pending = await Invitation.find({ status: 'pending', expiresAt: { $gt: now } });
    const initialKeys = pending.map(invite => 'invite:' + invite._id + ':initial');
    const queuedKeys = new Set(await Notification.distinct('key', { key: { $in: initialKeys } }));
    for (const invite of pending) {
      if (queuedKeys.has('invite:' + invite._id + ':initial')) continue;
      const trip = await Trip.findById(invite.tripId);
      if (trip) await queueInvitation(invite, trip);
    }
    const reminders = await Invitation.find({
      status: 'pending', reminderAt: { $lte: now }, expiresAt: { $gt: now }, remindedAt: null
    });
    for (const invite of reminders) {
      const trip = await Trip.findById(invite.tripId);
      if (!trip) continue;
      await queueInvitation(invite, trip, true);
      await Invitation.updateOne({ _id: invite._id }, { remindedAt: now });
    }
    // Keep messages queued until a sender is available. In-app notifications still work.
    if (!isEmailDeliveryConfigured()) return;
    // A short lease lets another process retry if the worker stops during delivery.
    for (let i = 0; i < 50; i++) {
      const item = await Notification.findOneAndUpdate({
        $or: [
          { delivery: 'queued', nextAttemptAt: { $lte: new Date() } },
          { delivery: 'sending', leaseUntil: { $lte: new Date() } }
        ]
      }, { delivery: 'sending', leaseUntil: new Date(Date.now() + 120000) }, { new: true, sort: { createdAt: 1 } });
      if (!item) break;
      try {
        if (item.invitationId) {
          const invite = await Invitation.findById(item.invitationId);
          if (!invite || invite.status !== 'pending' || invite.expiresAt <= new Date()) {
            await Notification.deleteOne({ _id: item._id });
            continue;
          }
        }
        await sendNotificationEmail(item);
        await Notification.updateOne({ _id: item._id }, { delivery: 'sent', $unset: { leaseUntil: 1 } });
      } catch (err) {
        const delay = Math.min(3600000, 60000 * Math.pow(2, Math.min(item.attempts, 6)));
        await Notification.updateOne({ _id: item._id }, {
          delivery: 'queued', nextAttemptAt: new Date(Date.now() + delay),
          $inc: { attempts: 1 }, $unset: { leaseUntil: 1 }
        });
        console.error('[Invitation mail] Delivery delayed:', err.message);
      }
    }
  } finally {
    running = false;
  }
}

function startInvitationWorker() {
  const run = () => processInvitationWork().catch(err => console.error('[Invitation worker]', err.message));
  run();
  const timer = setInterval(run, 60000);
  timer.unref();
  return timer;
}

module.exports = { enqueueNotification, notifyOwner, notifyInvitationOutcome, queueInvitation, processInvitationWork, startInvitationWorker };
