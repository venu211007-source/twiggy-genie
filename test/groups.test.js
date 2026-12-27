import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers.js';

let t;
before(async () => { t = await startApp(); });
after(async () => t.close());

const friend = (code, path, body, secret, method = 'POST') =>
  fetch(`${t.base}/api/g/${code}${path}`, { method, headers: { 'content-type': 'application/json', ...(secret ? { 'x-member-secret': secret } : {}) }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json() }));

test("group order: friends add dishes checked against their own diet, and the host orders once", async () => {
  const host = await t.evalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
  const menu = (await t.call('GET', '/api/restaurants/R001/menu', null, host)).body.dishes;
  await t.call('POST', '/api/cart/items', { dish_id: menu[0].id }, host);
  const g = (await t.call('POST', '/api/groups', {}, host)).body.group;
  assert.match(g.path, /^\/g\/[0-9A-F]{8}$/);

  assert.equal((await friend(g.code, '/items', { dish_id: menu[0].id })).status, 401); // must join first
  const joined = (await friend(g.code, '/join', { name: 'Ravi', diet: 'jain', allergens: [] })).body;
  const secret = joined.member_secret;
  const notJain = joined.menu.find((d) => !d.allowed_for_you);
  const jain = joined.menu.find((d) => d.allowed_for_you);
  assert.equal((await friend(g.code, '/items', { dish_id: notJain.id }, secret)).body.error.code, 'DISH_NOT_ALLOWED');
  assert.equal((await friend(g.code, '/items', { dish_id: jain.id, quantity: 2 }, secret)).status, 200);
  assert.equal((await friend(g.code, '/items', { dish_id: 'D0100' }, secret)).body.error.code, 'WRONG_RESTAURANT');

  const cart = (await t.call('GET', '/api/cart', null, host)).body;
  const ravi = cart.items.find((i) => i.added_by === 'Ravi');
  assert.equal(ravi.quantity, 2);
  // Split the bill: Ravi pays for his own dishes, the host for theirs.
  const split = Object.fromEntries(cart.split.map((p) => [p.name, p]));
  assert.equal(split.Ravi.items_total, jain.price * 2);
  assert.equal(split.You.items_total, menu[0].price);
  assert.equal(cart.split.reduce((s, p) => s + p.total, 0), cart.total);
  assert.equal((await friend(g.code, '', null, secret, 'GET')).body.your_share, jain.price * 2);

  const preview = (await t.call('POST', '/api/orders/preview', {}, host)).body;
  assert.equal(preview.items.length, 2);
  const order = await t.call('POST', '/api/orders', { confirmation_id: preview.confirmation_id, high_value_ack: preview.requires_high_value_ack }, host);
  assert.equal(order.status, 201);
  assert.equal(order.body.items.length, 2);
  assert.equal((await t.call('GET', '/api/cart', null, host)).body.empty, true);
  assert.equal((await friend(g.code, '', null, secret, 'GET')).body.error.code, 'GROUP_CLOSED');
});

test('time-of-day suggestions fit the profile', async () => {
  const token = await t.evalUser({ diet: 'veg', allergens: ['dairy'], city: 'Pune' });
  const s = (await t.call('GET', '/api/suggestions', null, token)).body;
  assert.ok(s.meal);
  for (const d of s.dishes) {
    assert.equal(d.veg_type, 'veg');
    assert.ok(!d.allergens.includes('dairy'));
  }
});
