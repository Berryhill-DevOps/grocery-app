-- Grocery app database (Cloudflare D1, which is SQLite).
-- Phase 2: kitchen inventory. Phase 3: settings, dislikes, meals, Current Period.
-- Phase 4: meal ingredients, saved List taps, what cooking removed.
-- Phase 5: optional typed amounts on Kitchen items.
-- PR 6: Family / Just me on meals (the Worker upgrades an older meals table).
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

-- Phase 5 C12: an optional amount you type on a Kitchen item ("2 lb",
-- "12" eggs). Kept in its own table so this file stays safe to run again
-- (SQLite can't add a column only when it is missing). A photo never sets one.
-- The Worker deletes these rows together with their inventory row.
CREATE TABLE IF NOT EXISTS inventory_qty (
  inventory_id INTEGER PRIMARY KEY REFERENCES inventory(id),
  quantity     REAL NOT NULL CHECK (quantity > 0 AND quantity <= 1000),
  unit         TEXT NOT NULL CHECK (unit IN ('', 'lb', 'oz', 'cup', 'tbsp', 'tsp', 'clove', 'can', 'slice', 'bunch', 'head', 'package', 'pinch'))
);

-- ---------------------------------------------------------------------------
-- Phase 3: settings, dislikes, meal ideas and the Current Period.
-- ---------------------------------------------------------------------------

-- Simple settings: one row per setting. Values are text.
--   diet          Keto | Low-carb | No Diet
--   servings      1 to 12
--   generate_at   when Generate last called the AI (UTC), for the 30-second wait
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dislikes (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  name  TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  added TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS dislikes_name ON dislikes (name COLLATE NOCASE);

-- Every meal idea the AI returned and you were shown. Lists are JSON arrays.
-- PR 6 (C14): mode (Just me or Family) and the two Family diets. A database
-- made before PR 6 is upgraded by the Worker itself, once, in one transaction
-- (worker.js, upgradeMealsTable, logged as meals_upgrade). Keep the two copies
-- of this table the same.
CREATE TABLE IF NOT EXISTS meals (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  name             TEXT NOT NULL,
  description      TEXT NOT NULL,
  mode             TEXT NOT NULL DEFAULT 'just_me' CHECK (mode IN ('just_me', 'family')),
  meal_type        TEXT NOT NULL CHECK (meal_type IN ('Breakfast', 'Lunch', 'Dinner')),
  diet             TEXT NOT NULL CHECK (diet IN ('Keto', 'Low-carb', 'No Diet', 'Healthy', 'No preference')),
  main_ingredients TEXT NOT NULL,
  items_used       TEXT NOT NULL,
  items_missing    TEXT NOT NULL,
  prompt_version   TEXT NOT NULL,
  created          TEXT NOT NULL,
  CHECK ((mode = 'family') = (diet IN ('Healthy', 'No preference')))
);

-- Keyed by diet: each diet belongs to one mode (Just me or Family), so this is
-- one idea set per mode, diet and meal type.
CREATE TABLE IF NOT EXISTS idea_sets (
  diet      TEXT NOT NULL,
  meal_type TEXT NOT NULL,
  meal_ids  TEXT NOT NULL,
  PRIMARY KEY (diet, meal_type)
);

-- The Current Period: meals you picked.
CREATE TABLE IF NOT EXISTS period_meals (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  meal_id  INTEGER NOT NULL REFERENCES meals (id),
  servings INTEGER NOT NULL CHECK (servings BETWEEN 1 AND 12),
  status   TEXT NOT NULL CHECK (status IN ('chosen', 'cooked')),
  carried  INTEGER NOT NULL DEFAULT 0 CHECK (carried IN (0, 1)),
  added    TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Phase 4: ingredients with amounts, saved list taps, and cooking.
-- ---------------------------------------------------------------------------

-- Ingredients for 1 serving of a meal, built by the AI once, when the meal is
-- first picked. JSON array: [{ name, quantity, unit, staple }]. quantity 0
-- means "to taste" or unknown. Code multiplies by servings for the List.
CREATE TABLE IF NOT EXISTS meal_ingredients (
  meal_id        INTEGER PRIMARY KEY REFERENCES meals (id),
  items          TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  created        TEXT NOT NULL
);

-- "Have it" and "Buy it" taps on the List, kept until a new Period starts.
-- "Have it" also adds the item to the kitchen (inventory).
CREATE TABLE IF NOT EXISTS list_marks (
  name  TEXT NOT NULL COLLATE NOCASE PRIMARY KEY,
  mark  TEXT NOT NULL CHECK (mark IN ('have', 'buy')),
  added TEXT NOT NULL
);

-- What "Mark cooked" removed from the kitchen, so Undo can put back exactly
-- those rows. JSON array of inventory rows. Cleared by Undo or a new Period.
CREATE TABLE IF NOT EXISTS cooked_removed (
  period_meal_id INTEGER PRIMARY KEY,
  items          TEXT NOT NULL,
  cooked         TEXT NOT NULL
);
