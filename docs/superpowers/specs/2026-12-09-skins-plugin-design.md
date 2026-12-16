# CS2 / Dota 2 skins purchase plugin — design

- **Date:** 2026-12-09
- **Status:** Approved 2026-12-09 (operator: «Да, все ок»); implementation plan: `docs/superpowers/plans/2026-12-09-skins-plugin.md`
- **Package:** `booster-plugins/packages/booster-skins`
- **Backend contract:** operator-supplied `Скины CS2 / Dota 2 в SteamBooster — контракт для C++ клиента` (2026-12-08)
- **Prototype:** `C:\Users\ank\Downloads\SteamBooster_Market_Prototype.html` (visual reference only)

---

## 1. Intent

Sell CS2 (`appid=730`) and Dota 2 (`appid=570`) skins from Steam Community
Market pages. On an item page the user sees our concrete lots (float, pattern,
stickers, price) and clicks **«Купить»** on one lot. The plugin immediately
creates the order and opens the SBP payment page — the same simple shape as the
existing Steam-keys purchase. There is no lot-selection modal, no checkout
confirmation screen, and no status polling.

On search/catalog pages the plugin only adds a small **«SteamBooster · от N ₽»**
badge to each visible item; clicking it follows Steam's native row link to the
item page, where buying happens.

The operator explicitly chose this reduced scope on 2026-12-09:

- additively decorate real Steam pages, do not replace Steam's Market UI;
- no inspection/selection/checkout screens;
- no `GET /api/orders/{uid}` polling, no status UI, no «принять обмен» button;
- SBP only (`*-sbp`), never card;
- one separate internal plugin (`booster-skins`), no C++ changes.

## 2. Goals

- Item page (`/market/listings/{730|570}/…`):
  - show our lots inside Steam's own layout, cheapest first (§6.6):
    commodity pages get a third order block, per-item pages get listing cards;
  - each lot exposes `float`, `paintseed` / `paintindex`, `phase`, stickers,
    `rarity_color`, image and `price_rub`;
  - each lot has its own **«Купить»** button.
- Search / catalog pages:
  - show a compact min-price badge per visible item when our backend has
    available lots for that exact `market_hash_name`;
  - clicking the badge navigates to the item page via Steam's native row anchor.
- Click **«Купить»**:
  1. resolve the service `itemId`;
  2. resolve an SBP `paymentId`;
  3. read (or fetch and cache) the user's Steam trade URL;
  4. `POST /api/services/skins` with the clicked lot's `lot_id` and `price_rub`;
  5. open `redirectUrl` in Steam Tabbed Browser and stop.
- Handle the documented business errors without automatic retries:
  `item_unavailable`, `price_changed`, `trade_url_invalid`, `cannot_buy`,
  `temporarily_unavailable`, plus non-2xx envelopes and 429.
- Keep the normal Steam Market UI intact and degrade silently when Steam's DOM
  or SSR payload changes.

## 3. Non-goals

- Lot-selection / inspection / checkout modals (the prototype's screens are not
  built in v1).
- Polling order status, showing delivery progress, or exposing an «Принять
  обмен в Steam» button. The payment window may land on
  `https://<host>/booster/orders/{uid}`; the plugin does not read it.
- Order history / «Мои заказы» integration. The keys flow persists order uids
  in `booster-checkout`; v1 skins does not. This can be added later through a
  small bus topic.
- Replacing Steam's catalog, filters, search or item page with the prototype's
  custom market.
- Card payments, Booster balance, refunds UI, or any status tracking.
- Native C++ injector changes.
- Inventory / selling skins from the user's inventory.

## 4. Constraints and research findings

### 4.1 Architecture

- The native injector already classifies `steamcommunity.com` as
  `InjectKind::Web` (`classify_target.cpp`). The framework is injected; a Web
  plugin can mount page mods there. **No C++ change is needed.**
- A new package under `booster-plugins/packages/booster-*` is discovered by the
  dev testserver and the production release pipeline automatically. Production
  still needs the normal manifest approval/release step.
- `booster-skins` must be a standalone IIFE bundle. It cannot import
  `booster-checkout` or `booster-addfunds` internals; small helpers are copied
  the same way keys helpers are duplicated today.
- **Important correction after builder check:** `sb.ui.openExternalWindow` and
  `sb.steam.getCurrentUser()` are BC/relay-based. They work in `Main` (the
  Steam client shell) but **not** on a `steamcommunity.com` page: BroadcastChannel
  is origin-scoped and the relay lives in `SharedJSContext`
  (`steamloopback.host`). `booster-addfunds` already documents the same
  limitation for `sb.steam` (`src/pages/addfunds.ts:11`). A Web-only plugin
  therefore cannot open the payment page or read the current Steam user.
  The plugin gets a small **Main-context companion** (same package,
  `contextKinds: ['web','main']`, `Capability.Bus`) whose only jobs are:
  open/reuse the payment window, open the fixed trade-settings page, and answer
  an optional `whoami` request. The Web page still does all market/API work.
- The Web page reads the SteamID64 from its own SSR payload:
  `window.UserConfig.steamid` (and `logged_in`), which is set from
  `valve-ssr-data` and is present on the market page. `sb.steam` is not used in
  the Web context. If `UserConfig` is unavailable, the Web page may ask the Main
  companion over the bus; if neither yields an id, the trade URL is still fetched
  per click and simply not cached.
