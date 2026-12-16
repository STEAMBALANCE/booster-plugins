# booster-skins feedback round 2: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:**
- No badges on priceless links: Steam's search suggestions.
- An immediate skeleton.
- 3D on commodity pages.
- "Цена ниже" pills on the market home.
- An "only SteamBooster" checkbox on search.

**Architecture:**
- Everything stays inside `packages/booster-skins`.
- The search page module gains a row eligibility rule, per-name request throttling and the only-ours filter.
- A new home page module draws the pills.
- The orders block gains the existing 3D button.

**Tech stack:** TypeScript, bun:test + happy-dom, typesafe-i18n strings (`strings/ru.json` → `bun run gen-strings` at the repo root).

**Spec:** `docs/superpowers/specs/2026-12-11-skins-feedback-round2-design.md`

## Global Constraints

- Plain DOM only (`textContent`). The only `innerHTML` allowed is the static logo SVG.
- Non-ruble Steam prices keep showing the badge. Item pages keep showing pricier lots.
- Do not touch the payment flow.
- Do not commit: the user commits.
- Bump `packages/booster-skins/package.json` to 0.1.3.

## Review Focus

- The suggestion dropdown opened over a decorated results list:
  - Suggestions get no badge and are never hidden by the filter.
  - Result rows keep their badges.
- Filter on and every loaded row hidden: Steam must keep loading. The page must not look empty and frozen.
- Filter toggled off: every hidden row comes back immediately, with no request.
- A summary request fails: the skeleton stays until the retry after the floor, and goes away if the retry also fails. No pill spins forever.
- React re-renders the sort bar or the game tiles: the checkbox and the pills come back, never twice.

---

### Task 1: Row eligibility (bug 2)

**Files:**
- Modify: `src/pages/search.ts` (`collectRows`)
- Test: `tests/search-page.test.ts`

**Rule:** a link is a row only if both hold:
- it neither has nor sits inside `[role="option"]` / `[role="listbox"]`;
- `findPriceElement(row)` is non-null.

**Steps:**
- [ ] Write tests:
  - 'a search suggestion (role=option, no price) gets no badge';
  - 'a row without a visible Steam price gets no badge'.
- [ ] Run them and see them fail.
- [ ] Implement the rule.
- [ ] Run the full suite and see it pass.

### Task 2: Immediate skeleton, per-name floor

**Files:**
- Modify: `src/pages/search.ts`
- Test: `tests/search-page.test.ts`

**Change:**
- Replace the global `lastSummaryAt` floor with `attemptedAt: Map<cacheKey, number>`.
  - A name is requested now unless it was attempted less than `SUMMARY_FLOOR_MS` ago and is still unanswered.
  - A blocked name schedules the floor retry (`scheduleFloorRetry(earliest attempt)`).
- Every pending row gets a skeleton at the start of the pass. At the end of the pass, skeletons stay only on rows still pending with a retry scheduled.
- A URL change clears `attemptedAt`.

**Steps:**
- [ ] Update the test 'rows that arrive inside the request floor…' to expect an immediate request for new names.
- [ ] Add these tests:
  - 'a failed batch is not re-requested inside the floor, keeps its skeleton, and retries after';
  - 'new rows arriving inside the floor show a skeleton at once'.
- [ ] Implement the change.
- [ ] Run the suite and see it pass.

### Task 3: "Скины от SteamBooster" checkbox

**Files:**
- Create: `src/components/only-ours-toggle.ts`
- Modify: `src/pages/search.ts`, `src/components/skins-badge.css`, `strings/ru.json` (`only_ours_label: "Скины от SteamBooster"`)
- Test: `tests/search-page.test.ts`

**Interfaces:**
- `buildOnlyOursToggle(template: HTMLElement | null, checked: boolean, onChange: (checked: boolean) => void): HTMLElement`.
  - Clones Steam's `[role="checkbox"]` when one exists, else builds its own.
  - Root has id `booster-skins-only-ours`; `aria-checked` and `data-state` reflect the state.
