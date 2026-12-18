// Grocery app (PR 6: Family / Just me): everything is saved in D1 through the Worker
// (worker.js). The List is built from your picked meals with amounts, and
// marking a meal cooked changes the saved kitchen.

'use strict';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const AREAS = ['fridge', 'freezer', 'pantry'];
const AREA_LABEL = { fridge: 'Fridge', freezer: 'Freezer', pantry: 'Pantry' };
// Units for a typed Kitchen amount: the same list the recipe amounts use.
const KITCHEN_UNITS = ['', 'lb', 'oz', 'cup', 'tbsp', 'tsp', 'clove', 'can', 'slice', 'bunch', 'head', 'package', 'pinch'];
// PR 6 (C14): who the ideas are for. Each mode has its own diets.
const MODES = ['just_me', 'family'];
const MODE_LABEL = { just_me: 'Just me', family: 'Family' };
const MODE_DIETS = { just_me: ['Keto', 'Low-carb', 'No Diet'], family: ['Healthy', 'No preference'] };
const START_LABEL = { last: 'Last used', just_me: 'Just me', family: 'Family' };
const MEAL_TYPES = ['Breakfast', 'Lunch', 'Dinner'];
const MAX_DISLIKE = 40;          // characters; the Worker enforces the same
const MAX_PHOTOS = 5;            // per scan; each photo is its own Worker request
const MAX_PHOTO_EDGE = 1568;     // px; Claude does not resize images this size
const PASSCODE_KEY = 'grocery-passcode';
const UNREAD_MESSAGE = 'Unable to read photo(s). Unread photos were disregarded.';

// ---------------------------------------------------------------------------
// The data seam. Every screen gets data only through `api`.
// Every call goes to the Worker.
// ---------------------------------------------------------------------------

let nextId = 1;
const newId = () => nextId++;

// An error with a message that is safe to show the user.
class ApiError extends Error {
  constructor(message, status, data) { super(message); this.status = status; this.data = data || {}; }
}

// Every request to the Worker goes through here. It sends the passcode,
// and turns network problems and error replies into one plain message.
async function callWorker(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Passcode': localStorage.getItem(PASSCODE_KEY) || '' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    console.error('Network error', err);
    throw new ApiError("Can't reach the server. Check your connection. Nothing was saved.", 0);
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (res.status === 401) {
    state.needPasscode = true;
    throw new ApiError('Wrong passcode.', 401);
  }
  if (!res.ok) throw new ApiError((data && data.error) || `Something went wrong (${res.status}). Nothing was saved.`, res.status, data);
  if (!data) throw new ApiError('The server sent an unreadable reply. Nothing was saved.', res.status);
  return data;
}

const api = {
  async getState() {
    return callWorker('GET', '/api/state');
  },
  async addItem(name, area) {
    return (await callWorker('POST', '/api/inventory', { name, area })).items;
  },
  async removeItem(id) {
    return (await callWorker('DELETE', `/api/inventory/${id}`)).items;
  },
  // quantity null clears it. Returns the inventory.
  async setAmount(id, quantity, unit) {
    return (await callWorker('PUT', `/api/inventory/${id}/amount`, { quantity, unit })).items;
  },
  async clearArea(area) {
    return (await callWorker('POST', '/api/inventory/clear', { area })).items;
  },
  // One photo per request. Returns { items, could_not_identify } or { retake: true }.
  async scanPhoto(area, image) {
    return callWorker('POST', '/api/scan', { area, image, mediaType: 'image/jpeg' });
  },
  async confirmScan(area, items) {
    return (await callWorker('POST', '/api/scan/confirm', { area, items })).items;
  },
  async saveSettings(changes) {
    return (await callWorker('PUT', '/api/settings', changes)).settings;
  },
  async addDislike(name) {
    return (await callWorker('POST', '/api/dislikes', { name })).dislikes;
  },
  async removeDislike(id) {
    return (await callWorker('DELETE', `/api/dislikes/${id}`)).dislikes;
  },
  // The only call that reaches the AI for meals. Returns { ideas, cooldownUntil }.
  async generate(mode, mealType, diet, hint) {
    return callWorker('POST', '/api/generate', { mode, mealType, diet, hint });
  },
  async pick(mealId, servings) {
    return (await callWorker('POST', '/api/period', { mealId, servings })).period;
  },
  async unpick(periodId) {
    return (await callWorker('DELETE', `/api/period/${periodId}`)).period;
  },
  // Returns { period, items, removed }: cooking changes the kitchen too.
  // Marking cooked can send keep: [ids], the kitchen rows you still have.
  async updatePeriodMeal(periodId, changes) {
    return callWorker('PATCH', `/api/period/${periodId}`, changes);
  },
  // Amounts for 1 serving, built by the AI once per meal. Returns the meal.
  async buildIngredients(mealId) {
    return (await callWorker('POST', '/api/ingredients', { mealId })).meal;
  },
  async haveIt(name, area) {
    return callWorker('POST', '/api/list/have', { name, area });   // { items, marks }
  },
  async buyIt(name) {
    return (await callWorker('POST', '/api/list/buy', { name })).marks;
  },
  async newPeriod(carryIds) {
    return (await callWorker('POST', '/api/period/new', { carryIds })).period;
  },
};

// ---------------------------------------------------------------------------
// App state. Loaded from D1 at start-up.
// ---------------------------------------------------------------------------

const state = {
  inventory: [],            // loaded from the Worker at start-up
  loading: true,
  loadError: '',
  needPasscode: false,
  passcodeError: false,
  scanning: false,          // photos are being read
  busy: false,              // a save is in progress
  uploadArea: 'fridge',     // drives Upload Photo only
  manualArea: 'fridge',     // location for a hand-added item
  manualOpen: false,        // location options show while the field is in use
  manualText: '',           // kept so a redraw doesn't wipe what was typed
  manualKeep: false,        // true while a location button is being tapped
  refocusManual: false,
  hint: '',
  scan: null,               // draft: { area, photoUrls, items: [{name, amount, ticked}], could_not_identify, unread }
  mealType: 'Dinner',
  mode: null,               // Ideas: 'just_me' or 'family' (C14); starts per Settings
  diet: null,               // Ideas diet filter; starts from that mode's Settings default
  dietByMode: {},           // the diet last chosen in each mode, while the app is open
  ideas: {},                // 'diet|mealType' -> the last ideas shown (saved)
  generating: false,
  cooldownUntil: 0,         // set by the Worker
  dislikes: [],             // [{ id, name }]
  dislikeText: '',
  detailId: null,           // meal open in the detail view
  returnScroll: null,       // page position to go back to when a full screen closes
  chosen: [],               // Current Period (saved): [{ id, meal, servings, status: 'chosen'|'cooked', carried }]
  marks: {},                // item name (lower case) -> 'have' | 'buy' (List taps, saved)
  haveFor: null,            // item name whose "Have it" location choice is open
  haveArea: 'fridge',
  building: new Set(),      // meal ids whose amounts are being fetched
  buildFailed: new Set(),   // meal ids whose amounts failed this time; retried on the next List visit
  stillHave: null,          // { periodId, items: [{ id, name, area, ticked }] } while the Mark cooked pop-up is open
  clearArea: null,          // area whose "Clear All" is waiting to be confirmed
  periodStep: null,         // null | 'confirm' | 'carry'
  carryTicked: new Set(),   // period meal ids ticked to carry over (kept here so a redraw keeps them)
  amountFor: null,          // Kitchen item whose amount editor is open: { id, quantity, unit } (C12)
  collapsed: loadCollapsed(),   // Kitchen areas hidden with "−" (C2), remembered on this phone
  settings: { diet: 'Keto', servings: 2, family_diet: 'Healthy', family_servings: 5, start_mode: 'last', last_mode: 'just_me' },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const $ = sel => document.querySelector(sel);

// Which Kitchen areas are collapsed is remembered on this phone only (not
// saved to the database): it is a display choice, not kitchen data.
const COLLAPSED_KEY = 'grocery-collapsed';
function loadCollapsed() {
  try {
    const saved = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]');
    return new Set(Array.isArray(saved) ? saved.filter(a => AREAS.includes(a)) : []);
  } catch {
    return new Set();      // a damaged value just means everything shows
  }
}
function saveCollapsed() {
  localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...state.collapsed]));
}

