const cache = new Map();
const TTL = 30 * 60 * 1000;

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
  // Article images work even when Commons' full-text search is temporarily busy.
  const articles = await Promise.allSettled(['en.wikivoyage.org', 'en.wikipedia.org'].map(host =>
    request(host, { action: 'query', format: 'json', titles: title, redirects: '1', prop: 'images', imlimit: '100' })
  ));
  const titles = [];
  for (const article of articles) {
    if (article.status !== 'fulfilled') continue;
    for (const page of Object.values(article.value.query?.pages || {})) {
      for (const image of page.images || []) {
        if (!/\.(jpe?g|webp)$/i.test(image.title) || /\b(map|logo|icon|flag|diagram|symbol|locator|coat of arms)\b/i.test(image.title)) continue;
        if (!titles.includes(image.title)) titles.push(image.title);
      }
    }
  }
  const pages = [];
  for (let index = 0; index < Math.min(titles.length, 40); index += 10) {
    const batch = titles.slice(index, index + 10);
    const result = await request('commons.wikimedia.org', {
      action: 'query', format: 'json', titles: batch.join('|'), redirects: '1',
      prop: 'imageinfo', iiprop: 'url|mime|extmetadata', iiurlwidth: '900'
    });
    pages.push(...Object.values(result.query?.pages || {}));
    if (pages.filter(page => permittedLicense(page.imageinfo?.[0]?.extmetadata)).length >= 8) break;
  }
  const photos = [];
  for (const page of pages) {
    const info = page.imageinfo?.[0];
    const metadata = info?.extmetadata;
    const license = permittedLicense(metadata);
    const author = plainText(metadata?.Artist?.value);
    const description = plainText(metadata?.ImageDescription?.value || page.title?.replace(/^File:/, ''));
    if (!info || !['image/jpeg', 'image/webp'].includes(info.mime) || !license || !author) continue;
    if (!info.thumburl || !info.descriptionurl) continue;
    photos.push({
      id: `commons-${page.pageid}`, src: info.thumburl, description: description.slice(0, 180),
      source: 'Wikimedia Commons', sourceUrl: info.descriptionurl, author, license,
      licenseUrl: licenseLink(license)
    });
    if (photos.length === 3) break;
  }
  if (cache.size >= 200) cache.delete(cache.keys().next().value);
  cache.set(key, { photos, expires: Date.now() + TTL });
  return photos.slice(0, limit);
}

module.exports = { getCommonsPhotos, permittedLicense };
