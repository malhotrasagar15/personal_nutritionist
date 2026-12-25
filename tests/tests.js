import * as N from '../docs/js/nutrition.js';
import { createPlanner, cookDays, layout, geneOf } from '../docs/js/planner.js';
import * as G from '../docs/js/grocery.js';
import * as L from '../docs/js/label.js';
import * as store from '../docs/js/store.js';
import { foodMatches, findFood } from '../docs/js/search.js';
import { decodeBarcode } from '../docs/js/barcode.js';

const results = [];
const ok = (c, msg = 'assertion failed') => { if (!c) throw new Error(msg); };
const eq = (a, b) => ok(JSON.stringify(a) === JSON.stringify(b), `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
const near = (a, b, tol = 0.01) => ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected about ${b}, got ${a}`);
const only = new URLSearchParams(location.search).get('only');
async function test(name, fn) {
  if (only && !name.startsWith(only)) return;
  const t = performance.now();
  let error = null;
  try { await fn(); } catch (e) { error = e.message; }
  results.push({ name, error, ms: Math.round(performance.now() - t) });
  const li = document.createElement('li');
  li.textContent = `${error ? 'FAIL' : 'ok'} ${name}${error ? `: ${error}` : ''}`; li.className = error ? 'fail' : '';
  document.querySelector('#out').append(li);
}
const json = p => fetch(`../docs/data/${p}.json`).then(r => r.json());
const [foodData, recipeData, table, wellness, sources] = await Promise.all(['foods', 'recipes', 'targets', 'wellness', 'sources'].map(json));
const foods = N.indexFoods(foodData), starters = recipeData.recipes;
const pack = await fetch('../personal/recipe_pack.json').then(r => (r.ok ? r.json() : null)).catch(() => null);
const profiles = {
  male: { sex: 'male', age: 40, weight: 80, height: 180, activity: 'low', goal: 'maintain' },
  female: { sex: 'female', age: 40, weight: 62, height: 165, activity: 'medium', goal: 'maintain' },
};
const base = { ...store.EMPTY.settings }, noPrefs = structuredClone(store.EMPTY.prefs);
const planner = ({ recipes = starters, profile = profiles.male, exercise = [], settings = {}, prefs = {}, focus = 'none', map = foods } = {}) =>
  createPlanner({ foods: map, recipes: recipes.map(r => N.adaptRecipe(r, map, { ...noPrefs, ...prefs })), nutrients: table.nutrients, limits: table.limits, retention: table.retention, wellness: wellness.focuses[focus], caps: wellness.caps },
    N.dailyTargets(profile, exercise, table), { ...base, ...settings }, { ...noPrefs, ...prefs });

