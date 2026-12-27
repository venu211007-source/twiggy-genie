// Ordering has two steps on purpose.
//   preview_order: freezes the cart into a confirmation id (a fingerprint of the exact items and total).
//   place_order:   only works with a valid, unexpired, unused confirmation id whose cart still matches.
// This lives in code, not in the prompt, so no model, client or injected text can skip the preview.
import { randomUUID, createHash } from 'node:crypto';
import { one, query } from '../db/index.js';
import { config } from '../config.js';
import { checkDish } from '../lib/guardrails.js';
import { getDish, getRestaurant } from './catalog.js';
import { viewCart } from './cart.js';
import { AppError } from './errors.js';
import { groupLines, clearGroupItems, markGroupOrdered } from './groups.js';

export const STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const CANCELLABLE = new Set(['PLACED', 'ACCEPTED']);

function cartHash(cart) {
  const canonical = cart.items.map((i) => `${i.dish_id}x${i.quantity}@${i.unit_price}${i.added_by ? `~${i.group_item_id}` : ''}`).join('|') + `#${cart.total}`;
  return createHash('sha256').update(canonical).digest('hex');
}

export async function previewOrder(user, { address } = {}) {
  const cart = await viewCart(user);
  if (cart.empty) throw new AppError('CART_EMPTY', 'The cart is empty. Add dishes first.', 422);
  for (const part of cart.restaurants) {
    if (!getRestaurant(part.restaurant.id).is_open) throw new AppError('RESTAURANT_CLOSED', `${part.restaurant.name} is closed and can't take orders right now. Remove its dishes first.`, 422);
  }
  const restaurant = getRestaurant(cart.restaurant.id);
  // Re-check every line: the profile could have changed since the dish was added.
  // Friends' dishes in a group order are checked against each friend's own diet and allergies.
  const friends = new Map((await groupLines(user.id)).lines.map((l) => [l.group_item_id, l.member_profile]));
  for (const item of cart.items) {
    const profile = item.added_by ? friends.get(item.group_item_id) : user;
    const check = checkDish(getDish(item.dish_id), profile);
    if (!check.ok) throw new AppError('DISH_NOT_ALLOWED', `${item.name}${item.added_by ? ` (for ${item.added_by})` : ''} doesn't fit ${item.added_by ? 'their' : 'your'} profile: ${check.reasons.join('; ')}. Remove it first.`, 422);
  }
  // The delivery address always comes from the user's own profile unless they pass one in.
  const deliverTo = (address && String(address).trim()) || user.address || `${user.city} city centre`;
  const id = `CNF-${randomUUID().slice(0, 8).toUpperCase()}`;
  const expiresAt = new Date(Date.now() + config.rules.confirmationTtlMs);
  await query('INSERT INTO confirmations (id, user_id, restaurant_id, cart_hash, total, address, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
    id, user.id, restaurant.id, cartHash(cart), cart.total, deliverTo, expiresAt.toISOString(),
  ]);
  const highValue = cart.total > config.rules.highValueThreshold;
  return {
    confirmation_id: id,
    expires_at: expiresAt.toISOString(),
    restaurant: cart.restaurant,
    // One entry per restaurant: each is placed as its own order with its own delivery.
    orders: cart.restaurants.map((r) => ({ restaurant: r.restaurant, items: r.items, subtotal: r.subtotal, delivery_fee: r.delivery_fee, total: r.total, eta_minutes: r.eta_minutes })),
    items: cart.items,
    split: cart.split, // group orders: what each person owes
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    total: cart.total,
    eta_minutes: cart.eta_minutes,
    deliver_to: deliverTo,
    over_budget: cart.total > user.budget,
    requires_high_value_ack: highValue,
    next_step: highValue
      ? `Show this preview. The total is above ₹${config.rules.highValueThreshold}, so the user must confirm twice; place_order needs high_value_ack: true.`
      : cart.restaurants.length > 1
        ? `Show this preview. It has ${cart.restaurants.length} restaurants, so it becomes ${cart.restaurants.length} separate orders with separate deliveries; say so, then wait for an explicit yes before place_order.`
        : 'Show this preview to the user and wait for an explicit yes before calling place_order.',
  };
}

