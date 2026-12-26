const normalizeText = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');

const containsPlace = (text, place) => {
  const haystack = ` ${normalizeText(text)} `;
  const needle = normalizeText(place);
  return Boolean(needle && haystack.includes(` ${needle} `));
};

// Broad geographic labels in descriptions are useful for rejecting obvious mismatches.
const AFRICAN_PLACES = /\b(africa|kenya|tanzania|uganda|rwanda|ethiopia|south africa|namibia|botswana|zimbabwe|zambia|mozambique|madagascar|morocco|egypt|nairobi|cape town|johannesburg|serengeti|maasai mara|sahara)\b/i;
const AFRICAN_SUBJECT = /\b(african|africa|savannah?|acacia|serengeti|maasai|masai)\b/i;
const CONCEPT = /\b(illustration|render(?:ing|ed)?|ai[- ]generated|generative ai|digital art|travel concept|imaginary|fantasy|stock concept)\b/i;
const regionNames = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const countries = new Set();
for (let first = 65; first <= 90; first++) for (let second = 65; second <= 90; second++) {
  const name = regionNames.of(String.fromCharCode(first, second));
  if (name) countries.add(normalizeText(name));
}
const countryAliases = { usa: 'United States', us: 'United States', uk: 'United Kingdom', uae: 'United Arab Emirates' };
const countryName = destination => {
  const place = String(destination || '').split(',')[0].trim();
  return countryAliases[normalizeText(place)] || (countries.has(normalizeText(place)) ? place : null);
};

const countryCache = new Map();
async function getCountryPlaces(destination) {
  const country = countryName(destination);
  if (!country) return null;
  const key = normalizeText(country);
  const cached = countryCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.promise;
  const request = async params => {
    const response = await fetch(`https://www.wikidata.org/w/api.php?${new URLSearchParams({ format: 'json', ...params })}`, {
      headers: { 'User-Agent': 'TripLedger/1.0 (https://nexustrip.vercel.app)' }, signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error('Wikidata unavailable');
    const result = await response.json();
    if (result.error) throw new Error('Wikidata unavailable');
    return result;
  };
  const promise = (async () => {
    const entity = await request({ action: 'wbgetentities', sites: 'enwiki', titles: country, props: 'info' });
    const id = Object.values(entity.entities || {}).find(item => /^Q\d+$/.test(item.id))?.id;
    if (!id) return [];
    const claims = await Promise.all(['P150', 'P36'].map(property => request({ action: 'wbgetclaims', entity: id, property })));
    const ids = [...new Set(claims.flatMap(result => Object.values(result.claims || {}).flat()
      .map(claim => claim.mainsnak?.datavalue?.value?.id).filter(Boolean)))].slice(0, 250);
    const names = new Set();
    for (let index = 0; index < ids.length; index += 50) {
      const result = await request({ action: 'wbgetentities', ids: ids.slice(index, index + 50).join('|'), props: 'labels|aliases', languages: 'en' });
      for (const item of Object.values(result.entities || {})) {
        for (const label of [item.labels?.en?.value, ...(item.aliases?.en || []).map(alias => alias.value)]) {
          const name = String(label || '').replace(/\s+(province|state|region|district|prefecture|governorate|county|territory|department|municipality|city)$/i, '').trim();
          if (normalizeText(name).length >= 4 && normalizeText(name) !== key) names.add(name);
        }
      }
    }
    return [...names];
  })().catch(() => []);
  if (countryCache.size >= 250) countryCache.delete(countryCache.keys().next().value);
  countryCache.set(key, { promise, expires: Date.now() + 60 * 60 * 1000 });
  return promise;
}

function descriptionMatches(description, destination, countryPlaces = null) {
  const place = String(destination || '').split(',')[0].trim();
  const text = String(description || '');
  if (!containsPlace(text, place) || CONCEPT.test(text)) return false;
  if (AFRICAN_SUBJECT.test(text) && !AFRICAN_PLACES.test(String(destination || ''))) return false;
  // A country name in stock metadata alone often describes a travel concept.
  if (countryName(destination) && !(countryPlaces || []).some(name => containsPlace(text, name))) return false;
  return true;
}

function commonsLocationMatches(metadata, title, destination, verifiedCategory = false) {
  const place = String(destination || '').split(',')[0].trim();
  const categories = String(metadata?.Categories?.value || '').split('|').map(normalizeText);
  const exactCategory = categories.includes(normalizeText(place));
  const description = String(metadata?.ImageDescription?.value || '').replace(/<[^>]*>/g, ' ');
  if (AFRICAN_SUBJECT.test(`${title} ${description}`) && !AFRICAN_PLACES.test(String(destination || ''))) return false;
  if (exactCategory) return true;
  if (countryName(destination)) return Boolean(verifiedCategory);
  // A category reached from the requested place is evidence for subregions.
  return verifiedCategory || containsPlace(title, place) || containsPlace(description, place);
}

module.exports = { normalizeText, containsPlace, descriptionMatches, commonsLocationMatches, countryName, getCountryPlaces };
