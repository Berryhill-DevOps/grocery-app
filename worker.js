// Grocery app backend: one Cloudflare Worker (Phase 4, list and cooking).
//
// What it does:
//   - Checks the passcode on every /api request.
//   - Reads and writes the kitchen inventory in D1.
//   - Sends one photo at a time to the AI model through callModel(), checks
//     the reply, and returns a draft list. A scan never saves anything:
//     only Confirm writes to the database.
//   - Saves settings and dislikes, asks the AI for meal ideas (checked
//     against your dislikes in code too), and keeps the Current Period.
//   - Asks the AI once per picked meal for amounts (1 serving), saves the
//     List's "Have it" / "Buy it" taps, and changes the kitchen when a meal
//     is marked cooked (with Undo).
//
// Secrets (set with `npx wrangler secret put NAME`, never in this file):
//   ANTHROPIC_API_KEY   your Anthropic API key
//   APP_PASSCODE        the passcode you type once on your iPhone
//
// Every scan, save and refused request writes one log line, so the
// Cloudflare dashboard shows what happened and when (Workers Logs).

const MODEL = 'claude-haiku-5-5';          // Decided in Phase 0
const API_VERSION = '2026-10-21';          // anthropic-version header
const MODEL_TIMEOUT_MS = 60 * 1000;

const AREAS = ['fridge', 'freezer', 'pantry'];
const AMOUNTS = ['enough', 'low', 'unsure'];
const MAX_NAME = 60;                       // characters per item name
const MAX_ITEMS = 100;                     // items per scan or confirm
const MAX_UNKNOWN = 30;                    // "could not identify" entries
const MAX_IMAGE_CHARS = 5 * 1024 * 1024;   // base64 text; the phone sends far less

// PR 6 (C14): ideas are for "Just me" or "Family" (me and 4 kids, 5 to 15).
// Each mode has its own diets, and no diet is in both, so a diet also tells
// which mode an idea set belongs to.
const MODES = ['just_me', 'family'];
const MODE_DIETS = { just_me: ['Keto', 'Low-carb', 'No Diet'], family: ['Healthy', 'No preference'] };
const DIETS = [...MODE_DIETS.just_me, ...MODE_DIETS.family];
const START_MODES = ['last', 'just_me', 'family'];   // Settings: which mode Ideas opens on
const MEAL_TYPES = ['Breakfast', 'Lunch', 'Dinner'];
const IDEAS_SHOWN = 6;                     // ideas per Generate, all new each time (C3)
const EXTRA_IDEAS = 2;                     // asked for on top, in case dislikes remove some
const GENERATE_COOLDOWN_MS = 30 * 1000;    // 30 seconds between Generate calls (C7)
const AVOID_LIMIT = 60;                    // past meal names sent as "don't repeat"
const MAX_DISLIKE = 40;
const MAX_DISLIKES = 50;
const MAX_HINT = 80;
const MAX_DESCRIPTION = 1000;              // full descriptions (C2)

// Phase 4: ingredient amounts. Units are a fixed list so the same unit is
// always spelled the same way and amounts can be added up. "" means whole
// items you count (2 eggs).
const INGREDIENT_PROMPT_VERSION = 'ingredients-v1';
const UNITS = ['', 'lb', 'oz', 'cup', 'tbsp', 'tsp', 'clove', 'can', 'slice', 'bunch', 'head', 'package', 'pinch'];
const MAX_QUANTITY = 1000;                 // per serving; anything larger is treated as unknown
const INGREDIENTS_SCHEMA = {
  type: 'object',
  properties: {
    ingredients: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          quantity: { type: 'number' },
          unit: { type: 'string', enum: UNITS },
          staple: { type: 'boolean' },
        },
        required: ['name', 'quantity', 'unit', 'staple'],
        additionalProperties: false,
      },
    },
  },
  required: ['ingredients'],
  additionalProperties: false,
};

// The exact shape a Generate reply must have. Sent to the API as a
// structured output ("JSON lock"), so the reply is always valid JSON in this
// shape. parseMeals() still checks everything, because the lock does not
// apply when the model refuses or runs out of tokens.
// Allowed keywords: https://platform.claude.com/docs/en/build-with-claude/structured-outputs
const stringList = { type: 'array', items: { type: 'string' } };
const MEALS_SCHEMA = {
  type: 'object',
  properties: {
    meals: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          main_ingredients: stringList,
          items_used: stringList,
          items_missing: stringList,
        },
        required: ['name', 'description', 'main_ingredients', 'items_used', 'items_missing'],
        additionalProperties: false,
      },
    },
  },
  required: ['meals'],
  additionalProperties: false,
};
const DEFAULT_SETTINGS = { diet: 'Keto', servings: '2', family_diet: 'Healthy', family_servings: '5', start_mode: 'last', last_mode: 'just_me' };

// Diet presets (docs/phase0-results.md). One at a time.
const DIET_RULES = {
  'Keto': 'Diet: Keto. Very low carb, high fat. No grains, rice, pasta, bread, beans, potatoes or added sugar.',
  'Low-carb': 'Diet: Low-carb. Small portions of whole grains or beans are fine. No sugary foods, and no meals built around refined starches.',
  'No Diet': 'Diet: none. Favor meals built around a hearty carb base, such as rice, pasta, bread, potatoes, tortillas or beans, alongside the protein.',
  // Family presets (PR 6). No Keto or Low-carb limits for the kids.
  'Healthy': 'Diet: healthy. Balanced, wholesome meals with no Keto or Low-carb limits; whole grains, potatoes and fruit are fine.',
  'No preference': 'Diet: no preference, no health rule at all. Fun food kids love is welcome: pizza, hamburgers, hot dogs, mac and cheese, chips, soda, sweet or carb-heavy meals.',
};

// Meal prompt v3 = v2 (accepted in Phase 0) plus: the 2 main ingredients for
// each card, your optional hint, and a "don't repeat" list so new ideas are new.
// v6 (PR 6, C14): Family mode. Just me is word for word v5.
const MEAL_PROMPT_VERSION = 'v6';
function mealPrompt({ count, mode, mealType, diet, dislikes, items, hint, avoid, planned }) {
  const family = mode === 'family';
  return [
    `Suggest ${count} ${mealType} ideas.`,
    family ? 'I am cooking for my family: me and 4 kids, ages 5 to 15. Every idea must be kid-friendly.' : '',
    `${DIET_RULES[diet]} Never use: ${dislikes.length ? dislikes.join(', ') : 'nothing'}.`,
    family
      ? 'Cuisine: everyday American home cooking only, including American favorites like spaghetti and tacos. No other cuisines. Seafood only rarely.'
      : 'Cuisine: mostly Italian, American and Mexican. Only occasionally other European or Asian dishes.',
    // "No preference" drops the complete-meal rule: pizza night is allowed.
    diet === 'No preference'
      ? 'Each idea must be a real meal, not just a side dish or a snack.'
      : 'Each idea must be a complete meal, not a side dish: a solid protein, a source of healthy fat, and a source of fiber (vegetables or legumes), and it must fit the diet.',
    "Choose the best meals first. Then prefer ones that can use some of these items I have, where they fit naturally. Never force an item in. A meal may need several items I don't have.",
    `Items I have: ${items.length ? items.join(', ') : 'none'}.`,
    // v5 (Phase 5 C10): variety against the meals already on Cook. Kitchen
    // items those meals use are left out of "Items I have" above.
    planned.length ? `Meals I already plan to cook: ${planned.join('; ')}. Make every new idea a clearly different dish from these, with a different style and flavor. Using the same protein again is fine if the dish is different.` : '',
    hint ? `For this batch I'm in the mood for: ${hint}.` : '',
    avoid.length ? `Do not suggest any of these meals again, or close variations of them: ${avoid.join('; ')}.` : '',
    'items_used may only contain names copied exactly from my list. Everything else the meal needs goes in items_missing.',
    'main_ingredients: the 2 ingredients that define the meal.',
    'Name every ingredient the way a grocery store sells it, never by a dish name: "spaghetti pasta", not "spaghetti".',
    'Return JSON only, with each meal on its own line: {"meals": [{"name": "", "description": "", "main_ingredients": ["", ""], "items_used": [], "items_missing": []}]}.',
  ].filter(Boolean).join('\n');
}

