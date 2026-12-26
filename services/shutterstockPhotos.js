const PhotoCache = require('../models/DestinationPhotoCache');
const PhotoUsage = require('../models/DestinationPhotoUsage');
const { rankPhotos } = require('./photoRanking');
const { descriptionMatches, getCountryPlaces, containsPlace, normalizeText } = require('./photoLocation');
const { imageFingerprint, nearDuplicate, similarDescriptions } = require('./photoSimilarity');

const MAX_IMAGES = 3;
const MAX_MONTHLY_LICENSES = 500;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MINUTE = 60 * 1000;

const normalizeDestination = (value) => String(value || '').trim().replace(/\s+/g, ' ').slice(0, 160).toLowerCase();

const isRelevantPhoto = (image, destination, countryPlaces = null) => {
  if (!image?.id || image.is_editorial || image.is_adult || image.is_ai_generated) return false;
  return descriptionMatches(image.description, destination, countryPlaces);
};

function uniqueCachedImages(images, destination, countryPlaces) {
  const selected = [];
  for (const image of images || []) {
    if (!isRelevantPhoto({ id: image.imageId, description: image.description }, destination, countryPlaces)) continue;
    const fingerprint = image.data?.length ? imageFingerprint(image.data) : null;
    if (selected.some(item => nearDuplicate(fingerprint, item.fingerprint) || similarDescriptions(image.description, item.image.description))) continue;
    selected.push({ image, fingerprint });
  }
  return selected;
}

async function shutterstockRequest(path, options = {}) {
  const response = await fetch(`https://api.shutterstock.com${path}`, {
    ...options,
    headers: {
      'User-Agent': 'TripLedger',
      Authorization: `Bearer ${process.env.SHUTTERSTOCK_API_TOKEN}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {})
    },
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`Shutterstock request failed (${response.status})`);
  return response.json();
}

async function reserveLicense() {
  const month = new Date().toISOString().slice(0, 7);
  await PhotoUsage.updateOne({ _id: month }, { $setOnInsert: { reservations: 0 } }, { upsert: true });
  const reservation = await PhotoUsage.findOneAndUpdate(
    { _id: month, reservations: { $lt: MAX_MONTHLY_LICENSES } },
    { $inc: { reservations: 1 } }
  );
  return Boolean(reservation);
}

async function downloadImage(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !/(^|\.)shutterstock\.com$/i.test(parsed.hostname)) {
    throw new Error('Unexpected Shutterstock download location');
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok || !response.body) throw new Error('Image download failed');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_IMAGE_BYTES) throw new Error('Image exceeds cache size limit');
    chunks.push(Buffer.from(chunk));
  }
  const data = Buffer.concat(chunks);
  if (data[0] !== 0xff || data[1] !== 0xd8) throw new Error('Expected JPEG image');
  return data;
}

function publicPhotos(cache, destination, countryPlaces) {
  const images = uniqueCachedImages(cache?.images, destination, countryPlaces).map(item => item.image).filter(image => image.data?.length).map(image => ({
    id: image.imageId, title: image.description, description: image.description, aspect: image.aspect, image
  }));
  return rankPhotos(images).map(({ image }) => ({
    id: image.imageId,
    src: `data:image/jpeg;base64,${Buffer.from(image.data).toString('base64')}`,
    description: image.description || '',
    source: 'Shutterstock',
    sourceUrl: `https://www.shutterstock.com/catalog?searchterm=${encodeURIComponent(image.imageId)}`
  }));
}

