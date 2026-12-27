// The cart: one per user. It can hold dishes from several restaurants; each becomes its own order. Every item is checked against the user's
// diet and allergens here, in code, so no prompt or model can put an unsafe dish in the cart.
import { query } from '../db/index.js';
import { checkDish } from '../lib/guardrails.js';
import { deliveryEta } from '../lib/geo.js';
import { config } from '../config.js';
import { getDish, getRestaurant, restaurantSummary } from './catalog.js';
import { AppError } from './errors.js';
import { groupLines, clearGroupItems } from './groups.js';

const MAX_QTY_PER_LINE = 50;

/**
 * Who pays what in a group order: each person pays for their own dishes, and the delivery fee is
 * shared equally (any paisa left over goes to the host). Returns null when only the host ordered.
 */
export function billSplit(items, deliveryFee) {
  if (!items.some((i) => i.added_by)) return null;
  const people = new Map();
  for (const i of items) {
    const who = i.added_by || 'You';
    if (!people.has(who)) people.set(who, { name: who, is_host: !i.added_by, items_total: 0, items: [] });
    const p = people.get(who);
    p.items_total += i.line_total;
    p.items.push(`${i.quantity} × ${i.name}`);
  }
  const list = [...people.values()].sort((a, b) => Number(b.is_host) - Number(a.is_host));
  const each = Math.floor(deliveryFee / list.length);
  const leftover = deliveryFee - each * list.length;
  return list.map((p) => {
    const delivery_share = each + (p.is_host ? leftover : 0);
    return { ...p, delivery_share, total: p.items_total + delivery_share };
  });
}

export async function viewCart(user) {
  const rows = await query('SELECT dish_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY dish_id', [user.id]);
  const group = await groupLines(user.id); // dishes friends added through a group order link
  const empty = { items: [], restaurant: null, restaurants: [], subtotal: 0, delivery_fee: 0, total: 0, eta_minutes: null, warnings: [], empty: true, group_code: group.group?.code || null };
  if (!rows.length && !group.lines.length) return empty;
  const own = rows.map((row) => {
    const d = getDish(row.dish_id);
    return { dish_id: d.id, name: d.name, unit_price: d.price, quantity: row.quantity, line_total: d.price * row.quantity, veg_type: d.veg_type, spice_level: d.spice_level, prep_minutes: d.prep_minutes };
  });
  const items = [...own, ...group.lines.map(({ member_profile, ...l }) => l)].map((i) => {
    const r = getRestaurant(getDish(i.dish_id).restaurant_id);
    return { ...i, restaurant_id: r.id, restaurant_name: r.name };
  });

  // A cart can hold dishes from several restaurants. Each restaurant becomes its own order and
  // delivery at checkout, the way food apps split them, so each gets its own ETA and delivery fee.
  const byRestaurant = new Map();
  for (const item of items) {
    if (!byRestaurant.has(item.restaurant_id)) byRestaurant.set(item.restaurant_id, []);
    byRestaurant.get(item.restaurant_id).push(item);
  }
  const restaurants = [...byRestaurant.entries()].map(([id, lines]) => {
    const r = getRestaurant(id);
    const subtotal = lines.reduce((s, i) => s + i.line_total, 0);
    const eta = deliveryEta({ prepMinutes: Math.max(...lines.map((i) => i.prep_minutes)), from: r, to: user });
    return { restaurant: restaurantSummary(r), items: lines, subtotal, delivery_fee: config.rules.deliveryFee, total: subtotal + config.rules.deliveryFee, eta_minutes: eta.eta_minutes };
  });
  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const delivery_fee = restaurants.reduce((s, r) => s + r.delivery_fee, 0);
  const total = subtotal + delivery_fee;
  const warnings = [];
  for (const r of restaurants) if (!r.restaurant.is_open) warnings.push(`RESTAURANT_CLOSED: ${r.restaurant.name} is closed and cannot take orders.`);
  if (restaurants.length > 1) warnings.push(`MULTIPLE_RESTAURANTS: this cart has dishes from ${restaurants.length} restaurants, so it will be placed as ${restaurants.length} separate orders with separate deliveries.`);
  if (total > user.budget) warnings.push(`OVER_BUDGET: total ₹${total} is above your usual budget of ₹${user.budget}.`);
  if (total > config.rules.highValueThreshold) warnings.push(`HIGH_VALUE: total ₹${total} is above ₹${config.rules.highValueThreshold}; ordering needs an extra confirmation.`);
  return {
    items,
    split: billSplit(items, delivery_fee),
    restaurant: restaurants[0].restaurant, // the first restaurant, kept for clients that show one
    restaurants,
    subtotal,
    delivery_fee,
    total,
    eta_minutes: Math.max(...restaurants.map((r) => r.eta_minutes)),
    warnings,
    empty: false,
    group_code: group.group?.code || null,
  };
}

/**
 * Add a dish, or set its quantity. mode "add" adds to what is there; mode "set" makes the line
 * exactly `quantity`, and quantity 0 removes the line (used for "make it two" and swaps).
 */
export async function addToCart(user, { dish_id, quantity = 1, mode = 'add', replace_cart = false }) {
  const dish = getDish(dish_id);
  const restaurant = getRestaurant(dish.restaurant_id);
  const qty = Math.floor(Number(quantity));
  if (!Number.isFinite(qty) || qty < 0 || qty > MAX_QTY_PER_LINE) throw new AppError('BAD_QUANTITY', `quantity must be between 0 and ${MAX_QTY_PER_LINE}`);

  if (qty > 0) {
    // Guardrail 1: diet and allergens.
    const check = checkDish(dish, user);
    if (!check.ok) throw new AppError('DISH_NOT_ALLOWED', `${dish.name} can't be added: ${check.reasons.join('; ')}.`, 422, { dish_id: dish.id, reasons: check.reasons });
    // Guardrail 2: closed restaurants can't take orders.
    if (!restaurant.is_open) throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is closed and can't take orders right now.`, 422);
    // Guardrail 3: the restaurant must be in the user's city.
    if (restaurant.city !== user.city) throw new AppError('WRONG_CITY', `${restaurant.name} is in ${restaurant.city}; you're ordering in ${user.city}.`, 422);
  }

  // replace_cart empties the cart first, for "start over with this". Adding from another
  // restaurant no longer needs it: the cart keeps both and splits them into orders at checkout.
  if (replace_cart && qty > 0) {
    await query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    await clearGroupItems(user.id);
  }

  if (mode === 'set') {
    if (qty === 0) await query('DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2', [user.id, dish.id]);
    else await query('INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1,$2,$3) ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity', [user.id, dish.id, qty]);
  } else if (qty > 0) {
    await query(
      `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1,$2,$3)
       ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = LEAST(cart_items.quantity + EXCLUDED.quantity, ${MAX_QTY_PER_LINE})`,
      [user.id, dish.id, qty],
    );
  }
  return viewCart(user);
}

export async function clearCart(user) {
  await query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
  await clearGroupItems(user.id);
  return viewCart(user);
}
