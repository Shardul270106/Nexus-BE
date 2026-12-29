const Participant = require('../models/Participant');
const Expense = require('../models/Expense');
const Booking = require('../models/Booking');
const Payment = require('../models/Payment');
const Refund = require('../models/Refund');
const Trip = require('../models/Trip');

const toCents = amount => {
  const value = Number(amount);
  return Number.isFinite(value) ? Math.round(value * 100) : 0;
};
const fromCents = cents => cents / 100;

function calculateOverlapNights(arrivalA, departureA, arrivalB, departureB) {
  const start = new Date(Math.max(new Date(arrivalA).getTime(), new Date(arrivalB).getTime()));
  const end = new Date(Math.min(new Date(departureA).getTime(), new Date(departureB).getTime()));
  if (start >= end) return 0;
  return Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
}

function roundAmount(amount, method = 'last_person') {
  if (!Number.isFinite(Number(amount))) return 0;
  return fromCents(toCents(amount));
}

function allocateCents(totalAmount, weights) {
  const totalCents = toCents(totalAmount);
  const safeWeights = weights.map(weight => Math.max(0, Number(weight) || 0));
  const weightTotal = safeWeights.reduce((sum, weight) => sum + weight, 0);
  if (totalCents < 0 || weightTotal <= 0) return safeWeights.map(() => 0);

  const exact = safeWeights.map(weight => (totalCents * weight) / weightTotal);
  const shares = exact.map(Math.floor);
  let remainder = totalCents - shares.reduce((sum, cents) => sum + cents, 0);
  const remainderOrder = exact.map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || b.index - a.index);
  for (let i = 0; remainder > 0; i++, remainder--) shares[remainderOrder[i % remainderOrder.length].index]++;
  return shares.map(fromCents);
}

function calculateBookingShares(booking, targetParticipants, participants, trip) {
  const assignments = booking.assigned_participants || [];
  const model = booking.allocation_model || 'equal';
  let weights;

  switch (model) {
    case 'equal':
    case 'consumption_only':
      weights = targetParticipants.map(() => 1);
      break;
    case 'weighted_nights':
      weights = targetParticipants.map(participant => calculateOverlapNights(
        participant.arrival_date || trip.start_date,
        participant.departure_date || trip.end_date,
        booking.start_date,
        booking.end_date
      ));
      break;
    case 'tiered':
      weights = targetParticipants.map(participant => Math.max(0, Number(participant.tier_multiplier) || 1));
      break;
    case 'weighted_quantity':
    case 'occupancy_based':
      weights = targetParticipants.map(participant => {
        const assignment = assignments.find(item => String(item.participant_id) === String(participant._id));
        return Math.max(0, Number(assignment?.quantity) || 1);
      });
      break;
    case 'custom_fixed': {
      const fixedAmounts = targetParticipants.map(participant => {
        const assignment = assignments.find(item => String(item.participant_id) === String(participant._id));
        return toCents(assignment?.amount_owed);
      });
      if (fixedAmounts.reduce((sum, cents) => sum + cents, 0) !== toCents(booking.total_cost)) {
        return { valid: false, error: 'Custom booking shares must add up exactly to the booking total.' };
      }
      return { valid: true, shares: fixedAmounts.map(fromCents) };
    }
    default:
      return { valid: false, error: `Unsupported booking allocation model: ${model}.` };
  }

  if (!targetParticipants.length) return { valid: false, error: 'Booking must be assigned to at least one participant.' };
  if (weights.every(weight => weight <= 0)) {
    if (model === 'weighted_nights') return { valid: false, error: 'No assigned participants overlap the booking dates.' };
    weights = targetParticipants.map(() => 1);
  }
  return { valid: true, shares: allocateCents(booking.total_cost, weights) };
}

