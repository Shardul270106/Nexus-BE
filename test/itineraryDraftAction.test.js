const test = require('node:test');
const assert = require('node:assert/strict');
const { previewItineraryAddition, executeItineraryAddition } = require('../services/itineraryDraftAction');
const ItineraryBlock = require('../models/ItineraryBlock');

const trip = { _id: 'trip', start_date: '2026-07-20', end_date: '2026-07-22', currency: 'INR' };

test('previews an activity with a valid trip date and time', () => {
  const preview = previewItineraryAddition({ title: 'Museum', date: '2026-07-21', startTime: '10:30' }, trip);
  assert.equal(preview.title, 'Museum');
  assert.equal(preview.startTime, '10:30');
  assert.equal(preview.currency, 'INR');
  assert.throws(() => previewItineraryAddition({ title: 'Museum', date: '2026-07-23' }, trip), /within the trip/);
  assert.throws(() => previewItineraryAddition({ title: 'Museum', date: '2026-07-21', startTime: '25:00' }, trip), /HH:MM/);
});

test('creates the approved itinerary block in the supplied session', async t => {
  const session = {};
  t.mock.method(ItineraryBlock, 'create', async (items, options) => {
    assert.equal(options.session, session);
    assert.equal(items[0].day_number, 2);
    return [{ _id: 'block', title: items[0].title }];
  });
  const result = await executeItineraryAddition({ payload: { title: 'Museum', date: '2026-07-21' } }, session, trip);
  assert.deepEqual(result, { type: 'itinerary', id: 'block', title: 'Museum' });
});
