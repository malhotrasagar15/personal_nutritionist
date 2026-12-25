// Food search by name or common alternative name (US, UK, Indian and Spanish terms).

const ALIASES = {
  courgette: 'zucchini, calabacin', aubergine: 'eggplant, brinjal, baingan, berenjena', rocket: 'arugula, rucola', coriander_leaf: 'cilantro, dhania', coriander_ground: 'dhania',
  spring_onion: 'scallion, green onion, cebolleta', red_pepper: 'capsicum, pimiento', yellow_pepper: 'capsicum, pimiento', green_pepper: 'capsicum, pimiento', okra: 'bhindi, lady finger',
  beetroot: 'beet, remolacha', chard: 'silverbeet, acelga', napa_cabbage: 'napa, bok choy', snow_pea: 'snow peas, snap peas', cauliflower: 'gobi, coliflor', spinach: 'palak, espinaca', potato: 'aloo, patata',
  chickpeas: 'garbanzo, chana, chole', chickpea_flour: 'besan, gram flour', kidney_beans: 'rajma', white_beans: 'cannellini, alubias', blackeye_beans: 'lobia, black eyed peas', red_lentils: 'masoor dal', moong_dal: 'mung dal', toor_dal: 'tur dal, arhar',
  cooked_lentils: 'lentejas', green_lentils: 'masoor, lentejas', frozen_peas: 'green peas, matar', sweetcorn: 'corn, maize', gherkin: 'pickles', cornflour: 'corn starch', wholemeal_flour: 'whole wheat flour, atta', oats: 'oatmeal, porridge, avena',
  yogurt: 'yoghurt, curd, dahi', greek_yogurt: 'yoghurt', soy_yogurt: 'yoghurt', kefir: 'kefir, buttermilk', fresh_cheese: 'quark, skyr, queso fresco', whole_milk: 'leche', milk: 'leche', cream: 'nata', heavy_cream: 'heavy cream, nata', parmesan: 'parmigiano',
  soy_mince: 'veggie ground, tvp, textured soy', soy_drink: 'soy milk', soy_drink_ca: 'soy milk', oat_drink: 'oat milk', almond_drink: 'almond milk', chilli: 'chili, green chilli', chilli_powder: 'chili powder', chilli_sauce: 'sriracha, chili sauce',
  rapeseed_oil: 'canola oil', flax: 'linseed', cumin: 'jeera', turmeric: 'haldi', cardamom: 'elaichi', mandarin: 'tangerine, clementine', tomato_paste: 'concentrate', passata: 'tomato puree', stock: 'broth', vegan_mayo: 'mayo', soba: 'soba', edamame: 'soy beans',
};

/** Lower case, no accents, repeated letters collapsed: "Zucchini" and "zuchini" match. */
export const plain = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/([a-z])\1+/g, '$1').trim();
const names = f => [f.name, ...(ALIASES[f.id]?.split(', ') ?? [])].map(plain);
export const foodMatches = (food, query) => names(food).some(n => n.includes(plain(query)));

/** Exact name first, then an alternative name that belongs to a single food. */
export function findFood(foods, text) {
  const q = plain(text), all = [...foods];
  const exact = all.find(f => plain(f.name) === q);
  if (exact || !q) return exact;
  const other = all.filter(f => names(f).includes(q));
  return other.length === 1 ? other[0] : undefined;
}
