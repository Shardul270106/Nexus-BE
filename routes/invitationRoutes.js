const express = require('express');
const tripRouter = express.Router({ mergeParams: true });
const memberRouter = express.Router();
const auth = require('../middleware/auth');
const Invitation = require('../models/Invitation');
const Participant = require('../models/Participant');
const Trip = require('../models/Trip');
const AuditLog = require('../models/AuditLog');
const Expense = require('../models/Expense');
const Notification = require('../models/Notification');
const User = require('../models/User');
const { activateTripParticipant } = require('../services/tripMembership');
const { isEmailDeliveryConfigured } = require('../services/emailService');
const { planLateJoin } = require('../services/lateJoinExpenses');
const { queueInvitation, notifyInvitationOutcome, processInvitationWork } = require('../services/invitationNotifications');
const { recalculateParticipantBalances } = require('../services/calculationService');

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const normalizeEmail = value => String(value || '').trim().toLowerCase();
const isOwner = (trip, user) => String(trip.organizer_id) === String(user.userId);
const wakeWorker = () => processInvitationWork().catch(err => console.error('[Invitation worker]', err.message));
const audit = (tripId, user, action, id, reason) => AuditLog.create({
  tripId, action, actorId: user.userId, actorName: user.name,
  target: { type: 'INVITATION', id: String(id) }, reason
});
const handler = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

tripRouter.use(auth);
tripRouter.get('/', handler(async (req, res) => {
  const trip = await Trip.findById(req.params.tripId);
  if (!trip) return fail(res, 404, 'Trip not found.');
  if (!isOwner(trip, req.user)) return fail(res, 403, 'Only the owner can manage invitations.');
  const invitations = await Invitation.find({ tripId: trip._id, dismissedAt: null }).sort({ createdAt: -1 });
  const mail = await Notification.find({ key: { $in: invitations.map(i => 'invite:' + i._id + ':initial') } })
    .select('key delivery attempts');
  const deliveryByKey = new Map(mail.map(item => [item.key, item]));
  const emailConfigured = isEmailDeliveryConfigured();
  res.json({ success: true, emailConfigured, invitations: invitations.map(invite => {
    const item = deliveryByKey.get('invite:' + invite._id + ':initial');
    return { ...invite.toObject(), emailDelivery: item?.delivery === 'sent' ? 'sent' : !emailConfigured ? 'not configured' : item ? (item.attempts ? 'delayed' : 'queued') : 'unavailable' };
  }) });
}));

tripRouter.post('/:id/dismiss', handler(async (req, res) => {
  const trip = await Trip.findById(req.params.tripId);
  if (!trip) return fail(res, 404, 'Trip not found.');
  if (!isOwner(trip, req.user)) return fail(res, 403, 'Only the owner can dismiss invitations.');
  const invite = await Invitation.findOneAndUpdate({
    _id: req.params.id, tripId: trip._id, status: 'cancelled', dismissedAt: null
  }, { dismissedAt: new Date() }, { new: true });
  if (!invite) return fail(res, 409, 'This invitation cannot be dismissed.');
  res.json({ success: true });
}));

