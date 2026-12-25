// Local persistence in IndexedDB, plus backup and restore.

const DB = 'meal-planner', STORE = 'state';
let handle;

function open() {
  handle ??= new Promise((ok, fail) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => { handle = undefined; fail(r.error); };
  });
  return handle;
}
async function run(mode, fn) {
  const db = await open();
  return new Promise((ok, fail) => {
    const tx = db.transaction(STORE, mode), req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => ok(req?.result);
    tx.onerror = tx.onabort = () => fail(tx.error);
  });
}

export const EMPTY = {
  version: 1, profile: null, prefs: { allergens: [], never: [], likes: [], dislikes: [], vegan: false, rennet: 'swap', hiddenRecipes: [], ratings: {} },
  settings: { sessions: 3, cookDays: [], maxMinutes: 45, maxRepeats: 3, snacks: 2, people: 1, breakfastTag: 'oats', wellness: 'none', theme: 'dark', reminderDay: 5, reminderTime: '10:00', usePack: true },
  supplements: [], conditions: [], checkin: { exercise: [], skip: [], useUp: [] }, pantry: ['salt', 'black_pepper'],
  customFoods: [], ownRecipes: [], packRecipes: [], options: null, plan: null, ticked: [], taken: {}, history: [], lastBackup: null,
};

export async function load() {
  const s = await run('readonly', st => st.get('main'));
  return merge(s ?? {});
}
export const save = state => run('readwrite', st => st.put(structuredClone(state), 'main'));
export const wipe = () => run('readwrite', st => st.delete('main'));

function merge(s) {
  const base = structuredClone(EMPTY);
  for (const k of Object.keys(base)) if (s[k] !== undefined) {
    base[k] = base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) && s[k] ? { ...base[k], ...s[k] } : s[k];
  }
  return base;
}

export const exportBackup = state => JSON.stringify({ format: 'meal-planner-backup', saved: new Date().toISOString(), state });

export function parseBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('This file is not a valid backup.'); }
  if (data?.format !== 'meal-planner-backup' || typeof data.state !== 'object' || !data.state) throw new Error('This file is not a backup from this app.');
  return merge(data.state);
}

/** Validate an imported recipe pack; recipes with unknown foods are skipped. */
export function parsePack(text, foods) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('This file is not a valid recipe pack.'); }
  if (data?.format !== 'recipe-pack' || !Array.isArray(data.recipes)) throw new Error('This file is not a recipe pack.');
  const good = [];
  for (const r of data.recipes) {
    const ok = typeof r.id === 'string' && typeof r.name === 'string' && r.servings > 0 && Array.isArray(r.steps) && r.steps.every(s => typeof s === 'string')
      && Array.isArray(r.ing) && r.ing.length && r.ing.every(i => foods.has(i[0]) && Number(i[1]) >= 0);
    if (ok) good.push({ ...r, meal: ['main'], minutes: Number(r.minutes) || 30, keeps: Number(r.keeps) || 1, pack: true });
  }
  return { recipes: good, skipped: data.recipes.length - good.length };
}
