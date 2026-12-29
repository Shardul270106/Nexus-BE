const mongoose = require('mongoose');
const TripPoll = require('../models/TripPoll');
const { closePoll } = require('./tripCoordinationService');
const { isFeatureEnabled } = require('./assistantFeatures');

function startCoordinationWorker() {
  if (!isFeatureEnabled('voting')) return null;
  let running = false;
  const run = async () => {
    if (running || mongoose.connection.readyState !== 1) return;
    running = true;
    try {
      const due = await TripPoll.find({ status: 'open', closesAt: { $lte: new Date() } }).select('_id').limit(100).lean();
      for (const poll of due) {
        try { await closePoll(poll._id); }
        catch { console.warn('[Coordination] Poll closure will be retried:', String(poll._id)); }
      }
    } catch {
      console.warn('[Coordination] Could not process due polls.');
    } finally { running = false; }
  };
  run();
  const timer = setInterval(run, 60000);
  timer.unref();
  return timer;
}

module.exports = { startCoordinationWorker };
