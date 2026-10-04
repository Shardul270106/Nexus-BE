const express = require('express');
const router = express.Router({ mergeParams: true });
const Refund = require('../models/Refund');
const Booking = require('../models/Booking');
const Payment = require('../models/Payment');
const Participant = require('../models/Participant');
const Settlement = require('../models/Settlement');
const Trip = require('../models/Trip');
const AuditLog = require('../models/AuditLog');
const auth = require('../middleware/auth');
const { recalculateParticipantBalances } = require('../services/calculationService');

// POST /api/v1/trips/:tripId/refunds - Issue refund
router.post('/', auth, async (req, res) => {
  try {
    const { tripId } = req.params;
    const { original_payment_id, booking_id, refund_reason, refund_amount, refund_method, recipient_id } = req.body;

    const amount = Number(refund_amount);
    if (!Number.isFinite(amount) || amount <= 0 || !refund_reason) {
      return res.status(400).json({ success: false, message: 'Refund amount and reason are required.' });
    }
    if (Boolean(original_payment_id) === Boolean(booking_id)) {
      return res.status(400).json({ success: false, message: 'Refund must reference exactly one booking or payment.' });
    }

    const normalizedAmount = Math.round(amount * 100) / 100;
    if (normalizedAmount <= 0) {
      return res.status(400).json({ success: false, message: 'Refund amount must be at least one cent.' });
    }
    let recipientId = recipient_id;
    let originalPayment = null;
    if (booking_id) {
      const booking = await Booking.findOne({ _id: booking_id, trip_id: tripId, status: { $ne: 'cancelled' } });
      if (!booking) return res.status(404).json({ success: false, message: 'Booking not found in this trip.' });
      const existing = await Refund.aggregate([
        { $match: { trip_id: booking.trip_id, booking_id: booking._id, refund_status: 'completed' } },
        { $group: { _id: null, total: { $sum: '$refund_amount' } } }
      ]);
      if ((existing[0]?.total || 0) + normalizedAmount > Math.min(Number(booking.total_cost), Number(booking.amount_paid) || 0) + 0.001) {
        return res.status(400).json({ success: false, message: 'Total refunds cannot exceed the amount paid for this booking.' });
      }
      recipientId = recipientId || booking.paid_by;
      if (!recipientId) return res.status(400).json({ success: false, message: 'Select the participant who received the booking refund.' });
    } else {
      const payment = await Payment.findOne({ _id: original_payment_id, trip_id: tripId, status: 'completed' });
      if (!payment) return res.status(404).json({ success: false, message: 'Completed payment not found in this trip.' });
      originalPayment = payment;
      const existing = await Refund.aggregate([
        { $match: { trip_id: payment.trip_id, original_payment_id: payment._id, refund_status: 'completed' } },
        { $group: { _id: null, total: { $sum: '$refund_amount' } } }
      ]);
      if ((existing[0]?.total || 0) + normalizedAmount > Number(payment.amount) + 0.001) {
        return res.status(400).json({ success: false, message: 'Total refunds cannot exceed the original payment.' });
      }
      recipientId = recipientId || payment.payer_id;
      if (String(recipientId) !== String(payment.payer_id)) {
        return res.status(400).json({ success: false, message: 'A payment refund must be returned to the original payer.' });
      }
    }

    if (!(await Participant.exists({ _id: recipientId, trip_id: tripId }))) {
      return res.status(400).json({ success: false, message: 'Refund recipient must belong to this trip.' });
    }

    const refund = new Refund({
      trip_id: tripId,
      original_payment_id: original_payment_id || null,
      booking_id: booking_id || null,
      refund_reason,
      refund_amount: normalizedAmount,
      refund_method: refund_method || 'venmo',
      initiated_by: recipientId,
      refund_status: 'completed',
      refund_date_processed: new Date()
    });

    await refund.save();
    await recalculateParticipantBalances(tripId);

    if (originalPayment) {
      const settlement = await Settlement.findOne({ tripId, 'transactions_required.payment_id': originalPayment._id });
      if (settlement) {
        const transaction = settlement.transactions_required.find(item => String(item.payment_id) === String(originalPayment._id));
        if (transaction) {
          transaction.status = 'PENDING';
          transaction.payment_id = undefined;
          settlement.status = 'IN_PROGRESS';
          await settlement.save();
          const trip = await Trip.findById(tripId);
          if (trip) {
            trip.status = 'settlement_in_progress';
            await trip.save();
          }
        }
      }
    }

    await AuditLog.create({
      tripId,
      action: 'REFUND_ISSUED',
      actorId: req.user.userId,
      actorName: req.user.name,
      target: { type: 'REFUND', id: refund._id.toString() },
      reason: `Issued refund of ${normalizedAmount.toFixed(2)} (${refund_reason})`
    });

    res.status(201).json({ success: true, refund });
  } catch (err) {
    console.error('Refund error:', err);
    res.status(500).json({ success: false, message: 'Server error issuing refund.' });
  }
});

// GET /api/v1/trips/:tripId/refunds - List refunds
router.get('/', auth, async (req, res) => {
  try {
    const { tripId } = req.params;
    const refunds = await Refund.find({ trip_id: tripId }).populate('initiated_by booking_id');
    res.json({ success: true, refunds });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error fetching refunds.' });
  }
});

module.exports = router;
