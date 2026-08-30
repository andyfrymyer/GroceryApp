-- Household grocery app schema (v2 — keyed on Walmart item IDs)
-- psql $DATABASE_URL -f db/schema.sql

CREATE TABLE IF NOT EXISTS people (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  color       TEXT NOT NULL DEFAULT '#1f6f45',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per product. walmart_item_id is the canonical key when we have it —
-- it is stable across name changes and repackaging, so no fuzzy matching needed.
-- Items added by hand from the app carry a null walmart_item_id until a
-- purchase links them up.
CREATE TABLE IF NOT EXISTS items (
  id               SERIAL PRIMARY KEY,
  walmart_item_id  BIGINT UNIQUE,
  full_name        TEXT NOT NULL,          -- the receipt string
  short_name       TEXT NOT NULL,          -- what the family calls it
  category         TEXT NOT NULL DEFAULT 'other',
  -- Defaults to true on purpose. A miscategorized product showing up in your
  -- grocery numbers is a visible, fixable annoyance; silently hiding food from
  -- them is not. src/rename-items.js demotes the ones that aren't groceries.
  is_grocery       BOOLEAN NOT NULL DEFAULT true,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS items_short_idx ON items (lower(short_name));
CREATE INDEX IF NOT EXISTS items_grocery_idx ON items (is_grocery);

-- Free-text requests ("goldfish", "the orange cheese crackers") mapped to an item.
CREATE TABLE IF NOT EXISTS item_aliases (
  id          SERIAL PRIMARY KEY,
  raw_text    TEXT NOT NULL UNIQUE,
  item_id     INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  source      TEXT NOT NULL DEFAULT 'auto',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS list_entries (
  id            SERIAL PRIMARY KEY,
  item_id       INTEGER REFERENCES items(id) ON DELETE CASCADE,
  free_text     TEXT,                      -- set when nothing in history matched
  requested_by  TEXT NOT NULL,
  qty           NUMERIC NOT NULL DEFAULT 1,
  note          TEXT,
  status        TEXT NOT NULL DEFAULT 'open',   -- open | bought | removed
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at     TIMESTAMPTZ,
  CHECK (item_id IS NOT NULL OR free_text IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS list_open_idx ON list_entries(status, created_at DESC);

CREATE TABLE IF NOT EXISTS orders (
  order_number   TEXT PRIMARY KEY,
  order_date     DATE NOT NULL,
  order_type     TEXT,
  fulfillment    TEXT,
  subtotal       NUMERIC,
  savings        NUMERIC,
  tax            NUMERIC,
  tip            NUMERIC,
  total          NUMERIC,
  total_with_tip NUMERIC
);
CREATE INDEX IF NOT EXISTS orders_date_idx ON orders(order_date DESC);

-- One row per line item. line_price is the LINE TOTAL, not the unit price:
-- verified against 33 products appearing at both qty 1 and qty 2, where the
-- qty-2 figure is exactly double the qty-1 figure.
CREATE TABLE IF NOT EXISTS purchases (
  id            SERIAL PRIMARY KEY,
  order_number  TEXT REFERENCES orders(order_number) ON DELETE CASCADE,
  item_id       INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  qty           NUMERIC NOT NULL DEFAULT 1,
  line_price    NUMERIC,
  unit_price    NUMERIC GENERATED ALWAYS AS (line_price / NULLIF(qty,0)) STORED,
  purchased_on  DATE NOT NULL,
  canceled      BOOLEAN NOT NULL DEFAULT false,
  source        TEXT NOT NULL DEFAULT 'csv',
  UNIQUE (order_number, item_id)
);
CREATE INDEX IF NOT EXISTS purchases_item_date_idx ON purchases(item_id, purchased_on DESC);
CREATE INDEX IF NOT EXISTS purchases_date_idx ON purchases(purchased_on DESC);
