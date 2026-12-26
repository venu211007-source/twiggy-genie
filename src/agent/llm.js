// A small client for any OpenAI-compatible chat completions API (Gemini, Groq, OpenRouter...).
// Written by hand instead of using an SDK so every step of streaming and tool calling is visible.
import { config } from '../config.js';

export function llmConfigured() {
  return Boolean(config.llm.apiKey);
}

export function costUsd(usage) {
  if (!usage) return 0;
  const { priceInputPerM, priceOutputPerM } = config.llm;
  return (usage.prompt_tokens * priceInputPerM + usage.completion_tokens * priceOutputPerM) / 1e6;
}

// Free tiers rate-limit hard; wait and retry on 429/503 instead of failing the user's turn.
async function fetchWithRetry(url, init, attempts = 3) {
  for (let i = 0; ; i++) {
    const res = await fetch(url, init);
    if ((res.status !== 429 && res.status !== 503) || i >= attempts - 1) return res;
    const retryAfter = Number(res.headers.get('retry-after')) || 2 ** i * 4;
    await res.body?.cancel();
    await new Promise((r) => setTimeout(r, Math.min(retryAfter, 20) * 1000));
  }
}

/** Error thrown when every model is out of quota, so the app can say so in plain words. */
export class LlmQuotaError extends Error {
  constructor(detail) {
    super('Genie has used up its free AI quota for now. Please try again in a little while.');
    this.code = 'LLM_QUOTA';
    this.detail = detail;
  }
}

// Remembers which model last worked, so later turns don't keep hitting an exhausted one.
let activeIndex = 0;
// Last failure per model (status and the start of the provider's message, never the key), shown on /api/health.
const lastFailures = {};
export function llmStatus() {
  return { active_model: models()[activeIndex], models: models(), last_failures: lastFailures };
}
const models = () => [config.llm.model, ...config.llm.fallbackModels.filter((m) => m !== config.llm.model)];

async function requestCompletion(body, signal) {
  const list = models();
  let last = null;
  let sawQuota = false;
  for (let step = 0; step < list.length; step++) {
    const index = (activeIndex + step) % list.length;
    const res = await fetchWithRetry(`${config.llm.baseUrl}chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.llm.apiKey}` },
      body: JSON.stringify({ ...body, model: list[index] }),
      signal,
    }, step === 0 ? 3 : 1);
    if (res.ok && res.body) {
      activeIndex = index;
      delete lastFailures[list[index]];
      return res;
    }
    const text = await res.text().catch(() => '');
    last = { status: res.status, text };
    if (res.status === 429) sawQuota = true;
    lastFailures[list[index]] = { status: res.status, at: new Date().toISOString(), message: text.replace(/\s+/g, ' ').slice(0, 160) };
    // Out of quota (429), or the model is unknown or not offered to this key (400/404): try the next model.
    // A bad key (401/403) or a server error is the same for every model, so stop there.
    if (![400, 404, 429].includes(res.status)) break;
    console.warn(`model ${list[index]} unavailable (${res.status}), trying the next one`);
  }
  if (sawQuota && last?.status !== 401 && last?.status !== 403) throw new LlmQuotaError(last.text.slice(0, 300));
  throw new Error(`LLM request failed (${last?.status}): ${String(last?.text).slice(0, 300)}`);
}

/**
 * One model call. Streams text through onToken and returns the full message plus token usage.
 * @returns {Promise<{content: string, tool_calls: object[], usage: {prompt_tokens:number, completion_tokens:number}}>}
 */
export async function chat({ messages, tools, onToken = () => {}, signal }) {
  if (!llmConfigured()) throw new Error('LLM_API_KEY is not set on the server');
  const res = await requestCompletion({
    messages,
    tools: tools?.length ? tools : undefined,
    tool_choice: tools?.length ? 'auto' : undefined,
    temperature: 0.2,
    stream: true,
    stream_options: { include_usage: true },
  }, signal);

  let content = '';
  const calls = []; // tool calls arrive in pieces; we glue them back together by index
  let usage = null;
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      let json;
      try {
        json = JSON.parse(data);
      } catch {
        continue;
      }
      if (json.usage) usage = json.usage;
      const delta = json.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.content) {
        content += delta.content;
        onToken(delta.content);
      }
      for (const [pos, tc] of (delta.tool_calls || []).entries()) {
        const i = tc.index ?? pos;
        calls[i] ||= { id: tc.id, type: 'function', function: { name: '', arguments: '' } };
        if (tc.id) calls[i].id = tc.id;
        if (tc.function?.name) calls[i].function.name += tc.function.name;
        if (tc.function?.arguments) calls[i].function.arguments += tc.function.arguments;
        if (tc.extra_content) calls[i].extra_content = tc.extra_content; // e.g. Gemini thought signatures
      }
    }
  }
  const tool_calls = calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${Date.now()}_${i}` }));
  // Some providers omit usage when streaming; fall back to a rough 4-characters-per-token estimate.
  usage ||= {
    prompt_tokens: Math.ceil(JSON.stringify(messages).length / 4),
    completion_tokens: Math.ceil((content.length + JSON.stringify(tool_calls).length) / 4),
    estimated: true,
  };
  return { content, tool_calls, usage };
}