tripRouter.post('/', handler(async (req, res) => {
  const trip = await Trip.findById(req.params.tripId);
  if (!trip) return fail(res, 404, 'Trip not found.');
  if (!isOwner(trip, req.user)) return fail(res, 403, 'Only the owner can invite members.');
  const email = normalizeEmail(req.body.email);
  const multiplier = Number(req.body.multiplier ?? 1);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res, 400, 'Enter a valid email address.');
  if (!Number.isFinite(multiplier) || multiplier < 0.01) return fail(res, 400, 'Enter a positive multiplier.');
  const existing = await Participant.findOne({ trip_id: trip._id, email, status: { $nin: ['removed', 'withdrawn'] } });
  if (existing) return fail(res, 409, 'This person is already a trip member.');
  const now = Date.now();
  // Close any elapsed invitation before allowing another one.
  const elapsed = await Invitation.findOneAndUpdate({ tripId: trip._id, email, status: 'pending', expiresAt: { $lte: new Date(now) } },
    { status: 'expired', respondedAt: new Date(now) }, { new: true });
  if (elapsed) await notifyInvitationOutcome(elapsed, trip);
  const account = await User.findOne({ email }).select('name email');
  const pending = await Invitation.findOne({ tripId: trip._id, email, status: 'pending' });
  if (pending && !account) {
    return fail(res, 409, 'An invitation is already pending for this email.');
  }
  let invite = pending;
  if (!invite) {
    try {
      invite = await Invitation.create({
        tripId: trip._id, email, multiplier, costTier: req.body.costTier || 'STANDARD',
        reminderAt: new Date(now + 5 * 86400000), expiresAt: new Date(now + 7 * 86400000)
      });
    } catch (err) {
      if (err.code === 11000) return fail(res, 409, 'An invitation is already pending for this email.');
      throw err;
    }
  }
  if (account) {
    const claimed = await Invitation.findOneAndUpdate({ _id: invite._id, status: 'pending' }, {
      status: 'accepted', addedDirectly: true, ownerNotifiedAt: new Date(), multiplier,
      costTier: req.body.costTier || 'STANDARD'
    }, { new: true });
    if (!claimed) return fail(res, 409, 'This invitation is no longer pending.');
    let participant;
    try {
      participant = await activateTripParticipant({ trip, user: account, email, multiplier, costTier: claimed.costTier });
      await Invitation.updateOne({ _id: claimed._id }, { participantId: participant._id });
    } catch (err) {
      await Invitation.updateOne({ _id: claimed._id }, {
        status: 'pending', addedDirectly: false, $unset: { ownerNotifiedAt: 1 }
      });
      throw err;
    }
    if (trip.invitationMode !== 'email') {
      trip.invitationMode = 'email';
      await trip.save();
    }
    await recalculateParticipantBalances(trip._id);
    await AuditLog.create({
      tripId: trip._id, action: 'PARTICIPANT_ADDED', actorId: req.user.userId, actorName: req.user.name,
      target: { type: 'PARTICIPANT', id: String(participant._id) }, reason: 'Added existing account ' + email
    });
    return res.status(201).json({ success: true, addedDirectly: true, participant, message: 'Member added to the trip.' });
  }
  await queueInvitation(invite, trip);
  if (trip.invitationMode !== 'email') {
    trip.invitationMode = 'email';
    await trip.save();
  }
  await audit(trip._id, req.user, 'INVITATION_SENT', invite._id, 'Invited ' + email);
  res.status(201).json({ success: true, invitation: invite, message: 'Invitation queued for email delivery.' });
  wakeWorker();
}));

tripRouter.post('/:id/cancel', handler(async (req, res) => {
  const trip = await Trip.findById(req.params.tripId);
  if (!trip) return fail(res, 404, 'Trip not found.');
  if (!isOwner(trip, req.user)) return fail(res, 403, 'Only the owner can cancel invitations.');
  const invite = await Invitation.findOneAndUpdate({
    _id: req.params.id, tripId: trip._id, status: 'pending', expiresAt: { $gt: new Date() }
  }, { status: 'cancelled', respondedAt: new Date() }, { new: true });
  if (!invite) return fail(res, 409, 'This invitation is no longer pending.');
  await audit(trip._id, req.user, 'INVITATION_CANCELLED', invite._id, 'Cancelled invitation for ' + invite.email);
  res.json({ success: true, invitation: invite });
}));

tripRouter.post('/:id/resend', handler(async (req, res) => {
  const trip = await Trip.findById(req.params.tripId);
  if (!trip) return fail(res, 404, 'Trip not found.');
  if (!isOwner(trip, req.user)) return fail(res, 403, 'Only the owner can resend invitations.');
  const invite = await Invitation.findOne({ _id: req.params.id, tripId: trip._id, status: 'pending', expiresAt: { $gt: new Date() } });
  if (!invite) return fail(res, 409, 'Send a new invitation for this email.');
  const { enqueueNotification } = require('../services/invitationNotifications');
  await enqueueNotification('invite:' + invite._id + ':resend:' + Date.now(), {
    tripId: trip._id, invitationId: invite._id, email: invite.email, inApp: false,
    title: 'Invitation to ' + trip.name, message: 'Open this invitation to accept or decline your trip.',
    path: '/invitations/' + invite._id
  });
  res.json({ success: true, message: 'Invitation queued for email delivery.' });
  wakeWorker();
}));