// Scan review only (C12): the AI's guess as a hint. "enough" needs none.
function scanHint(amount) {
  if (amount === 'low') return '<span class="amt amt-low">looks low</span>';
  if (amount === 'enough') return '';
  return '<span class="amt amt-unsure">not sure</span>';
}

// A typed Kitchen amount, like "2 lb" or "12" (C12).
function typedAmount(i) {
  return i.quantity == null ? '' : `<span class="amt amt-qty">${esc(formatAmount(i.quantity, i.unit))}</span>`;
}

// The amount editor under a Kitchen item: number, unit, Cancel / Clear / Save.
function amountEditor(i) {
  const a = state.amountFor;
  const units = KITCHEN_UNITS.map(u => `<option value="${u}" ${a.unit === u ? 'selected' : ''}>${u || 'count'}</option>`).join('');
  return `<div class="amount-edit"><div class="row">
      <input type="number" id="amt-qty" inputmode="decimal" min="0" step="any" placeholder="How much" value="${a.quantity}" aria-label="Amount of ${esc(i.name)}">
      <select id="amt-unit" aria-label="Unit">${units}</select></div>
    <div class="buttons"><button data-action="amount-cancel">Cancel</button>
      ${i.quantity != null ? '<button data-action="amount-clear">Clear</button>' : ''}
      ${saveButton('amount-save', 'Save')}</div></div>`;
}

// C8: two gears drawn in code, so the Generate button needs no image file.
const GEARS = `<svg viewBox="0 0 26 22" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M9.0 2.7 L10.7 0.7 L12.3 1.1 L12.5 3.8 L13.5 4.5 L16.1 4.3 L16.9 5.7 L15.2 7.8 L15.3 9.0 L17.3 10.7 L16.9 12.3 L14.2 12.5 L13.5 13.5 L13.7 16.1 L12.3 16.9 L10.2 15.2 L9.0 15.3 L7.3 17.3 L5.7 16.9 L5.5 14.2 L4.5 13.5 L1.9 13.7 L1.1 12.3 L2.8 10.2 L2.7 9.0 L0.7 7.3 L1.1 5.7 L3.8 5.5 L4.5 4.5 L4.3 1.9 L5.7 1.1 L7.8 2.8Z M11.6 9.0 A2.6 2.6 0 1 0 6.4 9.0 A2.6 2.6 0 1 0 11.6 9.0Z M19.0 12.1 L20.4 10.7 L21.8 11.2 L21.8 13.2 L22.4 14.1 L24.3 14.6 L24.5 16.0 L22.8 17.0 L22.4 17.9 L22.9 19.9 L21.8 20.8 L20.0 19.8 L19.0 19.9 L17.6 21.3 L16.2 20.8 L16.2 18.8 L15.6 18.0 L13.7 17.4 L13.5 16.0 L15.2 15.0 L15.6 14.0 L15.1 12.1 L16.2 11.2 L18.0 12.2Z M20.6 16.0 A1.6 1.6 0 1 0 17.4 16.0 A1.6 1.6 0 1 0 20.6 16.0Z"/></svg>`;
const key = name => name.trim().toLowerCase();
const ideasKey = () => `${state.diet}|${state.mealType}`;   // each diet belongs to one mode
const defaultDiet = mode => (mode === 'family' ? state.settings.family_diet : state.settings.diet);

// Settings: a mode's default diet. If Ideas is on that mode and still on the
// old default, it follows. On a failed save the dropdown goes back.
function saveDefault(change, mode, key) {
  const before = state.settings[key];
  save(() => api.saveSettings(change)).then(settings => {
    if (settings) {
      state.settings = settings;
      if (state.mode === mode && state.diet === before) state.diet = settings[key];
      if (state.dietByMode[mode] === before) state.dietByMode[mode] = settings[key];
    }
    render();
  });
}

// C13: a colored label with the meal type and who it is for, e.g. "Dinner · Family".
function mealTag(meal) {
  const mode = meal.mode || 'just_me';
  return `<span class="tag"><span class="tag-type tag-${meal.meal_type}">${meal.meal_type}</span><span class="tag-mode tag-${mode}">${MODE_LABEL[mode]}</span></span>`;
}

// Escape anything typed by the user (or returned by the AI later) before
// putting it into HTML, so it is shown as text and never run as code.
function esc(text) {
  return String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.style.display = 'block';
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.style.display = 'none'; }, 2500);
}

function findInventory(name) {
  return state.inventory.find(i => key(i.name) === key(name));
}

function findMeal(id) {
  for (const list of Object.values(state.ideas)) {
    const m = list.find(p => p.id === id);
    if (m) return m;
  }
  const c = state.chosen.find(p => p.meal.id === id);
  return c ? c.meal : null;
}

// C1: fewest missing ingredients first; then fewest ingredients in total;
// then A to Z by name.
function sortIdeas(ideas) {
  const total = m => m.items_used.length + m.items_missing.length;
  return [...ideas].sort((a, b) =>
    a.items_missing.length - b.items_missing.length || total(a) - total(b) || a.name.localeCompare(b.name));
}

// Servings − / + for a picked meal (used on Ideas and Cook).
function servingsRow(c) {
  return `<div class="row"><span class="grow muted">Servings</span>
    <button class="small" data-action="servings" data-id="${c.meal.id}" data-step="-1" aria-label="Fewer servings">−</button>
    <strong>${c.servings}</strong>
    <button class="small" data-action="servings" data-id="${c.meal.id}" data-step="1" aria-label="More servings">+</button></div>`;
}

function setPeriod(period) {
  state.chosen = period;
}

function setMarks(marks) {
  state.marks = Object.fromEntries(marks.map(m => [key(m.name), m.mark]));
}

// Fetch amounts for picked meals that don't have them yet. Runs in the
// background: the screen never waits on it. A failure is shown on the List
// and tried again the next time the List opens.
function ensureIngredients() {
  for (const c of state.chosen) {
    const id = c.meal.id;
    if (c.status !== 'chosen' || c.meal.ingredients || state.building.has(id) || state.buildFailed.has(id)) continue;
    state.building.add(id);
    api.buildIngredients(id)
      .then(meal => {
        for (const p of state.chosen) if (p.meal.id === id) p.meal.ingredients = meal.ingredients;
      })
      .catch(err => {
        console.error('Amounts failed for meal', id, err);
        state.buildFailed.add(id);
      })
      .finally(() => {
        state.building.delete(id);
        render();
      });
  }
}

