const jpeg = require('jpeg-js');

// A small exposure, color and detail check complements the scene metadata.
function measureImageQuality(bytes) {
  try {
    const { data, width, height } = jpeg.decode(bytes, {
      useTArray: true, maxResolutionInMP: 4, maxMemoryUsageInMB: 128
    });
    if (width < 100 || height < 100) return 0;
    const step = Math.max(4, Math.floor(Math.max(width, height) / 100));
    let count = 0, sum = 0, squared = 0, saturation = 0, clipped = 0, detail = 0;
    const luminance = offset => 0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2];
    for (let y = 0; y < height - step; y += step) {
      for (let x = 0; x < width - step; x += step) {
        const offset = (y * width + x) * 4;
        const r = data[offset], g = data[offset + 1], b = data[offset + 2];
        const light = luminance(offset);
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        sum += light; squared += light * light;
        saturation += max ? (max - min) / max : 0;
        if (light < 18 || light > 240) clipped++;
        detail += Math.abs(light - luminance(offset + step * 4));
        count++;
      }
    }
    const mean = sum / count;
    const contrast = Math.sqrt(Math.max(0, squared / count - mean * mean));
    const color = saturation / count;
    const edges = detail / count;
    let score = mean < 45 || mean > 220 ? -5 : mean < 70 || mean > 195 ? -2 : 1;
    score += contrast >= 30 && contrast <= 75 ? 1 : contrast < 18 ? -2 : 0;
    score += color >= 0.12 && color <= 0.65 ? 1 : color < 0.05 ? -1 : 0;
    score += edges >= 5 && edges <= 55 ? 1 : edges < 2 ? -2 : 0;
    if (clipped / count > 0.4) score -= 2;
    return Math.max(-8, Math.min(4, score));
  } catch {
    return 0;
  }
}

module.exports = { measureImageQuality };
