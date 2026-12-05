// Grocery app, Phase 1: clickable shell with fake data.
// Nothing here is saved or sent anywhere. Reloading the page resets everything.
// Phase 2 replaces the bodies of the `api` functions with calls to the Worker.

'use strict';

// ---------------------------------------------------------------------------
// Fake data. Shaped like the D1 tables in docs/DESIGN.md, so Phase 2 can swap
// it for real data without changing the screens.
// ---------------------------------------------------------------------------

const TODAY = new Date().toISOString().slice(0, 10);

const FAKE_INVENTORY = [
  { name: 'eggs', area: 'fridge', amount: 'enough' },
  { name: 'milk', area: 'fridge', amount: 'low' },
  { name: 'butter', area: 'fridge', amount: 'enough' },
  { name: 'bacon', area: 'fridge', amount: 'enough' },
  { name: 'grated parmesan cheese', area: 'fridge', amount: 'unsure' },
  { name: 'tomato sauce', area: 'pantry', amount: 'enough' },
  { name: 'chicken broth', area: 'pantry', amount: 'enough' },
  { name: 'black beans', area: 'pantry', amount: 'enough' },
  { name: 'white rice', area: 'pantry', amount: 'low' },
];

// What a photo scan would return (scan prompt v3 shape).
const FAKE_SCANS = {
  fridge: {
    items: [
      { name: 'eggs', amount: 'enough', confidence: 0.9 },
      { name: 'milk', amount: 'low', confidence: 0.85 },
      { name: 'bacon', amount: 'enough', confidence: 0.8 },
      { name: 'celery', amount: 'enough', confidence: 0.6 },
      { name: 'shredded cheese', amount: 'unsure', confidence: 0.4 },
    ],
    could_not_identify: ['jar with orange lid, bottom shelf'],
  },
  pantry: {
    items: [
      { name: 'tomato sauce', amount: 'enough', confidence: 0.85 },
      { name: 'chicken broth', amount: 'enough', confidence: 0.95 },
      { name: 'black beans', amount: 'enough', confidence: 0.9 },
      { name: 'brown sugar', amount: 'unsure', confidence: 0.7 },
    ],
    could_not_identify: ['clear canister with white powder, top shelf'],
  },
};

// Meal idea pool per meal type (meal prompt v2 shape).
const FAKE_MEALS = {
  Breakfast: [
    ['Bacon and Egg Scramble', 'Soft eggs with crisp bacon and spinach.', ['eggs', 'bacon', 'butter'], ['spinach']],
    ['Breakfast Burritos', 'Eggs, black beans and salsa in a tortilla.', ['eggs', 'black beans'], ['tortillas', 'salsa', 'cheddar cheese']],
    ['Italian Frittata', 'Baked eggs with parmesan and peppers.', ['eggs', 'grated parmesan cheese'], ['bell pepper', 'onion']],
    ['Huevos Rancheros', 'Fried eggs over beans and tomato sauce.', ['eggs', 'black beans', 'tomato sauce'], ['corn tortillas', 'avocado']],
    ['Greek Yogurt Bowl', 'Yogurt with berries and nuts.', [], ['Greek yogurt', 'berries', 'almonds']],
    ['Sausage Egg Muffins', 'Make-ahead egg cups with sausage.', ['eggs', 'milk'], ['breakfast sausage', 'cheddar cheese']],
  ],
  Lunch: [
    ['Chicken Burrito Bowl', 'Rice, beans, chicken and salsa.', ['white rice', 'black beans'], ['chicken breasts', 'salsa', 'lettuce']],
    ['Tuna Salad Lettuce Wraps', 'Tuna with mayonnaise and celery in lettuce.', [], ['tuna', 'mayonnaise', 'lettuce']],
    ['Minestrone Soup', 'Vegetable and bean soup with pasta.', ['chicken broth', 'tomato sauce'], ['zucchini', 'small pasta', 'kidney beans']],
    ['BLT Salad', 'Bacon, lettuce and tomato with ranch.', ['bacon'], ['romaine lettuce', 'tomatoes', 'ranch dressing']],
    ['Chicken Quesadillas', 'Chicken and cheese in toasted tortillas.', ['butter'], ['tortillas', 'cooked chicken', 'cheddar cheese']],
    ['Turkey Club Sandwich', 'Turkey, bacon and avocado on toast.', ['bacon'], ['turkey', 'bread', 'avocado']],
  ],
  Dinner: [
    ['Chicken Parmesan', 'Breaded chicken with tomato sauce and cheese.', ['tomato sauce', 'grated parmesan cheese', 'eggs'], ['chicken breasts', 'mozzarella cheese', 'breadcrumbs']],
    ['Beef Tacos', 'Seasoned beef with lettuce, cheese and salsa.', [], ['ground beef', 'taco shells', 'lettuce', 'salsa']],
    ['Chicken Tortilla Soup', 'Brothy soup with chicken, beans and lime.', ['chicken broth', 'black beans'], ['chicken thighs', 'lime', 'tortilla chips']],
    ['Spaghetti and Meatballs', 'Meatballs simmered in tomato sauce.', ['tomato sauce', 'eggs', 'grated parmesan cheese'], ['ground beef', 'spaghetti']],
    ['Pot Roast', 'Slow-cooked beef with carrots and potatoes.', ['chicken broth'], ['chuck roast', 'carrots', 'potatoes']],
    ['Chicken Fajitas', 'Peppers, onions and chicken with tortillas.', ['white rice'], ['chicken breasts', 'bell peppers', 'tortillas']],
  ],
};

