const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeDestination, isRelevantPhoto, getShutterstockPhotos } = require('../services/shutterstockPhotos');
const { permittedLicense } = require('../services/commonsPhotos');
const PhotoCache = require('../models/DestinationPhotoCache');
const PhotoUsage = require('../models/DestinationPhotoUsage');

test('destination matching excludes unrelated and restricted stock results', () => {
  assert.equal(normalizeDestination('  Ratnagiri,   Maharashtra '), 'ratnagiri, maharashtra');
  const photo = { id: '1', description: 'Beach in Ratnagiri, India' };
  assert.equal(isRelevantPhoto(photo, 'Ratnagiri, Maharashtra'), true);
  assert.equal(isRelevantPhoto(photo, 'Goa'), false);
  assert.equal(isRelevantPhoto({ ...photo, is_editorial: true }, 'Ratnagiri'), false);
  assert.equal(isRelevantPhoto({ ...photo, is_ai_generated: true }, 'Ratnagiri'), false);
});

test('Commons fallback accepts only reusable licenses', () => {
  const metadata = name => ({ LicenseShortName: { value: name } });
  assert.equal(permittedLicense(metadata('CC BY-SA 4.0')), 'CC BY-SA 4.0');
  assert.equal(permittedLicense(metadata('CC0')), 'CC0');
  assert.equal(permittedLicense(metadata('CC BY-NC 4.0')), null);
  assert.equal(permittedLicense(metadata('All rights reserved')), null);
});

test('licenses stock photos once and reuses the stored copies', async (t) => {
  const previous = { token: process.env.SHUTTERSTOCK_API_TOKEN, subscription: process.env.SHUTTERSTOCK_SUBSCRIPTION_ID };
  process.env.SHUTTERSTOCK_API_TOKEN = 'test-token';
  process.env.SHUTTERSTOCK_SUBSCRIPTION_ID = 'test-subscription';
  t.after(() => {
    for (const [key, value] of [['SHUTTERSTOCK_API_TOKEN', previous.token], ['SHUTTERSTOCK_SUBSCRIPTION_ID', previous.subscription]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const caches = new Map();
  let reservations = 0;
  let licenses = 0;
  const clone = value => value == null ? value : structuredClone(value);
  t.mock.method(PhotoCache, 'updateOne', async (filter, update) => {
    let entry = caches.get(filter._id);
    if (!entry && update.$setOnInsert) {
      entry = { ...clone(update.$setOnInsert), complete: false, lockUntil: null, nextAttempt: null };
      caches.set(filter._id, entry);
    }
    if (!entry) throw new Error('Missing test cache');
    if (update.$addToSet) entry.attemptedIds.push(update.$addToSet.attemptedIds);
    if (update.$push) entry.images.push(clone(update.$push.images));
    if (update.$set) {
      for (const [key, value] of Object.entries(update.$set)) {
        if (key === 'images.$.data') entry.images.find(image => image.imageId === filter['images.imageId']).data = value;
        else entry[key] = value;
      }
    }
  });
  t.mock.method(PhotoCache, 'findById', async id => clone(caches.get(id)));
  t.mock.method(PhotoCache, 'findOneAndUpdate', async (filter, update) => {
    const entry = caches.get(filter._id);
    Object.assign(entry, update.$set);
    return clone(entry);
  });
  t.mock.method(PhotoUsage, 'updateOne', async () => {});
  t.mock.method(PhotoUsage, 'findOneAndUpdate', async () => ({ reservations: ++reservations }));
  t.mock.method(global, 'fetch', async (url) => {
    if (String(url).includes('/images/search')) return Response.json({ data: [1, 2, 3].map(id => ({ id: String(id), description: 'Ratnagiri beach' })) });
    if (String(url).includes('/images/licenses')) {
      licenses++;
      return Response.json({ data: [{ download: { url: `https://download.shutterstock.com/${licenses}.jpg` } }] });
    }
    return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
  });
  const first = await getShutterstockPhotos('Ratnagiri');
  const second = await getShutterstockPhotos('  Ratnagiri  ');
  assert.equal(first.photos.length, 3);
  assert.deepEqual(second.photos, first.photos);
  assert.equal(licenses, 3);
  assert.equal(reservations, 3);
});
