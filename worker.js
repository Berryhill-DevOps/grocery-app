// Grocery app backend: one Cloudflare Worker (Phase 2, kitchen scan).
//
// What it does:
//   - Checks the passcode on every /api request.
//   - Reads and writes the kitchen inventory in D1.
//   - Sends one photo at a time to the AI model through callModel(), checks
//     the reply, and returns a draft list. A scan never saves anything:
//     only Confirm writes to the database.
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
      if (route === 'GET /api/inventory') return reply({ items: await listInventory(env) });
      if (route === 'POST /api/inventory') return await addManual(request, env);
      if (route === 'POST /api/scan') return await scan(request, env);
      if (route === 'POST /api/scan/confirm') return await confirmScan(request, env);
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
    .prepare('SELECT id, name, area, amount, source, confirmed FROM inventory ORDER BY area, source, name COLLATE NOCASE')
    .all();
  return results;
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

async function removeItem(id, env) {
  const row = await env.DB.prepare('SELECT name, area FROM inventory WHERE id = ?').bind(id).first();
  if (row) {
    await env.DB.prepare('DELETE FROM inventory WHERE id = ?').bind(id).run();
    log('remove', { id, name: row.name, area: row.area });
  }
  return reply({ items: await listInventory(env) });
}

// Save what the user confirmed from a scan. A scan adds to what is already
// on hand (change C1, replacing the old "rescan replaces" rule 3): an item
// already in that area is not added again, it just takes the newer amount.
// Nothing is removed here; items leave only through Remove (or cooking,
// Phase 4). All statements run as one D1 batch, which is one transaction:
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
    items.push({ name, amount: raw.amount });
  }

  const when = now();
  const statements = [];
  for (const item of items) {
    statements.push(
      // Already there: take the newer amount and confirmed time.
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
      log('scan_attempt_failed', { area: body.area, attempt, problem: lastProblem });
      if (!err.retryable) break;
      continue;
    }
    const result = parseScan(answer.text);
    const usage = { input_tokens: answer.usage.input_tokens, output_tokens: answer.usage.output_tokens };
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

async function callModel(env, content, maxTokens) {
  if (!env.ANTHROPIC_API_KEY) throw Object.assign(new Error('ANTHROPIC_API_KEY secret is not set'), { retryable: false });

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
      body: JSON.stringify({
        model: MODEL,
        max_tokens: maxTokens,
        messages: [{ role: 'user', content }],
      }),
      signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
    });
  } catch (err) {
    throw Object.assign(new Error(`model request failed: ${err.name}`), { retryable: true });
  }

  if (!res.ok) {
    // 429 (rate limit) and 5xx (server busy or down) may work on a retry.
    // Other 4xx mean the request itself is wrong, so retrying won't help.
    const retryable = res.status === 429 || res.status >= 500;
    let detail = '';
    try { detail = (await res.json()).error.type; } catch { /* body was not JSON */ }
    throw Object.assign(new Error(`model returned HTTP ${res.status} ${detail}`.trim()), { retryable });
  }

  const data = await res.json();
  if (data.stop_reason === 'refusal' || data.stop_reason === 'max_tokens') {
    throw Object.assign(new Error(`model stopped early: ${data.stop_reason}`), { retryable: true });
  }
  const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  return { text, usage: data.usage || {} };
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
function cleanName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/\s+/g, ' ');
  return name && name.length <= MAX_NAME ? name : null;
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