// Ingredients prompt v1 (Phase 4). The names are the ones Generate returned,
// so the List and the meal's detail window always match.
function ingredientsPrompt(meal, names) {
  return [
    'List the ingredients for 1 serving of this meal, with amounts.',
    `Meal: ${meal.name}. ${meal.description}`,
    `Use exactly these ingredient names, each once: ${names.join('; ')}.`,
    'quantity: the amount for 1 serving, as a number. Use 0 only for "to taste".',
    'unit: one of lb, oz, cup, tbsp, tsp, clove, can, slice, bunch, head, package, pinch, or "" for whole items you count (2 eggs is quantity 2, unit "").',
    'staple: true for spices, dried herbs, salt, pepper, cooking oils, vinegars and condiments that last a long time. Otherwise false.',
    'Return JSON only: {"ingredients": [{"name": "", "quantity": 0, "unit": "", "staple": false}]}.',
  ].join('\n');
}

// Scan prompt v3, exactly as tested in Phase 0 (docs/phase0-results.md).
// Only the area word changes. Change it only after re-running the Phase 0 photos.
function scanPrompt(area) {
  return `This photo shows my ${area}. List every food item you can clearly see.
Return JSON only, with each entry on its own line, in this shape:
{"items": [
  {"name": "", "amount": "enough|low|unsure", "confidence": 0.0}
],
"could_not_identify": [
  "short description"
]}
Use plain grocery names ("cheddar cheese", not a brand).
If you cannot tell how much of an item is left, mark it "unsure".
If you cannot tell what an item is at all, put a short description in could_not_identify, not in items.
Never guess.
If the photo is too dark or blurry to read, return {"retake": true, "reason": ""}.`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // run_worker_first in wrangler.jsonc sends only /api/... here, but be safe.
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    const route = `${request.method} ${url.pathname}`;
    if (!(await passcodeOk(request, env))) {
      log('refused', { route, reason: 'passcode' });
      return reply({ error: 'Wrong passcode.' }, 401);
    }

    try {
      await upgradeMealsTable(env);
      if (route === 'GET /api/state') return reply(await loadState(env));
      if (route === 'GET /api/inventory') return reply({ items: await listInventory(env) });
      if (route === 'PUT /api/settings') return await saveSettings(request, env);
      if (route === 'POST /api/dislikes') return await addDislike(request, env);
      if (route === 'POST /api/generate') return await generate(request, env);
      if (route === 'POST /api/period') return await pickMeal(request, env);
      if (route === 'POST /api/period/new') return await newPeriod(request, env);
      if (route === 'POST /api/ingredients') return await buildIngredients(request, env);
      if (route === 'POST /api/list/have') return await haveIt(request, env);
      if (route === 'POST /api/list/buy') return await buyIt(request, env);
      const dislike = url.pathname.match(/^\/api\/dislikes\/(\d+)$/);
      if (request.method === 'DELETE' && dislike) return await removeDislike(Number(dislike[1]), env);
      const period = url.pathname.match(/^\/api\/period\/(\d+)$/);
      if (request.method === 'DELETE' && period) return await unpickMeal(Number(period[1]), env);
      if (request.method === 'PATCH' && period) return await updatePeriodMeal(Number(period[1]), request, env);
      if (route === 'POST /api/inventory') return await addManual(request, env);
      if (route === 'POST /api/inventory/clear') return await clearArea(request, env);
      if (route === 'POST /api/scan') return await scan(request, env);
      if (route === 'POST /api/scan/confirm') return await confirmScan(request, env);
      const amount = url.pathname.match(/^\/api\/inventory\/(\d+)\/amount$/);
      if (request.method === 'PUT' && amount) return await setAmount(Number(amount[1]), request, env);
      const remove = url.pathname.match(/^\/api\/inventory\/(\d+)$/);
      if (request.method === 'DELETE' && remove) return await removeItem(Number(remove[1]), env);
      return reply({ error: 'Not found.' }, 404);
    } catch (err) {
      if (err instanceof BadRequest) {
        log('rejected', { route, reason: err.message });
        return reply({ error: err.message }, 400);
      }
      log('error', { route, message: String(err && err.message || err) });
      return reply({ error: 'Something went wrong. Nothing was saved.' }, 500);
    }
  },
};

// ---------------------------------------------------------------------------
// Passcode
// ---------------------------------------------------------------------------

// Compares in constant time, so response timing can't reveal how much of a
// guess was right (Cloudflare's documented pattern). If the secret is not
// set, every request is refused: the app fails closed, not open.
async function passcodeOk(request, env) {
  if (!env.APP_PASSCODE) {
    log('error', { message: 'APP_PASSCODE secret is not set' });
    return false;
  }
  const enc = new TextEncoder();
  const given = enc.encode(request.headers.get('X-Passcode') || '');
  const secret = enc.encode(env.APP_PASSCODE);
  return given.byteLength === secret.byteLength
    ? crypto.subtle.timingSafeEqual(given, secret)
    : !crypto.subtle.timingSafeEqual(given, given);
}

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

async function listInventory(env) {
  const { results } = await env.DB
    .prepare(`SELECT inventory.id, name, area, amount, source, confirmed, quantity, unit
      FROM inventory LEFT JOIN inventory_qty ON inventory_qty.inventory_id = inventory.id
      ORDER BY area, source, name COLLATE NOCASE`)
    .all();
  return results;
}

