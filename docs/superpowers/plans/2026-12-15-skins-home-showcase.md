# Skins home showcase («Скины от SteamBooster» on the market home) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On `steamcommunity.com/market/` show a block that looks exactly like Steam's per-game trending block, filled with up to 12 popular CS2 / Dota 2 items that have SteamBooster lots (6 + 6, alternating), with a «Показать все предметы от SteamBooster» link that opens the CS2 search with the «only SteamBooster» checkbox on.

**Architecture:** Three focused units in `packages/booster-skins`: a Steam fetcher for the popular-sorted search (`/market/actions?q=Search`), a pure-ish selector that scans up to 3 pages per game against our `getSummary`, interleaves and caches the result, and a DOM page-mod that deep-clones Steam's own game section as the visual template and fills it. Wired into `install.ts` as a new `sb.pages` registration on the market home.

**Tech Stack:** TypeScript, plain DOM, bun test + happy-dom, typesafe-i18n strings (`bun run gen-strings`).

**Spec:** `docs/superpowers/specs/2026-12-15-skins-home-block-design.md`

## Global Constraints

- Package: `packages/booster-skins`; run tests per package: `bun --cwd packages/booster-skins test`.
- No Cyrillic literals in `src/` outside `src/generated/*` (strings via `strings/ru.json` + `bun run gen-strings` from repo root). Tests that contain Cyrillic start with `// strings-allow-cyrillic: file — <reason>`.
- No hardcoded URLs outside `src/urls.ts`; add every new URL constant there.
- Steam markup is found structurally, never by localized text. Any shape mismatch → no block, never a broken page or a thrown error.
- Exactly: 6 per game, 12 total, 4 per pager page, ≤3 Steam pages (start 0/30/60) per game, block hidden when < 4 items, cache TTL 10 min, order starts with CS2.
- localStorage key of the search checkbox: `sb-skins-only-ours`, value `'1'`.
- Commits: conventional, lowercase, English, scope `skins` (e.g. `feat(skins): …`).

## Review Focus

1. Our block's cards are `a[href*="/market/listings/"]` on the market home, where `search.ts` also decorates rows → they must never get a search badge (test in Task 4).
2. React re-renders the home and drops/moves our foreign node → the block must come back (observer re-insert, test in Task 3), and must not be inserted twice.
3. The scan's `getSummary` fails (backend 429/down) → show what was found, do not cache the partial result (test in Task 2).
4. Steam's search action answers non-JSON / `eResult != 1` / redirect (logged out region, outage) → that game contributes nothing, nothing throws (test in Task 1).
5. Our own cloned block contains `…/market/search?appid=…` links → template discovery and the existing «Цена ниже» tile finder must ignore it (test in Task 3).

---

### Task 1: Steam popular-search fetcher

**Files:**
- Modify: `packages/booster-skins/src/urls.ts` (add constants)
- Create: `packages/booster-skins/src/lib/steam-search.ts`
- Test: `packages/booster-skins/tests/steam-search.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // urls.ts
  export const MARKET_ACTIONS_PATH = '/market/actions';
  export const ECON_IMAGE_BASE = 'https://community.steamstatic.com/economy/image/';
  // steam-search.ts
  export interface PopularRow {
    appid: AppId; hashName: string; bucketGroupId: string | null;
    marketName: string; type: string; nameColor: string | null;
    iconUrl: string; appName: string; appIcon: string | null;
  }
  export const POPULAR_PAGE_SIZE = 30;
  export function parseSearchAction(body: unknown, appid: AppId): PopularRow[] | null;
  export function fetchPopularPage(appid: AppId, start: number, fetchImpl?: typeof fetch): Promise<PopularRow[] | null>;
  export function rowHref(row: PopularRow): string;   // `${COMMUNITY_ORIGIN}/market/listings/<appid>/<bucket ?? encodeURIComponent(hashName)>`
  export function rowImage(row: PopularRow): string;  // ECON_IMAGE_BASE + iconUrl
  ```

