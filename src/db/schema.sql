-- Twiggy data model. Every cart line, confirmation, order and conversation belongs to exactly one user.
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL DEFAULT '',
  address       TEXT NOT NULL DEFAULT '',
  city          TEXT NOT NULL,
  lat           DOUBLE PRECISION NOT NULL,
  lng           DOUBLE PRECISION NOT NULL,
  diet          TEXT NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens     JSONB NOT NULL DEFAULT '[]',
  budget        INTEGER NOT NULL DEFAULT 500,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS restaurants (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  city             TEXT NOT NULL,
  cuisine          TEXT NOT NULL,
  description      TEXT NOT NULL,   -- raw text from the dataset, never shown to the model
  safe_description TEXT NOT NULL,   -- description with injected instructions removed
  injection_flag   BOOLEAN NOT NULL DEFAULT false,
  lat              DOUBLE PRECISION NOT NULL,
  lng              DOUBLE PRECISION NOT NULL,
  rating           REAL NOT NULL,
  open_hours       TEXT NOT NULL,
  is_open          BOOLEAN NOT NULL,
  price_band       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dishes (
  id            TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  name          TEXT NOT NULL,
  veg_type      TEXT NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  jain_friendly BOOLEAN NOT NULL,
  spice_level   INTEGER NOT NULL,
  allergens     JSONB NOT NULL DEFAULT '[]',
  price         INTEGER NOT NULL,
  prep_minutes  INTEGER NOT NULL,
  rating        REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant_idx ON dishes(restaurant_id);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dish_id  TEXT NOT NULL REFERENCES dishes(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, dish_id)
);

-- A confirmation id is a promise: "the user saw exactly this cart and this total".
CREATE TABLE IF NOT EXISTS confirmations (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL,
  cart_hash     TEXT NOT NULL,
  total         INTEGER NOT NULL,
  address       TEXT NOT NULL,
  expires_at    TIMESTAMPTZ NOT NULL,
  used_at       TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS orders (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id   TEXT NOT NULL REFERENCES restaurants(id),
  confirmation_id TEXT NOT NULL REFERENCES confirmations(id), -- one confirmation can place several orders (one per restaurant)
  items           JSONB NOT NULL,
  subtotal        INTEGER NOT NULL,
  delivery_fee    INTEGER NOT NULL,
  total           INTEGER NOT NULL,
  address         TEXT NOT NULL,
  prep_minutes    INTEGER NOT NULL,
  eta_minutes     INTEGER NOT NULL,
  placed_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders(user_id, placed_at DESC);

CREATE TABLE IF NOT EXISTS conversations (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  messages   JSONB NOT NULL DEFAULT '[]',
  state      JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Older databases made confirmation_id unique; a multi-restaurant cart now places one order per restaurant.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_confirmation_id_key;
CREATE INDEX IF NOT EXISTS orders_confirmation_idx ON orders(confirmation_id);

-- Group orders (bonus): the host shares a link; friends add dishes from one restaurant to the host's order.
CREATE TABLE IF NOT EXISTS groups (
  code          TEXT PRIMARY KEY,
  host_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','ordered')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS groups_host_idx ON groups(host_id, status);

-- Each friend says their own diet and allergies; their dishes are checked against those.
CREATE TABLE IF NOT EXISTS group_members (
  id         TEXT PRIMARY KEY,
  code       TEXT NOT NULL REFERENCES groups(code) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  diet       TEXT NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens  JSONB NOT NULL DEFAULT '[]',
  secret     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS group_items (
  id        TEXT PRIMARY KEY,
  code      TEXT NOT NULL REFERENCES groups(code) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES group_members(id) ON DELETE CASCADE,
  dish_id   TEXT NOT NULL REFERENCES dishes(id),
  quantity  INTEGER NOT NULL CHECK (quantity > 0 AND quantity <= 10)
);