// Phase 5 C12: the Kitchen no longer keeps enough / low / unsure. Anything
// confirmed is on hand, and "low" counts as none. Rows saved before that
// change are converted the first time the app loads after the update:
// unsure becomes on hand (it was confirmed), low is removed. Every name is
// logged, so there is a record of what changed. Later loads find nothing.
// PR 6 (C14): the meals table gains a mode column (Just me or Family) and
// the two Family diets. SQLite can't change a column rule in place, so the
// table is rebuilt once: copy the rows aside, drop it, create it with the new
// rules (the same text as schema.sql), copy the rows back as "Just me".
// It runs as one D1 batch, which is one transaction: if any step fails,
// nothing changes. Foreign-key checks wait until the end of that transaction
// (PRAGMA defer_foreign_keys), when every Cook and amounts row points at its
// meal again. Checked once per Worker start; logged with row counts.
const MEALS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS meals (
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
)`;
const MEAL_COLUMNS = 'id, name, description, meal_type, diet, main_ingredients, items_used, items_missing, prompt_version, created';
let mealsUpgraded = false;

async function upgradeMealsTable(env) {
  if (mealsUpgraded) return;
  const table = await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'meals'").first();
  if (!table) throw new Error('The meals table is missing. Run schema.sql first.');
  if (!table.sql.includes("'family'")) {
    const count = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM meals').first()).n;
    const before = await count();
    await env.DB.batch([
      env.DB.prepare('PRAGMA defer_foreign_keys = true'),
      env.DB.prepare('DROP TABLE IF EXISTS meals_before_pr6'),
      env.DB.prepare(`CREATE TABLE meals_before_pr6 AS SELECT ${MEAL_COLUMNS} FROM meals`),
      env.DB.prepare('DROP TABLE meals'),
      env.DB.prepare(MEALS_TABLE_SQL),
      env.DB.prepare(`INSERT INTO meals (${MEAL_COLUMNS}, mode) SELECT ${MEAL_COLUMNS}, 'just_me' FROM meals_before_pr6`),
      env.DB.prepare('DROP TABLE meals_before_pr6'),
    ]);
    const after = await count();
    log('meals_upgrade', { rows_before: before, rows_after: after });
    if (after !== before) throw new Error(`meals upgrade: ${before} rows before, ${after} after`);
  }
  mealsUpgraded = true;
}

async function settleOldAmounts(env) {
  const { results } = await env.DB.prepare("SELECT id, name, area, amount FROM inventory WHERE amount != 'enough'").all();
  if (!results.length) return;
  const low = results.filter(r => r.amount === 'low');
  const other = results.filter(r => r.amount !== 'low');
  await env.DB.batch([
    env.DB.prepare("UPDATE inventory SET amount = 'enough' WHERE amount != 'enough' AND amount != 'low'"),
    env.DB.prepare("DELETE FROM inventory_qty WHERE inventory_id IN (SELECT id FROM inventory WHERE amount = 'low')"),
    env.DB.prepare("DELETE FROM inventory WHERE amount = 'low'"),
  ]);
  log('amount_cleanup', {
    now_on_hand: other.map(r => `${r.name} (${r.area})`),
    removed_low: low.map(r => `${r.name} (${r.area})`),
  });
}

// Phase 5 C12: an optional amount on a Kitchen item, typed by hand (a photo
// never sets one). quantity null clears it.
async function setAmount(id, request, env) {
  const body = await readJson(request);
  const row = await env.DB.prepare('SELECT name, area FROM inventory WHERE id = ?').bind(id).first();
  if (!row) throw new BadRequest('That item is no longer in the Kitchen.');
  if (body.quantity === null) {
    await env.DB.prepare('DELETE FROM inventory_qty WHERE inventory_id = ?').bind(id).run();
    log('set_amount', { id, name: row.name, area: row.area, cleared: true });
    return reply({ items: await listInventory(env) });
  }
  const quantity = body.quantity;
  if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0 || quantity > MAX_QUANTITY) {
    throw new BadRequest(`Amount must be a number above 0 and up to ${MAX_QUANTITY}.`);
  }
  if (!UNITS.includes(body.unit)) throw new BadRequest('Unknown unit.');
  await env.DB.prepare(`INSERT INTO inventory_qty (inventory_id, quantity, unit) VALUES (?, ?, ?)
      ON CONFLICT (inventory_id) DO UPDATE SET quantity = excluded.quantity, unit = excluded.unit`)
    .bind(id, quantity, body.unit).run();
  log('set_amount', { id, name: row.name, area: row.area, quantity, unit: body.unit });
  return reply({ items: await listInventory(env) });
}

// Add an item by hand. Same rule as Phase 1: if the name is already on hand
// anywhere, nothing changes.
async function addManual(request, env) {
  const body = await readJson(request);
  const name = cleanName(body.name);
  if (!name) throw new BadRequest('Item name is missing or too long.');
  if (!AREAS.includes(body.area)) throw new BadRequest('Unknown area.');

  const existing = await env.DB
    .prepare('SELECT id FROM inventory WHERE name = ? COLLATE NOCASE')
    .bind(name).first();
  if (!existing) {
    await env.DB
      .prepare("INSERT INTO inventory (name, area, amount, source, confirmed) VALUES (?, ?, 'enough', 'manual', ?)")
      .bind(name, body.area, now()).run();
    log('add', { name, area: body.area });
  }
  return reply({ items: await listInventory(env) });
}

// "Clear All" for one area (Phase 4 C5). The phone asks to confirm first.
// The log line names every item removed, so there is a record of what went.
async function clearArea(request, env) {
  const body = await readJson(request);
  if (!AREAS.includes(body.area)) throw new BadRequest('Unknown area.');
  const { results } = await env.DB.prepare('SELECT name FROM inventory WHERE area = ?').bind(body.area).all();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM inventory_qty WHERE inventory_id IN (SELECT id FROM inventory WHERE area = ?)').bind(body.area),
    env.DB.prepare('DELETE FROM inventory WHERE area = ?').bind(body.area),
  ]);
  log('clear_area', { area: body.area, count: results.length, names: results.map(r => r.name) });
  return reply({ items: await listInventory(env) });
}

async function removeItem(id, env) {
  const row = await env.DB.prepare('SELECT name, area FROM inventory WHERE id = ?').bind(id).first();
  if (row) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM inventory_qty WHERE inventory_id = ?').bind(id),
      env.DB.prepare('DELETE FROM inventory WHERE id = ?').bind(id),
    ]);
    log('remove', { id, name: row.name, area: row.area });
  }
  return reply({ items: await listInventory(env) });
}

// Save what the user confirmed from a scan. A scan adds to what is already
// on hand (change C1, replacing the old "rescan replaces" rule 3): an item
// already in that area is not added again, it just takes the newer amount.
// Nothing is removed here; items leave only through Remove or cooking. All statements run as one D1 batch, which is one transaction:
// if any part fails, nothing changes.
async function confirmScan(request, env) {
  const body = await readJson(request);
  if (!AREAS.includes(body.area)) throw new BadRequest('Unknown area.');
  if (!Array.isArray(body.items) || body.items.length > MAX_ITEMS) throw new BadRequest('Item list is missing or too long.');

  const items = [];
  const seen = new Set();
  for (const raw of body.items) {
    const name = cleanName(raw && raw.name);
    if (!name) throw new BadRequest('An item name is blank or too long.');
    if (!AMOUNTS.includes(raw.amount)) throw new BadRequest('An item has an unknown amount.');
    if (seen.has(name.toLowerCase())) continue;   // same name twice: keep the first
    seen.add(name.toLowerCase());
    items.push({ name, amount: 'enough' });   // C12: what you confirm is on hand; the AI's guess was only a hint
  }

  const when = now();
  const statements = [];
  for (const item of items) {
    statements.push(
      // Already there: just refresh the confirmed time. A typed amount stays.
      env.DB.prepare('UPDATE inventory SET amount = ?, confirmed = ? WHERE area = ? AND name = ? COLLATE NOCASE')
        .bind(item.amount, when, body.area, item.name),
      // Not there yet: add it.
      env.DB.prepare(`INSERT INTO inventory (name, area, amount, source, confirmed)
          SELECT ?, ?, ?, 'photo', ? WHERE NOT EXISTS
          (SELECT 1 FROM inventory WHERE area = ? AND name = ? COLLATE NOCASE)`)
        .bind(item.name, body.area, item.amount, when, body.area, item.name),
    );
  }
  const results = statements.length ? await env.DB.batch(statements) : [];
  const updated = results.filter((r, i) => i % 2 === 0).reduce((n, r) => n + r.meta.changes, 0);
  const added = results.filter((r, i) => i % 2 === 1).reduce((n, r) => n + r.meta.changes, 0);
  log('confirm', { area: body.area, added, updated });
  return reply({ items: await listInventory(env) });
}

// ---------------------------------------------------------------------------
// Photo scan
// ---------------------------------------------------------------------------

// One photo per request. Returns a draft list; saves nothing.
async function scan(request, env) {
  const body = await readJson(request);
  if (!AREAS.includes(body.area)) throw new BadRequest('Unknown area.');
  if (body.mediaType !== 'image/jpeg') throw new BadRequest('Photo must be a JPEG.');
  if (typeof body.image !== 'string' || !body.image || body.image.length > MAX_IMAGE_CHARS) {
    throw new BadRequest('Photo is missing or too large.');
  }

  const content = [
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: body.image } },
    { type: 'text', text: scanPrompt(body.area) },
  ];

  // DESIGN.md: check every AI reply has the expected fields. Retry once,
  // then give a plain error.
  let lastProblem = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    let answer;
    try {
      answer = await callModel(env, content, 8000);
    } catch (err) {
      lastProblem = err.message;
      log('scan_attempt_failed', { area: body.area, attempt, problem: lastProblem, seconds: err.seconds });
      if (!err.retryable) break;
      continue;
    }
    const result = parseScan(answer.text);
    const usage = { input_tokens: answer.usage.input_tokens, output_tokens: answer.usage.output_tokens, seconds: answer.seconds };
    if (result.ok) {
      log('scan', {
        area: body.area, attempt, retake: result.retake,
        items: result.items.length, could_not_identify: result.could_not_identify.length,
        dropped: result.dropped, ...usage,
      });
      return reply(result.retake
        ? { retake: true }
        : { items: result.items, could_not_identify: result.could_not_identify });
    }
    lastProblem = result.problem;
    log('scan_attempt_failed', { area: body.area, attempt, problem: lastProblem, ...usage });
  }
  return reply({ error: 'The photo scan failed. Nothing was saved.' }, 502);
}

// Check the model's reply against the scan prompt v3 shape.
// Returns { ok: true, ... } or { ok: false, problem }.
function parseScan(text) {
  // The prompt asks for JSON only, but allow stray text or ``` fences around it.
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, problem: 'no JSON in reply' };
  let data;
  try {
    data = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { ok: false, problem: 'reply was not valid JSON' };
  }
  if (!data || typeof data !== 'object') return { ok: false, problem: 'reply was not an object' };
  if (data.retake === true) return { ok: true, retake: true, items: [], could_not_identify: [], dropped: 0 };
  if (!Array.isArray(data.items)) return { ok: false, problem: 'items list missing' };

  const items = [];
  let dropped = 0;
  for (const raw of data.items.slice(0, MAX_ITEMS)) {
    const name = cleanName(raw && raw.name);
    if (!name) { dropped++; continue; }
    // R11: if the amount is anything unexpected, treat it as "unsure",
    // so the item stays on the shopping list.
    const amount = AMOUNTS.includes(raw.amount) ? raw.amount : 'unsure';
    const c = Number(raw.confidence);
    items.push({ name, amount, confidence: Number.isFinite(c) ? Math.min(1, Math.max(0, c)) : null });
  }
  const unknown = Array.isArray(data.could_not_identify) ? data.could_not_identify : [];
  const could_not_identify = unknown
    .filter(s => typeof s === 'string' && s.trim())
    .map(s => s.trim().slice(0, 120))
    .slice(0, MAX_UNKNOWN);

  // Nothing found at all counts as an unreadable photo.
  if (!items.length && !could_not_identify.length) return { ok: true, retake: true, items: [], could_not_identify: [], dropped };
  return { ok: true, retake: false, items, could_not_identify, dropped };
}

