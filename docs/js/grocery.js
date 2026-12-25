// Grocery list, sharing text and calendar file. Pure functions.

export const AISLES = {
  veg: 'Vegetables and herbs', fruit: 'Fruit', dairy: 'Dairy, tofu and chilled', bakery: 'Bread and tortillas', grain: 'Grains, pasta and dry pulses',
  cans: 'Tins and jars', frozen: 'Frozen', nuts: 'Nuts, seeds and dried fruit', sauce: 'Sauces', oil: 'Oils', spice: 'Spices and basics', drink: 'Drinks', other: 'Other',
};

/** Grams of each food needed for a plan. Portion size applies to lunches and dinners. */
export function groceries(plan, recipes, foods, { people = 1, pantry = [] } = {}) {
  const need = new Map(), have = new Set(pantry);
  for (const m of plan.meals) {
    const r = recipes.get(m.id);
    if (!r) continue;
    const factor = people * (m.meal === 'lunch' || m.meal === 'dinner' ? plan.portion : 1) / r.servings;
    for (const [id, g] of r.ing) if (id !== 'water') need.set(id, (need.get(id) ?? 0) + g * factor);
  }
  const groups = {};
  for (const [id, grams] of need) {
    const f = foods.get(id);
    if (!f) continue;
    const aisle = AISLES[f.aisle] ? f.aisle : 'other';
    (groups[aisle] ??= []).push({ id, name: f.name, grams, amount: amountText(f, grams), have: have.has(id) });
  }
  for (const list of Object.values(groups)) list.sort((a, b) => a.name.localeCompare(b.name));
  return Object.keys(AISLES).filter(a => groups[a]).map(a => ({ aisle: a, title: AISLES[a], items: groups[a] }));
}

export function amountText(food, grams, exact = false) {
  if (food.id === 'stock') return `${Math.round(grams / 10) * 10} ml`;
  const step = grams < 10 ? 1 : grams < 100 ? 5 : grams < 1000 ? 10 : 50;
  const up = exact ? Math.round : Math.ceil;
  const g = Math.max(1, up(grams / step - (exact ? 0 : 1e-6)) * step);
  const weight = g >= 1000 ? `${(g / 1000).toFixed(2).replace(/\.?0+$/, '')} kg` : `${g} g`;
  if (food.each >= 25 && ['veg', 'fruit', 'bakery'].includes(food.aisle)) {
    const n = grams / food.each;
    const count = exact ? Math.round(n * 2) / 2 : Math.ceil(n - 0.15);
    if (count >= 0.5) return `${String(count).replace('0.5', '½').replace('.5', '½')} (${exact ? weight : `about ${amountText({ ...food, each: 0 }, count * food.each, true)}`})`;
  }
  if (['oil', 'sauce'].includes(food.aisle) && exact) {
    const ml = grams / (food.density || 1);
    if (ml < 60) return ml >= 15 ? `${Math.round(ml / 7.5) / 2} tbsp` : `${Math.max(0.5, Math.round(ml / 2.5) / 2)} tsp`;
  }
  return weight;
}

export function groceryText(groups, { ticked = [], supplements = [] } = {}) {
  const done = new Set(ticked), out = ['Shopping list'];
  for (const g of groups) {
    const items = g.items.filter(i => !i.have && !done.has(i.id));
    if (items.length) out.push('', g.title.toUpperCase(), ...items.map(i => `- ${i.name}: ${i.amount}`));
  }
  if (supplements.length) out.push('', 'RESTOCK', ...supplements.map(s => `- ${s}`));
  return out.join('\n');
}

export function recipeText(recipe, foods, factor = 1) {
  const lines = recipe.ing.filter(([id]) => foods.has(id)).map(([id, g]) => `- ${foods.get(id).name}: ${amountText(foods.get(id), g * factor, true)}`);
  return [recipe.name, `${recipe.minutes} min`, '', ...lines, '', ...recipe.steps.map((s, i) => `${i + 1}. ${s}`)].join('\n');
}

/** Weekly repeating reminder as an iCalendar file. weekday: 0 = Monday. */
export function calendarFile(weekday, time, url, now = new Date()) {
  const [h, m] = time.split(':').map(Number);
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  while ((d.getDay() + 6) % 7 !== weekday || d <= now) d.setDate(d.getDate() + 1);
  const p = n => String(n).padStart(2, '0');
  const local = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(h)}${p(m)}00`;
  const stamp = now.toISOString().replace(/[-:]|\.\d+/g, '');
  const day = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'][weekday];
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Meal planner//EN', 'BEGIN:VEVENT', 'UID:weekly-plan@meal-planner', `DTSTAMP:${stamp}`,
    `DTSTART:${local}`, 'DURATION:PT15M', `RRULE:FREQ=WEEKLY;BYDAY=${day}`, 'SUMMARY:Choose next week\'s meals', `URL:${url}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Choose next week\'s meals', 'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n') + '\r\n';
}
