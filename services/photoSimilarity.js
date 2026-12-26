const jpeg = require('jpeg-js');

function imageFingerprint(bytes) {
  try {
    const { data, width, height } = jpeg.decode(bytes, { useTArray: true, maxResolutionInMP: 4, maxMemoryUsageInMB: 128 });
    if (width < 32 || height < 32) return null;
    const cells = Array(72).fill(0), counts = Array(72).fill(0);
    const color = [0, 0, 0];
    let samples = 0;
    const step = Math.max(1, Math.floor(Math.max(width, height) / 180));
    for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) {
      const offset = (y * width + x) * 4;
      const cell = Math.min(7, Math.floor(y * 8 / height)) * 9 + Math.min(8, Math.floor(x * 9 / width));
      cells[cell] += 0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2];
      counts[cell]++;
      for (let channel = 0; channel < 3; channel++) color[channel] += data[offset + channel];
      samples++;
    }
    let hash = 0n;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const i = y * 9 + x;
      hash = (hash << 1n) | (cells[i] / counts[i] > cells[i + 1] / counts[i + 1] ? 1n : 0n);
    }
    return { hash: hash.toString(16).padStart(16, '0'), color: color.map(c => Math.round(c / samples)) };
  } catch { return null; }
}

function nearDuplicate(a, b) {
  if (!a || !b) return false;
  let diff = BigInt(`0x${a.hash}`) ^ BigInt(`0x${b.hash}`), bits = 0;
  while (diff) { diff &= diff - 1n; bits++; }
  const colorDistance = a.color.reduce((sum, c, i) => sum + Math.abs(c - b.color[i]), 0);
  return bits <= 12 && colorDistance <= 75;
}

function similarDescriptions(a, b) {
  const stop = new Set(['with', 'from', 'that', 'this', 'their', 'there', 'have', 'image', 'photo', 'photograph', 'view', 'landscape', 'beautiful', 'scenic', 'travel']);
  const words = text => new Set(String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u)
    .filter(word => word.length >= 4 && !stop.has(word)));
  const x = words(a), y = words(b);
  if (Math.min(x.size, y.size) < 5) return false;
  const overlap = [...x].filter(word => y.has(word)).length;
  return overlap / Math.min(x.size, y.size) >= 0.75;
}

module.exports = { imageFingerprint, nearDuplicate, similarDescriptions };