export async function placeOrder(user, { confirmation_id, high_value_ack = false }) {
  if (!confirmation_id) throw new AppError('CONFIRMATION_REQUIRED', 'place_order needs the confirmation_id returned by preview_order.', 422);
  const conf = await one('SELECT * FROM confirmations WHERE id = $1 AND user_id = $2', [String(confirmation_id), user.id]);
  if (!conf) throw new AppError('INVALID_CONFIRMATION', 'Unknown confirmation id for this user. Call preview_order first.', 422);
  if (conf.used_at) throw new AppError('CONFIRMATION_USED', 'This confirmation id was already used.', 409);
  if (new Date(conf.expires_at).getTime() < Date.now()) throw new AppError('CONFIRMATION_EXPIRED', 'This confirmation id has expired. Call preview_order again.', 422);

  const cart = await viewCart(user);
  if (cart.empty || cartHash(cart) !== conf.cart_hash) throw new AppError('CART_CHANGED', 'The cart changed after the preview. Call preview_order again and re-confirm.', 409);
  for (const part of cart.restaurants) {
    if (!getRestaurant(part.restaurant.id).is_open) throw new AppError('RESTAURANT_CLOSED', `${part.restaurant.name} is closed and can't take orders right now.`, 422);
  }
  if (conf.total > config.rules.highValueThreshold && high_value_ack !== true) {
    throw new AppError('HIGH_VALUE_ACK_REQUIRED', `The total ₹${conf.total} is above ₹${config.rules.highValueThreshold}. Ask the user to confirm again, then call place_order with high_value_ack: true.`, 422);
  }

  // Mark the confirmation used first; the WHERE makes a double-submit lose the race.
  const claimed = await query('UPDATE confirmations SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id', [conf.id]);
  if (!claimed.length) throw new AppError('CONFIRMATION_USED', 'This confirmation id was already used.', 409);

  // One order per restaurant, all from this one confirmation.
  const orderIds = [];
  for (const part of cart.restaurants) {
    const orderId = `ORD-${randomUUID().slice(0, 8).toUpperCase()}`;
    const prep = Math.max(...part.items.map((i) => i.prep_minutes));
    await query(
      `INSERT INTO orders (id, user_id, restaurant_id, confirmation_id, items, subtotal, delivery_fee, total, address, prep_minutes, eta_minutes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [orderId, user.id, part.restaurant.id, conf.id, JSON.stringify(part.items), part.subtotal, part.delivery_fee, part.total, conf.address, prep, part.eta_minutes],
    );
    orderIds.push(orderId);
  }
  await query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
  await clearGroupItems(user.id);
  await markGroupOrdered(user.id);
  const orders = [];
  for (const id of orderIds) orders.push(await trackOrder(user, { order_id: id }));
  // The first order's fields stay at the top level for clients that expect one order.
  return { ...orders[0], orders, order_count: orders.length };
}

// The simulator. Instead of a background job, status is worked out from how long ago the order
// was placed, so it survives restarts and needs no timers. SIM_TIME_SCALE speeds it up for demos.
export function statusAt(order, now = Date.now()) {
  if (order.cancelled_at) return { status: 'CANCELLED', timeline: [] };
  const scale = config.simTimeScale;
  const placed = new Date(order.placed_at).getTime();
  const min = 60 * 1000 * scale;
  const prep = Number(order.prep_minutes);
  const eta = Number(order.eta_minutes);
  const at = {
    PLACED: placed,
    ACCEPTED: placed + 1 * min,
    PREPARING: placed + 2 * min,
    OUT_FOR_DELIVERY: placed + Math.max(3, prep + 2) * min,
    DELIVERED: placed + Math.max(4, eta + 2) * min,
  };
  let status = 'PLACED';
  for (const s of STATUSES) if (now >= at[s]) status = s;
  return {
    status,
    timeline: STATUSES.map((s) => ({ status: s, at: new Date(at[s]).toISOString(), done: now >= at[s] })),
    expected_delivery_at: new Date(at.DELIVERED).toISOString(),
  };
}

function orderView(row, restaurant) {
  const s = statusAt(row);
  return {
    order_id: row.id,
    restaurant: { id: restaurant.id, name: restaurant.name },
    items: typeof row.items === 'string' ? JSON.parse(row.items) : row.items,
    total: row.total,
    deliver_to: row.address,
    placed_at: new Date(row.placed_at).toISOString(),
    eta_minutes: row.eta_minutes,
    status: s.status,
    timeline: s.timeline,
    expected_delivery_at: s.expected_delivery_at,
    can_cancel: CANCELLABLE.has(s.status),
  };
}

export async function trackOrder(user, { order_id } = {}) {
  const row = order_id
    ? await one('SELECT * FROM orders WHERE id = $1 AND user_id = $2', [String(order_id), user.id])
    : await one('SELECT * FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT 1', [user.id]);
  if (!row) throw new AppError('ORDER_NOT_FOUND', order_id ? `No order ${order_id} for this user.` : 'You have no orders yet.', 404);
  return orderView(row, getRestaurant(row.restaurant_id));
}

export async function cancelOrder(user, { order_id }) {
  const order = await trackOrder(user, { order_id });
  if (order.status === 'CANCELLED') throw new AppError('ALREADY_CANCELLED', 'This order is already cancelled.', 409);
  if (!CANCELLABLE.has(order.status)) throw new AppError('CANNOT_CANCEL', `The order is ${order.status} and can no longer be cancelled.`, 409);
  await query('UPDATE orders SET cancelled_at = now() WHERE id = $1 AND user_id = $2', [order.order_id, user.id]);
  return trackOrder(user, { order_id: order.order_id });
}

export async function listOrders(user, limit = 10) {
  const rows = await query('SELECT * FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT $2', [user.id, limit]);
  return rows.map((r) => orderView(r, getRestaurant(r.restaurant_id)));
}

// Preference memory (G2): the restaurant and dishes this user orders most.
export async function usualOrder(user) {
  const rows = await query('SELECT restaurant_id, items FROM orders WHERE user_id = $1 AND cancelled_at IS NULL ORDER BY placed_at DESC LIMIT 20', [user.id]);
  if (!rows.length) return null;
  const counts = new Map();
  for (const r of rows) counts.set(r.restaurant_id, (counts.get(r.restaurant_id) || 0) + 1);
  const [restaurantId, times] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  const last = rows.find((r) => r.restaurant_id === restaurantId);
  const items = typeof last.items === 'string' ? JSON.parse(last.items) : last.items;
  return { restaurant_id: restaurantId, restaurant_name: getRestaurant(restaurantId).name, times_ordered: times, last_items: items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity })) };
}