// ---------------------------------------------------------------------------
// Amounts: rounding and display (Phase 4 answers 2 and 6).
//   - Counted things (eggs, cloves, cans) round up to whole numbers.
//   - Cups and spoons round up to a friendly fraction (1/4, 1/3, 1/2, 2/3, 3/4).
//   - lb and oz round up to 2 decimal places.
// Always up, never down, so the list never comes up short.
// ---------------------------------------------------------------------------

const COUNT_UNITS = ['', 'clove', 'can', 'slice', 'bunch', 'head', 'package', 'pinch'];
const SPOON_UNITS = ['cup', 'tbsp', 'tsp'];
const PLURAL = { cup: 'cups', clove: 'cloves', can: 'cans', slice: 'slices', bunch: 'bunches', head: 'heads', package: 'packages', pinch: 'pinches' };
const FRACTIONS = [[1 / 4, '1/4'], [1 / 3, '1/3'], [1 / 2, '1/2'], [2 / 3, '2/3'], [3 / 4, '3/4']];
const TINY = 1e-9;   // allows for floating-point error, so 0.75 * 4 is exactly 3

function roundAmount(quantity, unit) {
  if (COUNT_UNITS.includes(unit)) return Math.ceil(quantity - TINY);
  if (SPOON_UNITS.includes(unit)) {
    return Math.min(Math.ceil(quantity * 4 - TINY) / 4, Math.ceil(quantity * 3 - TINY) / 3);
  }
  return Math.ceil(quantity * 100 - TINY) / 100;
}

function formatAmount(quantity, unit) {
  const r = roundAmount(quantity, unit);
  let number;
  if (SPOON_UNITS.includes(unit)) {
    const whole = Math.floor(r + TINY);
    const fraction = FRACTIONS.find(([value]) => Math.abs(value - (r - whole)) < 0.01);
    number = [whole || '', fraction ? fraction[1] : ''].filter(Boolean).join(' ') || String(whole);
  } else {
    number = String(Number(r.toFixed(2)));
  }
  const word = r > 1 && PLURAL[unit] ? PLURAL[unit] : unit;
  return `${number} ${word}`.trim();
}

function chosenEntry(mealId) {
  return state.chosen.find(c => c.meal.id === mealId && c.status === 'chosen');
}

function cooldownLeft() {
  return Math.max(0, Math.ceil((state.cooldownUntil - Date.now()) / 1000));
}

// Build the shopping list from the Current Period's uncooked meals.
// Amounts: each meal's 1-serving amounts times its servings, added up across
// meals by ingredient name and unit. Different units for the same name stay
// as separate lines (no guessed conversions). An amount of 0 means "to taste"
// or unknown and adds nothing.
// On hand (Phase 5 C12, R11). Your taps win: "Have it" is on hand, "Buy it"
// is bought with no "check". Otherwise:
//   - not in the Kitchen: buy
//   - a carried-over meal's ingredient: buy, with "check"
//   - the Kitchen item has a typed amount the List can compare:
//       covers what the meals need: on hand; falls short: buy
//   - no amount (or units that can't be compared): used by 1 meal: on hand;
//     used by 2 or more meals: buy, with "check" (you may not have enough)
function buildList() {
  const byName = new Map();
  const waiting = [];      // meals whose amounts are still loading
  const failed = [];       // meals whose amounts couldn't be fetched
  for (const c of state.chosen.filter(c => c.status === 'chosen')) {
    let ingredients = c.meal.ingredients;
    if (!ingredients) {
      (state.buildFailed.has(c.meal.id) ? failed : waiting).push(c.meal.name);
      ingredients = [...c.meal.items_used, ...c.meal.items_missing].map(name => ({ name, quantity: 0, unit: '' }));
    }
    for (const ing of ingredients) {
      const k = key(ing.name);
      if (!byName.has(k)) byName.set(k, { name: ing.name, totals: new Map(), meals: [], carried: false });
      const entry = byName.get(k);
      if (ing.quantity > 0) entry.totals.set(ing.unit, (entry.totals.get(ing.unit) || 0) + ing.quantity * c.servings);
      if (!entry.meals.includes(c.meal.name)) entry.meals.push(c.meal.name);
      if (c.carried) entry.carried = true;
    }
  }
  const buy = [];
  const onHand = [];
  for (const [k, entry] of byName) {
    const mark = state.marks[k];
    let have, check = false;
    if (mark) {
      have = mark === 'have';
    } else if (entry.carried) {
      have = false; check = true;
    } else {
      const rows = state.inventory.filter(i => key(i.name) === k);
      const covered = rows.length ? coverage(rows, entry.totals) : 'none';
      if (covered === 'none' || covered === 'short') have = false;
      else if (covered === 'yes') have = true;
      else if (entry.meals.length >= 2) { have = false; check = true; }
      else have = true;
    }
    const amounts = [...entry.totals].map(([unit, quantity]) => formatAmount(quantity, unit));
    for (const amount of amounts.length ? amounts : ['']) {
      (have ? onHand : buy).push({ name: entry.name, amount, meals: entry.meals, check });
    }
  }
  return { buy, onHand, waiting, failed };
}

// Units the List can convert between: weight in oz, volume in tsp. Any other
// unit (cans, cloves, a plain count) only compares with itself.
const UNIT_BASE = { lb: ['weight', 16], oz: ['weight', 1], cup: ['volume', 48], tbsp: ['volume', 3], tsp: ['volume', 1] };
function toBase(quantity, unit) {
  const [family, factor] = UNIT_BASE[unit] || [`unit:${unit}`, 1];
  return { family, value: quantity * factor };
}

// Does what the Kitchen has cover what the meals need?
// 'yes' | 'short' | 'unknown' (no typed amount, or units that don't compare).
// Rows: every Kitchen row with this name (an item can sit in two areas).
function coverage(rows, totals) {
  if (rows.some(r => r.quantity == null)) return 'unknown';
  const have = new Map();
  for (const r of rows) {
    const b = toBase(r.quantity, r.unit);
    have.set(b.family, (have.get(b.family) || 0) + b.value);
  }
  if (!totals.size) return 'yes';              // only "to taste" amounts: having some is enough
  let short = false;
  for (const [unit, quantity] of totals) {
    const need = toBase(quantity, unit);
    if (!have.has(need.family)) return 'unknown';
    if (have.get(need.family) + 1e-9 < need.value) short = true;
  }
  return short ? 'short' : 'yes';
}

// One line of the copied list: the name first, for Walmart's search box.
function copyLine(line) {
  return line.amount ? `${line.name} (${line.amount})` : line.name;
}

function areaButtons(action, selected) {
  return `<div class="seg">${AREAS.map(a =>
    `<button data-action="${action}" data-area="${a}" aria-pressed="${selected === a}">${AREA_LABEL[a]}</button>`).join('')}</div>`;
}

// ---------------------------------------------------------------------------
// Screens. Each returns HTML for <main>.
// ---------------------------------------------------------------------------

