# Grocery Meal Planner: Design Plan

Dec 4, 2026 · @John B

## Goal

Build a personal iPhone web app that turns photos of my fridge and pantry into meal options, then into a short shopping list I add to Walmart myself.

**The problem:** the Walmart app already works well for lists and pickup. The annoying part is thinking up "what sounds good" and gathering every ingredient for those meals. I may disagree with meals AI simply assigns, so I want to choose from options.

**Success:** I can open the app, update photos of the food I have, pick from meal ideas, and get a list of ingredients to shop for.

**Context**

- One user: me. I cook "Just me" on most weeknights and "Family" (me and 4 kids, ages 5 to 15) on most weekends, and switch between them by hand. The app does not track days (PR 6).
- Walmart pickup every 2 weeks, sometimes weekly when I want fresh ingredients.
- I build my list in the Walmart app today and will keep doing that.
- I am a hobbyist developer using Python or JavaScript/TypeScript, on small projects.
- This project favors efficiency and good AI use over audit trails.
- Budget: willing to pay $5 to $20 a month if the app really does what I need. Start free where possible.
- Development will happen in the Claude desktop app.

## Requirements

These are my requirements. Proposed design rules appear in later sections.

| ID | Requirement | Priority |
| --- | --- | --- |
| R1 | Upload photos of pantry and fridge FIRST, so meal ideas use up what I have | Most ideal, core flow |
| R2 | Show a fixed list of several meal options that I choose from | Must |
| R3 | Prefer random meal ideas, with a way to change up the selection | Must |
| R4 | Diet presets built in: Keto, Low-carb, No Diet to start | Must |
| R5 | Respect my dislikes | Must |
| R6 | Set number of servings for each selected meal | Must |
| R7 | Gather ingredients for the chosen meals | Must |
| R8 | Use fridge and pantry photos to narrow the ingredient list | Must |
| R9 | Remove items manually, such as a spice I know I have | Must |
| R10 | Mark which meals I actually cooked, and assume their ingredients are used up (not always true) | Must |
| R11 | When unsure, assume I DON'T have an item | Must, overrides convenience |
| R12 | Give me a shopping list that I add to Walmart myself | Must |
| R13 | Run easily on my iPhone as a web app | Must |

**Not in version 1:** Walmart integration or automatic ordering, price and deal tracking, accounts for other people.

## User flow and screens

One planning session runs from photos to a copied Walmart list. Counts and defaults marked here are proposals.

1. **Open and update photos.** Pick an area (Fridge, Freezer or Pantry), then take or choose up to 5 photos of it at once. Skipping is allowed. Each photo is read separately and the results are combined into one review pop-up: an item seen in two photos shows once, and if the photos disagree on the amount, the less certain one wins (unsure, then low, then enough). Photos that can't be read are dropped with the note "Unable to read photo(s). Unread photos were disregarded." Cancel discards the scan and saves nothing.
2. **Confirm what was found.** The review opens on its own as a full screen; the bottom bar hides until Cancel or Confirm. AI lists the items, and Check All checks every box. I deselect mistakes, correct a name if needed, and add anything missed. Items the photo shows as low or unsure start deselected, with the hint "looks low" or "not sure". Whatever I confirm is saved as on hand; the Kitchen shows no low or unsure tags (Phase 5 C12).
3. **Get meal options.** Pick Breakfast, Lunch or Dinner. 6 complete-meal ideas (the AI is asked for 2 spare, in case some are dropped by the checks below) for that meal type, matching diet and dislikes, using food I already have where it fits. Each shows what it uses and how many items are missing. Ideas are sorted: fewest missing first, then fewest total ingredients, then A to Z. Descriptions are kept in full (up to 1000 characters). If the checks drop more than the 2 spares, fewer than 6 ideas show; the app does not ask the AI again.
4. **Change up the options.** "Generate New Ideas" replaces all 6 ideas with new ones. A picked meal shows "Picked ✓" until the next Generate, and stays on Cook. Tapping "Picked ✓" again removes the meal from the Period. If any card being replaced was picked, a successful Generate shows "Picked ideas added to Period!" There is no limit on picks. An optional hint such as "soups" or "quick" steers it. After a tap it is disabled for 30 seconds with a countdown, and the Worker enforces the same limit. The wait starts when the AI is called, so a failed Generate also waits 30 seconds. Each Generate tells the AI not to repeat the last 60 ideas for that diet and meal type, and the code drops any repeat. The list stays fixed until I ask: the last ideas shown for each diet and meal type are kept automatically, and switching diet or meal type never generates.
5. **Pick meals and set servings** for each one. Servings can also be changed on Cook.
6. **Review the shopping list.** Items the app thinks I have are moved to a separate, visible "Items on Hand" list, never dropped silently. A Kitchen item that 2 or more meals share, with no typed amount, stays To buy with a "check" note, because one jar may not cover every meal (on-hand rule 2). "Buy it" moves one back. More photos can be added to narrow it further.
7. **Trim by hand.** Tap "Have it" on a spice or anything else and choose where it lives (Fridge, Freezer or Pantry); it goes into the kitchen. "Buy it" puts an on-hand item back on the list.
8. **Copy the list** and add the items in the Walmart app. In v1.0, Copy copies the buy list exactly as shown.
9. **Later, mark meals cooked.** A "Still have any of these?" screen comes first; then the unticked items come off the kitchen (on-hand rule 4).

