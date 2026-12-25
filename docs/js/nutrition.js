// Nutrient calculations. Pure functions with no DOM or storage access.

export const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
export const FREE_SUGAR = new Set(['sugar', 'brown_sugar', 'honey', 'maple_syrup', 'jam']);

/** Net MET values (above resting) by activity and intensity. */
export const ACTIVITIES = {
  walking: { label: 'Walking', met: [1.8, 2.5, 3.5] },
  running: { label: 'Running', met: [6, 8, 10] },
  cycling: { label: 'Cycling', met: [3.5, 6, 9] },
  strength: { label: 'Strength training', met: [2.5, 4, 5] },
  swimming: { label: 'Swimming', met: [4, 6, 8] },
  sports: { label: 'Team or racket sport', met: [4, 6, 8] },
  yoga: { label: 'Yoga or stretching', met: [1.2, 1.8, 2.5] },
  hiking: { label: 'Hiking or climbing', met: [4, 5.5, 7] },
};
export const DAILY_ACTIVITY = { low: 1.4, medium: 1.55, high: 1.7 };
export const GOALS = { maintain: 1, lose: 0.88, gain: 1.1 };

export function indexFoods(data, custom = []) {
  const foods = new Map();
  for (const f of data.foods) {
    const n = {};
    data.nutrients.forEach((k, i) => { n[k] = f.n[i]; });
    foods.set(f.id, { allergens: [], flags: [], density: 1, ...f, n });
  }
  for (const f of custom) {
    // Nutrients missing from a label can be borrowed from a similar generic food.
    const base = f.basedOn ? foods.get(f.basedOn) : null;
    const n = {};
    for (const k of data.nutrients) n[k] = f.n[k] ?? base?.n[k] ?? null;
    foods.set(f.id, { aisle: base?.aisle ?? 'other', allergens: base?.allergens ?? [], flags: [], density: base?.density ?? 1, each: base?.each ?? null, ...f, n, custom: true });
  }
  return foods;
}

/** Average daily energy (kcal) of logged exercise, limited to a plausible range. */
export function exercisePerDay(sessions = [], weight = 70) {
  const total = sessions.reduce((sum, s) => {
    const a = ACTIVITIES[s.type];
    return a ? sum + a.met[s.intensity ?? 1] * weight * (Number(s.minutes) || 0) / 60 : sum;
  }, 0);
  return Math.min(1200, total / 7);
}

export function dailyTargets(profile, exercise, table) {
  const w = profile.weight, female = profile.sex === 'female';
  const rest = 10 * w + 6.25 * profile.height - 5 * profile.age + (female ? -161 : 5);
  const sport = exercisePerDay(exercise, w);
  const kcal = Math.round((rest * DAILY_ACTIVITY[profile.activity ?? 'low'] + sport) * GOALS[profile.goal ?? 'maintain']);
  const hours = (exercise ?? []).reduce((s, e) => s + (Number(e.minutes) || 0) / 60, 0);
  const strength = (exercise ?? []).filter(e => e.type === 'strength').reduce((s, e) => s + (Number(e.minutes) || 0) / 60, 0);
  // 0.83 g/kg is the reference value; plant proteins are slightly less digestible and training raises needs.
  const perKg = Math.min(1.6, 1.0 + 0.04 * Math.min(6, hours) + 0.1 * Math.min(4, strength) + (profile.goal === 'maintain' || !profile.goal ? 0 : 0.1));
  const t = { kcal, sport: Math.round(sport), need: {}, limit: {} };
  for (const n of table.nutrients) {
    if (n.id === 'protein') t.need.protein = perKg * w;
    else if (n.energyShare) t.need[n.id] = kcal * n.energyShare / 100 / 9;
    else if (n.perMJ) t.need[n.id] = kcal * 0.004184 * n.perMJ;
    else if (female && profile.postmenopausal && n.postmenopausal) t.need[n.id] = n.postmenopausal;
    else if (n.under25 && profile.age < 25) t.need[n.id] = n.under25;
    else t.need[n.id] = female ? n.female : n.male;
  }
  for (const l of table.limits) t.limit[l.id] = l.max ?? kcal * l.maxEnergyShare / 100 / (l.id === 'sat' ? 9 : 4);
  return t;
}

/**
 * Nutrients per portion. `known` is the share of ingredient weight with a value,
 * so totals built on incomplete data can be shown as "partly known".
 */
