# Grocery app

A personal iPhone web app: fridge and pantry photos, then meal ideas, then a shopping list to add to Walmart by hand. The design is in [docs/DESIGN.md](docs/DESIGN.md). The AI test results are in [docs/phase0-results.md](docs/phase0-results.md).

## Status: Phase 5 trial, with PR 6 (Family / Just me) before pickup 1

Everything is real and saved in Cloudflare D1. Photos, meal ideas and ingredient amounts come from Claude Haiku 5.5 through the Worker. The List shows amounts for your picked meals, "Have it" adds an item to your kitchen, and marking a meal cooked changes the saved kitchen (with Undo).

| File | What it is |
| --- | --- |
| `public/index.html` | The page and its styles |
| `public/app.js` | Screens, photo shrinking, and the `api` object that talks to the Worker |
| `public/manifest.webmanifest`, `public/icon-180.png` | Home Screen name and icon |
| `worker.js` | The backend: passcode check, `callModel()`, photo scan, inventory, settings, dislikes, meal ideas, ingredient amounts, List taps, Current Period and cooking |
| `schema.sql` | The database tables. Safe to run again: it only adds what is missing |
| `wrangler.jsonc` | Cloudflare config: static files, the Worker, the D1 database, logs |

Secrets are never in this repository. They live in Cloudflare:

| Secret | What it is |
| --- | --- |
| `ANTHROPIC_API_KEY` | Your Anthropic API key |
| `APP_PASSCODE` | The passcode you type once on the iPhone. Use 12 or more characters: there is no lockout after wrong guesses, but each one is logged |

## One-time setup for Phase 2 (PowerShell)

Step 1, create the database:

```
cd $HOME\Desktop\grocery-app
git fetch
git checkout phase-2-worker
npx wrangler d1 create grocery-app
```

If Wrangler offers to add the database to your config for you, answer **No**. Copy the `database_id` it prints and send it to Claude, which commits it to `wrangler.jsonc`. The ID is not a secret.

Step 2, after that commit:

```
cd $HOME\Desktop\grocery-app
git pull
npx wrangler d1 execute grocery-app --remote --file=./schema.sql
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put APP_PASSCODE
npx wrangler deploy
```

Each `secret put` asks you to paste the value. It isn't shown on screen or saved in any file.

## Update and redeploy (PowerShell)