- `sb.net.fetch` is available to a plugin that declares `Capability.Net` and
  has the host in `allowedHosts`. Native code sets `x-booster: true` and
  `x-booster-uuid`; caller code must not try to override them.

### 4.2 Backend contract — the parts that shape the client

- Endpoints:
  - `GET /api/services/skins?paymentId=…` → `data.items[0].id` = `itemId`;
    `price` is always `null`.
  - `GET /api/booster/market/summary?appid=&names[]=&payment_id=` → dictionary
    `name → { min_price_rub, count }`; names without lots are absent.
  - `GET /api/booster/market/lots?appid=&name=&page=&payment_id=` → 100 lots per
    page, cheapest first; `item_id`, `float` (string or null), `paintseed`,
    `paintindex`, `phase`, `stickers[]`, `img`, `rarity_color`, `price_rub`.
  - `POST /api/services/skins` with
    `{ itemId, paymentId, account: tradeUrl, lot_id, price_rub }` → `{success,
    redirectUrl, uid}` or HTTP 200 `{success:false, error, message, data}`.
  - `GET /api/payments` with the booster header → methods; only `type` ending
    in `-sbp` is eligible (`pk-sbp`, `paypalych-sbp`).
- `x-booster: true` is what the native `sb.net` proxy sends today; the operator
  confirmed this stays as-is. `x-booster-uuid` is attached natively for the
  first-party host.
- `sb.net` timeout is capped at 9 000 ms. Order creation can take a few
  seconds; the operator confirmed the 9 s limit stays. A timed-out POST is
  **not retried automatically** — one POST is one order and there is no
  idempotency key.
- There is no lot reservation. Between display and payment the lot can be sold
  or repriced; the backend returns `item_unavailable` / `price_changed` before
  taking money, or auto-refunds after. UI copy must not claim that the lot is
  reserved or that refunds are impossible.
- Only SBP is accepted for skins. Card must never be sent as `paymentId`.
- Rate limits: summary/lots 60/min per IP; order creation 10/min; orders and
  payments unlimited. `summary`/`lots` are cached 30 s server-side and the lot
  snapshot can lag ~1.5 min; the final check happens on order creation.
- 422 is the generic validation envelope; 429 is `"Слишком частые запросы"`;
  business refusals are HTTP 200 with `success:false` + `error`.

### 4.3 Steam Market DOM / hash-name mapping (verified live on 2026-12-09)

Steam's Community Market is now a React SSR application with hashed class
names. There are no legacy `market_listing_row` / `market_buy_now_btn` hooks.
The page does expose its hydrated query state at runtime:

```js
window.SSR.renderContext.queryData // JSON string
```

Validated live on `https://steamcommunity.com/market/search?appid=730`:

- the `market_search` query holds
  `state.data.pages[].results[]`;
- each result has `strHash` (the exact `market_hash_name`) and
  `asset_description.market_bucket_group_id` (the `G…` id used in row hrefs);
- **30 of 30 visible rows resolved** by matching the row's href `G…` to
  `market_bucket_group_id`.

Validated live on an item page:

- the `market` / `description` query holds `market_hash_name`,
  `market_bucket_group_id`, and the localized `name` / `market_name`;
- navigating by name (`/market/listings/730/Dreams%20%26%20Nightmares%20Case`)
  redirects to `/market/listings/730/G18D2253004`; the description query still
  resolves the exact name. Do not rely on the URL containing the name.

Fallbacks:

- if `window.SSR` is missing (plugin injected before the inline script) or
  stale after a client-side filter/page change, fetch `location.href` with
  `credentials: 'same-origin'`, parse the returned
  `<script type="application/json" id="valve-ssr-data">`, and read
  `renderContext.queryData`;
- if the exact name still cannot be resolved, **do not render the badge/block**.
  Never reconstruct a hash name from localized text.

### 4.4 Trade URL

The backend neither stores nor returns it. The same-origin page
`https://steamcommunity.com/my/tradeoffers/privacy` is fetchable from a
`steamcommunity.com` page (`connect-src 'self'` in CSP) and contains the
`#trade_offer_access_url` input. In CEF with the user's Steam session this
returns the real value; without a session it redirects to login and the field
is absent, which is a normal "no trade URL" outcome.

Validation must match the backend:

```regex
^https://steamcommunity\.com/tradeoffer/new/\?partner=\d+&token=[\w-]+$
```

plus length ≤ 99 and no reordering of the query parameters. The Web page reads
the SteamID64 from `window.UserConfig.steamid` (`logged_in === true` and
`steamid !== "0"`), with the Main `whoami` bus reply as a fallback. Cache by
SteamID64 so switching accounts does not reuse another user's token. If no id
is available but the privacy page returns a valid URL, proceed without a cache
entry (and fetch again next time). Invalidate the cache when the backend
returns `trade_url_invalid`.

If no valid URL is available: do not create an order; show a short message and
open the privacy page in an external window so the user can enable third-party
trades. The next click retries the fetch.

### 4.5 UI constraints

- `ContextKind.Web` has no Svelte runtime in the page; use plain DOM components
  with scoped CSS, following `booster-addfunds` (`edition-offer-chip.ts`,
  `dlc-price-plaque` pattern) rather than pulling in a framework.
- All user-visible strings are Russian and live in `strings/ru.json`; run the
  package `gen-strings` and use `LL.skins.*`. The `no-hardcoded-ru` guard is
  active.
