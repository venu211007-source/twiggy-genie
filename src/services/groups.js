// Group orders (bonus feature). The host starts a group for one restaurant and shares a link.
// Friends open the link, say their name, diet and allergies, and add dishes. Each friend's dishes are
// checked against that friend's own diet and allergies, in code. The host sees everything in their
// cart and places one order through the normal preview → confirmation id → place flow.
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { one, query } from '../db/index.js';
import { checkDish, DIETS, normaliseAllergen } from '../lib/guardrails.js';
import { getDish, getRestaurant, restaurantSummary, dishView } from './catalog.js';
import { AppError } from './errors.js';

const GROUP_TTL_MS = 6 * 60 * 60 * 1000; // a group link works for 6 hours
const MAX_ITEMS_PER_MEMBER = 15;
const hash = (s) => createHash('sha256').update(s).digest('hex');
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

export async function openGroupFor(hostId) {
  return one("SELECT * FROM groups WHERE host_id = $1 AND status = 'open' AND expires_at > now() ORDER BY created_at DESC LIMIT 1", [hostId]);
}

async function loadGroup(code) {
  const g = await one('SELECT * FROM groups WHERE code = $1', [String(code || '').toUpperCase()]);
  if (!g) throw new AppError('GROUP_NOT_FOUND', 'This group order link is not valid.', 404);
  if (g.status !== 'open' || new Date(g.expires_at).getTime() < Date.now()) throw new AppError('GROUP_CLOSED', 'This group order is closed.', 410);
  return g;
}

export async function startGroup(host, { restaurant_id } = {}) {
  // Default to the restaurant already in the host's cart.
  let restaurantId = restaurant_id;
  if (!restaurantId) {
    const row = await one('SELECT d.restaurant_id FROM cart_items c JOIN dishes d ON d.id = c.dish_id WHERE c.user_id = $1 LIMIT 1', [host.id]);
    restaurantId = row?.restaurant_id;
  }
  if (!restaurantId) throw new AppError('PICK_RESTAURANT', 'Add a dish to your cart first, so friends order from the same restaurant.', 422);
  const r = getRestaurant(restaurantId);
  if (!r.is_open) throw new AppError('RESTAURANT_CLOSED', `${r.name} is closed right now.`, 422);
  if (r.city !== host.city) throw new AppError('WRONG_CITY', `${r.name} is in ${r.city}.`, 422);
  await query("UPDATE groups SET status = 'closed' WHERE host_id = $1 AND status = 'open'", [host.id]);
  const code = randomBytes(4).toString('hex').toUpperCase();
  await query('INSERT INTO groups (code, host_id, restaurant_id, expires_at) VALUES ($1,$2,$3,$4)', [code, host.id, r.id, new Date(Date.now() + GROUP_TTL_MS).toISOString()]);
  return groupForHost(host);
}

export async function closeGroup(host) {
  await query("UPDATE groups SET status = 'closed' WHERE host_id = $1 AND status = 'open'", [host.id]);
  return { closed: true };
}

// Items friends added, shaped like cart lines, for the host's cart.
export async function groupLines(hostId) {
  const g = await openGroupFor(hostId);
  if (!g) return { group: null, lines: [] };
  const rows = await query('SELECT gi.id, gi.dish_id, gi.quantity, gm.name, gm.diet, gm.allergens FROM group_items gi JOIN group_members gm ON gm.id = gi.member_id WHERE gi.code = $1 ORDER BY gm.name, gi.dish_id', [g.code]);
  const lines = rows.map((row) => {
    const d = getDish(row.dish_id);
    return {
      dish_id: d.id, name: d.name, unit_price: d.price, quantity: row.quantity, line_total: d.price * row.quantity, veg_type: d.veg_type,
      spice_level: d.spice_level, prep_minutes: d.prep_minutes, added_by: row.name, group_item_id: row.id,
      member_profile: { diet: row.diet, allergens: parse(row.allergens) },
    };
  });
  return { group: g, lines };
}

export async function groupForHost(host) {
  const { group, lines } = await groupLines(host.id);
  if (!group) return { group: null };
  return {
    group: { code: group.code, path: `/g/${group.code}`, restaurant: restaurantSummary(getRestaurant(group.restaurant_id)), expires_at: new Date(group.expires_at).toISOString() },
    items: lines.map(({ member_profile, ...l }) => l),
  };
}

export async function removeGroupItem(host, itemId) {
  const g = await openGroupFor(host.id);
  if (!g) throw new AppError('GROUP_NOT_FOUND', 'You have no open group order.', 404);
  await query('DELETE FROM group_items WHERE id = $1 AND code = $2', [itemId, g.code]);
  return groupForHost(host);
}

export async function clearGroupItems(hostId) {
  const g = await openGroupFor(hostId);
  if (g) await query('DELETE FROM group_items WHERE code = $1', [g.code]);
}

export async function markGroupOrdered(hostId) {
  await query("UPDATE groups SET status = 'ordered' WHERE host_id = $1 AND status = 'open'", [hostId]);
}

