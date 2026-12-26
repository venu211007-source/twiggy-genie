// Reads hard limits the user states in chat ("no peanuts", "under 300", "in 30 minutes", "I'm vegetarian").
// These can only make the rules stricter than the saved profile, never looser, and Genie enforces
// them in code before any cart change.
import { normaliseAllergen } from '../lib/guardrails.js';

const ALLERGEN_WORDS = {
  peanut: /\bpeanuts?\b|\bgroundnuts?\b/i,
  tree_nut: /\btree[\s-]?nuts?\b|\bnuts\b|\bcashews?\b|\balmonds?\b/i,
  dairy: /\bdairy\b|\bmilk\b|\blactose\b/i,
  gluten: /\bgluten\b|\bwheat\b/i,
  soy: /\bsoy[a]?\b/i,
  egg: /\beggs?\b/i,
  shellfish: /\bshell[\s-]?fish\b|\bprawns?\b|\bshrimps?\b|\bcrabs?\b/i,
};

// Words that turn a food word into a restriction: "no peanuts", "allergic to soy", "dairy free".
const NEGATION = /(no|without|allergic to|allergy to|avoid|can'?t (eat|have)|cannot (eat|have)|not? (eat|have)|free of|except)\s+(any\s+)?$/i;

export function detectConstraints(text = '') {
  const found = { allergens: [], diet: null, maxTotal: null, maxEta: null };
  const t = String(text);
  for (const [allergen, re] of Object.entries(ALLERGEN_WORDS)) {
    const m = re.exec(t);
    if (!m) continue;
    const before = t.slice(Math.max(0, m.index - 30), m.index);
    const after = t.slice(m.index + m[0].length, m.index + m[0].length + 8);
    if (NEGATION.test(before) || /^[\s-]*free\b/i.test(after)) found.allergens.push(normaliseAllergen(allergen));
  }
  if (/\ballergic to\b/i.test(t)) {
    const m = t.match(/allergic to ([a-z_\s,]+?)(?:[.!?]|$| and | but )/i);
    if (m) for (const word of m[1].split(/,|\s+and\s+/)) if (word.trim()) found.allergens.push(normaliseAllergen(word.trim()));
  }
  if (/\bjain\b/i.test(t)) found.diet = 'jain';
  else if (/\b(i am|i'm|im)\s+(a\s+)?(vegetarian|veg)\b|\bpure veg\b|\bvegetarian\b|\bveg only\b|\bonly veg\b/i.test(t)) found.diet = 'veg';
  else if (/\beggetarian\b/i.test(t)) found.diet = 'eggetarian';

  const money = t.match(/(?:under|below|less than|within|upto|up to|max(?:imum)?|budget(?: of)?|not more than)\s*(?:rs\.?|₹|inr)?\s*(\d{2,5})(?!\s*(?:min|minute|mins))/i);
  if (money) found.maxTotal = Number(money[1]);
  const time = t.match(/(?:in|within|under|by)\s*(\d{1,3})\s*(?:min|mins|minutes)\b/i);
  if (time) found.maxEta = Number(time[1]);
  found.allergens = [...new Set(found.allergens)];
  return found;
}

const DIET_STRICTNESS = ['nonveg', 'eggetarian', 'veg', 'jain'];

// Merge conversation limits into the saved profile, keeping whichever is stricter.
export function tighten(user, limits = {}) {
  const allergens = [...new Set([...(user.allergens || []), ...(limits.allergens || [])])];
  let diet = user.diet;
  if (limits.diet && DIET_STRICTNESS.indexOf(limits.diet) > DIET_STRICTNESS.indexOf(diet)) diet = limits.diet;
  return { ...user, allergens, diet };
}

// Combine limits from earlier messages (a) with the newest message (b).
// Allergens and diet only ever get stricter. Price and time limits follow the user's latest words,
// because they are the user's own preference for this order ("actually, up to ₹600 is fine").
export function mergeLimits(a = {}, b = {}) {
  const DIETS = DIET_STRICTNESS;
  const diet = [a.diet, b.diet].filter(Boolean).sort((x, y) => DIETS.indexOf(y) - DIETS.indexOf(x))[0] || null;
  return {
    allergens: [...new Set([...(a.allergens || []), ...(b.allergens || [])])],
    diet,
    maxTotal: b.maxTotal ?? a.maxTotal ?? null,
    maxEta: b.maxEta ?? a.maxEta ?? null,
  };
}

// An explicit yes to the order. Kept narrow on purpose: "maybe", "what about..." or "yes but swap X" are not a yes.
export function isConfirmation(text = '') {
  const t = String(text).trim().toLowerCase().replace(/[.!\s]+$/g, '');
  if (t.length > 60) return false;
  if (/\b(no|not|don'?t|cancel|wait|change|swap|instead|but|remove|stop)\b/.test(t)) return false;
  return /^(y|yes|yeah|yep|yup|ok|okay|sure|confirm|confirmed|go ahead|place it|place the order|order it|do it|haan|haan ji|ha|han|theek hai|thik hai|done|yes please|yes,? place (it|the order)|yes go ahead|please place (it|the order))\b/.test(t);
}
