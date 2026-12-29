const { createHash } = require('node:crypto');
const KnowledgeChunk = require('../models/KnowledgeChunk');

const DIMENSIONS = 256;
const stopWords = new Set(['the', 'and', 'for', 'what', 'when', 'where', 'who', 'our', 'are', 'is', 'a', 'to', 'of', 'in', 'on', 'my', 'me', 'how', 'do', 'we', 'it', 'this']);
const aliases = {
  flights: 'flight', planes: 'flight', plane: 'flight', trains: 'train',
  buses: 'bus', hotels: 'hotel', expenses: 'expense', bookings: 'booking',
  activities: 'activity', itinerary: 'itinerary', packing: 'pack',
  balances: 'balance', owes: 'balance', owed: 'balance', payments: 'payment'
};

function tokens(value) {
  return String(value || '').toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu)
    ?.filter(word => !stopWords.has(word)).map(word => aliases[word] || word) || [];
}

// Local feature hashing provides a lightweight lexical similarity baseline.
// A semantic embedding provider can replace this function later.
function vectorize(text) {
  const vector = Array(DIMENSIONS).fill(0);
  for (const word of tokens(text)) {
    let hash = 2166136261;
    for (const char of word) hash = Math.imul(hash ^ char.codePointAt(0), 16777619) >>> 0;
    vector[hash % DIMENSIONS]++;
  }
  const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return length ? vector.map(value => value / length) : vector;
}

function dateText(value) {
  if (!value) return 'date unspecified';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'date unspecified' : date.toISOString().slice(0, 10);
}

function buildKnowledge({ trip, itineraryBlocks = [], bookings = [], expenses = [], participants = [] }) {
  const records = [];
  const add = (sourceType, id, text) => {
    if (!id) return;
    const contentHash = createHash('sha256').update(text).digest('hex');
    records.push({ sourceType, sourceId: String(id), text, contentHash, vector: vectorize(text) });
  };
  add('trip', trip._id, `Trip ${trip.name}. Destination ${trip.destination || 'unspecified'}. Dates ${dateText(trip.start_date)} to ${dateText(trip.end_date)}. Budget ${trip.budget || 0} ${trip.currency || ''}. ${trip.description || ''}`);
  for (const item of itineraryBlocks) {
    add('itinerary', item._id, `Itinerary day ${item.day_number}: ${item.title}. ${dateText(item.date)} ${item.start_time || ''} ${item.end_time || ''}. Location ${item.location || 'unspecified'}. Category ${item.category}. ${item.notes || ''}`);
  }
  for (const item of bookings) {
    add('booking', item._id, `Booking ${item.description}. Type ${item.type}. Provider ${item.vendor_name || 'unspecified'}. Location ${item.location}. Dates ${dateText(item.start_date)} to ${dateText(item.end_date)}. Status ${item.status}. Cost ${item.total_cost} ${item.currency}.`);
  }
  for (const item of expenses) {
    const payer = item.payerId?.name || participants.find(person => String(person._id) === String(item.payerId))?.name || 'unspecified';
    add('expense', item._id, `Expense ${item.description}. Merchant ${item.merchant || 'unspecified'}. ${item.amount} ${item.currency}. Category ${item.category}. Date ${dateText(item.date)}. Paid by ${payer}.`);
  }
  for (const item of participants) {
    if (['active', 'confirmed'].includes(item.status)) {
      add('participant', item._id, `Participant ${item.name}. Balance ${item.balance} ${trip.currency || ''}. Positive means owed money, negative means owes money.`);
    }
  }
  return records;
}

function retrieveKnowledge(question, records, limit = 6) {
  const query = vectorize(question);
  const queryTokens = new Set(tokens(question));
  return records.filter(record => tokens(record.text).some(token => queryTokens.has(token))).map(record => ({
    ...record,
    score: record.vector.reduce((sum, value, index) => sum + value * (query[index] || 0), 0)
  })).filter(record => record.score > 0)
    .sort((a, b) => b.score - a.score).slice(0, limit);
}

async function syncKnowledge(tripId, records) {
  const existing = await KnowledgeChunk.find({ tripId }).select('sourceType sourceId contentHash').lean();
  const hashes = new Map(existing.map(record => [record.sourceType + ':' + record.sourceId, record.contentHash]));
  const changed = records.filter(record => hashes.get(record.sourceType + ':' + record.sourceId) !== record.contentHash);
  if (changed.length) {
    await KnowledgeChunk.bulkWrite(changed.map(record => ({
      updateOne: {
        filter: { tripId, sourceType: record.sourceType, sourceId: record.sourceId },
        update: { $set: record },
        upsert: true
      }
    })));
  }
  const keys = new Set(records.map(record => record.sourceType + ':' + record.sourceId));
  const removed = existing.filter(record => !keys.has(record.sourceType + ':' + record.sourceId));
  if (removed.length) await KnowledgeChunk.deleteMany({ tripId, _id: { $in: removed.map(record => record._id) } });
}

module.exports = { buildKnowledge, retrieveKnowledge, vectorize, syncKnowledge };
