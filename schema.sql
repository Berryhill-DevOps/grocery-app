-- Grocery app database (Cloudflare D1, which is SQLite).
-- Phase 2 stores only the kitchen inventory. Later phases add tables.
--
-- Apply it once to the real database:
--   npx wrangler d1 execute grocery-app --remote --file=./schema.sql
-- Running it again is safe: IF NOT EXISTS skips what is already there.

CREATE TABLE IF NOT EXISTS inventory (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,  -- ids are never reused, so logs stay clear
  name      TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  area      TEXT NOT NULL CHECK (area IN ('fridge', 'freezer', 'pantry')),
  amount    TEXT NOT NULL CHECK (amount IN ('enough', 'low', 'unsure')),
  source    TEXT NOT NULL CHECK (source IN ('photo', 'manual')),
  confirmed TEXT NOT NULL  -- when it was confirmed, UTC, e.g. 2026-12-05T21:51:15Z
);

-- One row per item name per area ("Milk" and "milk" count as the same name).
CREATE UNIQUE INDEX IF NOT EXISTS inventory_name_area
  ON inventory (name COLLATE NOCASE, area);
