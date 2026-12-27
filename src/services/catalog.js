// Read-only catalogue: restaurants and dishes. The dataset never changes at runtime,
// so it is loaded from the database into memory once and searched in plain JavaScript.
import { query } from '../db/index.js';
import { checkDish, dishAllergens } from '../lib/guardrails.js';
import { deliveryEta, normaliseCity, CITY_CENTRES } from '../lib/geo.js';

const CITIES = Object.keys(CITY_CENTRES).map(normaliseCity);
import { AppError } from './errors.js';

let cache = null;

export async function loadCatalog() {
  const restaurants = await query('SELECT id, name, city, cuisine, safe_description, injection_flag, lat, lng, rating, open_hours, is_open, price_band FROM restaurants ORDER BY id');
  const dishes = await query('SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating FROM dishes ORDER BY id');
  const byId = new Map(restaurants.map((r) => [r.id, { ...r, rating: Number(r.rating), dishes: [] }]));
  const dishById = new Map();
  for (const d of dishes) {
    const dish = { ...d, rating: Number(d.rating), allergens: typeof d.allergens === 'string' ? JSON.parse(d.allergens) : d.allergens };
    dishById.set(dish.id, dish);
    byId.get(dish.restaurant_id)?.dishes.push(dish);
  }
  cache = { restaurants: byId, dishes: dishById };
  return cache;
}

function catalog() {
  if (!cache) throw new Error('Catalogue not loaded');
  return cache;
}

export function getRestaurant(id) {
  const r = catalog().restaurants.get(String(id || '').toUpperCase());
  if (!r) throw new AppError('RESTAURANT_NOT_FOUND', `No restaurant with id ${id}`, 404);
  return r;
}

export function getDish(id) {
  const d = catalog().dishes.get(String(id || '').toUpperCase());
  if (!d) throw new AppError('DISH_NOT_FOUND', `No dish with id ${id}`, 404);
  return d;
}

export function restaurantSummary(r) {
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    rating: r.rating,
    price_band: r.price_band,
    open_hours: r.open_hours,
    is_open: r.is_open,
    // Only the sanitised text ever leaves the server. Marked as data for the model.
    description: r.safe_description,
  };
}

export function dishView(dish, user, restaurant) {
  const check = checkDish(dish, user);
  const eta = deliveryEta({ prepMinutes: dish.prep_minutes, from: restaurant, to: user });
  return {
    id: dish.id,
    name: dish.name,
    price: dish.price,
    veg_type: dish.veg_type,
    jain_friendly: dish.jain_friendly,
    spice_level: dish.spice_level,
    allergens: dishAllergens(dish),
    prep_minutes: dish.prep_minutes,
    rating: dish.rating,
    eta_minutes: eta.eta_minutes,
    allowed_for_you: check.ok,
    blocked_reasons: check.reasons,
  };
}

const STOPWORDS = new Set(
  ('a an the and or for from with without me my i im want some something order get please food dish dishes meal under below above less more than that this any near nearby give find show cheap quick fast good nice best ' +
    // diet, allergen and meal words are handled by profile filters, not by matching dish names
    'jain veg vegetarian vegan nonveg eggetarian gluten dairy nut nuts peanut soy free allergy allergic light heavy lunch dinner breakfast snack snacks spicy mild').split(' '),
);

function tokens(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t))
    .map((t) => (t.length > 4 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t)); // "biryanis" -> "biryani"
}

function textScore(haystack, qTokens) {
  const h = haystack.toLowerCase();
  return qTokens.reduce((s, t) => s + (h.includes(t) ? 1 : 0), 0);
}

/**
 * Search restaurants for a user. Dish-level filters (price, spice, ETA, diet, allergens) decide
 * which dishes count; a restaurant is returned when at least one of its dishes passes.
 */
