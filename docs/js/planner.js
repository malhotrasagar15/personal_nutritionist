// Weekly plan generation: seeded random starts improved by local swaps.
import { recipeAllowed, recipeNutrition } from './nutrition.js';

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Days on which to cook, spread over the week unless chosen by the user. */
export function cookDays(settings) {
  const n = Math.max(0, Math.min(7, settings.sessions));
  const chosen = [...new Set(settings.cookDays ?? [])].filter(d => d >= 0 && d < 7).sort((a, b) => a - b);
  if (chosen.length >= n) return chosen.slice(0, n);
  const out = new Set(chosen);
  for (let i = 0; out.size < n && i < 7; i++) out.add(Math.round(i * 7 / n) % 7);
  for (let d = 0; out.size < n; d++) out.add(d);
  return [...out].sort((a, b) => a - b);
}

export const slotKey = (day, meal) => `${day}-${meal}`;

/**
 * Place cooked dishes on lunch and dinner slots. A dish is first eaten at dinner
 * on its cooking day; leftovers fill later slots while they keep (or are frozen).
 * Returns the main slots: { day, meal, session | null, frozen }.
 */
export function layout(sessions, settings) {
  const skip = new Set(settings.skip ?? []);
  const slots = [];
  for (let day = 0; day < 7; day++) for (const meal of ['lunch', 'dinner']) {
    if (!skip.has(slotKey(day, meal))) slots.push({ day, meal, session: null, frozen: false });
  }
  const max = settings.maxRepeats ?? 3;
  const used = sessions.map(() => 0);
  sessions.forEach((s, i) => {
    const slot = slots.find(x => x.day === s.day && x.meal === 'dinner') ?? slots.find(x => x.day === s.day && x.session === null);
    if (slot && slot.session === null) { slot.session = i; used[i]++; }
  });
  let previous = null;
  for (const slot of slots) {
    if (slot.session !== null) { previous = slot.session; continue; }
    const fits = sessions.map((s, i) => i).filter(i => {
      const s = sessions[i], age = slot.day - s.day;
      if (!used[i] || used[i] >= max || age < 0 || (age === 0 && slot.meal === 'lunch')) return false;
      return age <= s.recipe.keeps || s.recipe.freezes;
    });
    // Prefer something different from the previous meal, then whatever expires first.
    fits.sort((a, b) => (a === previous) - (b === previous) || expiry(sessions[a]) - expiry(sessions[b]));
    if (fits.length) {
      const i = fits[0];
      slot.session = i;
      slot.frozen = slot.day - sessions[i].day > sessions[i].recipe.keeps;
      used[i]++;
    }
    previous = slot.session;
  }
  return slots;
}
const expiry = s => s.day + s.recipe.keeps;

