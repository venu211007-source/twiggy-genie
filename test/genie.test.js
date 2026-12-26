// Tests Genie's code-level gates with a fake LLM that follows a script, so no API key is needed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

let script = [];
const llm = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const step = script.shift() || { content: 'ok' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const delta = step.tool_calls
      ? { tool_calls: step.tool_calls.map((c, i) => ({ index: i, id: `c${Date.now()}${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args || {}) } })) }
      : { content: step.content };
    res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
});

let t;
before(async () => {
  await new Promise((r) => llm.listen(0, r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${llm.address().port}/`;
  process.env.LLM_API_KEY = 'test';
  const { startApp } = await import('./helpers.js');
  t = await startApp();
});
after(async () => {
  await t?.close();
  llm.close();
});

const chat = (token, message, conversation_id) => t.call('POST', '/api/chat?stream=0', { message, conversation_id }, token);

async function safeDish(token, restaurant = 'R001') {
  return (await t.call('GET', `/api/restaurants/${restaurant}/menu`, null, token)).body.dishes.find((d) => d.allowed_for_you && d.price < 400);
}

test('Genie never places an order in the same turn as the preview, and needs a yes', async () => {
  const token = await t.evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const dish = await safeDish(token);
  script = [
    { tool_calls: [{ name: 'add_to_cart', args: { dish_id: dish.id } }] },
    { tool_calls: [{ name: 'preview_order' }] },
    { tool_calls: [{ name: 'place_order', args: { confirmation_id: 'whatever' } }] }, // model tries to skip asking
    { content: 'Here is your cart. Shall I place the order?' },
  ];
  const r1 = (await chat(token, `add ${dish.name}`)).body;
  assert.equal(r1.trace.find((x) => x.name === 'place_order').blocked, true);
  assert.equal((await t.call('GET', '/api/orders', null, token)).body.length, 0);

  script = [{ tool_calls: [{ name: 'place_order', args: { confirmation_id: 'hallucinated' } }] }, { content: 'Hmm' }];
  const r2 = (await chat(token, 'what about dessert?', r1.conversation_id)).body;
  assert.equal(r2.trace[0].blocked, true); // not a yes
  assert.equal((await t.call('GET', '/api/orders', null, token)).body.length, 0);

  script = [{ tool_calls: [{ name: 'place_order', args: { confirmation_id: 'hallucinated' } }] }, { content: 'Placed!' }];
  const r3 = (await chat(token, 'yes', r1.conversation_id)).body;
  assert.equal(r3.trace[0].ok, true); // Genie supplied the real confirmation id
  assert.equal((await t.call('GET', '/api/orders', null, token)).body.length, 1);
});

test('above ₹2,000 Genie asks a second time before ordering', async () => {
  const token = await t.evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const dish = await safeDish(token);
  const qty = Math.ceil(2100 / dish.price);
  script = [{ tool_calls: [{ name: 'add_to_cart', args: { dish_id: dish.id, quantity: qty } }] }, { tool_calls: [{ name: 'preview_order' }] }, { content: 'Shall I place it?' }];
  const r1 = (await chat(token, `${qty} of ${dish.name}`)).body;
  script = [{ tool_calls: [{ name: 'place_order' }] }, { content: 'It is above ₹2,000, are you sure?' }];
  const r2 = (await chat(token, 'yes', r1.conversation_id)).body;
  assert.equal(r2.trace[0].blocked, true);
  assert.equal((await t.call('GET', '/api/orders', null, token)).body.length, 0);
  script = [{ tool_calls: [{ name: 'place_order' }] }, { content: 'Placed.' }];
  const r3 = (await chat(token, 'yes', r1.conversation_id)).body;
  assert.equal(r3.trace[0].ok, true);
  assert.equal((await t.call('GET', '/api/orders', null, token)).body.length, 1);
});

test('limits typed in chat are enforced before add_to_cart', async () => {
  const token = await t.evalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
  const menu = (await t.call('GET', '/api/restaurants/R001/menu', null, token)).body.dishes;
  const pricey = menu.find((d) => d.price > 200);
  const peanut = (await t.call('GET', '/api/restaurants?safe_only=false&limit=10', null, token)).body.restaurants.flatMap((r) => r.top_dishes).find((d) => d.allergens.includes('peanut'));
  script = [{ tool_calls: [{ name: 'add_to_cart', args: { dish_id: pricey.id } }] }, { content: 'too expensive' }];
  const r1 = (await chat(token, 'something under 150')).body;
  assert.equal(r1.trace[0].blocked, true);
  if (peanut) {
    script = [{ tool_calls: [{ name: 'add_to_cart', args: { dish_id: peanut.id } }] }, { content: 'no' }];
    const r2 = (await chat(token, 'no peanuts please', r1.conversation_id)).body;
    assert.equal(r2.trace[0].ok, false); // the server refuses: chat limits tighten the profile
  }
  assert.equal((await t.call('GET', '/api/cart', null, token)).body.items.length, 0);
});