const SHOWN_IDEAS = 4; // DESIGN.md says about 10; fake data shows fewer.

// ---------------------------------------------------------------------------
// The data seam. Every screen gets data only through `api`.
// Phase 2: replace these bodies with fetch() calls to the Worker.
// ---------------------------------------------------------------------------

let nextId = 1;
const newId = () => nextId++;

const api = {
  getInventory() {
    return FAKE_INVENTORY.map(i => ({ id: newId(), source: 'manual', confirmed: TODAY, ...i }));
  },
  scanPhoto(area) {
    const scan = FAKE_SCANS[area];
    return {
      items: scan.items.map(i => ({ ...i })),
      could_not_identify: [...scan.could_not_identify],
    };
  },
  suggestMeals(mealType) {
    return FAKE_MEALS[mealType].map(([name, description, used, missing]) => ({
      id: newId(), name, description, meal_type: mealType, items_used: used, items_missing: missing,
    }));
  },
};

// ---------------------------------------------------------------------------
// App state (in memory only for Phase 1).
// ---------------------------------------------------------------------------

const state = {
  inventory: api.getInventory(),
  scan: null,          // { area, photoUrl, items: [{name, amount, ticked}], could_not_identify }
  scanArea: 'fridge',
  mealType: 'Dinner',
  pool: {},            // mealType -> all fake ideas for that type
  shown: {},           // mealType -> ids of ideas on screen
  chosen: [],          // [{ meal, servings, status: 'chosen' | 'cooked', removed: [] }]
  override: {},        // item name -> 'have' | 'buy' (the user's taps on the List screen)
  stillHave: null,     // index into chosen, while asking "Still have any of these?"
  settings: { diet: 'Keto', dislikes: '', servings: 2 },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const $ = sel => document.querySelector(sel);
const key = name => name.trim().toLowerCase();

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

function ensureIdeas(mealType) {
  if (!state.pool[mealType]) {
    state.pool[mealType] = api.suggestMeals(mealType);
    state.shown[mealType] = state.pool[mealType].slice(0, SHOWN_IDEAS).map(m => m.id);
  }
}

function isChosen(mealId) {
  return state.chosen.some(c => c.meal.id === mealId && c.status === 'chosen');
}

// Build the shopping list from chosen meals.
// Rule (DESIGN.md + R11): an item goes to "Items on Hand" only when it is in
// inventory as "enough", or when the user taps "Have it". Everything else is
// bought. "Low" and "unsure" items stay on the buy list with a "check" note.
function buildList() {
  const lines = new Map();
  for (const c of state.chosen.filter(c => c.status === 'chosen')) {
    for (const name of [...c.meal.items_used, ...c.meal.items_missing]) {
      const k = key(name);
      if (!lines.has(k)) lines.set(k, { name, meals: [] });
      lines.get(k).meals.push(c.meal.name);
    }
  }
  const buy = [];
  const onHand = [];
  for (const [k, line] of lines) {
    const inv = findInventory(line.name);
    const evidence = inv && inv.amount === 'enough';
    const have = state.override[k] ? state.override[k] === 'have' : evidence;
    line.check = !have && inv && inv.amount !== 'enough';
    (have ? onHand : buy).push(line);
  }
  return { buy, onHand };
}

// ---------------------------------------------------------------------------
// Screens. Each returns HTML for <main>.
// ---------------------------------------------------------------------------

const screens = {
  kitchen() {
    const s = state.scan;
    let html = `<div class="fake">Phase 1: photos are shown on this page only. Nothing is uploaded, and scan results are fake.</div>`;
    html += `<h2>Update photos</h2><div class="card">
      <div class="seg">${['fridge', 'pantry'].map(a =>
        `<button data-action="scan-area" data-area="${a}" aria-pressed="${state.scanArea === a}">${a === 'fridge' ? 'Fridge' : 'Pantry'}</button>`).join('')}</div>
      <input type="file" accept="image/*" id="photo">
      <p class="muted">Take or choose a photo. Skipping is fine.</p></div>`;

    if (s) {
      html += `<h2>Confirm what was found (${s.area})</h2><div class="card">`;
      if (s.photoUrl) html += `<img class="thumb" src="${s.photoUrl}" alt="Your photo">`;
      html += `<p class="muted">This is a draft. Untick mistakes, fix names, add anything missed, then confirm.</p>`;
      s.items.forEach((item, i) => {
        html += `<div class="row"><input type="checkbox" data-action="scan-tick" data-i="${i}" ${item.ticked ? 'checked' : ''} aria-label="Keep ${esc(item.name)}">
          <input type="text" class="grow" data-action="scan-name" data-i="${i}" value="${esc(item.name)}">
          <span class="muted">${item.amount}</span></div>`;
      });
      if (s.could_not_identify.length) {
        html += `<p class="muted"><strong>Could not identify:</strong> ${s.could_not_identify.map(esc).join('; ')}</p>`;
      }
      html += `<div class="row"><input type="text" class="grow" id="scan-add" placeholder="Add a missed item">
          <button class="small" data-action="scan-add">Add</button></div>
        <p><button class="primary" data-action="scan-confirm">Confirm ${s.area} items</button></p></div>`;
    }

    html += `<h2>On hand</h2><div class="card">`;
    for (const area of ['fridge', 'pantry']) {
      const items = state.inventory.filter(i => i.area === area);
      html += `<p><strong>${area === 'fridge' ? 'Fridge' : 'Pantry'}</strong></p>`;
      if (!items.length) html += `<p class="muted">Nothing confirmed yet.</p>`;
      for (const i of items) {
        html += `<div class="row"><span class="grow">${esc(i.name)} <span class="muted">· ${i.amount} · ${i.source}</span></span>
          <button class="small" data-action="inv-remove" data-id="${i.id}">Remove</button></div>`;
      }
    }
    html += `<div class="row"><input type="text" class="grow" id="inv-add" placeholder="Add an item by hand">
      <button class="small" data-action="inv-add">Add</button></div></div>`;
    return html;
  },

  ideas() {
    ensureIdeas(state.mealType);
    const pool = state.pool[state.mealType];
    let html = `<div class="fake">Phase 1: ideas are fake. The hint is not used yet.</div>`;
    html += `<div class="seg">${['Breakfast', 'Lunch', 'Dinner'].map(t =>
      `<button data-action="meal-type" data-type="${t}" aria-pressed="${state.mealType === t}">${t}</button>`).join('')}</div>`;
    html += `<div class="row"><input type="text" class="grow" id="hint" placeholder="Optional hint, e.g. soups, quick">
      <button class="small" data-action="new-ideas">New ideas</button></div>`;
    for (const id of state.shown[state.mealType]) {
      const m = pool.find(p => p.id === id);
      const picked = state.chosen.find(c => c.meal.id === m.id && c.status === 'chosen');
      html += `<div class="card"><div class="row"><div class="grow"><strong>${esc(m.name)}</strong>
          <div class="muted">${esc(m.description)}</div>
          <div class="muted">Uses: ${m.items_used.length ? m.items_used.map(esc).join(', ') : 'nothing you have'} · Missing: ${m.items_missing.length}</div></div>
          <button class="small" data-action="pick" data-id="${m.id}">${picked ? 'Picked ✓' : 'Pick'}</button></div>`;
      if (picked) {
        html += `<div class="row"><span class="grow muted">Servings</span>
          <button class="small" data-action="servings" data-id="${m.id}" data-step="-1" aria-label="Fewer servings">−</button>
          <strong>${picked.servings}</strong>
          <button class="small" data-action="servings" data-id="${m.id}" data-step="1" aria-label="More servings">+</button></div>`;
      }
      html += `</div>`;
    }
    return html;
  },

  list() {
    const { buy, onHand } = buildList();
    if (!buy.length && !onHand.length) return `<p class="muted">Pick meals on the Ideas screen to build a list.</p>`;
    let html = `<div class="fake">Phase 1: quantities come in Phase 4.</div>`;
    html += `<h2>To buy (${buy.length})</h2>`;
    for (const line of buy) {
      html += `<div class="card row"><div class="grow">${esc(line.name)}
          ${line.check ? '<span class="check">check</span>' : ''}
          <div class="muted">for ${line.meals.map(esc).join(', ')}</div></div>
        <button class="small" data-action="have-it" data-name="${esc(line.name)}">Have it</button></div>`;
    }
    html += `<p><button class="primary" data-action="copy">Copy list</button></p>`;
    html += `<h2>Items on Hand (${onHand.length})</h2>`;
    if (!onHand.length) html += `<p class="muted">None.</p>`;
    for (const line of onHand) {
      html += `<div class="card row"><div class="grow">${esc(line.name)}
          <div class="muted">for ${line.meals.map(esc).join(', ')}</div></div>
        <button class="small" data-action="buy-it" data-name="${esc(line.name)}">Buy it</button></div>`;
    }
    return html;
  },

  cook() {
    if (!state.chosen.length) return `<p class="muted">No meals chosen yet.</p>`;
    let html = '';
    if (state.stillHave !== null) {
      const c = state.chosen[state.stillHave];
      html += `<div class="card"><strong>Still have any of these?</strong>
        <p class="muted">Marking ${esc(c.meal.name)} cooked removed these from On hand. Tick any you still have.</p>`;
      c.removed.forEach((item, i) => {
        html += `<label class="row"><input type="checkbox" class="still-have" data-i="${i}"> ${esc(item.name)}</label>`;
      });
      html += `<p><button class="primary" data-action="still-have-done">Done</button></p></div>`;
    }
    state.chosen.forEach((c, i) => {
      const cooked = c.status === 'cooked';
      html += `<div class="card row"><div class="grow"><strong>${esc(c.meal.name)}</strong>
          <div class="muted">${c.meal.meal_type} · ${c.servings} servings${cooked ? ' · cooked' : ''}</div></div>
        <button class="small" data-action="${cooked ? 'undo-cooked' : 'mark-cooked'}" data-i="${i}">${cooked ? 'Undo' : 'Mark cooked'}</button></div>`;
    });
    return html;
  },

  settings() {
    const s = state.settings;
    return `<div class="fake">Phase 1: settings are not saved yet.</div>
      <h2>Diet</h2><div class="seg">${['Keto', 'Low-carb', 'No Diet'].map(d =>
        `<button data-action="diet" data-diet="${d}" aria-pressed="${s.diet === d}">${d}</button>`).join('')}</div>
      <h2>Dislikes</h2><textarea id="dislikes" placeholder="One per line">${esc(s.dislikes)}</textarea>
      <h2>Default servings</h2><input type="number" id="servings" min="1" max="12" value="${s.servings}">`;
  },
};

// ---------------------------------------------------------------------------
// Actions: what each button does.
// ---------------------------------------------------------------------------

const actions = {
  'scan-area': el => { state.scanArea = el.dataset.area; },
  'scan-tick': el => { state.scan.items[el.dataset.i].ticked = el.checked; },
  'scan-add': () => {
    const input = $('#scan-add');
    if (input.value.trim()) state.scan.items.push({ name: input.value.trim(), amount: 'enough', ticked: true });
  },
  'scan-confirm': () => {
    // DESIGN.md on-hand rule 3: a new scan of one area replaces that area's
    // earlier photo items. Manual items and the other area are untouched.
    const s = state.scan;
    state.inventory = state.inventory.filter(i => !(i.area === s.area && i.source === 'photo'));
    for (const item of s.items.filter(i => i.ticked && i.name.trim())) {
      const existing = findInventory(item.name);
      if (existing && existing.area === s.area) state.inventory = state.inventory.filter(i => i !== existing);
      state.inventory.push({ id: newId(), name: item.name.trim(), area: s.area, amount: item.amount, source: 'photo', confirmed: TODAY });
    }
    state.scan = null;
    toast('Items confirmed');
  },
  'inv-remove': el => { state.inventory = state.inventory.filter(i => i.id !== Number(el.dataset.id)); },
  'inv-add': () => {
    const input = $('#inv-add');
    const name = input.value.trim();
    if (name && !findInventory(name)) {
      state.inventory.push({ id: newId(), name, area: state.scanArea, amount: 'enough', source: 'manual', confirmed: TODAY });
    }
  },
  'meal-type': el => { state.mealType = el.dataset.type; },
  'new-ideas': () => {
    // Replace unpicked ideas with others from the pool. Picked ones stay put.
    const type = state.mealType;
    const pool = state.pool[type];
    const shown = state.shown[type];
    const unseen = pool.filter(m => !shown.includes(m.id) && !isChosen(m.id));
    state.shown[type] = shown.map(id => (isChosen(id) || !unseen.length) ? id : unseen.shift().id);
    toast('New ideas');
  },
  pick: el => {
    const id = Number(el.dataset.id);
    const idx = state.chosen.findIndex(c => c.meal.id === id && c.status === 'chosen');
    if (idx >= 0) state.chosen.splice(idx, 1);
    else state.chosen.push({ meal: state.pool[state.mealType].find(m => m.id === id), servings: state.settings.servings, status: 'chosen', removed: [] });
  },
  servings: el => {
    const c = state.chosen.find(c => c.meal.id === Number(el.dataset.id) && c.status === 'chosen');
    c.servings = Math.min(12, Math.max(1, c.servings + Number(el.dataset.step)));
  },
  'have-it': el => { state.override[key(el.dataset.name)] = 'have'; },
  'buy-it': el => { state.override[key(el.dataset.name)] = 'buy'; },
  copy: async () => {
    // Copies the buy list exactly as shown: one item per line.
    const text = buildList().buy.map(l => l.name).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast('List copied');
    } catch (err) {
      console.error('Copy failed', err);
      toast('Copy failed. Try again.');
    }
  },
  'mark-cooked': el => {
    // DESIGN.md on-hand rule 4: cooking removes the meal's on-hand ingredients.
    const c = state.chosen[el.dataset.i];
    c.removed = state.inventory.filter(i => c.meal.items_used.some(n => key(n) === key(i.name)));
    state.inventory = state.inventory.filter(i => !c.removed.includes(i));
    c.status = 'cooked';
    if (c.removed.length) state.stillHave = Number(el.dataset.i);
  },
  'still-have-done': () => {
    const c = state.chosen[state.stillHave];
    document.querySelectorAll('.still-have:checked').forEach(box => {
      const item = c.removed[box.dataset.i];
      if (!findInventory(item.name)) state.inventory.push(item);
    });
    state.stillHave = null;
  },
  'undo-cooked': el => {
    // DESIGN.md on-hand rule 5: undo restores what cooking removed.
    const c = state.chosen[el.dataset.i];
    for (const item of c.removed) if (!findInventory(item.name)) state.inventory.push(item);
    c.removed = [];
    c.status = 'chosen';
    if (state.stillHave === Number(el.dataset.i)) state.stillHave = null;
  },
  diet: el => { state.settings.diet = el.dataset.diet; },
};

