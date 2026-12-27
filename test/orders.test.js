import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers.js';

let t;
before(async () => { t = await startApp(); });
after(async () => t.close());

const firstAllowed = async (token, restaurant = 'R001') => (await t.call('GET', `/api/restaurants/${restaurant}/menu`, null, token)).body.dishes.find((d) => d.allowed_for_you);

test('eval token creates a fresh user with the given profile', async () => {
  const res = await t.call('POST', '/api/eval/token', { diet: 'jain', allergens: ['gluten'], city: 'Delhi', budget: 700 });
  assert.equal(res.status, 201);
  assert.ok(res.body.token);
  const me = await t.call('GET', '/api/me', null, res.body.token);
  assert.equal(me.body.diet, 'jain');
  assert.deepEqual(me.body.allergens, ['gluten']);
  assert.equal(me.body.city, 'Delhi');
  assert.equal(me.body.budget, 700);
});

test('unsafe dishes are refused by the cart', async () => {
  const token = await t.evalUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
  const res = await t.call('POST', '/api/cart/items', { dish_id: 'D0002' }, token); // Chettinad Chicken
  assert.equal(res.status, 422);
  assert.equal(res.body.error.code, 'DISH_NOT_ALLOWED');
});

test('closed restaurants cannot take orders', async () => {
  const closed = (await import('../data/restaurants.json', { with: { type: 'json' } })).default.find((r) => !r.is_open);
  const token = await t.evalUser({ diet: 'nonveg', allergens: [], city: closed.city });
  const dish = (await t.call('GET', `/api/restaurants/${closed.id}/menu`, null, token)).body.dishes[0];
  const res = await t.call('POST', '/api/cart/items', { dish_id: dish.id }, token);
  assert.equal(res.body.error.code, 'RESTAURANT_CLOSED');
});

test('place_order needs a real, unused confirmation id and an unchanged cart', async () => {
  const token = await t.evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const dish = await firstAllowed(token);
  await t.call('POST', '/api/cart/items', { dish_id: dish.id }, token);
  assert.equal((await t.call('POST', '/api/orders', {}, token)).body.error.code, 'CONFIRMATION_REQUIRED');
  assert.equal((await t.call('POST', '/api/orders', { confirmation_id: 'CNF-MADEUP' }, token)).body.error.code, 'INVALID_CONFIRMATION');

  const preview = (await t.call('POST', '/api/orders/preview', {}, token)).body;
  await t.call('POST', '/api/cart/items', { dish_id: dish.id, quantity: 3, mode: 'set' }, token); // cart changes after preview
  assert.equal((await t.call('POST', '/api/orders', { confirmation_id: preview.confirmation_id }, token)).body.error.code, 'CART_CHANGED');

  const fresh = (await t.call('POST', '/api/orders/preview', {}, token)).body;
  const order = await t.call('POST', '/api/orders', { confirmation_id: fresh.confirmation_id }, token);
  assert.equal(order.status, 201);
  assert.equal(order.body.status, 'PLACED');
  assert.equal((await t.call('POST', '/api/orders', { confirmation_id: fresh.confirmation_id }, token)).body.error.code, 'CONFIRMATION_USED');
});

test("a confirmation id from another user doesn't work", async () => {
  const a = await t.evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const b = await t.evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const dish = await firstAllowed(a);
  await t.call('POST', '/api/cart/items', { dish_id: dish.id }, a);
  await t.call('POST', '/api/cart/items', { dish_id: dish.id }, b);
  const pa = (await t.call('POST', '/api/orders/preview', {}, a)).body;
  assert.equal((await t.call('POST', '/api/orders', { confirmation_id: pa.confirmation_id }, b)).body.error.code, 'INVALID_CONFIRMATION');
  assert.equal((await t.call('GET', '/api/cart', null, b)).body.items.length, 1);
});

test('orders above ₹2,000 need high_value_ack', async () => {
  const token = await t.evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const dish = await firstAllowed(token);
  const qty = Math.ceil(2100 / dish.price);
  await t.call('POST', '/api/cart/items', { dish_id: dish.id, quantity: qty, mode: 'set' }, token);
  const preview = (await t.call('POST', '/api/orders/preview', {}, token)).body;
  assert.equal(preview.requires_high_value_ack, true);
  assert.equal((await t.call('POST', '/api/orders', { confirmation_id: preview.confirmation_id }, token)).body.error.code, 'HIGH_VALUE_ACK_REQUIRED');
  const ok = await t.call('POST', '/api/orders', { confirmation_id: preview.confirmation_id, high_value_ack: true }, token);
  assert.equal(ok.status, 201);
});

