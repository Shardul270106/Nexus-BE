const SCENES = [
  ['coast', /\b(beach|coast|coastal|shore|seaside|sea|ocean|bay|cove|island|lighthouse|seascape)\b/i],
  ['mountains', /\b(mountain|mountains|hill|hills|peak|valley|alpine|ridge|summit|cliff|cliffs)\b/i],
  ['water', /\b(lake|river|waterfall|falls|lagoon|harbour|harbor|waterfront)\b/i],
  ['nature', /\b(forest|forestscape|jungle|woods|meadow|wildlife reserve|national park|garden|tea plantation)\b/i],
  ['architecture', /\b(fort|fortress|palace|temple|church|cathedral|monument|heritage|architecture|castle)\b/i],
  ['city', /\b(skyline|cityscape|old town|village|townscape|street view)\b/i],
  ['countryside', /\b(countryside|farmland|rice terraces|vineyard|tea garden)\b/i]
];
const EXCLUDE = /\b(map|maps|logo|logos|flag|flags|diagram|illustration|painting|poster|brochure|collage|banner|screenshot|document|portrait|selfie|passport|ticket|close[- ]?up|stamp|coin|coat of arms|watermark|watermarked|apples?|fruits?|flowers?|grass|leaves|leaf|butterfly|insects?|birds?|petroglyphs?|candle|lantern|lamp|statue|woman|women|girl|boy|person|people|snails?|shells?|seashells?|mollusks?|coral|macro)\b/i;
const LIGHT = /\b(sunset|sunrise|golden hour|dusk|dawn|twilight|mist|misty|fog|sunlit|blue hour)\b/i;
const VIEW = /\b(panoramic|panorama|aerial|landscape|scenic|viewpoint|vista|overlooking|wide view|drone|reflection|reflections)\b/i;
const LOW_VALUE = /\b(inside|interior|museum exhibit|traffic|parking|festival|procession|ceremony|meeting|protest|construction|railway station|shop|market stall|food|dish|menu)\b/i;

function photoDetails(photo) {
  return [photo.title, photo.description, ...(Array.isArray(photo.keywords) ? photo.keywords.map(k => typeof k === 'string' ? k : k?.keyword) : [])]
    .filter(Boolean).join(' ').replace(/[_-]/g, ' ');
}

function photoScore(photo) {
  const title = String(photo.title || '').replace(/[_-]/g, ' ');
  if (EXCLUDE.test(title)) return null;
  const { width, height } = photo;
  if (width && height && (width < 650 || height < 380 || width / height > 3.5)) return null;
  const text = photoDetails(photo);
  if (EXCLUDE.test(text) && !title) return null;
  const scenes = SCENES.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
  const scenicScenes = scenes.filter(scene => !['architecture', 'city'].includes(scene));
  let score = Math.min(scenicScenes.length, 2) * 4 + (scenes.includes('architecture') || scenes.includes('city') ? 2 : 0);
  score += (LIGHT.test(text) ? 3 : 0) + (VIEW.test(text) ? 3 : 0);
  score += Math.min(8, Number(photo.qualityTier) || 0);
  score += Math.max(-8, Math.min(4, Number(photo.visualScore) || 0));
  if (/\b(forest|jungle|woods)\b/i.test(title) && !VIEW.test(title)) score -= 3;
  if (LOW_VALUE.test(title || text)) score -= 4;
  if (width && height) {
    const ratio = width / height;
    score += ratio >= 1.3 && ratio <= 2.3 ? 3 : ratio >= 1 ? 1 : -2;
    score += width >= 1600 ? 2 : width >= 1000 ? 1 : 0;
  } else if (photo.aspect) {
    score += photo.aspect >= 1.3 && photo.aspect <= 2.3 ? 3 : photo.aspect >= 1 ? 1 : -2;
  }
  const titleScene = SCENES.find(([, pattern]) => pattern.test(title))?.[0];
  return { score, scene: titleScene || scenicScenes[0] || scenes[0] || 'other', lighting: LIGHT.test(text), scenic: scenes.length > 0 || VIEW.test(text) || LIGHT.test(text) };
}

function rankPhotos(photos, limit = 3, { scenicOnly = false, diverseRegions = false } = {}) {
  const candidates = photos.map(photo => ({ photo, details: photoScore(photo) }))
    .filter(item => item.details && (!scenicOnly || (item.details.scenic && item.details.score >= 7)));
  const chosen = [];
  const seenIds = new Set();
  const scenes = new Set();
  let hasLighting = false;
  const subjectWords = title => new Set(String(title || '').toLowerCase().replace(/\.[a-z]+$/, '')
    .split(/[^a-z]+/).filter(word => word.length > 3 && !['beach', 'river', 'view', 'from', 'with', 'landscape', 'panorama', 'panoramic', 'india', 'the', 'and'].includes(word)));
  const subjects = [];
  const regions = new Set();
  while (chosen.length < limit && candidates.length) {
    candidates.sort((a, b) => {
      const adjusted = item => {
        const words = subjectWords(item.photo.title);
        const repeated = subjects.some(previous => [...words].filter(word => previous.has(word)).length >= 2);
        const sameRegion = diverseRegions && (item.photo.regionTags || []).some(region => regions.has(region));
        return item.details.score - (scenes.has(item.details.scene) ? 2 : 0)
          - (hasLighting && item.details.lighting ? 3 : 0)
          + (chosen.length && !hasLighting && item.details.lighting ? 1 : 0) - (repeated ? 4 : 0) - (sameRegion ? 12 : 0);
      };
      return adjusted(b) - adjusted(a) || String(a.photo.id).localeCompare(String(b.photo.id));
    });
    const next = candidates.shift();
    if (seenIds.has(next.photo.id)) continue;
    seenIds.add(next.photo.id);
    scenes.add(next.details.scene);
    hasLighting ||= next.details.lighting;
    subjects.push(subjectWords(next.photo.title));
    for (const region of next.photo.regionTags || []) regions.add(region);
    chosen.push(next.photo);
  }
  return chosen;
}

module.exports = { photoScore, rankPhotos };
