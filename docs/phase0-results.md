# Phase 0 results: proving the AI

**Decision (2026-12-04, John):** Claude Haiku 5.5 (`claude-haiku-5-5`) runs the app. Phase 0 is closed.

## Method

- Tool: Claude Console Playground, one fresh conversation per photo.
- Model: Claude Haiku 5.5. Claude Sonnet 5.5 was the backup and was not needed.
- Photos: taken on John's iPhone. Photos and answer keys stay off the repo.
- Scoring: John reviewed each list against what was really in the photo.

## Results

| Photo | Prompt | Items listed | Marked "enough" | Invented "enough" | John's notes |
| --- | --- | --- | --- | --- | --- |
| Fridge_01 | v1 | 18 | 9 | 1 | Celery was listed as "asparagus" (enough, 0.6). John caught it on review. Some items missed. Most "unsure" items were correct |
| Pantry_01 | v1 | 18 | 14 | 0 | No concerning invented items. "Unsure" items were hard to see |
| Pantry_02* | v2 | 14 | 1 | not scored | Output messier. 13 of 14 items "unsure" |
| Pantry_03 | v3 | 9 (+8 could not identify) | 7 | 0 | All 7 "enough" items correct |

\* Photo name assumed; it was not labeled when sent.

**Key result:** 1 misidentified "enough" item across 3 scored photos (celery read as asparagus, confidence 0.6). John caught it on the confirm step. This is why the scan stays a draft until John confirms it: a misread "enough" item is the error that would wrongly drop an item from the shopping list (R11).

## Prompt history

- **v1:** items with name, amount (enough, low, unsure) and confidence. Listed unknown things as fake items, such as "unidentified box".
- **v2:** added a `could_not_identify` list with locations and reworded the amount rule. Retired: harder to read, and almost every item came back "unsure".
- **v3 (current):** v1 plus a short `could_not_identify` list of plain descriptions, one entry per line.
  The app (worker.js) fills in fridge, freezer or pantry. "Freezer" was not tested in Phase 0.

```
This photo shows my {fridge | pantry}. List every food item you can clearly see.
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
If the photo is too dark or blurry to read, return {"retake": true, "reason": ""}.
```

## Meal prompt

- **v1:** "favor these items I have". Rejected: it built side dishes around the pantry, such as bacon-wrapped green beans as a dinner.
- **v2 (accepted by John 2026-12-04; replaced by v3 in Phase 3):** complete meals first (protein, healthy fat, fiber), pantry items used only where they fit, cuisine mostly Italian, American and Mexican, and `items_used` limited to exact names from the confirmed list.

```
Suggest 10 {Breakfast | Lunch | Dinner} ideas.
{Diet preset rule text}. Never use: {dislikes}.
Cuisine: mostly Italian, American and Mexican. Only occasionally other European or Asian dishes.
Each idea must be a complete meal, not a side dish: a solid protein, a source of healthy fat, and a source of fiber (vegetables or legumes), and it must fit the diet.
Choose the best meals first. Then prefer ones that can use some of these items I have, where they fit naturally. Never force an item in. A meal may need several items I don't have.
Items I have: {confirmed items}.
items_used may only contain names copied exactly from my list. Everything else the meal needs goes in items_missing.
Return JSON only, with each meal on its own line: {"meals": [{"name": "", "description": "", "items_used": [], "items_missing": []}]}.
```

**Diet presets** (one at a time):

| Preset | Rule text |
| --- | --- |
| Keto | Diet: Keto. Very low carb, high fat. No grains, rice, pasta, bread, beans, potatoes or added sugar. |
| Low-carb | Diet: Low-carb. Small portions of whole grains or beans are fine. No sugary foods, and no meals built around refined starches. |
| No Diet | Diet: none. Favor meals built around a hearty carb base, such as rice, pasta, bread, potatoes, tortillas or beans, alongside the protein. |
| Healthy (Family, PR 6) | Diet: healthy. Balanced, wholesome meals with no Keto or Low-carb limits; whole grains, potatoes and fruit are fine. |
| No preference (Family, PR 6) | Diet: no preference, no health rule at all. Fun food kids love is welcome: pizza, hamburgers, hot dogs, mac and cheese, chips, soda, sweet or carb-heavy meals. |