| Screen | What it does |
| --- | --- |
| Kitchen | On Hand first (grouped by Fridge, Freezer, Pantry, then by source, A to Z). Each area has its own light color, a centered name with +/− to show or hide its items (remembered on the phone), and a Clear All button on the right (asks to confirm); Collapse All sits at the top. Items have no enough / low / unsure tags. Tapping an item sets, changes or clears an optional amount: a number and a unit (lb, oz, cup, tbsp, tsp, clove, can, slice, bunch, head, package, pinch, or count). Then manual add with a location choice (skipped with no message if that name is already in any area), then "Upload photo of items on hand". The confirm step is its own full screen that only Cancel or Confirm leaves |
| Ideas | A Family / Just me toggle, meal type (Breakfast, Lunch, Dinner, each its own color), diet dropdown (its own color; its choices follow the toggle) beside the hint, Generate New Ideas (with gears), pick, servings. Cards show 2 main ingredients and the missing count; tapping a card opens all ingredients on a full screen |
| List | Shopping list, "Have it", Items on Hand with "Buy it", copy. A "check" line shows both Have it and Buy it; Buy it removes the check until a new Period |
| Cook | The Current Period: one summary line counting meals by type across both modes (C13), then picked meals with servings, each with a colored label such as "Dinner · Family" (C13 and C14), mark cooked, undo, and "Start a new Period". Tapping a meal opens the same ingredients screen as Ideas |
| Settings (☰ menu) | Default diet (the same dropdown as Ideas), dislikes, default diet for Just me and for Family (Healthy to start), default servings for Just me (2) and Family (5), and which mode Ideas starts on: Last used (the default), Just me or Family |

**Current Period.** Picked meals belong to the Current Period, which has no dates. "Start a new Period" asks to confirm, then asks on a full screen which uncooked meals to carry over (any or none). If every meal was cooked, it skips that question and starts the new Period. Carried-over meals' ingredients go on the list with a "check" note, because whether they are still on hand is unsure (R11).

## Architecture, AI use and data

The iPhone talks only to my own small backend, which holds the API key and calls the AI.

&#91;embedded content: app architecture · phone, backend, model, database\]

| Part | Choice | Notes |
| --- | --- | --- |
| App | Plain HTML and JavaScript, added to the Home Screen | `index.html`, `app.js`. Shrinks photos on the phone to a 1,568 px long edge (JPEG) before upload, the size Claude reads without resizing |
| Backend | One Cloudflare Worker | `worker.js`. Serves the app, checks my passcode, calls the AI |
| Database | Cloudflare D1 | `schema.sql`. Keeps data on the server, not only in the browser |
| AI | One vision-capable model behind a single `callModel()` function | Swappable without touching the rest |

