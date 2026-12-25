// User interface: views, events and glue between storage, planner and helpers.
import * as store from './store.js';
import { ACTIVITIES, dailyTargets, indexFoods, recipeNutrition, supplementsPerDay, upperWarnings, foodAllowed, adaptRecipe } from './nutrition.js';
import { createPlanner, geneOf, slotKey } from './planner.js';
import { groceries, groceryText, recipeText, amountText, calendarFile } from './grocery.js';
import { parseLabel, checkLabel, readText, readBarcode, lookupBarcode, validBarcode } from './label.js';

const $ = (sel, el = document) => el.querySelector(sel);
const view = $('#view'), sheet = $('#sheet'), tabs = $('#tabs');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const ALLERGENS = { gluten: 'Gluten', milk: 'Milk', nuts: 'Tree nuts', peanut: 'Peanuts', soy: 'Soy', sesame: 'Sesame', mustard: 'Mustard', celery: 'Celery' };
const LABEL_FIELDS = [['kcal', 'Energy (kcal)'], ['fat', 'Fat (g)'], ['sat', 'Saturated fat (g)'], ['carbs', 'Carbohydrate (g)'], ['sugars', 'Sugar (g)'], ['fibre', 'Fibre (g)'], ['protein', 'Protein (g)'], ['na', 'Sodium (mg)'], ['ca', 'Calcium (mg)'], ['fe', 'Iron (mg)'], ['b12', 'Vitamin B12 (µg)'], ['d', 'Vitamin D (µg)'], ['iodine', 'Iodine (µg)']];
const PRESETS = [
  { key: 'omega3', name: 'Omega-3 capsules', fields: ['epadha'], tip: 'Enter EPA plus DHA in grams from the label, not the total oil weight. Many capsules are fish oil in gelatine; look for algae oil and a plant-based capsule.' },
  { key: 'd', name: 'Vitamin D', fields: ['d'], tip: '1 µg equals 40 IU. Some vitamin D3 comes from sheep wool; lichen-based D3 is plant-based.' },
  { key: 'b12', name: 'Vitamin B12', fields: ['b12'], tip: 'Enter the amount per tablet in µg.' },
  { key: 'multi', name: 'Multivitamin or other', fields: ['d', 'b12', 'b2', 'b6', 'b9', 'c', 'zn', 'fe', 'mg', 'se', 'iodine', 'ca'], tip: 'Enter only what the label lists.' },
];

let S, D = {}, foods, recipes, tab = 'week', page = null, search = '', recipeFilter = 'main', busy = false, wake = null, draft = null;