- **v3 (Phase 3, Dec 17, 2026; first tested live by John):** v2 plus the 2 main ingredients for each card, the optional hint, and a "don't repeat" list. The app asks for 6 + 2 spare ideas. Text in `worker.js`, `mealPrompt()`.

```
Suggest {N} {Breakfast | Lunch | Dinner} ideas.
{Diet preset rule text} Never use: {dislikes, or "nothing"}.
Cuisine: mostly Italian, American and Mexican. Only occasionally other European or Asian dishes.
Each idea must be a complete meal, not a side dish: a solid protein, a source of healthy fat, and a source of fiber (vegetables or legumes), and it must fit the diet.
Choose the best meals first. Then prefer ones that can use some of these items I have, where they fit naturally. Never force an item in. A meal may need several items I don't have.
Items I have: {every item on hand}.
For this batch I'm in the mood for: {hint}.            (only when a hint is given)
Do not suggest any of these meals again, or close variations of them: {up to 60 recent names}.   (only when there are any)
items_used may only contain names copied exactly from my list. Everything else the meal needs goes in items_missing.
main_ingredients: the 2 ingredients that define the meal.
Return JSON only, with each meal on its own line: {"meals": [{"name": "", "description": "", "main_ingredients": ["", ""], "items_used": [], "items_missing": []}]}.
```

- **v4 (Phase 4 change C2, Dec 17, 2026):** v3 plus one line after `main_ingredients`, because "spaghetti" read as a meal on the List:

```
Name every ingredient the way a grocery store sells it, never by a dish name: "spaghetti pasta", not "spaghetti".
```

Since Dec 17, 2026, Generate sends this prompt with the model's thinking step turned off and the reply locked to the meal JSON shape (structured outputs). The prompt text is unchanged.

- **v5 (Phase 5 C10, Dec 18, 2026):** v4 plus the meals already on Cook, with "make every new idea a clearly different dish"; Kitchen items those meals use are left out of "Items I have".
- **v6 (PR 6 C14, Dec 18, 2026; not yet run live):** Just me is word for word v5. Family adds "me and 4 kids, ages 5 to 15, kid-friendly", replaces the cuisine line with everyday American only (spaghetti and tacos count, seafood rarely), and uses the Healthy or No preference rule above. No preference also swaps the complete-meal line for "a real meal, not just a side dish or a snack". To check live (DESIGN.md, Tests that matter): Generate a Dinner set in Just me, Family Healthy and Family No preference, and judge them.

## Ingredients prompt

- **v1 (Phase 4, Dec 17, 2026; not run in the Console first, tested live by John):** one call per picked meal, using the exact ingredient names Generate returned. Thinking off, reply locked to the ingredients JSON shape, units limited to a fixed list. Text in `worker.js`, `ingredientsPrompt()`.

```
List the ingredients for 1 serving of this meal, with amounts.
Meal: {name}. {description}
Use exactly these ingredient names, each once: {items used and items missing, separated by "; "}.
quantity: the amount for 1 serving, as a number. Use 0 only for "to taste".
unit: one of lb, oz, cup, tbsp, tsp, clove, can, slice, bunch, head, package, pinch, or "" for whole items you count (2 eggs is quantity 2, unit "").
staple: true for spices, dried herbs, salt, pepper, cooking oils, vinegars and condiments that last a long time. Otherwise false.
Return JSON only: {"ingredients": [{"name": "", "quantity": 0, "unit": "", "staple": false}]}.
```

## Findings

- Food moved into unlabeled containers (flour, sugar in canisters) is not identifiable from a photo. The model correctly reports it under `could_not_identify`. Those items get added by hand on the confirm screen.
- Clear labels (cans, boxes) get high confidence, 0.85 to 0.95.
- The scan is a draft. Nothing counts as on hand until John confirms it.

## Not tested in Phase 0 (closed by John's decision)

These planned checks were not run. They are recorded here so they are not forgotten:

- Missed-item counts per photo (only described, not counted).
- Meal prompt v2 scored per meal type (would-cook counts, dislikes check). John accepted v2 on review.
- Accuracy on photos shrunk to 1,568 px, the size the app will send.
- Fridge_01 and Pantry_01 re-run on prompt v3.
- The full set of about 10 photos (4 were run).

## Regression set

Keep the Phase 0 photos and answer keys. Re-run them before any prompt change or model switch goes live, and compare against this file.
