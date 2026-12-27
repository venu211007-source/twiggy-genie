// Genie: the agent loop. It talks to the Twiggy MCP server (the same tools external assistants use)
// through an in-process MCP client, and adds code-level gates around the model:
//   - place_order runs only if the user's latest message is a clear yes to the latest preview,
//     and Genie, not the model, supplies the confirmation id;
//   - above ₹2,000 a second yes is required;
//   - limits stated in chat ("no peanuts", "under 300", "in 30 minutes") are checked before add_to_cart.
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../mcp/server.js';
import { one, query } from '../db/index.js';
import { chat, costUsd } from './llm.js';
import { systemPrompt } from './prompt.js';
import { detectConstraints, isConfirmation, mergeLimits, tighten } from './constraints.js';
import { getDish, getRestaurant } from '../services/catalog.js';
import { viewCart } from '../services/cart.js';
import { usualOrder } from '../services/orders.js';
import { deliveryEta } from '../lib/geo.js';
import { config } from '../config.js';

const MAX_STEPS = 8;
const HISTORY_LIMIT = 30;

async function loadConversation(userId, id) {
  if (id) {
    const row = await one('SELECT id, messages, state FROM conversations WHERE id = $1 AND user_id = $2', [id, userId]);
    if (row) return { id: row.id, messages: parse(row.messages, []), state: parse(row.state, {}), isNew: false };
  }
  return { id: randomUUID(), messages: [], state: {}, isNew: true };
}

function parse(v, fallback) {
  if (v == null) return fallback;
  return typeof v === 'string' ? JSON.parse(v) : v;
}

async function saveConversation(userId, convo) {
  const messages = trimHistory(convo.messages);
  if (convo.isNew) {
    await query('INSERT INTO conversations (id, user_id, messages, state) VALUES ($1,$2,$3,$4)', [convo.id, userId, JSON.stringify(messages), JSON.stringify(convo.state)]);
    convo.isNew = false;
  } else {
    await query('UPDATE conversations SET messages = $1, state = $2, updated_at = now() WHERE id = $3 AND user_id = $4', [JSON.stringify(messages), JSON.stringify(convo.state), convo.id, userId]);
  }
}

// Keep the last N messages, never starting the window on a tool result (its call would be missing).
function trimHistory(messages) {
  let start = Math.max(0, messages.length - HISTORY_LIMIT);
  while (start < messages.length && messages[start].role !== 'user') start++;
  return messages.slice(start);
}

// Some providers (Gemini's OpenAI-compatible API among them) accept only a subset of JSON Schema.
// Keep the parts every provider understands: types, properties, required, enums, items, ranges, descriptions.
const SCHEMA_KEYS = new Set(['type', 'properties', 'required', 'description', 'enum', 'items', 'minimum', 'maximum']);
export function cleanSchema(schema) {
  if (Array.isArray(schema)) return schema.map(cleanSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (!SCHEMA_KEYS.has(k)) continue;
    if (k === 'properties') out.properties = Object.fromEntries(Object.entries(v).map(([name, sub]) => [name, cleanSchema(sub)]));
    else if (k === 'items') out.items = cleanSchema(v);
    else out[k] = v;
  }
  if (out.type === 'object' && !out.properties) out.properties = {};
  return out;
}

async function connectTools(user) {
  const server = createMcpServer(user);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'genie', version: '1.0.0' });
  await client.connect(clientSide);
  const { tools } = await client.listTools();
  const llmTools = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: cleanSchema(t.inputSchema) } }));
  return { client, llmTools, close: async () => { await client.close(); await server.close(); } };
}

function gateError(code, message) {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: { code, message, enforced_by: 'genie-code' } }) }] };
}

