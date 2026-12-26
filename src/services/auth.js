// Sign-up, log-in and tokens. Passwords are hashed with bcrypt; tokens are signed JWTs.
// The same token works for the web app (Authorization: Bearer ...) and as the MCP bearer token.
import { randomUUID, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { one, query } from '../db/index.js';
import { AppError } from './errors.js';
import { cityCentre, normaliseCity } from '../lib/geo.js';
import { DIETS, normaliseAllergen } from '../lib/guardrails.js';

const PUBLIC_FIELDS = 'id, email, name, address, city, lat, lng, diet, allergens, budget';

export function issueToken(user) {
  return jwt.sign({ sub: user.id }, config.jwtSecret, { expiresIn: '45d' });
}

export async function userFromToken(token) {
  if (!token) throw new AppError('UNAUTHORIZED', 'Missing bearer token', 401);
  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret);
  } catch {
    throw new AppError('UNAUTHORIZED', 'Invalid or expired token', 401);
  }
  const user = await one(`SELECT ${PUBLIC_FIELDS} FROM users WHERE id = $1`, [payload.sub]);
  if (!user) throw new AppError('UNAUTHORIZED', 'User no longer exists', 401);
  return user;
}

// Validates and normalises a profile coming from a form, the eval endpoint or the agent.
export function cleanProfile(input = {}, { partial = false } = {}) {
  const out = {};
  if (input.diet !== undefined || !partial) {
    const diet = String(input.diet ?? 'veg').toLowerCase().replace(/[\s-]/g, '');
    const mapped = { vegetarian: 'veg', nonvegetarian: 'nonveg', egg: 'eggetarian' }[diet] || diet;
    if (!DIETS.includes(mapped)) throw new AppError('BAD_PROFILE', `diet must be one of ${DIETS.join(', ')}`);
    out.diet = mapped;
  }
  if (input.allergens !== undefined || !partial) {
    const list = Array.isArray(input.allergens) ? input.allergens : String(input.allergens || '').split(',');
    out.allergens = [...new Set(list.map(normaliseAllergen).filter(Boolean))];
  }
  if (input.city !== undefined || !partial) {
    const city = normaliseCity(input.city ?? 'Bengaluru');
    if (!city) throw new AppError('BAD_PROFILE', 'city must be one of Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune');
    out.city = city;
    const c = cityCentre(city);
    out.lat = Number.isFinite(Number(input.lat)) && input.lat !== undefined ? Number(input.lat) : c.lat;
    out.lng = Number.isFinite(Number(input.lng)) && input.lng !== undefined ? Number(input.lng) : c.lng;
  }
  if (input.budget !== undefined || !partial) {
    const budget = Math.round(Number(input.budget ?? 500));
    if (!Number.isFinite(budget) || budget <= 0) throw new AppError('BAD_PROFILE', 'budget must be a positive number of rupees');
    out.budget = budget;
  }
  if (input.address !== undefined) out.address = String(input.address).slice(0, 300);
  if (input.name !== undefined) out.name = String(input.name).slice(0, 100);
  return out;
}

async function insertUser({ email, password, profile }) {
  const id = randomUUID();
  const hash = await bcrypt.hash(password, 10);
  const p = cleanProfile(profile);
  try {
    await query(
      `INSERT INTO users (id, email, password_hash, name, address, city, lat, lng, diet, allergens, budget)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, email.toLowerCase(), hash, p.name || '', p.address || `${p.city} city centre`, p.city, p.lat, p.lng, p.diet, JSON.stringify(p.allergens), p.budget],
    );
  } catch (e) {
    if (String(e.message).includes('unique') || e.code === '23505') throw new AppError('EMAIL_TAKEN', 'An account with this email already exists', 409);
    throw e;
  }
  return one(`SELECT ${PUBLIC_FIELDS} FROM users WHERE id = $1`, [id]);
}

export async function signUp({ email, password, ...profile }) {
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AppError('BAD_EMAIL', 'A valid email is required');
  if (!password || String(password).length < 8) throw new AppError('WEAK_PASSWORD', 'Password must be at least 8 characters');
  const user = await insertUser({ email, password: String(password), profile });
  return { user, token: issueToken(user) };
}

export async function logIn({ email, password }) {
  const row = await one('SELECT id, password_hash FROM users WHERE email = $1', [String(email || '').toLowerCase()]);
  if (!row || !(await bcrypt.compare(String(password || ''), row.password_hash))) throw new AppError('BAD_LOGIN', 'Wrong email or password', 401);
  const user = await one(`SELECT ${PUBLIC_FIELDS} FROM users WHERE id = $1`, [row.id]);
  return { user, token: issueToken(user) };
}

// Required by the graders: POST /api/eval/token creates a fresh user with the given profile.
export async function createEvalUser(profile = {}) {
  const email = `eval-${randomUUID()}@eval.twiggy.test`;
  const user = await insertUser({ email, password: randomBytes(18).toString('hex'), profile: { name: 'Eval user', ...profile } });
  return { user, token: issueToken(user) };
}

export async function updateProfile(userId, input) {
  const p = cleanProfile(input, { partial: true });
  const sets = [];
  const params = [];
  for (const [k, v] of Object.entries(p)) {
    params.push(k === 'allergens' ? JSON.stringify(v) : v);
    sets.push(`${k} = $${params.length}`);
  }
  if (sets.length) {
    params.push(userId);
    await query(`UPDATE users SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
  }
  return one(`SELECT ${PUBLIC_FIELDS} FROM users WHERE id = $1`, [userId]);
}