- All business URLs live in `src/urls.ts`; the front origin must be
  build-parameterised exactly like `booster-addfunds/src/urls.ts`
  (`__SB_FRONT_ORIGIN__` + `SB_FRONT_URL`), and `FRONT_HOST` must feed
  `allowedHosts` in `plugin-meta.ts`.
- Steam may re-render rows/blocks. Every mount must be idempotent and must
  re-decorate after React re-renders (MutationObserver where needed).
- The plugin runs on all `steamcommunity.com` pages because framework
  eligibility is checked once at bootstrap; actual work is gated by
  `sb.pages` inside the plugin. This is the same rationale as the whole-site
  `booster-addfunds` pattern.

## 5. Approaches considered

### 5.1 Where the order flow lives

| Approach | Trade-off |
|---|---|
| **A. `booster-skins` Web + Main companion** (recommended) | The Web page resolves `itemId`/`paymentId`/trade URL, POSTs the order, and asks its own Main-context companion over `sb.bus` to open the payment window / trade-settings page. No checkout changes, no foreign bus topics, no Web-only BC illusion. Loses the existing «Мои заказы» uid persistence unless added later. |
| B. Delegate to `booster-checkout` over the bus, like keys | Reuses checkout's payment window and uid persistence, but adds a new cross-plugin protocol, checkout changes, capabilities/subscribeTopics, and a second release. Not justified for a no-polling MVP. |
| C. Hybrid | Self-contained purchase plus a small bus event to persist uid in checkout. Nice future step; not required now. |

**Decision:** A. The Main companion is required because `openExternalWindow`
is not reachable from a `steamcommunity.com` origin. If order history becomes a
requirement, add C later without changing the lot/payment logic.

### 5.2 UI rendering

| Approach | Trade-off |
|---|---|
| **Plain DOM + scoped CSS** (recommended) | Matches `booster-addfunds`, no extra runtime, easy happy-dom tests, small bundle. |
| Svelte components in an iframe | Extra build/runtime, a separate document, overkill for a lot list and a badge. |

**Decision:** plain DOM.

### 5.3 Hash-name mapping

| Approach | Trade-off |
|---|---|
| **SSR query data + same-origin fallback** (recommended) | Exact names, zero extra requests in the normal case, 30/30 validated live. Depends on Steam's internal query state; degrades safely. |
| Fetch each `G…` item page | Exact but N requests per search page; unacceptable under 60/min and slow. |
| Reconstruct from localized title + wear text | Fragile across languages/qualities; can buy the wrong item. Rejected. |

**Decision:** SSR query data with a same-origin HTML fallback and silent skip.

### 5.4 Trade URL

| Approach | Trade-off |
|---|---|
| **Same-origin fetch of the privacy page + cache by steamId64** (recommended) | No extra windows, works with the existing Steam session, one request per account until invalidated. |
| Background iframe | Same-origin page can be framed, but an extra document and lifecycle for no benefit. |
| Manual input modal | Contradicts the "immediate payment" flow and adds validation UI. |

**Decision:** same-origin fetch.

### 5.5 Lot list density

| Approach | Trade-off |
|---|---|
| **Reveal 10 at a time from the fetched page** (recommended) | The API returns 100 per page; rendering all 100 cards is heavy and visually noisy. Reveal 10, fetch the next API page only when the local page is exhausted. |
| Render all 100 | Expensive DOM, long page, unnecessary. |

**Decision:** reveal 10 at a time.

## 6. Design

### 6.1 Package layout

```
packages/booster-skins/
├── src/
│   ├── index.ts              # register(): web + main, capabilities, urlPatterns
│   ├── plugin-meta.ts        # manifest sidecar source of truth
│   ├── url-patterns.ts       # shared whole-site community pattern
│   ├── urls.ts               # FRONT_ORIGIN, API endpoints, Steam URLs
│   ├── i18n.ts               # typesafe-i18n init
│   ├── generated/            # gen-strings output (not hand-edited)
│   ├── install.ts            # lifecycle.ready → context branch → Main/Web
│   ├── main/
│   │   └── install.ts        # Main companion: open payment/trade settings,
│   │                         # whoami reply; no market DOM work
│   ├── pages/
│   │   ├── item.ts           # /market/listings/{730|570}/…
│   │   └── search.ts         # /market/search, /market/
│   ├── lib/
│   │   ├── api.ts            # sb.net client, envelope/error parsing
│   │   ├── bridge.ts         # Web→Main bus topics + URL validation
│   │   ├── ssr-map.ts        # window.SSR queryData + fallback fetch
│   │   ├── trade-url.ts      # privacy-page fetch/parse/cache
│   │   ├── payment.ts        # /api/payments → first *-sbp
│   │   ├── service-item.ts   # /api/services/skins → itemId
│   │   ├── lot-format.ts     # float/price/stickers formatting
│   │   ├── dom.ts            # waitFor, idempotent mount helpers
│   │   └── errors.ts         # business-error → user copy mapping
│   └── components/
│       ├── skins-badge.ts/.css      # search/catalog min-price badge
│       └── skins-offers.ts/.css     # item-page lot block + lot rows
├── strings/ru.json           # `skins` + `general` namespaces
├── tests/                    # bun + happy-dom
├── build.ts                  # IIFE bundle + .meta.json
├── package.json
└── tsconfig.json
```

