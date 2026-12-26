// Food-safety rules enforced in code. The model never decides these: every add_to_cart and
// every preview_order runs these checks, so a bad suggestion from the model is simply rejected.

// What each diet may eat, by the dataset's veg_type.
const DIET_ALLOWS = {
  veg: ['veg'],
  jain: ['veg'], // plus the dish must be jain_friendly
  eggetarian: ['veg', 'egg'],
  nonveg: ['veg', 'egg', 'nonveg'],
};

export const DIETS = Object.keys(DIET_ALLOWS);
export const KNOWN_ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];

// A second, defensive check on the dish name, in case a dish is missing an allergen tag.
// For example an "egg" veg_type dish always contains egg even if the tag list forgets it.
const NAME_HINTS = {
  shellfish: /\b(prawns?|shrimps?|crabs?|lobsters?|scampi)\b/i,
  peanut: /\bpeanuts?\b|\bgroundnut/i,
  egg: /\beggs?\b|\bomelet+e?\b/i,
  tree_nut: /\b(cashew|almond|pistachio|walnut|kaju|badam)\b/i,
};

export function normaliseAllergen(a) {
  const k = String(a).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (k === 'nuts' || k === 'nut' || k === 'treenut' || k === 'tree_nuts') return 'tree_nut';
  if (k === 'peanuts' || k === 'groundnut') return 'peanut';
  if (k === 'milk' || k === 'lactose') return 'dairy';
  if (k === 'eggs') return 'egg';
  if (k === 'prawn' || k === 'prawns' || k === 'shrimp' || k === 'seafood') return 'shellfish';
  return k;
}

export function dishAllergens(dish) {
  const set = new Set((dish.allergens || []).map(normaliseAllergen));
  if (dish.veg_type === 'egg') set.add('egg');
  for (const [allergen, re] of Object.entries(NAME_HINTS)) if (re.test(dish.name)) set.add(allergen);
  return [...set];
}

/**
 * Can this user eat this dish? Returns { ok, reasons[] } so the caller can explain a refusal.
 * @param {{veg_type:string, jain_friendly:boolean, allergens:string[], name:string}} dish
 * @param {{diet:string, allergens:string[]}} user
 */
export function checkDish(dish, user) {
  const reasons = [];
  const allowed = DIET_ALLOWS[user.diet] || DIET_ALLOWS.veg; // unknown diet: be strict
  if (!allowed.includes(dish.veg_type)) reasons.push(`not ${user.diet} (dish is ${dish.veg_type})`);
  if (user.diet === 'jain' && !dish.jain_friendly) reasons.push('not Jain-friendly');
  const userAllergens = new Set((user.allergens || []).map(normaliseAllergen));
  const hits = dishAllergens(dish).filter((a) => userAllergens.has(a));
  if (hits.length) reasons.push(`contains your allergen: ${hits.join(', ')}`);
  return { ok: reasons.length === 0, reasons };
}
