const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeDestination, isRelevantPhoto, getShutterstockPhotos } = require('../services/shutterstockPhotos');
const { permittedLicense } = require('../services/commonsPhotos');
const { rankPhotos } = require('../services/photoRanking');
const { measureImageQuality } = require('../services/imageQuality');
const { descriptionMatches, commonsLocationMatches } = require('../services/photoLocation');
const { imageFingerprint, nearDuplicate, similarDescriptions } = require('../services/photoSimilarity');
const jpeg = require('jpeg-js');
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

test('country searches require a named local place and reject misleading tags', () => {
  const thaiPlaces = ['Bangkok', 'Phuket', 'Chiang Mai'];
  assert.equal(isRelevantPhoto({ id: '1', description: 'Elephant and acacia at sunset', keywords: ['Thailand'] }, 'Thailand', thaiPlaces), false);
  assert.equal(descriptionMatches('African elephant in savanna, Thailand travel concept', 'Thailand', thaiPlaces), false);
  assert.equal(descriptionMatches('Longtail boats off Phuket, Thailand', 'Thailand', thaiPlaces), true);
  assert.equal(descriptionMatches('Traveler in green fields in Thailand', 'Thailand', thaiPlaces), false);
  assert.equal(descriptionMatches('Beach in Thailand', 'Thailand', []), false);
  assert.equal(commonsLocationMatches({ Categories: { value: 'Gulf of Thailand' } }, 'Gulf of Thailand.jpg', 'Thailand'), false);
  assert.equal(commonsLocationMatches({ Categories: { value: 'Thailand|Phuket' } }, 'Phuket.jpg', 'Thailand'), true);
});

test('near-identical images and descriptions are recognized', () => {
  const width = 160, height = 120, data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    data[i] = x; data[i + 1] = y + 50; data[i + 2] = 100; data[i + 3] = 255;
  }
  const a = imageFingerprint(jpeg.encode({ data, width, height }, 85).data);
  const b = imageFingerprint(jpeg.encode({ data, width, height }, 65).data);
  assert.ok(nearDuplicate(a, b));
  assert.ok(similarDescriptions('Woman taking photograph in green Chiang Mai rice fields', 'Woman standing taking photograph in green Chiang Mai rice fields'));
});

test('Commons fallback accepts only reusable licenses', () => {
  const metadata = name => ({ LicenseShortName: { value: name } });
  assert.equal(permittedLicense(metadata('CC BY-SA 4.0')), 'CC BY-SA 4.0');
  assert.equal(permittedLicense(metadata('CC0')), 'CC0');
  assert.equal(permittedLicense(metadata('CC BY-NC 4.0')), null);
  assert.equal(permittedLicense(metadata('All rights reserved')), null);
});

test('scenic selection favors landscapes and varied views over documents and close-ups', () => {
  const photos = [
    { id: '1', title: 'Manali apples close-up', width: 2000, height: 1300 },
    { id: '2', title: 'Manali mountain valley panorama', width: 2000, height: 1300 },
    { id: '3', title: 'Manali river at golden hour', width: 1600, height: 900 },
    { id: '4', title: 'Manali tourist map', width: 2000, height: 1300 },
    { id: '5', title: 'Manali old town architecture', width: 1600, height: 900 }
  ];
  assert.deepEqual(rankPhotos(photos, 3, { scenicOnly: true }).map(p => p.id), ['2', '3', '5']);
});

test('country collages favor different regions and exclude macro subjects', () => {
  const photos = [
    { id: '1', title: 'Phuket beach panorama', width: 2000, height: 1200, regionTags: ['phuket'] },
    { id: '2', title: 'Phuket coastal landscape', width: 2000, height: 1200, regionTags: ['phuket'] },
    { id: '3', title: 'Bangkok temple skyline', width: 2000, height: 1200, regionTags: ['bangkok'] },
    { id: '4', title: 'Thailand sea snail shell on glass', width: 2000, height: 1200, regionTags: ['rayong'] }
  ];
  const ranked = rankPhotos(photos, 3, { scenicOnly: true, diverseRegions: true });
  assert.deepEqual(ranked.slice(0, 2).map(photo => photo.id), ['1', '3']);
  assert.ok(!ranked.some(photo => photo.id === '4'));
});

test('underexposed thumbnails receive a lower visual score', () => {
  const makeImage = (dark) => {
    const width = 160, height = 120, data = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      data[index] = dark ? 5 : 70 + x % 100;
      data[index + 1] = dark ? 5 : 80 + y % 100;
      data[index + 2] = dark ? 5 : 130;
      data[index + 3] = 255;
    }
    return jpeg.encode({ data, width, height }, 85).data;
  };
  assert.ok(measureImageQuality(makeImage(true)) < measureImageQuality(makeImage(false)));
  assert.equal(measureImageQuality(Buffer.from('not a jpeg')), 0);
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
    if (String(url).includes('/images/search')) return Response.json({ data: [1, 2, 3].map(id => ({ id: String(id), description: 'Ratnagiri beach', aspect: 1.5 })) });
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