// ---------------------------------------------------------------------------
// Wiring: routing, rendering and events.
// ---------------------------------------------------------------------------

function currentScreen() {
  const name = location.hash.slice(1);
  return screens[name] ? name : 'kitchen';
}

function render() {
  const name = currentScreen();
  $('#title').textContent = name[0].toUpperCase() + name.slice(1);
  $('#screen').innerHTML = screens[name]();
  document.querySelectorAll('nav a').forEach(a => {
    if (a.getAttribute('href') === '#' + name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

document.addEventListener('click', async e => {
  const el = e.target.closest('[data-action]');
  if (!el || el.matches('input[type=text]')) return;
  const action = actions[el.dataset.action];
  if (!action) return;
  await action(el);
  render();
});

document.addEventListener('change', e => {
  const el = e.target;
  if (el.id === 'photo' && el.files[0]) {
    // The photo stays in the browser. Phase 2 shrinks and uploads it.
    const scan = api.scanPhoto(state.scanArea);
    state.scan = {
      area: state.scanArea,
      photoUrl: URL.createObjectURL(el.files[0]),
      // Unsure items start unticked (DESIGN.md flow step 2).
      items: scan.items.map(i => ({ ...i, ticked: i.amount !== 'unsure' })),
      could_not_identify: scan.could_not_identify,
    };
    render();
  } else if (el.dataset.action === 'scan-name') {
    state.scan.items[el.dataset.i].name = el.value;
  } else if (el.id === 'dislikes') {
    state.settings.dislikes = el.value;
  } else if (el.id === 'servings') {
    const n = Number(el.value);
    if (n >= 1 && n <= 12) state.settings.servings = n;
    else el.value = state.settings.servings;
  }
});

window.addEventListener('hashchange', render);
render();