export function recipeNutrition(recipe, foods, keys, retention = {}) {
  const total = Object.fromEntries(keys.map(k => [k, 0])), known = { ...total };
  let freeSugar = 0, weight = 0;
  for (const [id, grams] of recipe.ing) {
    const f = foods.get(id);
    if (!f) continue;
    const counts = id !== 'water' && id !== 'stock' && f.aisle !== 'spice';
    if (counts) weight += grams;
    if (FREE_SUGAR.has(id)) freeSugar += (f.n.sugars ?? 0) * grams / 100;
    const cooked = recipe.cooked && ['veg', 'frozen', 'grain'].includes(f.aisle);
    for (const k of keys) {
      const v = f.n[k];
      if (v == null) continue;
      total[k] += v * grams / 100 * (cooked ? retention[k] ?? 1 : 1);
      if (counts) known[k] += grams;
    }
  }
  const s = recipe.servings || 1;
  for (const k of keys) { total[k] /= s; known[k] = weight ? known[k] / weight : 1; }
  total.freeSugar = freeSugar / s;
  known.freeSugar = 1;
  return { n: total, known };
}

export const PER_WEEK = { daily: 7, weekly: 1, fortnightly: 0.5, monthly: 12 / 52 };

/** Average daily intake from supplements. `times` is the number of doses per schedule period. */
export function supplementsPerDay(list = []) {
  const out = {};
  for (const s of list) {
    if (s.active === false) continue;
    const perDay = PER_WEEK[s.schedule ?? 'daily'] * (Number(s.times) || 1) / 7;
    for (const [k, v] of Object.entries(s.n ?? {})) if (Number(v) > 0) out[k] = (out[k] ?? 0) + Number(v) * perDay;
  }
  return out;
}

/** Compare intake with upper limits. Prescribed supplements get a different message. */
export function upperWarnings(food, supplements, table) {
  const supp = supplementsPerDay(supplements), out = [];
  const check = (k, amount, max, scope) => {
    if (!supp[k] || amount <= max) return;
    const prescribed = supplements.some(s => s.active !== false && s.prescribed && s.n?.[k] > 0);
    out.push({ nutrient: k, amount, max, scope, prescribed });
  };
  for (const [k, max] of Object.entries(table.upper.total)) check(k, (food[k] ?? 0) + (supp[k] ?? 0), max, 'total');
  for (const [k, max] of Object.entries(table.upper.supplementOnly)) check(k, supp[k] ?? 0, max, 'supplement');
  return out;
}

export function foodAllowed(food, prefs) {
  if (!food) return false;
  if (prefs.never?.includes(food.id)) return false;
  if (food.allergens.some(a => prefs.allergens?.includes(a))) return false;
  if (prefs.vegan && (food.allergens.includes('milk') || food.id === 'honey')) return false;
  return true;
}

const NUTS = ['walnut', 'almonds', 'hazelnut', 'pecan', 'pistachio', 'cashew', 'brazil_nut'];
const YOGURTS = ['yogurt', 'greek_yogurt', 'kefir', 'fresh_cheese'];
const REPLACE = {
  milk: ['soy_drink_ca', 'oat_drink', 'almond_drink'], oats: ['oats_gf'], honey: ['maple_syrup'],
  ...Object.fromEntries(YOGURTS.map(k => [k, ['soy_yogurt', 'oat_drink', 'almond_drink']])), ...Object.fromEntries(NUTS.map(k => [k, ['pumpkin_seed', 'sunflower_seed']])),
};

/** Swap excluded staples for a close match. `adapted` lists the changes as [from, to]. */
export function adaptRecipe(recipe, foods, prefs) {
  const adapted = [];
  const ing = recipe.ing.map(([id, ...rest]) => {
    if (foodAllowed(foods.get(id), prefs)) return [id, ...rest];
    const to = REPLACE[id]?.find(x => foodAllowed(foods.get(x), prefs));
    if (to) adapted.push([id, to]);
    return [to ?? id, ...rest];
  });
  return adapted.length ? { ...recipe, ing, adapted } : recipe;
}

export function recipeAllowed(recipe, foods, prefs) {
  return recipe.ing.every(([id]) => foodAllowed(foods.get(id), prefs)) && !prefs.hiddenRecipes?.includes(recipe.id);
}