// ---------- data ----------
async function boot() {
  const names = ['foods', 'recipes', 'targets', 'wellness', 'sources'];
  const loaded = await Promise.all(names.map(n => fetch(`data/${n}.json`).then(r => r.json())));
  names.forEach((n, i) => { D[n] = loaded[i]; });
  S = await store.load();
  reindex();
  render();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

function reindex() {
  foods = indexFoods(D.foods, S.customFoods);
  if (S.prefs.rennet === 'swap') for (const f of foods.values()) if (f.flags.includes('rennet')) f.name = f.id === 'parmesan' ? 'Vegetarian hard cheese (Parmesan style)' : `${f.name} (vegetarian rennet)`;
  const list = [...D.recipes.recipes, ...(S.settings.usePack ? S.packRecipes : []), ...S.ownRecipes];
  // Recipes used by the current week stay readable after their source is removed.
  const known = new Set(list.map(r => r.id));
  for (const p of [S.plan, ...(S.options ?? [])]) for (const r of p?.recipes ?? []) if (!known.has(r.id)) { known.add(r.id); list.push({ ...r, retired: true }); }
  const swaps = new Map(S.customFoods.filter(f => f.basedOn).map(f => [f.basedOn, f.id]));
  recipes = new Map(list.map(r => [r.id, adaptRecipe({ ...r, ing: r.ing.map(([id, ...rest]) => [swaps.get(id) ?? id, ...rest]) }, foods, S.prefs)]));
}
const sourceRecipes = ids => [...D.recipes.recipes, ...S.packRecipes, ...S.ownRecipes, ...(S.plan?.recipes ?? [])].filter((r, i, all) => ids.has(r.id) && all.findIndex(x => x.id === r.id) === i);
const planRecipes = plan => sourceRecipes(new Set(plan.meals.map(m => m.id)));
let saving = Promise.resolve();
function persist() { saving = saving.catch(() => {}).then(() => store.save(S)).catch(() => toast('Could not save. Free some storage and try again.')); return saving; }

const targets = () => dailyTargets(S.profile, S.plan?.exercise ?? S.checkin.exercise, D.targets);
const planTargets = () => dailyTargets(S.profile, S.checkin.exercise, D.targets);
const keyList = () => [...new Set(['kcal', 'carbs', 'fat', 'sat', 'na', 'sugars', ...D.targets.nutrients.map(n => n.id)])];
const nutrient = id => D.targets.nutrients.find(n => n.id === id) ?? { id, name: id, unit: '' };
const lower = s => s[0].toLowerCase() + s.slice(1);
const fmt = (v, digits) => { const d = digits ?? (v >= 100 ? 0 : v >= 10 ? 0 : v >= 1 ? 1 : 2); return Number(v).toFixed(d).replace(/\.0+$/, ''); };

function startDate() {
  const d = new Date(); d.setHours(12, 0, 0, 0);
  if (S.checkin.start !== 'today') d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
  return d;
}
const weekday = d => (d.getDay() + 6) % 7;
const isoDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseDate = s => new Date(`${s}T12:00:00`);
const dayName = (start, i) => DAYS[(weekday(start) + i) % 7];

function plannerInput() {
  const start = startDate(), offset = weekday(start);
  const settings = { ...S.settings, cookDays: S.settings.cookDays.map(d => (d - offset + 7) % 7), skip: S.checkin.skip, useUp: S.checkin.useUp };
  const recent = S.history[0]?.mains ?? [];
  const mains = [...recipes.values()].filter(r => r.meal.includes('main')).length;
  const prefs = { ...S.prefs, hiddenRecipes: [...S.prefs.hiddenRecipes, ...(mains > 30 ? recent : [])], deficient: S.conditions.map(c => c.nutrient) };
  const data = { foods: [...foods], recipes: [...recipes.values()], nutrients: D.targets.nutrients, limits: D.targets.limits, retention: D.targets.retention, wellness: D.wellness.focuses[S.settings.wellness], caps: D.wellness.caps };
  return { data, targets: planTargets(), settings, prefs };
}

let worker, jobs = 0;
function runPlanner(message) {
  return new Promise((ok, fail) => {
    const id = ++jobs;
    worker ??= new Worker(new URL('./planner.worker.js', import.meta.url), { type: 'module' });
    worker.onerror = () => { worker = null; fail(new Error('Planning failed. Reload the app and try again.')); };
    const onMessage = ({ data }) => {
      if (data.id !== id) return;
      worker?.removeEventListener('message', onMessage);
      data.error ? fail(new Error(data.error)) : ok(data.result);
    };
    worker.addEventListener('message', onMessage);
    worker.postMessage({ ...message, id });
  });
}

function localPlanner(plan) {
  const { data, prefs } = plannerInput();
  prefs.hiddenRecipes = S.prefs.hiddenRecipes;
  // Dishes already in the plan stay usable even if a food was excluded later.
  prefs.keep = plan.meals.map(m => m.id);
  return createPlanner({ ...data, foods }, dailyTargets(S.profile, plan.exercise, D.targets), plan.settings, prefs);
}

// ---------- small helpers ----------
let toastTimer;
const toastBox = $('#toast');
function toast(text) { const t = toastBox; (sheet.open ? sheet : document.body).append(t); t.textContent = text; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 3200); }
async function share(title, text) {
  if (navigator.share) { try { await navigator.share({ title, text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(text); toast('Copied. Paste it wherever you like.'); } catch { openSheet(`<h1>${esc(title)}</h1><textarea readonly rows="16">${esc(text)}</textarea>`); }
}
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function openSheet(html) { sheet.innerHTML = `<div class="row between"><span></span><button data-act="close-sheet">Close</button></div>${html}`; if (!sheet.open) sheet.showModal(); sheet.scrollTop = 0; }
const closeSheet = () => { if (sheet.open) sheet.close(); };
const chip = (act, value, label, on, extra = '') => `<button type="button" class="chip" data-act="${act}" data-v="${esc(value)}" aria-pressed="${!!on}" ${extra}>${esc(label)}</button>`;
const select = (name, options, value) => `<select name="${name}">${Object.entries(options).map(([k, l]) => `<option value="${esc(k)}" ${String(value) === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
const range = (a, b) => Object.fromEntries(Array.from({ length: b - a + 1 }, (_, i) => [a + i, a + i]));
const toggleIn = (list, v) => { const i = list.indexOf(v); i < 0 ? list.push(v) : list.splice(i, 1); };

// ---------- views ----------
const ICONS = {
  week: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>', shop: '<path d="M4 8h16l-1.5 12h-13zM8 8a4 4 0 0 1 8 0"/>',
  recipes: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM9 9h6M9 13h6"/>', foods: '<path d="M12 8c-5-4-9 0-8 5s4 8 8 7c4 1 7-2 8-7s-3-9-8-5zM12 8c0-3 1-4 3-5"/>',
  you: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-5 4-7 8-7s7 2 8 7"/>',
};
function applyTheme() {
  document.documentElement.dataset.theme = S.settings.theme;
  $('meta[name=theme-color]').content = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
}
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (S) applyTheme(); });
function render() {
  applyTheme();
  if (!S.profile) { tabs.hidden = true; view.innerHTML = setupView(true); return; }
  tabs.hidden = false;
  tabs.innerHTML = Object.entries({ week: 'Week', shop: 'Shop', recipes: 'Recipes', foods: 'Foods', you: 'You' }).map(([k, l]) => `<button data-act="tab" data-v="${k}" ${tab === k ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[k]}</svg>${l}</button>`).join('');
  view.innerHTML = (page ? { checkin: checkinView, options: optionsView, profile: () => setupView(false), product: productView, recipeForm: recipeFormView, supplement: supplementView }[page]() : { week: weekView, shop: shopView, recipes: recipesView, foods: foodsView, you: youView }[tab]());
}
function go(p, t) { page = p; if (t) tab = t; render(); scrollTo(0, 0); view.focus({ preventScroll: true }); }

function setupView(first) {
  const p = S.profile ?? {}, s = S.settings;
  return `<h1>${first ? 'Plan a week that covers what you need' : 'Your details'}</h1>
  <p class="soft">${first ? 'A few details set your nutrition targets. Everything stays on this device.' : 'Used only to calculate your targets.'}</p>
  <form id="setup">
  <div class="card"><div class="grid2">
    <label class="field">Sex<span class="hint"> (for nutrient targets)</span>${select('sex', { '': 'Choose', male: 'Male', female: 'Female' }, p.sex ?? '')}</label>
    <label class="field">Age<input name="age" type="number" inputmode="numeric" min="18" max="100" required value="${esc(p.age)}"></label>
    <label class="field">Weight (kg)<input name="weight" type="number" inputmode="decimal" step="0.1" min="35" max="250" required value="${esc(p.weight)}"></label>
    <label class="field">Height (cm)<input name="height" type="number" inputmode="numeric" min="130" max="220" required value="${esc(p.height)}"></label></div>
    <label class="check"><input type="checkbox" name="postmenopausal" ${p.postmenopausal ? 'checked' : ''}>After menopause (changes the iron target)</label>
    <label class="field">Everyday activity, without sport${select('activity', { low: 'Mostly sitting', medium: 'On my feet part of the day', high: 'Physical work' }, p.activity ?? 'low')}</label>
    <label class="field">Goal${select('goal', { maintain: 'Keep my weight', lose: 'Lose weight slowly', gain: 'Gain weight or muscle' }, p.goal ?? 'maintain')}</label>
    <p class="hint">For adults. Pregnancy and breastfeeding have different needs and are not covered.</p></div>
  ${first ? `<h2>Food</h2><div class="card"><p class="small soft">All recipes are vegetarian and egg-free.</p>
    <label class="check"><input type="checkbox" name="vegan">No milk products either</label>
    <p><b>Allergies or intolerances</b></p><div class="chips">${Object.entries(ALLERGENS).map(([k, l]) => chip('allergen', k, l, S.prefs.allergens.includes(k))).join('')}</div>
    <label class="field">Wellness focus${select('wellness', { none: 'None', men: "Men's wellness", women: "Women's wellness" }, s.wellness)}</label></div>
  <h2>Cooking</h2><div class="card"><div class="grid2">
    <label class="field">Cooking sessions a week${select('sessions', range(1, 7), s.sessions)}</label>
    <label class="field">Longest recipe${select('maxMinutes', { 25: '25 min', 35: '35 min', 45: '45 min', 60: '60 min' }, s.maxMinutes)}</label>
    <label class="field">People eating${select('people', range(1, 6), s.people)}</label></div>
    <p class="hint">Other meals use leftovers or quick 10–15 minute dishes. Breakfast is overnight oats in changing versions; you can change this later.</p></div>
  <h2>Supplements you take</h2><div class="card">${PRESETS.map(x => `<label class="check"><input type="checkbox" name="supp" value="${x.key}">${x.name}</label>`).join('')}<p class="hint">You will add the amounts from the label next.</p></div>` : ''}
  <p class="small soft">General nutrition information, not medical advice.</p>
  <div class="actions"><button class="primary" type="submit">${first ? 'Continue' : 'Save'}</button>${first ? '<button type="button" data-act="restore">Restore a backup</button>' : '<button type="button" data-act="back">Cancel</button>'}</div></form>`;
}

function backupHint() {
  if (!S.history.length && !S.customFoods.length && !S.ownRecipes.length) return '';
  const days = S.lastBackup ? (Date.now() - S.lastBackup) / 864e5 : Infinity;
  return days > 21 ? `<div class="note row between wrap"><span class="grow">Your data exists only on this device. Save a backup file now and then.</span><button data-act="backup">Back up</button></div>` : '';
}

function weekView() {
  if (!S.plan) return `<h1>Plan your week</h1><p class="soft">Answer a short check-in, then choose between three plans.</p>${incompleteSupplements()}
    ${S.options ? '<div class="note row between wrap"><span class="grow">Three plans are waiting for you.</span><button data-act="page" data-v="options">See them</button></div>' : ''}
    <div class="actions"><button class="primary" data-act="page" data-v="checkin">Start check-in</button></div>
    ${S.packRecipes.length ? '' : '<p class="soft small">Have a recipe pack file? Import it under Recipes first for more variety.</p>'}`;
  const plan = S.plan, start = parseDate(plan.start), end = new Date(start); end.setDate(end.getDate() + 6);
  const over = new Date() > new Date(end.getTime() + 432e5);
  const f = d => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return `<h1>${f(start)} – ${f(end)}</h1><p class="soft">Cook on ${plan.days.map(d => dayName(start, d)).join(', ') || 'no days'}. Portion size for main meals: ${fmt(plan.portion)}× the recipe's.</p>
  ${over ? '<div class="note row between wrap"><span class="grow">This week is over.</span><button class="primary" data-act="page" data-v="checkin">Plan the next one</button></div>' : ''}${backupHint()}${incompleteSupplements()}
  ${supplementChecklist()}
  <div class="actions"><button data-act="coverage">Nutrient coverage</button><button data-act="page" data-v="checkin">Plan a new week</button></div>
  ${dayList(plan, true)}`;
}

function incompleteSupplements() {
  const list = S.supplements.filter(s => s.active !== false && !Object.values(s.n).some(v => v > 0));
  return list.length ? `<div class="note warn row between wrap"><span class="grow">Add the amounts for: ${esc(list.map(s => s.name).join(', '))}.</span><button data-act="edit-supp" data-v="${esc(list[0].id)}">Add</button></div>` : '';
}

function supplementChecklist() {
  const list = S.supplements.filter(s => s.active !== false);
  if (!list.length) return '';
  const now = new Date(), today = isoDate(now);
  const period = s => s.schedule === 'monthly' ? today.slice(0, 7) : s.schedule === 'daily' ? today : `w${Math.floor((now.getTime() / 864e5 + 3) / (s.schedule === 'fortnightly' ? 14 : 7))}`;
  return `<div class="card"><h3>Supplements</h3>${list.map(s => { const k = `${s.id}|${period(s)}`; return `<label class="check"><input type="checkbox" data-act="taken" data-v="${esc(k)}" ${S.taken[k] ? 'checked' : ''}><span>${esc(s.name)} <span class="hint">${s.times > 1 ? `${s.times} times ` : ''}${s.schedule === 'fortnightly' ? 'every two weeks' : s.schedule}</span></span></label>`; }).join('')}</div>`;
}

function dayList(plan, editable) {
  const start = parseDate(plan.start), order = { breakfast: 0, lunch: 1, dinner: 2, snack: 3 };
  return Array.from({ length: 7 }, (_, d) => {
    const meals = plan.meals.filter(m => m.day === d).sort((a, b) => order[a.meal] - order[b.meal] || (a.index ?? 0) - (b.index ?? 0));
    return `<section class="day"><h2>${dayName(start, d)}</h2><div class="card">${meals.map(m => {
      const r = recipes.get(m.id), i = plan.meals.indexOf(m);
      const label = m.leftover ? (m.frozen ? 'From the freezer' : 'Leftovers') : m.session !== null ? 'Cook today' : m.meal === 'lunch' || m.meal === 'dinner' ? `Quick, ${r?.minutes ?? 10} min` : '';
      return `<div class="meal"><span class="when">${m.meal[0].toUpperCase() + m.meal.slice(1)}</span><span><button class="name" data-act="recipe" data-v="${esc(m.id)}" data-plan="${editable ? 1 : ''}">${esc(r?.name ?? 'Removed recipe')}</button>${label ? `<br><span class="small soft">${label}</span>` : ''}</span>${editable ? `<button data-act="swap" data-v="${i}" aria-label="Swap ${esc(r?.name)}">Swap</button>` : ''}</div>`;
    }).join('') || '<p class="soft">Eating out</p>'}</div></section>`;
  }).join('');
}

function coverageRows(plan) {
  const t = dailyTargets(S.profile, plan.exercise, D.targets), supp = supplementsPerDay(S.supplements);
  return D.targets.nutrients.map(n => {
    const need = t.need[n.id] * plan.eatingShare, food = (plan.perDay[n.id] ?? 0) / need, extra = (supp[n.id] ?? 0) / t.need[n.id];
    return { n, need: t.need[n.id], food, extra, total: food + extra, known: n.supplement ? 1 : plan.known[n.id] ?? 1 };
  });
}

function coverageHtml(plan) {
  const rows = coverageRows(plan), t = dailyTargets(S.profile, plan.exercise, D.targets);
  const low = rows.filter(r => r.total < 0.9 && r.known >= 0.7);
  const planner = localPlanner(plan);
  const foodPer = Object.fromEntries(Object.entries(plan.perDay).map(([k, v]) => [k, v / plan.eatingShare]));
  const warnings = upperWarnings(foodPer, S.supplements, D.targets);
  return `<h1>Nutrient coverage</h1><p class="soft">Average over the week${plan.eatingShare < 0.99 ? ', for the meals you eat at home' : ''}. Target: ${t.kcal} kcal a day${t.sport ? `, including ${t.sport} kcal for exercise` : ''}. This plan: ${Math.round(plan.perDay.kcal / plan.eatingShare)} kcal.</p>
  <p class="small key"><span><i></i>Food</span><span><i class="supp"></i>Supplements</span><span><i class="short"></i>Food, below 90%</span></p>
  ${warnings.map(w => { const n = nutrient(w.nutrient); return `<div class="note warn">${esc(n.name)}: about ${fmt(w.amount)} ${n.unit} a day${w.scope === 'supplement' ? ' from supplements' : ''}, above the general upper limit of ${fmt(w.max)} ${n.unit}. ${w.prescribed ? 'You marked this as prescribed, so follow your prescription.' : 'Check the amounts you entered, or ask a doctor or pharmacist.'}</div>`; }).join('')}
  <div class="card">${rows.map(r => {
    const a = Math.min(100, r.food * 100), b = Math.min(100 - a, r.extra * 100), short = r.total < 0.9;
    return `<div class="bar"><span>${esc(r.n.name)}${r.known < 0.7 ? '<br><span class="hint">partly known</span>' : ''}</span><span class="track" role="img" aria-label="${Math.round(r.food * 100)}% from food, ${Math.round(r.extra * 100)}% from supplements"><i class="${short ? 'short' : ''}" style="width:${a}%"></i>${b > 0 ? `<i class="supp" style="width:${b}%"></i>` : ''}</span><b>${r.total > 9.99 ? '>999' : Math.round(r.total * 100)}%</b></div>`;
  }).join('')}</div>
  ${low.length ? `<h2>Where food falls short</h2><div class="card">${low.map(r => {
    if (r.n.id === 'epadha') return '<p><b>Omega-3 (EPA + DHA)</b>: found in fish and algae. On this diet an algae oil capsule is the usual source.</p>';
    if (r.n.id === 'd') return '<p><b>Vitamin D</b>: very little in food. Fortified milk or drinks help a bit; most of it comes from sun or a supplement.</p>';
    if (r.n.id === 'b12') return '<p><b>Vitamin B12</b>: from milk, yogurt, cheese and fortified foods. A supplement is the reliable way to cover it.</p>';
    return `<p><b>${esc(r.n.name)}</b>: ${esc(planner.gapFoods(r.n.id).map(f => f.name.toLowerCase()).join(', '))}.</p>`;
  }).join('')}</div>` : ''}
  <h2>Limits</h2><div class="card">${D.targets.limits.map(l => { const v = plan.perDay[l.id] / plan.eatingShare, m = t.limit[l.id]; return `<div class="row between"><span>${esc(l.name)}<br><span class="hint">${esc(l.note)}</span></span><b>${fmt(v)} of ${fmt(m)} ${l.unit}${v > m * 1.1 ? ' – high' : ''}</b></div>`; }).join('')}</div>
  <p class="small soft">“Partly known” means the food tables lack this value for many ingredients, so the true amount is probably higher. Cooking losses are estimated. Zinc is set higher because whole grains and pulses reduce absorption.</p>`;
}

function checkinView() {
  const start = startDate(), c = S.checkin, s = S.settings;
  return `<h1>Weekly check-in</h1><p class="soft">Three plans follow, built around your answers.</p>
  <h2>Which week?</h2><div class="chips">${chip('start', 'monday', 'From next Monday', c.start !== 'today')}${chip('start', 'today', 'From today', c.start === 'today')}</div>
  <h2>Exercise in the past week</h2><div class="card">${c.exercise.map((e, i) => `<div class="item"><span>${esc(ACTIVITIES[e.type].label)}, ${['easy', 'moderate', 'hard'][e.intensity]}</span><span class="amt">${e.minutes} min</span><button class="icon" data-act="del-exercise" data-v="${i}" aria-label="Remove">✕</button></div>`).join('') || '<p class="soft">Nothing added. Skip this if you rested.</p>'}
    <form id="exercise"><div class="grid2"><label>Type${select('type', Object.fromEntries(Object.entries(ACTIVITIES).map(([k, a]) => [k, a.label])), 'strength')}</label><label>Intensity${select('intensity', { 0: 'Easy', 1: 'Moderate', 2: 'Hard' }, 1)}</label><label>Total minutes in the week<input name="minutes" type="number" inputmode="numeric" min="5" max="3000" required></label><button type="submit" style="align-self:end">Add</button></div></form></div>
  <h2>Cooking</h2><div class="card"><div class="grid2"><label class="field">Sessions this week${select('sessions', range(1, 7), s.sessions)}</label><label class="field">Longest recipe${select('maxMinutes', { 25: '25 min', 35: '35 min', 45: '45 min', 60: '60 min' }, s.maxMinutes)}</label></div>
    <b>Preferred cooking days</b> <span class="hint">optional</span><div class="chips">${DAYS.map((d, i) => chip('cookday', i, d.slice(0, 3), s.cookDays.includes(i))).join('')}</div></div>
  <h2>Meals you will eat elsewhere</h2><div class="card table"><table><tr><td></td>${Array.from({ length: 7 }, (_, d) => `<th scope="col">${dayName(start, d).slice(0, 2)}</th>`).join('')}</tr>${['breakfast', 'lunch', 'dinner'].map(m => `<tr><th scope="row" style="text-align:left">${m[0].toUpperCase() + m.slice(1)}</th>${Array.from({ length: 7 }, (_, d) => `<td><input type="checkbox" data-act="skip" data-v="${slotKey(d, m)}" aria-label="${dayName(start, d)} ${m}" ${c.skip.includes(slotKey(d, m)) ? 'checked' : ''}></td>`).join('')}</tr>`).join('')}</table></div>
  <h2>Anything to use up?</h2><div class="card"><div class="chips">${c.useUp.map(id => chip('useup', id, `${foods.get(id)?.name ?? id} ✕`, true)).join('')}</div>${foodPicker('useup-add', 'Add a food')}</div>
  <div class="actions"><button class="primary" data-act="make-plans" ${busy ? 'disabled' : ''}>${busy ? 'Planning…' : 'Show three plans'}</button><button data-act="back">Cancel</button></div>`;
}
const foodPicker = (act, label) => `<label>${label}<input type="search" list="foodlist" data-pick="${act}" placeholder="Type a food" autocomplete="off"></label><datalist id="foodlist">${[...foods.values()].filter(f => f.aisle !== 'none').map(f => `<option value="${esc(f.name)}">`).join('')}</datalist>`;
const foodByName = name => [...foods.values()].find(f => f.name.toLowerCase() === name.trim().toLowerCase());

/** Every dish in a plan, grouped by how it is prepared, with the days it is eaten. */
function planMeals(plan) {
  const start = parseDate(plan.start), day = d => dayName(start, d).slice(0, 3);
  const main = m => m.meal === 'lunch' || m.meal === 'dinner';
  const list = (title, meals, detail) => {
    const byDish = new Map();
    for (const m of [...meals].sort((a, b) => a.day - b.day || (a.meal === 'dinner') - (b.meal === 'dinner'))) byDish.set(m.id, [...(byDish.get(m.id) ?? []), m]);
    return byDish.size ? `<h3>${title}</h3><ul class="plain">${[...byDish].map(([id, ms]) => `<li class="item"><span class="grow"><button class="link" data-act="recipe" data-v="${esc(id)}">${esc(recipes.get(id)?.name)}</button><br><span class="small soft">${detail(ms, recipes.get(id))}</span></span></li>`).join('')}</ul>` : '';
  };
  const when = ms => ms.map(m => `${day(m.day)} ${m.meal}`).join(', ');
  const days = ms => [...new Set(ms.map(m => day(m.day)))].join(', ');
  return `<div class="meals">${list('You cook', plan.meals.filter(m => main(m) && m.session !== null), (ms, r) => {
    const later = ms.filter(m => m.leftover);
    return `Cook ${day(plan.days[ms[0].session])}, ${r?.minutes} min${later.length ? `. Leftovers: ${when(later)}` : ''}`;
  })}${list('Quick meals, made fresh', plan.meals.filter(m => main(m) && m.session === null), (ms, r) => `${r?.minutes} min each time: ${when(ms)}`)}
  ${list('Breakfasts', plan.meals.filter(m => m.meal === 'breakfast'), days)}</div>
  <details class="meals"><summary>Snacks</summary>${list('', plan.meals.filter(m => m.meal === 'snack'), days).replace('<h3></h3>', '')}</details>`;
}

function optionsView() {
  if (!S.options) return checkinView();
  return `<h1>Choose a plan</h1><p class="soft">On days without leftovers you make a quick meal. You can swap any meal after choosing.</p>
  ${S.options.map((p, i) => {
    const rows = coverageRows(p), low = rows.filter(r => r.total < 0.9 && r.known >= 0.7);
    return `<div class="card"><h2 style="margin-top:0">Plan ${'ABC'[i]}</h2>${planMeals(p)}
    <p class="small">${rows.length - low.length} of ${rows.length} nutrients on target.${low.length ? ` Low: ${esc(low.map(r => `${r.n.name} ${Math.round(r.total * 100)}%`).join(', '))}.` : ''}</p>
    <div class="actions" style="margin-bottom:0"><button class="primary" data-act="choose" data-v="${i}">Choose plan ${'ABC'[i]}</button><button data-act="preview" data-v="${i}">See the week</button></div></div>`;
  }).join('')}
  <div class="actions"><button data-act="make-plans" ${busy ? 'disabled' : ''}>${busy ? 'Planning…' : 'Three different plans'}</button><button data-act="page" data-v="checkin">Change answers</button></div>`;
}

const groceryGroups = () => groceries(S.plan, recipes, foods, { people: S.settings.people, pantry: S.pantry });
function shopView() {
  if (!S.plan) return '<h1>Shopping list</h1><p class="soft">Choose a weekly plan first; the list is built from it.</p><div class="actions"><button class="primary" data-act="page" data-v="checkin">Start check-in</button></div>';
  const groups = groceryGroups(), have = groups.flatMap(g => g.items.filter(i => i.have));
  return `<h1>Shopping list</h1><p class="soft">For ${S.settings.people} ${S.settings.people > 1 ? 'people' : 'person'}, one week.</p>
  <div class="actions"><button class="primary" data-act="share-list">Share list</button><button data-act="share-recipes">Share recipes</button></div>
  ${groups.map(g => { const items = g.items.filter(i => !i.have); return items.length ? `<h2>${g.title}</h2><div class="card">${items.map(i => `<div class="item ${S.ticked.includes(i.id) ? 'done' : ''}"><input type="checkbox" id="t-${esc(i.id)}" data-act="tick" data-v="${esc(i.id)}" ${S.ticked.includes(i.id) ? 'checked' : ''}><label class="t" for="t-${esc(i.id)}">${esc(i.name)}</label><span class="amt">${i.amount}</span><button class="link small" data-act="pantry" data-v="${esc(i.id)}">Have it</button></div>`).join('')}</div>` : ''; }).join('')}
  ${S.supplements.some(s => s.restock) ? `<h2>Restock</h2><div class="card">${S.supplements.filter(s => s.restock).map(s => `<div class="item">${esc(s.name)}</div>`).join('')}</div>` : ''}
  ${have.length ? `<h2>Already at home</h2><div class="card"><p class="hint">These stay off future lists until you put them back.</p><div class="chips">${have.map(i => chip('pantry', i.id, `${i.name} ✕`, false)).join('')}</div></div>` : ''}`;
}

const isOwn = r => S.ownRecipes.some(x => x.id === r.id);
function recipesView() {
  const q = search.toLowerCase();
  const list = [...recipes.values()].filter(r => r.meal.includes(recipeFilter) && (!q || r.name.toLowerCase().includes(q) || r.ing.some(([id]) => foods.get(id)?.name.toLowerCase().includes(q)))).sort((a, b) => isOwn(b) - isOwn(a) || a.name.localeCompare(b.name));
  return `<h1>Recipes</h1><div class="actions"><button data-act="page" data-v="recipeForm">Add my own</button><button data-act="import-pack">${S.packRecipes.length ? 'Replace recipe pack' : 'Import recipe pack'}</button></div>
  ${S.packRecipes.length ? `<label class="check"><input type="checkbox" data-act="use-pack" ${S.settings.usePack ? 'checked' : ''}>Use the imported pack (${S.packRecipes.length} recipes)</label>` : ''}
  <input type="search" id="search" placeholder="Search by name or ingredient" aria-label="Search recipes" value="${esc(search)}">
  <div class="chips" style="margin-top:12px">${Object.entries({ main: 'Main dishes', quick: 'Quick meals', breakfast: 'Breakfast', snack: 'Snacks' }).map(([k, l]) => chip('rfilter', k, l, recipeFilter === k)).join('')}</div>
  <p class="small soft">${list.length} recipes</p><div class="card">${list.slice(0, 120).map(r => `<div class="item"><button class="link grow" data-act="recipe" data-v="${esc(r.id)}">${esc(r.name)}</button><span class="amt small">${S.prefs.hiddenRecipes.includes(r.id) ? 'hidden' : `${r.minutes} min`}</span></div>`).join('') || '<p class="soft">Nothing found.</p>'}</div>${list.length > 120 ? '<p class="small soft">Showing the first 120. Search to narrow down.</p>' : ''}`;
}

/** Factor from recipe amounts to what the plan needs, and the number of portions. */
function planScale(r) {
  const n = S.plan?.meals.filter(m => m.id === r.id).length ?? 0;
  if (!n) return null;
  const main = r.meal.includes('main') || r.meal.includes('quick');
  const portions = (r.meal.includes('main') ? n : 1) * S.settings.people;
  return { portions, factor: portions * (main ? S.plan.portion : 1) / r.servings };
}
let cookScale = 1;
function recipeSheet(id, inPlan) {
  const r = recipes.get(id);
  if (!r) return;
  const scale = inPlan ? planScale(r) : null, factor = cookScale = scale?.factor ?? 1;
  const { n } = recipeNutrition(r, foods, keyList(), D.targets.retention), t = targets(), size = scale && (r.meal.includes('main') || r.meal.includes('quick')) ? S.plan.portion : 1;
  const top = D.targets.nutrients.filter(x => !['protein', 'fibre'].includes(x.id)).map(x => [x, n[x.id] * size / t.need[x.id]]).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const rating = S.prefs.ratings[r.id] ?? 0;
  openSheet(`<h1>${esc(r.name)}</h1><p class="soft">${r.minutes} min · ${scale ? `amounts for ${scale.portions} portion${scale.portions > 1 ? 's' : ''} in your plan` : `${r.servings} serving${r.servings > 1 ? 's' : ''}`}${r.meal.includes('main') ? ` · keeps ${r.keeps} day${r.keeps > 1 ? 's' : ''}${r.freezes ? ', freezes well' : ''}` : ''}</p>
  <p><span class="tag">${Math.round(n.kcal * size)} kcal</span><span class="tag">${Math.round(n.protein * size)} g protein</span><span class="tag">${Math.round(n.fibre * size)} g fibre</span></p>
  <p class="small soft">Per portion, rich in ${top.map(([x, v]) => `${esc(lower(x.name))} (${Math.round(v * 100)}% of a day)`).join(', ')}.</p>
  ${r.adapted ? `<div class="note">Adapted to your food rules: ${r.adapted.map(([a, b]) => `${esc(foods.get(b).name.toLowerCase())} instead of ${esc(foods.get(a).name.toLowerCase())}`).join(', ')}.</div>` : ''}
  <h2>Ingredients</h2><ul class="plain">${r.ing.filter(([f]) => f !== 'water').map(([f, g]) => `<li class="item"><span>${esc(foods.get(f)?.name ?? f)}</span><span class="amt">${foods.get(f) ? amountText(foods.get(f), g * factor, true) : ''}</span></li>`).join('')}</ul>
  <h2>Steps</h2>${r.pack && factor !== 1 ? `<p class="small soft">Amounts mentioned in the steps are for ${r.servings} servings. Use the list above.</p>` : ''}<ol class="steps">${r.steps.map(s => `<li>${esc(s)}</li>`).join('')}</ol>
  ${r.url && /^https:\/\//.test(r.url) ? `<p class="small"><a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">Original recipe</a></p>` : ''}
  <p><b>Your rating</b></p><div class="chips">${[1, 2, 3, 4, 5].map(v => chip('rate', `${v}|${r.id}`, `${v}`, rating === v, `aria-label="${v} of 5"`)).join('')}</div>
  <div class="actions"><button class="primary" data-act="cook" data-v="${esc(r.id)}">Cook step by step</button><button data-act="share-recipe" data-v="${esc(r.id)}">Share</button><button data-act="hide-recipe" data-v="${esc(r.id)}">${S.prefs.hiddenRecipes.includes(r.id) ? 'Allow in plans' : 'Never plan this'}</button>${S.ownRecipes.some(x => x.id === r.id) ? `<button data-act="del-recipe" data-v="${esc(r.id)}">Delete</button>` : ''}</div>`);
}

function cookView(r, i) {
  let el = $('.cook');
  if (!el) { el = document.createElement('div'); el.className = 'cook'; document.body.append(el); }
  const last = i === r.steps.length - 1;
  el.innerHTML = `<div><div class="row between"><span class="soft">Step ${i + 1} of ${r.steps.length}</span><button data-act="cook-end">Finish</button></div><h1>${esc(r.name)}</h1><p class="step">${esc(r.steps[i])}</p>
  <details ${i === 0 ? 'open' : ''}><summary>Ingredients</summary><ul class="plain">${r.ing.filter(([f]) => f !== 'water').map(([f, g]) => `<li class="item"><span>${esc(foods.get(f)?.name ?? f)}</span><span class="amt">${foods.get(f) ? amountText(foods.get(f), g * cookScale, true) : ''}</span></li>`).join('')}</ul></details></div>
  <div class="foot"><button data-act="cook" data-v="${esc(r.id)}" data-step="${i - 1}" ${i ? '' : 'disabled'}>Back</button><button class="primary" data-act="${last ? 'cook-end' : 'cook'}" data-v="${esc(r.id)}" data-step="${i + 1}">${last ? 'Done' : 'Next'}</button></div>`;
  el.scrollTop = 0;
}
async function keepAwake(on) {
  try { if (on && !wake) wake = await navigator.wakeLock?.request('screen'); else if (!on) { await wake?.release(); wake = null; } } catch { wake = null; }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && $('.cook')) { wake = null; keepAwake(true); } });

function foodsView() {
  const q = search.toLowerCase(), list = [...foods.values()].filter(f => f.aisle !== 'none' && (!q ? S.customFoods.some(c => c.id === f.id) || prefOf(f.id) : f.name.toLowerCase().includes(q))).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 60);
  const focus = D.wellness.focuses[S.settings.wellness];
  return `<h1>Foods</h1><p class="soft">Say what you like or never eat, and add products from a label.</p>
  <div class="actions"><button class="primary" data-act="new-product">Add a product</button></div>
  <input type="search" id="search" placeholder="Search ${foods.size - 1} foods" aria-label="Search foods" value="${esc(search)}">
  <h2>${q ? 'Results' : 'Your choices'}</h2><div class="card">${list.map(f => `<div class="item"><button class="link grow" data-act="food" data-v="${esc(f.id)}">${esc(f.name)}</button>${f.custom ? '<span class="tag">yours</span>' : ''}<select data-act="foodpref" data-v="${esc(f.id)}" aria-label="Preference for ${esc(f.name)}" style="width:auto;margin:0">${Object.entries({ '': 'Neutral', likes: 'Like', dislikes: 'Dislike', never: 'Never' }).map(([k, l]) => `<option value="${k}" ${prefOf(f.id) === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`).join('') || `<p class="soft">${q ? 'Nothing found.' : 'Search for a food to set a preference.'}</p>`}</div>
  ${focus ? `<h2>${esc(focus.label)}</h2><p class="small soft">Recipes with these foods get a small advantage, never at the cost of your weekly targets.</p>${focus.groups.map(g => `<div class="card"><h3>${esc(g.title)}</h3><p>${esc(g.why)}</p><p class="small">${esc(g.foods.map(id => foods.get(id)?.name).filter(Boolean).join(', '))}</p><p class="small soft">${esc(g.evidence)} ${g.sources.map(s => `<a href="${D.sources.sources[s].url}" target="_blank" rel="noopener noreferrer">Source</a>`).join(' ')}</p></div>`).join('')}${focus.note ? `<p class="small soft">${esc(focus.note)}</p>` : ''}${S.settings.wellness === 'men' ? `<p class="small soft">${esc(D.wellness.caps[0].why)}</p>` : ''}` : ''}`;
}
const prefOf = id => ['likes', 'dislikes', 'never'].find(k => S.prefs[k].includes(id)) ?? '';

function foodSheet(id) {
  const f = foods.get(id), rows = [['kcal', 'Energy', 'kcal'], ['protein', 'Protein', 'g'], ['carbs', 'Carbohydrate', 'g'], ['fat', 'Fat', 'g'], ['sat', 'Saturated fat', 'g'], ...D.targets.nutrients.filter(n => n.id !== 'protein').map(n => [n.id, n.name, n.unit]), ['na', 'Sodium', 'mg']];
  openSheet(`<h1>${esc(f.name)}</h1><p class="soft">Per 100 g${f.each ? `. One piece is about ${fmt(f.each)} g` : ''}.</p><div class="card">${rows.map(([k, l, u]) => `<div class="row between"><span>${l}</span><b>${f.n[k] == null ? '<span class="soft">unknown</span>' : `${fmt(f.n[k])} ${u}`}</b></div>`).join('')}</div>${f.custom ? `<div class="actions"><button data-act="edit-product" data-v="${esc(id)}">Edit</button><button data-act="del-product" data-v="${esc(id)}">Delete</button></div>` : ''}`);
}

function productView() {
  const p = draft ??= { n: {}, allergens: [] };
  return `<h1>${p.id ? 'Edit product' : 'Add a product'}</h1><p class="soft">Upload a picture of the nutrition table or the barcode, then check the numbers. The picture is read on this device and not stored.</p>
  <div class="card"><label class="field">Picture of the nutrition table<input type="file" accept="image/*" data-file="label"></label>
  <label class="field">Picture of the barcode<input type="file" accept="image/*" data-file="barcode"></label>
  <form id="barcode" class="row"><label class="grow">or type the barcode<input name="code" inputmode="numeric" autocomplete="off" value="${esc(p.barcode)}"></label><button type="submit" style="align-self:end">Look up</button></form>
  <p class="hint">Looking up sends only the barcode number to Open Food Facts.</p><p id="progress" class="small" role="status"></p></div>
  ${p.warning ? `<div class="note warn">${esc(p.warning)}</div>` : ''}
  <form id="product"><div class="card"><label class="field">Name<input name="name" required maxlength="80" value="${esc(p.name)}"></label>
  <p><b>Values per 100 g or 100 ml</b> <span class="hint">Leave empty if the label does not say.</span></p><div class="grid2">${LABEL_FIELDS.map(([k, l]) => `<label class="field">${l}<input name="n_${k}" type="number" inputmode="decimal" step="any" min="0" value="${esc(p.n[k])}" ${['kcal', 'protein', 'fat', 'carbs'].includes(k) ? 'required' : ''}></label>`).join('')}</div>
  <label class="field">Replace this ingredient in recipes <span class="hint">optional; vitamins missing on the label are taken from it</span><input name="based" list="foodlist" autocomplete="off" value="${esc(foods.get(p.basedOn)?.name)}"></label><datalist id="foodlist">${[...D.foods.foods].filter(f => f.aisle !== 'none').map(f => `<option value="${esc(foods.get(f.id).name)}">`).join('')}</datalist>
  <p><b>Contains</b></p><div class="chips">${Object.entries(ALLERGENS).map(([k, l]) => chip('p-allergen', k, l, p.allergens.includes(k))).join('')}</div>
  <label class="check"><input type="checkbox" name="veg" required ${p.id ? 'checked' : ''}>I checked: no meat, fish, egg or gelatine</label>
  <div id="checks"></div></div><div class="actions"><button class="primary" type="submit">Save product</button><button type="button" data-act="back">Cancel</button></div></form>`;
}

function recipeFormView() {
  draft ??= { ing: [] };
  return `<h1>Add my own recipe</h1><p class="soft">It stays on this device and can appear in your plans.</p><form id="ownrecipe"><div class="card">
  <label class="field">Name<input name="name" required maxlength="100" value="${esc(draft.name)}"></label>
  <div class="grid2"><label class="field">Servings${select('servings', range(1, 8), draft.servings ?? 2)}</label><label class="field">Minutes<input name="minutes" type="number" inputmode="numeric" min="1" max="240" required value="${esc(draft.minutes ?? 30)}"></label>
  <label class="field">Use as${select('meal', { main: 'Main dish', quick: 'Quick meal', breakfast: 'Breakfast', snack: 'Snack' }, draft.meal ?? 'main')}</label><label class="field">Keeps (days)${select('keeps', range(1, 5), draft.keeps ?? 2)}</label></div>
  <label class="check"><input type="checkbox" name="freezes" ${draft.freezes ? 'checked' : ''}>Freezes well</label><label class="check"><input type="checkbox" name="cooked" ${draft.cooked === false ? '' : 'checked'}>Cooked</label></div>
  <h2>Ingredients</h2><div class="card">${draft.ing.map(([id, g], i) => `<div class="item"><span>${esc(foods.get(id)?.name)}</span><span class="amt">${g} g</span><button type="button" class="icon" data-act="del-ing" data-v="${i}" aria-label="Remove">✕</button></div>`).join('') || '<p class="soft">Add each ingredient with its weight for all servings.</p>'}
  <div class="grid2">${foodPicker('none', 'Food')}<label>Amount<input id="ingamount" inputmode="decimal" autocomplete="off" placeholder="150 g, 2 tbsp, 3"></label></div><div class="actions"><button type="button" data-act="add-ing">Add ingredient</button></div></div>
  <h2>Steps</h2><div class="card"><label>One step per line<textarea name="steps" required>${esc(draft.steps)}</textarea></label></div>
  <div class="actions"><button class="primary" type="submit">Save recipe</button><button type="button" data-act="back">Cancel</button></div></form>`;
}

/** "150 g", "2 tbsp", "1 cup" or a plain count to grams. */
function amountToGrams(text, f) {
  const m = text.trim().replace(',', '.').match(/^(\d+(?:\.\d+)?|\d+\/\d+)\s*([a-zA-Z]*)$/);
  if (!m) return null;
  const v = m[1].includes('/') ? m[1].split('/').reduce((a, b) => a / b) : Number(m[1]), u = m[2].toLowerCase();
  const ml = { ml: 1, l: 1000, tsp: 5, tbsp: 15, cup: 240, cups: 240 }[u];
  if (u === 'g') return v;
  if (u === 'kg') return v * 1000;
  if (ml) return v * ml * (f.density || 1);
  return u ? null : f.each ? v * f.each : v;
}

function supplementView() {
  const s = draft, preset = PRESETS.find(p => p.key === s.preset) ?? PRESETS[3];
  return `<h1>${esc(s.name || 'Supplement')}</h1><div class="note">${esc(preset.tip)}</div><form id="supplement"><div class="card"><label class="field">Name<input name="name" required maxlength="60" value="${esc(s.name)}"></label>
  <p><b>Amount in one dose</b></p><div class="grid2">${preset.fields.map(k => `<label class="field">${esc(nutrient(k).name)} (${nutrient(k).unit})<input name="n_${k}" type="number" inputmode="decimal" step="any" min="0" value="${esc(s.n[k])}"></label>`).join('')}</div>
  ${preset.fields.includes('d') ? '<label class="field">Vitamin D in IU <span class="hint">fills the µg field</span><input id="iu" type="number" inputmode="numeric" min="0"></label>' : ''}${s.preset === 'omega3' ? '<p class="hint">Example of the unit: 300 mg is 0.3 g.</p>' : ''}
  <div class="grid2"><label class="field">Doses${select('times', range(1, 7), s.times ?? 1)}</label><label class="field">per${select('schedule', { daily: 'day', weekly: 'week', fortnightly: 'two weeks', monthly: 'month' }, s.schedule ?? 'daily')}</label></div>
  <label class="check"><input type="checkbox" name="prescribed" ${s.prescribed ? 'checked' : ''}>Prescribed by a doctor</label><label class="check"><input type="checkbox" name="active" ${s.active === false ? '' : 'checked'}>I am taking this now</label><label class="check"><input type="checkbox" name="restock" ${s.restock ? 'checked' : ''}>Running low: add to the shopping list</label></div>
  <div class="actions"><button class="primary" type="submit">Save</button>${S.supplements.some(x => x.id === s.id) ? '<button type="button" data-act="del-supp">Delete</button>' : ''}<button type="button" data-act="back">Cancel</button></div></form>`;
}

function youView() {
  const p = S.profile, t = targets(), s = S.settings, due = S.conditions.filter(c => c.retest && c.retest <= isoDate(new Date()));
  return `<h1>You</h1><div class="card row between"><span class="grow">${p.age} years, ${p.weight} kg, ${p.height} cm<br><span class="soft small">Target ${t.kcal} kcal and ${Math.round(t.need.protein)} g protein a day</span></span><button data-act="page" data-v="profile">Edit</button></div>
  ${due.map(c => `<div class="note warn">Time to retest: ${esc(nutrient(c.nutrient).name)}.</div>`).join('')}
  <h2>Supplements</h2><div class="card">${S.supplements.map(x => `<div class="item"><button class="link grow" data-act="edit-supp" data-v="${esc(x.id)}">${esc(x.name)}</button><span class="amt small">${x.active === false ? 'paused' : Object.entries(x.n).filter(([, v]) => v > 0).map(([k, v]) => `${v} ${nutrient(k).unit}`).slice(0, 2).join(', ') || 'amount missing'}</span></div>`).join('')}
    <div class="chips">${PRESETS.map(x => chip('add-supp', x.key, `+ ${x.name}`, false)).join('')}</div></div>
  <h2>Known deficiencies</h2><div class="card">${S.conditions.map((c, i) => `<div class="item"><span class="grow">${esc(nutrient(c.nutrient).name)}<br><span class="hint">${[c.value && `result ${esc(c.value)}`, c.date && `tested ${esc(c.date)}`, c.retest && `retest ${esc(c.retest)}`].filter(Boolean).join(', ')}</span></span><button class="icon" data-act="del-condition" data-v="${i}" aria-label="Remove">✕</button></div>`).join('')}
    <details><summary>Add a deficiency</summary><form id="condition"><div class="grid2"><label class="field">Nutrient${select('nutrient', Object.fromEntries(D.targets.nutrients.map(n => [n.id, n.name])), 'b12')}</label><label class="field">Result <span class="hint">optional</span><input name="value" maxlength="30"></label><label class="field">Test date<input name="date" type="date"></label><label class="field">Retest on<input name="retest" type="date"></label></div><button type="submit">Add</button></form></details>
    <p class="hint" style="margin-top:10px">Daily targets keep levels steady; they do not correct a deficiency. Ask your doctor which dose you need and enter it above as prescribed. The planner gives foods with this nutrient a light preference.</p></div>
  <h2>Food rules</h2><div class="card"><label class="check"><input type="checkbox" data-set="prefs.vegan" ${S.prefs.vegan ? 'checked' : ''}>No milk products</label>
    <b>Allergies or intolerances</b><div class="chips">${Object.entries(ALLERGENS).map(([k, l]) => chip('allergen', k, l, S.prefs.allergens.includes(k))).join('')}</div>
    <label class="field">Cheeses made with animal rennet <span class="hint">such as Parmesan</span>${select('rennet', { swap: 'Use a vegetarian version', ok: 'Fine for me' }, S.prefs.rennet).replace('<select', '<select data-set="prefs.rennet"')}</label></div>
  <h2>Planning</h2><div class="card"><div class="grid2">${[['people', 'People eating', range(1, 6)], ['maxRepeats', 'Same dish at most', { 1: '1 time', 2: '2 times', 3: '3 times', 4: '4 times', 5: '5 times' }], ['snacks', 'Snacks a day', range(0, 3)], ['wellness', 'Wellness focus', { none: 'None', men: "Men's", women: "Women's" }], ['breakfastTag', 'Breakfast', { oats: 'Overnight oats', '': 'Any breakfast recipe' }]].map(([k, l, o]) => `<label class="field">${l}${select(k, o, s[k]).replace('<select', `<select data-set="settings.${k}"`)}</label>`).join('')}</div><p class="hint">Changes apply to the next plan. Coffee and milk reduce iron absorption, so iron-rich dishes are planned for lunch and dinner; keep coffee about an hour away from them.</p></div>
  <h2>Appearance</h2><div class="card"><label>Theme${select('theme', { dark: 'Dark', light: 'Light', auto: 'Same as my phone' }, s.theme).replace('<select', '<select data-set="settings.theme"')}</label></div>
  <h2>Weekly reminder</h2><div class="card"><div class="grid2"><label>Day${select('reminderDay', Object.fromEntries(DAYS.map((d, i) => [i, d])), s.reminderDay).replace('<select', '<select data-set="settings.reminderDay"')}</label><label>Time<input type="time" data-set="settings.reminderTime" value="${esc(s.reminderTime)}"></label></div><div class="actions"><button data-act="calendar">Add to my calendar</button></div></div>
  <h2>Your data</h2><div class="card"><p>Stored only on this device${S.lastBackup ? `. Last backup: ${new Date(S.lastBackup).toLocaleDateString()}` : ''}.</p><div class="actions"><button data-act="backup">Save backup</button><button data-act="restore">Restore backup</button><button data-act="erase">Erase everything</button></div></div>
  <h2>Sources</h2><div class="card small"><p>Targets and limits come from EFSA. Food values come from the tables below, partly converted.</p><ul>${Object.values(D.sources.sources).map(x => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.title)}</a></li>`).join('')}</ul><p>General nutrition information, not medical advice.</p></div>`;
}

// ---------- actions ----------
async function makePlans() {
  if (busy) return;
  busy = true; render();
  try {
    const input = plannerInput(), start = isoDate(startDate());
    const plans = await runPlanner({ ...input, seed: Math.floor(Math.random() * 1e6) + 1 });
    S.options = plans.map(p => ({ ...p, start, settings: input.settings, exercise: structuredClone(S.checkin.exercise), recipes: planRecipes(p) }));
    persist(); page = 'options';
  } catch (e) { toast(e.message); }
  busy = false; render(); scrollTo(0, 0);
}

function swapSheet(i) {
  const meal = S.plan.meals[i], [kind, index] = geneOf(S.plan, meal, S.plan.settings), alt = localPlanner(S.plan).alternatives(S.plan, kind, index, 12);
  openSheet(`<h1>Swap ${esc(recipes.get(meal.id)?.name)}</h1><p class="soft">Best fits for your week come first.${kind === 'main' ? ' This changes every meal made from this dish.' : kind === 'breakfast' ? ' This changes the whole batch.' : ''}</p><div class="card">${alt.map(a => `<div class="item"><button class="link grow" data-act="do-swap" data-kind="${kind}" data-index="${index}" data-v="${esc(a.id)}">${esc(recipes.get(a.id).name)}</button><span class="amt small">${recipes.get(a.id).minutes} min</span></div>`).join('') || '<p class="soft">No alternatives with your settings.</p>'}</div>`);
}

const pickFile = accept => new Promise(ok => {
  const i = Object.assign(document.createElement('input'), { type: 'file', accept });
  i.onchange = () => ok(i.files[0]); i.click();
});

const ACTIONS = {
  tab: v => { tab = v; search = ''; draft = null; go(null); },
  page: v => { draft = null; go(v); },
  back: () => { draft = null; go(null); },
  'close-sheet': closeSheet,
  allergen: (v, el) => { toggleIn(S.prefs.allergens, v); el.setAttribute('aria-pressed', S.prefs.allergens.includes(v)); reindex(); if (S.profile) persist(); },
  start: v => { S.checkin.start = v; S.checkin.skip = []; persist(); render(); },
  'del-exercise': v => { S.checkin.exercise.splice(v, 1); persist(); render(); },
  cookday: v => { toggleIn(S.settings.cookDays, Number(v)); persist(); render(); },
  skip: v => { toggleIn(S.checkin.skip, v); persist(); },
  useup: v => { toggleIn(S.checkin.useUp, v); persist(); render(); },
  'make-plans': makePlans,
  preview: v => openSheet(`<h1>Plan ${'ABC'[v]}</h1>${dayList(S.options[v], false)}`),
  choose: v => {
    if (S.plan) { S.history.unshift({ start: S.plan.start, mains: S.plan.genes.main }); S.history.length = Math.min(S.history.length, 12); }
    S.plan = S.options[v]; S.options = null; S.ticked = []; S.checkin = { ...S.checkin, exercise: [], skip: [], useUp: [] };
    persist(); go(null, 'week'); toast('Plan saved. Your shopping list is ready.');
  },
  coverage: () => openSheet(coverageHtml(S.plan)),
  recipe: (v, el) => recipeSheet(v, el.dataset.plan),
  swap: v => swapSheet(Number(v)),
  'do-swap': (v, el) => {
    const next = localPlanner(S.plan).replace(S.plan, el.dataset.kind, Number(el.dataset.index), v);
    S.plan = { ...S.plan, ...next }; S.plan.recipes = planRecipes(S.plan); persist(); closeSheet(); render(); toast('Swapped. The shopping list is updated.');
  },
  taken: (v, el) => { if (el.checked) S.taken[v] = 1; else delete S.taken[v]; const keys = Object.keys(S.taken); if (keys.length > 200) delete S.taken[keys[0]]; persist(); },
  tick: v => { toggleIn(S.ticked, v); persist(); render(); $(`#t-${CSS.escape(v)}`)?.focus({ preventScroll: true }); },
  pantry: v => { toggleIn(S.pantry, v); persist(); render(); },
  'share-list': () => share('Shopping list', groceryText(groceryGroups(), { ticked: S.ticked, supplements: S.supplements.filter(s => s.restock).map(s => s.name) })),
  'share-recipes': () => {
    const ids = [...new Set(S.plan.meals.filter(m => m.meal !== 'snack').map(m => m.id))].filter(id => recipes.has(id));
    openSheet(`<h1>Share recipes</h1><form id="sharerecipes">${ids.map(id => `<label class="check"><input type="checkbox" name="r" value="${esc(id)}" ${recipes.get(id).meal.includes('main') ? 'checked' : ''}>${esc(recipes.get(id).name)}</label>`).join('')}<div class="actions"><button class="primary" type="submit">Share selected</button></div></form>`);
  },
  'share-recipe': v => share(recipes.get(v).name, recipeText(recipes.get(v), foods, cookScale)),
  cook: (v, el) => { closeSheet(); keepAwake(true); cookView(recipes.get(v), Number(el.dataset.step ?? 0)); },
  'cook-end': () => { $('.cook')?.remove(); keepAwake(false); },
  rate: v => { const [n, id] = v.split(/\|(.*)/); S.prefs.ratings[id] = Number(n); persist(); sheet.querySelectorAll('[data-act=rate]').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === v)); },
  'hide-recipe': v => { toggleIn(S.prefs.hiddenRecipes, v); persist(); closeSheet(); render(); toast(S.prefs.hiddenRecipes.includes(v) ? 'It will not be planned again.' : 'It can be planned again.'); },
  rfilter: v => { recipeFilter = v; render(); },
  'use-pack': (v, el) => { S.settings.usePack = el.checked; reindex(); persist(); render(); },
  'import-pack': async () => {
    const file = await pickFile('.json,application/json');
    if (!file) return;
    try {
      const { recipes: list, skipped } = store.parsePack(await file.text(), foods);
      S.packRecipes = list; S.settings.usePack = true; reindex(); await persist(); render(); toast(`${list.length} recipes imported${skipped ? `, ${skipped} skipped` : ''}.`);
    } catch (e) { toast(e.message); }
  },
  'del-recipe': v => { if (S.plan?.meals.some(m => m.id === v)) return toast('This recipe is in your current plan. Swap it first.'); S.ownRecipes = S.ownRecipes.filter(r => r.id !== v); reindex(); persist(); closeSheet(); render(); },
  'add-ing': () => {
    const f = foodByName($('[data-pick=none]').value), g = f && amountToGrams($('#ingamount').value, f);
    if (!f) return toast('Choose a food from the list. You can add missing products under Foods.');
    if (!g) return toast('Enter an amount such as 150 g, 2 tbsp or 3.');
    keepDraft(); draft.ing.push([f.id, Math.round(g * 10) / 10]); render(); $('[data-pick=none]').focus();
  },
  'del-ing': v => { keepDraft(); draft.ing.splice(v, 1); render(); },
  food: foodSheet,
  'new-product': () => { draft = { n: {}, allergens: [] }; go('product'); },
  'edit-product': v => { draft = structuredClone(S.customFoods.find(f => f.id === v)); closeSheet(); go('product'); },
  'del-product': v => { if (S.ownRecipes.some(r => r.ing.some(([id]) => id === v))) return toast('One of your recipes uses this product.'); S.customFoods = S.customFoods.filter(f => f.id !== v); reindex(); persist(); closeSheet(); render(); },
  'p-allergen': (v, el) => { toggleIn(draft.allergens, v); el.setAttribute('aria-pressed', draft.allergens.includes(v)); },
  'add-supp': v => { const p = PRESETS.find(x => x.key === v); draft = { id: `s${Date.now()}`, preset: v, name: p.name, n: {} }; go('supplement'); },
  'edit-supp': v => { draft = structuredClone(S.supplements.find(s => s.id === v)); go('supplement', 'you'); },
  'del-supp': () => { S.supplements = S.supplements.filter(s => s.id !== draft.id); persist(); draft = null; go(null); },
  'del-condition': v => { S.conditions.splice(v, 1); persist(); render(); },
  calendar: () => download('meal-plan-reminder.ics', calendarFile(Number(S.settings.reminderDay), S.settings.reminderTime, location.href.split(/[?#]/)[0]), 'text/calendar'),
  backup: async () => {
    const name = `meal-planner-backup-${isoDate(new Date())}.json`, text = store.exportBackup(S);
    download(name, text, 'application/json'); S.lastBackup = Date.now(); await persist(); render(); toast('Backup saved to your downloads.');
  },
  restore: async () => {
    const file = await pickFile('.json,application/json');
    if (!file) return;
    try {
      const next = store.parseBackup(await file.text());
      if (S.profile && !confirm('Replace everything on this device with the backup?')) return;
      S = next; reindex(); await persist(); go(null, 'week'); toast('Backup restored.');
    } catch (e) { toast(e.message); }
  },
  erase: async () => { if (!confirm('Erase your profile, plans, products and recipes from this device? This cannot be undone without a backup.')) return; await saving; await store.wipe(); S = structuredClone(store.EMPTY); reindex(); tab = 'week'; go(null); },
};
function keepDraft() { const f = new FormData($('#ownrecipe')); Object.assign(draft, { name: f.get('name'), servings: f.get('servings'), minutes: f.get('minutes'), meal: f.get('meal'), keeps: f.get('keeps'), freezes: !!f.get('freezes'), cooked: !!f.get('cooked'), steps: f.get('steps') }); }
function keepProduct() { const f = new FormData($('#product')); draft.name = f.get('name'); for (const [k] of LABEL_FIELDS) { const v = f.get(`n_${k}`); if (v === '') delete draft.n[k]; else draft.n[k] = Number(v); } const b = foodByName(f.get('based') ?? ''); draft.basedOn = b?.id; }

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled || el.tagName === 'SELECT') return;
  ACTIONS[el.dataset.act]?.(el.dataset.v, el);
});
sheet.addEventListener('click', e => { if (e.target === sheet) closeSheet(); });

document.addEventListener('change', async e => {
  const el = e.target;
  if (el.dataset.set) {
    const [a, b] = el.dataset.set.split('.');
    S[a][b] = el.type === 'checkbox' ? el.checked : /^\d+$/.test(el.value) ? Number(el.value) : el.value;
    reindex(); persist(); return render();
  }
  if (el.dataset.act === 'foodpref') {
    for (const k of ['likes', 'dislikes', 'never']) S.prefs[k] = S.prefs[k].filter(x => x !== el.dataset.v);
    if (el.value) S.prefs[el.value].push(el.dataset.v);
    reindex(); return persist();
  }
  if (page === 'checkin' && ['sessions', 'maxMinutes'].includes(el.name)) { S.settings[el.name] = Number(el.value); return persist(); }
  if (el.dataset.pick === 'useup-add') { const f = foodByName(el.value); if (f) { toggleIn(S.checkin.useUp, f.id); persist(); render(); } return; }
  if (el.dataset.file && el.files[0]) return readImage(el.dataset.file, el.files[0]);
});
document.addEventListener('input', e => {
  if (e.target.id === 'search') { search = e.target.value; const at = e.target.selectionStart; render(); const s = $('#search'); s.focus(); s.setSelectionRange(at, at); }
  if (e.target.id === 'iu') $('[name=n_d]').value = e.target.value ? Number(e.target.value) / 40 : '';
  if (e.target.name?.startsWith('n_') && $('#product')) showChecks();
});
function showChecks() { keepProduct(); $('#checks').innerHTML = checkLabel(draft.n).map(w => `<div class="note warn">${esc(w)}</div>`).join(''); }

async function readImage(kind, file) {
  const status = t => { const p = $('#progress'); if (p) p.textContent = t; };
  keepProduct();
  try {
    if (kind === 'barcode') {
      status('Reading the barcode…');
      const code = await readBarcode(file);
      if (!code) return status('No barcode found. Try a sharper, straight picture, or type the number.');
      return await fromBarcode(code);
    }
    status('Preparing the text reader. The first time this downloads about 10 MB…');
    const text = await readText(file, p => status(`Reading… ${Math.round(p * 100)}%`)), n = parseLabel(text);
    if (page !== 'product') return;
    if (!Object.keys(n).length) return status('No values recognised. Try a closer, sharper picture, or type them in.');
    draft.n = { ...draft.n, ...n }; render(); showChecks();
    status(`${Object.keys(n).length} values read. Compare every number with the label, and use the “per 100 g” column.`);
  } catch (e) { status(e.message || 'The picture could not be read.'); }
}
async function fromBarcode(code) {
  const status = t => { const p = $('#progress'); if (p) p.textContent = t; };
  if (!validBarcode(code)) return status('This is not a valid barcode number. Check the digits.');
  status('Looking up the product…');
  try {
    const p = await lookupBarcode(code);
    if (page !== 'product') return;
    draft.barcode = code;
    if (!p) return status(`Product ${code} is not in the database. Enter the values from the label.`);
    Object.assign(draft, { name: p.name || draft.name, n: { ...draft.n, ...p.n }, allergens: p.allergens, warning: p.warning });
    render(); showChecks(); $('#progress').textContent = 'Found. These values were entered by volunteers, so compare them with the label.';
  } catch (e) { status(navigator.onLine ? e.message : 'You are offline. Enter the values from the label.'); }
}

document.addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, f = new FormData(form), num = k => Number(f.get(k));
  if (form.id === 'setup') {
    if (!f.get('sex')) return toast('Choose which nutrient targets to use.');
    const first = !S.profile;
    S.profile = { sex: f.get('sex'), age: num('age'), weight: num('weight'), height: num('height'), activity: f.get('activity'), goal: f.get('goal'), postmenopausal: !!f.get('postmenopausal') };
    if (first) {
      S.prefs.vegan = !!f.get('vegan');
      Object.assign(S.settings, { wellness: f.get('wellness'), sessions: num('sessions'), maxMinutes: num('maxMinutes'), people: num('people') });
      S.supplements = f.getAll('supp').map(k => ({ id: `s-${k}`, preset: k, name: PRESETS.find(p => p.key === k).name, n: {}, times: 1, schedule: 'daily' }));
      navigator.storage?.persist?.().catch(() => {});
    }
    reindex(); persist(); go(null, first ? 'week' : 'you');
  }
  if (form.id === 'exercise') { S.checkin.exercise.push({ type: f.get('type'), intensity: num('intensity'), minutes: num('minutes') }); persist(); render(); }
  if (form.id === 'condition') { S.conditions = [...S.conditions.filter(c => c.nutrient !== f.get('nutrient')), Object.fromEntries(f)]; persist(); render(); }
  if (form.id === 'supplement') {
    const n = {}; for (const [k, v] of f) if (k.startsWith('n_') && Number(v) > 0) n[k.slice(2)] = Number(v);
    const next = { ...draft, name: f.get('name').trim(), n, times: num('times'), schedule: f.get('schedule'), prescribed: !!f.get('prescribed'), active: !!f.get('active'), restock: !!f.get('restock') };
    const i = S.supplements.findIndex(s => s.id === next.id);
    i < 0 ? S.supplements.push(next) : S.supplements[i] = next;
    draft = null; persist(); go(null);
  }
  if (form.id === 'barcode') { keepProduct(); fromBarcode(f.get('code').replace(/\D/g, '')); }
  if (form.id === 'product') {
    keepProduct();
    const { warning, ...p } = draft;
    if (f.get('based') && !p.basedOn) return toast('Choose the replaced ingredient from the list, or leave it empty.');
    const missing = (foods.get(p.basedOn)?.allergens ?? []).filter(a => !p.allergens.includes(a));
    if (missing.length && !confirm(`${foods.get(p.basedOn).name} contains ${missing.map(a => ALLERGENS[a].toLowerCase()).join(', ')}, but this is not marked for your product. Is your product free of it?`)) return;
    p.id ??= `c${Date.now()}`; p.name = p.name.trim(); p.aisle = foods.get(p.basedOn)?.aisle ?? 'other';
    S.customFoods = [...S.customFoods.filter(x => x.id !== p.id), p];
    reindex(); persist(); draft = null; go(null, 'foods'); toast('Product saved.');
  }
  if (form.id === 'ownrecipe') {
    keepDraft();
    if (!draft.ing.length) return toast('Add at least one ingredient.');
    const r = { id: `o${Date.now()}`, name: draft.name.trim(), meal: [draft.meal], servings: Number(draft.servings), minutes: Number(draft.minutes), keeps: Number(draft.keeps), freezes: draft.freezes, cooked: draft.cooked, tags: draft.meal === 'breakfast' ? ['oats'] : [], ing: draft.ing, steps: draft.steps.split('\n').map(s => s.trim()).filter(Boolean) };
    S.ownRecipes.push(r); reindex(); persist(); draft = null; recipeFilter = r.meal[0]; go(null, 'recipes'); toast(r.ing.every(([id]) => foodAllowed(foods.get(id), S.prefs)) ? 'Recipe saved.' : 'Recipe saved, but it contains a food you excluded, so it will not be planned.');
  }
  if (form.id === 'sharerecipes') { const ids = f.getAll('r'); closeSheet(); if (ids.length) share('Recipes', ids.map(id => recipeText(recipes.get(id), foods, planScale(recipes.get(id))?.factor ?? 1)).join('\n\n———\n\n')); }
});

boot().catch(e => { console.error(e); view.innerHTML = '<h1>The app could not start</h1><p>Reload the page. If this keeps happening, your browser may block local storage, for example in private mode.</p>'; });