async function getShutterstockPhotos(destination) {
  const key = normalizeDestination(destination);
  if (!key || !process.env.SHUTTERSTOCK_API_TOKEN || !process.env.SHUTTERSTOCK_SUBSCRIPTION_ID) {
    return { photos: [], status: 'unconfigured' };
  }
  const countryPlaces = await getCountryPlaces(destination);

  try {
    await PhotoCache.updateOne({ _id: key }, { $setOnInsert: { images: [], attemptedIds: [] } }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  let cache = await PhotoCache.findById(key);
  if (cache.locationPolicyVersion !== 2) {
    const images = uniqueCachedImages(cache.images, destination, countryPlaces).map(({ image }) => image.toObject ? image.toObject() : image);
    await PhotoCache.updateOne({ _id: key, locationPolicyVersion: { $ne: 2 } }, {
      $set: { images, complete: images.length >= MAX_IMAGES, nextAttempt: null, locationPolicyVersion: 2 }
    });
    cache = await PhotoCache.findById(key);
  }
  if (cache.complete || (cache.nextAttempt && cache.nextAttempt > new Date())) {
    return { photos: publicPhotos(cache, destination, countryPlaces), status: 'ready' };
  }

  const now = new Date();
  cache = await PhotoCache.findOneAndUpdate({
    _id: key,
    complete: false,
    $and: [
      { $or: [{ lockUntil: null }, { lockUntil: { $lte: now } }] },
      { $or: [{ nextAttempt: null }, { nextAttempt: { $lte: now } }] }
    ]
  }, { $set: { lockUntil: new Date(now.getTime() + 3 * MINUTE) } }, { new: true });

  if (!cache) {
    return { photos: publicPhotos(await PhotoCache.findById(key), destination, countryPlaces), status: 'generating' };
  }

  let retryDelay = 24 * 60 * MINUTE;
  let complete = false;
  try {
    // Finish any previously licensed downloads before requesting more licenses.
    for (const image of cache.images) {
      if (image.data?.length || !image.downloadUrl) continue;
      const data = await downloadImage(image.downloadUrl);
      await PhotoCache.updateOne({ _id: key, 'images.imageId': image.imageId }, {
        $set: { 'images.$.data': data }, $unset: { 'images.$.downloadUrl': 1 }
      });
    }

    if (cache.images.length < MAX_IMAGES) {
      const query = new URLSearchParams({
        query: destination.trim(), image_type: 'photo', orientation: 'horizontal',
        per_page: '50', view: 'full', safe: 'true', sort: 'relevance'
      });
      const result = await shutterstockRequest(`/v2/images/search?${query}`);
      const candidates = (result.data || []).filter(image => isRelevantPhoto(image, destination, countryPlaces))
        .map(image => ({ ...image, title: image.description || '', keywords: image.keywords || [],
          regionTags: (countryPlaces || []).filter(name => containsPlace(image.description, name)).map(normalizeText) }));
      const ranked = rankPhotos(candidates, 15, { scenicOnly: true, diverseRegions: Boolean(countryPlaces) });
      // Compare search thumbnails before spending a license on a near-duplicate.
      for (let index = 0; index < ranked.length; index += 4) {
        await Promise.all(ranked.slice(index, index + 4).map(async image => {
          const url = image.assets?.large_thumb?.url || image.assets?.small_thumb?.url;
          if (!url) return;
          try {
            const response = await fetch(url, { signal: AbortSignal.timeout(6000) });
            if (response.ok) image.fingerprint = imageFingerprint(Buffer.from(await response.arrayBuffer()));
          } catch { /* Description matching remains available. */ }
        }));
      }
      const selected = uniqueCachedImages(cache.images, destination, countryPlaces).map(({ image, fingerprint }) => ({ description: image.description, fingerprint }));
      for (const image of ranked) {
        if (cache.images.length >= MAX_IMAGES) break;
        if (!isRelevantPhoto(image, destination, countryPlaces) || cache.attemptedIds.includes(image.id)) continue;
        if (selected.some(item => nearDuplicate(image.fingerprint, item.fingerprint) || similarDescriptions(image.description, item.description))) continue;
        if (!await reserveLicense()) break;

        // Record the attempt first so a page reload cannot license the same image again.
        await PhotoCache.updateOne({ _id: key }, { $addToSet: { attemptedIds: image.id } });
        cache.attemptedIds.push(image.id);
        const licensed = await shutterstockRequest('/v2/images/licenses', {
          method: 'POST',
          body: JSON.stringify({ images: [{
            image_id: image.id, subscription_id: process.env.SHUTTERSTOCK_SUBSCRIPTION_ID,
            size: 'medium', format: 'jpg'
          }] })
        });
        const downloadUrl = licensed.data?.[0]?.download?.url;
        if (!downloadUrl) throw new Error('Shutterstock did not return a licensed download');
        const entry = { imageId: image.id, downloadUrl, description: String(image.description || destination).slice(0, 300), aspect: image.aspect };
        await PhotoCache.updateOne({ _id: key }, { $push: { images: entry } });
        cache.images.push(entry);
        const data = await downloadImage(downloadUrl);
        const fingerprint = imageFingerprint(data);
        if (selected.some(item => nearDuplicate(fingerprint, item.fingerprint))) {
          await PhotoCache.updateOne({ _id: key }, { $pull: { images: { imageId: image.id } } });
          cache.images.pop();
          continue;
        }
        await PhotoCache.updateOne({ _id: key, 'images.imageId': image.id }, {
          $set: { 'images.$.data': data }, $unset: { 'images.$.downloadUrl': 1 }
        });
        selected.push({ description: entry.description, fingerprint });
      }
    }
    complete = cache.images.length >= MAX_IMAGES;
  } catch (error) {
    retryDelay = 5 * MINUTE;
    console.warn('[Destination photos]', error.message);
  } finally {
    await PhotoCache.updateOne({ _id: key }, {
      $set: { lockUntil: null, complete, nextAttempt: complete ? null : new Date(Date.now() + retryDelay) }
    });
  }
  return { photos: publicPhotos(await PhotoCache.findById(key), destination, countryPlaces), status: 'ready' };
}

module.exports = { getShutterstockPhotos, normalizeDestination, isRelevantPhoto };
