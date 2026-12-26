const cache = new Map();
const inFlight = new Map();
const TTL = 30 * 60 * 1000;
const { photoScore, rankPhotos } = require('./photoRanking');
const { measureImageQuality } = require('./imageQuality');
const { commonsLocationMatches, countryName, normalizeText } = require('./photoLocation');
const { imageFingerprint, nearDuplicate, similarDescriptions } = require('./photoSimilarity');

const titleKey = title => String(title || '').replace(/_/g, ' ').toLowerCase();
const categoryPriority = title => {
  if (/\b(by user|unidentified|maps|flags|logos|people|events|festivals|flora|fauna)\b/i.test(title)) return -1;
  if (/^Category:Featured pictures/i.test(title)) return 8;
  if (/^Category:Quality images/i.test(title)) return 5;
  if (/^Category:Valued images/i.test(title)) return 3;
  if (/^Category:(Nature|Geography|Beaches|Coasts|Mountains|Landscapes|Lakes|Rivers|Waterfalls|Forests|Forts|Castles|National parks|Viewpoints|Tourist attractions)\b/i.test(title)) return 1;
  return -1;
};

async function inBatches(items, size, fn) {
  const results = [];
  for (let index = 0; index < items.length; index += size) {
    const batch = await Promise.allSettled(items.slice(index, index + size).map(fn));
    results.push(...batch.filter(result => result.status === 'fulfilled').map(result => result.value));
  }
  return results;
}

const plainText = (value) => String(value || '').replace(/<[^>]*>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/\s+/g, ' ').trim();

function permittedLicense(metadata) {
  const name = plainText(metadata?.LicenseShortName?.value);
  if (/^CC BY(?:-SA)? \d+(?:\.\d+)?$/i.test(name) || /^(CC0(?: 1\.0)?|Public domain)$/i.test(name)) {
    return name;
  }
  return null;
}

function licenseLink(name) {
  const match = name.match(/^CC (BY(?:-SA)?) (\d+(?:\.\d+)?)$/i);
  if (match) return `https://creativecommons.org/licenses/${match[1].toLowerCase()}/${match[2]}/`;
  if (/^CC0/i.test(name)) return 'https://creativecommons.org/publicdomain/zero/1.0/';
  return null;
}

async function getCommonsPhotos(destination, limit = 3) {
  const place = String(destination || '').trim().replace(/\s+/g, ' ').slice(0, 160);
  if (!place || limit < 1) return [];
  const key = place.toLowerCase();
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.photos.slice(0, limit);

  if (!inFlight.has(key)) {
    const task = buildCommonsPhotos(place, key).finally(() => inFlight.delete(key));
    inFlight.set(key, task);
  }
  return (await inFlight.get(key)).slice(0, limit);
}