// Checks that run in code before a tool call reaches the MCP server.
async function gate({ name, args, user, limits, state, userText }) {
  if (name === 'place_order') {
    const preview = state.lastPreview;
    if (!preview) return { block: gateError('NO_PREVIEW', 'No order preview has been shown. Call preview_order and ask the user first.') };
    if (preview.turn >= state.turn) return { block: gateError('PREVIEW_NOT_YET_SEEN', 'The user has not seen this preview yet. Show it and wait for their reply before placing the order.') };
    if (!isConfirmation(userText)) return { block: gateError('USER_HAS_NOT_CONFIRMED', 'The latest user message is not a clear yes. Show the preview and ask "Shall I place the order?".') };
    // Above ₹2,000: the first yes only triggers a second question; a yes in a LATER message places it.
    const asked = state.highValueAsked;
    if (preview.requires_high_value_ack && !(asked && asked.id === preview.confirmation_id && asked.turn < state.turn)) {
      if (!asked || asked.id !== preview.confirmation_id) state.highValueAsked = { id: preview.confirmation_id, turn: state.turn };
      return { block: gateError('HIGH_VALUE_SECOND_CONFIRMATION', `The total is ₹${preview.total}, above ₹${config.rules.highValueThreshold}. Tell the user the amount and ask them to confirm once more.`) };
    }
    // Genie, not the model, decides which confirmation id is used and whether the high-value ack is given.
    return { args: { confirmation_id: preview.confirmation_id, high_value_ack: preview.requires_high_value_ack ? true : undefined } };
  }
  if (name === 'add_to_cart') {
    const qty = args.quantity ?? 1;
    if (qty > 0) {
      let dish;
      try {
        dish = getDish(args.dish_id);
      } catch {
        return { args }; // let the server report the unknown dish
      }
      if (limits.maxEta) {
        const eta = deliveryEta({ prepMinutes: dish.prep_minutes, from: getRestaurant(dish.restaurant_id), to: user }).eta_minutes;
        if (eta > limits.maxEta) return { block: gateError('OVER_TIME_LIMIT', `${dish.name} arrives in about ${eta} min; the user asked for ${limits.maxEta} min or less.`) };
      }
      if (limits.maxTotal) {
        const cart = await viewCart(user);
        // The cart keeps dishes from every restaurant (unless replace_cart empties it), and each
        // restaurant adds its own delivery fee, so the limit is checked against the whole cart.
        const others = args.replace_cart ? [] : cart.items.filter((i) => i.dish_id !== dish.id || i.added_by);
        const base = others.reduce((s, i) => s + i.line_total, 0);
        const existingQty = args.replace_cart ? 0 : cart.items.find((i) => i.dish_id === dish.id && !i.added_by)?.quantity || 0;
        const newQty = args.mode === 'set' ? qty : existingQty + qty;
        const restaurantCount = new Set([...others.map((i) => i.restaurant_id), ...(newQty > 0 ? [dish.restaurant_id] : [])]).size;
        const total = base + dish.price * newQty + config.rules.deliveryFee * restaurantCount;
        if (total > limits.maxTotal) return { block: gateError('OVER_PRICE_LIMIT', `That makes the total ₹${total} with delivery; the user's limit is ₹${limits.maxTotal}. Pick something cheaper or fewer.`) };
      }
    }
  }
  return { args };
}

function summarise(name, data) {
  if (!data) return '';
  if (name === 'search_restaurants') {
    if (data.query_matched === false) return `none nearby${data.elsewhere?.length ? `; served in ${[...new Set(data.elsewhere.map((r) => r.city))].join(', ')}` : ''}`;
    return `${data.count} restaurants${data.over_time_limit ? ', all slower than your time limit' : ''}`;
  }
  if (name === 'get_menu') return `${data.dishes?.length} dishes, ${data.allowed_count} fit your profile`;
  if (name === 'add_to_cart' || name === 'view_cart') return `${data.items?.length || 0} items, total ₹${data.total}`;
  if (name === 'preview_order') return `preview ₹${data.total}, id ${data.confirmation_id}`;
  if (name === 'place_order' && data.order_count > 1) return `${data.order_count} orders: ${data.orders.map((o) => o.order_id).join(', ')}`;
  if (['place_order', 'track_order', 'cancel_order'].includes(name)) return `${data.order_id}: ${data.status}`;
  return '';
}

/**
 * Run one user turn. `emit` receives streaming events for the web UI:
 * token, tool_call, tool_result, cart, order, done.
 */