- [ ] **Step 1: Capture fixtures.** Save live answers:
  `curl -s -A "Mozilla/5.0" -H "Cookie: Steam_Language=russian" -H "x-valve-request-type: queryAction" "https://steamcommunity.com/market/actions?q=Search&qp=%5B%7B%22appid%22%3A730%2C%22filters%22%3A%7B%7D%2C%22accessoryFilters%22%3A%7B%7D%2C%22start%22%3A0%7D%5D" -o raw-730.json`
  (and `%3A570` → `raw-570.json`), outside the repo. Trim to 3 CS2 results (at least one weapon with a `G…` bucket id and one case) → `tests/fixtures/steam-search-action-730.json`; 2 Dota results (empty `market_bucket_group_id`) → `tests/fixtures/steam-search-action-570.json`. Keep the `{data:{eResult,start,total_count,results}}` envelope.

- [ ] **Step 2: Write failing tests** in `tests/steam-search.test.ts`:
  - `parseSearchAction maps a CS2 result`: from the 730 fixture, `rows[0]` has `hashName === strHash`, `bucketGroupId` starting with `G`, `marketName`, `type`, `nameColor` (6 hex, no `#`), `iconUrl`, `appName === 'Counter-Strike 2'`, `appIcon` an https URL; `rows.length === 3`.
  - `parseSearchAction keys Dota rows by name`: 570 fixture → `bucketGroupId === null`; `rowHref(row)` ends with `/market/listings/570/` + `encodeURIComponent(row.hashName)`.
  - `rowHref uses the bucket id for CS2` and `rowImage` = `ECON_IMAGE_BASE + iconUrl`.
  - `parseSearchAction rejects bad shapes`: `null`, `{}`, `{data:{eResult:2,results:[]}}` → `null`; a result without `strHash`/`market_hash_name` is skipped; a result whose `asset_description.appid` ≠ the asked appid is skipped.
  - `fetchPopularPage sends Steam's query action`: fake `fetchImpl` records the URL and init; assert pathname `/market/actions`, `q=Search`, `JSON.parse(qp)` deep-equals `[{appid:730,filters:{},accessoryFilters:{},start:30}]`, header `x-valve-request-type: queryAction`, `redirect: 'manual'`.
  - `fetchPopularPage returns null on failure`: fetch rejects / `ok:false` / `type:'opaqueredirect'` / body not JSON → `null`, never throws.

- [ ] **Step 3: Run** `bun --cwd packages/booster-skins test tests/steam-search.test.ts` → FAIL (module not found).

- [ ] **Step 4: Implement** `src/lib/steam-search.ts` and the two `urls.ts` constants. URL is built as `new URL(MARKET_ACTIONS_PATH, COMMUNITY_ORIGIN)` (same-origin on the page); `fetchImpl` defaults to global `fetch`. `hashName` = `strHash ?? asset_description.market_hash_name`; `marketName` falls back to `hashName`.

- [ ] **Step 5: Run** the test file → PASS; run whole package → all green.

- [ ] **Step 6: Commit** `feat(skins): fetch steam's popular market search pages`

---

### Task 2: Showcase selection and cache

**Files:**
- Create: `packages/booster-skins/src/lib/showcase.ts`
- Test: `packages/booster-skins/tests/showcase.test.ts`

**Interfaces:**
- Consumes: `PopularRow`, `fetchPopularPage`, `rowHref`, `rowImage` (Task 1); `SkinsApi['getSummary']`; `expandGroupNames` (`lib/variants.ts`); `aggregateSummary` (`pages/search.ts`).
- Produces:
  ```ts
  export interface ShowcaseItem extends PopularRow { href: string; image: string; minPriceRub: number; count: number }
  export const SHOWCASE_PER_GAME = 6, SHOWCASE_TOTAL = 12, SHOWCASE_MAX_PAGES = 3, SHOWCASE_TTL_MS = 10 * 60_000;
  export const SHOWCASE_KEY = 'sb-skins-home-showcase';
  export function interleave<T>(cs: readonly T[], dota: readonly T[]): T[];
  export interface ShowcaseDeps {
    getSummary: SkinsApi['getSummary'];
    paymentId: string;
    apps: ReadonlySet<AppId>;                       // games on sale
    fetchPage?: (appid: AppId, start: number) => Promise<PopularRow[] | null>;
    storage?: Pick<Storage, 'getItem' | 'setItem'> | null;  // default localStorage
    now?: () => number;
  }
  export function loadShowcase(deps: ShowcaseDeps): Promise<ShowcaseItem[]>;
  ```

