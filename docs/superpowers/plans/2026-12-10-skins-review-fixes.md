# booster-skins: code-review fixes (Critical + Important)

**Spec:** `docs/superpowers/specs/2026-12-09-skins-plugin-design.md` (binding authority).
**Origin:** whole-branch review of `feat/skins-plugin` (base `99ee570`, head `deeec25`) on 2026-12-10.
One Critical and seven Important findings; this plan fixes all of them. Minor findings are out of scope.

## Global Constraints

- Package: `packages/booster-skins`. Run tests per package from that directory: `bun test`
  (bun is at `C:/Users/Ant/.bun/bin/bun` if not on PATH). Never a bare root `bun test`.
  The suite is green at the start (208 pass / 0 fail); it must be green after every task.
  `tests/prod-build-flags.test.ts` overwrites `out/` with a production bundle; after the full
  suite, run `bun run build` once so `out/` holds a dev bundle again.
- All RU strings live in `packages/booster-skins/strings/ru.json` and are called via `LL.skins.*`.
  After editing `strings/ru.json`, run `bun run gen-strings` from the repo root
  (`C:/Users/Ant/Documents/booster/booster-plugins`), then `git checkout` the EOL-only churn it
  leaves in OTHER packages' `src/generated/messages.ts` (only booster-skins' file may change).
- No hardcoded Cyrillic in `src/**` outside `src/generated/**`, except a line carrying a trailing
  `// strings-allow-cyrillic` pragma. Test files may use the top-of-file
  `// strings-allow-cyrillic: file` pragma (existing tests do). Guard:
  `bun run C:/Users/Ant/Documents/booster/booster-injector/scripts/check-hardcoded-ru.ts`
  (known guard bug: multi-line `/* */` comments ABOVE a pragma'd line shift its line numbers; keep
  pragma'd lines away from multi-line block comments or verify with the guard).
- URLs only in `src/urls.ts`. Plain DOM; untrusted data only via `textContent` / `setAttribute` /
  `style.setProperty`; image URLs must be https.
- Money path invariants (spec §6.7): one click → at most one `createOrder` POST, never an automatic
  retry; every outcome maps to one explicit user message; a POST whose outcome is unknown tells the
  user to check orders before paying again. An SPA navigation A → B must never show A's lots on B or
  POST A's lot from B.
- "Exact name only": the item/search `market_hash_name` comes only from Steam's SSR data for the
  CURRENT page. When it cannot be resolved exactly, render nothing rather than guess.
- Steam's React market uses hashed class names; all DOM lookups stay structural (no hashed class
  names in selectors). Native-layout builders (`src/components/skins-native.ts`) must FAIL CLOSED:
  when a value we must replace cannot be located, return `null` so the caller falls back to the
  standalone block — never show Steam's template data next to our «Купить».
- Commits: Conventional Commits, lowercase subject, English, laconic, scope `skins`
  (e.g. `fix(skins): …`). End every commit message with the line
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Commit on the current branch
  `feat/skins-plugin`; never push.
- Real Steam markup captured over CDP on 2026-12-10 lives in
  `C:/Users/Ant/Documents/booster/booster-plugins/.superpowers/sdd/captures/`:
  `search-rows-730.json` (two real search result rows), `doppler-card.json` (a real knife listing
  card with rows «Номер в каталоге: 420», «Шаблон раскраски: 9», «Степень износа: 0,035318483»),
  `commodity-sell-block.json`. Use them (trimmed) for new test fixtures in
  `tests/fixtures/steam-market.ts`; existing fixtures there are also verbatim captures.

## Review Focus

- No path where page B shows or sells page A's item (SSR staleness, URL changes, late outcomes).
- Native cards/blocks never display Steam's template values (price, image, attributes) as ours.
- The double-POST window stays closed across same-item URL changes.

---

### Task 1: Trust local SSR only for the page it was rendered for (Critical #1 + Important #4)

**Files:** `src/lib/ssr-map.ts`, `tests/ssr-map.test.ts` (and `src/pages/search.ts` only if needed).

