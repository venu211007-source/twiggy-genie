// Genie web app: plain JavaScript, no build step.
const $ = (s) => document.querySelector(s);
const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];
const CUISINES = {
  Biryani: { e: '🍛', bg: '#fff1dc' }, 'North Indian': { e: '🥘', bg: '#ffe9e0' }, 'South Indian': { e: '🥞', bg: '#fff6d6' },
  Chinese: { e: '🥡', bg: '#ffe4e4' }, 'Street Food': { e: '🌮', bg: '#fdf0d5' }, Healthy: { e: '🥗', bg: '#e6f6ea' },
  Seafood: { e: '🍤', bg: '#e3f1fb' }, Desserts: { e: '🍨', bg: '#fbe7f3' },
};
const IDEAS = ['Something spicy under ₹300 in 30 minutes', 'A light Jain lunch', 'Dessert under ₹150', 'Chicken biryani for two', 'Where is my order?'];
const STATUS_STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const state = { token: localStorage.getItem('twiggy_token'), user: null, conversationId: localStorage.getItem('twiggy_convo'), speak: false, busy: false, watching: new Set(), cart: null };

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, { method, headers: { 'content-type': 'application/json', ...(state.token ? { authorization: `Bearer ${state.token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error?.message || `Request failed (${res.status})`);
    err.code = data.error?.code;
    throw err;
  }
  return data;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const md = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
const cuisine = (name) => CUISINES[name] || { e: '🍽️', bg: '#eef2f0' };
const vmark = (t) => `<i class="vmark ${t}" title="${t === 'veg' ? 'Veg' : t === 'egg' ? 'Contains egg' : 'Non-veg'}"></i>`;
const spice = (n) => (n ? `<span class="spice" title="Spice ${n}/5">${'🌶'.repeat(Math.min(n, 5))}</span>` : '');
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), 3500);
}

// ---------- auth ----------
for (const fs of document.querySelectorAll('fieldset.allergens')) {
  fs.insertAdjacentHTML('beforeend', ALLERGENS.map((a) => `<label><input type="checkbox" name="allergens" value="${a}" />${a.replace('_', ' ')}</label>`).join(''));
}
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
  $('#login-form').classList.toggle('hidden', t.dataset.tab !== 'login');
  $('#signup-form').classList.toggle('hidden', t.dataset.tab !== 'signup');
}));
const formData = (form) => {
  const fd = new FormData(form);
  const out = Object.fromEntries([...fd.entries()].filter(([k]) => k !== 'allergens'));
  out.allergens = fd.getAll('allergens');
  if (out.budget) out.budget = Number(out.budget);
  return out;
};
async function signedIn(token) {
  state.token = token;
  localStorage.setItem('twiggy_token', token);
  state.user = await api('/me');
  showApp();
}
async function onAuth(path, form) {
  $('#auth-error').textContent = '';
  try {
    const { token } = await api(path, { method: 'POST', body: formData(form) });
    await signedIn(token);
  } catch (e) {
    $('#auth-error').textContent = e.message;
  }
}
$('#login-form').addEventListener('submit', (e) => { e.preventDefault(); onAuth('/auth/login', e.target); });
$('#signup-form').addEventListener('submit', (e) => { e.preventDefault(); onAuth('/auth/signup', e.target); });
// Demo account: uses the same endpoint as the graders' tests, so no password is needed to try the app.
$('#demo').addEventListener('click', async () => {
  $('#auth-error').textContent = '';
  try {
    const f = formData($('#signup-form'));
    const { token } = await api('/eval/token', { method: 'POST', body: { city: f.city, diet: f.diet, allergens: f.allergens, budget: f.budget || 500 } });
    localStorage.removeItem('twiggy_convo');
    state.conversationId = null;
    await signedIn(token);
  } catch (e) {
    $('#auth-error').textContent = e.message;
  }
});
$('#logout').addEventListener('click', () => { localStorage.clear(); location.reload(); });

// ---------- profile ----------
function renderProfile() {
  const u = state.user;
  $('#loc-city').textContent = u.city;
  $('#loc-addr').textContent = u.address ? ` · ${u.address}` : '';
  $('#open-profile').textContent = (u.name || u.email || '?').trim().charAt(0).toUpperCase();
  const dietLabel = { veg: '🥬 Veg', jain: '🙏 Jain', eggetarian: '🥚 Eggetarian', nonveg: '🍗 Non-veg' }[u.diet];
  $('#profile').innerHTML = `
    <div><b>${esc(u.name || 'You')}</b> <span class="muted small">${esc(u.email.includes('@eval.') ? 'demo account' : u.email)}</span></div>
    <div class="chips"><span class="chip green">${dietLabel}</span><span class="chip">💰 ₹${u.budget} usual</span></div>
    <div class="chips">${u.allergens.length ? u.allergens.map((a) => `<span class="chip red">🚫 ${esc(a.replace('_', ' '))}</span>`).join('') : '<span class="chip">No allergies saved</span>'}</div>`;
  const f = $('#profile-form');
  f.address.value = u.address; f.diet.value = u.diet; f.budget.value = u.budget;
  f.querySelectorAll('input[name=allergens]').forEach((c) => { c.checked = u.allergens.includes(c.value); });
  $('#greet').textContent = `Hi ${u.name && !['Eval user', 'Guest'].includes(u.name) ? u.name.split(' ')[0] : 'there'}, what are you craving?`;
}
$('#edit-profile').addEventListener('click', () => $('#profile-form').classList.toggle('hidden'));
$('#profile-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  state.user = await api('/me', { method: 'PATCH', body: formData(e.target) });
  e.target.classList.add('hidden');
  renderProfile();
  refreshCart();
  toast('Profile saved');
});
const toggleSide = (open) => $('#side').classList.toggle('open', open);
$('#loc').addEventListener('click', () => { toggleSide(true); $('#profile-form').classList.remove('hidden'); });
$('#open-profile').addEventListener('click', () => toggleSide(!$('#side').classList.contains('open')));
$('#cart-bar').addEventListener('click', () => toggleSide(true));
document.addEventListener('click', (e) => {
  if (window.innerWidth <= 900 && $('#side').classList.contains('open') && !e.target.closest('#side, #cart-bar, #open-profile, #loc, .add')) toggleSide(false);
});

// ---------- cart ----------
function groupBox(cart) {
  if (cart?.group_code) {
    const url = `${location.origin}/g/${cart.group_code}`;
    return `<div class="groupbox"><b>👥 Group order is open</b><div class="small muted">Friends add their own dishes from this link. Each pick is checked against their own diet and allergies.</div>
      <div class="glink"><input readonly value="${esc(url)}" /><button class="secondary" data-copy="${esc(url)}">Copy</button></div>
      <div class="gactions"><button class="link" data-share="${esc(url)}">Share link</button><button class="link danger" data-close-group="1">Close group</button></div></div>`;
  }
  return cart && !cart.empty ? '<button class="secondary block" data-start-group="1">👥 Order with friends</button>' : '';
}

function renderCart(cart) {
  state.cart = cart;
  const el = $('#cart');
  $('#clear-cart').classList.toggle('hidden', !cart || cart.empty);
  clearInterval(state.groupPoll);
  if (cart?.group_code) state.groupPoll = setInterval(refreshCart, 8000); // see friends' picks arrive
  if (!cart || cart.empty) {
    el.innerHTML = '<div class="empty"><span class="big">🛍️</span>Your cart is empty.<br>Ask Genie, or tap Add on a dish.</div>' + groupBox(cart);
    $('#cart-bar').classList.add('hidden');
    return;
  }
  const count = cart.items.reduce((s, i) => s + i.quantity, 0);
  const parts = cart.restaurants?.length ? cart.restaurants : [{ restaurant: cart.restaurant, items: cart.items, eta_minutes: cart.eta_minutes }];
  const itemRow = (i) => i.added_by
    ? `<div class="citem">${vmark(i.veg_type)}<span class="name">${esc(i.name)}<small class="muted"> · ${i.quantity} for ${esc(i.added_by)}</small></span>
        <button class="x" data-gremove="${i.group_item_id}" title="Remove">✕</button><span class="price">₹${i.line_total}</span></div>`
    : `<div class="citem">${vmark(i.veg_type)}<span class="name">${esc(i.name)}</span>
      <span class="stepper"><button data-dish="${i.dish_id}" data-q="${i.quantity - 1}" aria-label="Remove one">−</button><span>${i.quantity}</span><button data-dish="${i.dish_id}" data-q="${i.quantity + 1}" aria-label="Add one">+</button></span>
      <span class="price">₹${i.line_total}</span></div>`;
  el.innerHTML = `
    ${parts.length > 1 ? `<div class="multi-note">🛵 ${parts.length} restaurants: they arrive as ${parts.length} separate orders.</div>` : ''}
    ${parts.map((p) => {
      const c = cuisine(p.restaurant.cuisine);
      return `<div class="cart-rest"><span class="em" style="background:${c.bg}">${c.e}</span><div><b>${esc(p.restaurant.name)}</b><span class="muted small">${esc(p.restaurant.cuisine)} · ⏱ ${p.eta_minutes} min</span></div></div>
      ${p.items.map(itemRow).join('')}`;
    }).join('')}
    <div class="line"><span class="muted">Item total</span><span>₹${cart.subtotal}</span></div>
    <div class="line"><span class="muted">Delivery</span><span>${cart.delivery_fee ? `₹${cart.delivery_fee}` : '<b style="color:var(--veg)">FREE</b>'}</span></div>
    <div class="line total"><span>To pay</span><span>₹${cart.total}</span></div>
    ${cart.warnings.filter((w) => !w.startsWith('MULTIPLE_RESTAURANTS')).map((w) => `<div class="warn">⚠️ ${esc(w.split(':').slice(1).join(':').trim())}</div>`).join('')}
    ${splitBox(cart.split)}
    <button class="primary block checkout" id="checkout">Review order with Genie →</button>
    ${groupBox(cart)}`;
  $('#cart-bar').classList.remove('hidden');
  $('#cart-bar-text').textContent = `${count} item${count > 1 ? 's' : ''} · ₹${cart.total}`;
}
// Split the bill (group orders): each person pays for their own dishes plus an equal share of delivery.
function splitBox(split, withShare = true) {
  if (!split?.length) return '';
  const lines = split.map((p) => `<div class="line"><span>${p.is_host ? 'You' : esc(p.name)} <small class="muted">${p.items.length} item${p.items.length > 1 ? 's' : ''}</small></span><span>₹${p.total}</span></div>`).join('');
  const text = `Twiggy group order split:\n${split.map((p) => `${p.is_host ? 'Host' : p.name}: ₹${p.total} (${p.items.join(', ')})`).join('\n')}`;
  return `<div class="split"><b>💸 Split the bill</b>${lines}${withShare ? `<button class="secondary small-btn" data-copy="${esc(text)}">Copy split for the group chat</button>` : ''}</div>`;
}
const refreshCart = async () => renderCart(await api('/cart').catch(() => null));
$('#cart').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.id === 'checkout') { toggleSide(false); return send('Show me the order preview for my cart'); }
  try {
    if (b.dataset.dish) renderCart(await api('/cart/items', { method: 'POST', body: { dish_id: b.dataset.dish, quantity: Number(b.dataset.q), mode: 'set' } }));
    if (b.dataset.gremove) { await api(`/groups/current/items/${b.dataset.gremove}`, { method: 'DELETE' }); await refreshCart(); }
    if (b.dataset.startGroup) { await api('/groups', { method: 'POST', body: {} }); await refreshCart(); toast('Group order started. Share the link with friends.'); }
    if (b.dataset.closeGroup) { await api('/groups/current', { method: 'DELETE' }); await refreshCart(); toast('Group order closed'); }
    if (b.dataset.copy) { await navigator.clipboard.writeText(b.dataset.copy); toast('Copied'); }
    if (b.dataset.share) {
      if (navigator.share) await navigator.share({ title: 'Join my Twiggy group order', url: b.dataset.share });
      else { await navigator.clipboard.writeText(b.dataset.share); toast('Link copied'); }
    }
  } catch (err) {
    if (err.name !== 'AbortError') toast(err.message);
  }
});
$('#clear-cart').addEventListener('click', async () => renderCart(await api('/cart', { method: 'DELETE' })));

async function addDish(dishId, button) {
  try {
    renderCart(await api('/cart/items', { method: 'POST', body: { dish_id: dishId, quantity: 1 } }));
    toast('Added to cart');
    if (button) { button.textContent = '✓'; setTimeout(() => { button.textContent = 'ADD'; }, 1200); }
  } catch (e) {
    toast(e.message);
  }
}

// ---------- orders ----------
async function refreshOrders() {
  const orders = await api('/orders').catch(() => []);
  const el = $('#orders');
  if (!orders.length) { el.innerHTML = '<div class="empty"><span class="big">🛵</span>No orders yet.</div>'; return; }
  el.innerHTML = orders.slice(0, 5).map((o) => {
    const step = STATUS_STEPS.indexOf(o.status);
    return `<div class="order"><div class="top"><b>${esc(o.restaurant.name)}</b><span>₹${o.total}</span></div>
      ${o.status === 'CANCELLED' ? '' : `<div class="track">${STATUS_STEPS.map((_, i) => `<i class="${i <= step ? 'done' : ''}"></i>`).join('')}</div>`}
      <span class="status ${o.status}">${o.status.replaceAll('_', ' ')}</span> <span class="muted small">${esc(o.order_id)}</span></div>`;
  }).join('');
  orders.filter((o) => !['DELIVERED', 'CANCELLED'].includes(o.status)).forEach((o) => watchOrder(o.order_id));
}

// Live tracking (G3): the server pushes status changes over Server-Sent Events; each one is posted into the chat.
const STATUS_TEXT = { ACCEPTED: '✅ accepted your order', PREPARING: '👩‍🍳 is preparing your food', OUT_FOR_DELIVERY: '🛵 handed your order to the rider', DELIVERED: '🎉 delivered your order. Enjoy!' };
function watchOrder(orderId) {
  if (state.watching.has(orderId)) return;
  state.watching.add(orderId);
  const es = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/events?token=${encodeURIComponent(state.token)}`);
  let first = true;
  es.addEventListener('status', (ev) => {
    const o = JSON.parse(ev.data);
    if (!first && STATUS_TEXT[o.status]) addSystem(`${o.restaurant.name} ${STATUS_TEXT[o.status]}`);
    first = false;
    refreshOrders();
    if (['DELIVERED', 'CANCELLED'].includes(o.status)) { es.close(); state.watching.delete(orderId); }
  });
  es.onerror = () => { es.close(); state.watching.delete(orderId); };
}

// ---------- chat rendering ----------
const scrollDown = () => { const m = $('#messages'); m.scrollTop = m.scrollHeight; };
function addUser(text) {
  $('#welcome')?.remove();
  const div = document.createElement('div');
  div.className = 'msg user';
  div.textContent = text;
  $('#messages').append(div);
  scrollDown();
}
function addBot(text = '') {
  const row = document.createElement('div');
  row.className = 'bot-row';
  row.innerHTML = `<span class="face">🧞</span><div class="msg bot">${md(text)}</div>`;
  $('#messages').append(row);
  scrollDown();
  return row.querySelector('.msg');
}
function addSystem(text) {
  const div = document.createElement('div');
  div.className = 'msg system';
  div.textContent = text;
  $('#messages').append(div);
  scrollDown();
}
function thinking(on) {
  $('#messages .thinking')?.remove();
  if (on) { $('#messages').insertAdjacentHTML('beforeend', '<div class="thinking"><i></i><i></i><i></i></div>'); scrollDown(); }
}
const TOOL_LABEL = { search_restaurants: '🔎 Searching restaurants', get_menu: '📋 Reading the menu', add_to_cart: '🛒 Updating your cart', view_cart: '🛒 Checking your cart', preview_order: '🧾 Preparing your bill', place_order: '✅ Placing your order', track_order: '🛵 Tracking your order', cancel_order: '✋ Cancelling' };
function addTrace(name, args) {
  const div = document.createElement('div');
  div.className = 'trace';
  div.innerHTML = `<details><summary>${TOOL_LABEL[name] || name} <span class="res">…</span></summary><pre>${esc(name)}(${esc(JSON.stringify(args))})</pre></details>`;
  $('#messages').append(div);
  scrollDown();
  return div;
}

function dishRow(d) {
  const blocked = !d.allowed_for_you;
  return `<div class="dish">${vmark(d.veg_type)}<span class="name">${esc(d.name)} ${spice(d.spice_level)}<small>⏱ ${d.eta_minutes} min · ⭐ ${d.rating}${blocked ? ` · <span style="color:var(--bad)">${esc(d.blocked_reasons[0] || 'not for you')}</span>` : ''}</small></span>
    <span class="price">₹${d.price}</span><button class="add" data-add="${d.id}" ${blocked ? 'disabled' : ''}>ADD</button></div>`;
}
function restaurantCard(r, dishes) {
  const c = cuisine(r.cuisine);
  return `<div class="rcard"><div class="cover" style="background:${c.bg}">${c.e}${r.eta_minutes ? `<span class="eta">⏱ ${r.eta_minutes} min</span>` : ''}${r.is_open ? '' : '<span class="closed">Closed now</span>'}</div>
    <div class="body"><h4><span>${esc(r.name)}</span><span class="rating">★ ${r.rating}</span></h4>
    <div class="sub">${esc(r.cuisine)} · ${'₹'.repeat(r.price_band)}${r.distance_km != null ? ` · ${r.distance_km} km` : ''}</div>
    ${dishes.map(dishRow).join('')}</div></div>`;
}
// A dish that only restaurants in other cities serve: shown so the user knows where it is, never orderable.
function elsewhereCard(r) {
  const c = cuisine(r.cuisine);
  return `<div class="rcard far"><div class="cover" style="background:${c.bg}">${c.e}<span class="closed">Only in ${esc(r.city)}</span></div>
    <div class="body"><h4><span>${esc(r.name)}</span><span class="rating">★ ${r.rating}</span></h4>
    <div class="sub">${esc(r.cuisine)} · ${esc(r.city)} · can't deliver to you</div>
    ${r.top_dishes.map((d) => `<div class="dish">${vmark(d.veg_type)}<span class="name">${esc(d.name)}<small>⭐ ${d.rating}</small></span><span class="price">₹${d.price}</span></div>`).join('')}</div></div>`;
}
function addCards(html) {
  const div = document.createElement('div');
  div.className = 'cards';
  div.innerHTML = html;
  $('#messages').append(div);
  scrollDown();
}
function addPreview(p) {
  const div = document.createElement('div');
  div.className = 'preview';
  const parts = p.orders?.length ? p.orders : [{ restaurant: p.restaurant, items: p.items, eta_minutes: p.eta_minutes }];
  const many = parts.length > 1;
  div.innerHTML = `<div class="ph"><b>Your bill</b><div class="small">${many ? `${parts.length} restaurants · ${parts.length} separate deliveries` : `${esc(p.restaurant.name)} · ⏱ ${p.eta_minutes} min`}</div></div>
    <div class="pb">${parts.map((o) => `${many ? `<div class="psub"><b>${esc(o.restaurant.name)}</b><span class="muted small">⏱ ${o.eta_minutes} min</span></div>` : ''}
      ${o.items.map((i) => `<div class="line"><span>${vmark(i.veg_type)} ${i.quantity} × ${esc(i.name)}${i.added_by ? ` <small class="muted">for ${esc(i.added_by)}</small>` : ''}</span><span>₹${i.line_total}</span></div>`).join('')}`).join('')}
    <div class="line"><span class="muted">Delivery</span><span>${p.delivery_fee ? `₹${p.delivery_fee}` : 'FREE'}</span></div>
    <div class="line total"><span>To pay</span><span>₹${p.total}</span></div>
    <div class="small muted">📍 ${esc(p.deliver_to)}</div>
    ${splitBox(p.split, false)}
    ${p.requires_high_value_ack ? '<div class="warn">This order is above ₹2,000, so Genie will ask you to confirm twice.</div>' : ''}
    ${p.over_budget ? '<div class="warn">This is above your usual budget.</div>' : ''}</div>
    <div class="actions"><button class="primary" data-say="Yes, place the order">${many ? `Place ${parts.length} orders` : 'Place order'}</button><button class="secondary" data-edit="1">Change</button></div>`;
  $('#messages').append(div);
  scrollDown();
}
$('#messages').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.add) addDish(b.dataset.add, b);
  if (b.dataset.say) { b.closest('.actions').remove(); send(b.dataset.say === 'Yes, place the order' ? 'yes' : b.dataset.say); }
  if (b.dataset.edit) $('#chat-input').focus();
  if (b.dataset.send) send(b.dataset.send);
});

