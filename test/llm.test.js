import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.LLM_API_KEY = 'test-key';
process.env.LLM_MODEL = 'main-model';
process.env.LLM_FALLBACK_MODELS = 'backup-a,backup-b';
const { chat, LlmQuotaError, resetModelState } = await import('../src/agent/llm.js');

const sse = (text) => new Response(
  `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`,
  { status: 200, headers: { 'content-type': 'text/event-stream' } },
);

test('falls back to the next model when one is out of quota, and keeps using it', async (t) => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { model } = JSON.parse(init.body);
    asked.push(model);
    if (model === 'main-model') return new Response('{"error":"quota"}', { status: 429, headers: { 'retry-after': '0' } });
    if (model === 'backup-a') return new Response('not found', { status: 404 });
    return sse('hello');
  });
  const out = await chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(out.content, 'hello');
  assert.deepEqual(asked.filter((m) => m !== 'main-model'), ['backup-a', 'backup-b']);
  asked.length = 0;
  await chat({ messages: [{ role: 'user', content: 'again' }] });
  assert.deepEqual(asked, ['backup-b']);
});

test('says the quota is used up in plain words when every model is out', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{"error":"quota"}', { status: 429, headers: { 'retry-after': '0' } }));
  await assert.rejects(chat({ messages: [{ role: 'user', content: 'hi' }] }), (e) => e instanceof LlmQuotaError && e.code === 'LLM_QUOTA');
});

test('reads the provider model list when configured backups do not exist', async (t) => {
  resetModelState();
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).endsWith('/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'models/listed-flash-lite' }, { id: 'models/listed-flash-image' }, { id: 'models/other-pro' }] }), { status: 200 });
    }
    const { model } = JSON.parse(init.body);
    asked.push(model);
    if (model === 'listed-flash-lite') return sse('found it');
    if (model === 'main-model') return new Response('{"error":"quota"}', { status: 429, headers: { 'retry-after': '0' } });
    return new Response('not found', { status: 404 });
  });
  const out = await chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(out.content, 'found it');
  assert.ok(!asked.includes('listed-flash-image') && !asked.includes('other-pro'));
});
