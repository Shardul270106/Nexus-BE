const Expense = require('../models/Expense');
const Booking = require('../models/Booking');
const ItineraryBlock = require('../models/ItineraryBlock');
const Participant = require('../models/Participant');
const TripDocument = require('../models/TripDocument');
const { createHash } = require('node:crypto');
const { buildExpenseShares } = require('./expenseShares');
const { calculateBookingShares, recalculateParticipantBalances } = require('./calculationService');
const { previewItineraryAddition } = require('./itineraryDraftAction');

function validDate(value) {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

async function prepareExpense(input, trip, session = null) {
  if (!String(input.description || '').trim() || !validDate(input.date)) throw new Error('Description and a valid expense date are required.');
  if (input.amount === null || input.amount === '' || input.amount === undefined || !Number.isFinite(Number(input.amount)) || Number(input.amount) <= 0) {
    throw new Error('Enter the bill total.');
  }
  const currency = input.currency || trip.currency;
  if (currency !== trip.currency) throw new Error('Expense currency must match the trip currency.');
  const people = await Participant.find({ trip_id: trip._id, status: { $in: ['active', 'confirmed'] } }).session(session);
  if (!people.some(person => String(person._id) === String(input.payerId))) throw new Error('Choose the payer.');
  const splitMethod = input.splitMethod || 'EQUAL';
  const amount = Math.round(Number(input.amount) * 100) / 100;
  if (amount <= 0) throw new Error('Enter a bill total of at least 0.01.');
  const shares = buildExpenseShares(input.participants, splitMethod, amount, people);
  if (shares.error) throw new Error(shares.error);
  const categories = ['ACCOMMODATION', 'FOOD', 'TRANSPORT', 'ACTIVITY', 'OTHER'];
  if (!categories.includes(input.category || 'OTHER')) throw new Error('Choose a supported expense category.');
  return {
    description: String(input.description).trim(), merchant: String(input.merchant || '').trim(),
    date: input.date, amount, currency, category: input.category || 'OTHER',
    payerId: input.payerId, splitMethod, participants: input.participants,
    shares: shares.participants
  };
}

function prepareImport(input, trip) {
  if (!Array.isArray(input.items) || !input.items.length || input.items.length > 100) throw new Error('Select between 1 and 100 entries.');
  const items = input.items.map(item => {
    if (!['itinerary', 'booking'].includes(item.kind) || !validDate(item.date)) throw new Error('Every entry needs a type and valid date.');
    const block = previewItineraryAddition(item, trip);
    if (item.estimatedCost === '' || item.estimatedCost === null || item.estimatedCost === undefined) block.estimatedCost = null;
    if (item.kind === 'itinerary') return { ...block, kind: 'itinerary' };
    if (!['accommodation', 'transportation', 'activity', 'meal', 'other'].includes(item.bookingType)) throw new Error('Choose a booking type.');
    if (!validDate(item.endDate) || item.endDate < item.date) throw new Error('Enter a valid booking end date.');
    if (item.cost === null || item.cost === '' || item.cost === undefined || !Number.isFinite(Number(item.cost)) || Number(item.cost) < 0) {
      throw new Error('Enter the booking cost, including zero for a free booking.');
    }
    if (!block.location) throw new Error('Enter the booking location.');
    return {
      ...block, kind: 'booking', bookingType: item.bookingType, endDate: item.endDate,
      cost: Math.round(Number(item.cost) * 100) / 100,
      provider: String(item.provider || '').trim(), reference: String(item.reference || '').trim(),
      bookingStatus: ['draft', 'requested', 'confirmed'].includes(item.bookingStatus) ? item.bookingStatus : 'draft'
    };
  });
  return { documentId: input.documentId, items, participantIds: input.participantIds || [], paidBy: input.paidBy || null };
}

function findImportWarnings(items, blocks, bookings) {
  if (!Array.isArray(items)) return [];
  const warnings = [];
  items.forEach((item, index) => {
    const title = String(item.title || '').trim().toLowerCase();
    const day = String(item.date || '').slice(0, 10);
    const sameDay = blocks.filter(block => new Date(block.date).toISOString().slice(0, 10) === day);
    if (title && sameDay.some(block => String(block.title).trim().toLowerCase() === title)) {
      warnings.push({ index, message: 'An itinerary entry with this title and date already exists.' });
    } else if (item.startTime && sameDay.some(block => block.start_time === item.startTime)) {
      warnings.push({ index, message: 'Another itinerary entry starts at this time.' });
    }
    if (item.reference && bookings.some(booking => booking.booking_reference === item.reference)) {
      warnings.push({ index, message: 'This booking reference already exists.' });
    }
  });
  return warnings;
}

function findExpenseWarnings(expense, existing) {
  const merchant = String(expense.merchant || '').trim().toLowerCase();
  if (!merchant) return [];
  const duplicate = existing.some(item =>
    String(item.merchant || '').trim().toLowerCase() === merchant &&
    !Number.isNaN(new Date(item.date).getTime()) &&
    new Date(item.date).toISOString().slice(0, 10) === expense.date &&
    Math.round(Number(item.amount) * 100) === Math.round(Number(expense.amount) * 100)
  );
  return duplicate ? [{ message: 'An expense with this merchant, date and amount already exists.' }] : [];
}

function importContextVersion(blocks, bookings) {
  const versions = [...blocks, ...bookings].map(item => String(item._id) + ':' + String(item.updatedAt || '')).sort();
  return createHash('sha256').update(versions.join('|')).digest('hex');
}

async function ensureDocumentAvailable(documentId, tripId, kind, session = null) {
  if (!documentId) return null;
  const doc = await TripDocument.findOne({ _id: documentId, tripId, kind }).session(session);
  if (!doc || doc.status === 'imported') throw new Error('This document is missing or has already been imported.');
  return doc;
}

async function executeExpenseDraft(draft, session, trip, actorName) {
  const doc = await ensureDocumentAvailable(draft.payload.documentId, trip._id, 'receipt', session);
  if (draft.shareToGroup && doc && !doc.storageKey) throw new Error('Upload the bill again to share its original file.');
  const data = await prepareExpense(draft.payload, trip, session);
  const [expense] = await Expense.create([{
    tripId: trip._id, payerId: data.payerId, description: data.description, merchant: data.merchant,
    date: new Date(data.date), amount: data.amount, currency: data.currency, category: data.category,
    participants: data.shares, aiParsed: Boolean(doc), status: 'POSTED',
    approvalStatus: trip.settings?.requireHostApproval ? 'PENDING_APPROVAL' : 'APPROVED'
  }], { session });
  await recalculateParticipantBalances(trip._id, session);
  if (doc) {
    doc.status = 'imported';
    if (draft.shareToGroup && doc.storageKey) doc.sharedAt = new Date();
    doc.confirmedData = data;
    doc.resultRefs = [{ type: 'expense', id: String(expense._id) }];
    doc.importedAt = new Date();
    await doc.save({ session });
  }
  return { type: 'expense', id: String(expense._id), description: expense.description };
}

async function executeImportDraft(draft, session, trip) {
  const doc = await ensureDocumentAvailable(draft.payload.documentId, trip._id, 'itinerary', session);
  if (!doc) throw new Error('An itinerary document is required.');
  if (draft.shareToGroup && !doc.storageKey) throw new Error('Upload the itinerary again to share its original file.');
  const data = prepareImport(draft.payload, trip);
  const people = await Participant.find({ trip_id: trip._id, status: { $in: ['active', 'confirmed'] } }).session(session);
  const selected = people.filter(p => data.participantIds.map(String).includes(String(p._id)));
  if (data.items.some(item => item.kind === 'booking') &&
      (!selected.length || selected.length !== new Set(data.participantIds.map(String)).size)) {
    throw new Error('Choose valid booking participants.');
  }
  if (data.paidBy && !people.some(person => String(person._id) === String(data.paidBy))) throw new Error('Choose a valid booking payer.');
  const results = [];
  const start = new Date(new Date(trip.start_date).toISOString().slice(0, 10));
  for (const item of data.items) {
    const date = new Date(item.date);
    const [block] = await ItineraryBlock.create([{
      trip_id: trip._id, day_number: Math.round((date - start) / 86400000) + 1,
      date, title: item.title, location: item.location, category: item.category,
      time_slot: item.startTime ? 'custom' : 'all_day', start_time: item.startTime,
      end_time: item.endTime, estimated_cost: item.estimatedCost, currency: item.currency, notes: item.notes
    }], { session });
    results.push({ type: 'itinerary', id: String(block._id) });
    if (item.kind === 'booking') {
      const assignments = selected.map(person => ({ participant_id: person._id, quantity: 1 }));
      const split = calculateBookingShares({
        total_cost: item.cost, start_date: date, end_date: new Date(item.endDate),
        allocation_model: 'equal', assigned_participants: assignments
      }, selected, people, trip);
      if (!split.valid) throw new Error(split.error);
      const [booking] = await Booking.create([{
        trip_id: trip._id, type: item.bookingType, description: item.title, location: item.location,
        vendor_name: item.provider, booking_reference: item.reference,
        start_date: date, end_date: new Date(item.endDate), total_cost: item.cost,
        currency: item.currency, allocation_model: 'equal', status: item.bookingStatus,
        paid_by: data.paidBy || null, amount_paid: data.paidBy ? item.cost : 0,
        payment_status: data.paidBy ? 'paid_in_full' : 'not_paid',
        assigned_participants: assignments.map((assignment, index) => ({
          ...assignment, amount_owed: split.shares[index],
          share_calculation: { model: 'equal', final_share: split.shares[index] }
        })),
        itineraryBlockId: block._id
      }], { session });
      results.push({ type: 'booking', id: String(booking._id) });
    }
  }
  doc.status = 'imported';
  if (draft.shareToGroup && doc.storageKey) doc.sharedAt = new Date();
  doc.confirmedData = data;
  doc.resultRefs = results;
  doc.importedAt = new Date();
  await doc.save({ session });
  await recalculateParticipantBalances(trip._id, session);
  return results;
}

module.exports = { validDate, prepareExpense, prepareImport, findImportWarnings, findExpenseWarnings, importContextVersion, ensureDocumentAvailable, executeExpenseDraft, executeImportDraft };
