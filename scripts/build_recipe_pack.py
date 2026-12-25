#!/usr/bin/env python3
"""Convert a folder of recipe JSON files into a single importable recipe pack.

Usage: python3 scripts/build_recipe_pack.py RECIPE_DIR [OUTPUT] [--max N] [--prefer REGEX] [--report]

Ingredient lines are matched to docs/data/foods.json through ingredient_map.csv
and converted to grams. Recipes are kept only when every ingredient is matched,
so nutrition can be calculated from the food table instead of the input file.
The output belongs to whoever owns the input recipes; do not publish it.
"""
import argparse, csv, glob, json, os, re, unicodedata

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FRACTIONS = {'¼': .25, '½': .5, '¾': .75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': .125, '⅜': .375, '⅝': .625, '⅞': .875, '⅙': 1 / 6}
FRACTION_CHARS = ''.join(FRACTIONS)
VOLUME = {'tsp': 5, 'teaspoon': 5, 'tbsp': 15, 'tablespoon': 15, 'cup': 240, 'ml': 1, 'l': 1000, 'liter': 1000, 'pint': 473, 'quart': 946}
MASS = {'g': 1, 'gram': 1, 'kg': 1000, 'oz': 28.35, 'ounce': 28.35, 'lb': 453.6, 'pound': 453.6}
ANIMAL = re.compile(r'\b(chicken|beef|pork|bacon|ham|turkey|lamb|veal|duck|goose|chorizo|prosciutto|pancetta|salami|pepperoni|fish|salmon|tuna|cod|shrimps?|prawns?|crab|lobster|clams?|mussels?|scallops?|squid|anchov\w+|sardines?|dashi|bonito|gelatine?|lard|suet|worcestershire|eggs?|mayonnaise|mayo)\b', re.I)
ANIMAL_OK = re.compile(r'chicken or vegetable (broth|stock)|(vegan|egg-free|eggless|plant-based) (mayonnaise|mayo|eggs?)|vegan [\w -]*(chicken|bacon|ham)|no-egg', re.I)
NOT_A_MEAL = re.compile(r'cocktail|smoothie|\bcookies?\b|\bcake|brownie|ice cream|sorbet|candy|frosting|\bpie\b|pudding|fudge|dessert|oatmeal|granola|waffle|pancake|muffin|\bdip\b|dressing|\bsauce$|syrup|\bjam\b|pickle|chutney|spice (mix|paste)|parfait|popsicle|hot chocolate|latte|snack|french toast|crepe|stock$|broth$|roti\b|chapati|paratha|\bnaan\b|\bpuri\b|kids', re.I)
EXCLUDED_FOODS = {'spaghetti_squash', 'acorn_squash'}
PREP_WORDS = re.compile(r'\b(fresh|freshly|finely|roughly|thinly|coarsely|chopped|minced|sliced|diced|grated|peeled|large|medium|small|dried|whole|homemade|store-bought|unsalted|packed|kosher|ripe|cooked|plus|more|divided|to taste|for serving)\b')
# Aromatics and leavening that add no meaningful nutrition
NEGLIGIBLE = re.compile(r'^(dried |fresh )?(bay lea(f|ves)|curry leaves|asafo?etida|hing|baking (powder|soda)|star anise|saffron|ice cubes?|cooking spray)\b', re.I)
TEXT_SWAPS = [(re.compile(p, re.I), r) for p, r in (
    (r'chicken or vegetable (broth|stock)', r'vegetable \1'), (r'veggie ground', 'soy mince'), (r'plant[- ]based ground', 'soy mince'))]


def swap(text):
    for pattern, new in TEXT_SWAPS:
        text = pattern.sub(lambda m, n=new: (m.expand(n).title() if m.group(0)[0].isupper() else m.expand(n)), text)
    return re.sub(r'\s+', ' ', text).strip()


def number(text):
    """Parse '1 ½', '0.66', '2/3' or '1 to 2' (midpoint). Returns (value, rest)."""
    text = text.replace('about ', '').strip()
    pat = rf'(\d+\s*/\s*\d+|\d+(?:\.\d+)?\s*[{FRACTION_CHARS}]|\d+\s+\d+/\d+|\d+(?:\.\d+)?|[{FRACTION_CHARS}])'
    m = re.match(pat, text)
    if not m:
        return None, text

    def value(tok):
        tok = tok.strip()
        total = sum(FRACTIONS[c] for c in tok if c in FRACTIONS)
        tok = re.sub(f'[{FRACTION_CHARS}]', '', tok).strip()
        for part in tok.split():
            total += float(part.split('/')[0]) / float(part.split('/')[1]) if '/' in part else float(part)
        return total
    first, rest = value(m.group(1)), text[m.end():].strip()
    m2 = re.match(r'(?:to|-|–)\s*' + pat, rest)
    if m2:
        return (first + value(m2.group(1))) / 2, rest[m2.end():].strip()
    return first, rest


def to_grams(quantity, food, mapped):
    q = unicodedata.normalize('NFC', (quantity or '').replace('g )', 'g)').strip())
    if not q:
        return None
    if 'pinch' in q:
        return 0.3
    n, rest = number(q)
    if n is None:
        return None
    density = food.get('density') or 1
    each = float(mapped['each_g']) if mapped['each_g'] else None
    pack = re.match(r'\(\s*([\d.,½¼¾ ]+)\s*(g|ml|cm|inch|oz|kg)\s*\)\s*(\w+)?', rest)
    if pack:
        size, _ = number(pack.group(1).replace(',', '.'))
        unit, container = pack.group(2), pack.group(3) or ''
        if unit in ('cm', 'inch'):
            return n * (each or 10)
        if unit in MASS:
            size *= MASS[unit]
            if container.startswith('can') and mapped['can_g'] and size > 300:
                size = float(mapped['can_g'])
            return n * size
        if container.startswith('can') and mapped['can_g']:
            return n * float(mapped['can_g']) * size / 398
        return n * size * density
    unit = re.match(r'[a-zA-Z]+', rest)
    unit = unit.group(0).lower() if unit else ''
    base = unit[:-1] if unit.endswith('s') and unit not in ('oz',) else unit
    if base in MASS:
        return n * MASS[base]
    if base in VOLUME:
        return n * VOLUME[base] * density
    if base in ('slice', 'clove', 'stick', 'cap', 'head', 'heart', 'bunch', 'bunche', 'medium', 'small', 'large', 'crown', 'ear',
                'piece', 'pkg', 'package', 'sprig', 'inch', '') or unit.startswith('('):
        if base == 'sprig':
            return n * 1.0
        size = each or food.get('each')
        if size is None:
            return None
        factor = {'small': .8, 'large': 1.3}.get(base, 1) if 'pkg' not in rest and 'bunch' not in rest and 'head' not in rest else 1
        return n * size * factor
    return None


def load():
    with open(os.path.join(ROOT, 'docs', 'data', 'foods.json'), encoding='utf-8') as fh:
        data = json.load(fh)
    foods = {f['id']: {**f, 'nutrients': dict(zip(data['nutrients'], f['n']))} for f in data['foods']}
    with open(os.path.join(ROOT, 'scripts', 'ingredient_map.csv'), encoding='utf-8') as fh:
        mapping = {r['name'].lower(): r for r in csv.DictReader(fh)}
    return foods, mapping


def lookup(name, mapping):
    key = name.lower().strip()
    if key in mapping:
        return mapping[key]
    key = re.split(r',|\(|;| or | for | plus ', key)[0]
    if key.strip() in mapping:
        return mapping[key.strip()]
    key = re.sub(r'\s+', ' ', PREP_WORDS.sub('', key)).strip()
    for k in (key, key.rstrip('s')):
        if k in mapping:
            return mapping[k]
    return None


def convert(raw, foods, mapping):
    text = ' '.join([raw['name']] + [i['name'] for i in raw['ingredients']])
    if ANIMAL.search(ANIMAL_OK.sub('', text)):
        return None, 'diet'
    if NOT_A_MEAL.search(raw['name']):
        return None, 'not a meal'
    if not raw.get('cooking_minutes') or raw['cooking_minutes'] > 60:
        return None, 'too long'
    m = re.search(r'Total time[^:]*:\s*(?:(\d+) days?)?\s*(?:(\d+) hr)?', raw.get('notes') or '')
    if m and (m.group(1) or int(m.group(2) or 0) >= 2):
        return None, 'too long'
    total, lines = {}, []
    for ing in raw['ingredients']:
        name, quantity = ing['name'].strip(), (ing.get('quantity') or '').strip()
        if NEGLIGIBLE.search(name):
            continue
        hit = lookup(name, mapping)
        if not hit:
            return None, 'unmatched: ' + name.lower()[:40]
        food = foods[hit['food']]
        grams = to_grams(quantity, food, hit)
        if grams is None:
            if food['aisle'] == 'spice' and not quantity:
                grams = 1.0
            else:
                return None, f'amount: {quantity} {name}'[:50]
        if food['id'] in EXCLUDED_FOODS:
            return None, 'hard to find'
        if 'juice' in name.lower() and 'ml' not in quantity and not re.search('tsp|tbsp|cup|spoon', quantity):
            return None, 'amount: juice'
        label = swap(name) if name.lower() not in ('salt',) else food['name']
        lines.append([food['id'], round(grams, 1), f'{quantity} {label}'.strip()])
    for fid, g, _ in lines:
        for k, v in foods[fid]['nutrients'].items():
            total[k] = total.get(k, 0) + (v or 0) * g / 100
    servings = raw['serving_count'] or 1
    per = {k: v / servings for k, v in total.items()}
    if not 330 <= per['kcal'] <= 1000 or per['protein'] < 13:
        return None, 'portion or protein'
    if per['na'] > 2400:
        return None, 'too salty'
    reference = (raw.get('nutrition') or {}).get('energy') or 0
    if reference and not 0.6 <= per['kcal'] / reference <= 1.6:
        return None, 'energy differs from input'
    name = swap(raw['name'])
    steps = [swap(s['primary_message']) for s in raw['instructions'] if s.get('primary_message')]
    if len(steps) < 2:
        return None, 'no steps'
    salad = bool(re.search(r'salad|toast|sandwich|wrap|taco|quesadilla|slaw|lettuce|burger', name, re.I)) and not re.search('burrito', name, re.I)
    freezes = bool(re.search(r'soup|stew|chil[il]i|curry|dal\b|burrito|bolognese|masala|ragu', name, re.I)) and not re.search('bowl|salad', name, re.I)
    cooked = bool(re.search(r'\b(simmer|boil|bake|roast|fry|saut|skillet|oven|saucepan|grill|preheat|microwave)', ' '.join(steps), re.I))
    recipe = {'id': f"p{raw['id']}", 'name': name, 'servings': servings, 'minutes': raw['cooking_minutes'],
              'keeps': 1 if salad else 3, 'freezes': freezes, 'cooked': cooked, 'meal': ['main'],
              'ing': lines, 'steps': steps, 'pack': True}
    if raw.get('source_url'):
        recipe['url'] = raw['source_url']
    votes = raw.get('rating_count') or 0
    rating = ((raw.get('average_rating') or 0.8) * votes + 0.8 * 5) / (votes + 5)
    recipe['_score'] = quality(per, raw['cooking_minutes'], rating)
    recipe['_per'] = per
    return recipe, None


def quality(p, minutes, rating):
    """Nutrient density per kcal, with a modest reward for speed and ratings."""
    per2000 = 2000 / p['kcal']
    aims = {'protein': 75, 'fibre': 30, 'ca': 950, 'fe': 14, 'zn': 12, 'mg': 350, 'b9': 330, 'b2': 1.6, 'c': 110, 'a': 750, 'e': 13, 'ala': 1.5}
    density = sum(min(1, (p[k] or 0) * per2000 / v) for k, v in aims.items()) / len(aims)
    return density - 0.10 * max(0, p['sat'] * per2000 / 22 - 1) - 0.08 * max(0, p['na'] * per2000 / 2600 - 1) \
        + 0.10 * (rating - .8) - 0.02 * max(0, minutes - 30) / 10


def select(recipes, limit, prefer=None):
    """Best first, one version per dish, limiting how often one main food appears."""
    protein_sources = ('tofu', 'chickpeas', 'black_beans', 'white_beans', 'kidney_beans', 'pinto_beans', 'red_lentils', 'green_lentils',
                       'cooked_lentils', 'tempeh', 'soy_mince', 'paneer', 'edamame', 'veg_sausage', 'veg_burger', 'moong_dal', 'toor_dal')
    cap, count, seen, kept = max(12, limit // 6), {}, set(), []
    def liked(r):
        return bool(prefer and re.search(prefer, r['name'], re.I))
    for r in sorted(recipes, key=lambda r: -r['_score'] - (0.15 if liked(r) else 0)):
        words = frozenset(w for w in re.findall(r'[a-z]+', r['name'].lower()) if len(w) > 3)
        if any(len(words & s) / max(1, len(words | s)) > 0.6 for s in seen):
            continue
        main = next((i[0] for i in r['ing'] if i[0] in protein_sources), 'other')
        if count.get(main, 0) >= cap and not liked(r):
            continue
        count[main] = count.get(main, 0) + 1
        seen.add(words)
        kept.append(r)
        if len(kept) >= limit:
            break
    return kept


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('recipes')
    parser.add_argument('output', nargs='?', default=os.path.join(ROOT, 'personal', 'recipe_pack.json'))
    parser.add_argument('--max', type=int, default=360)
    parser.add_argument('--prefer', help='regular expression; matching names are ranked higher')
    parser.add_argument('--report', action='store_true')
    opts = parser.parse_args()
    output = os.path.abspath(opts.output)
    foods, mapping = load()
    good, reasons = [], {}
    files = glob.glob(os.path.join(opts.recipes, '**', '*.json'), recursive=True)
    for path in files:
        with open(path, encoding='utf-8') as fh:
            recipe, why = convert(json.load(fh), foods, mapping)
        if recipe:
            good.append(recipe)
        else:
            reasons[why] = reasons.get(why, 0) + 1
    kept = select(good, opts.max, opts.prefer)
    if opts.report:
        groups = {}
        for k, v in reasons.items():
            groups[k.split(':')[0]] = groups.get(k.split(':')[0], 0) + v
        print('rejected', groups)
        print('most common gaps', sorted(((v, k) for k, v in reasons.items() if ':' in k), reverse=True)[:60])
    for r in kept:
        r.pop('_score'), r.pop('_per')
    os.makedirs(os.path.dirname(output), exist_ok=True)
    with open(output, 'w', encoding='utf-8') as fh:
        json.dump({'format': 'recipe-pack', 'version': 1, 'recipes': kept}, fh, ensure_ascii=False, separators=(',', ':'))
    print(f'{len(files)} files, {len(good)} usable, {len(kept)} selected, {os.path.getsize(output) // 1024} KB')


if __name__ == '__main__':
    main()
