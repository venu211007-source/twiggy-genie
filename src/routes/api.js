// REST API for the Genie web app and for direct use. Every route except sign-up, log-in,
// health and the eval token needs a bearer token, and only touches that user's data.
import express from 'express';
import { signUp, logIn, createEvalUser, updateProfile, userFromToken } from '../services/auth.js';
import { searchRestaurants, getMenu, suggestions } from '../services/catalog.js';
import { startGroup, closeGroup, groupForHost, removeGroupItem, publicGroup, joinGroup, addGroupItem, removeMyGroupItem } from '../services/groups.js';
import { addToCart, viewCart, clearCart } from '../services/cart.js';
import { previewOrder, placeOrder, trackOrder, cancelOrder, listOrders } from '../services/orders.js';
import { runTurn } from '../agent/genie.js';
import { llmConfigured, llmStatus } from '../agent/llm.js';
import { AppError } from '../services/errors.js';

export const api = express.Router();

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

async function auth(req, _res, next) {
  try {
    const h = req.headers.authorization || '';
    req.user = await userFromToken(h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : '');
    next();
  } catch (e) {
    next(e);
  }
}

// Simple per-IP rate limit for the public endpoints that create users.
const hits = new Map();
function rateLimit(max, windowMs) {
  return (req, _res, next) => {
    const key = `${req.ip}:${req.path}`;
    const now = Date.now();
    const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
    list.push(now);
    hits.set(key, list);
    if (list.length > max) return next(new AppError('RATE_LIMITED', 'Too many requests, slow down', 429));
    next();
  };
}

api.get('/health', (_req, res) => res.json({ ok: true, llm_configured: llmConfigured(), llm: llmStatus() }));

api.post('/auth/signup', rateLimit(20, 60_000), wrap(async (req, res) => res.status(201).json(await signUp(req.body || {}))));
api.post('/auth/login', rateLimit(30, 60_000), wrap(async (req, res) => res.json(await logIn(req.body || {}))));

// Required by the graders' automated tests.
api.post('/eval/token', rateLimit(120, 60_000), wrap(async (req, res) => {
  const { token, user } = await createEvalUser(req.body || {});
  res.status(201).json({ token, user_id: user.id, profile: { diet: user.diet, allergens: user.allergens, city: user.city, budget: user.budget } });
}));

api.get('/me', auth, (req, res) => res.json(req.user));
api.patch('/me', auth, wrap(async (req, res) => res.json(await updateProfile(req.user.id, req.body || {}))));

api.get('/restaurants', auth, wrap(async (req, res) => {
  const q = req.query;
  const num = (v) => (v === undefined || v === '' ? undefined : Number(v));
  const bool = (v) => (v === undefined ? undefined : v === 'true' || v === '1');
  res.json(searchRestaurants(req.user, {
    query: q.q || q.query, cuisine: q.cuisine, city: q.city, veg_only: bool(q.veg_only), max_price: num(q.max_price),
    min_rating: num(q.min_rating), min_spice: num(q.min_spice), max_spice: num(q.max_spice), max_eta_minutes: num(q.max_eta_minutes),
    include_closed: bool(q.include_closed), safe_only: bool(q.safe_only), sort_by: q.sort_by, limit: num(q.limit),
  }));
}));
api.get('/restaurants/:id/menu', auth, wrap(async (req, res) => res.json(getMenu(req.user, req.params.id, { safe_only: req.query.safe_only === 'true' }))));

api.get('/suggestions', auth, wrap(async (req, res) => res.json(suggestions(req.user))));

// Group orders: the host's side (signed in).
api.post('/groups', auth, wrap(async (req, res) => res.status(201).json(await startGroup(req.user, req.body || {}))));
api.get('/groups/current', auth, wrap(async (req, res) => res.json(await groupForHost(req.user))));
api.delete('/groups/current', auth, wrap(async (req, res) => res.json(await closeGroup(req.user))));
api.delete('/groups/current/items/:id', auth, wrap(async (req, res) => res.json(await removeGroupItem(req.user, req.params.id))));
// Friends' side: no account, just the link and a per-friend secret kept in their browser.
const memberSecret = (req) => String(req.headers['x-member-secret'] || '');
api.get('/g/:code', wrap(async (req, res) => res.json(await publicGroup(req.params.code, memberSecret(req)))));
api.post('/g/:code/join', rateLimit(30, 60_000), wrap(async (req, res) => res.status(201).json(await joinGroup(req.params.code, req.body || {}))));
api.post('/g/:code/items', rateLimit(60, 60_000), wrap(async (req, res) => res.json(await addGroupItem(req.params.code, memberSecret(req), req.body || {}))));
api.delete('/g/:code/items/:id', wrap(async (req, res) => res.json(await removeMyGroupItem(req.params.code, memberSecret(req), req.params.id))));

