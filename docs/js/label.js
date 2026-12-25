// Reading nutrition labels: text parsing, plausibility checks and lazy-loaded image tools.
import { decodeBarcode, validBarcode } from './barcode.js';
export { validBarcode };

const ROWS = [
  ['kcal', /(energ|valor energ|kcal)/i],
  ['sat', /(saturad|saturat|ges[aà]tt)/i],
  ['fat', /(grasas?|greix(os)?|\bfat\b|mati[eè]res grasses|l[ií]pid)/i],
  ['sugars', /(az[uú]car|sucres|sugar)/i],
  ['carbs', /(hidratos|carbohidrat|carbohydrat|glucides|glúcids|hidrats)/i],
  ['fibre', /(fibra|fibre|fiber)/i],
  ['protein', /(prot[eèé][iíï]n)/i],
  ['salt', /(\bsal\b|\bsalt\b|\bsel\b)/i],
  ['sodium', /(sodio|sodium|sodi\b)/i],
  ['ca', /(calcio|calcium|calci\b)/i],
  ['fe', /(hierro|\biron\b|ferro)/i],
  ['d', /(vitamin[ae]?\s*d\b)/i],
  ['b12', /(b\s?12)/i],
  ['b2', /(riboflavin|\bb2\b)/i],
  ['iodine', /(yodo|iodine|\biode\b)/i],
];
const MACROS = new Set(['fat', 'sat', 'carbs', 'sugars', 'fibre', 'protein']);
const num = '(?:<\\s*)?(\\d{1,4}(?:[.,]\\d{1,2})?)';

/** Extract per-100 g values from label text. Uses the first value column. */
export function parseLabel(text) {
  const out = {}, lines = text.replace(/[|_]/g, ' ').split(/\n+/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  lines.forEach((line, i) => {
    for (const [key, re] of ROWS) {
      const m = line.match(re);
      if (!m || out[key] !== undefined) continue;
      if (key === 'fat' && /saturad|saturat/i.test(line) && !/^(grasas|greix|fat)/i.test(line)) continue;
      const rest = line.slice(key === 'kcal' ? 0 : m.index + m[0].length);
      if (key === 'kcal') {
        const k = `${rest} ${lines[i + 1] ?? ''}`.match(new RegExp(`${num}\\s*kcal`, 'i'));
        if (k) out.kcal = toNumber(k[1]);
        else {
          const kj = rest.match(new RegExp(`${num}\\s*kj`, 'i'));
          if (kj) out.kcal = Math.round(toNumber(kj[1]) / 4.184);
        }
      } else {
        const v = rest.match(new RegExp(`${num}\\s*(mg|µg|mcg|ug|g|9)?`, 'i'));
        if (v) {
          let value = toNumber(v[1]);
          // The unit "g" is often read as a 9. These rows carry at most one decimal and cannot exceed 100 g.
          if (!v[2] && MACROS.has(key) && (/[.,]\d9$/.test(v[1]) || (/^\d+9$/.test(v[1]) && value > 100))) value = toNumber(v[1].slice(0, -1));
          if (key === 'sodium' && !/mg/i.test(v[2] ?? '')) value *= 1000;
          out[key] = value;
        }
      }
      break;
    }
  });
  if (out.salt !== undefined) { out.na = Math.round(out.salt * 400); delete out.salt; delete out.sodium; }
  if (out.sodium !== undefined) { out.na = out.sodium; delete out.sodium; }
  return out;
}
const toNumber = s => parseFloat(s.replace(',', '.'));

export function checkLabel(n) {
  const out = [], v = k => Number(n[k]) || 0;
  if (n.kcal && (n.fat != null || n.carbs != null || n.protein != null)) {
    const sum = 4 * v('protein') + 4 * v('carbs') + 9 * v('fat') + 2 * v('fibre');
    if (Math.abs(sum - n.kcal) > Math.max(25, n.kcal * 0.2)) out.push(`Energy does not match: fat, carbohydrate and protein add up to about ${Math.round(sum)} kcal, but the form says ${n.kcal}.`);
  }
  if (v('sat') > v('fat') + 0.1) out.push('Saturated fat is higher than total fat.');
  if (v('sugars') > v('carbs') + 0.1) out.push('Sugar is higher than total carbohydrate.');
  if (v('fat') + v('carbs') + v('protein') + v('fibre') > 101) out.push('The values add up to more than 100 g. Check for a missing decimal point.');
  if (v('na') > 4000) out.push('The salt value looks very high.');
  return out;
}

/** Downscale to a workable size and convert to high-contrast grey. */
export async function prepareImage(file, size = 1800) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(2, size / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0, c.width, c.height);
  const img = g.getImageData(0, 0, c.width, c.height), d = img.data, hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { const y = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8; d[i] = y; hist[y]++; }
  const total = d.length / 4;
  let lo = 0, hi = 255, s = 0;
  while (s < total * 0.02) s += hist[lo++];
  s = 0;
  while (s < total * 0.02) s += hist[hi--];
  const span = Math.max(20, hi - lo);
  for (let i = 0; i < d.length; i += 4) { const y = Math.max(0, Math.min(255, (d[i] - lo) * 255 / span)); d[i] = d[i + 1] = d[i + 2] = y; }
  g.putImageData(img, 0, 0);
  return c;
}