const screens = {
  kitchen() {
    let html = '';

    // On Hand, grouped by location, then by source, A to Z inside each group.
    // C2: each area has its own light color and can be collapsed with +/−.
    const ready = !state.loading && !state.loadError;
    const allCollapsed = AREAS.every(a => state.collapsed.has(a));
    html += `<div class="onhand-head"><h2>On hand</h2>
      ${ready ? `<button class="small" data-action="collapse-all">${allCollapsed ? 'Expand All' : 'Collapse All'}</button>` : ''}</div><div class="card">`;
    if (state.loading) html += `<p class="muted">Loading…</p>`;
    if (state.loadError) {
      html += `<p class="muted">${esc(state.loadError)}</p>
        <p><button class="small" data-action="retry-load">Try again</button></p>`;
    }
    for (const area of ready ? AREAS : []) {
      const inArea = state.inventory.filter(i => i.area === area);
      const open = !state.collapsed.has(area);
      html += `<section class="area area-${area}"><div class="area-head">
        <button class="toggle" data-action="toggle-area" data-area="${area}" aria-expanded="${open}">${AREA_LABEL[area]}<span class="pm">${open ? '−' : '+'}</span></button>
        ${inArea.length ? `<button class="small clear" data-action="clear-area" data-area="${area}">Clear All</button>` : ''}</div>`;
      if (open) {
        if (!inArea.length) html += `<p class="muted">Nothing confirmed yet.</p>`;
        for (const source of ['photo', 'manual']) {
          const items = inArea.filter(i => i.source === source).sort((a, b) => a.name.localeCompare(b.name));
          if (!items.length) continue;
          html += `<p class="muted">${source === 'photo' ? 'Photo' : 'Manual'}</p>`;
          for (const i of items) {
            // C6: each item is its own spaced row with a line between, so
            // Remove buttons aren't stacked tight enough to hit the wrong one.
            // C12: tap the name to type how much you have (optional).
            const editing = state.amountFor && state.amountFor.id === i.id;
            html += `<div class="item"><div class="row"><button class="grow item-name" data-action="amount-open" data-id="${i.id}" aria-expanded="${Boolean(editing)}">${esc(i.name)}
                ${i.quantity != null ? typedAmount(i) : '<span class="add-amount">+ amount</span>'}</button>
              <button class="small" data-action="inv-remove" data-id="${i.id}">Remove</button></div>
              ${editing ? amountEditor(i) : ''}</div>`;
          }
        }
      }
      html += `</section>`;
    }
    html += `<div class="row"><input type="text" class="grow" id="inv-add" placeholder="Add an item by hand" value="${esc(state.manualText)}">
      <button class="small" data-action="inv-add">Add</button></div>
      <div id="manual-areas" style="display:${state.manualOpen ? 'block' : 'none'}">${areaButtons('manual-area', state.manualArea)}</div>`;
    html += `</div>`;

    html += `<h2>Upload photo of items on hand</h2><div class="card">
      ${areaButtons('upload-area', state.uploadArea)}
      <input type="file" accept="image/*" id="photo" multiple ${state.scanning ? 'disabled' : ''}>
      <p class="muted">${state.scanning ? 'Reading photo(s)…' : `Take or choose up to ${MAX_PHOTOS} photos.`}</p></div>`;

    return html;
  },

  ideas() {
    const ideas = sortIdeas(state.ideas[ideasKey()] || []);
    const wait = cooldownLeft();
    // C14: who the ideas are for, above the meal types.
    const mode = state.mode || 'just_me';   // before the first load
    let html = `<div class="seg mode-seg">${MODES.map(m =>
      `<button data-action="mode" data-mode="${m}" aria-pressed="${mode === m}">${MODE_LABEL[m]}</button>`).join('')}</div>`;
    html += `<div class="seg">${MEAL_TYPES.map(t =>
      `<button data-action="meal-type" data-type="${t}" aria-pressed="${state.mealType === t}">${t}</button>`).join('')}</div>`;
    // C11: the diet is one dropdown beside the hint, not a second row of buttons.
    html += `<div class="row"><select id="diet-select" class="diet-select" aria-label="Diet">${MODE_DIETS[mode].map(d =>
        `<option value="${d}" ${state.diet === d ? 'selected' : ''}>${d}</option>`).join('')}</select>
      <input type="text" class="grow" id="hint" placeholder="Optional hint, e.g. soups, quick" value="${esc(state.hint)}"></div>
      <p><button class="generate${state.generating ? ' spinning' : ''}" data-action="generate" ${wait || state.generating ? 'disabled' : ''}>${GEARS}<span>${state.generating ? 'Generating…' : 'Generate New Ideas'}</span></button></p>
      <p class="muted" id="cooldown">${wait ? `Available again in ${wait}s` : ''}</p>`;

    if (!ideas.length) {
      html += `<p class="muted">Tap Generate New Ideas to find new meals!</p>`;
    }
    for (const m of ideas) {
      const picked = chosenEntry(m.id);
      html += `<div class="card tap" data-action="detail" data-id="${m.id}"><div class="row"><div class="grow"><strong>${esc(m.name)}</strong>
          <div class="muted">${m.main_ingredients.map(esc).join(', ')} · Missing Ingredients: ${m.items_missing.length}</div></div>
          <button class="small" data-action="pick" data-id="${m.id}">${picked ? 'Picked ✓' : 'Pick'}</button></div>`;
      if (picked) html += servingsRow(picked);
      html += `</div>`;
    }
    return html;
  },

  list() {
    const { buy, onHand, waiting, failed } = buildList();
    if (!buy.length && !onHand.length) return `<p class="muted">Pick meals on the Ideas screen to build a list.</p>`;
    let html = '';
    if (waiting.length) html += `<p class="muted">Getting amounts for ${waiting.map(esc).join(', ')}…</p>`;
    if (failed.length) {
      html += `<p class="muted">Couldn't get amounts for ${failed.map(esc).join(', ')}. Its items are listed without amounts and will be tried again next time you open the List.</p>`;
    }
    const shown = new Set();   // the "Have it" location choice shows once per item
    const line = (l, button) => {
      const k = key(l.name);
      const open = state.haveFor === k && !shown.has(k);
      shown.add(k);
      let row = `<div class="card"><div class="row"><div class="grow">${esc(l.name)}
          ${l.amount ? `<span class="amt amt-qty">${esc(l.amount)}</span>` : ''}
          ${l.check ? '<span class="amt amt-low check">check</span>' : ''}
          <div class="muted">for ${l.meals.map(esc).join(', ')}</div></div>${button}</div>`;
      if (open) {
        row += `<p class="muted">Add to your kitchen in:</p>${areaButtons('have-area', state.haveArea)}
          <div class="buttons"><button data-action="have-cancel">Cancel</button>
            <button class="primary" data-action="have-save" data-name="${esc(l.name)}">Save</button></div>`;
      }
      return row + '</div>';
    };
    html += `<h2>To buy (${buy.length})</h2>`;
    // A "check" item can be settled either way: Have it moves it to on hand,
    // Buy it keeps it on this list and takes the "check" tag off.
    for (const l of buy) {
      html += line(l, `<div class="buttons-col"><button class="small" data-action="have-it" data-name="${esc(l.name)}">Have it</button>
        ${l.check ? `<button class="small" data-action="buy-it" data-name="${esc(l.name)}">Buy it</button>` : ''}</div>`);
    }
    html += `<p><button class="primary" data-action="copy">Copy list</button></p>`;
    html += `<h2>Items on Hand (${onHand.length})</h2>`;
    if (!onHand.length) html += `<p class="muted">None.</p>`;
    for (const l of onHand) html += line(l, `<button class="small" data-action="buy-it" data-name="${esc(l.name)}">Buy it</button>`);
    return html;
  },

  cook() {
    let html = `<h2>Current Period</h2>`;
    if (!state.chosen.length) html += `<p class="muted">No meals picked yet.</p>`;
    else {
      // C13: how many of each meal type this Period, Family and Just me together.
      const count = t => state.chosen.filter(c => c.meal.meal_type === t).length;
      html += `<p class="summary">${MEAL_TYPES.map(t => `<span class="tag"><span class="tag-type tag-${t}">${t} ${count(t)}</span></span>`).join('')}</p>`;
    }
    state.chosen.forEach((c, i) => {
      const cooked = c.status === 'cooked';
      // Tapping the card opens the same ingredients window as on Ideas (C4).
      html += `<div class="card tap" data-action="detail" data-id="${c.meal.id}"><div class="row"><div class="grow"><strong>${esc(c.meal.name)}</strong>
          <div class="meal-tag">${mealTag(c.meal)}</div>
          <div class="muted">${c.servings} servings${cooked ? ' · cooked' : ''}${c.carried ? ' · carried over' : ''}</div></div>
        <button class="small" data-action="${cooked ? 'undo-cooked' : 'mark-cooked'}" data-i="${i}">${cooked ? 'Undo' : 'Mark cooked'}</button></div>
        ${cooked ? '' : servingsRow(c)}</div>`;
    });
    html += `<p><button data-action="period-start" style="width:100%">Start a new Period</button></p>`;
    return html;
  },

  settings() {
    const s = state.settings;
    const options = (list, selected) => list.map(d => `<option value="${d}" ${selected === d ? 'selected' : ''}>${d}</option>`).join('');
    // C14: which mode Ideas opens on, then each mode's defaults.
    let html = `<h2>Ideas starts on</h2><select id="start-mode" aria-label="Ideas starts on">${Object.entries(START_LABEL).map(([v, label]) =>
        `<option value="${v}" ${s.start_mode === v ? 'selected' : ''}>${label}</option>`).join('')}</select>
      <h2>Just me</h2><div class="card settings-mode">
        <label>Default diet <select id="default-diet" class="diet-select">${options(MODE_DIETS.just_me, s.diet)}</select></label>
        <label>Default servings <input type="number" id="servings" min="1" max="12" value="${s.servings}"></label></div>
      <h2>Family</h2><div class="card settings-mode">
        <label>Default diet <select id="family-diet" class="diet-select">${options(MODE_DIETS.family, s.family_diet)}</select></label>
        <label>Default servings <input type="number" id="family-servings" min="1" max="12" value="${s.family_servings}"></label></div>
      <h2>Dislikes</h2><div class="card">`;
    if (!state.dislikes.length) html += `<p class="muted">None yet.</p>`;
    for (const d of state.dislikes) {
      html += `<div class="row item"><span class="grow">${esc(d.name)}</span>
        <button class="small" data-action="dislike-remove" data-id="${d.id}" aria-label="Remove ${esc(d.name)}">✕</button></div>`;
    }
    html += `<div class="row"><input type="text" class="grow" id="dislike-add" maxlength="${MAX_DISLIKE}" placeholder="Add a dislike" value="${esc(state.dislikeText)}">
        <button class="small" data-action="dislike-add">Add</button></div></div>`;
    return html;
  },
};