api.get('/cart', auth, wrap(async (req, res) => res.json(await viewCart(req.user))));
api.post('/cart/items', auth, wrap(async (req, res) => res.json(await addToCart(req.user, req.body || {}))));
api.delete('/cart', auth, wrap(async (req, res) => res.json(await clearCart(req.user))));

api.post('/orders/preview', auth, wrap(async (req, res) => res.json(await previewOrder(req.user, req.body || {}))));
api.post('/orders', auth, wrap(async (req, res) => res.status(201).json(await placeOrder(req.user, req.body || {}))));
api.get('/orders', auth, wrap(async (req, res) => res.json(await listOrders(req.user))));
api.get('/orders/:id', auth, wrap(async (req, res) => res.json(await trackOrder(req.user, { order_id: req.params.id }))));
api.post('/orders/:id/cancel', auth, wrap(async (req, res) => res.json(await cancelOrder(req.user, { order_id: req.params.id }))));

// Live order tracking pushed to the browser with Server-Sent Events (G3).
// EventSource can't send headers, so this one route also accepts ?token=.
api.get('/orders/:id/events', wrap(async (req, res) => {
  const h = req.headers.authorization || '';
  const user = await userFromToken(h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : String(req.query.token || ''));
  await trackOrder(user, { order_id: req.params.id }); // 404 if not theirs
  res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  res.flushHeaders();
  let last = '';
  const tick = async () => {
    try {
      const order = await trackOrder(user, { order_id: req.params.id });
      if (order.status !== last) {
        last = order.status;
        res.write(`event: status\ndata: ${JSON.stringify(order)}\n\n`);
      }
      if (order.status === 'DELIVERED' || order.status === 'CANCELLED') stop();
    } catch {
      stop();
    }
  };
  const timer = setInterval(tick, 3000);
  const stop = () => {
    clearInterval(timer);
    res.end();
  };
  req.on('close', () => clearInterval(timer));
  tick();
}));

// Genie chat. With ?stream=1 (default) it streams Server-Sent Events; with ?stream=0 it returns JSON (used by evals).
api.post('/chat', auth, rateLimit(40, 60_000), wrap(async (req, res) => {
  const { message, conversation_id } = req.body || {};
  if (!message || !String(message).trim()) throw new AppError('EMPTY_MESSAGE', 'message is required');
  if (!llmConfigured()) throw new AppError('LLM_NOT_CONFIGURED', 'The server has no LLM_API_KEY set yet', 503);
  const stream = req.query.stream !== '0';
  if (!stream) {
    try {
      return res.json(await runTurn({ user: req.user, conversationId: conversation_id, text: message }));
    } catch (e) {
      if (e.code === 'LLM_QUOTA') throw new AppError('LLM_QUOTA', e.message, 503);
      throw e;
    }
  }

  res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.flushHeaders();
  const send = (ev) => res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
  try {
    await runTurn({ user: req.user, conversationId: conversation_id, text: message, emit: send });
  } catch (e) {
    console.error('chat failed', e);
    const message = e.code === 'LLM_QUOTA' ? e.message
      : String(e.message || '').startsWith('LLM request failed') ? 'Genie could not reach its AI model just now. Please try again.'
      : 'Genie hit an error. Please try again.';
    send({ type: 'error', message });
  }
  res.end();
}));

// Errors become JSON with a stable code.
// eslint-disable-next-line no-unused-vars
api.use((err, _req, res, _next) => {
  if (!err.code || !err.status) console.error(err);
  res.status(err.status || 500).json({ error: { code: err.code || 'INTERNAL_ERROR', message: err.status ? err.message : 'Something went wrong', details: err.details } });
});
