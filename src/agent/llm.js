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

/**
 * One model call. Streams text through onToken and returns the full message plus token usage.
 * @returns {Promise<{content: string, tool_calls: object[], usage: {prompt_tokens:number, completion_tokens:number}}>}
 */
export async function chat({ messages, tools, onToken = () => {}, signal }) {
  if (!llmConfigured()) throw new Error('LLM_API_KEY is not set on the server');
  const res = await fetch(`${config.llm.baseUrl}chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.llm.apiKey}` },
    body: JSON.stringify({
      model: config.llm.model,
      messages,
      tools: tools?.length ? tools : undefined,
      tool_choice: tools?.length ? 'auto' : undefined,
      temperature: 0.2,
      stream: true,
      stream_options: { include_usage: true },
    }),
    signal,
  });
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    throw new Error(`LLM request failed (${res.status}): ${text.slice(0, 300)}`);
  }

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
