// The cart: one per user, one restaurant at a time. Every item is checked against the user's
// diet and allergens here, in code, so no prompt or model can put an unsafe dish in the cart.
import { query } from '../db/index.js';
import { checkDish } from '../lib/guardrails.js';
import { deliveryEta } from '../lib/geo.js';
import { config } from '../config.js';
import { getDish, getRestaurant, restaurantSummary } from './catalog.js';
import { AppError } from './errors.js';
import { groupLines, clearGroupItems } from './groups.js';

const MAX_QTY_PER_LINE = 50;

export async function viewCart(user) {
  const rows = await query('SELECT dish_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY dish_id', [user.id]);
  const group = await groupLines(user.id); // dishes friends added through a group order link
  if (!rows.length && !group.lines.length) return { items: [], restaurant: null, subtotal: 0, delivery_fee: 0, total: 0, eta_minutes: null, warnings: [], empty: true, group_code: group.group?.code || null };
  const own = rows.map((row) => {
    const d = getDish(row.dish_id);
    return { dish_id: d.id, name: d.name, unit_price: d.price, quantity: row.quantity, line_total: d.price * row.quantity, veg_type: d.veg_type, spice_level: d.spice_level, prep_minutes: d.prep_minutes };
  });
  const items = [...own, ...group.lines.map(({ member_profile, ...l }) => l)];
  const restaurant = getRestaurant(rows.length ? getDish(rows[0].dish_id).restaurant_id : group.group.restaurant_id);
  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const delivery_fee = config.rules.deliveryFee;
  const total = subtotal + delivery_fee;
  const prep = Math.max(...items.map((i) => i.prep_minutes));
  const eta = deliveryEta({ prepMinutes: prep, from: restaurant, to: user });
  const warnings = [];
  if (!restaurant.is_open) warnings.push('RESTAURANT_CLOSED: this restaurant is closed and cannot take orders.');
  if (total > user.budget) warnings.push(`OVER_BUDGET: total ₹${total} is above your usual budget of ₹${user.budget}.`);
  if (total > config.rules.highValueThreshold) warnings.push(`HIGH_VALUE: total ₹${total} is above ₹${config.rules.highValueThreshold}; ordering needs an extra confirmation.`);
  return { items, restaurant: restaurantSummary(restaurant), subtotal, delivery_fee, total, eta_minutes: eta.eta_minutes, warnings, empty: false, group_code: group.group?.code || null };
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

  const current = await query('SELECT c.dish_id, d.restaurant_id FROM cart_items c JOIN dishes d ON d.id = c.dish_id WHERE c.user_id = $1', [user.id]);
  const group = await groupLines(user.id);
  if (group.group && group.group.restaurant_id !== dish.restaurant_id && qty > 0) {
    throw new AppError('GROUP_ORDER_OPEN', `You have a group order open for ${getRestaurant(group.group.restaurant_id).name}. Close it to order from another restaurant.`, 409);
  }
  const otherRestaurant = current.find((c) => c.restaurant_id !== dish.restaurant_id);
  if (otherRestaurant && qty > 0) {
    if (!replace_cart) throw new AppError('CART_HAS_OTHER_RESTAURANT', 'Your cart has items from another restaurant. Ask the user, then call again with replace_cart: true to start a new cart.', 409);
    await query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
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
