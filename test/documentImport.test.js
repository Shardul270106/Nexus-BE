const test = require('node:test');
const assert = require('node:assert/strict');
const { documentHash, printedDate, printedCurrency, fallbackItinerary } = require('../services/documentExtractionService');
const { validDate, prepareImport, findImportWarnings, importContextVersion, prepareExpense } = require('../services/documentDraftActions');
const Participant = require('../models/Participant');

const trip = { _id: 'trip', start_date: '2026-07-20', end_date: '2026-07-24', currency: 'INR' };

test('extracts only unambiguous printed dates and currencies', () => {
  assert.equal(printedDate('Date 2026-07-21'), '2026-07-21');
  assert.equal(printedDate('Date 21/07/2026'), '2026-07-21');
  assert.equal(printedDate('Date 21 July 2026'), '2026-07-21');
  assert.equal(printedDate('Date 07/08/2026'), '');
  assert.equal(printedDate('Date 2026-02-30'), '');
  assert.equal(printedCurrency('Total INR 1200'), 'INR');
  assert.equal(printedCurrency('Total $20'), '');
  assert.equal(printedCurrency('Total EUR 20'), 'EUR');
  assert.equal(documentHash(Buffer.from('bill')), documentHash(Buffer.from('bill')));
  assert.equal(validDate('2026-02-30'), false);
});

test('local itinerary extraction leaves missing booking fields for review', () => {
  const items = fallbackItinerary('Flight to Goa 2026-07-21\nMuseum 2026-07-22\nNo date');
  assert.equal(items.length, 2);
  assert.equal(items[0].kind, 'booking');
  assert.equal(items[0].cost, null);
  assert.equal(items[0].endDate, '');
  assert.equal(items[1].kind, 'itinerary');
});

test('requires complete booking details before creating an import draft', () => {
  const item = { kind: 'booking', title: 'Hotel', date: '2026-07-21', location: 'Goa', bookingType: 'accommodation', endDate: '2026-07-23', cost: 2500 };
  assert.equal(prepareImport({ documentId: 'doc', items: [item], participantIds: ['p1'] }, trip).items[0].cost, 2500);
  assert.throws(() => prepareImport({ items: [{ ...item, cost: null }] }, trip), /booking cost/);
  assert.throws(() => prepareImport({ items: [{ ...item, endDate: '' }] }, trip), /end date/);
});

test('reports duplicate entries and changes to the import context', () => {
  const blocks = [{ _id: 'i1', title: 'Museum', date: '2026-07-21', updatedAt: 'v1' }];
  const warnings = findImportWarnings([{ title: 'Museum', date: '2026-07-21' }], blocks, []);
  assert.equal(warnings.length, 1);
  assert.notEqual(importContextVersion(blocks, []), importContextVersion([{ ...blocks[0], updatedAt: 'v2' }], []));
});

test('prepares an expense using existing split calculations', async t => {
  const people = [{ _id: 'p1' }, { _id: 'p2' }];
  t.mock.method(Participant, 'find', () => ({ session: async () => people }));
  const result = await prepareExpense({
    description: 'Dinner', date: '2026-07-21', amount: 100.01, currency: 'INR',
    payerId: 'p1', category: 'FOOD', splitMethod: 'EQUAL',
    participants: [{ memberId: 'p1' }, { memberId: 'p2' }]
  }, trip);
  assert.equal(result.shares.reduce((sum, item) => sum + Math.round(item.share * 100), 0), 10001);
  await assert.rejects(prepareExpense({ description: 'Dinner', date: '', amount: 20 }, trip), /valid expense date/);
});