// The scan review: its own full screen, in normal page flow. It used to be a
// pop-up with its own scroll area, but iPhones can miss taps inside one when
// the page is zoomed or turned (C2). Only Cancel or Confirm leave it.
function scanReview() {
  const s = state.scan;
  let html = `<h2>Confirm ${AREA_LABEL[s.area]} Contents</h2><div class="card">`;
  for (const url of s.photoUrls) html += `<img class="thumb" src="${url}" alt="Your photo">`;
  html += `<p class="muted">Review contents below. Uncheck any items that don't belong, correct the names if desired, add any items missed, then select Confirm.</p>`;
  if (s.unread) html += `<p class="muted"><strong>${UNREAD_MESSAGE}</strong></p>`;
  if (s.items.length) html += `<p><button class="small" data-action="scan-check-all">Check All</button></p>`;
  s.items.forEach((item, i) => {
    html += `<div class="row"><input type="checkbox" data-action="scan-tick" data-i="${i}" ${item.ticked ? 'checked' : ''} aria-label="Keep ${esc(item.name)}">
      <input type="text" class="grow" data-action="scan-name" data-i="${i}" value="${esc(item.name)}">
      ${scanHint(item.amount)}</div>`;
  });
  if (s.could_not_identify.length) {
    html += `<p class="muted"><strong>Could not identify:</strong> ${s.could_not_identify.map(esc).join('; ')}</p>`;
  }
  html += `<div class="row"><input type="text" class="grow" id="scan-add" placeholder="Add a missed item">
      <button class="small" data-action="scan-add">Add</button></div>
    <div class="buttons"><button data-action="scan-cancel">Cancel</button>
      ${saveButton('scan-confirm', 'Confirm')}</div></div>`;
  return html;
}

// Mark a meal cooked: the Worker removes its matching kitchen items except
// the ones in keep, and remembers what it removed for Undo, in one step.
// Returns true when saved.
async function cookMeal(periodId, keep) {
  const data = await save(() => api.updatePeriodMeal(periodId, { status: 'cooked', keep }));
  if (!data) return false;
  setPeriod(data.period);
  state.inventory = data.items;
  return true;
}

// Keep only the given uncooked meals, marked as carried over. Saved in one
// all-or-nothing step; if it fails, nothing changes and the sheet stays open.
async function startPeriod(carryIds) {
  const period = await save(() => api.newPeriod(carryIds));
  if (!period) return;
  setPeriod(period);
  state.marks = {};              // the Worker clears the List taps too
  state.stillHave = null;
  state.periodStep = null;
  toast('New Period started');
}

// The main button of a pop-up or review that saves: greyed out with
// "Saving…" while the save runs, the same everywhere.
function saveButton(action, label) {
  return `<button class="primary" data-action="${action}" ${state.busy ? 'disabled' : ''}>${state.busy ? 'Saving…' : label}</button>`;
}

// Meal details, "Still have any of these?" and the carry-over list are full screens, like the
// scan review (Phase 2 C2): a long list scrolls with the page, never inside
// a pop-up, because iPhones can miss taps in an inner scroll area when the
// page is zoomed. The bottom bar is hidden, so only their buttons leave them.
function mealDetail() {
  const m = findMeal(state.detailId);
  const have = m.items_used.map(n => `<li>${esc(n)} <span class="muted">· have</span></li>`).join('');
  const need = m.items_missing.map(n => `<li>${esc(n)}</li>`).join('');
  return `<h2>${esc(m.name)}</h2><div class="card"><p class="muted">${esc(m.description)}</p>
    <h3>All ingredients</h3><ul>${have}${need}</ul>
    <h3>Missing (${m.items_missing.length})</h3>
    ${m.items_missing.length ? `<ul>${need}</ul>` : '<p>Nothing. You have everything.</p>'}
    <button class="primary" data-action="close-sheet">Close</button></div>`;
}

function stillHaveScreen() {
  // C7: nothing leaves the Kitchen until Done. Cancel leaves the meal uncooked.
  // C4: the area shows on each line, so an item kept in two areas is clear.
  const rows = state.stillHave.items.map((item, i) =>
    `<label class="row"><input type="checkbox" class="still-have" data-i="${i}" ${item.ticked ? 'checked' : ''}> ${esc(item.name)}
      <span class="muted">· ${AREA_LABEL[item.area] || ''}</span></label>`).join('');
  return `<h2>Still have any of these?</h2><div class="card">
    <p class="muted">Marking this meal cooked removes these from your kitchen. Select any you still have.</p>${rows}
    <div class="buttons"><button data-action="still-have-cancel">Cancel</button>
      ${saveButton('still-have-done', 'Done')}</div></div>`;
}

