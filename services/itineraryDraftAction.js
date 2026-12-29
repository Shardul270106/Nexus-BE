const ItineraryBlock = require('../models/ItineraryBlock');

function previewItineraryAddition(input, trip) {
  const title = String(input.title || '').trim();
  const date = new Date(input.date);
  if (!title || !input.date || Number.isNaN(date.getTime())) throw new Error('A title and valid date are required.');
  const day = date.toISOString().slice(0, 10);
  const start = new Date(trip.start_date).toISOString().slice(0, 10);
  const end = new Date(trip.end_date).toISOString().slice(0, 10);
  if (day < start || day > end) throw new Error('Choose a date within the trip.');
  const category = input.category || 'ACTIVITY';
  if (!['ACCOMMODATION', 'FOOD', 'TRANSPORT', 'ACTIVITY', 'LEISURE', 'OTHER'].includes(category)) {
    throw new Error('Choose a supported itinerary category.');
  }
  const startTime = String(input.startTime || '');
  const endTime = String(input.endTime || '');
  const timePattern = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
  if ((startTime && !timePattern.test(startTime)) || (endTime && !timePattern.test(endTime))) {
    throw new Error('Times must use HH:MM.');
  }
  const cost = input.estimatedCost === null || input.estimatedCost === '' ? null : Number(input.estimatedCost || 0);
  if (cost !== null && (!Number.isFinite(cost) || cost < 0)) throw new Error('Estimated cost must be non-negative.');
  return {
    title, date: day, location: String(input.location || '').trim(),
    category, startTime, endTime, estimatedCost: cost,
    notes: String(input.notes || '').trim(), currency: trip.currency || 'INR'
  };
}

async function executeItineraryAddition(draft, session, trip) {
  const payload = previewItineraryAddition(draft.payload, trip);
  const start = new Date(new Date(trip.start_date).toISOString().slice(0, 10));
  const date = new Date(payload.date);
  const [block] = await ItineraryBlock.create([{
    trip_id: trip._id,
    day_number: Math.round((date - start) / 86400000) + 1,
    date, title: payload.title, location: payload.location, category: payload.category,
    time_slot: payload.startTime ? 'custom' : 'all_day',
    start_time: payload.startTime, end_time: payload.endTime,
    estimated_cost: payload.estimatedCost, currency: payload.currency, notes: payload.notes
  }], { session });
  return { type: 'itinerary', id: String(block._id), title: block.title };
}

module.exports = { previewItineraryAddition, executeItineraryAddition };