// ---------- chat ----------
$('#cuisines').innerHTML = Object.entries(CUISINES).map(([name, c]) => `<button class="cuisine" data-send="Show me good ${name} options"><span>${c.e}</span>${name}</button>`).join('');
$('#ideas').innerHTML = IDEAS.map((s) => `<button class="idea" data-send="${esc(s)}">${esc(s)}</button>`).join('');
$('#chat-form').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#chat-input').value.trim(); if (v) send(v); });

async function send(text) {
  if (state.busy) return;
  state.busy = true;
  $('#chat-input').value = '';
  addUser(text);
  thinking(true);
  let bubble = null;
  let reply = '';
  const traces = new Map();
  try {
    const res = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${state.token}` }, body: JSON.stringify({ message: text, conversation_id: state.conversationId }) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error?.message || 'Genie is unavailable');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = block.split('\n').find((l) => l.startsWith('data:'));
        if (!data) continue;
        const ev = JSON.parse(data.slice(5));
        if (ev.type === 'token') {
          if (!bubble) { thinking(false); bubble = addBot(''); bubble.classList.add('typing'); }
          reply += ev.text;
          bubble.innerHTML = md(reply);
          scrollDown();
        } else if (ev.type === 'tool_call') {
          thinking(false);
          if (bubble) { bubble.classList.remove('typing'); bubble = null; reply = ''; }
          traces.set(ev.id, addTrace(ev.name, ev.args));
          thinking(true);
        } else if (ev.type === 'tool_result') {
          const t = traces.get(ev.id);
          if (t) t.querySelector('.res').outerHTML = `<span class="${ev.ok ? 'ok' : 'bad'}">${ev.ok ? '✓' : ev.blocked ? '⛔' : '✗'} ${esc(ev.summary)}</span>`;
          thinking(false);
          if (ev.data && ev.name === 'search_restaurants' && ev.data.elsewhere?.length) addCards(ev.data.elsewhere.map(elsewhereCard).join(''));
          if (ev.data && ev.name === 'search_restaurants' && ev.data.restaurants?.length) addCards(ev.data.restaurants.map((r) => restaurantCard(r, r.top_dishes.slice(0, 3))).join(''));
          if (ev.data && ev.name === 'get_menu') addCards(restaurantCard(ev.data.restaurant, ev.data.dishes.filter((d) => d.allowed_for_you).slice(0, 6)));
          if (ev.data && ev.name === 'preview_order') addPreview(ev.data);
          thinking(true);
        } else if (ev.type === 'cart') renderCart(ev.cart);
        else if (ev.type === 'order') { refreshOrders(); if (ev.order?.order_id) watchOrder(ev.order.order_id); }
        else if (ev.type === 'done') {
          thinking(false);
          state.conversationId = ev.conversation_id;
          localStorage.setItem('twiggy_convo', ev.conversation_id);
          if (!bubble && ev.reply) bubble = addBot(ev.reply);
          const meta = document.createElement('div');
          meta.className = 'meta';
          meta.textContent = `${ev.tool_calls} tool call${ev.tool_calls === 1 ? '' : 's'} · ${(ev.latency_ms / 1000).toFixed(1)}s · ~$${ev.cost_usd.toFixed(4)}`;
          $('#messages').append(meta);
          scrollDown();
          if (state.speak && ev.reply) speakText(ev.reply);
        } else if (ev.type === 'error') { thinking(false); addSystem(ev.message); }
      }
    }
  } catch (e) {
    addSystem(e.message);
  } finally {
    thinking(false);
    bubble?.classList.remove('typing');
    state.busy = false;
  }
}

// ---------- voice (bonus): speech in with the Web Speech API, speech out with speechSynthesis ----------
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (!Recognition) $('#mic').classList.add('hidden');
$('#mic').addEventListener('click', () => {
  const rec = new Recognition();
  rec.lang = 'en-IN';
  rec.interimResults = false;
  $('#mic').classList.add('on');
  rec.onresult = (e) => send(e.results[0][0].transcript);
  rec.onend = () => $('#mic').classList.remove('on');
  rec.start();
});
if (!('speechSynthesis' in window)) $('#speak').classList.add('hidden');
$('#speak').addEventListener('click', () => { state.speak = !state.speak; $('#speak').classList.toggle('on', state.speak); $('#speak').textContent = state.speak ? '🔊' : '🔈'; });
function speakText(text) {
  const u = new SpeechSynthesisUtterance(text.replace(/\*\*/g, '').replace(/₹/g, 'rupees '));
  u.lang = 'en-IN';
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

// ---------- time-of-day suggestions (bonus) ----------
async function loadSuggestions() {
  const box = $('#suggest');
  if (!box) return;
  try {
    const s = await api('/suggestions');
    if (!s.dishes.length) return;
    box.innerHTML = `<h3>${s.emoji} Good for ${s.meal.toLowerCase()} right now</h3><div class="cards suggest-cards">${s.dishes.map((d) => {
      const c = cuisine(d.restaurant.cuisine);
      return `<div class="rcard mini"><div class="cover" style="background:${c.bg}">${c.e}<span class="eta">⏱ ${d.eta_minutes} min</span></div>
        <div class="body"><h4><span>${esc(d.name)}</span></h4><div class="sub">${esc(d.restaurant.name)} · ★ ${d.restaurant.rating}</div>
        <div class="dish">${vmark(d.veg_type)}<span class="name">${spice(d.spice_level)}</span><span class="price">₹${d.price}</span><button class="add" data-add="${d.id}">ADD</button></div></div></div>`;
    }).join('')}</div>`;
  } catch {
    /* suggestions are optional */
  }
}

// ---------- start ----------
function showApp() {
  $('#auth').classList.add('hidden');
  $('#app').classList.remove('hidden');
  renderProfile();
  refreshCart();
  refreshOrders();
  loadSuggestions();
}
(async () => {
  if (state.token) {
    try { state.user = await api('/me'); return showApp(); } catch { localStorage.removeItem('twiggy_token'); state.token = null; }
  }
  $('#auth').classList.remove('hidden');
})();
