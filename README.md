# Grocery app

A personal iPhone web app: fridge and pantry photos, then meal ideas, then a shopping list to add to Walmart by hand. The design is in [docs/DESIGN.md](docs/DESIGN.md). The AI test results are in [docs/phase0-results.md](docs/phase0-results.md).

## Status: Phase 1 (clickable shell)

Five screens with fake data. No backend, no AI calls, no passcode, nothing saved. Reloading resets everything. Photos you pick stay on the phone.

| File | What it is |
| --- | --- |
| `public/index.html` | The page and its styles |
| `public/app.js` | Screens, fake data, and the `api` object that Phase 2 connects to the Worker |
| `public/manifest.webmanifest`, `public/icon-180.png` | Home Screen name and icon |
| `wrangler.jsonc` | Cloudflare config: serves the `public` folder |

## Run it on your PC

From the repo folder:

```
npx wrangler dev
```

Then open http://localhost:8787. Any static file server pointed at `public` also works, for example VS Code's Live Server.

## Deploy to Cloudflare

Option A, from GitHub (no local tools): connect this repository with Cloudflare's [GitHub integration](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/) so each push deploys. Cloudflare's docs don't say whether private repositories work; if they don't, use option B.

Option B, from your PC:

```
npx wrangler login
npx wrangler deploy
```

Wrangler prints the `workers.dev` address.

### Update and redeploy (PowerShell)

```
cd $HOME\Desktop\grocery-app
git pull
npx wrangler deploy
``` On your iPhone, open it in Safari, tap Share, then Add to Home Screen.

## Phase 1 tests (on the iPhone)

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
- [ ] Ideas starts blank. "Generate New Ideas" sits below the hint, then greys out with a 60-second countdown.
- [ ] Switching diet or meal type shows the last ideas for that pair, or blank, and never generates.
- [ ] Cards show 2 main ingredients and the Missing count. Pick adds the meal. Tapping the card opens all ingredients and what's missing.
- [ ] Cook: "Start a new Period" asks to confirm (No changes nothing), then lists only uncooked meals to carry over. Cancel on the second prompt also changes nothing.
- [ ] Carried-over meals' ingredients show on the List with "check", even ones marked "enough".
