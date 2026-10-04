const express = require('express');
const router = express.Router({ mergeParams: true });
const Booking = require('../models/Booking');
const Trip = require('../models/Trip');
const Participant = require('../models/Participant');
const AuditLog = require('../models/AuditLog');
const auth = require('../middleware/auth');
const { calculateBookingShares, recalculateParticipantBalances } = require('../services/calculationService');

const normalizeMoney = value => Math.round(Number(value) * 100) / 100;

// POST /api/v1/trips/:tripId/bookings - Create booking
router.post('/', auth, async (req, res) => {
  try {
    const { tripId } = req.params;
    const {
      description, location, type, vendor_name, booking_reference, start_date, end_date,
      quantity, total_cost, currency, allocation_model, assigned_participant_ids,
      paid_by, refund_policy, cancellation_deadline, notes, itineraryBlockId, subgroupTag
    } = req.body;

    const trip = await Trip.findById(tripId);
    if (!trip) {
      return res.status(404).json({ success: false, message: 'Trip not found.' });
    }

    if (!description || !location || !location.trim() || total_cost === undefined || !start_date || !end_date) {
      return res.status(400).json({ success: false, message: 'Description, location, total cost, start date, and end date are required.' });
    }
    const numericTotal = normalizeMoney(total_cost);
    if (!Number.isFinite(numericTotal) || numericTotal < 0) {
      return res.status(400).json({ success: false, message: 'Booking total must be a valid non-negative amount.' });
    }
    if (!Number.isFinite(new Date(start_date).getTime()) || !Number.isFinite(new Date(end_date).getTime())) {
      return res.status(400).json({ success: false, message: 'Booking dates must be valid.' });
    }
    const bookingCurrency = currency || trip.currency || 'INR';
    if (bookingCurrency !== (trip.currency || 'INR')) {
      return res.status(400).json({ success: false, message: `Booking currency must match the trip currency (${trip.currency || 'INR'}) so settlement balances can be calculated correctly.` });
    }

    const participants = await Participant.find({ trip_id: tripId, status: { $in: ['active', 'confirmed'] } });

    // Determine target participants
    let targetParticipants = participants;
    if (assigned_participant_ids !== undefined) {
      if (!Array.isArray(assigned_participant_ids) || assigned_participant_ids.length === 0) {
        return res.status(400).json({ success: false, message: 'Booking must be assigned to at least one participant.' });
      }
      if (new Set(assigned_participant_ids.map(String)).size !== assigned_participant_ids.length) {
        return res.status(400).json({ success: false, message: 'A participant cannot be assigned to a booking more than once.' });
      }
      targetParticipants = participants.filter(p => assigned_participant_ids.includes(p._id.toString()));
      if (targetParticipants.length !== assigned_participant_ids.length) {
        return res.status(400).json({ success: false, message: 'One or more assigned participants do not belong to this trip.' });
      }
    }

    if (targetParticipants.length === 0) {
      return res.status(400).json({ success: false, message: 'Booking must be assigned to at least one participant.' });
    }
    if (paid_by && !participants.some(participant => String(participant._id) === String(paid_by))) {
      return res.status(400).json({ success: false, message: 'Booking payer must belong to this trip.' });
    }

    const legacyModelMap = { weighted: 'weighted_nights', occupancy: 'occupancy_based', consumption: 'consumption_only', custom: 'custom_fixed' };
    const modelToUse = allocation_model || legacyModelMap[trip.cost_sharing_model] || trip.cost_sharing_model || 'equal';
    const calculationInput = {
      total_cost: numericTotal,
      start_date: new Date(start_date),
      end_date: new Date(end_date),
      allocation_model: modelToUse,
      assigned_participants: targetParticipants.map(participant => ({ participant_id: participant._id, quantity: 1 }))
    };
    const split = calculateBookingShares(calculationInput, targetParticipants, participants, trip);
    if (!split.valid) return res.status(400).json({ success: false, message: split.error });
    const baseShare = numericTotal / targetParticipants.length;
    const assigned = targetParticipants.map((participant, index) => ({
      participant_id: participant._id,
      share_calculation: {
        model: modelToUse,
        base_share: baseShare,
        participation_weight: 1,
        multiplier: participant.tier_multiplier || 1,
        final_share: split.shares[index]
      },
      amount_owed: split.shares[index],
      quantity: 1
    }));

    const booking = new Booking({
      trip_id: tripId,
      description,
      location: location.trim(),
      type: type || 'other',
      vendor_name: vendor_name || '',
      booking_reference: booking_reference || '',
      start_date: new Date(start_date),
      end_date: new Date(end_date),
      quantity: Number(quantity) > 0 ? Number(quantity) : 1,
      total_cost: numericTotal,
      cost_per_unit: Number(quantity) > 0 ? numericTotal / Number(quantity) : numericTotal,
      currency: bookingCurrency,
      allocation_model: modelToUse,
      assigned_participants: assigned,
      paid_by: paid_by || null,
      paid_date: paid_by ? new Date() : null,
      payment_status: paid_by ? 'paid_in_full' : 'not_paid',
      amount_paid: paid_by ? numericTotal : 0,
      refund_policy: refund_policy || 'full',
      cancellation_deadline: cancellation_deadline ? new Date(cancellation_deadline) : null,
      itineraryBlockId: itineraryBlockId || null,
      subgroupTag: subgroupTag || '',
      notes: notes || '',
      status: 'confirmed'
    });

    await booking.save();

    await recalculateParticipantBalances(tripId);

    await AuditLog.create({
      tripId,
      action: 'BOOKING_CREATED',
      actorId: req.user.userId,
      actorName: req.user.name,
      target: { type: 'BOOKING', id: booking._id.toString() },
      reason: `Created booking "${description}" ($${total_cost})`
    });

    res.status(201).json({ success: true, booking });
  } catch (err) {
    console.error('Create booking error:', err);
    res.status(500).json({ success: false, message: 'Server error creating booking.' });
  }
});

