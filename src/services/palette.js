// FR-14: extract a 5-colour palette using k-means on a downsized copy of the image.
// Returns hex strings like "#aabbcc", most dominant first. Returns [] if sharp is unavailable.
let sharp = null;
try { sharp = require('sharp'); } catch { /* optional */ }

const hex = (n) => Math.round(n).toString(16).padStart(2, '0');

async function extractPalette(filePath, k = 5) {
  if (!sharp) return [];
  const { data } = await sharp(filePath).resize(64, 64, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const pixels = [];
  for (let i = 0; i + 2 < data.length; i += 3) pixels.push([data[i], data[i + 1], data[i + 2]]);
  if (pixels.length === 0) return [];

  // deterministic start: evenly spaced pixels
  let centers = Array.from({ length: Math.min(k, pixels.length) }, (_, i) => pixels[Math.floor((i * pixels.length) / k)].slice());
  let sizes = [];
  for (let iter = 0; iter < 12; iter++) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (const p of pixels) {
      let best = 0, bestD = Infinity;
      centers.forEach((c, i) => {
        const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2;
        if (d < bestD) { bestD = d; best = i; }
      });
      sums[best][0] += p[0]; sums[best][1] += p[1]; sums[best][2] += p[2]; sums[best][3]++;
    }
    centers = sums.map((s, i) => (s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : centers[i]));
    sizes = sums.map((s) => s[3]);
  }
  return centers
    .map((c, i) => ({ c, n: sizes[i] }))
    .sort((a, b) => b.n - a.n)
    .map(({ c }) => `#${hex(c[0])}${hex(c[1])}${hex(c[2])}`);
}

module.exports = { extractPalette };