function carryScreen() {
  // Only shown when at least one meal is uncooked (C6).
  const rows = state.chosen.map((c, i) => ({ c, i })).filter(x => x.c.status === 'chosen').map(({ c, i }) =>
    `<label class="row"><input type="checkbox" class="carry" data-i="${i}" ${state.carryTicked.has(c.id) ? 'checked' : ''}> ${esc(c.meal.name)}</label>`).join('');
  return `<h2>Carry over uncooked meals?</h2><div class="card">
    <p class="muted">Select any to keep. Their ingredients go on the list as "check".</p>${rows}
    <div class="buttons"><button data-action="period-cancel">Cancel</button>
      ${saveButton('period-carry', 'Start a new Period')}</div></div>`;
}

// Short pop-ups (yes/no questions) drawn over the current screen. Each
// closes only through its own buttons, never by a tap outside it.
function overlay() {
  if (state.clearArea) {
    const label = AREA_LABEL[state.clearArea];
    const count = state.inventory.filter(i => i.area === state.clearArea).length;
    return `<div class="overlay"><div class="sheet" data-sheet><h3>Clear all ${label} items?</h3>
      <p class="muted">This removes ${count} item${count === 1 ? '' : 's'} from your ${label}.</p>
      <div class="buttons"><button data-action="clear-cancel">Cancel</button>
        ${saveButton('clear-yes', 'Clear All')}</div></div></div>`;
  }
  if (state.periodStep === 'confirm') {
    return `<div class="overlay"><div class="sheet" data-sheet><h3>Start a new Period?</h3>
      <div class="buttons"><button data-action="period-cancel">Cancel</button>
        ${saveButton('period-yes', 'Start a new Period')}</div></div></div>`;
  }
  return '';
}

// ---------------------------------------------------------------------------
// Talking to the Worker
// ---------------------------------------------------------------------------

// Runs one save. Shows "Saving…" while it runs, and a plain message if it
// fails. Returns the new inventory, or null if nothing was saved.
async function save(request) {
  if (state.busy) return null;     // ignore double taps
  state.busy = true;
  render();
  try {
    return await request();
  } catch (err) {
    if (err.status !== 401) toast(err.message);
    return null;
  } finally {
    state.busy = false;
  }
}

async function loadInventory() {
  state.loading = true;
  state.loadError = '';
  render();
  try {
    const data = await api.getState();
    state.inventory = data.items;
    state.settings = data.settings;
    if (!state.mode) {
      const s = data.settings;
      state.mode = s.start_mode === 'last' ? s.last_mode : s.start_mode;
      state.diet = defaultDiet(state.mode);
    }
    state.dislikes = data.dislikes;
    state.ideas = data.ideas;
    setPeriod(data.period);
    setMarks(data.marks);
    state.cooldownUntil = data.cooldownUntil;
    ensureIngredients();
    if (cooldownLeft()) startCooldownTimer();
  } catch (err) {
    if (err.status === 401) state.passcodeError = Boolean(localStorage.getItem(PASSCODE_KEY));
    else state.loadError = `Couldn't load your kitchen. ${err.message}`;
  } finally {
    state.loading = false;
  }
  render();
}