**Problem.** `createSsrMapService` reads `window.SSR` / `#valve-ssr-data` for ANY current href. After
an SPA navigation those still describe the hard-loaded page. `chooseCandidate` (ssr-map.ts ~line 223)
then falls back to `candidates[0]` when nothing matches the current path, so a fresh item mount for
item B resolves item A's `marketHashName` (reproduced: state holds A with bucket `G111`, location
`/market/listings/730/G222` → returns A; same for a Dota name slug). Item B then shows and sells A's
lots. On the search page the stale map is non-empty, so `search.ts` (~line 327) never refreshes and
page Y's rows get no badges.

**Required behaviour.**
1. Record which document URL the local SSR belongs to: the URL of the hard-loaded document. Prefer
   `performance.getEntriesByType('navigation')[0]?.name` when available (it stays the original URL
   even if `history.pushState` ran before the plugin was injected), else `location.href` at service
   creation. Make it injectable via `SsrMapDeps` for tests (e.g. `documentHref?: () => string`).
2. In `load()`, use `readFromSsr()` / `readFromDocument()` only when the requested key matches that
   document URL (compare origin + pathname + search; ignore the hash). For any other key, go straight
   to `readFromFetch(key)` (when fetch is allowed, as today). The existing `refresh()` /
   `preferFetch` behaviour stays.
3. `chooseCandidate`: when the path yields a bucket id or a name and no candidate matches it, return
   `null` (no `candidates[0]` fallback). Keep the fallback only when the path gives no usable
   identifier at all — if no such case is meaningful, remove the fallback entirely.
4. Keep the 30 s cache keyed by href.

**Tests (against the REAL `createSsrMapService`, not a stub):**
- Local SSR holds item A (bucket `G111`); documentHref = A's URL; current href = `/market/listings/730/G222`
  with a fetch stub returning HTML for B → `itemDescription` returns B, the fetch was called with
  B's href, and `window.SSR` was not used for B.
- Same with no fetch available → `itemDescription` returns `null` (never A).
- Dota name-slug variant of the above.
- Current href == documentHref → local SSR used, no fetch.
- `chooseCandidate` / `extractItemDescription`: path bucket/name with no match → `null`.
- Search: documentHref = search X, current = search Y → `searchNames()` comes from the fetched Y
  HTML, not X's local SSR.
Existing item-page/search-page tests use a stubbed SSR service and must keep passing.

---

### Task 2: Re-run the item page only when the item changes (Important #1)

**Files:** `src/pages/item.ts`, `tests/item-page.test.ts`.

**Problem.** The `onUrlChange` handler (item.ts ~line 717) compares the full href. Any query/hash
change on the same item (Steam listing pagination, sort, filters) aborts the run, clears `buying` /
`busyItemId`, removes the block, refreshes SSR and refetches — and during an in-flight POST it lets
the user click «Купить» again for the same lot (second POST). Spec §6.6.7: re-run only when the item
changed.

**Required behaviour.** Derive an item identity from the URL: appid + the decoded item path segment
(the `([^/?#]+)` group of `ITEM_PATH_RE`, passed through `decodeURIComponent` with a safe fallback).
In the handler: ignore the event when the identity equals the current run's identity (still update
`currentUrl` so later comparisons use the latest href); re-run exactly as today when it differs.
Leaving the item page stays `sb.pages`' job.

**Tests:**
- Same item, `?page=2` / `#x` change → no new `getLots`/`getSummary` calls, block stays, no SSR refresh.
- Same item change during an in-flight POST (gate the POST) → a second «Купить» click still toasts
  `order_pending` and only one POST is made.
- Different item → re-run as before (an existing A → B test already covers this; keep it green).
- Encoded vs decoded spelling of the same item (`AK-47%20%7C…` vs `AK-47 | …`) counts as the same item.

---

### Task 3: Locale-robust badge price parsing on the search page (Important #2)

**Files:** `src/pages/search.ts`, `tests/search-page.test.ts`, `tests/fixtures/steam-market.ts`.