function calculateParticipantShare(booking, participant, participants, trip) {
  const assignedIds = (booking.assigned_participants || []).map(item => String(item.participant_id));
  const targetParticipants = participants.filter(item => assignedIds.includes(String(item._id)));
  if (!assignedIds.includes(String(participant._id)) && booking.allocation_model !== 'equal') {
    return { share: 0, breakdown: 'ERROR: Not assigned', valid: false, errors: [`Participant ${participant.name} is not assigned to booking ${booking.description}`] };
  }
  const result = calculateBookingShares(booking, targetParticipants.length ? targetParticipants : participants, participants, trip);
  if (!result.valid) return { share: 0, breakdown: 'ERROR: Invalid allocation', valid: false, errors: [result.error] };
  const index = targetParticipants.findIndex(item => String(item._id) === String(participant._id));
  const share = result.shares[index < 0 ? 0 : index] || 0;
  return { share, breakdown: `${booking.allocation_model || 'equal'} split of ${booking.total_cost}`, valid: true, errors: [] };
}

function calculateSettlement(trip, participants, expenses = [], payments = []) {
  const settlement = {
    tripId: trip._id,
    settlement_date: new Date().toISOString(),
    balances: [],
    transactions_required: [],
    validation_errors: [],
    is_balanced: true
  };

  let sumNetCents = 0;
  settlement.validation_errors.push(...(participants.calculation_errors || []));

  for (const p of participants) {
    const totalOwed = Number(p.consumption_share ?? p.total_owed) || 0;
    const totalPaid = Number(p.upfront_paid ?? p.total_paid) || 0;
    const netCents = p.balance === undefined || p.balance === null
      ? toCents(totalPaid - totalOwed)
      : toCents(p.balance);
    const netBalance = fromCents(netCents); // positive = owed money, negative = owes money

    settlement.balances.push({
      participant_id: p._id,
      name: p.name,
      total_owed: Math.round(totalOwed * 100) / 100,
      total_paid: Math.round(totalPaid * 100) / 100,
      consumption_share: fromCents(toCents(totalOwed)),
      upfront_paid: fromCents(toCents(totalPaid)),
      net_balance: netBalance
    });

    sumNetCents += netCents;
  }

  // Debtors owe money (net_balance < -0.01)
  const debtors = settlement.balances
    .filter(b => toCents(b.net_balance) < 0)
    .map(b => ({ ...b, remaining: -toCents(b.net_balance) }))
    .sort((a, b) => b.remaining - a.remaining);

  // Creditors are owed money (net_balance > 0.01)
  const creditors = settlement.balances
    .filter(b => toCents(b.net_balance) > 0)
    .map(b => ({ ...b, remaining: toCents(b.net_balance) }))
    .sort((a, b) => b.remaining - a.remaining);

  let dIdx = 0;
  let cIdx = 0;
  while (dIdx < debtors.length && cIdx < creditors.length) {
    const debtor = debtors[dIdx];
    const creditor = creditors[cIdx];
    const transferCents = Math.min(debtor.remaining, creditor.remaining);

    if (transferCents > 0) {
      settlement.transactions_required.push({
        from_participant: debtor.participant_id,
        to_participant: creditor.participant_id,
        amount: fromCents(transferCents),
        reason: `Trip Settlement for ${trip.name}`,
        status: 'PENDING'
      });

      debtor.remaining -= transferCents;
      creditor.remaining -= transferCents;
    }

    if (debtor.remaining === 0) dIdx++;
    if (creditor.remaining === 0) cIdx++;
  }

  if (sumNetCents !== 0) {
    settlement.validation_errors.push(`Unallocated balance difference: ${trip.currency || 'INR'} ${Math.abs(fromCents(sumNetCents)).toFixed(2)} (check unpaid vendor bookings or splits that do not equal their totals).`);
  }

  settlement.is_balanced = settlement.validation_errors.length === 0;
  return settlement;
}