- [ ] **Step 1: Write failing tests** (`tests/showcase.test.ts`, fakes for `fetchPage`/`getSummary`, in-memory storage):
  - `interleave alternates starting with CS2`: `interleave([c1..c6],[d1..d6])` → `[c1,d1,c2,d2,…,c6,d6]`.
  - `interleave fills a short game from the other`: 8 CS + 3 Dota → 11 items `[c1,d1,c2,d2,c3,d3,c4,c5,c6,c7,c8]`; 0 Dota → first 12 CS; never more than 12.
  - `a row is ours when any of its group names has lots`: one CS2 row whose `expandGroupNames` include a name present in the summary → item with that `minPriceRub`/`count` (aggregated), `href === rowHref(row)`, `image === rowImage(row)`.
  - `scans until 6 per game`: page 0 yields 6 hits → `fetchPage` called once for that game; page 0 yields 2, page 1 yields 1, page 2 yields 1 → three calls (starts 0, 30, 60), never a 4th.
  - `extras of a scanned page fill the other game`: CS2 page 0 has 9 hits (one `fetchPage` call), Dota has 3 hits after 3 pages → 12 items: `[c1,d1,c2,d2,c3,d3,c4,c5,c6,c7,c8,c9]`; no extra CS2 page is fetched for the shortfall.
  - `only games on sale are scanned`: `apps = {730}` → no `fetchPage(570, …)`.
  - `cache hit skips the network`: second call within 10 min with same paymentId → zero fetchPage/getSummary calls, same items; after `now` +10 min or another paymentId → refetch.
  - `an empty complete result is cached`.
  - `a failed summary or Steam page is not cached`: `getSummary` → `null` on CS2 page 1 → result keeps page-0 hits, storage unchanged; `fetchPage` → `null` same.
  - `storage errors are ignored` (getItem/setItem throw, malformed JSON) → still returns items.

- [ ] **Step 2: Run** `bun --cwd packages/booster-skins test tests/showcase.test.ts` → FAIL.