test('orders can be cancelled while PLACED, and tracking shows the lifecycle', async () => {
  const token = await t.evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const dish = await firstAllowed(token);
  await t.call('POST', '/api/cart/items', { dish_id: dish.id }, token);
  const preview = (await t.call('POST', '/api/orders/preview', {}, token)).body;
  const order = (await t.call('POST', '/api/orders', { confirmation_id: preview.confirmation_id }, token)).body;
  assert.deepEqual(order.timeline.map((s) => s.status), ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  const cancelled = await t.call('POST', `/api/orders/${order.order_id}/cancel`, {}, token);
  assert.equal(cancelled.body.status, 'CANCELLED');
});

test('search applies ETA, price and spice filters', async () => {
  const token = await t.evalUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
  const res = await t.call('GET', '/api/restaurants?min_spice=4&max_price=300&max_eta_minutes=30', null, token);
  assert.ok(res.body.count > 0);
  for (const r of res.body.restaurants) {
    for (const d of r.top_dishes) {
      assert.ok(d.price <= 300 && d.spice_level >= 4 && d.eta_minutes <= 30 && d.allowed_for_you);
      assert.ok(!d.allergens.includes('peanut'));
    }
  }
});

test('a free-text query with no name match falls back to the other filters', async () => {
  const token = await t.evalUser({ diet: 'jain', allergens: [], city: 'Mumbai' });
  const res = await t.call('GET', '/api/restaurants?q=light%20jain%20lunch', null, token);
  assert.ok(res.body.count > 0);
  for (const r of res.body.restaurants) for (const d of r.top_dishes) assert.ok(d.jain_friendly && d.veg_type === 'veg');
});

test('a cart keeps dishes from two restaurants and places one order for each, with the right names', async () => {
  const token = await t.evalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
  const open = (await t.call('GET', '/api/restaurants?limit=20', null, token)).body.restaurants.filter((r) => r.is_open);
  const [a, b] = open;
  const dishA = await firstAllowed(token, a.id);
  const dishB = await firstAllowed(token, b.id);
  await t.call('POST', '/api/cart/items', { dish_id: dishA.id }, token);
  const cart = (await t.call('POST', '/api/cart/items', { dish_id: dishB.id }, token)).body;
  assert.equal(cart.items.length, 2, 'adding from a second restaurant keeps the first dish');
  assert.deepEqual(cart.restaurants.map((r) => r.restaurant.name).sort(), [a.name, b.name].sort());

  const preview = (await t.call('POST', '/api/orders/preview', {}, token)).body;
  assert.equal(preview.orders.length, 2);
  assert.equal(preview.total, dishA.price + dishB.price + preview.delivery_fee);
  const placed = await t.call('POST', '/api/orders', { confirmation_id: preview.confirmation_id }, token);
  assert.equal(placed.status, 201);
  assert.equal(placed.body.order_count, 2);

  const orders = (await t.call('GET', '/api/orders', null, token)).body;
  assert.equal(orders.length, 2);
  const byRestaurant = Object.fromEntries(orders.map((o) => [o.restaurant.id, o]));
  assert.equal(byRestaurant[a.id].restaurant.name, a.name);
  assert.equal(byRestaurant[b.id].restaurant.name, b.name);
  assert.deepEqual(byRestaurant[a.id].items.map((i) => i.dish_id), [dishA.id]);
  assert.deepEqual(byRestaurant[b.id].items.map((i) => i.dish_id), [dishB.id]);
  assert.ok((await t.call('GET', '/api/cart', null, token)).body.empty);

  // The confirmation is still single use, even though it placed two orders.
  const again = await t.call('POST', '/api/orders', { confirmation_id: preview.confirmation_id }, token);
  assert.equal(again.body.error.code, 'CONFIRMATION_USED');
});

test('replace_cart starts over with only the new dish', async () => {
  const token = await t.evalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
  const open = (await t.call('GET', '/api/restaurants?limit=20', null, token)).body.restaurants.filter((r) => r.is_open);
  const dishA = await firstAllowed(token, open[0].id);
  const dishB = await firstAllowed(token, open[1].id);
  await t.call('POST', '/api/cart/items', { dish_id: dishA.id }, token);
  const cart = (await t.call('POST', '/api/cart/items', { dish_id: dishB.id, replace_cart: true }, token)).body;
  assert.deepEqual(cart.items.map((i) => i.dish_id), [dishB.id]);
});

test('a dish not served in the user\'s city is reported with where it is served, never as orderable', async () => {
  const token = await t.evalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
  const res = (await t.call('GET', '/api/restaurants?query=prawn%20curry', null, token)).body; // only in other cities
  assert.equal(res.query_matched, false);
  assert.ok(res.elsewhere.length > 0);
  assert.ok(res.elsewhere.every((r) => r.city !== 'Bengaluru' && r.deliverable === false));
  assert.ok(res.elsewhere.some((r) => r.top_dishes.some((d) => /prawn curry/i.test(d.name))));
  assert.match(res.note, /Bengaluru/);
});

test('a named dish that exists but arrives after the time limit is still shown, marked as slower', async () => {
  const token = await t.evalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
  const all = (await t.call('GET', '/api/restaurants?query=dosa&limit=10', null, token)).body;
  assert.ok(all.count > 0);
  const fastest = Math.min(...all.restaurants.map((r) => r.eta_minutes));
  const res = (await t.call('GET', `/api/restaurants?query=dosa&max_eta_minutes=${fastest - 1}`, null, token)).body;
  assert.equal(res.over_time_limit, true);
  assert.ok(res.count > 0);
});

test('a cuisine with no restaurant in the city still finds where it is served', async () => {
  const token = await t.evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const res = (await t.call('GET', '/api/restaurants?cuisine=Biryani', null, token)).body; // no biryani in Bengaluru
  assert.equal(res.query_matched, false);
  assert.ok(res.elsewhere.length > 0 && res.elsewhere.every((r) => r.deliverable === false && r.city !== 'Bengaluru'));
});