// Shrink a photo on the phone before upload: long edge at most
// MAX_PHOTO_EDGE px, saved as JPEG. Returns the base64 text and a data URL
// for the thumbnail. The full-size photo never leaves the phone.
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, MAX_PHOTO_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    return { dataUrl, base64: dataUrl.slice(dataUrl.indexOf(',') + 1) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Combine the results of several photos into one review list. The same
// name seen twice appears once. If the photos disagree on the amount, the
// less certain one wins (unsure, then low, then enough), following R11.
const AMOUNT_RANK = { unsure: 0, low: 1, enough: 2 };
function mergeScans(results) {
  const byName = new Map();
  const unknown = [];
  for (const r of results) {
    for (const item of r.items) {
      const prev = byName.get(key(item.name));
      if (!prev) byName.set(key(item.name), { ...item });
      else if (AMOUNT_RANK[item.amount] < AMOUNT_RANK[prev.amount]) prev.amount = item.amount;
    }
    unknown.push(...r.could_not_identify);
  }
  return { items: [...byName.values()], could_not_identify: unknown };
}

// Read up to MAX_PHOTOS photos, each as its own request, at the same time.
async function scanPhotos(files, area) {
  state.scanning = true;
  render();
  try {
    const outcomes = await Promise.allSettled(files.map(async file => {
      const photo = await shrinkPhoto(file);
      return { photo, result: await api.scanPhoto(area, photo.base64) };
    }));
    if (state.needPasscode) return;
    const read = outcomes.filter(o => o.status === 'fulfilled' && !o.value.result.retake).map(o => o.value);
    const failed = outcomes.filter(o => o.status === 'rejected');
    failed.forEach(o => console.error('Scan failed', o.reason));
    if (!read.length) {
      // Nothing to review. A connection or server problem gets its own
      // message; otherwise the photos just couldn't be read.
      toast(failed.length ? failed[0].reason.message || 'The photo scan failed. Nothing was saved.' : UNREAD_MESSAGE);
      return;
    }
    const merged = mergeScans(read.map(r => r.result));
    state.scan = {
      area,
      photoUrls: read.map(r => r.photo.dataUrl),
      // Unsure items start unchecked (DESIGN.md flow step 2).
      // C12: low counts as none, so low and unsure items start unticked.
      items: merged.items.map(i => ({ ...i, ticked: i.amount === 'enough' })),
      could_not_identify: merged.could_not_identify,
      unread: files.length - read.length,
    };
  } finally {
    state.scanning = false;
    render();
  }
}

// ---------------------------------------------------------------------------
// Actions: what each button does.
// ---------------------------------------------------------------------------

const actions = {
  'upload-area': el => { state.uploadArea = el.dataset.area; },
  'manual-area': el => { state.manualArea = el.dataset.area; state.manualOpen = true; state.refocusManual = true; },
  'scan-tick': el => { state.scan.items[el.dataset.i].ticked = el.checked; },
  'scan-check-all': () => { state.scan.items.forEach(i => { i.ticked = true; }); },
  'scan-add': () => {
    const input = $('#scan-add');
    if (input.value.trim()) state.scan.items.push({ name: input.value.trim(), amount: 'enough', ticked: true });
  },
  'scan-cancel': () => { state.scan = null; toast('Scan discarded. Nothing saved.'); },
  'scan-confirm': async () => {
    // Saved by the Worker in one all-or-nothing step. DESIGN.md on-hand
    // rule 3: it replaces this area's earlier photo items. If the save
    // fails, the pop-up stays open with everything as it was.
    const s = state.scan;
    const items = s.items.filter(i => i.ticked && i.name.trim()).map(i => ({ name: i.name.trim(), amount: i.amount }));
    const saved = await save(() => api.confirmScan(s.area, items));
    if (saved) {
      state.inventory = saved;
      state.scan = null;
      toast('Items confirmed');
    }
  },
  'amount-open': el => {
    const id = Number(el.dataset.id);
    if (state.amountFor && state.amountFor.id === id) { state.amountFor = null; return; }
    const i = state.inventory.find(x => x.id === id);
    state.amountFor = { id, quantity: i && i.quantity != null ? String(i.quantity) : '', unit: i && i.quantity != null ? i.unit : '' };
  },
  'amount-cancel': () => { state.amountFor = null; },
  'amount-clear': async () => {
    const items = await save(() => api.setAmount(state.amountFor.id, null, ''));
    if (items) { state.inventory = items; state.amountFor = null; }
  },
  'amount-save': async () => {
    const a = state.amountFor;
    const quantity = Number(a.quantity);
    if (!a.quantity.trim() || !Number.isFinite(quantity) || quantity <= 0 || quantity > 1000) {
      toast('Type an amount above 0 and up to 1000.');
      return;
    }
    const items = await save(() => api.setAmount(a.id, quantity, a.unit));
    if (items) { state.inventory = items; state.amountFor = null; }
  },
  'toggle-area': el => {
    const area = el.dataset.area;
    if (state.collapsed.has(area)) state.collapsed.delete(area); else state.collapsed.add(area);
    saveCollapsed();
  },
  'collapse-all': () => {
    const allCollapsed = AREAS.every(a => state.collapsed.has(a));
    state.collapsed = allCollapsed ? new Set() : new Set(AREAS);
    saveCollapsed();
  },
  'clear-area': el => { state.clearArea = el.dataset.area; },
  'clear-cancel': () => { state.clearArea = null; },
  'clear-yes': async () => {
    const area = state.clearArea;
    const items = await save(() => api.clearArea(area));
    if (!items) return;            // the question stays open so it can be retried
    state.inventory = items;
    state.clearArea = null;
    toast(`${AREA_LABEL[area]} cleared`);
  },
  'inv-remove': async el => {
    const saved = await save(() => api.removeItem(Number(el.dataset.id)));
    if (saved) state.inventory = saved;
  },
  'inv-add': async () => {
    const name = state.manualText.trim();
    if (name && !findInventory(name)) {
      const saved = await save(() => api.addItem(name, state.manualArea));
      if (!saved) return;          // keep what was typed so it can be retried
      state.inventory = saved;
    }
    state.manualText = '';
    state.manualOpen = false;
    state.manualArea = 'fridge';
  },
  'retry-load': () => loadInventory(),
  'passcode-save': () => {
    const value = $('#passcode').value;
    if (!value) return;
    localStorage.setItem(PASSCODE_KEY, value);
    state.needPasscode = false;
    state.passcodeError = false;
    return loadInventory();
  },
  'meal-type': el => { state.mealType = el.dataset.type; },
  // C14: Family / Just me. Like switching diet, this never generates: each
  // mode shows its own last ideas. The mode is remembered for "Last used".
  mode: el => {
    const mode = el.dataset.mode;
    if (!MODES.includes(mode) || mode === state.mode) return;
    state.dietByMode[state.mode] = state.diet;
    state.mode = mode;
    state.diet = state.dietByMode[mode] || defaultDiet(mode);
    api.saveSettings({ last_mode: mode })
      .then(settings => { state.settings = settings; })
      .catch(err => { if (err.status !== 401) toast("Couldn't remember the mode for next time."); });
  },
  generate: async () => {
    if (cooldownLeft() || state.generating) return;
    // The Worker replaces all 6 ideas with new ones (C3); picked meals stay
    // on Cook. If it fails, the ideas on screen stay as they are.
    const forKey = ideasKey();
    const hadPicked = (state.ideas[forKey] || []).some(m => chosenEntry(m.id));
    state.generating = true;
    render();
    try {
      const res = await api.generate(state.mode, state.mealType, state.diet, state.hint);
      state.ideas[forKey] = res.ideas;
      state.cooldownUntil = res.cooldownUntil;
      // C5: only after a successful Generate, and only if a card being replaced was picked.
      if (hadPicked) toast('Picked ideas added to Period!');
    } catch (err) {
      if (err.data.cooldownUntil) state.cooldownUntil = err.data.cooldownUntil;
      if (err.status !== 401) toast(err.message);
    } finally {
      state.generating = false;
      startCooldownTimer();
    }
  },
  detail: el => { state.detailId = Number(el.dataset.id); },
  'close-sheet': () => { state.detailId = null; },
  pick: async el => {
    const id = Number(el.dataset.id);
    const c = chosenEntry(id);
    // Family meals start at the Family servings (5), Just me at yours (C14).
    const meal = Object.values(state.ideas).flat().find(m => m.id === id);
    const servings = meal && meal.mode === 'family' ? state.settings.family_servings : state.settings.servings;
    const period = await save(() => (c ? api.unpick(c.id) : api.pick(id, servings)));
    if (period) {
      setPeriod(period);
      ensureIngredients();       // amounts are fetched in the background
    }
  },
  servings: async el => {
    const c = chosenEntry(Number(el.dataset.id));
    const servings = Math.min(12, Math.max(1, c.servings + Number(el.dataset.step)));
    if (servings === c.servings) return;
    const data = await save(() => api.updatePeriodMeal(c.id, { servings }));
    if (data) setPeriod(data.period);
  },
  // "Have it" asks where the item lives, then adds it to the kitchen (answer 3).
  // Always starts on Fridge, the far-left option (change C1).
  'have-it': el => {
    state.haveFor = key(el.dataset.name);
    state.haveArea = 'fridge';
  },
  'have-area': el => { state.haveArea = el.dataset.area; },
  'have-cancel': () => { state.haveFor = null; },
  'have-save': async el => {
    const data = await save(() => api.haveIt(el.dataset.name, state.haveArea));
    if (!data) return;
    state.inventory = data.items;
    setMarks(data.marks);
    state.haveFor = null;
    toast(`Added to ${AREA_LABEL[state.haveArea]}`);
  },
  'buy-it': async el => {
    const marks = await save(() => api.buyIt(el.dataset.name));
    if (marks) setMarks(marks);
  },
  copy: async () => {
    // Copies the buy list exactly as shown: one item per line.
    const text = buildList().buy.map(copyLine).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast('List copied');
    } catch (err) {
      console.error('Copy failed', err);
      toast('Copy failed. Try again.');
    }
  },
  'mark-cooked': async el => {
    // DESIGN.md on-hand rule 4. The pop-up lists the kitchen items that match
    // the meal; nothing is saved until Done (C7). No matches: no question.
    const c = state.chosen[el.dataset.i];
    const names = new Set([...c.meal.items_used, ...c.meal.items_missing].map(key));
    const matches = state.inventory.filter(i => names.has(key(i.name)));
    if (!matches.length) return cookMeal(c.id, []);
    // Answer 4: spices and oils (staples) start ticked.
    const staples = new Set((c.meal.ingredients || []).filter(i => i.staple).map(i => key(i.name)));
    state.stillHave = { periodId: c.id, items: matches.map(i => ({ id: i.id, name: i.name, area: i.area, ticked: staples.has(key(i.name)) })) };
  },
  'still-have-cancel': () => { state.stillHave = null; },   // meal stays uncooked, kitchen unchanged
  'still-have-done': async () => {
    const s = state.stillHave;
    const keep = s.items.filter(i => i.ticked).map(i => i.id);
    if (await cookMeal(s.periodId, keep)) state.stillHave = null;   // on failure the pop-up stays open to retry
  },
  'undo-cooked': async el => {
    // DESIGN.md on-hand rule 5: the Worker puts back exactly what cooking removed.
    const c = state.chosen[el.dataset.i];
    const data = await save(() => api.updatePeriodMeal(c.id, { status: 'chosen' }));
    if (!data) return;
    setPeriod(data.period);
    state.inventory = data.items;
  },
  'period-start': () => { state.periodStep = 'confirm'; },
  'period-cancel': () => { state.periodStep = null; },
  'period-yes': async () => {
    // C6: with every meal cooked there is nothing to carry over, so start now.
    if (state.chosen.some(c => c.status === 'chosen')) { state.carryTicked = new Set(); state.periodStep = 'carry'; }
    else await startPeriod([]);
  },
  'period-carry': async () => {
    await startPeriod([...state.carryTicked]);
  },
  'dislike-add': async () => {
    const name = state.dislikeText.trim();
    if (!name) return;
    const dislikes = await save(() => api.addDislike(name));
    if (dislikes) { state.dislikes = dislikes; state.dislikeText = ''; }
  },
  'dislike-remove': async el => {
    const dislikes = await save(() => api.removeDislike(Number(el.dataset.id)));
    if (dislikes) state.dislikes = dislikes;
  },
};