- [ ] **Step 3: Implement** `loadShowcase`. Per game (in parallel across games, pages sequential within a game): for `start` of `0, 30, 60` while hits `< SHOWCASE_PER_GAME`: fetch page; one `getSummary(appid, allNamesOfPage, paymentId)` per page (names = union of `expandGroupNames(appid, row.hashName)`); a row is a hit when `aggregateSummary(names.map(n => summary[n] ?? null))` is non-null; keep all hits of scanned pages, in page order. Stop a game on the first `null` (page or summary) and mark the run incomplete. Result = `interleave(csHits, dotaHits)` where each list is capped so the total follows the fill rule (6 each, shortfall from the other's extras). Cache `{at, paymentId, items}` only when complete.

- [ ] **Step 4: Run** test file → PASS; whole package → green.

- [ ] **Step 5: Commit** `feat(skins): pick popular steambooster items for the home showcase`

---

### Task 3: Showcase block on the market home (DOM)

**Files:**
- Modify: `packages/booster-skins/strings/ru.json` (+ regenerate `src/generated/messages.ts`)
- Create: `packages/booster-skins/src/pages/home-showcase.ts`
- Create: `packages/booster-skins/tests/fixtures/market-home-section.html`
- Test: `packages/booster-skins/tests/home-showcase.test.ts`
- Modify: `packages/booster-skins/src/pages/home.ts` (`findGameTiles` skips links inside the showcase)

**Interfaces:**
- Consumes: `ShowcaseItem` (Task 2); `SB_SKINS_LOGO_SVG`; `formatRub`; `canTouch`/`waitForHydration`; `COMMUNITY_ORIGIN`.
- Produces:
  ```ts
  export const SHOWCASE_ID = 'booster-skins-showcase';
  export const SHOWCASE_ATTR = 'data-sb-skins-showcase';   // on the block root
  export const ONLY_OURS_STORAGE_KEY = 'sb-skins-only-ours'; // re-used by search.ts (Task 4)
  export function findGameSection(root?: ParentNode): HTMLElement | null;
  export interface ShowcaseView { items: ShowcaseItem[]; allUrl: string }
  /** Links point at `${COMMUNITY_ORIGIN}/market/search?appid=730` while loading,
   *  then at `view.allUrl`. */
  export interface HomeShowcaseDeps {
    view: Promise<ShowcaseView | null>;        // null = service unavailable
    storage?: Pick<Storage, 'setItem'> | null; // default localStorage
    watchDom?: (cb: () => void) => () => void;
    hydrationTimeoutMs?: number;
  }
  export function mountHomeShowcase(page: PageContext, deps: HomeShowcaseDeps): Promise<() => void>;
  ```
- Strings (`skins` namespace): `showcase_title: "Скины от SteamBooster"`, `showcase_all: "Показать все предметы от SteamBooster"`, `showcase_on_sale: "В продаже: {count:number} шт."`, `showcase_from: "От {price:string} ₽"`, `showcase_loading: "Загружаем скины SteamBooster…"`.

- [ ] **Step 1: Fixture.** From a live `curl -s -A "Mozilla/5.0" -H "Cookie: Steam_Language=russian" https://steamcommunity.com/market/` take one whole game section (the ancestor of `a.…[href="https://steamcommunity.com/market/search?appid=730"]` up to and including its pager `<button>`s, with the `page_bg_raw` and `library_600x900` images) with 2 cards, plus a preceding watchlist-like `<div>` and a following second section (appid 570). Save as `tests/fixtures/market-home-section.html`.

- [ ] **Step 2: Strings.** Add the 5 keys above to `strings/ru.json`; run `bun run gen-strings` in `booster-plugins/`; `git diff --stat` shows `src/generated/messages.ts` changed.

- [ ] **Step 3: Write failing tests** (`tests/home-showcase.test.ts`, happy-dom like `tests/home-page.test.ts`, `watchDom` seam, 12 fake `ShowcaseItem`s):
  - `findGameSection returns the outermost single-game section`: result contains exactly one `…search?appid=` header pair, ≥1 listing card, 2 buttons; it is the 730 section, not the 570 one; links inside `[data-sb-skins-showcase]` are ignored.
  - `skeleton first`: with a never-resolving `view`, a block `#booster-skins-showcase` is inserted immediately before the 730 section, its grid holds 4 `.booster-skins-showcase-skeleton` and no listing card, `aria-busy="true"`.
  - `renders 4 cards of page 1`: after `view` resolves with 12 items → 4 `a[href*="/market/listings/"]` in the block grid, in item order; card 0: `href === items[0].href`, the `--item-color` element has `#<nameColor>`, the five top-level spans read `type`, `marketName`, `appName`, `LL.skins.showcase_on_sale({count})`, `LL.skins.showcase_from({price: formatRub(min)})`; `--bg-image` contains `items[0].image`; card `img` src is `appIcon`.
  - `header is ours`: the block has no `img[src*="page_bg_raw"]`, no `img[src*="library_600x900"]`; title link text `showcase_title`, last header link text `showcase_all`, both `href === view.allUrl` (CS2 search URL while loading); header icon replaced by our logo `svg`.
  - `pager`: prev `disabled` on page 1; clicking next shows items 4–7; on page 3 next is `disabled`; 6 items → 2 pages.
  - `fewer than 4 → no block`; `view` resolves `null` (unavailable) → no block; `view` rejects → no block.
  - `«Показать все» turns the filter on`: click on the link → `storage.setItem('sb-skins-only-ours','1')` called; default not prevented.
  - `no template → nothing`: DOM without a game section → no block, no throw; card with ≠5 top-level spans → no block.
  - `re-inserted after React drops it`: remove the block, trigger watcher → exactly one block again before the section, still on the same pager page.
  - `dispose removes block and styles`; after `page.signal` abort nothing is inserted.
  - In `tests/home-page.test.ts`: `findGameTiles ignores the showcase` — a `div[data-sb-skins-showcase]` with an `a[href=".../market/search?appid=730"]><img>` is not returned.

- [ ] **Step 4: Run** `bun --cwd packages/booster-skins test tests/home-showcase.test.ts tests/home-page.test.ts` → FAIL.

- [ ] **Step 5: Implement** `src/pages/home-showcase.ts` (+ `home.ts` skip via `link.closest('[data-sb-skins-showcase]')`):
  - `findGameSection`: for each header link (`/market/search`, only param `appid`, no `img`, not inside our block), climb ancestors while the parent still contains only this app's header links; the topmost such ancestor that contains a listing card and ≥2 `button`s is the section; first match wins.
  - Clone: `section.cloneNode(true)`; set `id`, `SHOWCASE_ATTR`; remove every `img` that is not the header icon (first `img` in the header row) and not inside a card; replace header icon with a 28×28 span holding `SB_SKINS_LOGO_SVG`; header links (title = first, all = last) get text + `href` (CS2 search, then `view.allUrl`) + `click`/`auxclick` listener writing `ONLY_OURS_STORAGE_KEY='1'` (errors swallowed).
  - Card template: first listing card of the original section, cloned once; fill per item (top-level spans = spans with no `span` ancestor inside the card; require exactly 5); `--bg-image` via `style.setProperty('--bg-image', \`url("${image}")\`)`.
  - Grid = parent of the first card; skeleton cards are `div.booster-skins-showcase-skeleton` with `grid-row: span 3; min-height: <template card height or 280>px` and a shimmer (own `<style id="booster-skins-showcase-style">`, `prefers-reduced-motion` respected).
  - Pager = last two `button`s of the clone (prev, next); `disabled` toggled; `click` → page ±1, re-render grid.
  - Lifecycle mirrors `mountHomePills`: wait for hydration of the section, then insert; debounced observer re-inserts (before the current `findGameSection()`) when the block is detached; all DOM work in try/catch → shape mismatch removes the block.

- [ ] **Step 6: Run** the two test files → PASS; whole package → green.

- [ ] **Step 7: Commit** `feat(skins): steambooster showcase block on the market home`

---

### Task 4: Wiring and search-badge exclusion

**Files:**
- Modify: `packages/booster-skins/src/install.ts` (new `skins-home-showcase` page registration + teardown)
- Modify: `packages/booster-skins/src/pages/search.ts` (use `ONLY_OURS_STORAGE_KEY`; skip rows inside `[data-sb-skins-showcase]`)
- Test: `packages/booster-skins/tests/install.test.ts`, `packages/booster-skins/tests/search-page.test.ts`

**Interfaces:**
- Consumes: `loadShowcase` (Task 2), `mountHomeShowcase`, `SHOWCASE_ATTR`, `ONLY_OURS_STORAGE_KEY` (Task 3), `availability()`/`availability.peek()` and `api` already in `install.ts`.

- [ ] **Step 1: Write failing tests:**
  - `search-page.test.ts` → `rows inside the home showcase get no badge`: market-home URL, a resolvable row inside `div[data-sb-skins-showcase]` and one outside → only the outside row is decorated.
  - `install.test.ts` → `registers the home showcase`: a page registration named `skins-home-showcase` matching `https://steamcommunity.com/market/` and not `/market/search`; with availability known-unavailable (`peek() === null`) its mount returns without touching the DOM. Follow the existing `skins-home` tests in that file for fakes.

- [ ] **Step 2: Run** both files → FAIL.

- [ ] **Step 3: Implement.**
  - `search.ts`: `const ONLY_OURS_KEY = ONLY_OURS_STORAGE_KEY` (import); in `collectRows` skip `row.closest(\`[${SHOWCASE_ATTR}]\`)`.
  - `install.ts`: register `{ name: 'skins-home-showcase', match: { url: isHomePage }, mount }` where mount returns early on `availability.peek() === null || page.signal.aborted`, else `mountHomeShowcase(page, { view })` with
    `view = availability().then(async a => { if (!a) return null; const apps = new Set(Object.keys(a.itemIds).map(Number) as AppId[]); return { items: await loadShowcase({ getSummary: api.getSummary, paymentId: a.paymentId, apps }), allUrl: \`${COMMUNITY_ORIGIN}/market/search?appid=${apps.has(730) ? 730 : 570}\` }; })`.
    Add the handle to the existing teardown list.
  - Test for the URL choice in `install.test.ts`: `«all» link goes to Dota when only Dota is on sale` (service items only for 570 → `allUrl` ends `appid=570`).

- [ ] **Step 4: Run** both files → PASS; `bun --cwd packages/booster-skins test` → all green; `bun --cwd packages/booster-skins run build` → succeeds.

- [ ] **Step 5: Commit** `feat(skins): mount the home showcase and keep search badges off it`

---

### Task 5: Live check

- [ ] **Step 1:** Build a dev bundle and load it under the native injector (see `docs/release-process.md`; the operator runs QA). On `https://steamcommunity.com/market/`, logged in, verify: block above the first game section, 3 pages × 4, CS/Dota alternating, prices «От N ₽», pager, «Показать все…» opens `/market/search?appid=730` with the green checkbox ticked; reload within 10 min → no `/market/actions` or `summary` requests (DevTools Network).
- [ ] **Step 2:** Report the result to the user with a screenshot; do not release without their go-ahead.