// ---------- public side, for friends with the link ----------

export async function publicGroup(code, memberSecret) {
  const g = await loadGroup(code);
  const host = await one('SELECT name FROM users WHERE id = $1', [g.host_id]);
  const r = getRestaurant(g.restaurant_id);
  const member = memberSecret ? await one('SELECT id, name, diet, allergens FROM group_members WHERE code = $1 AND secret = $2', [g.code, hash(memberSecret)]) : null;
  const profile = member ? { diet: member.diet, allergens: parse(member.allergens), lat: r.lat, lng: r.lng } : { diet: 'nonveg', allergens: [], lat: r.lat, lng: r.lng };
  const items = await query('SELECT gi.id, gi.dish_id, gi.quantity, gm.name, gm.id AS member_id FROM group_items gi JOIN group_members gm ON gm.id = gi.member_id WHERE gi.code = $1 ORDER BY gm.name', [g.code]);
  return {
    code: g.code,
    host_name: host?.name && !['Guest', 'Eval user'].includes(host.name) ? host.name.split(' ')[0] : 'Your friend',
    restaurant: restaurantSummary(r),
    you: member ? { name: member.name, diet: member.diet, allergens: parse(member.allergens) } : null,
    menu: r.dishes.map((d) => {
      const v = dishView(d, profile, r);
      return member ? v : { ...v, allowed_for_you: true, blocked_reasons: [] };
    }),
    items: items.map((i) => ({ id: i.id, name: getDish(i.dish_id).name, dish_id: i.dish_id, price: getDish(i.dish_id).price, quantity: i.quantity, added_by: i.name, mine: member ? i.member_id === member.id : false })),
    // Split the bill: what this friend pays the host for their own dishes.
    your_share: member ? items.filter((i) => i.member_id === member.id).reduce((s, i) => s + getDish(i.dish_id).price * i.quantity, 0) : null,
  };
}

export async function joinGroup(code, { name, diet, allergens } = {}) {
  const g = await loadGroup(code);
  const cleanName = String(name || '').trim().slice(0, 30);
  if (!cleanName) throw new AppError('NAME_REQUIRED', 'Tell the group your name.');
  const d = String(diet || 'veg').toLowerCase();
  if (!DIETS.includes(d)) throw new AppError('BAD_PROFILE', `diet must be one of ${DIETS.join(', ')}`);
  const list = [...new Set((Array.isArray(allergens) ? allergens : []).map(normaliseAllergen).filter(Boolean))];
  const count = await one('SELECT count(*)::int AS n FROM group_members WHERE code = $1', [g.code]);
  if (count.n >= 20) throw new AppError('GROUP_FULL', 'This group already has 20 people.', 409);
  const secret = randomBytes(18).toString('hex');
  await query('INSERT INTO group_members (id, code, name, diet, allergens, secret) VALUES ($1,$2,$3,$4,$5,$6)', [randomUUID(), g.code, cleanName, d, JSON.stringify(list), hash(secret)]);
  return { member_secret: secret, ...(await publicGroup(g.code, secret)) };
}

async function memberOf(g, secret) {
  const m = secret ? await one('SELECT * FROM group_members WHERE code = $1 AND secret = $2', [g.code, hash(secret)]) : null;
  if (!m) throw new AppError('JOIN_FIRST', 'Join the group with your name first.', 401);
  return { ...m, allergens: parse(m.allergens) };
}

export async function addGroupItem(code, secret, { dish_id, quantity = 1 }) {
  const g = await loadGroup(code);
  const member = await memberOf(g, secret);
  const dish = getDish(dish_id);
  if (dish.restaurant_id !== g.restaurant_id) throw new AppError('WRONG_RESTAURANT', 'This group is ordering from one restaurant only.', 422);
  if (!getRestaurant(g.restaurant_id).is_open) throw new AppError('RESTAURANT_CLOSED', 'The restaurant is closed right now.', 422);
  // Guardrail: the friend's own diet and allergies.
  const check = checkDish(dish, member);
  if (!check.ok) throw new AppError('DISH_NOT_ALLOWED', `${dish.name} can't be added for you: ${check.reasons.join('; ')}.`, 422);
  const qty = Math.floor(Number(quantity));
  if (!(qty >= 1 && qty <= 10)) throw new AppError('BAD_QUANTITY', 'quantity must be 1 to 10');
  const mine = await one('SELECT count(*)::int AS n FROM group_items WHERE member_id = $1', [member.id]);
  if (mine.n >= MAX_ITEMS_PER_MEMBER) throw new AppError('TOO_MANY_ITEMS', 'That is the most one person can add.', 409);
  await query('INSERT INTO group_items (id, code, member_id, dish_id, quantity) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), g.code, member.id, dish.id, qty]);
  return publicGroup(g.code, secret);
}

export async function removeMyGroupItem(code, secret, itemId) {
  const g = await loadGroup(code);
  const member = await memberOf(g, secret);
  await query('DELETE FROM group_items WHERE id = $1 AND member_id = $2', [itemId, member.id]);
  return publicGroup(g.code, secret);
}