const script = src => new Promise((ok, fail) => {
  if (document.querySelector(`script[src="${src}"]`)) return ok();
  const s = Object.assign(document.createElement('script'), { src, onload: ok, onerror: () => { s.remove(); fail(new Error('Could not load the text reader. Connect to the internet once to download it.')); } });
  document.head.append(s);
});

export async function readText(file, onProgress = () => {}) {
  const canvas = await prepareImage(file);
  await script('vendor/tesseract/tesseract.min.js');
  const base = new URL('vendor/tesseract/', document.baseURI).href;
  const worker = await Tesseract.createWorker(['spa', 'cat', 'eng'], 1, {
    workerPath: `${base}worker.min.js`, corePath: base, langPath: `${base}lang`, workerBlobURL: false,
    logger: m => { if (m.status === 'recognizing text') onProgress(m.progress); },
  });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
    return (await worker.recognize(canvas)).data.text;
  } finally { await worker.terminate(); }
}

export const readBarcode = async file => decodeBarcode(await prepareImage(file, 1400));

/** Look a product up in Open Food Facts. Only the barcode leaves the device. */
export async function lookupBarcode(code) {
  const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=product_name,brands,nutriments,ingredients_analysis_tags,allergens_tags`, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('The product database did not answer. Try again later.');
  const { product } = await res.json();
  return product ? fromOpenFoodFacts(product) : null;
}

export function fromOpenFoodFacts(p) {
  const u = p.nutriments ?? {}, n = {}, get = (k, f = 1) => (u[`${k}_100g`] == null || u[`${k}_100g`] === '' ? undefined : Math.round(Number(u[`${k}_100g`]) * f * 1000) / 1000);
  // Minerals and vitamins are stored in grams.
  const map = { kcal: ['energy-kcal'], fat: ['fat'], sat: ['saturated-fat'], carbs: ['carbohydrates'], sugars: ['sugars'], fibre: ['fiber'], protein: ['proteins'], na: ['sodium', 1e3], ca: ['calcium', 1e3], fe: ['iron', 1e3], d: ['vitamin-d', 1e6], b12: ['vitamin-b12', 1e6], b2: ['vitamin-b2', 1e3], iodine: ['iodine', 1e6] };
  for (const [k, [id, f]] of Object.entries(map)) { const v = get(id, f); if (v !== undefined && !Number.isNaN(v)) n[k] = v; }
  const tags = p.ingredients_analysis_tags ?? [];
  const allergenMap = { 'en:gluten': 'gluten', 'en:milk': 'milk', 'en:nuts': 'nuts', 'en:peanuts': 'peanut', 'en:soybeans': 'soy', 'en:sesame-seeds': 'sesame', 'en:mustard': 'mustard', 'en:celery': 'celery' };
  return {
    name: [p.product_name, p.brands?.split(',')[0]].filter(Boolean).join(', '), n,
    allergens: (p.allergens_tags ?? []).map(t => allergenMap[t]).filter(Boolean),
    warning: tags.includes('en:non-vegetarian') || (p.allergens_tags ?? []).some(t => ['en:eggs', 'en:fish', 'en:crustaceans', 'en:molluscs'].includes(t)) ? 'This product may contain meat, fish or egg.' : tags.includes('en:vegetarian') ? '' : 'Vegetarian status is not confirmed. Check the ingredients.',
  };
}