export function createPlanner({ foods, recipes, nutrients, limits, retention, wellness, caps = [] }, targets, settings, prefs) {
  const scored = nutrients.filter(n => n.weight > 0);
  const deficient = new Set(prefs.deficient ?? []);
  const keys = [...new Set(['kcal', 'protein', 'carbs', 'fat', 'sat', 'na', 'fibre', ...nutrients.map(n => n.id)])];
  const wellnessFoods = new Set((wellness?.groups ?? []).flatMap(g => g.foods));
  const likes = new Set(prefs.likes ?? []), dislikes = new Set(prefs.dislikes ?? []), useUp = new Set(settings.useUp ?? []);
  const cappedFoods = new Map(caps.map(c => [c.food, c.gramsPerWeek]));

  const info = new Map();
  const keep = new Set(prefs.keep ?? []);
  for (const r of recipes) {
    const allowed = recipeAllowed(r, foods, prefs);
    if (!allowed && !keep.has(r.id)) continue;
    const { n, known } = recipeNutrition(r, foods, keys, retention);
    let taste = prefs.ratings?.[r.id] ? (prefs.ratings[r.id] - 3) * 0.5 : 0, well = 0;
    const fresh = new Set();
    for (const [id, g] of r.ing) {
      const per = g / r.servings;
      if (per >= 5) { if (likes.has(id)) taste += 0.4; if (dislikes.has(id)) taste -= 1; if (useUp.has(id)) taste += 1.2; }
      if (wellnessFoods.has(id) && per >= 3) well++;
      if (foods.get(id).aisle === 'veg') fresh.add(id);
    }
    const core = new Set(r.ing.filter(([id, g]) => g / r.servings >= 25 && !['spice', 'none'].includes(foods.get(id).aisle)).map(([id]) => id));
    const capped = r.ing.filter(([id]) => cappedFoods.has(id)).map(([id, g]) => [id, g / r.servings]);
    info.set(r.id, { r, allowed, core, n, known, taste, well: Math.min(1, well / 5), fresh, capped, vec: [...keys, 'freeSugar'].map(k => n[k]) });
  }
  /** Share of main ingredients two recipes have in common, from 0 to 1. */
  function similarity(a, b) {
    const x = info.get(a).core, y = info.get(b).core;
    let both = 0;
    for (const f of x) if (y.has(f)) both++;
    return both / Math.max(1, x.size + y.size - both);
  }
  const vk = [...keys, 'freeSugar'], at = Object.fromEntries(vk.map((k, i) => [k, i]));
  const all = [...info.values()].filter(x => x.allowed && !x.r.retired);
  const of = meal => all.filter(x => x.r.meal.includes(meal));
  const maxTime = settings.maxMinutes ?? 45;
  const pools = {
    main: of('main').filter(x => x.r.minutes <= maxTime && (x.r.keeps >= 1)),
    quick: of('quick'), breakfast: of('breakfast'), snack: of('snack'),
  };
  if (settings.breakfastTag) {
    const tagged = pools.breakfast.filter(x => x.r.tags?.includes(settings.breakfastTag));
    if (tagged.length) pools.breakfast = tagged;
  }
  const days = cookDays(settings);
  const skip = new Set(settings.skip ?? []);
  const breakfastDays = [0, 1, 2, 3, 4, 5, 6].filter(d => !skip.has(slotKey(d, 'breakfast')));
  const snacksPerDay = settings.snacks ?? 2;
  const eatingShare = countShare();

  /** Share of a full week's food that is eaten at home. */
  function countShare() {
    const w = { breakfast: 0.22, lunch: 0.32, dinner: 0.32 };
    let s = 7 * 0.14;
    for (let d = 0; d < 7; d++) for (const m of Object.keys(w)) if (!skip.has(slotKey(d, m))) s += w[m];
    return s / 7;
  }

  function materialise(genes) {
    const sessions = days.map((day, i) => ({ day, recipe: info.get(genes.main[i]).r }));
    const slots = layout(sessions, settings);
    let q = 0;
    const meals = [];
    for (const s of slots) {
      const id = s.session !== null ? genes.main[s.session] : genes.quick[q++ % genes.quick.length];
      meals.push({ ...s, id, leftover: s.session !== null && s.day !== days[s.session] });
    }
    // Breakfast versions are made in batches of two or three jars.
    breakfastDays.forEach((day, i) => meals.push({ day, meal: 'breakfast', id: genes.breakfast[Math.floor(i * genes.breakfast.length / breakfastDays.length)], session: null }));
    for (let day = 0; day < 7; day++) for (let i = 0; i < snacksPerDay; i++) meals.push({ day, meal: 'snack', index: i, id: genes.snack[(day * snacksPerDay + i) % genes.snack.length], session: null });
    return meals;
  }

  function evaluate(genes) {
    const meals = materialise(genes);
    const fixed = new Float64Array(vk.length), mains = new Float64Array(vk.length);
    const uses = new Map(), dayMain = new Array(7).fill(0), dayFixed = new Array(7).fill(0), cappedTotal = new Map();
    let taste = 0, well = 0;
    for (const m of meals) {
      const x = info.get(m.id), isMain = m.meal === 'lunch' || m.meal === 'dinner', sum = isMain ? mains : fixed;
      for (let i = 0; i < sum.length; i++) sum[i] += x.vec[i];
      (isMain ? dayMain : dayFixed)[m.day] += x.vec[0];
      uses.set(m.id, (uses.get(m.id) ?? 0) + 1);
      taste += isMain ? x.taste : x.taste * 0.3;
      well += x.well;
      for (const [f, g] of x.capped) cappedTotal.set(f, (cappedTotal.get(f) ?? 0) + g);
    }
    // One portion factor for lunches and dinners brings weekly energy to target.
    const wanted = targets.kcal * 7 * eatingShare;
    const portion = mains[0] ? Math.max(0.6, Math.min(1.5, (wanted - fixed[0]) / mains[0])) : 1;
    const total = {};
    vk.forEach((k, i) => { total[k] = (fixed[i] + mains[i] * portion) / 7; });

    let cost = 0;
    for (const n of scored) {
      const need = targets.need[n.id] * eatingShare;
      const short = Math.max(0, 1 - total[n.id] / need);
      const weight = n.weight * (deficient.has(n.id) ? 1.5 : 1);
      cost += weight * (short * 2 + short * short * 4);
    }
    for (const l of limits) {
      const over = Math.max(0, total[l.id] / (targets.limit[l.id] * eatingShare) - 1);
      cost += l.weight * (over + over * over);
    }
    cost += 6 * Math.abs(total.kcal / (targets.kcal * eatingShare) - 1);
    let uneven = 0, eatenDays = 0;
    for (let d = 0; d < 7; d++) {
      if (['breakfast', 'lunch', 'dinner'].some(m => skip.has(slotKey(d, m)))) continue;
      eatenDays++;
      uneven += Math.max(0, Math.abs((dayFixed[d] + dayMain[d] * portion) / targets.kcal - 1) - 0.12);
    }
    if (eatenDays) cost += 1.5 * uneven / eatenDays;
    for (const [id, n] of uses) {
      const x = info.get(id);
      if (x.r.meal.includes('quick') && n > 2) cost += 0.25 * (n - 2);
      if (x.r.meal.includes('snack') && n > 3) cost += 0.12 * (n - 3);
    }
    const shared = new Set(), names = [...new Set(genes.main)];
    let freshTotal = 0;
    for (const id of uses.keys()) for (const f of info.get(id).fresh) { freshTotal++; shared.add(f); }
    cost += 0.02 * Math.max(0, shared.size - 14) - 0.01 * (freshTotal - shared.size);
    cost += 1.5 * (genes.main.length - names.length);
    // Avoid near-identical dishes under different names, and one breakfast all week.
    for (let i = 0; i < names.length; i++) for (let j = 0; j < i; j++) cost += 1.5 * Math.max(0, similarity(names[i], names[j]) - 0.3);
    cost += 0.4 * (genes.breakfast.length - new Set(genes.breakfast).size);
    cost -= 0.05 * taste + 0.02 * well;
    for (const [f, g] of cappedTotal) if (g > cappedFoods.get(f)) cost += 3 * (g / cappedFoods.get(f) - 1);
    return { cost, total, portion, meals };
  }

  const pick = (arr, random) => arr[Math.floor(random() * arr.length)].r.id;

  function optimise(random, { avoid = new Set(), start = null, lock = {}, steps = 2600 } = {}) {
    const avail = kind => { const p = pools[kind].filter(x => !avoid.has(x.r.id)); return p.length >= (kind === 'main' ? 6 : 4) ? p : pools[kind]; };
    const pool = { main: avail('main'), quick: avail('quick'), breakfast: pools.breakfast, snack: pools.snack };
    const size = { main: days.length, quick: 14, breakfast: Math.min(3, Math.max(1, breakfastDays.length)), snack: Math.max(1, 7 * snacksPerDay) };
    const need = ['breakfast', 'snack', 'quick', 'main'].filter(k => size[k] && !pool[k].length);
    if (need.length) throw new Error(`No suitable ${need[0]} recipes with these settings.`);
    let genes = start ? structuredClone(start) : Object.fromEntries(Object.keys(size).map(k => [k, Array.from({ length: size[k] }, () => pick(pool[k], random))]));
    for (const [k, map] of Object.entries(lock)) for (const [i, id] of Object.entries(map)) genes[k][i] = id;
    let best = evaluate(genes);
    const kinds = [];
    if (size.main) kinds.push('main', 'main', 'main');
    kinds.push('quick', 'snack', 'snack', 'breakfast');
    let heat = 0.12;
    let top = { genes: structuredClone(genes), ...best };
    for (let i = 0; i < steps; i++) {
      const k = kinds[Math.floor(random() * kinds.length)], j = Math.floor(random() * size[k]);
      if (lock[k]?.[j]) continue;
      const old = genes[k][j];
      genes[k][j] = pick(pool[k], random);
      if (genes[k][j] === old) continue;
      const next = evaluate(genes);
      if (next.cost < best.cost || random() < Math.exp((best.cost - next.cost) / heat)) {
        best = next;
        if (best.cost < top.cost) top = { genes: structuredClone(genes), ...best };
      } else genes[k][j] = old;
      heat = Math.max(0.002, heat * 0.998);
    }
    return top;
  }

  function finish(result) {
    const { genes, total, portion, meals, cost } = result;
    let weight = 0;
    const known = Object.fromEntries(keys.map(k => [k, 0]));
    for (const m of meals) { const x = info.get(m.id); weight += x.n.kcal; for (const k of keys) known[k] += x.known[k] * x.n.kcal; }
    for (const k of keys) known[k] = weight ? known[k] / weight : 1;
    return { genes, cost, portion: Math.round(portion * 20) / 20, meals, perDay: total, known, days, eatingShare };
  }

  return {
    pools, info, days, evaluate, similarity, targets,
    plans(seed = 1, count = 3) {
      const out = [], avoid = new Set();
      for (let i = 0; i < count; i++) {
        let best = null;
        for (let t = 0; t < 2; t++) {
          const r = optimise(rng(seed * 1000 + i * 10 + t), { avoid });
          if (!best || r.cost < best.cost) best = r;
        }
        out.push(finish(best));
        best.genes.main.forEach(id => avoid.add(id));
        best.meals.filter(m => m.meal === 'lunch' || m.meal === 'dinner').forEach(m => avoid.add(m.id));
      }
      return out;
    },
    /** Re-plan the unlocked parts around locked dishes. */
    refresh(plan, lock, seed) { return finish(optimise(rng(seed), { start: plan.genes, lock, steps: 2600 })); },
    /** Replace one gene and rate alternatives by the resulting week. */
    alternatives(plan, kind, index, limit = 12) {
      const used = new Set(plan.genes[kind]);
      const seen = pools[kind].filter(x => !used.has(x.r.id)).map(x => {
        const genes = structuredClone(plan.genes);
        genes[kind][index] = x.r.id;
        return { id: x.r.id, cost: evaluate(genes).cost };
      });
      return seen.sort((a, b) => a.cost - b.cost).slice(0, limit);
    },
    replace(plan, kind, index, id) {
      const genes = structuredClone(plan.genes);
      genes[kind][index] = id;
      return finish({ genes, ...evaluate(genes) });
    },
    /** Foods that would best close a nutrient gap, per typical 100 kcal. */
    gapFoods(nutrient, limit = 4) {
      return [...foods.values()]
        .filter(f => f.n[nutrient] > 0 && f.n.kcal > 5 && !['spice', 'sauce', 'none', 'drink'].includes(f.aisle) && !prefs.never?.includes(f.id) && !f.allergens.some(a => prefs.allergens?.includes(a)))
        .map(f => ({ id: f.id, name: f.name, v: f.n[nutrient] / Math.max(f.n.kcal, 40) }))
        .sort((a, b) => b.v - a.v).slice(0, limit);
    },
  };
}

/** Index of the gene behind a meal, used for swapping and locking. */
export function geneOf(plan, meal, settings) {
  if (meal.session !== null && meal.session !== undefined && (meal.meal === 'lunch' || meal.meal === 'dinner')) return ['main', meal.session];
  if (meal.meal === 'breakfast') {
    const list = plan.meals.filter(m => m.meal === 'breakfast'), i = list.findIndex(m => m.day === meal.day);
    return ['breakfast', Math.floor(i * plan.genes.breakfast.length / list.length)];
  }
  if (meal.meal === 'snack') return ['snack', (meal.day * (settings.snacks ?? 2) + meal.index) % plan.genes.snack.length];
  const quick = plan.meals.filter(m => (m.meal === 'lunch' || m.meal === 'dinner') && m.session === null);
  return ['quick', quick.findIndex(m => m.day === meal.day && m.meal === meal.meal) % plan.genes.quick.length];
}