async function prepareLateJoin(req, res) {
  const trip = await Trip.findById(req.params.tripId);
  if (!trip) { fail(res, 404, 'Trip not found.'); return null; }
  if (!isOwner(trip, req.user)) { fail(res, 403, 'Only the owner can adjust previous expenses.'); return null; }
  const invite = await Invitation.findOne({ _id: req.params.id, tripId: trip._id, status: 'accepted' });
  const newcomer = invite && await Participant.findOne({ _id: invite.participantId, trip_id: trip._id, status: 'active' });
  if (!newcomer) { fail(res, 400, 'The invited member must be active.'); return null; }
  const selections = req.body.expenses;
  if (!Array.isArray(selections) || !selections.length ||
      new Set(selections.map(s => String(s.expenseId))).size !== selections.length) {
    fail(res, 400, 'Select distinct expenses to adjust.'); return null;
  }
  const people = await Participant.find({ trip_id: trip._id });
  const plans = [];
  for (const selection of selections) {
    const expense = await Expense.findOne({
      _id: selection.expenseId, tripId: trip._id, status: { $in: ['POSTED', 'APPROVED'] }
    });
    if (!expense || expense.approvalStatus === 'PENDING_APPROVAL' || expense.approvalStatus === 'REJECTED') {
      fail(res, 400, 'One of the expenses is unavailable.'); return null;
    }
    if (expense.participants.some(p => String(p.memberId) === String(newcomer._id))) {
      fail(res, 400, 'The member is already included in an expense.'); return null;
    }
    const result = planLateJoin(expense, newcomer, people, selection);
    if (result.error) { fail(res, 400, result.error); return null; }
    plans.push({ expense, participants: result.participants, selection });
  }
  return { trip, newcomer, people, plans };
}

tripRouter.post('/:id/previous-expenses/preview', handler(async (req, res) => {
  const prepared = await prepareLateJoin(req, res);
  if (!prepared) return;
  res.json({ success: true, previews: prepared.plans.map(({ expense, participants }) => ({
    expenseId: expense._id, description: expense.description, amount: expense.amount,
    updatedAt: expense.updatedAt, before: expense.participants, after: participants
  })) });
}));

tripRouter.post('/:id/previous-expenses/apply', handler(async (req, res) => {
  const prepared = await prepareLateJoin(req, res);
  if (!prepared) return;
  if (prepared.plans.some(({ expense, selection }) =>
    !selection.updatedAt || new Date(selection.updatedAt).getTime() !== expense.updatedAt.getTime())) {
    return fail(res, 409, 'An expense changed. Preview the changes again.');
  }
  const { trip, newcomer, people, plans } = prepared;
  const affected = new Set();
  for (const { expense, participants } of plans) {
    const before = expense.participants.map(p => ({ memberId: p.memberId, share: p.share }));
    for (const p of [...before, ...participants]) affected.add(String(p.memberId));
    expense.editHistory.push({
      editedBy: req.user.userId,
      changes: [{ field: 'participants', before, after: participants }]
    });
    expense.participants = participants;
    await expense.save();
    await AuditLog.create({
      tripId: trip._id, action: 'LATE_JOIN_EXPENSE_ADJUSTED', actorId: req.user.userId,
      actorName: req.user.name, target: { type: 'EXPENSE', id: String(expense._id) },
      reason: 'Included ' + newcomer.name + ' in ' + expense.description
    });
  }
  await recalculateParticipantBalances(trip._id);
  const { enqueueNotification } = require('../services/invitationNotifications');
  const event = String(plans[0].expense._id) + ':' + Date.now();
  for (const person of people) {
    if (!affected.has(String(person._id)) || !person.user_id) continue;
    await enqueueNotification('late-join:' + event + ':' + person._id, {
      userId: person.user_id, tripId: trip._id, email: person.email,
      title: 'Expense shares updated',
      message: 'Previous expenses in ' + trip.name + ' were updated to include ' + newcomer.name + '. Review your balance.',
      path: '/trip/' + trip._id + '?tab=people'
    });
  }
  res.json({ success: true });
  wakeWorker();
}));

