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

## Findings

- Food moved into unlabeled containers (flour, sugar in canisters) is not identifiable from a photo. The model correctly reports it under `could_not_identify`. Those items get added by hand on the confirm screen.
- Clear labels (cans, boxes) get high confidence, 0.85 to 0.95.
- The scan is a draft. Nothing counts as on hand until John confirms it.

## Not tested in Phase 0 (closed by John's decision)

These planned checks were not run. They are recorded here so they are not forgotten:

- Missed-item counts per photo (only described, not counted).
- Meal prompt quality for Breakfast, Lunch and Dinner.
- Accuracy on photos shrunk to 1,568 px, the size the app will send.
- Fridge_01 and Pantry_01 re-run on prompt v3.
- The full set of about 10 photos (4 were run).

## Regression set

Keep the Phase 0 photos and answer keys. Re-run them before any prompt change or model switch goes live, and compare against this file.
