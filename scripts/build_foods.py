#!/usr/bin/env python3
"""Build docs/data/foods.json from food composition tables.

Usage: python3 scripts/build_foods.py [RAW_DIR]

food_selection.csv lists every food with an explicit source record:
  c:<code>  CIQUAL 2020 (ciqual_2020_en.csv)
  m:<id>    USDA SR Legacy / FNDDS as compiled in the MyFoodData sheet
  i:<code>  Indian Food Composition Tables 2017 (index.csv)
  x:a*0.5+b*0.5  mixture of other foods in the list; the remainder is water
Alternatives separated by "|" fill nutrients missing from the first record.
Values are per 100 g edible portion. A missing value is null, never zero.
"""
import csv, glob, json, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'raw_nutrition_data')

NUTRIENTS = ['kcal', 'protein', 'carbs', 'fat', 'sat', 'fibre', 'sugars', 'ala', 'epadha', 'ca', 'fe', 'zn',
             'mg', 'k', 'na', 'se', 'iodine', 'p', 'cu', 'a', 'c', 'd', 'e', 'vk', 'b1', 'b2', 'b3', 'b6', 'b9', 'b12']

CIQUAL = {'kcal': 10, 'protein': 14, 'carbs': 16, 'fat': 17, 'sat': 31, 'fibre': 26, 'sugars': 18, 'ala': 44, 'ca': 50,
          'fe': 53, 'zn': 61, 'mg': 55, 'k': 58, 'na': 60, 'se': 59, 'iodine': 54, 'p': 57, 'cu': 52, 'c': 68, 'd': 64,
          'e': 65, 'vk': 66, 'b1': 69, 'b2': 70, 'b3': 71, 'b6': 73, 'b9': 74, 'b12': 75}
USDA = {'kcal': 'Calories', 'protein': 'Protein (g)', 'carbs': 'Net-Carbs (g)', 'fat': 'Fat (g)',
        'sat': 'Saturated Fats (g)', 'fibre': 'Fiber (g)', 'sugars': 'Sugars (g)', 'ca': 'Calcium (mg)',
        'fe': 'Iron, Fe (mg)', 'zn': 'Zinc, Zn (mg)', 'mg': 'Magnesium (mg)', 'k': 'Potassium, K (mg)',
        'na': 'Sodium (mg)', 'se': 'Selenium, Se (mcg)', 'p': 'Phosphorus, P (mg)', 'cu': 'Copper, Cu (mg)',
        'c': 'Vitamin C (mg)', 'd': 'Vitamin D (mcg)', 'e': 'Vitamin E (Alpha-Tocopherol) (mg)',
        'vk': 'Vitamin K (mcg)', 'b1': 'Thiamin (B1) (mg)', 'b2': 'Riboflavin (B2) (mg)', 'b3': 'Niacin (B3) (mg)',
        'b6': 'Vitamin B6 (mg)', 'b9': 'Folate (B9) (mcg)', 'b12': 'Vitamin B-12 (mcg)'}
# IFCT stores every nutrient in grams and energy in kJ: (column tag, factor to our unit)
IFCT = {'kcal': ('enerc', 1 / 4.184), 'protein': ('protcnt', 1), 'carbs': ('choavldf', 1), 'fat': ('fatce', 1),
        'sat': ('fasat', 1e-3), 'fibre': ('fibtg', 1), 'sugars': ('fsugar', 1), 'ala': ('f18d3n3', 1e-3),
        'ca': ('ca', 1e3), 'fe': ('fe', 1e3), 'zn': ('zn', 1e3), 'mg': ('mg', 1e3), 'k': ('k', 1e3), 'na': ('na', 1e3),
        'se': ('se', 1e6), 'p': ('p', 1e3), 'cu': ('cu', 1e3), 'c': ('vitc', 1e3), 'e': ('vite', 1e3),
        'vk': ('vitk1', 1e6), 'b1': ('thia', 1e3), 'b2': ('ribf', 1e3), 'b3': ('nia', 1e3), 'b6': ('vitb6c', 1e3),
        'b9': ('folsum', 1e6)}
FORBIDDEN = re.compile(r'\b(chicken|beef|pork|ham|bacon|turkey|lamb|veal|fish|tuna|salmon|anchov\w*|shrimp|egg|eggs|gelatine?|lard|meat)\b', re.I)
ALLOWED = re.compile(r'eggplant', re.I)
FORTIFIED = re.compile(r'fortified|enriched|with added|vitamin [ad]\b', re.I)
UNFORTIFIED = re.compile(r'not fortified|unfortified|unenriched', re.I)


