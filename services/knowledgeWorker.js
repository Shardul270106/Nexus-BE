const mongoose = require('mongoose');
const Trip = require('../models/Trip');
const Participant = require('../models/Participant');
const Booking = require('../models/Booking');
const Expense = require('../models/Expense');
const ItineraryBlock = require('../models/ItineraryBlock');
const { buildKnowledge, syncKnowledge } = require('./tripKnowledgeService');
const { isFeatureEnabled } = require('./assistantFeatures');
const { processNextEvent } = require('./outboxService');

async function indexTrip(trip) {
  const [participants, bookings, expenses, itineraryBlocks] = await Promise.all([
    Participant.find({ trip_id: trip._id }).lean(),
    Booking.find({ trip_id: trip._id, status: { $ne: 'cancelled' } }).lean(),
    Expense.find({ tripId: trip._id, status: { $ne: 'DELETED' } }).lean(),
    ItineraryBlock.find({ trip_id: trip._id }).lean()
  ]);
  await syncKnowledge(trip._id, buildKnowledge({ trip, participants, bookings, expenses, itineraryBlocks }));
}

function startKnowledgeWorker() {
  if (!isFeatureEnabled('indexing')) return null;
  let running = false;
  const run = async () => {
    if (running || mongoose.connection.readyState !== 1) return;
    running = true;
    try {
      for (let i = 0; i < 50; i++) {
        const processed = await processNextEvent(async event => {
          const trip = await Trip.findById(event.tripId).lean();
          if (trip) await indexTrip(trip);
        }, ['assistant.action.executed']);
        if (!processed) break;
      }
      for await (const trip of Trip.find({}).lean().cursor()) {
        await indexTrip(trip);
      }
    } catch (error) {
      console.warn('[KnowledgeWorker] Index reconciliation failed.');
    } finally {
      running = false;
    }
  };
  run();
  const timer = setInterval(run, 60000);
  timer.unref();
  return timer;
}

module.exports = { indexTrip, startKnowledgeWorker };