await test('data: every reference resolves', () => {
  const ids = new Set(starters.map(r => r.id)); ok(ids.size === starters.length, 'duplicate recipe ids');
  for (const r of starters) for (const [id, g] of r.ing) ok(foods.has(id) && g > 0, `${r.id}: ${id}`);
  for (const f of Object.values(wellness.focuses).filter(Boolean)) for (const g of f.groups) { g.foods.forEach(x => ok(foods.has(x), x)); g.sources.forEach(s => ok(sources.sources[s]?.url, s)); }
});
await test('data: no meat, fish, egg, gelatine or roti', () => {
  const bad = /\b(chicken|beef|pork|ham|bacon|turkey|lamb|fish|tuna|salmon|anchov\w*|prawn|shrimp|eggs?|gelatin\w*|lard|roti|chapati)\b/i;
  for (const f of foods.values()) ok(!bad.test(f.name) || /(egg|fish).?free/i.test(f.name), f.name);
  for (const r of starters) ok(!bad.test(r.name + r.steps.join(' ')), r.id);
});
await test('data: default milk, oats and drinks are unfortified', () => {
  for (const f of foods.values()) if (f.aisle === 'dairy' && !/fortified/i.test(f.name)) ok((f.n.d ?? 0) < 1.6, `${f.name} vitamin D ${f.n.d}`);
  ok(foods.get('oats').n.fe < 7, 'oats iron');
});
await test('nutrition: totals, unknown values and free sugar', () => {
  const m = N.indexFoods({ nutrients: ['kcal', 'fe', 'sugars'], foods: [{ id: 'x', name: 'X', aisle: 'grain', n: [200, 4, 0] }, { id: 'sugar', name: 'S', aisle: 'grain', n: [400, null, 100] }] });
  const { n, known } = N.recipeNutrition({ servings: 2, ing: [['x', 100], ['sugar', 100]] }, m, ['kcal', 'fe']);
  eq([n.kcal, n.fe, known.fe, known.kcal, n.freeSugar], [300, 2, 0.5, 1, 50]);
});
await test('nutrition: targets for both sexes and exercise', () => {
  const a = N.dailyTargets(profiles.male, [], table), b = N.dailyTargets(profiles.female, [], table);
  eq([a.need.fe, b.need.fe, N.dailyTargets({ ...profiles.female, postmenopausal: true }, [], table).need.fe], [11, 16, 11]);
  near(a.kcal, (800 + 1125 - 200 + 5) * 1.4);
  const run = N.dailyTargets(profiles.male, [{ type: 'running', intensity: 1, minutes: 210 }], table);
  near(run.sport, 8 * 80 * 3.5 / 7); ok(run.need.protein > a.need.protein);
  ok(N.exercisePerDay([{ type: 'running', intensity: 2, minutes: 99999 }], 80) === 1200, 'bounded');
});
await test('nutrition: supplement schedules and upper limits', () => {
  const s = { n: { d: 700 }, times: 1, schedule: 'weekly' };
  near(N.supplementsPerDay([s]).d, 100); near(N.supplementsPerDay([{ ...s, schedule: 'monthly' }]).d, 700 * 12 / 365, 0.02); near(N.supplementsPerDay([{ ...s, schedule: 'fortnightly' }]).d, 50);
  eq(N.supplementsPerDay([{ ...s, active: false }]), {});
  const w = N.upperWarnings({ d: 5 }, [{ ...s, prescribed: true }], table); eq([w.length, w[0].nutrient, w[0].prescribed], [1, 'd', true]);
  eq(N.upperWarnings({ mg: 600 }, [{ n: { mg: 100 }, schedule: 'daily' }], table), []);
  eq(N.upperWarnings({ mg: 0 }, [{ n: { mg: 400 }, schedule: 'daily' }], table)[0].scope, 'supplement');
});
await test('nutrition: custom product borrows missing values only', () => {
  const m = N.indexFoods(foodData, [{ id: 'c1', name: 'My oats', n: { kcal: 1 }, basedOn: 'oats', allergens: [] }]);
  eq([m.get('c1').n.kcal, m.get('c1').n.fe, m.get('c1').aisle], [1, m.get('oats').n.fe, m.get('oats').aisle]);
});
await test('planner: cooking days', () => {
  for (let n = 1; n <= 7; n++) eq(new Set(cookDays({ sessions: n })).size, n);
  eq(cookDays({ sessions: 3, cookDays: [6, 2] }).length, 3); eq(cookDays({ sessions: 2, cookDays: [1, 3, 5] }), [1, 3]);
});
await test('planner: leftovers respect shelf life', () => {
  const s = layout([{ day: 0, recipe: { keeps: 2, freezes: false } }], { maxRepeats: 9 }).filter(x => x.session === 0);
  eq(s.map(x => `${x.day}${x.meal[0]}`), ['0d', '1l', '1d', '2l', '2d']);
});