def ciqual_number(text):
    """'-' means unknown, 'traces' and '< x' count as zero."""
    t = str(text).strip().replace(',', '.')
    if t in ('', '-'):
        return None
    if t == 'traces' or t.startswith('<'):
        return 0.0
    return float(t)


def usda_number(text):
    t = str(text).strip()
    return None if t in ('', 'NULL', 'NA') else float(t)


def load():
    with open(os.path.join(RAW, 'ciqual_2020_en.csv'), encoding='utf-8') as fh:
        ciqual = {r[6]: r for r in list(csv.reader(fh))[1:]}
    with open(glob.glob(os.path.join(RAW, 'MyFoodData*.csv'))[0], encoding='utf-8-sig') as fh:
        rows = list(csv.reader(fh))
    usda = {r[0]: dict(zip(rows[3], r)) for r in rows[4:]}
    with open(os.path.join(RAW, 'index.csv'), encoding='utf-8-sig') as fh:
        rows = list(csv.reader(fh))
    tags = [h.split(';')[-1].strip() for h in rows[0]]
    ifct = {r[0]: dict(zip(tags, r)) for r in rows[1:]}
    return ciqual, usda, ifct


def read_record(ref, tables):
    ciqual, usda, ifct = tables
    kind, code = ref.split(':', 1)
    out = dict.fromkeys(NUTRIENTS)
    if kind == 'w':
        return dict.fromkeys(NUTRIENTS, 0.0), 'Water'
    if kind == 'c':
        r = ciqual[code]
        for k, i in CIQUAL.items():
            out[k] = ciqual_number(r[i])
        for k in ('iodine', 'se'):
            # Detection limits for these are high, so "< x" says little: treat as unknown.
            if r[CIQUAL[k]].strip().startswith('<'):
                out[k] = None
        if out['kcal'] is None:
            out['kcal'] = ciqual_number(r[12])
        if out['kcal'] is None and None not in (out['protein'], out['fat'], out['carbs']):
            # EU 1169/2011 conversion factors
            out['kcal'] = 4 * out['protein'] + 4 * out['carbs'] + 9 * out['fat'] + 2 * (out['fibre'] or 0)
        epa, dha = ciqual_number(r[46]), ciqual_number(r[47])
        out['epadha'] = None if epa is None and dha is None else (epa or 0) + (dha or 0)
        ret, bc = ciqual_number(r[62]), ciqual_number(r[63])
        out['a'] = None if ret is None and bc is None else (ret or 0) + (bc or 0) / 6
        return out, r[7]
    if kind == 'm':
        r = usda[code]
        for k, h in USDA.items():
            out[k] = usda_number(r[h])
        long_chain = [usda_number(r[h]) or 0 for h in ('20:5 n-3 (EPA) (mg)', '22:6 n-3 (DHA) (mg)', '22:5 n-3 (DPA) (mg)')]
        total = usda_number(r['Omega 3s (mg)'])
        out['ala'] = None if total is None else max(0, total - sum(long_chain)) / 1000
        out['epadha'] = (long_chain[0] + long_chain[1]) / 1000
        ret, bc = usda_number(r['Retinol (mcg)']), usda_number(r['Carotene, beta (mcg)'])
        ac = usda_number(r['Carotene, alpha (mcg)'])
        out['a'] = None if ret is None and bc is None else (ret or 0) + (bc or 0) / 6 + (ac or 0) / 12
        return out, r['Name']
    if kind == 'i':
        r = ifct[code]
        if 'veg' not in r['tags'].split():
            raise SystemExit(f'{ref}: not tagged vegetarian in source')
        for k, (tag, factor) in IFCT.items():
            v = float(r[tag] or 0)
            # The table does not separate "zero" from "not measured".
            out[k] = v * factor if v else None
        out['a'] = (float(r['cartb'] or 0) / 6 + float(r['retol'] or 0)) * 1e6 or None
        return out, r['name']
    raise SystemExit(f'Unknown source {ref}')