**AI does the judgment work; plain code does the bookkeeping.**

| AI call | Input | Output (structured JSON) |
| --- | --- | --- |
| Scan photos (prompt v3) | One photo per call, area (fridge, freezer or pantry) | Item name, amount (enough, low, unsure), confidence. JSON shape is asked for in the prompt and checked in code, not locked with structured outputs |
| Suggest meals (prompt v5; v6 in PR 6 adds Family / Just me) | Mode (Family or Just me), meal type, items on hand that no uncooked Cook meal already uses, the Cook meals with their 2 main ingredients (new ideas must be clearly different dishes; the same protein is fine), diet, dislikes, hint, recent and Cook meal names | Meal name, short description, 2 main ingredients, items used, items missing. Ingredients are named the way a grocery store sells them ("spaghetti pasta", not "spaghetti") |
| Build ingredients (prompt ingredients-v1) | One picked meal: name, description and the exact ingredient names Generate returned | For 1 serving: quantity and unit (from a fixed unit list) per ingredient, and a staple flag (spices, oils, condiments) |

Plain code scales servings, merges duplicate ingredients, subtracts on-hand items, applies cooked meals and saves everything. Mismatched units stay as separate lines. Ingredients are generated only for chosen meals, once per meal, which saves tokens. Amounts always round up: counted items to whole numbers, cups and spoons to 1/4 or 1/3 steps, lb and oz to 2 decimals. The List shows recipe amounts, not store package sizes. Copy List writes one line per item as `name (amount)`, name first for Walmart's search.

**Data to store**

| Table | Key fields |
| --- | --- |
| `settings` | diet and default servings for Just me, and for Family (Healthy and 5 to start), the mode Ideas starts on and the last mode used, and when Generate last called the AI (for the 30-second wait). Dislikes have their own table |
| `inventory` | name, area (fridge, freezer, pantry), amount (always "enough" since Phase 5 C12; old low rows were removed and unsure rows became on hand, logged as `amount_cleanup`), source (photo or manual), confirmed time (UTC). One row per name per area |
| `inventory_qty` | optional typed amount for a Kitchen row: quantity (above 0, up to 1000) and unit. Photos never set it; a re-scan keeps it |
| `dislikes` | name (1 to 40 characters, unique in any capitalization) |
| `meals` | every idea shown: name, description, mode (Family or Just me, from PR 6; the database refuses a Family diet on a Just me meal and the reverse), meal type, diet, main ingredients, items used, items missing, prompt version |
| `idea_sets` | the last ideas shown for each diet and meal type. Each diet belongs to one mode, so this is one set per mode, diet and meal type; the "don't repeat" list works the same way |
| `period_meals` | the Current Period: meal, servings, status (chosen or cooked), carried over |
| `meal_ingredients` | per meal, built once: 1-serving quantity, unit and staple flag for each ingredient, prompt version |
| `list_marks` | "Have it" and "Buy it" taps (Buy it also removes a "check"), cleared by a new Period |
| `cooked_removed` | the kitchen rows a cooked meal removed, for Undo |

The shopping list itself is not stored: it is worked out from the Current Period, the kitchen and the List taps each time.

**Family / Just me (PR 6).** A toggle on Ideas picks who the ideas are for. Just me works as before: my diet preset (Keto, Low-carb, No Diet), the current cuisine mix, and my default servings (2). Family has its own two presets, shown in the same dropdown when the toggle is on Family:

- **Healthy:** kid-friendly complete meals (protein, healthy fat, vegetables), no Keto or Low-carb limits.
- **No preference:** anything kids like, with no health rule at all: pizza, hamburgers, chips, pop, sweet or carb-heavy meals. The complete-meal rule does not apply here.