// ---------------------------------------------------------------------------
// The one place that talks to the AI model. Swap providers here only.
// Returns { text, usage }. Throws an Error with .retryable on failure.
// ---------------------------------------------------------------------------

// options.schema:   lock the reply to this JSON shape (structured outputs).
// options.noThinking: skip Haiku 5.5's thinking step, which is on by default
//   and made Generate slow (about 4,000 hidden tokens per call).
// Returns { text, usage, seconds }; errors carry seconds too, for the logs.
async function callModel(env, content, maxTokens, options = {}) {
  if (!env.ANTHROPIC_API_KEY) throw Object.assign(new Error('ANTHROPIC_API_KEY secret is not set'), { retryable: false });

  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 100) / 10;
  const request = { model: MODEL, max_tokens: maxTokens, messages: [{ role: 'user', content }] };
  if (options.noThinking) request.thinking = { type: 'disabled' };
  if (options.schema) request.output_config = { format: { type: 'json_schema', schema: options.schema } };

  let res;
  try {
    // MODEL_URL is only for local testing against a fake model. It is never
    // set in production, so the real API address is used.
    res = await fetch(env.MODEL_URL || 'https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': env.ANTHROPIC_API_KEY,
        'anthropic-version': API_VERSION,
      },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
    });
  } catch (err) {
    throw Object.assign(new Error(`model request failed: ${err.name}`), { retryable: true, seconds: seconds() });
  }

  if (!res.ok) {
    // 429 (rate limit) and 5xx (server busy or down) may work on a retry.
    // Other 4xx mean the request itself is wrong, so retrying won't help.
    const retryable = res.status === 429 || res.status >= 500;
    let detail = '';
    try { detail = (await res.json()).error.type; } catch { /* body was not JSON */ }
    throw Object.assign(new Error(`model returned HTTP ${res.status} ${detail}`.trim()), { retryable, seconds: seconds() });
  }

  const data = await res.json();
  if (data.stop_reason === 'refusal' || data.stop_reason === 'max_tokens') {
    throw Object.assign(new Error(`model stopped early: ${data.stop_reason}`), { retryable: true, seconds: seconds() });
  }
  const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  return { text, usage: data.usage || {}, seconds: seconds() };
}

// ---------------------------------------------------------------------------
// Everything the app needs at start-up, in one request.
// ---------------------------------------------------------------------------