### 6.2 Plugin registration

`src/index.ts`:

```ts
sb.plugins.register({
  id: 'booster-skins',
  version: __SB_PLUGIN_VERSION__,
  apiVersion: 1,
  displayName: 'SteamBalance — Скины',
  contextKinds: [ContextKind.Web, ContextKind.Main],
  urlPatterns: SKINS_URL_PATTERNS,
  capabilities: [
    Capability.Ui,
    Capability.Steam,
    Capability.Configs,
    Capability.Pages,
    Capability.Net,
    Capability.Bus,
  ],
  async init(ctx) {
    if (ctx.contextKind === ContextKind.Main) return await installSkinsMain(ctx);
    return await installSkinsWeb(ctx);
  },
});
```

`src/plugin-meta.ts` mirrors this for the manifest sidecar:
`contextKinds: ['web','main']`, `urlPatterns: SKINS_URL_PATTERNS`,
`grantedCapabilities: ['ui','steam','configs','pages','net','bus']`,
`allowedHosts: [FRONT_HOST]`.

`SKINS_URL_PATTERNS = ['^https://steamcommunity\\.com(/.*)?$']` — whole-site
eligibility; `sb.pages` does the actual gating. URL patterns are ignored in
Main (there is no page URL to match); the Main companion only subscribes to its
own bus topics.

**Main companion (`src/main/install.ts`).**

- Subscribes to `booster-skins.payment.open` `{url}`. Validates the URL with the
  same rules as `openExternalWindow` (https only, no userinfo, no explicit
  port, ASCII, ≤2048 chars) and calls `sb.ui.openExternalWindow({ id:
  'skins_payment', url, title, taskbarTitle })`; if a handle is already alive,
  `setUrl` it instead (same reuse pattern as keys). No DOM work, no API calls.
- Subscribes to `booster-skins.trade-settings.open` with no payload and opens
  the fixed `TRADE_PRIVACY_URL` from `src/urls.ts` (never a caller-supplied
  URL).
- Answers `booster-skins.whoami.request` `{reqId}` with
  `booster-skins.whoami.response` `{reqId, steamId}` from
  `sb.steam.getCurrentUser()?.steamId ?? null`.
- Own-prefix topics only; no foreign `subscribeTopics` entries. Everything is
  scope-abort bound; hot-reload tears the subscriptions down.

### 6.3 Page routing

Inside `install.ts`, after `await sb.lifecycle.ready()`:

- item page:
  `url.pathname` starts with `/market/listings/730/` or
  `/market/listings/570/`;
- search/catalog:
  `url.pathname === '/market/search'` or `url.pathname === '/market/'` or
  `url.pathname === '/market'`, with `appid` `730`/`570` (or rows whose href
  carries one of those appids).

Each page module gets `PageContext` (`url`, `signal`) and a shared services
object (`api`, `ssrMap`, `tradeUrl`, `bridge`, `logger`). Page registration is
scope-abort bound; returned cleanup only disconnects observers/removes DOM.