**Problem.** `PRICE_PREFIX_RE` (`^От\s`, written as `\u041e\u0442` escapes) and the `₽` check make
the hide rule work only for a Russian UI with the `₽` sign. Steam also prints rubles as `руб.`
(see `commodity-sell-block.json`: «835,78 руб.»). With `руб.` or an English UI the parsed rub is
`null`, so the badge always shows even when our price is higher; in a non-RU UI `findPriceElement`
returns `null` and the badge falls back to the row's first `<div>` and is not pinned right.

**Required behaviour.**
1. Find the row's price element structurally, independent of the UI language: within the row, the
   innermost element whose own text contains a digit AND a currency marker (any of `₽`, `руб.`,
   `pуб.` — the latter with a Latin `p`, as Steam sometimes prints — or any other common currency
   symbol/code such as `$`, `€`, `£`, `¥`, `USD`, `EUR`, …). The real row in `search-rows-730.json`
   has «От 62,94&nbsp;₽» in a span inside a dedicated price container; the badge must keep its
   current placement (inside that price container, pinned right). Do not use a hashed class name.
2. `parseSteamPrice` returns `rub` for both `₽` and `руб.`/`pуб.` (strip any leading localized "from"
   word generically — e.g. leading non-digit text — rather than matching only `От`). Non-ruble
   currencies → `rub: null` (badge always shown, unchanged rule).