// ---------------------------------------------------------------------------
// Wiring: routing, rendering and events.
// ---------------------------------------------------------------------------

function currentScreen() {
  const name = location.hash.slice(1);
  return screens[name] ? name : 'kitchen';
}

function render() {
  if (state.needPasscode) {
    // Asked once per phone; the app remembers it after that.
    $('#title').textContent = 'Passcode';
    document.body.dataset.theme = 'settings';
    $('#screen').innerHTML = `<h2>Enter passcode</h2><div class="card">
      <input type="password" id="passcode" class="grow" autocomplete="current-password" placeholder="Passcode">
      ${state.passcodeError ? '<p class="muted">Wrong passcode. Try again.</p>' : ''}
      <div class="buttons"><button class="primary" data-action="passcode-save">Save</button></div></div>`;
    return;
  }
  // Full screens (scan review, meal details, Still have, carry-over): the
  // bottom bar is hidden, so the only ways out are their own buttons. All of
  // them return you to the spot on the page you left.
  const full = state.scan ? scanReview : state.stillHave ? stillHaveScreen
    : state.periodStep === 'carry' ? carryScreen : state.detailId !== null ? mealDetail : null;
  document.body.classList.toggle('reviewing', Boolean(full));
  const name = currentScreen();
  $('#title').textContent = state.scan ? 'Kitchen' : name[0].toUpperCase() + name.slice(1);
  document.body.dataset.theme = state.scan ? 'kitchen' : name;   // banner and colors (C4, C5)
  if (full) {
    const opening = state.returnScroll === null;
    if (opening) state.returnScroll = window.scrollY;
    $('#screen').innerHTML = full();
    if (opening) window.scrollTo(0, 0);
    return;
  }
  $('#screen').innerHTML = screens[name]() + overlay();
  if (state.returnScroll !== null) { window.scrollTo(0, state.returnScroll); state.returnScroll = null; }   // back where you were
  document.querySelectorAll('nav a').forEach(a => {
    if (a.getAttribute('href') === '#' + name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

// Counts down the Generate cooldown without redrawing the whole screen.
function startCooldownTimer() {
  clearInterval(startCooldownTimer.id);
  startCooldownTimer.id = setInterval(() => {
    const wait = cooldownLeft();
    const label = $('#cooldown');
    if (label) label.textContent = wait ? `Available again in ${wait}s` : '';
    if (!wait) {
      clearInterval(startCooldownTimer.id);
      if (currentScreen() === 'ideas') render();
    }
  }, 1000);
}

function toggleMenu(open) {
  $('#menu').style.display = open ? 'block' : 'none';
  $('#menu-btn').setAttribute('aria-expanded', String(open));
}

document.addEventListener('click', async e => {
  if (e.target.closest('#menu-btn')) { toggleMenu($('#menu').style.display !== 'block'); return; }
  toggleMenu(false);
  const el = e.target.closest('[data-action]');
  if (!el || el.matches('input[type=text]')) return;
  const action = actions[el.dataset.action];
  if (!action) return;
  await action(el);
  render();
  if (state.refocusManual) {
    state.refocusManual = false;
    $('#inv-add').focus();
  }
});

document.addEventListener('focusin', e => {
  // Show the location options while the manual-add field is in use.
  if (e.target.id === 'inv-add') {
    state.manualOpen = true;
    $('#manual-areas').style.display = 'block';
  }
});

// Hide the location options when the field loses focus, unless the tap
// that caused it is on a location button or Add. pointerdown fires before
// the field loses focus, so the flag is set in time.
document.addEventListener('pointerdown', e => {
  state.manualKeep = Boolean(e.target.closest('#manual-areas, [data-action=inv-add]'));
});

document.addEventListener('focusout', e => {
  if (e.target.id !== 'inv-add') return;
  if (state.manualKeep) { state.manualKeep = false; return; }
  state.manualOpen = false;
  $('#manual-areas').style.display = 'none';
});

document.addEventListener('input', e => {
  if (e.target.id === 'inv-add') state.manualText = e.target.value;
  if (e.target.id === 'hint') state.hint = e.target.value;
  if (e.target.id === 'dislike-add') state.dislikeText = e.target.value;
  if (e.target.id === 'amt-qty' && state.amountFor) state.amountFor.quantity = e.target.value;
});

document.addEventListener('change', e => {
  const el = e.target;
  if (el.id === 'photo' && el.files.length) {
    const files = [...el.files];
    el.value = '';                 // lets the same photo be picked again later
    if (files.length > MAX_PHOTOS) toast(`Only the first ${MAX_PHOTOS} photos were used.`);
    scanPhotos(files.slice(0, MAX_PHOTOS), state.uploadArea);
  } else if (el.id === 'amt-unit' && state.amountFor) {
    state.amountFor.unit = el.value;
  } else if (el.id === 'default-diet') {
    // Settings default diet (same teal dropdown as Ideas). On a failed save the
    // dropdown goes back to the saved value.
    saveDefault({ diet: el.value }, 'just_me', 'diet');
  } else if (el.id === 'family-diet') {
    saveDefault({ family_diet: el.value }, 'family', 'family_diet');
  } else if (el.id === 'start-mode') {
    save(() => api.saveSettings({ start_mode: el.value })).then(settings => {
      if (settings) state.settings = settings;
      render();
    });
  } else if (el.id === 'diet-select') {
    state.diet = el.value;       // C11: same as the old diet buttons; never generates
    render();
  } else if (el.classList.contains('carry')) {
    const id = state.chosen[el.dataset.i].id;
    if (el.checked) state.carryTicked.add(id); else state.carryTicked.delete(id);
  } else if (el.classList.contains('still-have') && state.stillHave) {
    state.stillHave.items[el.dataset.i].ticked = el.checked;   // a redraw keeps the ticks
  } else if (el.dataset.action === 'scan-name') {
    state.scan.items[el.dataset.i].name = el.value;
  } else if (el.id === 'servings' || el.id === 'family-servings') {
    const key = el.id === 'servings' ? 'servings' : 'family_servings';
    const n = Number(el.value);
    if (!Number.isInteger(n) || n < 1 || n > 12) { el.value = state.settings[key]; return; }
    save(() => api.saveSettings({ [key]: n })).then(settings => {
      if (settings) state.settings = settings;
      render();
    });
  }
});

window.addEventListener('hashchange', () => {
  state.haveFor = null;
  state.amountFor = null;        // like "Have it": an open amount editor closes on tab change
  if (currentScreen() === 'list') {
    state.buildFailed.clear();     // try failed amounts again
    ensureIngredients();
  }
  render();
});
loadInventory();