async function recalculateParticipantBalances(tripId, session = null) {
  const participants = await Participant.find({ trip_id: tripId }).session(session);
  const trip = await Trip.findById(tripId).session(session);
  const expenses = await Expense.find({ tripId }).session(session);
  const payments = await Payment.find({ trip_id: tripId, status: 'completed' }).session(session);
  const refunds = await Refund.find({ trip_id: tripId, refund_status: 'completed' }).session(session);
  const bookings = (await Booking.find({ trip_id: tripId }).session(session)).filter(booking =>
    ['confirmed', 'modified', 'completed'].includes(booking.status)
  );

  const eligibleExpenses = expenses.filter(exp =>
    ['POSTED', 'APPROVED'].includes(exp.status) &&
    !['PENDING_APPROVAL', 'REJECTED'].includes(exp.approvalStatus)
  );
  const calculationErrors = [];
  const refundsByBooking = new Map();
  const refundsByPayment = new Map();
  for (const refund of refunds) {
    if (refund.booking_id) {
      const key = String(refund.booking_id);
      refundsByBooking.set(key, [...(refundsByBooking.get(key) || []), refund]);
    } else if (refund.original_payment_id) {
      const key = String(refund.original_payment_id);
      refundsByPayment.set(key, [...(refundsByPayment.get(key) || []), refund]);
    } else {
      calculationErrors.push(`Refund "${refund.refund_reason}" is not linked to a booking or payment.`);
    }
  }

  for (const expense of eligibleExpenses) {
    const splitCents = (expense.participants || []).reduce((sum, part) => sum + toCents(part.share), 0);
    if (splitCents !== toCents(expense.amount)) {
      calculationErrors.push(`Expense "${expense.description}" shares total ${trip?.currency || 'INR'} ${fromCents(splitCents).toFixed(2)} but expense total is ${trip?.currency || 'INR'} ${fromCents(toCents(expense.amount)).toFixed(2)}.`);
    }
    if (trip?.currency && expense.currency && expense.currency !== trip.currency) {
      calculationErrors.push(`Expense "${expense.description}" uses ${expense.currency}; convert it to trip currency ${trip.currency} before settlement.`);
    }
  }
  for (const booking of bookings) {
    const shareCents = (booking.assigned_participants || []).reduce((sum, assigned) => sum + toCents(assigned.amount_owed), 0);
    if (shareCents !== toCents(booking.total_cost)) {
      calculationErrors.push(`Booking "${booking.description}" shares total ${trip?.currency || 'INR'} ${fromCents(shareCents).toFixed(2)} but booking total is ${trip?.currency || 'INR'} ${fromCents(toCents(booking.total_cost)).toFixed(2)}.`);
    }
    if (trip?.currency && booking.currency && booking.currency !== trip.currency) {
      calculationErrors.push(`Booking "${booking.description}" uses ${booking.currency}; convert it to trip currency ${trip.currency} before settlement.`);
    }
  }
  const knownPaymentIds = new Set(payments.map(payment => String(payment._id)));
  for (const paymentId of refundsByPayment.keys()) {
    if (!knownPaymentIds.has(paymentId)) calculationErrors.push('A completed refund references a payment that is not completed in this trip.');
  }
  const bookingsById = new Map(bookings.map(booking => [String(booking._id), booking]));
  for (const [bookingId, bookingRefunds] of refundsByBooking) {
    const booking = bookingsById.get(bookingId);
    if (!booking) {
      calculationErrors.push('A completed refund references a booking that is not active in this trip.');
      continue;
    }
    const refundCents = bookingRefunds.reduce((sum, refund) => sum + toCents(refund.refund_amount), 0);
    if (refundCents > toCents(booking.total_cost)) calculationErrors.push(`Refunds for booking "${booking.description}" exceed its total cost.`);
    for (const refund of bookingRefunds) {
      const recipientId = refund.initiated_by || booking.paid_by;
      if (!recipientId) calculationErrors.push(`Refund for booking "${booking.description}" has no participant recorded as its recipient.`);
      else if (!participants.some(participant => String(participant._id) === String(recipientId))) {
        calculationErrors.push(`Refund for booking "${booking.description}" names a recipient outside this trip.`);
      }
    }
  }
  const paymentsById = new Map(payments.map(payment => [String(payment._id), payment]));
  for (const [paymentId, paymentRefunds] of refundsByPayment) {
    const payment = paymentsById.get(paymentId);
    if (!payment) continue;
    const refundCents = paymentRefunds.reduce((sum, refund) => sum + toCents(refund.refund_amount), 0);
    if (refundCents > toCents(payment.amount)) calculationErrors.push('A completed refund exceeds its original payment amount.');
    for (const refund of paymentRefunds) {
      if (refund.initiated_by && String(refund.initiated_by) !== String(payment.payer_id)) {
        calculationErrors.push('A payment refund recipient must be the original payer.');
      }
    }
  }

  for (const p of participants) {
    let expensesPaid = 0;
    let bookingsPaid = 0;
    let expensesOwed = 0;
    let bookingsOwed = 0;
    let settlementPaid = 0;
    let settlementReceived = 0;

    // From Expenses
    for (const exp of eligibleExpenses) {
      if (exp.payerId && exp.payerId.toString() === p._id.toString()) {
        expensesPaid += toCents(exp.amount);
      }
      for (const part of exp.participants || []) {
        if (part.memberId && part.memberId.toString() === p._id.toString()) expensesOwed += toCents(part.share);
      }
    }

    // From Bookings
    for (const b of bookings) {
      const bookingRefunds = refundsByBooking.get(String(b._id)) || [];
      const bookingRefundCents = bookingRefunds.reduce((sum, refund) => sum + toCents(refund.refund_amount), 0);
      const originalCostCents = toCents(b.total_cost);
      const effectiveCostCents = Math.max(0, originalCostCents - bookingRefundCents);

      if (b.paid_by && b.paid_by.toString() === p._id.toString()) {
        const amountPaid = Number(b.amount_paid);
        const creditedAmount = b.payment_status === 'paid_in_full' && (!Number.isFinite(amountPaid) || amountPaid === 0)
          ? b.total_cost
          : (Number.isFinite(amountPaid) ? amountPaid : 0);
        bookingsPaid += toCents(creditedAmount);
      }

      const assignments = b.assigned_participants || [];
      const assignmentWeights = assignments.map(assigned => Math.max(0, toCents(assigned.amount_owed)));
      const effectiveShares = bookingRefundCents > 0
        ? allocateCents(fromCents(effectiveCostCents), assignmentWeights.some(weight => weight > 0) ? assignmentWeights : assignments.map(() => 1))
        : assignments.map(assigned => fromCents(toCents(assigned.amount_owed)));
      for (let index = 0; index < assignments.length; index++) {
        const assigned = assignments[index];
        if (assigned.participant_id && assigned.participant_id.toString() === p._id.toString()) {
          bookingsOwed += toCents(effectiveShares[index]);
        }
      }

      for (const refund of bookingRefunds) {
        const recipientId = refund.initiated_by || b.paid_by;
        if (recipientId && String(recipientId) === p._id.toString()) {
          bookingsPaid -= toCents(refund.refund_amount);
        }
      }
    }

    // From Direct Settlement Payments
    for (const pym of payments) {
      const paymentRefunds = refundsByPayment.get(String(pym._id)) || [];
      const refundCents = paymentRefunds.reduce((sum, refund) => sum + toCents(refund.refund_amount), 0);
      const paymentCents = toCents(pym.amount);
      const effectivePaymentCents = Math.max(0, paymentCents - refundCents);
      if (pym.payer_id && pym.payer_id.toString() === p._id.toString()) {
        settlementPaid += effectivePaymentCents;
      }
      if (pym.payee_id && pym.payee_id.toString() === p._id.toString()) {
        settlementReceived += effectivePaymentCents;
      }
    }

    const upfrontPaidCents = expensesPaid + bookingsPaid;
    const consumptionShareCents = expensesOwed + bookingsOwed;
    const upfrontPaid = fromCents(upfrontPaidCents);
    const consumptionShare = fromCents(consumptionShareCents);

    p.upfront_paid = upfrontPaid;
    p.consumption_share = consumptionShare;
    p.total_paid = fromCents(upfrontPaidCents + settlementPaid);
    p.total_owed = fromCents(consumptionShareCents + settlementReceived);
    p.balance = fromCents(upfrontPaidCents - consumptionShareCents + settlementPaid - settlementReceived);

    await p.save({ session });
  }

  participants.calculation_errors = calculationErrors;
  return participants;
}

module.exports = {
  calculateOverlapNights,
  roundAmount,
  calculateParticipantShare,
  calculateBookingShares,
  calculateSettlement,
  recalculateParticipantBalances
};