Family ideas are American everyday dishes (spaghetti and tacos count), with no other cuisines, and seafood only rarely. Family meals default to 5 servings and to the Healthy preset; both are set in Settings. My dislikes apply in both modes. Saved ideas, the "don't repeat" list and switching never generating all work per mode, diet and meal type. The C10 spoken-for rule covers Cook meals of both modes, since they share one Kitchen and one List. Meals saved before PR 6 became Just me: the Worker rebuilt the meals table once, all-or-nothing, and logged `meals_upgrade` with row counts before and after.

**Diet presets** are short text rules sent with each request: Keto, Low-carb, No Diet for Just me; Healthy and No preference for Family. One preset at a time. No Diet favors meals built around a carb base. The rule text is in `docs/phase0-results.md`. Adding a preset means adding one entry. Any carb figures from AI are estimates.

## Rules, errors and security

The app removes something from my shopping list only when there is good evidence I have it.

**On-hand rules (proposed to meet R10 and R11)**

1. An item counts as on hand only after I confirm it from a photo or add it myself.
2. A Kitchen item is on hand; low counts as none, so it isn't in the Kitchen at all. On the List: an item not in the Kitchen is To buy. If it has a typed amount, the List compares it with the total the meals need (lb and oz convert, and so do cup, tbsp and tsp): enough means on hand, short means To buy showing the total needed. If the item sits in two areas, their typed amounts add up; if either row has no amount, it counts as no amount. A typed amount with only "to taste" needs counts as enough. With no amount, or units that can't be compared, an item used by 1 meal is on hand and one shared by 2 or more meals is To buy with a "check" note. A carried-over meal's items are To buy with "check".
3. A new scan of one area adds to what is already on hand there. An item already listed in that area is not added again; a typed amount stays. Nothing is removed by a scan: items leave only through Remove or cooking. A photo never sets a number, because it can't tell 2 lb from 3 lb (Phase 4 answer 1); only I type amounts. Cooking does not subtract from a typed amount: it removes the item as in rule 4.
4. Marking a meal cooked opens a "Still have any of these?" full screen (like the scan review, bottom bar hidden) listing the kitchen items whose names exactly match its ingredients (any capitalization, any area; "spaghetti" does not match "spaghetti pasta"), each with its area, with spices and oils (staples) ticked. Done marks the meal cooked and removes the unticked items. Cancel changes nothing: the meal stays uncooked and the kitchen is untouched. If no kitchen items match, the meal is marked cooked with no question.
5. Undo restores exactly the rows cooking removed (same area, and any typed amount) if I marked the wrong meal.
6. Items bought at pickup count only after the next photo or manual add.
7. "Have it" on the List adds the item to the kitchen in the area I choose (Fridge is selected first). Unlike manual add, it checks only that area: if the item is already there nothing changes; if it is only in another area, a second row is added. "Buy it" keeps an item on the buy list without changing the kitchen. Both taps last until a new Period.

**When things fail**

- Check every AI response has the expected fields. Retry once, then show a plain error. An unexpected amount from a scan is treated as unsure, so that item starts unticked (R11).
- A scan saves nothing. Only Confirm writes, as one all-or-nothing database batch.
- Never overwrite saved inventory or lists with a failed or empty response.
- Check meal ingredients against my dislikes in code, in addition to asking the AI. A keyword match anywhere in a meal drops it ("mushrooms" also catches "mushroom").
- `items_used` must name items in my kitchen; anything else moves to the missing list, so it lands on the shopping list (R11).
- A failed Generate never replaces the ideas on screen.
- Dislikes: a list with an X to remove each. 1 to 40 characters each, no duplicates in any capitalization, at most 50. Treated as dislikes, not allergies.
- If a photo is too dark or blurry to read, ask for a retake.
- Clear All empties one area only, after a confirm step, and logs every item name it removed.
- Ingredient amounts: only the meal's own ingredient names are kept; a name the AI leaves out is still listed with no amount; an amount that isn't a sensible number, or a unit not on the list, becomes "amount unknown". If the call fails, the List shows that meal's items without amounts and tries again the next time the List opens.

**Security, sized for one user**