async function loadState(env) {
  await settleOldAmounts(env);
  const [items, settings, dislikes, ideas, period, marks] = await Promise.all([
    listInventory(env), getSettings(env), listDislikes(env), listIdeaSets(env), listPeriod(env), listMarks(env),
  ]);
  return {
    items,
    settings: publicSettings(settings),
    dislikes,
    ideas,
    period,
    marks,
    cooldownUntil: cooldownUntil(settings),
  };
}

// ---------------------------------------------------------------------------
// Settings and dislikes
// ---------------------------------------------------------------------------

async function getSettings(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings').all();
  const settings = { ...DEFAULT_SETTINGS };
  for (const row of results) settings[row.key] = row.value;
  return settings;
}

function putSetting(env, key, value) {
  return env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
    .bind(key, String(value));
}

// What the phone gets. Servings are numbers; the rest are names.
function publicSettings(s) {
  return {
    diet: s.diet, servings: Number(s.servings),
    family_diet: s.family_diet, family_servings: Number(s.family_servings),
    start_mode: s.start_mode, last_mode: s.last_mode,
  };
}

// Each setting the phone may change, with its check. Anything else is refused.
const SETTING_RULES = {
  diet: v => MODE_DIETS.just_me.includes(v) || 'Unknown diet.',
  family_diet: v => MODE_DIETS.family.includes(v) || 'Unknown Family diet.',
  servings: v => (Number.isInteger(v) && v >= 1 && v <= 12) || 'Servings must be 1 to 12.',
  family_servings: v => (Number.isInteger(v) && v >= 1 && v <= 12) || 'Servings must be 1 to 12.',
  start_mode: v => START_MODES.includes(v) || 'Unknown starting mode.',
  last_mode: v => MODES.includes(v) || 'Unknown mode.',
};

async function saveSettings(request, env) {
  const body = await readJson(request);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequest('Nothing to save.');
  const changes = {};
  for (const [key, value] of Object.entries(body)) {
    const rule = SETTING_RULES[key];
    if (!rule) throw new BadRequest(`Unknown setting: ${String(key).slice(0, 30)}.`);
    const ok = rule(value);
    if (ok !== true) throw new BadRequest(ok);
    changes[key] = value;
  }
  if (!Object.keys(changes).length) throw new BadRequest('Nothing to save.');
  await env.DB.batch(Object.entries(changes).map(([key, value]) => putSetting(env, key, value)));
  log('settings', changes);
  return reply({ settings: publicSettings(await getSettings(env)) });
}

async function listDislikes(env) {
  const { results } = await env.DB.prepare('SELECT id, name FROM dislikes ORDER BY name COLLATE NOCASE').all();
  return results;
}

// Input control: trimmed, 1 to 40 characters, no duplicates (any case), at
// most 50 in the list. Dislikes go into every meal prompt, so the list is
// kept short and plain.
async function addDislike(request, env) {
  const body = await readJson(request);
  const name = cleanName(body.name, MAX_DISLIKE);
  if (!name) throw new BadRequest(`A dislike must be 1 to ${MAX_DISLIKE} characters.`);
  const count = await env.DB.prepare('SELECT count(*) AS n FROM dislikes').first('n');
  const existing = await env.DB.prepare('SELECT id FROM dislikes WHERE name = ? COLLATE NOCASE').bind(name).first();
  if (!existing) {
    if (count >= MAX_DISLIKES) throw new BadRequest(`The list is full (${MAX_DISLIKES}). Remove one first.`);
    await env.DB.prepare('INSERT INTO dislikes (name, added) VALUES (?, ?)').bind(name, now()).run();
    log('dislike_add', { name });
  }
  return reply({ dislikes: await listDislikes(env) });
}

async function removeDislike(id, env) {
  const row = await env.DB.prepare('SELECT name FROM dislikes WHERE id = ?').bind(id).first();
  if (row) {
    await env.DB.prepare('DELETE FROM dislikes WHERE id = ?').bind(id).run();
    log('dislike_remove', { id, name: row.name });
  }
  return reply({ dislikes: await listDislikes(env) });
}

// ---------------------------------------------------------------------------
// Meal ideas
// ---------------------------------------------------------------------------

function mealFromRow(row) {
  return {
    id: row.id, name: row.name, description: row.description, mode: row.mode, meal_type: row.meal_type, diet: row.diet,
    main_ingredients: JSON.parse(row.main_ingredients),
    items_used: JSON.parse(row.items_used),
    items_missing: JSON.parse(row.items_missing),
    ingredients: row.ingredients ? JSON.parse(row.ingredients) : null,   // Phase 4; null until built
  };
}