// GET /api/v1/trips/:tripId/bookings - List bookings
router.get('/', auth, async (req, res) => {
  try {
    const { tripId } = req.params;
    const bookings = await Booking.find({ trip_id: tripId, status: { $ne: 'cancelled' } }).populate('assigned_participants.participant_id paid_by');
    res.json({ success: true, bookings });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error fetching bookings.' });
  }
});

// PUT /api/v1/trips/:tripId/bookings/:bid - Update booking
router.put('/:bid', auth, async (req, res) => {
  try {
    const { tripId, bid } = req.params;
    const trip = await Trip.findById(tripId);
    if (!trip) {
      return res.status(404).json({ success: false, message: 'Trip not found.' });
    }
    if (trip.organizer_id.toString() !== req.user.userId) {
      return res.status(403).json({ success: false, message: 'Only the trip host can edit bookings.' });
    }

    const booking = await Booking.findOne({ _id: bid, trip_id: tripId });
    if (!booking) {
      return res.status(404).json({ success: false, message: 'Booking not found.' });
    }

    const {
      description, location, type, vendor_name, booking_reference, start_date, end_date,
      quantity, total_cost, allocation_model, assigned_participant_ids, paid_by, status, notes,
      itineraryBlockId, subgroupTag
    } = req.body;

    if (description) booking.description = description;
    if (location !== undefined && location.trim()) booking.location = location.trim();
    if (type) booking.type = type;
    if (vendor_name !== undefined) booking.vendor_name = vendor_name;
    if (booking_reference !== undefined) booking.booking_reference = booking_reference;
    if (start_date && !Number.isFinite(new Date(start_date).getTime())) {
      return res.status(400).json({ success: false, message: 'Booking start date must be valid.' });
    }
    if (end_date && !Number.isFinite(new Date(end_date).getTime())) {
      return res.status(400).json({ success: false, message: 'Booking end date must be valid.' });
    }
    if (start_date) booking.start_date = new Date(start_date);
    if (end_date) booking.end_date = new Date(end_date);
    if (quantity !== undefined && Number(quantity) > 0) booking.quantity = Number(quantity);
    if (total_cost !== undefined) {
      if (!Number.isFinite(Number(total_cost)) || Number(total_cost) < 0) {
        return res.status(400).json({ success: false, message: 'Booking total must be a valid non-negative amount.' });
      }
      booking.total_cost = normalizeMoney(total_cost);
      if (booking.payment_status === 'paid_in_full') booking.amount_paid = booking.total_cost;
      else if (booking.amount_paid > booking.total_cost) booking.amount_paid = booking.total_cost;
    }
    if (allocation_model) booking.allocation_model = allocation_model;
    if (paid_by !== undefined) {
      if (paid_by && !(await Participant.exists({ _id: paid_by, trip_id: tripId }))) {
        return res.status(400).json({ success: false, message: 'Booking payer must belong to this trip.' });
      }
      booking.paid_by = paid_by || null;
      booking.payment_status = paid_by ? 'paid_in_full' : 'not_paid';
      booking.amount_paid = paid_by ? booking.total_cost : 0;
    }
    if (status) booking.status = status;
    if (itineraryBlockId !== undefined) booking.itineraryBlockId = itineraryBlockId || null;
    if (subgroupTag !== undefined) booking.subgroupTag = subgroupTag || '';
    if (notes !== undefined) booking.notes = notes;

    // Recalculate shares if assigned_participant_ids or cost changed
    if (assigned_participant_ids !== undefined || total_cost !== undefined || allocation_model || start_date || end_date) {
      const trip = await Trip.findById(tripId);
      const allParticipants = await Participant.find({ trip_id: tripId });
      const assignedIds = booking.assigned_participants.map(item => String(item.participant_id));
      let targetParticipants = allParticipants.filter(participant => assignedIds.includes(String(participant._id)));

      if (assigned_participant_ids !== undefined) {
        if (!Array.isArray(assigned_participant_ids) || assigned_participant_ids.length === 0) {
          return res.status(400).json({ success: false, message: 'Booking must be assigned to at least one participant.' });
        }
        if (new Set(assigned_participant_ids.map(String)).size !== assigned_participant_ids.length) {
          return res.status(400).json({ success: false, message: 'A participant cannot be assigned to a booking more than once.' });
        }
        targetParticipants = allParticipants.filter(p => assigned_participant_ids.includes(p._id.toString()));
        if (targetParticipants.length !== assigned_participant_ids.length) {
          return res.status(400).json({ success: false, message: 'One or more assigned participants do not belong to this trip.' });
        }
      }

      const modelToUse = booking.allocation_model || 'equal';
      const numParticipants = targetParticipants.length;
      const baseShare = numParticipants > 0 ? booking.total_cost / numParticipants : 0;
      const calculationInput = {
        total_cost: booking.total_cost,
        start_date: booking.start_date,
        end_date: booking.end_date,
        allocation_model: modelToUse,
        assigned_participants: targetParticipants.map(participant => {
          const previous = booking.assigned_participants.find(item => String(item.participant_id) === String(participant._id));
          return { participant_id: participant._id, quantity: previous?.quantity || 1, amount_owed: previous?.amount_owed };
        })
      };
      const split = calculateBookingShares(calculationInput, targetParticipants, allParticipants, trip);
      if (!split.valid) return res.status(400).json({ success: false, message: split.error });
      booking.assigned_participants = targetParticipants.map((p, idx) => ({
          participant_id: p._id,
          share_calculation: {
            model: modelToUse,
            base_share: baseShare,
            participation_weight: 1,
            multiplier: p.tier_multiplier || 1,
            final_share: split.shares[idx]
          },
          amount_owed: split.shares[idx],
          quantity: calculationInput.assigned_participants[idx].quantity
      }));
    }

    await booking.save();

    await recalculateParticipantBalances(tripId);

    await AuditLog.create({
      tripId,
      action: 'BOOKING_UPDATED',
      actorId: req.user.userId,
      actorName: req.user.name,
      target: { type: 'BOOKING', id: bid },
      reason: `Updated booking "${booking.description}"`
    });

    res.json({ success: true, booking });
  } catch (err) {
    console.error('Update booking error:', err);
    res.status(500).json({ success: false, message: 'Server error updating booking.' });
  }
});

// DELETE /api/v1/trips/:tripId/bookings/:bid - Delete booking
router.delete('/:bid', auth, async (req, res) => {
  try {
    const { tripId, bid } = req.params;

    const trip = await Trip.findById(tripId);
    if (!trip) {
      return res.status(404).json({ success: false, message: 'Trip not found.' });
    }
    if (trip.organizer_id.toString() !== req.user.userId) {
      return res.status(403).json({ success: false, message: 'Only the trip host can delete bookings.' });
    }

    const booking = await Booking.findOne({ _id: bid, trip_id: tripId });
    if (!booking) {
      return res.status(404).json({ success: false, message: 'Booking not found.' });
    }

    await Booking.findByIdAndDelete(bid);
    await recalculateParticipantBalances(tripId);

    await AuditLog.create({
      tripId,
      action: 'BOOKING_DELETED',
      actorId: req.user.userId,
      actorName: req.user.name,
      target: { type: 'BOOKING', id: bid },
      reason: `Deleted booking "${booking.description}" ($${booking.total_cost})`
    });

    res.json({ success: true, message: 'Booking deleted successfully.' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error deleting booking.' });
  }
});

module.exports = router;