- API key stored as a Worker secret, never in the app or the code repository.
- Passcode required on every backend request, compared in constant time. It is typed once per phone and remembered there. If the secret is missing, every request is refused.
- Each scan, save, removal and refused request writes one log line (Workers Logs, under Observability in the Cloudflare dashboard) with the time, area, item counts, tokens used and, for AI calls, seconds taken. The passcode, API key and photos are never logged.
- Generate turns off the model's default thinking step and locks the reply to the meal JSON shape (structured outputs). Thinking added about 4,000 hidden tokens and 20+ seconds per call, and a bad-JSON reply forced a retry. Code checks still run on every reply.
- A spending limit or small prepaid balance on the AI account.
- Photos are sent for scanning and not saved by my app. The AI provider's own retention terms still apply.

## Build phases and tests

Test the riskiest part, reading my photos, before building any screens.

| Phase | Build | Done when |
| --- | --- | --- |
| 0. Prove the AI | No code. Run real photos through the exact app model in the Claude Console Playground, then meals. Results in `docs/phase0-results.md` | Item lists and meal ideas are good enough to be useful |
| 1. Shell | Five screens with fake data, on the iPhone | I can click through a whole session from my Home Screen |
| 2. Kitchen scan | Backend, passcode, database, photo scan. Ideas, List and Cook stay on fake data, and marking a meal cooked doesn't change the saved kitchen yet | Confirmed items survive closing the app |
| 3. Meals | Settings (diet, dislikes list, servings), meal options with meal prompt v3 (v4 since Phase 4), new ideas, servings. Saves ideas, settings and the Current Period. The Worker enforces the Generate cooldown. Marking cooked saves the mark but doesn't change the saved kitchen yet | Options respect diet and dislikes |
| 4. List and cooked | Amounts per picked meal (one AI call, saved), merged and rounded on the List, saved "Have it" (adds to the kitchen) and "Buy it", copy as `name (amount)`, mark cooked changes the kitchen with Undo | One real pickup planned end to end |
| 5. Trial | Use it for 2 pickups. Pickup 1 waits until PR 6 (Family / Just me and C13) is tested, because the current ideas don't fit the family. Look-and-feel changes from the trial are built here too (Phase 5 C1, C2, C4 to C8 and C10 to C12 in the Change log); bigger ideas go to Ideas for later | I decide whether it is worth paying for |

**Tests that matter**

- Same 10 photos through each candidate model: count missed items and invented items. Invented items are the worse error.
- A disliked food never appears in a meal's ingredients, including in sauces.
- Meal prompt v6: Generate a Dinner set live for Just me (ideas should feel like v5; its prompt text is word for word v5) and for Family with both presets (American, kid-friendly, rarely seafood; No preference allows pizza and similar). Record the result in `docs/phase0-results.md`. Scanning is unchanged, so the photos don't need a re-run.
- A Kitchen item shared by 2 or more meals, with no typed amount, stays on the shopping list with "check". A typed amount that falls short keeps it on the list.
- Two meals sharing an ingredient produce one correct total.
- Changing servings from 2 to 4 doubles quantities.
- Marking a meal cooked, then undo, restores the same inventory.
- Rescanning the fridge does not erase pantry items.
- With the network off or a bad AI reply, saved data is unchanged.
- Large photos upload and process within the free plan's limits.

## Cost

Running the app should cost well under $1 a month in AI fees at the usage assumed below. Development in Claude draws on my Claude plan, separate from these fees.

