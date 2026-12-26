const PhotoCache = require('../models/DestinationPhotoCache');
const PhotoUsage = require('../models/DestinationPhotoUsage');
const { rankPhotos } = require('./photoRanking');

const MAX_IMAGES = 3;
const MAX_MONTHLY_LICENSES = 500;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MINUTE = 60 * 1000;

const normalizeDestination = (value) => String(value || '').trim().replace(/\s+/g, ' ').slice(0, 160).toLowerCase();

const isRelevantPhoto = (image, destination) => {
  if (!image?.id || image.is_editorial || image.is_adult || image.is_ai_generated) return false;
  const place = normalizeDestination(destination).split(',')[0].trim();
  const keywords = (image.keywords || []).map(item => typeof item === 'string' ? item : item?.keyword || '');
  const text = normalizeDestination([image.description, ...keywords].filter(Boolean).join(' '));
  return Boolean(place && text.includes(place));
};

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

function publicPhotos(cache) {
  const images = (cache?.images || []).filter(image => image.data?.length).map(image => ({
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

  try {
    await PhotoCache.updateOne({ _id: key }, { $setOnInsert: { images: [], attemptedIds: [] } }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  let cache = await PhotoCache.findById(key);
  if (cache.complete || (cache.nextAttempt && cache.nextAttempt > new Date())) {
    return { photos: publicPhotos(cache), status: 'ready' };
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
    return { photos: publicPhotos(await PhotoCache.findById(key)), status: 'generating' };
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
      const candidates = (result.data || []).filter(image => isRelevantPhoto(image, destination))
        .map(image => ({ ...image, title: image.description || '', keywords: image.keywords || [] }));
      for (const image of rankPhotos(candidates, candidates.length, { scenicOnly: true })) {
        if (cache.images.length >= MAX_IMAGES) break;
        if (!isRelevantPhoto(image, destination) || cache.attemptedIds.includes(image.id)) continue;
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
        await PhotoCache.updateOne({ _id: key, 'images.imageId': image.id }, {
          $set: { 'images.$.data': data }, $unset: { 'images.$.downloadUrl': 1 }
        });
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
  return { photos: publicPhotos(await PhotoCache.findById(key)), status: 'ready' };
}

module.exports = { getShutterstockPhotos, normalizeDestination, isRelevantPhoto };
