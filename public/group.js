// Friends' page for a group order. No account: the friend's secret is kept in this browser only.
const $ = (s) => document.querySelector(s);
const code = location.pathname.split('/').pop().toUpperCase();
const KEY = `twiggy_group_${code}`;
let secret = localStorage.getItem(KEY) || '';
const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const vmark = (t) => `<i class="vmark ${t}"></i>`;

function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), 3000);
}

async function call(path = '', { method = 'GET', body } = {}) {
  const res = await fetch(`/api/g/${code}${path}`, { method, headers: { 'content-type': 'application/json', ...(secret ? { 'x-member-secret': secret } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message || 'Something went wrong');
  return data;
}

$('#join-form .allergens').insertAdjacentHTML('beforeend', ALLERGENS.map((a) => `<label><input type="checkbox" name="allergens" value="${a}" />${a.replace('_', ' ')}</label>`).join(''));

let lastJson = '';
function render(g) {
  const json = JSON.stringify(g);
  if (json === lastJson) return; // only redraw when something changed, so buttons don't jump under a tap
  lastJson = json;
  $('#title').textContent = `${g.host_name}'s order from ${g.restaurant.name}`;
  $('#sub').textContent = `${g.restaurant.cuisine} · ★ ${g.restaurant.rating}${g.you ? ` · You're in as ${g.you.name}` : ''}`;
  $('#join').classList.toggle('hidden', Boolean(g.you));
  $('#items').innerHTML = g.items.length
    ? g.items.map((i) => `<div class="line"><span>${i.quantity} × ${esc(i.name)} <span class="muted small">· ${esc(i.added_by)}</span></span><span>₹${i.price * i.quantity} ${i.mine ? `<button class="x" data-del="${i.id}">✕</button>` : ''}</span></div>`).join('')
    : '<div class="empty">Nothing yet. Be the first to add a dish!</div>';
  if (g.you && g.your_share) $('#items').insertAdjacentHTML('beforeend', `<div class="line total"><span>💸 Your share${g.host_name === 'Your friend' ? ' (pay whoever places the order)' : ` to pay ${esc(g.host_name)}`}</span><span>₹${g.your_share}</span></div>`);
  $('#menu').innerHTML = g.menu.map((d) => `<div class="dish">${vmark(d.veg_type)}<span class="name">${esc(d.name)}<small>⭐ ${d.rating}${g.you && !d.allowed_for_you ? ` · <span style="color:var(--bad)">${esc(d.blocked_reasons[0])}</span>` : ''}</small></span>
    <span class="price">₹${d.price}</span><button class="add" data-add="${d.id}" ${!g.you || !d.allowed_for_you ? 'disabled' : ''}>ADD</button></div>`).join('');
}

async function load() {
  try {
    render(await call(''));
    $('#error').textContent = '';
  } catch (e) {
    $('#error').textContent = e.message;
    $('#title').textContent = 'Group order';
  }
}

$('#join-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    const g = await call('/join', { method: 'POST', body: { name: fd.get('name'), diet: fd.get('diet'), allergens: fd.getAll('allergens') } });
    secret = g.member_secret;
    localStorage.setItem(KEY, secret);
    render(g);
    toast(`Welcome, ${g.you.name}! Tap ADD on anything you like.`);
  } catch (err) {
    toast(err.message);
  }
});

document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  try {
    if (b.dataset.add) { render(await call('/items', { method: 'POST', body: { dish_id: b.dataset.add, quantity: 1 } })); toast('Added to the group order'); }
    if (b.dataset.del) render(await call(`/items/${b.dataset.del}`, { method: 'DELETE' }));
  } catch (err) {
    toast(err.message);
  }
});

load();
setInterval(load, 6000); // see what others add
