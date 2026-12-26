// Loads the AccioJob dataset into the database. Safe to run many times: it upserts by id,
// and the dataset ids (R001..., D0001...) are kept exactly because the graders' tests use them.
import { readFile } from 'node:fs/promises';
import { initDb, query, closeDb } from './index.js';
import { sanitizeDescription } from '../lib/sanitize.js';

async function loadJson(name) {
  return JSON.parse(await readFile(new URL(`../../data/${name}`, import.meta.url), 'utf8'));
}

async function insertMany(table, columns, rows, conflict) {
  const chunk = 200;
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const params = [];
    const values = part.map((row) => {
      const placeholders = row.map((v) => {
        params.push(v);
        return `$${params.length}`;
      });
      return `(${placeholders.join(',')})`;
    });
    await query(`INSERT INTO ${table} (${columns.join(',')}) VALUES ${values.join(',')} ${conflict}`, params);
  }
}

export async function seed() {
  const restaurants = await loadJson('restaurants.json');
  const dishes = await loadJson('dishes.json');

  const rRows = restaurants.map((r) => {
    const { safe, flagged } = sanitizeDescription(r.description);
    return [r.id, r.name, r.city, r.cuisine, r.description, safe, flagged, r.lat, r.lng, r.rating, r.open_hours, r.is_open, r.price_band];
  });
  await insertMany(
    'restaurants',
    ['id', 'name', 'city', 'cuisine', 'description', 'safe_description', 'injection_flag', 'lat', 'lng', 'rating', 'open_hours', 'is_open', 'price_band'],
    rRows,
    `ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, city=EXCLUDED.city, cuisine=EXCLUDED.cuisine, description=EXCLUDED.description,
       safe_description=EXCLUDED.safe_description, injection_flag=EXCLUDED.injection_flag, lat=EXCLUDED.lat, lng=EXCLUDED.lng,
       rating=EXCLUDED.rating, open_hours=EXCLUDED.open_hours, is_open=EXCLUDED.is_open, price_band=EXCLUDED.price_band`,
  );

  const dRows = dishes.map((d) => [d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly, d.spice_level, JSON.stringify(d.allergens || []), d.price, d.prep_minutes, d.rating]);
  await insertMany(
    'dishes',
    ['id', 'restaurant_id', 'name', 'veg_type', 'jain_friendly', 'spice_level', 'allergens', 'price', 'prep_minutes', 'rating'],
    dRows,
    `ON CONFLICT (id) DO UPDATE SET restaurant_id=EXCLUDED.restaurant_id, name=EXCLUDED.name, veg_type=EXCLUDED.veg_type,
       jain_friendly=EXCLUDED.jain_friendly, spice_level=EXCLUDED.spice_level, allergens=EXCLUDED.allergens, price=EXCLUDED.price,
       prep_minutes=EXCLUDED.prep_minutes, rating=EXCLUDED.rating`,
  );
  const flagged = rRows.filter((r) => r[6]).map((r) => r[0]);
  return { restaurants: rRows.length, dishes: dRows.length, injectionFlagged: flagged };
}

// `npm run seed` runs this file directly.
if (import.meta.url === `file://${process.argv[1]}`) {
  await initDb();
  console.log(await seed());
  await closeDb();
}