export function searchRestaurants(user, filters = {}) {
  let f = filters;
  const result = searchOnce(user, f);
  if (result.count || (!tokens(f.query).length && !f.cuisine)) return result;

  // A cuisine nobody here lists (e.g. "Biryani") can still be a dish on other menus: search dish names for it.
  if (f.cuisine && !tokens(f.query).length) {
    const asDish = searchOnce(user, { ...f, cuisine: undefined, query: f.cuisine, dish_only: true });
    if (asDish.count) return { ...asDish, applied_filters: { ...asDish.applied_filters, cuisine: f.cuisine }, note: `No restaurant here is listed as ${f.cuisine}; these serve ${f.cuisine} dishes.` };
    f = { ...f, query: f.cuisine, cuisine: undefined, dish_only: true };
  }

  // A named dish that matched nothing: look further before giving up on it.
  // 1. Far away in the user's city: the dish exists but arrives later than the time limit.
  if (f.max_eta_minutes) {
    const slower = searchOnce(user, { ...f, max_eta_minutes: undefined });
    if (slower.count) {
      return { ...slower, applied_filters: { ...slower.applied_filters, max_eta_minutes: f.max_eta_minutes }, over_time_limit: true,
        note: `"${f.query}" is on the menu, but every match takes longer than ${f.max_eta_minutes} min to arrive. These are the closest; check the eta_minutes and ask the user before adding.` };
    }
  }
  // 2. Only in other cities: show where it is served, marked as not deliverable here.
  const elsewhere = searchElsewhere(user, f);
  // 3. Otherwise show what fits every other filter, so the user still gets options.
  const relaxed = searchOnce(user, { ...f, query: undefined });
  const elsewhereNote = elsewhere.length
    ? ` It is served in ${[...new Set(elsewhere.map((r) => r.city))].join(', ')}, which Twiggy can't deliver to ${user.city} from; those restaurants are listed under elsewhere.`
    : '';
  return {
    ...relaxed,
    applied_filters: { ...relaxed.applied_filters, query: f.query },
    query_matched: false,
    elsewhere,
    note: `No restaurant in ${user.city} serves "${f.query}" for this user.${elsewhereNote}${relaxed.count ? ' Showing the closest options in their city that fit every other filter.' : ''}`,
  };
}

// The same dish search in the other cities. These restaurants can't deliver to the user, so they
// come back only for information ("Prawn Curry is served in Mumbai") and are marked deliverable: false.
function searchElsewhere(user, f) {
  const out = [];
  for (const city of CITIES) {
    if (city === user.city) continue;
    const r = searchOnce({ ...user, city }, { ...f, city: undefined, max_eta_minutes: undefined, limit: 2 });
    for (const x of r.restaurants) out.push({ id: x.id, name: x.name, city, cuisine: x.cuisine, rating: x.rating, deliverable: false, top_dishes: x.top_dishes.slice(0, 2).map((d) => ({ id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, rating: d.rating, allowed_for_you: d.allowed_for_you })) });
  }
  return out.sort((a, b) => b.rating - a.rating).slice(0, 4);
}