3. Remove the `\u041e\u0442` escape trick; if a Cyrillic literal is still needed it must carry the
   `// strings-allow-cyrillic` pragma (mind the guard's line-shift bug).

**Tests:** add a fixture built from the real row in `search-rows-730.json`; cover `₽`, `руб.`,
`pуб.`, an English-UI row («Starting at: $1.23» or «From $1.23»), hide when ours is higher (rub),
show when ours is lower/equal, always show for USD, badge placed inside the price container.

---

### Task 4: Native cards fail closed and show the lot's own data (Important #3)

**Files:** `src/components/skins-native.ts`, `tests/skins-native.test.ts`,
`tests/fixtures/steam-market.ts`, `strings/ru.json` (+ generated).

**Problems.**
- Price: if `button.previousElementSibling` is not a `SPAN`, the card keeps Steam's template price
  and `fillCard` still returns `true`.
- Image: when `lot.img` is null/non-https the clone keeps the template listing's per-listing render.
- Attribute rows: every all-digit value is treated as "pattern". Real Doppler cards
  (`doppler-card.json`) show «Номер в каталоге: 420» (= paintindex) ABOVE «Шаблон раскраски: 9»
  (= paintseed) and «Степень износа: …» (= float); today the catalogue row gets our paintseed.
- Phase / paintindex are never shown on native cards (spec §2: each lot exposes them); a Doppler
  phase drives a large price difference.

**Required behaviour.**
1. `fillCard` returns `false` (→ `buildListingCards` returns `null` → standalone fallback) when the
   price element next to the buy button cannot be found.
2. When our lot has no usable https image, do not keep Steam's image: set `--bg-image` to `none`
   (or remove the image element's background) so no foreign render is shown.
3. Classify attribute rows structurally by position relative to the float row: the float row is the
   one whose value matches the float pattern; the pattern (paintseed) row is the integer row
   immediately BEFORE the float row; the catalogue (paintindex) row is the integer row immediately
   before the pattern row. Fill each with our `float` / `paintseed` / `paintindex` when we have a
   value, else remove that row. Remove every other row (name tags, charms, unknown).
   When the template has no float row, remove all integer rows (do not guess).
4. Phase: when `lot.phase` is non-empty, add one attribute row by cloning an existing attribute row
   (or, if the template has none, a minimal row in the attribute container) with label
   `LL.skins.phase_label()` and value `lot.phase` (textContent). New string key in
   `strings/ru.json`: `"phase_label": "Фаза"`. Insert it after the float row (or last).
   If the card has no attribute container at all, skip the phase row (do not fail).
5. Update the existing test that asserts the Steam image is kept for a non-https lot image
   (`skins-native.test.ts`, "keeps the Steam image…") to the new behaviour.

**Tests:** add a fixture from `doppler-card.json`; cover: catalogue/pattern/float rows filled with
paintindex/paintseed/float; missing paintindex removes only the catalogue row; phase row present
with the label; a card without a price span → `buildListingCards` returns `null`; null/http image →
no Steam image left on the clone; numeric name-tag row removed.

---

### Task 5: Resolve availability lazily on the first market page (Important #5)

**Files:** `src/install.ts`, `tests/install.test.ts` (and the page modules only if their deps type
must change).

**Problem.** The web installer runs on every steamcommunity.com page (pattern matches the whole site)
and calls `getPaymentId` + `getServiceItem` before registering pages: two backend requests on every
profile/workshop/friends page load, and the backend learns every page the user visits.

**Required behaviour.** Register the item/search pages immediately; resolve `paymentId` and `itemId`
lazily the first time any of those pages mounts, through one memoized promise shared by both pages
(concurrent mounts share one in-flight resolution). A failed/empty resolution makes that mount render
nothing (as today). Retry policy: a null/failed resolution is NOT memoized forever — the next mount
may try again, but no more often than once per 60 s (inject a clock for tests).
Teardown semantics stay as today. No backend request happens on a page where no skins page mounts.

**Tests:** installing on a non-market URL makes zero API calls; first item mount triggers exactly one
`getPaymentId` + one `getServiceItem`; a second mount (search) reuses them; a failed resolution is
retried only after the floor; existing install tests stay green (update them where they asserted the
eager calls).

---

### Task 6: Map HTTP failures to clear, localized messages (Important #6)

**Files:** `src/lib/api.ts`, `src/pages/item.ts`, `strings/ru.json` (+ generated),
`tests/api.test.ts`, `tests/item-page.test.ts`.

**Problem.** Without a backend `message` the toast reads `HTTP 422` / `HTTP 502` (api.ts ~lines
247-272; item.ts `applyOutcome` http branch). Spec §6.7.10 wants a generic error then. A 5xx/504
after `createOrder` leaves the order state unknown like a timeout, but the user gets no "check orders"
warning.

**Required behaviour.** In the item page outcome mapping:
- status 429 → `rate_limited` (unchanged);
- status ≥ 500 → the same copy as a transport timeout (`LL.skins.timeout()`), because the order
  may exist;
- any other status: the backend message when the response carried one, else a new generic string
  `"order_failed": "Не удалось создать заказ. Попробуйте позже"`.
To distinguish "backend sent a message" from the synthetic `HTTP nnn`, make the API outcome carry the
backend message explicitly (e.g. `message: string | null`, or a separate flag) — do not string-match
`HTTP `. Keep the type change minimal and update all producers/consumers and tests.

**Tests:** 422 with message → message shown; 422 without → `order_failed`; 502/504 → timeout copy;
429 → rate_limited; exactly one POST in every case.

---

### Task 7: Buy-flow tests through the native layout (Important #7)

**Files:** `tests/item-page.test.ts` (test-only task; production code changes only if a test exposes
a real bug — then fix it minimally and say so in the report).

**Problem.** Most buy-flow tests drive the legacy fallback block; the native layout (the primary
path) has only four tests.

**Required tests (using the fixtures in `tests/fixtures/steam-market.ts`):**
- grid: `price_changed` updates that card's price text and the heading-free card shows the new price;
- grid: `item_unavailable` removes that card; removing the last card removes our root;
- orders block: `price_changed` re-renders the depth table / heading min price; `item_unavailable` of
  the cheapest lot makes «Купить» target the next cheapest;
- grid: the busy state disables only the clicked card's button during the POST and re-enables after;
- grid: A → B navigation (via the `onUrlChange` stub) replaces A's cards with B's and a late A outcome
  does not touch B's cards;
- a template card without a price element → standalone fallback block is rendered (depends on Task 4).