tripRouter.post('/transfer-owner', handler(async (req, res) => {
  const trip = await Trip.findById(req.params.tripId);
  if (!trip) return fail(res, 404, 'Trip not found.');
  if (!isOwner(trip, req.user)) return fail(res, 403, 'Only the owner can transfer ownership.');
  const member = await Participant.findOne({ _id: req.body.participantId, trip_id: trip._id, status: { $in: ['active', 'confirmed'] } });
  if (!member?.user_id || String(member.user_id) === String(trip.organizer_id)) {
    return fail(res, 400, 'Choose another active member with an account.');
  }
  trip.organizer_id = member.user_id;
  await trip.save();
  await audit(trip._id, req.user, 'OWNERSHIP_TRANSFERRED', member._id, 'Transferred ownership to ' + member.name);
  res.json({ success: true });
}));

async function getMemberInvitation(req, res) {
  const invite = await Invitation.findById(req.params.id);
  if (!invite || invite.email !== normalizeEmail(req.user.email)) {
    fail(res, 404, 'Invitation not found for this account.');
    return null;
  }
  if (invite.status === 'pending' && invite.expiresAt <= new Date()) {
    // The worker records the expiry and notifies the owner.
    invite.status = 'expired';
  }
  return invite;
}

memberRouter.use(auth);
memberRouter.get('/:id', handler(async (req, res) => {
  const invite = await getMemberInvitation(req, res);
  if (!invite) return;
  const trip = await Trip.findById(invite.tripId).populate('organizer_id', 'name');
  if (!trip) return fail(res, 404, 'Trip not found.');
  res.json({ success: true, invitation: invite, trip: {
    _id: trip._id, name: trip.name, ownerName: trip.organizer_id?.name || 'Trip owner'
  } });
}));

memberRouter.post('/:id/:outcome', handler(async (req, res) => {
  if (!['accept', 'decline'].includes(req.params.outcome)) return fail(res, 400, 'Invalid response.');
  const invite = await getMemberInvitation(req, res);
  if (!invite) return;
  const trip = await Trip.findById(invite.tripId);
  if (!trip) return fail(res, 404, 'Trip not found.');
  if (invite.status !== 'pending') return fail(res, 409, 'This invitation is ' + invite.status + '.');
  const status = req.params.outcome === 'accept' ? 'accepted' : 'declined';
  const claimed = await Invitation.findOneAndUpdate({
    _id: invite._id, status: 'pending', expiresAt: { $gt: new Date() }
  }, { status, respondedAt: new Date(), responderName: req.user.name }, { new: true });
  if (!claimed) return fail(res, 409, 'This invitation is no longer pending.');
  if (status === 'accepted') {
    try {
      const participant = await activateTripParticipant({
        trip, user: req.user, email: invite.email, multiplier: invite.multiplier, costTier: invite.costTier
      });
      await Invitation.updateOne({ _id: invite._id }, { participantId: participant._id });
    } catch (err) {
      await Invitation.updateOne({ _id: invite._id, status: 'accepted' }, { status: 'pending', $unset: { respondedAt: 1 } });
      throw err;
    }
    await recalculateParticipantBalances(trip._id);
  }
  const name = req.user.name || invite.email;
  await notifyInvitationOutcome(claimed, trip);
  await audit(trip._id, req.user, 'INVITATION_' + status.toUpperCase(), invite._id, name + ' ' + status + ' the invitation');
  res.json({ success: true, status, tripId: trip._id });
  wakeWorker();
}));

module.exports = { tripRouter, memberRouter };