function searchOnce(user, f = {}) {
  const city = f.city ? normaliseCity(f.city) : user.city;
  if (f.city && !city) throw new AppError('BAD_CITY', 'Twiggy serves Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune');
  const qTokens = tokens(f.query);
  const safeOnly = f.safe_only !== false;
  const results = [];

  for (const r of catalog().restaurants.values()) {
    if (r.city !== city) continue;
    if (f.cuisine && !r.cuisine.toLowerCase().includes(String(f.cuisine).toLowerCase())) continue;
    if (f.min_rating && r.rating < f.min_rating) continue;
    const nameScore = qTokens.length ? textScore(`${r.name} ${r.cuisine}`, qTokens) : 0;
    if (!r.is_open && !f.include_closed && !nameScore) continue;

    const matching = [];
    for (const d of r.dishes) {
      const view = dishView(d, user, r);
      if (safeOnly && !view.allowed_for_you) continue;
      if (f.veg_only && d.veg_type !== 'veg') continue;
      if (f.max_price && d.price > f.max_price) continue;
      if (f.min_spice && d.spice_level < f.min_spice) continue;
      if (f.max_spice && d.spice_level > f.max_spice) continue;
      if (f.max_eta_minutes && view.eta_minutes > f.max_eta_minutes) continue;
      const dishScore = qTokens.length ? textScore(d.name, qTokens) : 0;
      if (qTokens.length && !dishScore && (!nameScore || f.dish_only)) continue;
      matching.push({ ...view, _score: dishScore * 2 + d.rating, _dishMatch: dishScore > 0 });
    }
    if (!matching.length) continue;
    matching.sort((a, b) => b._score - a._score);
    const top = matching.slice(0, 5).map(({ _score, _dishMatch, ...v }) => v);
    const fastest = Math.min(...matching.map((m) => m.eta_minutes));
    results.push({
      ...restaurantSummary(r),
      distance_km: deliveryEta({ prepMinutes: 0, from: r, to: user }).distance_km,
      eta_minutes: fastest,
      matching_dish_count: matching.length,
      top_dishes: top,
      _score: nameScore * 3 + (top[0] ? top[0].rating : 0) + r.rating,
      _dishMatch: matching.some((m) => m._dishMatch),
    });
  }
  // When some restaurants serve the named dish, drop the ones that only share a word with it in
  // their name ("Biryani Express" selling desserts is not a biryani result).
  if (qTokens.length && results.some((x) => x._dishMatch)) {
    for (let i = results.length - 1; i >= 0; i--) if (!results[i]._dishMatch) results.splice(i, 1);
  }

  const sort = f.sort_by || 'relevance';
  const sorters = {
    relevance: (a, b) => b._score - a._score,
    rating: (a, b) => b.rating - a.rating,
    eta: (a, b) => a.eta_minutes - b.eta_minutes,
    price: (a, b) => a.top_dishes[0].price - b.top_dishes[0].price,
  };
  results.sort(sorters[sort] || sorters.relevance);
  const limit = Math.min(Math.max(f.limit || 5, 1), 10);
  return {
    city,
    applied_filters: { ...f, city, safe_only: safeOnly },
    your_profile: { diet: user.diet, allergens: user.allergens, budget: user.budget },
    count: results.length,
    restaurants: results.slice(0, limit).map(({ _score, _dishMatch, ...r }) => r),
    note: results.length ? undefined : 'Nothing matched. Try fewer filters, another cuisine, or a higher price.',
  };
}

export function getMenu(user, restaurantId, { safe_only = false } = {}) {
  const r = getRestaurant(restaurantId);
  const dishes = r.dishes.map((d) => dishView(d, user, r)).filter((d) => !safe_only || d.allowed_for_you);
  return {
    restaurant: { ...restaurantSummary(r), distance_km: deliveryEta({ prepMinutes: 0, from: r, to: user }).distance_km },
    can_order: r.is_open,
    dishes,
    allowed_count: dishes.filter((d) => d.allowed_for_you).length,
  };
}

// Time-of-day suggestions (bonus): what fits the hour in India, filtered to the user's diet and allergies.
const MEALS = [
  { from: 6, to: 11, label: 'Breakfast', emoji: '🌅', cuisines: ['South Indian', 'Healthy'] },
  { from: 11, to: 16, label: 'Lunch', emoji: '☀️', cuisines: ['North Indian', 'Biryani', 'South Indian', 'Healthy'] },
  { from: 16, to: 19, label: 'Evening snacks', emoji: '☕', cuisines: ['Street Food', 'Chinese', 'Desserts'] },
  { from: 19, to: 23, label: 'Dinner', emoji: '🌙', cuisines: ['North Indian', 'Biryani', 'Chinese', 'Seafood'] },
  { from: 23, to: 30, label: 'Late night', emoji: '🦉', cuisines: ['Street Food', 'Desserts', 'Biryani', 'Chinese'] },
];

export function mealFor(date = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: 'numeric', hourCycle: 'h23' }).format(date));
  const h = hour < 6 ? hour + 24 : hour;
  return MEALS.find((m) => h >= m.from && h < m.to) || MEALS[0];
}

export function suggestions(user, { now = new Date(), limit = 6 } = {}) {
  const meal = mealFor(now);
  const picks = [];
  for (const r of catalog().restaurants.values()) {
    if (r.city !== user.city || !r.is_open || !meal.cuisines.includes(r.cuisine)) continue;
    for (const d of r.dishes) {
      const v = dishView(d, user, r);
      if (v.allowed_for_you) picks.push({ ...v, restaurant: { id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating } });
    }
  }
  // Highest rated first, faster delivery breaks ties; at most one dish per restaurant for variety.
  picks.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes);
  const seen = new Set();
  const out = [];
  for (const p of picks) {
    if (seen.has(p.restaurant.id)) continue;
    seen.add(p.restaurant.id);
    out.push(p);
    if (out.length >= limit) break;
  }
  return { meal: meal.label, emoji: meal.emoji, dishes: out };
}