- `SearchPageDeps.storage?: Pick<Storage, 'getItem' | 'setItem'>`; defaults to `localStorage`, key `sb-skins-only-ours`, value `'1'` / `'0'`.

**Behaviour, `/market/search` only:**
- Where the checkbox goes:
  - The sort combobox is the first `div[role="combobox"]` inside the nearest ancestor of the first result row that contains one.
  - The toggle is prepended to `combobox.parentElement`, and re-inserted on each pass if missing.
- When the toggle is on, each eligible row gets `data-sb-skins-hidden` (CSS `display:none !important`) if one of these holds:
  - its name is unresolved;
  - its summary is answered with no badge (no lots, or the badge is hidden as pricier).
- Pending rows stay visible.
- Turning the toggle off removes every `data-sb-skins-hidden`.
- Teardown removes the toggle and the attributes.

**Steps:**
- [ ] Write tests:
  - 'only-ours hides answered rows without our offer, keeps badged and pending rows';
  - 'unchecking restores every row without a request';
  - 'the toggle state persists via storage';
  - 'suggestions are never hidden';
  - 'teardown removes the toggle and unhides rows'.
- [ ] Implement.
- [ ] Run the suite and see it pass.

### Task 4: 3D on the orders block

**Files:**
- Modify: `src/components/skins-native.ts` (`OrdersBlockOptions` gains `canInspect3d?` and `onInspect3d?`, the same as `ListingCardsOptions`), `src/pages/item.ts` (pass `...inspect3dOptions(target)`)
- Test: `tests/skins-native.test.ts`

**Behaviour:** the button goes right after our Buy button, for the cheapest lot, only when `canInspect3d(cheapest)` is true.

**Steps:**
- [ ] Write tests:
  - 'orders block shows a 3D button for an inspectable cheapest lot and calls onInspect3d with it';
  - 'no 3D button when the lot cannot be inspected'.
- [ ] Implement.
- [ ] Run the suite and see it pass.

### Task 5: "Цена ниже" pills on the market home

**Files:**
- Create: `src/pages/home.ts` (`mountHomePills(page: PageContext, deps?: { watchDom? }): Promise<() => void>`), `src/components/home-pill.css`
- Modify: `src/install.ts` (register `skins-home` for `/market` and `/market/`, gated on availability), `strings/ru.json` (`home_pill: "Цена ниже"`, `home_pill_title: "Скины этой игры в SteamBooster дешевле"`)
- Test: `tests/home-page.test.ts`, `tests/install.test.ts`

**Behaviour:**
- Tiles are `a[href]` whose URL path is `/market/search` with `appid` 730 or 570, and which contain an `img`.
- The pill is a `span.booster-skins-home-pill` appended inside the tile `<a>`, positioned absolutely under the tile, with `pointer-events: none`. It holds the logo, `·` and the label.
- The tiles' row container gets the class `booster-skins-home-tiles` (padding-bottom for the pill).
- Pills are idempotent and re-added by the DOM watcher. Teardown removes the pills, the class and the style.

**Steps:**
- [ ] Write tests:
  - 'adds one pill under the CS2 and Dota 2 tiles only';
  - 'idempotent across watcher passes';
  - 'teardown removes pills';
  - install: 'home page is registered for /market and /market/'.
- [ ] Implement.
- [ ] Run the suite and see it pass.

### Task 6: Verify and build

- [ ] Run `bun test` in `packages/booster-skins`: all pass. Run `tsc` (`./node_modules/.bin/tsc.exe --noEmit -p .`): only the 3 pre-existing TS7016 errors.
- [ ] Bump the version to 0.1.3. Run `bun run build`. Check live in the Steam client through the dev injector:
  - the suggestions dropdown;
  - the pills;
  - the checkbox;
  - 3D on a sticker page.