async function buildCommonsPhotos(place, key) {

  const request = async (host, params) => {
    const response = await fetch(`https://${host}/w/api.php?${new URLSearchParams(params)}`, {
      headers: { 'User-Agent': 'TripLedger/1.0 (https://nexustrip.vercel.app)' },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error(`Wikimedia request failed (${response.status})`);
    const result = await response.json();
    if (result.error) throw new Error(`Wikimedia: ${result.error.code}`);
    return result;
  };
  const title = place.split(',')[0].trim();
  const candidates = new Map();
  const addFile = (file, qualityTier = 0, verifiedCategory = false) => {
    if (!/^File:.*\.(jpe?g|webp)$/i.test(file)) return;
    const name = file.replace(/^File:/i, '');
    const key = titleKey(file);
    const candidate = { id: key, title: name, qualityTier, verifiedCategory };
    if (!photoScore(candidate)) return;
    const previous = candidates.get(key);
    if (previous) {
      candidate.qualityTier = Math.max(previous.qualityTier, qualityTier);
      candidate.verifiedCategory ||= previous.verifiedCategory;
    }
    candidates.set(key, candidate);
  };

  // Category membership avoids relying on Commons full-text search, which can be busy.
  const roots = [...new Set([title, ...(/\b(district|city|state|province)$/i.test(title) ? [] : [`${title} district`])])];
  const getCategory = async (category) => ({
    category,
    members: (await request('commons.wikimedia.org', {
      action: 'query', format: 'json', list: 'categorymembers', cmtitle: category,
      cmtype: 'file|subcat', cmlimit: '200'
    })).query?.categorymembers || []
  });
  const [categories, articles] = await Promise.all([
    inBatches(roots.map(root => `Category:${root}`), 3, getCategory),
    inBatches(['en.wikivoyage.org', 'en.wikipedia.org'], 2, host =>
      request(host, { action: 'query', format: 'json', titles: title, redirects: '1', prop: 'images', imlimit: '100' }))
  ]);
  const visited = new Set(roots.map(root => titleKey(`Category:${root}`)));
  const collect = ({ category, members }) => {
    const tier = categoryPriority(category);
    for (const member of members) if (member.ns === 6) addFile(member.title, Math.max(0, tier), true);
  };
  categories.forEach(collect);
  let children = categories.flatMap(item => item.members.filter(member => member.ns === 14).map(member => member.title));
  for (let depth = 0; depth < 2; depth++) {
    children = [...new Set(children)].filter(category => !visited.has(titleKey(category)) && categoryPriority(category) >= 0)
      .sort((a, b) => categoryPriority(b) - categoryPriority(a)).slice(0, depth === 0 ? 10 : 5);
    children.forEach(category => visited.add(titleKey(category)));
    const found = await inBatches(children, 3, getCategory);
    found.forEach(collect);
    children = found.flatMap(item => item.members.filter(member => member.ns === 14).map(member => member.title));
  }

  for (const article of articles) {
    for (const page of Object.values(article.query?.pages || {})) {
      for (const image of page.images || []) {
        addFile(image.title);
      }
    }
  }
  const shortlist = rankPhotos([...candidates.values()], 80);
  const batches = [];
  for (let index = 0; index < shortlist.length; index += 10) {
    batches.push(shortlist.slice(index, index + 10).map(item => `File:${item.title}`));
  }
  const details = await inBatches(batches, 3, batch => request('commons.wikimedia.org', {
    action: 'query', format: 'json', titles: batch.join('|'), redirects: '1',
    prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '900'
  }));
  const pages = details.flatMap(result => Object.values(result.query?.pages || {}));
  const photos = [];
  for (const page of pages) {
    const info = page.imageinfo?.[0];
    const metadata = info?.extmetadata;
    const license = permittedLicense(metadata);
    const author = plainText(metadata?.Artist?.value);
    const description = plainText(metadata?.ImageDescription?.value || page.title?.replace(/^File:/, ''));
    if (!info || !['image/jpeg', 'image/webp'].includes(info.mime) || !license || !author) continue;
    if (!info.thumburl || !info.descriptionurl) continue;
    const candidate = candidates.get(titleKey(page.title));
    if (!commonsLocationMatches(metadata, page.title, place, candidate?.verifiedCategory)) continue;
    const regionTags = String(metadata?.Categories?.value || '').split('|')
      .filter(name => /\b(province|district|county|state|prefecture|governorate|region)\b/i.test(name))
      .map(name => normalizeText(name.replace(/\s+(province|district|county|state|prefecture|governorate|region)$/i, '')));
    photos.push({
      id: `commons-${page.pageid}`, src: info.thumburl, description: description.slice(0, 180),
      title: page.title.replace(/^File:/, ''), width: info.width, height: info.height,
      qualityTier: candidate?.qualityTier || 0, regionTags,
      source: 'Wikimedia Commons', sourceUrl: info.descriptionurl, author, license,
      licenseUrl: licenseLink(license)
    });
  }
  const diversity = { scenicOnly: true, diverseRegions: Boolean(countryName(place)) };
  const visualCandidates = rankPhotos(photos, 18, diversity);
  await inBatches(visualCandidates, 3, async photo => {
    try {
      const response = await fetch(photo.src, {
        headers: { 'User-Agent': 'TripLedger/1.0 (https://nexustrip.vercel.app)' },
        signal: AbortSignal.timeout(8000)
      });
      if (!response.ok || Number(response.headers.get('content-length')) > 3 * 1024 * 1024) return;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length <= 3 * 1024 * 1024) {
        photo.visualScore = measureImageQuality(bytes);
        photo.fingerprint = imageFingerprint(bytes);
      }
    } catch { /* Keep the metadata ranking if a thumbnail cannot be read. */ }
  });
  const ranked = [];
  for (const photo of rankPhotos(visualCandidates, visualCandidates.length, diversity)) {
    if (ranked.some(other => nearDuplicate(photo.fingerprint, other.fingerprint) || similarDescriptions(photo.title, other.title))) continue;
    ranked.push(photo);
    if (ranked.length === 3) break;
  }
  if (cache.size >= 200) cache.delete(cache.keys().next().value);
  cache.set(key, { photos: ranked, expires: Date.now() + TTL });
  return ranked;
}

module.exports = { getCommonsPhotos, permittedLicense };