export async function runTurn({ user: dbUser, conversationId, text, emit = () => {} }) {
  const started = Date.now();
  const convo = await loadConversation(dbUser.id, conversationId);
  convo.state.turn = (convo.state.turn || 0) + 1;
  convo.state.limits = mergeLimits(convo.state.limits, detectConstraints(text));
  const limits = convo.state.limits;
  const user = tighten(dbUser, limits); // stated limits make the profile stricter for this chat
  const usual = await usualOrder(dbUser).catch(() => null);

  convo.messages.push({ role: 'user', content: String(text).slice(0, 2000) });
  const tools = await connectTools(user);
  const usage = { prompt_tokens: 0, completion_tokens: 0 };
  let toolCalls = 0;
  let reply = '';
  const trace = [];
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const messages = [{ role: 'system', content: systemPrompt({ user, limits, usual }) }, ...trimHistory(convo.messages)];
      const out = await chat({ messages, tools: tools.llmTools, onToken: (t) => emit({ type: 'token', text: t }) });
      usage.prompt_tokens += out.usage.prompt_tokens || 0;
      usage.completion_tokens += out.usage.completion_tokens || 0;
      const assistant = { role: 'assistant', content: out.content || '' };
      if (out.tool_calls.length) assistant.tool_calls = out.tool_calls;
      convo.messages.push(assistant);
      if (!out.tool_calls.length) {
        reply = out.content;
        break;
      }
      for (const call of out.tool_calls) {
        toolCalls++;
        const name = call.function.name;
        let args = {};
        try {
          args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
        } catch {
          args = {};
        }
        emit({ type: 'tool_call', id: call.id, name, args });
        const g = await gate({ name, args, user, limits, state: convo.state, userText: text });
        const result = g.block || (await tools.client.callTool({ name, arguments: g.args }));
        const data = result.structuredContent || null;
        const ok = !result.isError;
        const resultText = result.content?.map((c) => c.text).join('\n') || '';
        let errorMessage = resultText.slice(0, 200);
        try {
          errorMessage = JSON.parse(resultText).error.message;
        } catch {
          /* keep raw text */
        }
        trace.push({ name, args: g.args || args, ok, blocked: Boolean(g.block), summary: ok ? summarise(name, data) : errorMessage });
        // Search results and previews also go to the web page, which draws them as cards.
        const uiData = ok && ['search_restaurants', 'get_menu', 'preview_order'].includes(name) ? data : undefined;
        emit({ type: 'tool_result', id: call.id, name, ok, blocked: Boolean(g.block), summary: trace.at(-1).summary, data: uiData });

        if (ok && name === 'preview_order') {
          convo.state.lastPreview = { confirmation_id: data.confirmation_id, total: data.total, requires_high_value_ack: data.requires_high_value_ack, turn: convo.state.turn };
        }
        if (ok && (name === 'add_to_cart' || name === 'place_order')) delete convo.state.lastPreview;
        if (ok && ['add_to_cart', 'view_cart', 'preview_order'].includes(name)) emit({ type: 'cart', cart: name === 'preview_order' ? await viewCart(user) : data });
        if (ok && ['place_order', 'track_order', 'cancel_order'].includes(name)) {
          emit({ type: 'order', order: data });
          if (name === 'place_order') emit({ type: 'cart', cart: await viewCart(user) });
        }
        convo.messages.push({ role: 'tool', tool_call_id: call.id, content: resultText.slice(0, 12000) });
      }
    }
    if (!reply) {
      // Step limit reached: ask the model for a final answer with no tools, so the user always gets a reply.
      const messages = [
        { role: 'system', content: systemPrompt({ user, limits, usual }) },
        ...trimHistory(convo.messages),
        { role: 'system', content: 'Stop calling tools. In two sentences, tell the user what you found so far and what they could change (price, cuisine or time) to get a match.' },
      ];
      const out = await chat({ messages, tools: [], onToken: (t) => emit({ type: 'token', text: t }) }).catch(() => null);
      reply = out?.content || 'Sorry, I could not finish that. Could you say it another way?';
      if (out) {
        usage.prompt_tokens += out.usage.prompt_tokens || 0;
        usage.completion_tokens += out.usage.completion_tokens || 0;
      }
      convo.messages.push({ role: 'assistant', content: reply });
    }
  } finally {
    await tools.close();
    await saveConversation(dbUser.id, convo);
  }
  const metrics = { latency_ms: Date.now() - started, tool_calls: toolCalls, usage, cost_usd: Number(costUsd(usage).toFixed(6)) };
  emit({ type: 'done', conversation_id: convo.id, reply, ...metrics });
  return { conversation_id: convo.id, reply, trace, limits, ...metrics };
}