**Same-match navigation.** `sb.pages` deliberately does not remount while the
URL stays inside one registration (`pages-api.md` §"Внутри match не
remount'имся"). An item page A → item page B, or a search filter/appid change,
keeps the same mount. Each page module therefore subscribes to
`sb.context.onUrlChange` inside `mount` and runs a local `runId`/`AbortController`
per URL:

- on a different URL that still matches: abort the old run, remove the old DOM,
  start a new run with the new URL;
- on a URL that leaves the match: let the page's own cleanup handle it;
- ignore the initial `onUrlChange` fire when it equals the current run URL.

This is the pattern the pages docs explicitly recommend for sub-URL rebuilds.
`PageContext.url` itself is a snapshot and must not be treated as reactive.

### 6.4 Shared services

`install.ts` builds once per plugin install:

- `loadServiceItem()`: `GET /api/services/skins?paymentId=<sbp>`; caches
  `items[0].id`. Empty / unsuccessful → `null`, and **all UI is disabled**.
- `resolvePaymentId()`: `GET /api/payments`; first entry whose `type` ends in
  `-sbp`; cache in memory (and optionally a short localStorage SWR cache like
  `booster-checkout`). No SBP → `null`, UI disabled.
- `ApiClient`:
  - `summary(appid, names, paymentId)` → object;
  - `lots(appid, name, page, paymentId)` → `{items, page, has_more}`;
  - `createOrder({itemId, paymentId, account, lotId, priceRub})` → success with
    `redirectUrl`/`uid`, or a typed business error.
  - Parses the envelope, preserves `message`, maps `error` codes.
  - Never auto-retries POST. GETs may be retried only by the user re-entering
    the page; no background loops.
- `BridgeService` (Web side):
  - `openPayment(redirectUrl)` publishes `booster-skins.payment.open` `{url}`;
  - `openTradeSettings()` publishes `booster-skins.trade-settings.open`;
  - `whoami()` publishes `booster-skins.whoami.request` with a `reqId` and
    waits ≤1.5 s for the matching response; returns `string | null`;
  - no direct `sb.ui` calls from the Web context.
- `TradeUrlService`:
  - `steamId()` reads `window.UserConfig` (`logged_in === true` and
    `steamid !== "0"`), then falls back to `BridgeService.whoami()`;
  - `get(steamId64 | null)` reads from `ctx.configs` (per-plugin encrypted
    config) when an id is known, then same-origin fetch;
  - parses `#trade_offer_access_url` with `DOMParser`, validates regex/length;
  - caches by SteamID64; if no id, returns the URL without caching;
  - `invalidate(steamId64)` on `trade_url_invalid`;
  - `openPrivacyPage()` calls `BridgeService.openTradeSettings()`.
- `SsrMapService`:
  - `readQueryData()` parses `window.SSR.renderContext.queryData`; if absent,
    reads `#valve-ssr-data`; if still absent, same-origin fetch + parse;
  - `searchNames()` → `Map<bucketGroupId, marketHashName>`;
  - `itemDescription(appid)` → `{marketHashName, marketBucketGroupId,
    localizedName}`;
  - 30 s cache keyed by `location.href`.

### 6.5 Search / catalog page

Mount steps:

1. Wait for at least one `a[href*="/market/listings/"]` (5 s; otherwise exit).
2. Parse the SSR query data; build `bucketGroupId → market_hash_name`.
3. Collect visible rows whose appid is 730/570 and whose href segment resolves
   to a name. Skip rows with no exact name.
4. Deduplicate names **per appid**. `/market/` (the home) mixes apps, and
   `summary` is appid-scoped; group rows by the appid in their href and issue
   one `summary` per group (chunk at 100 names per group if a future page shows
   more). Pass the resolved SBP `paymentId`.
5. For each row with a summary entry, insert a badge into the row's native price
   column:
   - white SteamBooster logo (`assets/icons/sb.svg`, same mark as the
     booster-checkout header button) + text `от {min_price_rub} ₽`;
   - pinned to the right edge of the price bar (`margin-left: auto`);
   - hidden when Steam shows the row price in rubles and our min price is
     higher (re-checked on every pass); any other currency — always shown;
   - `title`/`aria-label`: `{count} лотов`;
   - small green pill/line, scoped CSS, no layout shift;
   - the badge is inside Steam's native `<a>` row, so clicking it follows the
     native link to the item page. No click handler, no `stopPropagation`.
6. Idempotency: `row.dataset.sbSkinsName` + a badge-presence check.
7. Re-decorate after client-side filter/pagination: a `MutationObserver` on the
   results grid, debounced ~150 ms. For new names, reuse the 30 s cache; only
   unknown names go into a new `summary` batch.
8. Re-run on `sb.context.onUrlChange` when the URL is still a search/catalog
   page (filters, appid change, page change): abort the previous run, remove
   badges, re-read the SSR data / mapping for the new URL, and decorate again.
9. Teardown: remove badges, remove the style element when the last badge is
   gone, disconnect the observer, unsubscribe `onUrlChange`.

If the service item or SBP method is unavailable, the page is left untouched
(no badges).

### 6.6 Item page

Mount steps:

1. Wait for the item title and/or native purchase panel (5 s).
2. Resolve `appid` from the path, and the exact item description from
   `SsrMapService.itemDescription(appid)`. If the exact name is missing, exit.
3. In parallel: `summary(appid, [name])` and `lots(appid, name, 1)`. If there
   are no lots, leave the page untouched.
4. Native layout first (`components/skins-native.ts`). Steam's React market
   uses hashed class names, so the builders deep-clone Steam's own nodes and
   refill them; every lookup is structural:
   - **commodity page** (cases, stickers, …): the sell-order block = nearest
     ancestor of a green-accent `<button>` that holds the order `table`. Our
     clone goes first in the row of order blocks (three blocks share the row):
     heading «Скины от SteamBooster по цене {min} и выше: {count}» with the logo,
     a depth table (≤5 price levels from the loaded lots + «… или выше»), and
     one «Купить» that buys the cheapest lot;
   - **listing page** (individual items, CS2 and Dota): a listing card =
     nearest ancestor of a green-accent `<button>` holding a `--bg-image`
     element. One clone per lot is prepended to the grid inside a
     `display: contents` root (5 cards + a «Показать ещё» tile per step).
     Category / name / rarity come from Steam's card (same item); we replace
     the image, the pattern and float rows (other rows such as a name tag are
     dropped), the wear-bar marker, stickers (strip borrowed from any card),
     the price and the button;
   - both get a light green outline; nodes inside our root are never
     templates; an unexpected shape falls back to the standalone block below.
   Standalone (fallback) block:
   - header: `SteamBooster` + `{count} лотов` + min price if available;
   - first 10 lot rows; each row:
     - image (`img`, https-only), `rarity_color` as a left stripe/tint,
     - `float` (string → 8 decimals, trim zeros; omit if `null`),
     - `paintseed` / `paintindex` (omit zeros/null; label «Паттерн»),
     - `phase` (if present),
     - up to 4 sticker icons (`img` + `market_hash_name` tooltip; `+N` if more),
     - `price_rub` + **«Купить»** button.
   - «Показать ещё» reveals the next 10 from the already-fetched page; when the
     local page is exhausted and `has_more`, fetch the next API page and append.
5. Fallback anchor (pre-React markup, or no native layout within 5 s) — **not**
   intentionally RU-only. Primary: find the native order-book
   `table` on the page (the first table inside the item purchase panel) and climb
   to the panel container that also holds the native green-accent
   `a[data-accent-color="green"]` buy link; insert the block immediately after
   that container. This is structural and independent of the client language.
   Fallback: find the `H2` whose text equals the localized item name from
   `description.name` / `description.market_name`, climb to its summary
   container, and insert after it. Do **not** use «Медиана цен» as the primary
   anchor; if neither structural anchor is found, do not mount and log at
   `warn`.
6. Idempotency: `document.getElementById('booster-skins-offers')` guard.
7. Re-run on `sb.context.onUrlChange` when the URL is still an item page but the
   item changed (item A → item B, or the `G…` bucket changed): abort the old
   run, remove the old block, resolve the new description, and re-render. Ignore
   the initial fire with the same URL. This is mandatory — `sb.pages` will not
   remount between two item pages.
8. Teardown: remove the block, remove the scoped style element, unsubscribe
   `onUrlChange`.

Lot row data is rendered with `textContent`/`createElement`; never interpolate
untrusted strings into `innerHTML`. Image URLs are validated as `https:` and
assigned to `img.src`; sticker names go into `title`.

### 6.7 Buy flow

`onBuy(lot)`:

1. If `busy` is true, ignore (re-entry guard).
2. Resolve `itemId` (service cache; if `null`, show the generic unavailable
   message).
3. Resolve `paymentId` (SBP only; if `null`, show «Оплата временно
   недоступна»).
4. Gate on login: read `window.UserConfig` (`logged_in === true` and
   `steamid !== "0"`). If not logged in, show «Войдите в Steam, чтобы купить
   скин», clear busy, stop. If the flag is present but the id is missing, ask
   `BridgeService.whoami()`; proceed with a `null` id (no cache) if it also
   fails.
5. `tradeUrl = await TradeUrlService.get(steamId64 | null)`. If invalid/missing:
   show a short message, call `BridgeService.openTradeSettings()`, clear busy,
   stop. Do not POST.
6. `POST /api/services/skins` with
   `{itemId, paymentId, account: tradeUrl, lot_id: lot.item_id, price_rub: lot.price_rub}`.
   Set busy; no retry.
7. On success with `redirectUrl`: call
   `BridgeService.openPayment(redirectUrl)` — the Main companion opens/reuses
   the Steam Tabbed Browser window (`sb.ui.openExternalWindow`). The Web page
   never calls `sb.ui` directly. Clear busy. No polling.
8. On business error:
   - `price_changed`: update the lot row's displayed price from
     `data.price_rub`, show «Цена изменилась: было X → стало Y ₽», clear busy.
     The user clicks again; do not auto-resubmit.
   - `item_unavailable`: show «Предмет уже продан», remove the row / refresh the
     first lots page; clear busy.
   - `trade_url_invalid`: invalidate the trade URL cache, show the message,
     call `BridgeService.openTradeSettings()`; clear busy.
   - `cannot_buy`: show the backend `message` plus a short link/hint to Steam
     trade settings (the link goes through the Main companion or a normal
     `<a href>`; no `sb.ui` from Web); clear busy.
   - `temporarily_unavailable`: show «Покупка временно недоступна, попробуйте
     позже»; clear busy.
9. On 429: show «Слишком частые запросы, попробуйте через минуту»; clear busy.
10. On 422 / 400: show the backend `message` if present, otherwise the generic
    error. On network/9 s timeout: show «Не удалось подтвердить заказ. Не
    повторяйте оплату сразу — проверьте заказы» (exact copy to be finalized);
    clear busy. No automatic retry.

### 6.8 Copy rules

The prototype's checkout copy conflicts with the backend and must not be
copied:

- no card / Visa / MIR payment option;
- no «цена и предмет резервируются»;
- no «после оплаты возврат невозможен»;
- the user receives the skin by a Steam trade and accepts it themselves; the
  plugin does not show a status or an accept button.

Suggested strings (RU, `LL.skins.*`):

- badge: logo + «от {price} ₽»;
- offers header: «Скины от SteamBooster», «{count} лотов»;
- buy: «Купить»;
- price changed: «Цена изменилась: {old} → {new} ₽. Нажмите «Купить» ещё раз»;
- unavailable: «Этот предмет уже недоступен»;
- login required: «Войдите в Steam, чтобы купить скин»;
- trade URL missing: «Включите обмены в Steam и попробуйте снова»;
- cannot buy: backend `message` + «Настройки обменов Steam»;
- temporarily unavailable: «Покупка временно недоступна, попробуйте позже»;
- timeout: «Не удалось подтвердить заказ. Проверьте заказы, не оплачивайте
  повторно сразу».

### 6.9 API client details

- URLs from `src/urls.ts`; no literals elsewhere.
- `Accept: application/json`; `Content-Type: application/json` on POST.
- Query params:
  - summary: `appid`, repeated `names[]`, `payment_id`;
  - lots: `appid`, `name`, `page`, `payment_id`;
  - services: `paymentId`;
  - create: JSON body as above.
- Envelope parsing:
  - `success === true` with expected `data` → success;
  - `success === false` with `error` → business error (HTTP 200);
  - non-2xx with JSON → parse `message`; map 429/422/400;
  - non-JSON / transport → typed transport error.
- Response size cap is 1 MB; a lots page fits. If a response is unexpectedly
  huge, `sb.net` rejects; treat as transport error.
- Cache:
  - service item id: session;
  - paymentId: session (+ optional 5 min SWR localStorage, same as checkout);
  - summary: 30 s per `(appid, paymentId, name-set)`;
  - lots: 30 s per `(appid, paymentId, name, page)`.
- No automatic retries on POST. GET retries only via user navigation/re-mount.

### 6.10 Rate limiting and request budget

- Search page: one `summary` request per 30 s per page; new rows from infinite
  scroll are batched; max 100 names per request.
- Item page: one `summary` + one `lots` page at mount; further `lots` pages only
  on «Показать ещё».
- Order POST: user-driven, one per click; busy guard; 10/min server limit.
- No polling, no background timers, no image proxying.

## 7. Testing

Per-package `bun --cwd packages/booster-skins test` (per-package `bunfig.toml`
for happy-dom). No bare root `bun test`.

| Area | Cases |
|---|---|
| `plugin-meta` | id/version/apiVersion, web+main, whole-site pattern, capabilities incl. bus, `allowedHosts` = FRONT_HOST |
| `main companion` | payment topic opens/reuses `openExternalWindow`; invalid/non-https URL rejected; trade-settings topic opens the fixed URL only; whoami reply; unsubscribe on teardown |
| `bridge` | Web publishes payment/trade-settings/whoami; URL validation; whoami timeout returns null; no foreign topics |
| `ssr-map` | search query data → bucket→hash map; item description → exact name; missing `window.SSR` → fallback HTML parse; malformed JSON → null; no matching row → skip |
| `trade-url` | valid privacy HTML parsed; missing field/login page → null; regex rejects bad token/order/extra params; cache per steamId64; no-id path returns URL without cache; invalidate |
| `api` | summary/lots envelope; 429/422/400; business errors; create success nested/top-level; transport error; no retry |
| `search page` | rows decorated only when name+summary exist; badge inside native anchor; grouping by appid on mixed `/market/`; no badge when service/payment unavailable; MutationObserver re-decorates; onUrlChange re-runs and clears; teardown |
| `item page` | native order block first in the order row and buys the cheapest lot; native cards first in the listing grid, 5 per step; React grid swap re-mounts; unexpected markup → standalone block; block mounts on structural anchor (order-book table / green buy link) and localized-H2 fallback; first 10 lots; «Показать ещё»; float formatting; null float/phase; stickers + overflow; item A→B onUrlChange rerenders; idempotency; teardown |
| `buy flow` | login gate; POST body uses clicked lot; trade URL missing → no POST + trade-settings topic; price_changed updates price; item_unavailable clears row; trade_url_invalid invalidates; payment success publishes payment topic; busy guard; timeout no retry |
| guards | no hardcoded RU outside generated; no hardcoded URLs outside `urls.ts` |

Fixtures: small hand-built JSON snippets for `queryData` (search results with
`strHash` + `market_bucket_group_id`, item description), saved from the live
page shape. Do not commit the 3 MB live HTML.

## 8. Risks and mitigations

| Risk | Mitigation |
|---|---|
| `sb.ui`/`sb.steam` BC APIs do not work on `steamcommunity.com` | Dedicated Main companion for `openExternalWindow`/trade settings; SteamID64 from `window.UserConfig`; a test that the Web page never calls `sb.ui`. |
| Steam SPA navigation within one `sb.pages` match (item A→B, filter change) | `sb.context.onUrlChange` + per-run `runId`/AbortController in both page modules; tests for rerender/teardown. |
| Steam changes SSR query keys / DOM | Mapping and anchoring are isolated in `ssr-map.ts` + `dom.ts`; failure degrades to no UI. Add a live QA checklist. |
| React re-renders remove badges/block | Idempotent mount + MutationObserver on search; item page block re-check on re-render if observed. |
| 9 s POST timeout with unknown order state | No auto-retry; clear busy; tell the user to check orders before paying again. Request an `Idempotency-Key` later if this becomes painful. |
| Trade URL privacy page changes or user is logged out | Parse field defensively; open settings; cache only valid URLs; invalidate on `trade_url_invalid`. |
| Summary/lots 60/min | 30 s cache, one summary per visible page, no polling, lots pages only on demand. |
| Wrong price shown on search | Only show names resolved from Steam's own SSR data; never guess; summary is keyed by exact `market_hash_name`. |
| Service disabled / SBP unavailable | No UI at all; no orders. |
| Prototype copy contradicts backend | §6.8 copy rules are normative. |

## 9. Release / operations

- New package is picked up by `discoverInternalPlugins` in the dev testserver
  and the release pipeline; it must be added to the production manifest through
  the normal operator release/approval flow.
- The plugin now declares `contextKinds: ['web','main']` and `Capability.Bus`;
  the Main companion must be in the manifest just like the Web bundle. The
  manifest entry is still one plugin record (one bundle), not two.
- The plugin needs `allowedHosts: [FRONT_HOST]`; a dev-channel `--front-url`
  release must rebuild `urls.ts` and `plugin-meta.ts` together (same as
  addfunds/checkout).
- No C++ changes, no new native ops, no manifest schema changes.
- Live QA prerequisites: dev host/token for the skins stand, a Steam account
  that can trade (Steam Guard), a valid trade URL, and SalesPanel balance
  (otherwise order creation returns `temporarily_unavailable` deliberately).
  Check both a logged-in and a logged-out market page, and check the item-page
  anchor in RU and EN Steam UI (the structural anchor should work in both).

## 10. Out of scope / future

- Lot inspection modal, checkout confirmation, status polling, accept-trade
  button, order history.
- Full custom market UI from the prototype.
- Dota-specific UI differences (same code path; QA both appids).
- Idempotency key for order creation.
- Inventory selling.

## 11. Open points (builder may decide unless noted)

- Exact wording/spacing of the search badge and offers block; use the
  prototype only as a visual reference.
- Whether «Показать ещё» reveals 10 from the current page or immediately
  fetches the next page; default: reveal 10, fetch on exhaustion.
- Whether to keep a short paymentId localStorage SWR cache; default: yes, 5 min,
  same pattern as checkout.
- Exact timeout/store copy; finalize with the operator before release.
- The structural item-page anchor must be verified live on both RU and EN Steam
  UI; if the order-book table / green buy link shape differs on an appid, fall
  back to the localized-H2 summary anchor.
- The Main companion's `whoami` is only a fallback for `window.UserConfig`; if
  it proves unnecessary in live QA, it can be removed without changing the rest
  of the design.

## Appendix A — Backend wire shapes (authoritative)

The operator-supplied contract is the source of truth. The shapes the client
depends on are quoted here so the package can be planned without the external
document. If the live backend disagrees, raise it with the backend owner; do
not guess.

### A.1 Service item

`GET /api/services/skins?paymentId=pk-sbp` (with `x-booster` header):

```json
{
  "success": true,
  "data": {
    "name": "Скины CS2/Dota 2",
    "short_name": "skins",
    "items": [
      { "id": 12656, "name": "Скин CS2/Dota 2", "is_active": true,
        "is_quick_purchase": false, "category_id": null, "image": null,
        "price": null, "old_price": null, "discount_percent": 0 }
    ]
  }
}
```

`data.items[0].id` → `itemId`. Empty items / `success:false` → service disabled,
no UI, no orders.

### A.2 Summary

`GET /api/booster/market/summary?appid=730&names[]=AK-47%20%7C%20Nightwish%20%28Factory%20New%29&payment_id=pk-sbp`:

```json
{
  "success": true,
  "data": {
    "AK-47 | Nightwish (Factory New)": { "min_price_rub": 6800, "count": 3 }
  }
}
```

Names without available lots are absent. `data: {}` means no UI.

### A.3 Lots

`GET /api/booster/market/lots?appid=730&name=...&page=1&payment_id=pk-sbp`:

```json
{
  "success": true,
  "data": {
    "items": [
      {
        "item_id": "123456789",
        "float": "0.017588643000000000",
        "paintseed": 254,
        "paintindex": 1203,
        "phase": null,
        "stickers": [],
        "img": "https://.../nightwish.png",
        "rarity_color": "eb4b4b",
        "price_rub": 6800
      }
    ],
    "page": 1,
    "has_more": false
  }
}
```

- `lot_id` for create is the lot's `item_id` (string, ≤64).
- `float` is a string or `null`; UI formats to 8 decimals and trims zeros.
- `paintseed` / `paintindex` may be `0` or `null`; cases have no wear.
- `stickers[]` is whatever SalesPanel returns; the UI reads only `img` and
  `market_hash_name` and ignores the rest. Missing/unknown fields are tolerated.
- `rarity_color` is HEX without `#`.

### A.4 Create order

`POST /api/services/skins` body:

```json
{ "itemId": 12656, "paymentId": "pk-sbp",
  "account": "https://steamcommunity.com/tradeoffer/new/?partner=123456789&token=AbCdEf-1",
  "lot_id": "123456789", "price_rub": 6800 }
```

Success (top-level, **not** under `data`):

```json
{ "success": true, "redirectUrl": "https://pay.pike.../session/...", "uid": "0b7f..." }
```

Business refusal (HTTP 200):

```json
{ "success": false, "error": "price_changed", "message": "Цена изменилась",
  "data": { "price_rub": 7020 } }
```

`data.price_rub` is populated only for `price_changed`; it is `null` for the
other codes. The error set: `item_unavailable`, `price_changed`,
`trade_url_invalid`, `cannot_buy`, `temporarily_unavailable`.

Other failures are HTTP 400/422 with `{success:false,message}` (e.g. `Service
item not available`, `В данный момент этот способ оплаты недоступен`,
`Payment not found`, `Неверная ссылка на обмен`, `Не указана цена предмета`,
`Ошибка формирования платежа…`). 429 is `{success:false,message:"Слишком
частые запросы"}`. Local debug builds may return Laravel traces instead of
short messages; use prod behavior.

### A.5 Payments

`GET /api/payments` with `x-booster`:

```json
{ "success": true, "data": [
  { "name": "СБП", "type": "pk-sbp", "image": "sbp.svg" },
  { "name": "СБП", "type": "paypalych-sbp", "image": "sbp.svg" },
  { "name": "Карта", "type": "paypalych-card", "image": "visa.svg" }
] }
```

Choose the first `type` ending in `-sbp`; skip `*-card`. Pass it as
`paymentId`/`payment_id` consistently for price display and order creation. If
the boosted shape is ever missing, `value` is the unboosted fallback key (same
as the keys flow); never accept a card type for skins.

### A.6 Rate limits

- `summary` / `lots`: 60/min per IP.
- `POST /api/services/skins`: 10/min.
- `GET /api/orders/{uid}` / `GET /api/payments`: unlimited (the plugin does not
  poll orders).
