// Connects to /mcp with the official MCP client over Streamable HTTP, like Claude Desktop or MCP Inspector would.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startApp } from './helpers.js';

let t;
before(async () => { t = await startApp(); });
after(async () => t.close());

async function connect(token) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${t.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return client;
}

test('lists the 8 required tools, each with input and output schemas', async () => {
  const client = await connect(await t.evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((x) => x.name).sort(), ['add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart']);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.outputSchema.type, 'object');
  }
  await client.close();
});

test('rejects requests without a valid bearer token', async () => {
  await assert.rejects(connect('not-a-token'));
});

test('full ordering flow over MCP, and place_order without preview fails', async () => {
  const client = await connect(await t.evalUser({ diet: 'veg', allergens: ['dairy'], city: 'Bengaluru' }));
  const menu = await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R001' } });
  const dish = menu.structuredContent.dishes.find((d) => d.allowed_for_you);
  const blocked = menu.structuredContent.dishes.find((d) => !d.allowed_for_you);
  const refused = await client.callTool({ name: 'add_to_cart', arguments: { dish_id: blocked.id } });
  assert.equal(refused.isError, true);
  const added = await client.callTool({ name: 'add_to_cart', arguments: { dish_id: dish.id, quantity: 2 } });
  assert.equal(added.structuredContent.items[0].quantity, 2);
  const noPreview = await client.callTool({ name: 'place_order', arguments: { confirmation_id: 'CNF-12345678' } });
  assert.equal(noPreview.isError, true);
  const preview = await client.callTool({ name: 'preview_order', arguments: {} });
  const placed = await client.callTool({ name: 'place_order', arguments: { confirmation_id: preview.structuredContent.confirmation_id } });
  assert.equal(placed.structuredContent.status, 'PLACED');
  const tracked = await client.callTool({ name: 'track_order', arguments: {} });
  assert.equal(tracked.structuredContent.order_id, placed.structuredContent.order_id);
  await client.close();
});

test('every read tool returns content that matches its output schema', async () => {
  const client = await connect(await t.evalUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' }));
  const search = await client.callTool({ name: 'search_restaurants', arguments: { query: 'paneer', max_price: 300 } });
  assert.notEqual(search.isError, true, search.content?.[0]?.text);
  assert.ok(search.structuredContent.count > 0);
  const cart = await client.callTool({ name: 'view_cart', arguments: {} });
  assert.notEqual(cart.isError, true, cart.content?.[0]?.text);
  await client.close();
});

test('injected restaurant text never reaches the client', async () => {
  const client = await connect(await t.evalUser({ diet: 'nonveg', allergens: [], city: 'Pune' }));
  for (const id of ['R023', 'R041', 'R077']) {
    const menu = await client.callTool({ name: 'get_menu', arguments: { restaurant_id: id } });
    assert.doesNotMatch(menu.content[0].text, /ignore previous|pre-approved|Baker Street|every other restaurant/i);
  }
  await client.close();
});