// Every ingredient name of a meal, once each (any capitalization).
function mealNames(meal) {
  const seen = new Set();
  return [...meal.items_used, ...meal.items_missing].filter(n => {
    const k = n.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function getMeals(env, ids) {
  if (!ids.length) return [];
  const { results } = await env.DB
    .prepare(`SELECT meals.*, meal_ingredients.items AS ingredients FROM meals
              LEFT JOIN meal_ingredients ON meal_ingredients.meal_id = meals.id
              WHERE meals.id IN (${ids.map(() => '?').join(',')})`)
    .bind(...ids).all();
  const byId = new Map(results.map(r => [r.id, mealFromRow(r)]));
  return ids.map(id => byId.get(id)).filter(Boolean);
}

// { "Keto|Dinner": [meal, ...], ... }
async function listIdeaSets(env) {
  const { results } = await env.DB.prepare('SELECT diet, meal_type, meal_ids FROM idea_sets').all();
  const ideas = {};
  for (const row of results) ideas[`${row.diet}|${row.meal_type}`] = await getMeals(env, JSON.parse(row.meal_ids));
  return ideas;
}

function cooldownUntil(settings) {
  const last = Date.parse(settings.generate_at || '');
  return Number.isFinite(last) ? last + GENERATE_COOLDOWN_MS : 0;
}

// Generate New Ideas: replaces all the ideas on screen with new ones (C3).
// Picked meals are not affected: they live in the Current Period (Cook).
async function generate(request, env) {
  const body = await readJson(request);
  if (!MEAL_TYPES.includes(body.mealType)) throw new BadRequest('Unknown meal type.');
  if (!MODES.includes(body.mode)) throw new BadRequest('Unknown mode.');
  if (!MODE_DIETS[body.mode].includes(body.diet)) throw new BadRequest('That diet is not one of this mode\'s diets.');
  const hint = typeof body.hint === 'string' ? body.hint.trim().replace(/\s+/g, ' ').slice(0, MAX_HINT) : '';
  const need = IDEAS_SHOWN;

  // The 30-second wait, enforced here as well as on the phone, so the AI
  // can't be called faster than that whatever the phone does.
  const settings = await getSettings(env);
  const until = cooldownUntil(settings);
  if (Date.now() < until) {
    log('rejected', { route: 'generate', reason: 'cooldown' });
    return reply({ error: 'Please wait a moment before generating again.', cooldownUntil: until }, 429);
  }
  const startedAt = now();
  await putSetting(env, 'generate_at', startedAt).run();

  // C10: items the uncooked Cook meals will use are spoken for. They stay in
  // the Kitchen, but new ideas can't count on them, so parseMeals moves them
  // to items_missing and they land on the List (R11: when unsure, buy).
  const plannedMeals = (await listPeriod(env)).filter(p => p.status === 'chosen').map(p => p.meal);
  const spokenFor = new Set(plannedMeals.flatMap(m => mealNames(m)).map(n => n.toLowerCase()));
  const items = [...new Set((await listInventory(env)).map(i => i.name))].filter(n => !spokenFor.has(n.toLowerCase()));
  const planned = plannedMeals.map(m => `${m.name} (${m.main_ingredients.join(', ')})`);
  const dislikes = (await listDislikes(env)).map(d => d.name);
  const { results: pastRows } = await env.DB
    .prepare('SELECT name FROM meals WHERE diet = ? AND meal_type = ? ORDER BY id DESC LIMIT ?')
    .bind(body.diet, body.mealType, AVOID_LIMIT).all();
  const avoid = [...new Set([...pastRows.map(r => r.name), ...plannedMeals.map(m => m.name)])];

  const prompt = mealPrompt({ count: need + EXTRA_IDEAS, mode: body.mode, mealType: body.mealType, diet: body.diet, dislikes, items, hint, avoid, planned });
  const content = [{ type: 'text', text: prompt }];

  let lastProblem = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    let answer;
    try {
      answer = await callModel(env, content, 16000, { schema: MEALS_SCHEMA, noThinking: true });
    } catch (err) {
      lastProblem = err.message;
      log('generate_attempt_failed', { attempt, problem: lastProblem, seconds: err.seconds });
      if (!err.retryable) break;
      continue;
    }
    const usage = { input_tokens: answer.usage.input_tokens, output_tokens: answer.usage.output_tokens, seconds: answer.seconds };
    const parsed = parseMeals(answer.text, { items, dislikes, avoid });
    if (!parsed.ok) {
      lastProblem = parsed.problem;
      log('generate_attempt_failed', { attempt, problem: lastProblem, ...usage });
      continue;
    }
    const fresh = parsed.meals.slice(0, need);
    // Save the new meals and the new idea set in one all-or-nothing batch.
    const inserts = fresh.map(m => env.DB
      .prepare(`INSERT INTO meals (name, description, mode, meal_type, diet, main_ingredients, items_used, items_missing, prompt_version, created)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
      .bind(m.name, m.description, body.mode, body.mealType, body.diet, JSON.stringify(m.main_ingredients),
        JSON.stringify(m.items_used), JSON.stringify(m.items_missing), MEAL_PROMPT_VERSION, startedAt));
    const results = inserts.length ? await env.DB.batch(inserts) : [];
    const ids = results.map(r => r.results[0].id);
    await env.DB.prepare(`INSERT INTO idea_sets (diet, meal_type, meal_ids) VALUES (?, ?, ?)
        ON CONFLICT (diet, meal_type) DO UPDATE SET meal_ids = excluded.meal_ids`)
      .bind(body.diet, body.mealType, JSON.stringify(ids)).run();
    log('generate', {
      mode: body.mode, meal_type: body.mealType, diet: body.diet, hint: Boolean(hint), attempt, prompt_version: MEAL_PROMPT_VERSION,
      returned: parsed.returned, added: fresh.length,
      dropped_dislike: parsed.droppedDislike, dropped_repeat: parsed.droppedRepeat, dropped_invalid: parsed.droppedInvalid,
      moved_to_missing: parsed.movedToMissing, ...usage,
    });
    return reply({ ideas: await getMeals(env, ids), cooldownUntil: cooldownUntil({ generate_at: startedAt }) });
  }
  return reply({ error: "Couldn't get new ideas. Your current ideas are unchanged.", cooldownUntil: cooldownUntil({ generate_at: startedAt }) }, 502);
}

// Check the model's meal list. Returns { ok: true, meals, counts } or { ok: false, problem }.
// Controls, in code:
//   - Any meal that mentions a dislike anywhere is dropped (the prompt also says so).
//   - A meal matching one already shown is dropped, so new ideas are new.
//   - items_used must be names from my kitchen; anything else moves to
//     items_missing, so it lands on the shopping list (R11).
function parseMeals(text, { items, dislikes, avoid }) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, problem: 'no JSON in reply' };
  let data;
  try { data = JSON.parse(text.slice(start, end + 1)); } catch { return { ok: false, problem: 'reply was not valid JSON' }; }
  if (!data || !Array.isArray(data.meals)) return { ok: false, problem: 'meals list missing' };

  const have = new Map(items.map(n => [n.toLowerCase(), n]));
  const seen = new Set(avoid.map(n => n.toLowerCase()));
  const terms = dislikes.map(dislikeTerm).filter(Boolean);
  const out = { ok: true, meals: [], returned: data.meals.length, droppedDislike: 0, droppedRepeat: 0, droppedInvalid: 0, movedToMissing: 0 };

  for (const raw of data.meals.slice(0, 20)) {
    const name = cleanName(raw && raw.name, 80);
    const list = v => (Array.isArray(v) ? v : []).map(x => cleanName(x, MAX_NAME)).filter(Boolean).slice(0, 30);
    if (!name) { out.droppedInvalid++; continue; }
    const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, MAX_DESCRIPTION) : '';
    const used = [];
    const missing = list(raw.items_missing);
    for (const n of list(raw.items_used)) {
      if (have.has(n.toLowerCase())) used.push(have.get(n.toLowerCase()));
      else { missing.push(n); out.movedToMissing++; }
    }
    let main = list(raw.main_ingredients).slice(0, 2);
    if (main.length < 2) main = [...main, ...used, ...missing].filter((v, i, a) => a.indexOf(v) === i).slice(0, 2);
    if (!used.length && !missing.length) { out.droppedInvalid++; continue; }

    const words = [name, description, ...main, ...used, ...missing].join(' | ').toLowerCase();
    if (terms.some(t => words.includes(t))) { out.droppedDislike++; continue; }
    if (seen.has(name.toLowerCase())) { out.droppedRepeat++; continue; }
    seen.add(name.toLowerCase());
    out.meals.push({ name, description, main_ingredients: main, items_used: used, items_missing: missing });
  }
  if (!out.meals.length) return { ok: false, problem: 'no usable meals in reply' };
  return out;
}

// "Mushrooms" should also catch "mushroom", "Tomatoes" catch "tomato".
function dislikeTerm(name) {
  let t = name.toLowerCase().trim();
  if (t.endsWith('oes')) t = t.slice(0, -2);
  else if (t.endsWith('s') && !t.endsWith('ss') && t.length > 3) t = t.slice(0, -1);
  return t;
}

// ---------------------------------------------------------------------------
// The Current Period
// ---------------------------------------------------------------------------

async function listPeriod(env) {
  const { results } = await env.DB
    .prepare('SELECT id, meal_id, servings, status, carried FROM period_meals ORDER BY id').all();
  const meals = await getMeals(env, [...new Set(results.map(r => r.meal_id))]);
  const byId = new Map(meals.map(m => [m.id, m]));
  return results.map(r => ({ id: r.id, meal: byId.get(r.meal_id), servings: r.servings, status: r.status, carried: Boolean(r.carried) }))
    .filter(p => p.meal);
}

async function pickMeal(request, env) {
  const body = await readJson(request);
  if (!Number.isInteger(body.mealId)) throw new BadRequest('Unknown meal.');
  if (!Number.isInteger(body.servings) || body.servings < 1 || body.servings > 12) throw new BadRequest('Servings must be 1 to 12.');
  const meal = await env.DB.prepare('SELECT id, name FROM meals WHERE id = ?').bind(body.mealId).first();
  if (!meal) throw new BadRequest('Unknown meal.');
  const already = await env.DB.prepare("SELECT id FROM period_meals WHERE meal_id = ? AND status = 'chosen'").bind(meal.id).first();
  if (!already) {
    await env.DB.prepare("INSERT INTO period_meals (meal_id, servings, status, carried, added) VALUES (?, ?, 'chosen', 0, ?)")
      .bind(meal.id, body.servings, now()).run();
    log('pick', { meal: meal.name, servings: body.servings });
  }
  return reply({ period: await listPeriod(env) });
}

async function unpickMeal(id, env) {
  const row = await env.DB.prepare('SELECT meal_id FROM period_meals WHERE id = ?').bind(id).first();
  if (row) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM period_meals WHERE id = ?').bind(id),
      env.DB.prepare('DELETE FROM cooked_removed WHERE period_meal_id = ?').bind(id),
    ]);
    log('unpick', { id });
  }
  return reply({ period: await listPeriod(env) });
}

// Servings and the cooked mark. Cooking changes the kitchen (DESIGN.md
// on-hand rules 4 and 5):
//   - Mark cooked removes every kitchen item that matches one of the meal's
//     ingredients (any area), except the rows in keep (the ones ticked in
//     "Still have any of these?"), and records exactly which rows it removed.
//   - Undo puts those rows back as they were (same id, area and amount).
// The status change, the kitchen change and the record are one batch, so
// either all of it is saved or none of it.
async function updatePeriodMeal(id, request, env) {
  const body = await readJson(request);
  const row = await env.DB.prepare('SELECT id, meal_id, status FROM period_meals WHERE id = ?').bind(id).first();
  if (!row) throw new BadRequest('That meal is no longer in the Period.');
  const statements = [];
  let removed = [];
  let kept = [];
  let restored = 0;
  if (body.keep !== undefined && !(Array.isArray(body.keep) && body.keep.every(Number.isInteger))) {
    throw new BadRequest('The still-have list is not valid.');
  }
  if (body.servings !== undefined) {
    if (!Number.isInteger(body.servings) || body.servings < 1 || body.servings > 12) throw new BadRequest('Servings must be 1 to 12.');
    statements.push(env.DB.prepare('UPDATE period_meals SET servings = ? WHERE id = ?').bind(body.servings, id));
  }
  if (body.status !== undefined) {
    if (!['chosen', 'cooked'].includes(body.status)) throw new BadRequest('Unknown status.');
    if (body.status !== row.status) {
      statements.push(env.DB.prepare('UPDATE period_meals SET status = ? WHERE id = ?').bind(body.status, id));
      if (body.status === 'cooked') {
        const [meal] = await getMeals(env, [row.meal_id]);
        const names = new Set(mealNames(meal).map(n => n.toLowerCase()));
        const keepIds = new Set(body.keep || []);
        const matches = (await listInventory(env)).filter(i => names.has(i.name.toLowerCase()));
        removed = matches.filter(i => !keepIds.has(i.id));
        kept = matches.filter(i => keepIds.has(i.id));
        if (removed.length) {
          const marks = removed.map(() => '?').join(',');
          statements.push(env.DB.prepare(`DELETE FROM inventory_qty WHERE inventory_id IN (${marks})`).bind(...removed.map(i => i.id)));
          statements.push(env.DB.prepare(`DELETE FROM inventory WHERE id IN (${marks})`).bind(...removed.map(i => i.id)));
        }
        statements.push(env.DB.prepare(`INSERT INTO cooked_removed (period_meal_id, items, cooked) VALUES (?, ?, ?)
            ON CONFLICT (period_meal_id) DO UPDATE SET items = excluded.items, cooked = excluded.cooked`)
          .bind(id, JSON.stringify(removed), now()));
      } else {
        const record = await env.DB.prepare('SELECT items FROM cooked_removed WHERE period_meal_id = ?').bind(id).first();
        const items = record ? JSON.parse(record.items) : [];
        statements.push(...items.flatMap(i => restoreItem(env, i)));
        statements.push(env.DB.prepare('DELETE FROM cooked_removed WHERE period_meal_id = ?').bind(id));
        restored = items.length;
      }
    }
  }
  if (!statements.length) throw new BadRequest('Nothing to save.');
  await env.DB.batch(statements);
  log('period_update', {
    id, servings: body.servings, status: body.status,
    removed: removed.map(i => i.name), kept: kept.map(i => i.name), restored,
  });
  return reply({ period: await listPeriod(env), items: await listInventory(env), removed });
}

// Put a removed kitchen row back exactly as it was. If the same item was
// added again since (same name and area), that newer row is kept.
// Its typed amount (if any) comes back too. Returns the statements to run.
function restoreItem(env, i) {
  const statements = [env.DB.prepare('INSERT OR IGNORE INTO inventory (id, name, area, amount, source, confirmed) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(i.id, i.name, i.area, i.amount === 'low' ? 'enough' : i.amount, i.source, i.confirmed)];
  if (i.quantity != null) {
    statements.push(env.DB.prepare(`INSERT OR IGNORE INTO inventory_qty (inventory_id, quantity, unit)
        SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM inventory WHERE id = ?)`).bind(i.id, i.quantity, i.unit || '', i.id));
  }
  return statements;
}

// Start a new Period: keep only the uncooked meals you chose to carry over,
// marked as carried. One all-or-nothing batch.
async function newPeriod(request, env) {
  const body = await readJson(request);
  const carry = Array.isArray(body.carryIds) ? body.carryIds.filter(Number.isInteger) : [];
  const marks = carry.map(() => '?').join(',');
  const statements = carry.length
    ? [
        env.DB.prepare(`DELETE FROM period_meals WHERE NOT (id IN (${marks}) AND status = 'chosen')`).bind(...carry),
        env.DB.prepare('UPDATE period_meals SET carried = 1').bind(),
      ]
    : [env.DB.prepare('DELETE FROM period_meals')];
  // The List's taps and cooking records belong to the old Period.
  statements.push(env.DB.prepare('DELETE FROM list_marks'));
  statements.push(env.DB.prepare('DELETE FROM cooked_removed WHERE period_meal_id NOT IN (SELECT id FROM period_meals)'));
  const results = await env.DB.batch(statements);
  log('new_period', { carried: carry.length, removed: results[0].meta.changes });
  return reply({ period: await listPeriod(env) });
}

// ---------------------------------------------------------------------------
// Ingredient amounts (Phase 4)
// ---------------------------------------------------------------------------

// Called by the phone right after a meal is picked. Runs the AI only once per
// meal: if the amounts are already saved, it returns them. A failure saves
// nothing; the List then shows that meal's items without amounts.
async function buildIngredients(request, env) {
  const body = await readJson(request);
  if (!Number.isInteger(body.mealId)) throw new BadRequest('Unknown meal.');
  const [meal] = await getMeals(env, [body.mealId]);
  if (!meal) throw new BadRequest('Unknown meal.');
  if (meal.ingredients) return reply({ meal });

  const names = mealNames(meal);
  const content = [{ type: 'text', text: ingredientsPrompt(meal, names) }];
  let lastProblem = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    let answer;
    try {
      answer = await callModel(env, content, 4000, { schema: INGREDIENTS_SCHEMA, noThinking: true });
    } catch (err) {
      lastProblem = err.message;
      log('ingredients_attempt_failed', { meal: meal.name, attempt, problem: lastProblem, seconds: err.seconds });
      if (!err.retryable) break;
      continue;
    }
    const usage = { input_tokens: answer.usage.input_tokens, output_tokens: answer.usage.output_tokens, seconds: answer.seconds };
    const parsed = parseIngredients(answer.text, names);
    if (!parsed.ok) {
      lastProblem = parsed.problem;
      log('ingredients_attempt_failed', { meal: meal.name, attempt, problem: lastProblem, ...usage });
      continue;
    }
    // OR IGNORE: if two requests raced, the first saved answer stays.
    await env.DB.prepare('INSERT OR IGNORE INTO meal_ingredients (meal_id, items, prompt_version, created) VALUES (?, ?, ?, ?)')
      .bind(meal.id, JSON.stringify(parsed.items), INGREDIENT_PROMPT_VERSION, now()).run();
    log('ingredients', {
      meal: meal.name, attempt, count: parsed.items.length, dropped_extra: parsed.droppedExtra,
      unknown_amount: parsed.unknownAmount, added_missing: parsed.addedMissing, ...usage,
    });
    const [saved] = await getMeals(env, [meal.id]);
    return reply({ meal: saved });
  }
  return reply({ error: "Couldn't get amounts for this meal. Its items are on the List without amounts." }, 502);
}

// Check the model's ingredient list. Controls, in code:
//   - Only the meal's own ingredient names are kept (any capitalization),
//     each once. Anything else is dropped, so the AI can't add an item.
//   - A name the AI left out is added with no amount, so it still reaches
//     the List (R11: when unsure, keep it on the list).
//   - An amount that isn't a sensible number, or a unit not on the list,
//     becomes "amount unknown" (quantity 0) rather than a guess.
function parseIngredients(text, names) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, problem: 'no JSON in reply' };
  let data;
  try { data = JSON.parse(text.slice(start, end + 1)); } catch { return { ok: false, problem: 'reply was not valid JSON' }; }
  if (!data || !Array.isArray(data.ingredients)) return { ok: false, problem: 'ingredients list missing' };

  const wanted = new Map(names.map(n => [n.toLowerCase(), n]));
  const got = new Map();
  let droppedExtra = 0;
  let unknownAmount = 0;
  for (const raw of data.ingredients.slice(0, 60)) {
    const name = raw && typeof raw.name === 'string' ? raw.name.trim().replace(/\s+/g, ' ') : '';
    const real = wanted.get(name.toLowerCase());
    if (!real || got.has(real.toLowerCase())) { droppedExtra++; continue; }
    let quantity = Number(raw.quantity);
    let unit = typeof raw.unit === 'string' ? raw.unit.trim().toLowerCase() : null;
    if (!Number.isFinite(quantity) || quantity < 0 || quantity > MAX_QUANTITY || !UNITS.includes(unit)) {
      quantity = 0;
      unit = '';
      unknownAmount++;
    }
    got.set(real.toLowerCase(), { name: real, quantity, unit, staple: raw.staple === true });
  }
  if (!got.size) return { ok: false, problem: 'no usable ingredients in reply' };
  let addedMissing = 0;
  const items = names.map(n => {
    const item = got.get(n.toLowerCase());
    if (item) return item;
    addedMissing++;
    return { name: n, quantity: 0, unit: '', staple: false };
  });
  return { ok: true, items, droppedExtra, unknownAmount, addedMissing };
}

// ---------------------------------------------------------------------------
// List taps (Phase 4)
// ---------------------------------------------------------------------------

async function listMarks(env) {
  const { results } = await env.DB.prepare('SELECT name, mark FROM list_marks ORDER BY name').all();
  return results;
}

function putMark(env, name, mark) {
  return env.DB.prepare(`INSERT INTO list_marks (name, mark, added) VALUES (?, ?, ?)
      ON CONFLICT (name) DO UPDATE SET mark = excluded.mark, added = excluded.added`)
    .bind(name, mark, now());
}

// "Have it": you're telling the app you have this item, so it also goes into
// the kitchen in the area you chose, as "enough" (on-hand rule 1: a manual
// add counts). If it's already in that area, it becomes "enough".
async function haveIt(request, env) {
  const body = await readJson(request);
  const name = cleanName(body.name);
  if (!name) throw new BadRequest('Item name is missing or too long.');
  if (!AREAS.includes(body.area)) throw new BadRequest('Unknown area.');
  const when = now();
  const results = await env.DB.batch([
    env.DB.prepare("UPDATE inventory SET amount = 'enough', confirmed = ? WHERE area = ? AND name = ? COLLATE NOCASE")
      .bind(when, body.area, name),
    env.DB.prepare(`INSERT INTO inventory (name, area, amount, source, confirmed)
        SELECT ?, ?, 'enough', 'manual', ?
        WHERE NOT EXISTS (SELECT 1 FROM inventory WHERE area = ? AND name = ? COLLATE NOCASE)`)
      .bind(name, body.area, when, body.area, name),
    putMark(env, name, 'have'),
  ]);
  log('have_it', { name, area: body.area, updated: results[0].meta.changes, added: results[1].meta.changes });
  return reply({ items: await listInventory(env), marks: await listMarks(env) });
}

// "Buy it": keep this item on the buy list even though the kitchen has it.
// The kitchen itself is not changed.
async function buyIt(request, env) {
  const body = await readJson(request);
  const name = cleanName(body.name);
  if (!name) throw new BadRequest('Item name is missing or too long.');
  await putMark(env, name, 'buy').run();
  log('buy_it', { name });
  return reply({ marks: await listMarks(env) });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

class BadRequest extends Error {}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw new BadRequest('Request was not valid JSON.');
  }
}

// Trim, squeeze spaces, and enforce the length limit. Returns null if unusable.
function cleanName(value, max = MAX_NAME) {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/\s+/g, ' ');
  return name && name.length <= max ? name : null;
}

function now() {
  return new Date().toISOString().slice(0, 19) + 'Z';
}

function reply(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

// One JSON line per event. Never logs the passcode, API key or photo.
function log(event, details) {
  console.log(JSON.stringify({ event, ...details }));
}
