// EAN-13 / UPC-A / EAN-8 reader for still images.

const L = ['3211', '2221', '2122', '1411', '1132', '1231', '1114', '1312', '1213', '3112'].map(p => [...p].map(Number));
const G = L.map(p => [...p].reverse());
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

export const validBarcode = code => {
  if (!/^\d{8}$|^\d{12,13}$/.test(code)) return false;
  const d = [...code].map(Number), check = d.pop();
  return (10 - d.reverse().reduce((s, x, i) => s + x * (i % 2 ? 1 : 3), 0) % 10) % 10 === check;
};

function digit(runs, at, module, sets) {
  let best = null;
  const width = runs[at] + runs[at + 1] + runs[at + 2] + runs[at + 3];
  if (Math.abs(width / module - 7) > 1.6) return null;
  for (const [name, set] of sets) set.forEach((p, value) => {
    // Edge-to-edge distances are less affected by blur than single bar widths.
    const w = i => runs[at + i] * 7 / width;
    let err = Math.abs(w(0) + w(1) - p[0] - p[1]) + Math.abs(w(1) + w(2) - p[1] - p[2]);
    for (let i = 0; i < 4; i++) err += 0.35 * Math.abs(w(i) - p[i]);
    if (!best || err < best.err) best = { err, value, name };
  });
  return best.err < 1.6 ? best : null;
}

/** Runs alternate light and dark; odd indexes are dark. */
function decodeRuns(runs) {
  for (const half of [6, 4]) {
    const count = 3 + half * 8 + 5 + 3, modules = half === 6 ? 95 : 67;
    for (let s = 1; s + count <= runs.length; s += 2) {
      let width = 0;
      for (let i = 0; i < count; i++) width += runs[s + i];
      const m = width / modules;
      if (m < 0.8 || runs[s - 1] < m * 4) continue;
      const guard = i => Math.abs(runs[s + i] / m - 1) < 0.7;
      const mid = 3 + half * 4;
      if (![0, 1, 2, mid, mid + 1, mid + 2, mid + 3, mid + 4, count - 3, count - 2, count - 1].every(guard)) continue;
      let code = '', parity = '', ok = true;
      for (let i = 0; i < half && ok; i++) {
        const d = digit(runs, s + 3 + i * 4, m, half === 6 ? [['L', L], ['G', G]] : [['L', L]]);
        if (d) { code += d.value; parity += d.name; } else ok = false;
      }
      for (let i = 0; i < half && ok; i++) {
        const d = digit(runs, s + mid + 5 + i * 4, m, [['R', L]]);
        if (d) code += d.value; else ok = false;
      }
      if (!ok) continue;
      if (half === 6) { const first = PARITY.indexOf(parity); if (first < 0) continue; code = first + code; }
      if (validBarcode(code)) return code;
    }
  }
  return null;
}

function scan(line) {
  const n = line.length, win = Math.max(12, n >> 5), sums = new Float64Array(n + 1);
  let lo = 255, hi = 0;
  for (let i = 0; i < n; i++) { sums[i + 1] = sums[i] + line[i]; lo = Math.min(lo, line[i]); hi = Math.max(hi, line[i]); }
  if (hi - lo < 40) return null;
  // Limiting the local threshold keeps noise in plain areas from being read as bars; wider limits allow for shadows.
  for (const limit of [0.35, 0.2, 0.1]) {
    const runs = [], min = lo + (hi - lo) * limit, max = hi - (hi - lo) * limit;
    let dark = false, len = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - win), b = Math.min(n, i + win), mean = (sums[b] - sums[a]) / (b - a);
      const level = Math.max(min, Math.min(max, mean)), d = line[i] < level;
      if (d !== dark) {
        // Place the edge between the two samples by interpolation.
        const step = line[i] - line[i - 1], part = i && step ? Math.max(0, Math.min(1, (level - line[i - 1]) / step)) : 0;
        runs.push(len + part - 0.5); len = 0.5 - part; dark = d;
      }
      len++;
    }
    runs.push(len);
    const back = [...runs].reverse(), code = decodeRuns(runs) ?? decodeRuns(runs.length % 2 ? back : [0, ...back]);
    if (code) return code;
  }
  return null;
}

/** Try horizontal, then vertical scan lines on a greyscale canvas. */
export function decodeBarcode(canvas) {
  const { width: w, height: h } = canvas, px = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const votes = new Map();
  for (const vertical of [false, true]) {
    const across = vertical ? w : h, along = vertical ? h : w, step = Math.max(1, Math.floor(across / 160));
    for (let k = 0; k < across; k += step) {
      const o = Math.floor(across / 2) + (k % (2 * step) ? 1 : -1) * Math.floor(k / 2);
      if (o < 2 || o >= across - 2) continue;
      const line = new Float32Array(along);
      for (let i = 0; i < along; i++) {
        for (let j = -2; j <= 2; j++) line[i] += px[(vertical ? i * w + o + j : (o + j) * w + i) * 4] / 5;
      }
      const code = scan(line);
      if (code) { votes.set(code, (votes.get(code) ?? 0) + 1); if (votes.get(code) >= 2) return code; }
    }
  }
  return null;
}