const checkRules = (plans, p, settings, prefs, map = foods) => {
  for (const plan of plans) {
    ok(plan.genes.main.length <= settings.sessions, 'too many sessions');
    const eaten = plan.meals.filter(m => ['lunch', 'dinner'].includes(m.meal));
    for (const m of plan.meals) {
      const r = p.info.get(m.id).r;
      ok(!settings.skip?.includes(`${m.day}-${m.meal}`), 'skipped meal planned');
      for (const [id] of r.ing) ok(N.foodAllowed(map.get(id), { ...noPrefs, ...prefs }), `excluded food ${id}`);
      if (m.session !== null) { ok(r.minutes <= settings.maxMinutes, 'too slow'); const age = m.day - plan.days[m.session]; ok(age >= 0 && (age <= r.keeps || r.freezes), 'leftover too old'); }
      const [k, i] = geneOf(plan, m, settings); ok(plan.genes[k][i] === m.id, 'gene lookup');
    }
    ok(eaten.length === 14 - (settings.skip ?? []).filter(s => !s.includes('breakfast')).length, 'missing main meal');
    if (settings.breakfastTag) ok(plan.meals.filter(m => m.meal === 'breakfast').every(m => p.info.get(m.id).r.tags.includes('oats')), 'breakfast');
    const nuts = plan.meals.reduce((s, m) => s + (p.info.get(m.id).capped[0]?.[1] ?? 0), 0); ok(nuts <= 31, `brazil nuts ${nuts}`);
  }
};
const packed = pack ? [...starters, ...pack.recipes] : starters;
const cases = [
  ['starter set', {}], ['women', { profile: profiles.female, focus: 'women' }], ['one session', { settings: { sessions: 1 } }], ['seven sessions, 25 min', { settings: { sessions: 7, maxMinutes: 25 } }],
  ['eating out', { settings: { skip: ['0-lunch', '1-lunch', '2-lunch', '4-dinner', '5-breakfast'] } }], ['no nuts or peanut', { prefs: { allergens: ['nuts', 'peanut'] } }], ['no soy', { prefs: { allergens: ['soy'] } }],
  ['never foods', { prefs: { never: ['tofu', 'mushroom', 'banana'] } }], ['vegan', { prefs: { vegan: true } }], ['no milk', { prefs: { allergens: ['milk'] } }], ['no gluten', { prefs: { allergens: ['gluten'] } }],
];
if (pack) cases.push(['with pack', { recipes: packed }], ['with pack, women, sport', { recipes: packed, profile: profiles.female, exercise: [{ type: 'running', intensity: 1, minutes: 180 }] }]);
const stats = {};
for (const [name, o] of cases) await test(`plans: ${name}`, () => {
  const p = planner(o), settings = { ...base, ...o.settings }, t0 = performance.now();
  const out = [];
  for (const seed of [1, 2, 3]) {
    const plans = p.plans(seed, 3); out.push(...plans); checkRules(plans, p, settings, o.prefs ?? {});
    const m = plans.map(x => new Set(x.genes.main));
    ok(p.pools.main.length < 6 * plans[0].genes.main.length || ![[0, 1], [0, 2], [1, 2]].some(([a, b]) => [...m[a]].some(x => m[b].has(x))), 'plans share cooked dishes');
  }
  if (p.pools.main.length > 10) for (const x of out) {
    for (const a of x.genes.main) for (const b of x.genes.main) ok(a === b || p.similarity(a, b) < 0.6, `similar dishes ${a} ${b}`);
    ok(new Set(x.genes.main).size === x.genes.main.length, 'dish cooked twice'); ok(new Set(x.genes.breakfast).size >= 2, 'one breakfast version only');
  }
  const t = p.targets, cover = {};
  for (const n of table.nutrients.filter(n => n.weight)) cover[n.id] = Math.round(100 * out.reduce((s, x) => s + x.perDay[n.id] / (t.need[n.id] * x.eatingShare), 0) / out.length);
  stats[name] = { msPerSet: Math.round((performance.now() - t0) / 3), pool: Object.fromEntries(Object.entries(p.pools).map(([k, v]) => [k, v.length])), portion: out.map(x => x.portion).join(' '), kcal: Math.round(100 * out.reduce((s, x) => s + x.perDay.kcal / (t.kcal * x.eatingShare), 0) / out.length), low: Object.entries(cover).filter(([, v]) => v < 100).map(([k, v]) => `${k} ${v}`).join(', '), limits: table.limits.map(l => `${l.id} ${Math.round(100 * out.reduce((s, x) => s + x.perDay[l.id] / (t.limit[l.id] * x.eatingShare), 0) / out.length)}`).join(', ') };
  ok(Math.abs(stats[name].kcal - 100) < 8, `energy ${stats[name].kcal}%`);
});
await test('planner: better than unplanned weeks', () => {
  const p = planner(), planned = p.plans(5, 1)[0].cost;
  let sum = 0;
  for (let i = 0; i < 40; i++) { const pick = (k, c) => Array.from({ length: c }, (_, j) => p.pools[k][(i * 7 + j * 5) % p.pools[k].length].r.id); sum += p.evaluate({ main: pick('main', 3), quick: pick('quick', 14), breakfast: pick('breakfast', 3), snack: pick('snack', 14) }).cost; }
  stats.baseline = { planned: +planned.toFixed(2), unplanned: +(sum / 40).toFixed(2) };
  ok(planned < sum / 40 * 0.7, JSON.stringify(stats.baseline));
});
await test('planner: swap, keep and lock', () => {
  const p = planner(), plan = p.plans(3, 1)[0], alt = p.alternatives(plan, 'main', 0), next = p.replace(plan, 'main', 0, alt[0].id);
  eq(next.genes.main[0], alt[0].id); eq(next.genes.main.slice(1), plan.genes.main.slice(1));
  const locked = p.refresh(plan, { main: { 1: plan.genes.main[1] } }, 9); eq(locked.genes.main[1], plan.genes.main[1]);
  const food = p.info.get(plan.genes.main[0]).r.ing[0][0], q = planner({ prefs: { never: [food], keep: plan.meals.map(m => m.id) } });
  q.evaluate(plan.genes); ok(!q.pools.main.some(x => x.r.id === plan.genes.main[0]), 'excluded dish offered');
});
await test('search: other names and spelling', () => {
  const hit = (q, id) => ok(foodMatches(foods.get(id), q), `${q} does not find ${id}`), all = [...foods.values()];
  for (const [q, id] of [['zuchini', 'courgette'], ['Zucchini', 'courgette'], ['courgete', 'courgette'], ['calabacín', 'courgette'], ['eggplant', 'aubergine'], ['arugula', 'rocket'], ['cilantro', 'coriander_leaf'], ['garbanzo', 'chickpeas'], ['yoghurt', 'yogurt'], ['bhindi', 'okra']]) hit(q, id);
  ok(!foodMatches(foods.get('carrot'), 'zucchini')); eq([findFood(all, 'zuchini')?.id, findFood(all, 'Carrot')?.id, findFood(all, 'capsicum'), findFood(all, '')], ['courgette', 'carrot', undefined, undefined]);
});
await test('grocery: merging, scaling and text', () => {
  const rs = new Map([['a', { id: 'a', servings: 2, ing: [['onion', 200], ['water', 500]] }], ['b', { id: 'b', servings: 1, ing: [['onion', 50]] }]]);
  const g = G.groceries({ portion: 1.5, meals: [{ id: 'a', meal: 'lunch' }, { id: 'b', meal: 'snack' }] }, rs, foods, { people: 2 });
  eq([g.length, g[0].items.length, g[0].items[0].grams], [1, 1, 400]);
  const text = G.groceryText(g, { supplements: ['X'] }); ok(/onion/i.test(text) && /RESTOCK\n- X/.test(text)); ok(!/onion/i.test(G.groceryText(g, { ticked: ['onion'] })));
});
await test('grocery: calendar file', () => {
  const c = G.calendarFile(5, '10:00', 'https://example.org/', new Date(2026, 0, 1, 9)); ok(c.includes('DTSTART:20260103T100000') && c.includes('BYDAY=SA') && !/[^\r]\n/.test(c), c);
});
await test('label: Spanish, Catalan and English text', () => {
  const es = L.parseLabel('Información nutricional por 100 g\nValor energético 1554 kJ / 370 kcal\nGrasas 7,0 g\nde las cuales saturadas 1,3 g\nHidratos de carbono 58,7 g\nde los cuales azúcares 0,7 g\nFibra alimentaria 10 g\nProteínas 13,5 g\nSal 0,02 g');
  eq(es, { kcal: 370, fat: 7, sat: 1.3, carbs: 58.7, sugars: 0.7, fibre: 10, protein: 13.5, na: 8 });
  const ca = L.parseLabel('Energia 268 kJ/64 kcal\nGreixos 3,6 g\ndels quals saturats 2,4 g\nHidrats de carboni 4,7 g\ndels quals sucres 4,7 g\nProteïnes 3,1 g\nSal 0,13 g\nCalci 120 mg'); eq([ca.kcal, ca.fat, ca.sat, ca.carbs, ca.protein, ca.ca], [64, 3.6, 2.4, 4.7, 3.1, 120]);
  const en = L.parseLabel('Energy 200 kJ\nFat 0 g\nof which saturates 0 g\nCarbohydrate 11 g\nProtein 0.5 g\nSodium 40 mg'); eq([en.kcal, en.sat, en.na], [48, 0, 40]);
  const g9 = L.parseLabel('Grasas 7,09\nHidratos de carbono 58,79\nProteínas 13,5 9\nFibra 1009'); eq(g9, { fat: 7, carbs: 58.7, protein: 13.5, fibre: 100 });
  eq(L.checkLabel(es), []); ok(L.checkLabel({ ...es, fat: 70 }).length >= 1);
});
await test('label: product database units', () => {
  const p = L.fromOpenFoodFacts({ product_name: 'A', nutriments: { 'energy-kcal_100g': 46, sodium_100g: 0.04, calcium_100g: 0.12, 'vitamin-d_100g': 7.5e-7 }, allergens_tags: ['en:soybeans'] });
  eq([p.n.kcal, p.n.na, p.n.ca, p.n.d, p.allergens], [46, 40, 120, 0.75, ['soy']]); ok(/not confirmed/.test(p.warning));
});
await test('barcode: check digits and image decoding', () => {
  ok(L.validBarcode('4006381333931') && L.validBarcode('96385074') && !L.validBarcode('4006381333932') && !L.validBarcode('123'));
  const l = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'], inv = s => [...s].map(c => 1 - c).join(''), g = l.map(s => [...inv(s)].reverse().join(''));
  const par = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
  const ean13 = c => '101' + [...c.slice(1, 7)].map((d, i) => (par[c[0]][i] === 'L' ? l : g)[d]).join('') + '01010' + [...c.slice(7)].map(d => inv(l[d])).join('') + '101';
  const draw = (bits, m, angle, noise, vertical) => {
    const c = document.createElement('canvas'); c.width = c.height = bits.length * m + 140; const x = c.getContext('2d'); x.fillStyle = '#ddd'; x.fillRect(0, 0, c.width, c.height);
    x.translate(c.width / 2, c.height / 2); x.rotate((angle + (vertical ? 90 : 0)) * Math.PI / 180); x.fillStyle = '#222'; [...bits].forEach((b, i) => { if (b === '1') x.fillRect((i - bits.length / 2) * m, -70, m, 140); });
    const im = x.getImageData(0, 0, c.width, c.height); let r = 7; for (let i = 0; i < im.data.length; i += 4) { r = (r * 16807) % 2147483647; const y = im.data[i] + (r % (2 * noise + 1)) - noise; im.data[i] = im.data[i + 1] = im.data[i + 2] = y; } x.putImageData(im, 0, 0); return c;
  };
  for (const code of ['4006381333931', '8410000000009', '0012345678905']) for (const [m, a, n, v] of [[3, 0, 0], [3, 4, 25], [2.3, 0, 10], [3, 180, 10], [3, 0, 10, true]]) {
    const full = code.slice(0, 12) + [...'0123456789'].find(d => L.validBarcode(code.slice(0, 12) + d)), got = decodeBarcode(draw(ean13(full), m, a, n, v)); ok(got === full, `${full} size ${m} angle ${a} noise ${n}: ${got}`);
  }
  const e8 = '96385074', b8 = '101' + [...e8.slice(0, 4)].map(d => l[d]).join('') + '01010' + [...e8.slice(4)].map(d => inv(l[d])).join('') + '101'; eq(decodeBarcode(draw(b8, 3, 0, 5)), e8);
  const blank = document.createElement('canvas'); blank.width = blank.height = 200; eq(decodeBarcode(blank), null);
});
await test('store: backup round trip and rejection of other files', () => {
  const s = structuredClone(store.EMPTY); s.ownRecipes.push({ id: 'o1', name: 'Test' }); s.plan = { meals: [] }; eq(store.parseBackup(store.exportBackup(s)), s);
  for (const bad of ['x', '{}', '{"format":"recipe-pack","recipes":[]}']) { let threw = false; try { store.parseBackup(bad); } catch { threw = true; } ok(threw, bad); }
});
await test('store: recipe pack validation', () => {
  const r = { id: 'p1', name: 'T', servings: 2, steps: ['a'], ing: [['onion', 5]] };
  const { recipes, skipped } = store.parsePack(JSON.stringify({ format: 'recipe-pack', recipes: [r, { ...r, ing: [['nope', 1]] }, { ...r, steps: 'x' }] }), foods); eq([recipes.length, skipped], [1, 2]);
});
await test('own recipes can be planned', () => {
  const mine = { ...starters.find(r => r.meal.includes('main')), id: 'o1' }, p = planner({ recipes: [mine, ...starters.filter(r => !r.meal.includes('main'))], settings: { sessions: 1 } }); eq(p.plans(1, 1)[0].genes.main, ['o1']);
});
if (pack) await test('pack: plausible nutrients per portion', () => {
  const max = { b1: 4, b2: 4, b3: 40, b6: 5, b12: 8, d: 25, fe: 30, zn: 20, a: 3500, c: 500, kcal: 1500, na: 4500, ca: 1800, se: 200 }, out = [];
  for (const r of pack.recipes) { const { n } = N.recipeNutrition(r, foods, Object.keys(max)); for (const [k, m] of Object.entries(max)) if (n[k] > m) out.push(`${r.name}: ${k} ${n[k].toFixed(1)}`); }
  stats.packOutliers = out; ok(out.length < 8, `${out.length} outliers`);
});
await test('privacy: no camera access in shipped code', async () => {
  for (const f of ['index.html', 'sw.js', ...['app', 'barcode', 'grocery', 'label', 'nutrition', 'planner', 'planner.worker', 'search', 'store'].map(x => `js/${x}.js`), 'vendor/tesseract/tesseract.min.js', 'vendor/tesseract/worker.min.js']) {
    const t = await (await fetch(`../docs/${f}`)).text(); ok(!/getUserMedia|mediaDevices|\scapture[\s=>]/.test(t), f);
  }
});
window.testResults = { results, stats };
document.querySelector('h1').textContent = results.some(r => r.error) ? 'Some tests failed' : `All ${results.length} tests passed`;