def main():
    tables = load()
    with open(os.path.join(ROOT, 'scripts', 'food_selection.csv'), encoding='utf-8') as fh:
        selection = list(csv.DictReader(fh))
    ids = [s['id'] for s in selection]
    assert len(ids) == len(set(ids)), 'duplicate food id'
    foods, labels = {}, {}
    pending = list(selection)
    while pending:
        later = []
        for s in pending:
            src = s['source']
            if src.startswith('x:'):
                parts = [(p.split('*')[0], float(p.split('*')[1])) for p in src[2:].split('+')]
                if any(p not in ids for p, _ in parts):
                    raise SystemExit(f"{s['id']}: unknown component")
                if any(p not in foods for p, _ in parts):
                    later.append(s)
                    continue
                assert sum(w for _, w in parts) <= 1.001, s['id']
                rec = {}
                for n in NUTRIENTS:
                    main_known = [foods[p]['n'][n] for p, w in parts if w >= 0.1]
                    rec[n] = None if any(v is None for v in main_known) else \
                        sum((foods[p]['n'][n] or 0) * w for p, w in parts)
                labels[s['id']] = 'mixture'
            else:
                rec, names = dict.fromkeys(NUTRIENTS), []
                for ref in src.split('|'):
                    try:
                        r, name = read_record(ref, tables)
                    except KeyError as e:
                        raise SystemExit(f"{s['id']}: missing source record {ref} ({e})")
                    if FORBIDDEN.search(ALLOWED.sub('', name)):
                        raise SystemExit(f"{s['id']}: source '{name}' is not vegetarian and egg-free")
                    if FORTIFIED.search(UNFORTIFIED.sub('', name)) and 'fortified' not in s['flags']:
                        raise SystemExit(f"{s['id']}: '{name}' is fortified but not flagged")
                    names.append(name)
                    for n in NUTRIENTS:
                        if rec[n] is None:
                            rec[n] = r[n]
                labels[s['id']] = ' | '.join(names)
            plant = 'milk' not in s['allergens'].split() and s['id'] != 'honey'
            if plant and 'fortified' not in s['flags'] and not src.startswith('x:'):
                # Unfortified plant foods contain no meaningful B12, vitamin D or EPA/DHA.
                for n in ('b12', 'epadha') + (() if s['id'] in ('mushroom', 'portobello') else ('d',)):
                    rec[n] = 0.0
            if 'plain_d0' in s['flags'].split():
                # Source averages may include vitamin D fortified products; count none.
                rec['d'] = 0.0
            if s['aisle'] == 'oil':
                for n in NUTRIENTS:
                    if rec[n] is None and n not in ('ala', 'sat', 'e', 'vk'):
                        rec[n] = 0.0
            if rec['epadha'] is None:
                rec['epadha'] = 0.0
            if None in (rec['kcal'], rec['protein'], rec['fat']):
                raise SystemExit(f"{s['id']}: energy or macronutrients missing")
            rec['carbs'] = rec['carbs'] if rec['carbs'] is not None else \
                max(0, (rec['kcal'] - 4 * rec['protein'] - 9 * rec['fat'] - 2 * (rec['fibre'] or 0)) / 4)
            foods[s['id']] = {
                'id': s['id'], 'name': s['name'], 'aisle': s['aisle'],
                'allergens': s['allergens'].split(), 'density': float(s['g_per_ml'] or 0) or None,
                'each': float(s['g_each'] or 0) or None, 'flags': s['flags'].split(),
                'src': src if not src.startswith('x:') else 'mixture',
                'n': {n: None if rec[n] is None else round(rec[n], 4) for n in NUTRIENTS}}
        if len(later) == len(pending):
            raise SystemExit('circular mixture: ' + ', '.join(s['id'] for s in later))
        pending = later
    out = [foods[i] for i in ids]
    path = os.path.join(ROOT, 'docs', 'data', 'foods.json')
    with open(path, 'w', encoding='utf-8') as fh:
        json.dump({'nutrients': NUTRIENTS, 'foods': [
            {**{k: v for k, v in f.items() if k != 'n' and v not in (None, [])},
             'n': [f['n'][n] for n in NUTRIENTS]} for f in out]}, fh, ensure_ascii=False, separators=(',', ':'))
    print(f'{len(out)} foods, {os.path.getsize(path) // 1024} KB')
    for n in NUTRIENTS:
        miss = [f['id'] for f in out if f['n'][n] is None]
        if miss:
            print(f'  {n}: {len(miss)} unknown', ', '.join(miss[:14]))
    if '-v' in sys.argv:
        for i in ids:
            f = foods[i]['n']
            print(f"{i:20} {f['kcal']:6.0f} P{f['protein']:5.1f} Fe{f['fe'] or -1:6.2f} Ca{f['ca'] or -1:6.0f} B12 {f['b12']} D {f['d']} ALA {f['ala']} I {f['iodine']} | {labels[i][:70]}")


if __name__ == '__main__':
    main()