| Model that reads images | Input per 1M tokens | Output per 1M tokens | Estimated month |
| --- | --- | --- | --- |
| [Claude Haiku 5.5](https://platform.claude.com/docs/en/models/haiku-5-5/overview) (prompts up to 100K tokens) | $0.10 | $0.50 | about $0.04 |
| [Grok 4.3](https://docs.grok.com/developers/models/grok-4.3) (prompts up to 200K tokens) | $1.25 | $2.50 | about $0.40 |

The estimate assumes 8 planning sessions a month, each 30,000 tokens in and 5,000 out. Photo token counts vary by model, so check the real usage after the first session. Prices checked December 4, 2026.

- **Hosting:** the [Workers Free plan](https://developers.cloudflare.com/workers/platform/pricing/) lists 100,000 requests a day, 10 ms CPU time per request, and D1 with 5 GB storage.
- **Development:** a Claude [project uses the plan's limits faster](https://code.claude.com/docs/en/claude-projects) than a single session does.

## Ideas for later (not in v1.0)

Raised by John on Dec 17, 2026. Not built until he asks.

- **Food photos for meals (Phase 5 C9, Dec 18, 2026).** A photo on each meal card, found by name in a free stock-photo API and saved per meal, never AI-generated. Pexels has paused new API keys; Unsplash is the fallback (50 searches an hour until approved, photographer credit on each photo).

- **Item library.** One entry per item regardless of capitalization ("ketchup" = "Ketchup"), built up over time from what I buy. Lets the Kitchen sort items by kind: meats, dairy, breads, spices, oils (Phase 5 C3). Includes managing items in the app: rename or fix a name like "spaghetti" (Phase 4 change C2; John chose to wait for the library, Dec 18, 2026).
- **Variants and brands.** More columns or tables for variants ("sugar free ketchup", "regular ketchup") and, later, brands.
- **Favorites.** Mark library items I like, and let Generate favor them. This changes the meal prompt, so it needs a prompt version and a test.
- **New-item check.** When adding an item the library doesn't know, ask "Are you sure you want to add [item]?"
- **Idea quality.** If several Generates in a row find nothing good, capture why (a quick "not this" reason) to improve the prompt.

Raised by John on Dec 17, 2026 (Phase 4 planning). Not built until he asks.

- **Ingredient swaps and conversions.** Easily replace an ingredient with one I use instead, such as garlic cloves with garlic powder (cloves to teaspoons). Not sure yet how it should look.
- **Package sizes from past purchases.** Remember the bottle or package sizes I bought before, so a future list can suggest packages instead of recipe amounts. Possibly a Setting, to avoid clutter.
- **Reconfirm "Have it" items.** Ask me to reconfirm manual "Have it" items after 30 days.
- **Fresh ingredients.** Flag perishable items on the list. When planning 2 weeks, suggest cooking those meals first, or split the list so week 2 fresh items go on a later pickup. (From the original Dec 4 plan; never built.)
- **Faster entry into the Walmart app.** Like Mealime: step through the list, search each item in Walmart, pick a product, and check it off. Checked Dec 17, 2026: Walmart has no open API for adding to a shopper's cart or list. Its Checkout API is for approved partners only, and the Affiliate API is read-only. A personal app could still open a Walmart search for each item, one tap at a time.

## Change log

Design changes made after the original plan. Change numbers (C1, C2…) restart in each phase, so always cite them with the phase, such as "Phase 4 C2". Details are in the commit messages.

| Phase | Change | Design effect |
| --- | --- | --- |
| 2 | C1 | A scan adds to the area instead of replacing it (on-hand rule 3) |
| 2 | C2 | Scan review is its own full screen, not a pop-up; bottom bar hidden while reviewing |
| 2 | C3 | Check All button in the scan review |
| 2 | C4 | Messages show above everything, so a failed Confirm is visible |
| 3 | C1 | Ideas sorted: fewest missing, then fewest ingredients, then A to Z |
| 3 | C2 | Meal descriptions kept in full (up to 1000 characters) |
| 3 | C3 | Generate replaces all 6 ideas; servings stepper on Cook; no pick limit |
| 3 | C4 | Tapping a meal on Cook opens its ingredients |
| 3 | C5 | "Picked ideas added to Period!" after Generate replaces a picked card |
| 3 | — | Generate runs with thinking off and structured outputs |
| 3 | C7 | Generate wait cut from 1 minute to 30 seconds (no C6 recorded) |
| 4 | C1 | "Have it" always starts on Fridge |
| 4 | C2 | Meal prompt v4: grocery-store ingredient names. Item management waits for the item library |
| 4 | C3 | Cooked message drops the spices sentence |
| 4 | C4 | Each "Still have" line shows its area |
| 4 | C5 | Clear All per Kitchen area, with a confirm step and a log of names |
| 4 | C6 | New Period skips the carry-over question when every meal is cooked |
| 4 | C7 | "Still have any of these?" comes before cooking; Cancel changes nothing |
| 4 | Review | Pop-ups made consistent: Cancel plus a named button, no tap-outside close, "Saving…" while saving, one "Start a new Period" label. Meal details, "Still have" and the carry-over list are full screens like the scan review, so long lists never scroll inside a pop-up; all full screens return you to where you were |
| — | Dec 18 review | Doc brought in line with the Phase 4 code; no code changed |
| 5 | C1 | Kitchen upload heading reads "Upload photo of items on hand" |
| 5 | C2 | Kitchen areas: light color each, centered name with +/− collapse, Collapse All, Clear All on the right |
| 5 | C4 | Each tab has a photo banner (your photos, in `public/img`) with its name centered |
| 5 | C5 | Bottom bar: the open tab sits on a light block of its page's color |
| 5 | C6 | More space between Kitchen items so Remove isn't mis-tapped |
| 5 | C7 | Amount colors: enough green, low orange, unsure yellow |
| 5 | C8 | Ideas: a color per meal type, one color for diets, gears on Generate |
| 5 | Review | Fridge, Freezer and Pantry choice buttons (upload, manual add, Have it) use their area's color; "check" on the List is an orange pill like low and unsure; dislikes spaced like Kitchen items |
| 5 | C10 | Meal prompt v5: new ideas are clearly different dishes from the meals on Cook (same protein is fine), and Kitchen items those meals use count as spoken for. They stay in the Kitchen until cooked |
| 5 | C11 | Ideas: the diet buttons become one dropdown; the colored meal-type buttons stay |
| 5 | C12 | Kitchen: no enough / low / unsure (low counts as none), optional typed amount per item. List: typed amounts are compared with what meals need; a shared item with no amount gets "check", and Buy it removes it. Supersedes C7's amount colors (orange and yellow remain only on the scan-review hints) |
| PR 6 | C13 | Cook: one summary line counting meals by type across both modes, and a colored label on each meal such as "Dinner · Family" |
| PR 6 | C14 | Family / Just me: Toggle on Ideas; Family presets Healthy and No preference; American only, rarely seafood, Family default diet (Healthy) and servings (5) in Settings; Settings picks the starting mode (Last used by default); colored Cook label; meal prompt v6. Pickup 1 waits for it |

## Open decisions

| Question | Default until I decide |
| --- | --- |
| Which AI model runs the app? | Decided: Claude Haiku 5.5 (Phase 0). Grok dropped |
| Are any dislikes actually allergies? | Treated as dislikes. AI must not be relied on for allergy safety |
| What does Low-carb or Keto mean in daily carbs? | No numeric limit, text rule only |
| Should manual "Have it" items expire? | Not in v1.0. Moved to Ideas for later (30-day reconfirm) |
| Dinners only, or breakfast and lunch too? | Decided: I pick Breakfast, Lunch or Dinner each time |

## Handoff to Claude

Export this doc as Markdown, name it `DESIGN.md`, and add it to the Context box of a Grocery App project in the Claude desktop app. After creating the project, paste the text below into its [project instructions](https://code.claude.com/docs/en/claude-projects).

```markdown
Read DESIGN.md before planning or coding.

- Personal iPhone web app, one user.
- Plain HTML and JavaScript, one Cloudflare Worker, D1. Keep files few and small.
- All model calls go through callModel().
- Never put API keys in client code or the repository.
- When unsure whether an item is on hand, keep it on the shopping list.
- Validate AI output. Never overwrite saved data with a failed response.
- Build one phase at a time and stop for my review.
- I am a hobbyist: explain decisions, and say what to test.
- Ask me about anything unclear before writing code.
- Check current official docs for APIs and limits. Do not guess.
```

First message in the project:

> Read DESIGN.md. Do not write code yet. Plan Phase 0 and Phase 1, and ask me your questions first.