When an update adds database tables (Phases 3, 4 and Phase 5's C12 do), run the schema line once before deploying:

```
cd $HOME\Desktop\grocery-app
git pull
npx wrangler d1 execute grocery-app --remote --file=./schema.sql
npx wrangler deploy
```

Otherwise:

```
cd $HOME\Desktop\grocery-app
git pull
npx wrangler deploy
```

On your iPhone, open the app from the Home Screen. To install it the first time, open the `workers.dev` address in Safari, tap Share, then Add to Home Screen.

## See what happened (logs)

Cloudflare dashboard > Workers & Pages > grocery-app > Observability. The app's own lines show a blank Message; click one to see its fields. Each scan, save, removal, AI call and refused request is one line, with the area, item counts, tokens used and seconds taken. Search for `ingredients` to see amount calls, and `period_update` to see what cooking removed. The passcode, API key and photos are never logged.

## Run it on your PC (optional)

Create a file named `.dev.vars` in the repo folder (it is in `.gitignore`, so it is never committed):

```
APP_PASSCODE=pick-a-test-passcode
ANTHROPIC_API_KEY=your-key
```

Then:

```
npx wrangler d1 execute grocery-app --local --file=./schema.sql
npx wrangler dev
```

Open http://localhost:8787. This uses a local copy of the database, not your real one, but real AI calls still cost money.

## Phase 5 look-and-feel tests (on the iPhone)

- [ ] Kitchen: the upload heading reads "UPLOAD PHOTO OF ITEMS ON HAND".
- [ ] Each area has its own light color, its name centered with − beside it, and Clear All on the right. − hides that area's items and turns into +; Collapse All hides all three and becomes Expand All. Closing and reopening the app keeps what you collapsed.
- [ ] Items have room between them; Remove is easy to hit on the right row.
- [ ] Scan review: items the photo shows as low or unsure start unticked, with the hint "looks low" (orange) or "not sure" (yellow).
- [ ] Each tab's name is centered on its photo banner and easy to read, and the open tab at the bottom sits on a light block of the same color.
- [ ] Ideas: Breakfast, Lunch and Dinner are different colors; Generate shows gears that spin while it works.

## PR 6 tests: Family / Just me (C14) and Cook summary (C13) (on the iPhone)

No schema step: the first time the new Worker runs, it upgrades its own meals table once, in one all-or-nothing step, and logs `meals_upgrade` with the row count before and after (they must match).

- [ ] Ideas shows Just me / Family above the meal types. Just me lists Keto, Low-carb and No Diet; Family lists Healthy and No preference, starting on Healthy. Switching never generates, and each mode keeps its own last ideas and its own diet choice.
- [ ] Family + Healthy, Generate: kid-friendly American dishes (spaghetti and tacos are fine), seafood rare, complete meals.
- [ ] Family + No preference, Generate: fun food is allowed (pizza, burgers and the like).
- [ ] Just me ideas feel the same as before.
- [ ] Picking a Family meal starts at 5 servings; a Just me meal at 2.
- [ ] Close and reopen the app: Ideas opens on the mode you used last. In Settings, "Ideas starts on" set to Just me or Family always opens there instead.
- [ ] Settings: Just me and Family each have a default diet and default servings; changes are kept after closing the app.
- [ ] Cook: a line at the top counts Breakfast, Lunch and Dinner meals (Family and Just me together), and each meal has a colored label like "Dinner · Family".
- [ ] Meals already on Cook before the update show as Just me.

## Phase 5 pickup 1 fixes: C10 to C12 (on the iPhone)

Run the schema line in "Update and redeploy" once before deploying: C12 adds a table.

- [ ] C10: with meals already on Cook, Generate gives clearly different dishes (the same protein is fine). Kitchen items those meals use are still in the Kitchen afterwards.
- [ ] C11: Ideas has one diet dropdown next to the hint; switching it never generates and keeps each diet's last ideas. Settings uses the same teal dropdown for the default diet.
- [ ] C12 Kitchen: no enough, low or unsure tags. Items you had as "unsure" are now plain on-hand items; items you had as "low" are gone.
- [ ] C12 amount: tap an item, enter 12 with "count", Save: it shows "12" beside the name. Tap again: Cancel changes nothing, Clear removes it. 0 or a blank number is refused. Switching tabs closes an open amount editor. List amounts use the same grey pill.
- [ ] C12 scan: confirm a photo of something already in the Kitchen with a typed amount; the amount stays.
- [ ] C12 List: an item in the Kitchen used by 2 or more meals, with no amount, is To buy with "check", Have it and Buy it. Buy it removes "check" and keeps it To buy, even after closing the app.
- [ ] C12 List: type an amount that covers what the meals need (for example 12 eggs for 8): the item moves to Items on Hand. Type less than needed: it is To buy with the total needed, no "check", and never "have 6 need 2".
- [ ] C12 List: an item used by only 1 meal, with no amount, is on hand.

## Phase 4 tests (on the iPhone)

- [ ] Pick 2 or 3 meals that share an ingredient. Open the List: each line shows an amount, and the shared ingredient is one line with the total.
- [ ] Change a meal's servings from 2 to 4 on Cook: its amounts double on the List.
- [ ] Amounts are rounded up: whole eggs and cloves, cups and spoons in 1/4 or 1/3 steps, lb to 2 decimals.
- [ ] "Have it" asks Fridge, Freezer or Pantry (Fridge selected). Save moves it to Items on Hand and adds it to the Kitchen.
- [ ] "Buy it" moves an on-hand item to the buy list. Both stay after closing the app.
- [ ] Copy List: each line reads `name (amount)`. Paste into Notes to check.
- [ ] Mark a meal cooked: a "Still have any of these?" full screen (bottom tabs hidden) lists its kitchen items with their areas, spices and oils already ticked. Cancel changes nothing. Done marks it cooked and removes only the unticked items.
- [ ] Undo on that meal: the Kitchen is exactly as before.
- [ ] Start a new Period: the "Have it" / "Buy it" taps are cleared.
- [ ] Kitchen: Clear All on an area asks to confirm, then empties only that area.
- [ ] New ideas name ingredients the way stores sell them ("spaghetti pasta", not "spaghetti").
- [ ] Plan one real pickup end to end.

## Phase 3 tests (on the iPhone)

- [ ] Settings: add dislikes one at a time. Each shows on its own line with an ✕. ✕ removes it. Default diet and servings stay after closing the app.
- [ ] Ideas: Generate shows 6 real meals for your diet and meal type, with 2 main ingredients and the missing count.
- [ ] No idea uses a dislike, including in sauces (tap a card to see all ingredients).
- [ ] "have" items in a meal are really in your kitchen.
- [ ] Ideas are sorted: fewest missing first, then fewest ingredients, then A to Z.
- [ ] Tap a card: the full description shows, not cut off.
- [ ] Generate again: all 6 cards are new, not repeats. Your picks are still on Cook, and the pop-up says "Picked ideas added to Period!" (not shown if nothing was picked).
- [ ] After Generate, the countdown starts at 30 seconds. Tapping right after it ends works.
- [ ] Generate 3 or 4 times in a row (after each countdown). Each comes back in a few seconds. In Observability, each `generate` line shows `attempt: 1` and `seconds` under 15.
- [ ] Cook: tap a meal to open its ingredients. Servings − / + works there and is saved.
- [ ] A hint like "soups" changes the ideas.
- [ ] Ideas, and picks and servings on Cook, are still there after closing the app. Switching diet or meal type never generates.
- [ ] List and Cook use your picked meals. Start a new Period with a carry-over survives closing the app.

## Phase 2 tests (on the iPhone)

- [ ] First open asks for the passcode. A wrong one says "Wrong passcode. Try again." The right one opens the Kitchen, and it isn't asked again after closing the app.
- [ ] Scan one fridge photo. The items are real, from your photo. Confirm, close the app fully, reopen: they are still there.
- [ ] Scan 2 or 3 photos of one area at once. One review screen shows all photos, and an item seen in two photos appears once.
- [ ] Check All checks every box. Zoomed in or turned sideways, checkboxes, Confirm and Cancel still work.
- [ ] A very dark photo (lens covered) shows "Unable to read photo(s). Unread photos were disregarded."
- [ ] A second fridge scan adds to the fridge. An item already there appears once and takes the newer amount. Nothing else changes.
- [ ] Add and remove an item by hand. Both survive closing the app.
- [ ] In Airplane Mode, Confirm shows "Can't reach the server…" on top of the review, and the review stays open. Nothing changes.
- [ ] Cloudflare Logs show a "scan" line with the token counts for your scans.

## Phase 1 tests (still apply)

- [ ] Opens from the Home Screen icon, full screen, without Safari's address bar.
- [ ] A whole session works without a dead end: photo, confirm, ideas, pick, servings, list, copy, cook, undo.
- [ ] Unsure scan items start deselected. Confirming a fridge scan does not change freezer or pantry items.
- [ ] Low and unsure items show a "check" note on the list.
- [ ] "Have it" moves an item to Items on Hand. "Buy it" moves it back.
- [ ] "Copy list" pastes into Notes as the buy list exactly as shown, one item per line.
- [ ] Mark cooked removes that meal's on-hand items. Undo puts them back.
- [ ] Nothing is hidden by the notch or Home bar. Text is readable without zooming. Tapping "+" quickly doesn't zoom.

### Flow and layout changes

- [ ] Bottom bar has Kitchen, Ideas, List, Cook, evenly spaced. ☰ (top left) opens Settings.
- [ ] Kitchen shows On Hand first, grouped Fridge, Freezer, Pantry, then Photo or Manual, A to Z.
- [ ] Tapping "Add an item by hand" shows Fridge, Freezer, Pantry with Fridge selected. Tapping a location selects it and keeps them open. They hide after Add, or when you tap away from the field.
- [ ] Upload Photo has a Freezer button. "Skipping is fine" is gone.
- [ ] Cancel on the confirm step discards the scan, and On Hand doesn't change.
- [ ] Ideas starts blank. "Generate New Ideas" sits below the hint, then greys out with a 30-second countdown.
- [ ] Switching diet or meal type shows the last ideas for that pair, or blank, and never generates.
- [ ] Cards show 2 main ingredients and the Missing count. Pick adds the meal. Tapping the card opens all ingredients and what's missing.
- [ ] Cook: "Start a new Period" asks to confirm (Cancel changes nothing), then lists only uncooked meals to carry over (skipped when every meal is cooked). Cancel on the second prompt also changes nothing.
- [ ] Carried-over meals' ingredients show on the List with "check", even ones marked "enough".
