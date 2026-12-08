# CS2 / Dota 2 Skins Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a new internal `booster-skins` Web + Main plugin that shows SteamBooster skin offers on Steam Community Market item pages and min-price badges on search/catalog pages, and sells a clicked lot through an immediate SBP payment window.

**Architecture:** A new standalone IIFE package in `booster-plugins/packages/booster-skins` (plain DOM, no Svelte). The Web context resolves the exact `market_hash_name` from Steam's SSR query data, reads SBP/method/item id and trade URL, and POSTs `/api/services/skins`. A small Main-context companion in the same package opens/reuses the Steam Tabbed Browser payment window and the fixed trade-settings page over `sb.bus`, because `sb.ui`/`sb.steam` BC APIs do not cross to `steamcommunity.com`. No polling, no lot-selection or checkout modal, no C++ changes.

**Tech Stack:** TypeScript, Bun, happy-dom, `@steambalance/booster-framework` (`sb.net`, `sb.pages`, `sb.bus`, `sb.configs`, `sb.ui` in Main), plain DOM + scoped CSS, typesafe-i18n.

**Spec:** `booster-plugins/docs/superpowers/specs/2026-12-09-skins-plugin-design.md`

## Global Constraints

- Plugin id `booster-skins`; directory `packages/booster-skins`; one bundle; `contextKinds: ['web','main']`.
- Capabilities exactly: `ui`, `steam`, `configs`, `pages`, `net`, `bus`. No `auth`, no `keys`.
- Whole-site Web eligibility: `SKINS_URL_PATTERNS = ['^https://steamcommunity\\.com(/.*)?$']`; real gating is `sb.pages`.
- `allowedHosts: [FRONT_HOST]`; front origin is build-parameterised exactly like `booster-addfunds/src/urls.ts`.
- SBP only: accept only `type` ending in `-sbp`; never send a `*-card` method for skins.
- `x-booster: true` and `x-booster-uuid` are set natively by `sb.net`; never override or add them in caller headers.
- `sb.net` timeout is 9 s. A POST order timeout is never auto-retried.
- No polling, no `GET /api/orders/{uid}`, no status UI, no accept-trade button, no order history in v1.
- No comments claiming price/lot reservation or “no refunds”; the backend auto-refunds and may return `price_changed` / `item_unavailable`.
- Additive UI only: never replace Steam's catalog, item page, filters, or native buttons.
- Plain DOM, scoped CSS, no Svelte in the Web context.
- All RU strings live in `strings/ru.json` and are called via `LL.skins.*`; no hardcoded Cyrillic outside generated files.
- All business URLs live in `src/urls.ts`; no URL literals elsewhere.
- No C++/injector changes; the new package is discovered by the testserver/release pipeline.
- Tests run per package: `bun --cwd packages/booster-skins test`; never a bare root `bun test`.
- API shapes are those in Appendix A of the spec; `lot_id` is the lot's `item_id`; `price_changed.data.price_rub` is the only business-error payload.

## Review Focus

- Logged-out user or missing trade URL: the click must not POST, must not create an order, and must guide the user to login / Steam trade settings.
- Lot sold or repriced between display and click: the UI must handle `item_unavailable` / `price_changed` without double-ordering or showing a stale price as payable.
- Steam SPA navigation within one `sb.pages` match (item A → item B, filter/appid change): the old block/badges must be cleared and the new item's data used; never buy from stale state.
- 9 s POST timeout: the order may exist; no automatic retry; the user must be told to check orders before paying again.
- Missing/changed Steam SSR payload or unresolved hash name: no badge/block rather than a guessed name or a wrong-item purchase.

---

### Task 1: Package scaffold, metadata, URLs, strings, generator integration

**Files:**
- Create: `packages/booster-skins/package.json`
- Create: `packages/booster-skins/tsconfig.json`
- Create: `packages/booster-skins/build.ts`
- Create: `packages/booster-skins/src/urls.ts`
- Create: `packages/booster-skins/src/url-patterns.ts`
- Create: `packages/booster-skins/src/plugin-meta.ts`
- Create: `packages/booster-skins/src/i18n.ts`
- Create: `packages/booster-skins/src/css.d.ts`
- Create: `packages/booster-skins/strings/ru.json`
- Create: `packages/booster-skins/src/index.ts` (temporary no-op `init`; replaced in Task 9)
- Create: `packages/booster-skins/src/generated/messages.ts` (generated, do not hand-edit)
- Modify: `booster-plugins/scripts/gen-strings.ts`
- Modify: `booster-plugins/package.json` (`test` script)
- Modify: `booster-plugins/README.md` package table
- Modify: `booster-plugins/CLAUDE.md` per-package layout/strings notes

**Interfaces:**
- Produces: `pluginMeta` (`id`, `version`, `apiVersion: 1`, `contextKinds: ['web','main']`, `urlPatterns`, `grantedCapabilities`, `allowedHosts`).
- Produces: `SKINS_URL_PATTERNS: string[]`.
- Produces: `FRONT_ORIGIN`, `FRONT_HOST`, `SERVICES_SKINS_API`, `MARKET_SUMMARY_API`, `MARKET_LOTS_API`, `PAYMENTS_API`, `TRADE_PRIVACY_URL`.
- Produces: `LL` with `LL.skins.*`.
- Produces: build artefacts `out/booster-skins-<version>.js` and `.meta.json`.

- [ ] **Step 1: Write the failing metadata/URL/pattern/strings tests**

Create `packages/booster-skins/tests/plugin-meta.test.ts`:

```ts
import { test, expect } from 'bun:test';
import { pluginMeta } from '../src/plugin-meta';
import { SKINS_URL_PATTERNS } from '../src/url-patterns';
import { FRONT_HOST } from '../src/urls';

test('skins declares web+main, the required capabilities and the front host', () => {
  expect(pluginMeta.id).toBe('booster-skins');
  expect(pluginMeta.contextKinds).toEqual(['web', 'main']);
  expect(pluginMeta.urlPatterns).toEqual(SKINS_URL_PATTERNS);
  expect(pluginMeta.grantedCapabilities).toEqual(
    expect.arrayContaining(['ui', 'steam', 'configs', 'pages', 'net', 'bus']),
  );
  expect(pluginMeta.grantedCapabilities).not.toContain('auth');
  expect(pluginMeta.grantedCapabilities).not.toContain('keys');
  expect(pluginMeta.allowedHosts).toEqual([FRONT_HOST]);
});
```

Create `packages/booster-skins/tests/url-patterns.test.ts`:

```ts
import { test, expect } from 'bun:test';
import { SKINS_URL_PATTERNS } from '../src/url-patterns';

const hit = (u: string) => SKINS_URL_PATTERNS.some((p) => new RegExp(p).test(u));

test('matches the whole community site and rejects suffix attacks', () => {
  expect(hit('https://steamcommunity.com/market/search?appid=730')).toBe(true);
  expect(hit('https://steamcommunity.com/market/listings/730/AK-47')).toBe(true);
  expect(hit('https://steamcommunity.com/')).toBe(true);
  expect(hit('https://steamcommunity.com.evil.com/market/')).toBe(false);
  expect(hit('https://store.steampowered.com/market/')).toBe(false);
});
```

Create `packages/booster-skins/tests/urls.test.ts`:

```ts
import { test, expect } from 'bun:test';
import {
  SERVICES_SKINS_API, MARKET_SUMMARY_API, MARKET_LOTS_API, PAYMENTS_API, TRADE_PRIVACY_URL,
} from '../src/urls';

test('business endpoints resolve to the production front', () => {
  expect(SERVICES_SKINS_API).toBe('https://steambalance.cc/api/services/skins');
  expect(MARKET_SUMMARY_API).toBe('https://steambalance.cc/api/booster/market/summary');
  expect(MARKET_LOTS_API).toBe('https://steambalance.cc/api/booster/market/lots');
  expect(PAYMENTS_API).toBe('https://steambalance.cc/api/payments');
  expect(TRADE_PRIVACY_URL).toBe('https://steamcommunity.com/my/tradeoffers/privacy');
});
```

Create `packages/booster-skins/tests/i18n.test.ts`:

```ts
import { test, expect } from 'bun:test';
import { LL } from '../src/i18n';

test('skins strings are generated from strings/ru.json', () => {
  expect(LL.skins.buy()).toBe('Купить');
  expect(LL.skins.badge_text({ price: 6800 })).toContain('6');
  expect(LL.skins.price_changed({ old: 6800, new: 7020 })).toContain('7020');
  expect(LL.general.product_display_name()).toBe('SteamBooster');
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun --cwd packages/booster-skins test tests/plugin-meta.test.ts tests/url-patterns.test.ts tests/urls.test.ts tests/i18n.test.ts`
Expected: FAIL — the package/modules do not exist.

- [ ] **Step 3: Create the package files**

`package.json`: name `@booster-plugins/booster-skins`, version `0.1.0`, private, type module, scripts `build: bun run build.ts`, `test: bun test`; engines bun ≥1.3.0; devDependencies exactly as `booster-addfunds/package.json` (`@steambalance/booster-framework` file path, bun-types, happy-dom, typesafe-i18n, typescript).

`tsconfig.json`: copy `booster-addfunds/tsconfig.json` (`extends: "../../tsconfig.json"`, `outDir: "dist"`, `include: ["src/**/*"]`).

`src/css.d.ts`: copy the ambient `*.css` text-import declaration from `booster-addfunds/src/css.d.ts`.

`src/urls.ts`: copy the `__SB_FRONT_ORIGIN__` / `SB_FRONT_URL` resolution from `booster-addfunds/src/urls.ts` verbatim (including `PROD_FRONT_ORIGIN`, `FRONT_ORIGIN`, `FRONT_HOST`). Export:

```ts
export const SERVICES_SKINS_API = `${FRONT_ORIGIN}/api/services/skins`;
export const MARKET_SUMMARY_API = `${FRONT_ORIGIN}/api/booster/market/summary`;
export const MARKET_LOTS_API = `${FRONT_ORIGIN}/api/booster/market/lots`;
export const PAYMENTS_API = `${FRONT_ORIGIN}/api/payments`;
export const TRADE_PRIVACY_URL = 'https://steamcommunity.com/my/tradeoffers/privacy';
```

`src/url-patterns.ts`:

```ts
export const SKINS_URL_PATTERNS: string[] = ['^https://steamcommunity\\.com(/.*)?$'];
```

`src/plugin-meta.ts`: copy `booster-addfunds/src/plugin-meta.ts` shape with id `booster-skins`, version `0.0.0`, apiVersion 1, `contextKinds: ['web','main']`, urlPatterns `SKINS_URL_PATTERNS`, grantedCapabilities `['ui','steam','configs','pages','net','bus']`, `allowedHosts: [FRONT_HOST]`. No `subscribeTopics` (own-prefix topics only).

`src/index.ts` temporary:

```ts
import { ContextKind, Capability } from '@steambalance/booster-framework';
import { SKINS_URL_PATTERNS } from './url-patterns';

declare const sb: { plugins: { register: (m: unknown) => void } };
declare const __SB_PLUGIN_VERSION__: string;

sb.plugins.register({
  id: 'booster-skins',
  version: __SB_PLUGIN_VERSION__,
  apiVersion: 1,
  displayName: 'SteamBalance — Skins',
  contextKinds: [ContextKind.Web, ContextKind.Main],
  urlPatterns: SKINS_URL_PATTERNS,
  capabilities: [
    Capability.Ui, Capability.Steam, Capability.Configs,
    Capability.Pages, Capability.Net, Capability.Bus,
  ],
  async init(): Promise<() => void> { return () => {}; },
});
```

`src/i18n.ts`: copy `booster-addfunds/src/i18n.ts` verbatim (the `Strict` wrapper + `typesafeI18nObject('ru', ru)`).

`strings/ru.json`:

```json
{
  "skins": {
    "badge_text": "SteamBooster · от {price:number} ₽",
    "badge_title": "{count:number} лотов",
    "offers_title": "Скины от SteamBooster",
    "offers_count": "{count:number} лотов",
    "offers_min_price": "от {price:number} ₽",
    "buy": "Купить",
    "show_more": "Показать ещё",
    "float_label": "Float {value:string}",
    "pattern_label": "Паттерн {seed:number}",
    "stickers_more": "+{count:number}",
    "login_required": "Войдите в Steam, чтобы купить скин",
    "payment_unavailable": "Оплата временно недоступна",
    "price_changed": "Цена изменилась: {old:number} → {new:number} ₽. Нажмите «Купить» ещё раз",
    "item_unavailable": "Этот предмет уже недоступен",
    "trade_url_missing": "Включите обмены в Steam и попробуйте снова",
    "cannot_buy": "Не удалось купить: {message:string}",
    "temporarily_unavailable": "Покупка временно недоступна, попробуйте позже",
    "rate_limited": "Слишком частые запросы, попробуйте через минуту",
    "timeout": "Не удалось подтвердить заказ. Проверьте заказы, не оплачивайте повторно сразу",
    "window_open_failed": "Не удалось открыть окно оплаты. Проверьте заказы",
    "payment_window_title": "Оплата скина",
    "payment_window_taskbar": "Оплата · SteamBooster",
    "trade_settings_title": "Настройки обменов",
    "trade_settings_taskbar": "Steam · Обмены",
    "service_unavailable": "Скины временно недоступны"
  },
  "general": {
    "product_display_name": "SteamBooster"
  }
}
```

`build.ts`: copy `booster-addfunds/build.ts` and change: bundle name `booster-skins-${version}.js`; sidecar `booster-skins-${version}.meta.json`; CSS inputs `src/components/skins-badge.css` and `src/components/skins-offers.css` with defines `__SB_SKINS_BADGE_CSS__`, `__SB_SKINS_OFFERS_CSS__`; keep `__SB_PLUGIN_VERSION__`, `__SB_PRODUCTION__`, `__SB_FRONT_ORIGIN__`; same watch logic. Create placeholder CSS files with a scoped comment so the build can run before Task 6.

- [ ] **Step 4: Extend the strings generator for `skins`**

In `scripts/gen-strings.ts`:
- Add `SKINS_JSON = join(REPO_ROOT, 'packages', 'booster-skins', 'strings', 'ru.json')`.
- Add `SKINS_ALLOWED = new Set(['skins', 'general'])`.
- Extend `PluginNamespace` with `'skins'`.
- Read/validate/emit the skins dict exactly like the other three packages.
- Update the file header comments and the general-consistency list.
- Output `packages/booster-skins/src/generated/messages.ts`.

Run `bun run scripts/gen-strings.ts` from the repo root.

- [ ] **Step 5: Update root package test script and package docs**

`booster-plugins/package.json` test script becomes:

```json
"test": "bun test --cwd packages/booster-checkout && bun test --cwd packages/booster-addfunds && bun test --cwd packages/booster-rateaccount && bun test --cwd packages/booster-skins"
```

Add a `booster-skins` row to the README package table (`Web` context, `Ui, Steam, Configs, Bus, Pages, Net`) and a short layout/strings note in `CLAUDE.md` (packages list and the per-package `skins` + `general` namespaces).

- [ ] **Step 6: Run the targeted tests and the generator idempotence check**

Run:
`bun --cwd packages/booster-skins test tests/plugin-meta.test.ts tests/url-patterns.test.ts tests/urls.test.ts tests/i18n.test.ts`
Expected: PASS.

Run `bun run scripts/gen-strings.ts` twice; the second run must leave `git diff` empty for generated files.

- [ ] **Step 7: Build the package**

Run: `bun --cwd packages/booster-skins run build`
Expected: `out/booster-skins-0.1.0.js` + `out/booster-skins-0.1.0.meta.json`; no build errors.

- [ ] **Step 8: Commit**

```bash
git add packages/booster-skins scripts/gen-strings.ts package.json README.md CLAUDE.md \
  docs/superpowers/specs/2026-12-09-skins-plugin-design.md \
  docs/superpowers/plans/2026-12-09-skins-plugin.md
git commit -m "feat(skins): scaffold plugin package and strings"
```

---

### Task 2: API types and `sb.net` client

**Files:**
- Create: `packages/booster-skins/src/lib/types.ts`
- Create: `packages/booster-skins/src/lib/api.ts`
- Test: `packages/booster-skins/tests/api.test.ts`

**Interfaces:**
- Produces: `AppId = 730 | 570`.
- Produces: `SummaryEntry`, `SkinSticker`, `SkinLot`, `LotsPage`, `BusinessErrorCode`, `CreateOrderOutcome`.
- Produces: `SkinsApi` with `getPaymentId()`, `getServiceItem(paymentId)`, `getSummary(appid, names, paymentId)`, `getLots(appid, name, page, paymentId)`, `createOrder(input)`.
- Produces: `createSkinsApi(net: NetApi): SkinsApi`.
- Produces: `toSkinLot(raw: unknown): SkinLot | null` (exported for tests).

- [ ] **Step 1: Write the failing API tests**

Create `packages/booster-skins/tests/api.test.ts` with a fake `NetApi` that records `{url, init}` and returns a configurable `{status, ok, json, text}`. Assertions:

```ts
const summary = { success: true, data: { 'AK-47 | Nightwish (Factory New)': { min_price_rub: 6800, count: 3 } } };
// getSummary(730, ['AK-47 | Nightwish (Factory New)'], 'pk-sbp')
// → URL contains appid=730, names%5B%5D=..., payment_id=pk-sbp
// → returns { 'AK-47 | Nightwish (Factory New)': { minPriceRub: 6800, count: 3 } }

const lots = { success: true, data: { items: [{ item_id: '123', float: '0.017588643000000000', paintseed: 254, paintindex: 1203, phase: null, stickers: [{ img: 'https://x/s.png', market_hash_name: 'Sticker | x' }], img: 'https://x/i.png', rarity_color: 'eb4b4b', price_rub: 6800 }], page: 1, has_more: false } };
// getLots → itemId '123', float preserved as string, sticker marketHashName, hasMore false

// createOrder success: { success: true, redirectUrl: 'https://pay/x', uid: 'u1' } → { kind: 'ok', ... }
// createOrder price_changed: { success: false, error: 'price_changed', message: 'Цена изменилась', data: { price_rub: 7020 } }
// → { kind: 'business', code: 'price_changed', priceRub: 7020, message: 'Цена изменилась' }
// 429 JSON {success:false,message:'Слишком частые запросы'} → { kind: 'http', status: 429, message: ... }
// fetch throw → { kind: 'transport', message: ... }

// getPaymentId: data [{type:'paypalych-card'},{type:'pk-sbp'}] → 'pk-sbp'; only card → null
// getServiceItem: data.items[0].id 12656 → 12656; empty items → null
```

- [ ] **Step 2: Run the API test to verify it fails**

Run: `bun --cwd packages/booster-skins test tests/api.test.ts`
Expected: FAIL — modules missing.

- [ ] **Step 3: Implement `src/lib/types.ts`**

Define exactly:

```ts
export type AppId = 730 | 570;
export interface SummaryEntry { minPriceRub: number; count: number; }
export interface SkinSticker { img: string | null; marketHashName: string | null; }
export interface SkinLot {
  itemId: string;
  float: string | null;
  paintseed: number | null;
  paintindex: number | null;
  phase: string | null;
  stickers: SkinSticker[];
  img: string | null;
  rarityColor: string | null;
  priceRub: number;
}
export interface LotsPage { items: SkinLot[]; page: number; hasMore: boolean; }
export type BusinessErrorCode =
  | 'item_unavailable' | 'price_changed' | 'trade_url_invalid'
  | 'cannot_buy' | 'temporarily_unavailable';
export type CreateOrderOutcome =
  | { kind: 'ok'; redirectUrl: string; uid: string }
  | { kind: 'business'; code: BusinessErrorCode; message: string; priceRub?: number }
  | { kind: 'http'; status: number; message: string }
  | { kind: 'transport'; message: string };
export interface SkinsApi {
  getPaymentId(): Promise<string | null>;
  getServiceItem(paymentId: string): Promise<number | null>;
  getSummary(appid: AppId, names: readonly string[], paymentId: string): Promise<Record<string, SummaryEntry>>;
  getLots(appid: AppId, name: string, page: number, paymentId: string): Promise<LotsPage | null>;
  createOrder(input: {
    itemId: number; paymentId: string; tradeUrl: string; lotId: string; priceRub: number;
  }): Promise<CreateOrderOutcome>;
}
```

- [ ] **Step 4: Implement `src/lib/api.ts`**

`createSkinsApi(net)`:
- helper `getJson(url)` and `postJson(url, body)` using `net.fetch` with `Accept: application/json`; POST uses `Content-Type: application/json`.
- `getPaymentId`: GET `PAYMENTS_API`; parse `data` array; accept `type` (boosted) or `value` fallback; return first id ending `-sbp`; skip `*-card`; `null` on any failure.
- `getServiceItem`: GET `${SERVICES_SKINS_API}?paymentId=...`; parse `data.items[0].id`; validate number; `null` otherwise.
- `getSummary`: build `URLSearchParams` with `appid`, repeated `names[]`, `payment_id`; GET; on `success:true` parse each entry with numeric `min_price_rub`/`count`; return `{}` on any failure (the page shows no badge).
- `getLots`: build `URLSearchParams` with `appid`, `name`, `page`, `payment_id`; GET; on `success:true` parse items via `toSkinLot`; return `{items,page,hasMore}`; `null` on any failure.
- `createOrder`: POST body `{ itemId, paymentId, account: tradeUrl, lot_id: lotId, price_rub: priceRub }`; parse:
  - 2xx + `success:true` + non-empty `redirectUrl` → ok (also accept `data.redirectUrl`/`data.uid` fallback);
  - 2xx + `success:false` + known `error` → business (include `data.price_rub` only for `price_changed` when finite);
  - non-2xx → http with `message` or `HTTP <status>`;
  - throw → transport.
- `toSkinLot(raw)`: require an object; `item_id` string or finite number → string; `price_rub` finite number; optional fields validated/coerced: `float` string|null, `paintseed` finite number|null, `paintindex` finite number|null, `phase` string|null, `stickers` array mapped to `{img: https string|null, marketHashName: string|null}` (ignore other keys), `img` https string|null, `rarity_color` string|null; return null on missing item id/price.
- Never retry POST; one `net.fetch` call per invocation.

- [ ] **Step 5: Run the API tests**

Run: `bun --cwd packages/booster-skins test tests/api.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/booster-skins/src/lib/types.ts packages/booster-skins/src/lib/api.ts packages/booster-skins/tests/api.test.ts
git commit -m "feat(skins): add backend api client"
```

---

### Task 3: SSR hash-name mapping service

**Files:**
- Create: `packages/booster-skins/src/lib/ssr-map.ts`
- Test: `packages/booster-skins/tests/ssr-map.test.ts`

**Interfaces:**
- Produces: `ItemDescription { marketHashName: string; bucketGroupId: string | null; localizedName: string }`.
- Produces: `SsrMapService { ensureLoaded(): Promise<void>; searchNames(): Map<string,string>; itemDescription(appid: AppId, pathname?: string): ItemDescription | null; refresh(): void }`.
- Produces: `createSsrMapService(deps?: { win?: SsrWindow; fetchImpl?: typeof fetch; now?: () => number }): SsrMapService`.
- Produces: `parseQueryData(json: string): QueryState | null` and `extractSearchMap(data: QueryState): Map<string,string>` and `extractItemDescription(data: QueryState, appid: AppId): ItemDescription | null` (exported for tests).

- [ ] **Step 1: Write the failing SSR map tests**

Create `packages/booster-skins/tests/ssr-map.test.ts`:

```ts
const searchQuery = JSON.stringify({ queries: [{
  queryKey: ['market_search', { appid: 730 }],
  state: { data: { pages: [{ results: [{
    strHash: 'AK-47 | Nightwish (Factory New)',
    asset_description: { market_bucket_group_id: 'G123' },
  }] }] } },
}] });

const itemQuery = JSON.stringify({ queries: [{
  queryKey: ['market', 'description', 730, 'G123'],
  state: { data: {
    market_hash_name: 'AK-47 | Nightwish (Factory New)',
    market_bucket_group_id: 'G123',
    name: 'AK-47 | Nightwish (Factory New)',
    market_name: 'AK-47 | Nightwish (Factory New)',
  } },
}] });

test('search query data maps bucket ids to exact hash names', async () => {
  const svc = createSsrMapService({ win: { SSR: { renderContext: { queryData: searchQuery } } } });
  await svc.ensureLoaded();
  expect(svc.searchNames().get('G123')).toBe('AK-47 | Nightwish (Factory New)');
});

test('item description resolves the exact name and localized name', async () => {
  const svc = createSsrMapService({ win: { SSR: { renderContext: { queryData: itemQuery } } } });
  await svc.ensureLoaded();
  expect(svc.itemDescription(730)).toEqual({
    marketHashName: 'AK-47 | Nightwish (Factory New)',
    bucketGroupId: 'G123',
    localizedName: 'AK-47 | Nightwish (Factory New)',
  });
});

test('falls back to a same-origin fetch parsing valve-ssr-data', async () => {
  const html = `<script type="application/json" id="valve-ssr-data">${JSON.stringify({ renderContext: { queryData: searchQuery } })}</script>`;
  const svc = createSsrMapService({
    win: {},
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => html }),
  });
  await svc.ensureLoaded();
  expect(svc.searchNames().get('G123')).toBe('AK-47 | Nightwish (Factory New)');
});

test('missing/malformed data yields empty/null, never throws', async () => {
  const svc = createSsrMapService({ win: { SSR: { renderContext: { queryData: '{' } } } });
  await svc.ensureLoaded();
  expect(svc.searchNames().size).toBe(0);
  expect(svc.itemDescription(730)).toBeNull();
});
```

Also assert the 30 s cache: a fake `now` and a fetch counter; second call within 30 s does not refetch.

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun --cwd packages/booster-skins test tests/ssr-map.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement `src/lib/ssr-map.ts`**

- `readQueryData()`: prefer `win.SSR?.renderContext?.queryData`; if it's a string, `JSON.parse`; if it's already an object, use it. If absent, read `document.getElementById('valve-ssr-data')?.textContent` and parse `.renderContext.queryData`. If still absent and `fetchImpl` is available, `await fetchImpl(location.href, { credentials: 'same-origin' })`, parse the returned HTML with a `DOMParser` or a small `<script ... id="valve-ssr-data">` extractor, then `JSON.parse` the script content and `.renderContext.queryData`.
- The service exposes sync readers (`searchNames`, `itemDescription`) plus
  `ensureLoaded(): Promise<void>`. The page awaits `ensureLoaded()` once before
  reading; `ensureLoaded` tries `window.SSR`, then the `#valve-ssr-data` script,
  then the same-origin fetch, and never throws. The tests call
  `await svc.ensureLoaded()` before reading.
- `extractSearchMap`: find `queries[]` with `queryKey[0] === 'market_search'`; flatten `state.data.pages[].results[]`; key = `asset_description.market_bucket_group_id`; value = `strHash` (fallback `asset_description.market_hash_name`); skip invalid.
- `extractItemDescription`: find `queryKey[0] === 'market' && queryKey[1] === 'description'`; data `market_hash_name`/`market_bucket_group_id`/`name`/`market_name`; return. When more than one description query exists, prefer the one whose `market_bucket_group_id` equals the `G…` segment of `pathname`, or whose `market_hash_name`/`name` appears in the path; otherwise use the first. Fallback: find `market_item_search` page listings' `description` and use its `market_hash_name`/`market_bucket_group_id`/`market_name`; localizedName from `name`/`market_name` or the path segment. Fallback path: if `pathname` has `/market/listings/<appid>/<segment>` and segment is not `G...`, `decodeURIComponent` and use it as both hash/localized, bucket null.
- Cache by `location.href` for 30 s using `now` (default `Date.now`); `refresh()` clears.
- `ensureLoaded`: if cache fresh, no-op; else try SSR, then fetch, then mark attempted; never throws.

- [ ] **Step 4: Run the SSR map tests**

Run: `bun --cwd packages/booster-skins test tests/ssr-map.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/booster-skins/src/lib/ssr-map.ts packages/booster-skins/tests/ssr-map.test.ts
git commit -m "feat(skins): map steam rows to market hash names"
```

---

### Task 4: Trade URL fetch, validation and cache

**Files:**
- Create: `packages/booster-skins/src/lib/trade-url.ts`
- Test: `packages/booster-skins/tests/trade-url.test.ts`

**Interfaces:**
- Produces: `TRADE_URL_RE: RegExp`.
- Produces: `parseTradeUrlFromHtml(html: string): string | null`.
- Produces: `TradeUrlService { get(steamId: string | null): Promise<string | null>; invalidate(steamId: string | null): Promise<void> }`.
- Produces: `createTradeUrlService(deps: { configs: Pick<ConfigsApi, 'read'|'write'>; fetchImpl?: typeof fetch }): TradeUrlService`.

- [ ] **Step 1: Write the failing trade URL tests**

Create `packages/booster-skins/tests/trade-url.test.ts` with a fake configs map and fake fetch:

```ts
const html = `<input type="text" id="trade_offer_access_url" value="https://steamcommunity.com/tradeoffer/new/?partner=123456789&amp;token=AbCdEf-1">`;

test('parses the privacy input and decodes &amp;', () => {
  expect(parseTradeUrlFromHtml(html)).toBe('https://steamcommunity.com/tradeoffer/new/?partner=123456789&token=AbCdEf-1');
});

test('rejects wrong token/order, http, extra params, and overlong urls', () => {
  expect(parseTradeUrlFromHtml('<input id="trade_offer_access_url" value="https://steamcommunity.com/tradeoffer/new/?token=x&partner=1">')).toBeNull();
  expect(parseTradeUrlFromHtml('<input id="trade_offer_access_url" value="https://steamcommunity.com/tradeoffer/new/?partner=1&token=a%20b">')).toBeNull();
  expect(parseTradeUrlFromHtml('<input id="trade_offer_access_url" value="http://steamcommunity.com/tradeoffer/new/?partner=1&token=a">')).toBeNull();
});

test('caches per steam id and invalidates', async () => {
  // fetch returns the html once; second get(steamId) must not fetch again
  // invalidate then get must fetch again
});

test('login page / missing field returns null and is not cached', async () => {
  // fetch returns a login HTML without the input; get('1') === null; config map empty
  // no steam id: returns the URL but does not write a cache entry
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun --cwd packages/booster-skins test tests/trade-url.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement `src/lib/trade-url.ts`**

- `TRADE_URL_RE = /^https:\/\/steamcommunity\.com\/tradeoffer\/new\/\?partner=\d+&token=[\w-]+$/`.
- `parseTradeUrlFromHtml`:
  - Use `DOMParser` when available (`new DOMParser().parseFromString(html, 'text/html')`), find `#trade_offer_access_url` as `HTMLInputElement`, read `.value`; decode `&amp;` is handled by the DOM.
  - Fallback regex for environments without DOMParser: find `<input ... id="trade_offer_access_url" ...>` and `value="..."`; decode `&amp;`.
  - Trim; validate regex and `length <= 99`; return or null.
- Config name `trade_urls`; shape `Record<string, string>`.
- `get(steamId)`:
  - if `steamId` and cached string valid → return it;
  - `fetchImpl(TRADE_PRIVACY_URL, { credentials: 'same-origin', redirect: 'follow' })`; if `!ok` → null; `text()`; parse; if valid and `steamId`, write cache; return.
  - catch → null.
- `invalidate(steamId)`: if no id, no-op; read cache object, delete key, write; catch ignore.
- Do not log the URL/token (PII/security).

- [ ] **Step 4: Run the trade URL tests**

Run: `bun --cwd packages/booster-skins test tests/trade-url.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/booster-skins/src/lib/trade-url.ts packages/booster-skins/tests/trade-url.test.ts
git commit -m "feat(skins): read and cache steam trade url"
```

---

### Task 5: Web→Main bridge and Main companion

**Files:**
- Create: `packages/booster-skins/src/lib/bridge.ts`
- Create: `packages/booster-skins/src/main/install.ts`
- Test: `packages/booster-skins/tests/bridge.test.ts`
- Test: `packages/booster-skins/tests/main-install.test.ts`

**Interfaces:**
- Produces: `TOPICS` (paymentOpen, paymentResult, tradeSettings, whoamiRequest, whoamiResponse).
- Produces: `isSafeExternalUrl(url: string): boolean`.
- Produces: `SkinsBridge { openPayment(url: string): Promise<boolean>; openTradeSettings(): void; whoami(): Promise<string | null>; dispose(): void }`.
- Produces: `createSkinsBridge(bus: BusApi, opts?: { timeoutMs?: number }): SkinsBridge`.
- Produces: `installSkinsMain(ctx: PluginContext): Promise<() => void>`.

- [ ] **Step 1: Write the failing bridge tests**

Create `packages/booster-skins/tests/bridge.test.ts` with a fake bus that records subscribers and can fire them:

```ts
test('openPayment publishes and resolves true on a matching result', async () => {
  const p = bridge.openPayment('https://pay.example/x');
  // capture published {reqId,url}; fire TOPICS.paymentResult {reqId, ok:true}
  expect(await p).toBe(true);
});

test('openPayment resolves false on timeout', async () => {
  const b = createSkinsBridge(bus, { timeoutMs: 1 });
  expect(await b.openPayment('https://pay.example/x')).toBe(false);
});

test('whoami returns the response steamId or null on timeout', async () => { ... });

test('isSafeExternalUrl rejects http, userinfo, ports, non-ascii and >2048', () => {
  expect(isSafeExternalUrl('https://pay.example/x')).toBe(true);
  expect(isSafeExternalUrl('http://pay.example/x')).toBe(false);
  expect(isSafeExternalUrl('https://user:pass@pay.example/x')).toBe(false);
  expect(isSafeExternalUrl('https://pay.example:8443/x')).toBe(false);
  expect(isSafeExternalUrl('https://pay.example/ы')).toBe(false);
  expect(isSafeExternalUrl('https://pay.example/' + 'a'.repeat(2040))).toBe(false);
});
```

- [ ] **Step 2: Run the bridge test to verify it fails**

Run: `bun --cwd packages/booster-skins test tests/bridge.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement `src/lib/bridge.ts`**

- `TOPICS` constant with the names above.
- `isSafeExternalUrl`: `https:` only, ≤2048, ASCII printable, `new URL` parse, no username/password, no explicit port.
- `createSkinsBridge(bus, opts)`:
  - `timeoutMs` default 5000.
  - `nextReqId()` unique string (`Date.now().toString(36)` + counter + random).
  - Subscribe once to `paymentResult` and `whoamiResponse`; route by `reqId` to a pending map. Keep unsubscribe handles; `dispose` resolves all pending false/null and unsubscribes.
  - `openPayment(url)`: if `!isSafeExternalUrl(url)` resolve false; else publish `{reqId, url}` and wait.
  - `openTradeSettings()`: publish `{}`.
  - `whoami()`: publish `{reqId}` and wait; response `steamId` string/non-empty or null.
- No retries; a timeout is a false/null result.

- [ ] **Step 4: Write the failing Main companion tests**

Create `packages/booster-skins/tests/main-install.test.ts`:

```ts
function makeCtx() {
  // sb.lifecycle.ready, sb.bus (fake with fire), sb.ui.openExternalWindow (records opts,
  // returns { setUrl, close, on(event,cb){...} })
  // LL.skins.payment_window_title/taskbar available via import
}
test('opens the payment window and reuses it with setUrl', async () => {
  // fire paymentOpen {reqId, url: 'https://pay.example/a'}
  // expect openExternalWindow called with id skins_payment, title from LL
  // fire again with /b → expect setUrl('/b'), no second open
  // expect paymentResult ok:true
});
test('rejects an unsafe url and reports failure without opening', async () => { ... });
test('opens the fixed trade settings url', async () => { ... });
test('answers whoami with the current steam id', async () => { ... });
test('teardown unsubscribes and closes the handle', async () => { ... });
```

- [ ] **Step 5: Run the Main companion test to verify it fails**

Run: `bun --cwd packages/booster-skins test tests/main-install.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 6: Implement `src/main/install.ts`**

- `await ctx.sb.lifecycle.ready()`.
- `let handle: OpenExternalWindowHandle | null = null`.
- `openPayment(reqId, url)`:
  - if `!isSafeExternalUrl(url)`: publish `paymentResult {reqId, ok:false, error:'unsafe-url'}`, return.
  - if handle: `handle.setUrl(url)`, publish ok.
  - else: `await ctx.sb.ui.openExternalWindow({ id: 'skins_payment', url, title: LL.skins.payment_window_title(), taskbarTitle: LL.skins.payment_window_taskbar() })`; set handle; `handle.on('close', () => { handle = null; })`; publish ok.
  - catch: log warn, publish `{reqId, ok:false, error:String(e)}`.
- Subscribe to `TOPICS.paymentOpen`; payload `{reqId,url}` validated as strings.
- Subscribe to `TOPICS.tradeSettings`; call
  `openExternalWindow({ id: 'skins_trade_settings', url: TRADE_PRIVACY_URL,
  title: LL.skins.trade_settings_title(), taskbarTitle:
  LL.skins.trade_settings_taskbar() })`.
- Subscribe to `TOPICS.whoamiRequest`; respond `{reqId, steamId: ctx.sb.steam.getCurrentUser()?.steamId ?? null}`.
- Return cleanup: unsubscribe all; close handle; set null.

- [ ] **Step 7: Run both tests**

Run: `bun --cwd packages/booster-skins test tests/bridge.test.ts tests/main-install.test.ts`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add packages/booster-skins/src/lib/bridge.ts packages/booster-skins/src/main/install.ts packages/booster-skins/tests/bridge.test.ts packages/booster-skins/tests/main-install.test.ts
git commit -m "feat(skins): add web-to-main payment bridge"
```

---

### Task 6: Badge and offers DOM components

**Files:**
- Create: `packages/booster-skins/src/components/skins-badge.ts`
- Create: `packages/booster-skins/src/components/skins-badge.css`
- Create: `packages/booster-skins/src/components/skins-offers.ts`
- Create: `packages/booster-skins/src/components/skins-offers.css`
- Test: `packages/booster-skins/tests/skins-badge.test.ts`
- Test: `packages/booster-skins/tests/skins-offers.test.ts`

**Interfaces:**
- Produces: `buildSkinsBadge(input: { priceRub: number; count: number }): HTMLElement`.
- Produces: `ensureSkinsBadgeStyles(): void` and `removeSkinsBadgeStylesIfUnused(): void`.
- Produces: `SkinsOffersOptions { lots: readonly SkinLot[]; shown: number; minPriceRub: number | null; count: number; busyItemId: string | null; hasMore: boolean; loadingMore: boolean; onBuy(lot: SkinLot): void; onShowMore(): void }`.
- Produces: `buildSkinsOffers(opts: SkinsOffersOptions): HTMLElement`.
- Produces: `ensureSkinsOffersStyles(): void` and `removeSkinsOffersStylesIfUnused(): void`.
- Produces: `formatFloat(value: string | null): string | null`.

- [ ] **Step 1: Write the failing component tests**

`tests/skins-badge.test.ts`:

```ts
test('badge renders brand text and count title', () => {
  const el = buildSkinsBadge({ priceRub: 6800, count: 3 });
  expect(el.className).toBe('booster-skins-badge');
  expect(el.textContent).toContain('SteamBooster');
  expect(el.textContent).toContain('6800');
  expect(el.getAttribute('title')).toContain('3');
  expect(el.getAttribute('aria-label')).toContain('3');
});
test('styles are injected once and removed when unused', () => { ... });
```

`tests/skins-offers.test.ts`:

```ts
test('formats float to 8 decimals and trims zeros', () => {
  expect(formatFloat('0.017588643000000000')).toBe('0.01758864');
  expect(formatFloat('0.100000000000000000')).toBe('0.1');
  expect(formatFloat(null)).toBeNull();
});

test('renders the first N lots, price, float, pattern and stickers', () => {
  const root = buildSkinsOffers({ lots: [lotA, lotB], shown: 1, count: 2, minPriceRub: 6800, busyItemId: null, hasMore: false, loadingMore: false, onBuy: () => {}, onShowMore: () => {} });
  expect(root.id).toBe('booster-skins-offers');
  expect(root.querySelectorAll('[data-sb-lot]')).toHaveLength(1);
  expect(root.textContent).toContain('0.01758864');
  expect(root.textContent).toContain('Паттерн');
  expect(root.textContent).toContain('6800');
});

test('buy button passes the clicked lot and disabled while busy', () => {
  const seen: string[] = [];
  const root = buildSkinsOffers({ ...opts, busyItemId: '123', onBuy: (lot) => seen.push(lot.itemId) });
  const btn = root.querySelector<HTMLButtonElement>('[data-sb-buy]')!;
  expect(btn.disabled).toBe(true);
  // another lot not busy is enabled and clicking calls onBuy
});

test('never injects untrusted html/image urls', () => {
  const root = buildSkinsOffers({ ...opts, lots: [{ ...lotA, img: 'javascript:alert(1)', stickers: [{ img: 'javascript:x', marketHashName: '<img>' }] }] });
  expect(root.innerHTML).not.toContain('javascript:');
  expect(root.textContent).toContain('<img>');
});
```

- [ ] **Step 2: Run the component tests to verify they fail**

Run: `bun --cwd packages/booster-skins test tests/skins-badge.test.ts tests/skins-offers.test.ts`
Expected: FAIL — modules missing.

- [ ] **Step 3: Implement the components**

- CSS imports use `with { type: 'text' }` + `declare const __SB_SKINS_*_CSS__` fallback exactly like `edition-offer-chip.ts`.
- Badge: `div.booster-skins-badge`, text `LL.skins.badge_text({ price: priceRub })`, `title`/`aria-label` `LL.skins.badge_title({ count })`. Styles inject `<style id="booster-skins-badge-style">`; removal when `document.querySelectorAll('.booster-skins-badge').length === 0`.
- Offers: root `div#booster-skins-offers.booster-skins-offers`; header `LL.skins.offers_title()` + count/min price; list `[data-sb-lot]` for `lots.slice(0, shown)`; each row:
  - left stripe with `rarity_color` sanitized to `/^[0-9a-fA-F]{6}$/`;
  - img only if `https:`; `alt=''`, `loading='lazy'`;
  - float via `formatFloat`; pattern via `LL.skins.pattern_label({ seed })` only if `paintseed` finite and >0; phase text if non-null;
  - stickers: up to 4 `img` with https src + `title=marketHashName`; `+N` text;
  - price `LL.skins.offers_min_price`? Use plain `{price} ₽` with a `formatRub` helper; no hardcoded `₽`? It is a currency symbol, not Cyrillic; but use a helper. The string can be generated: `LL.skins.buy()` for button; price numeric + ` ₽` is okay as a currency literal? The `no-hardcoded-ru` guard flags Cyrillic; `₽` is a symbol, not Cyrillic. Fine.
  - button `data-sb-buy`, `disabled` if `busyItemId === lot.itemId`, click calls `onBuy(lot)`.
  - `Показать ещё` button if `hasMore || shown < lots.length`; disabled if `loadingMore`; click `onShowMore`.
- Use `textContent` for all API strings; no `innerHTML` with data.

- [ ] **Step 4: Run the component tests**

Run: `bun --cwd packages/booster-skins test tests/skins-badge.test.ts tests/skins-offers.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/booster-skins/src/components packages/booster-skins/tests/skins-badge.test.ts packages/booster-skins/tests/skins-offers.test.ts
git commit -m "feat(skins): add badge and lot list components"
```

---

### Task 7: Search/catalog page mod

**Files:**
- Create: `packages/booster-skins/src/lib/dom.ts`
- Create: `packages/booster-skins/src/pages/search.ts`
- Test: `packages/booster-skins/tests/search-page.test.ts`

**Interfaces:**
- Produces: `waitForElement<T>(selector, signal, timeoutMs?): Promise<T|null>` and `waitForElementBy<T>(predicate, signal, timeoutMs?)` (copy from addfunds).
- Produces: `mountSearchPage(page: PageContext, deps: SearchPageDeps): Promise<(() => void) | void>`.
- `SearchPageDeps { api: SkinsApi; ssr: SsrMapService; paymentId: string; watchDom?: (cb: () => void) => () => void }`.

- [ ] **Step 1: Write the failing search page tests**

Create `packages/booster-skins/tests/search-page.test.ts` with happy-dom rows:

```html
<a href="https://steamcommunity.com/market/listings/730/G1">
  <div>AK-47 | Nightwish</div><span>От 6 800 ₽</span>
</a>
<a href="https://steamcommunity.com/market/listings/730/G2"><span>От 100 ₽</span></a>
```

Fake `ssr.searchNames()` → `Map([['G1','AK-47 | Nightwish (Factory New)']])` (no G2). Fake API `getSummary` records args and returns `{ 'AK-47 | Nightwish (Factory New)': { minPriceRub: 6800, count: 3 } }`.

Assertions:
- `getSummary` called with `730`, `['AK-47 | Nightwish (Factory New)']`, `'pk-sbp'`;
- G1 row contains `.booster-skins-badge` with 6800/3; G2 has none;
- badge is inside the row `<a>` (clicking follows native link);
- second `mountSearchPage` run with a different URL clears badges and re-fetches;
- teardown removes badges/style/observer/unsubscribes;
- if `getSummary` returns `{}`, no badges.

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun --cwd packages/booster-skins test tests/search-page.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement `src/pages/search.ts`**

- `mount` registers a `run(url)` function and an `onUrlChange` subscription. `runId` increments; an internal `AbortController` aborts the previous run. `run`:
  1. `await waitForElement('a[href*="/market/listings/"]', signal, 5000)`; if null, return.
  2. `await ssr.ensureLoaded()`; map = `ssr.searchNames()`.
  3. Scan all `a[href*="/market/listings/"]`; parse appid from `/market/listings/(730|570)/` and bucket id from the last path segment; skip if no map entry; group `Map<AppId, Set<name>>`.
  4. For each appid group, `api.getSummary(appid, names, paymentId)`; catch and treat `{}`.
  5. For each row with a summary entry and no badge: `ensureSkinsBadgeStyles()`; find the native price element (`span` whose text matches `/^От\s/` and contains `₽`) and append the badge to its parent; else append to the row's inner `div`/root; set `row.dataset.sbSkinsName`.
  6. `watchDom` default: `new MutationObserver` on `document.body`, debounced 150 ms; call `decorate()` again (only unknown rows; 30 s summary cache in page module).
  7. On URL change: abort old run, remove badges, `run(newUrl)`.
  8. Cleanup: abort, clear badges, remove styles if unused, disconnect observer, unsubscribe.
- The page module keeps a `summaryCache: Map<string, SummaryEntry>` keyed by `${appid}:${name}` with a 30 s timestamp; no duplicate requests for the same name within 30 s.
- Never call `getSummary` for names not resolved; never guess.
- If `paymentId` is null, the install layer won't register the page; but the page can defensively return.

- [ ] **Step 4: Run the search page tests**

Run: `bun --cwd packages/booster-skins test tests/search-page.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/booster-skins/src/lib/dom.ts packages/booster-skins/src/pages/search.ts packages/booster-skins/tests/search-page.test.ts
git commit -m "feat(skins): decorate market search rows"
```

---

### Task 8: Item page, lot list and buy flow

**Files:**
- Create: `packages/booster-skins/src/pages/item.ts`
- Test: `packages/booster-skins/tests/item-page.test.ts`

**Interfaces:**
- Produces: `mountItemPage(page: PageContext, deps: ItemPageDeps): Promise<(() => void) | void>`.
- `ItemPageDeps { api: SkinsApi; ssr: SsrMapService; tradeUrl: TradeUrlService; bridge: SkinsBridge; paymentId: string; itemId: number; watchDom?: (cb: () => void) => () => void; getUserConfig?: () => { loggedIn: boolean; steamId: string | null } }`.

- [ ] **Step 1: Write the failing item page tests**

Create `packages/booster-skins/tests/item-page.test.ts` with a happy-dom item page fixture:

```html
<div id="content">
  <h2>AK-47 | Nightwish (Factory New)</h2>
  <div class="purchase-panel">
    <table><tr><td>67,93 руб.</td></tr></table>
    <a data-accent-color="green" href="...?buy=1">Купить</a>
  </div>
  <h2>Медиана цен</h2>
</div>
```

Fake deps: `ssr.itemDescription` returns the exact name; `api.getSummary` returns one entry; `api.getLots` returns lots; `tradeUrl.get` returns a valid URL; `bridge.openPayment` resolves true; `getUserConfig` returns `{loggedIn:true, steamId:'765...'}`.

Assertions:
- block mounts after the purchase panel (structural anchor) and contains 10 lots max;
- lot row shows float/pattern/stickers/price;
- click `Купить` → `createOrder` called with `{itemId,paymentId,tradeUrl,lotId,priceRub}` of the clicked lot; `bridge.openPayment` called with `redirectUrl`;
- login false → no POST; `LL.skins.login_required` shown;
- `tradeUrl.get` null → no POST; `bridge.openTradeSettings` called;
- `price_changed` updates the row's price and shows new price; no second POST;
- `item_unavailable` removes the row/refreshes; no retry;
- `onUrlChange` item A → B: old block removed, new `getLots` called with B's name;
- timeout outcome → `LL.skins.timeout` shown; `createOrder` called once;
- block not mounted when `getLots` returns null/empty.

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun --cwd packages/booster-skins test tests/item-page.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement `src/pages/item.ts`**

- `mount` starts `run(url)` and subscribes to `onUrlChange`; same `runId`/AbortController pattern as search.
- `run`:
  1. `await ssr.ensureLoaded()`; `desc = ssr.itemDescription(appid, url.pathname)`; if null, return.
  2. `await waitForElementBy(findAnchor, signal, 5000)`:
     - primary: find the first `table` whose closest panel contains `a[data-accent-color="green"]`; return the panel container;
     - fallback: find `h2` whose text equals `desc.localizedName`; return its summary container.
     If null, log warn and return.
  3. `const [summary, page1] = await Promise.all([api.getSummary(appid,[name],paymentId), api.getLots(appid,name,1,paymentId)])`; if no lots, return.
  4. State: `lots = page1.items`, `shown = Math.min(10, lots.length)`, `page = 1`, `busyItemId = null`, `loadingMore = false`.
  5. Render `buildSkinsOffers` into a container; insert after anchor; id guard.
  6. Handlers:
     - `onBuy(lot)`: busy guard; login gate via `getUserConfig` (default reads `window.UserConfig`); if not logged in, toast `LL.skins.login_required`, return; `tradeUrl.get(steamId)`; if null, toast `LL.skins.trade_url_missing`, `bridge.openTradeSettings()`, return; `busyItemId=lot.itemId` re-render; `outcome = await api.createOrder(...)`; handle:
       - ok → `await bridge.openPayment(outcome.redirectUrl)`; if false toast `LL.skins.window_open_failed`;
       - business `price_changed` → update `lot.priceRub`/summary min, toast `LL.skins.price_changed({old,new})`; re-render;
       - `item_unavailable` → remove lot from `lots`, toast `LL.skins.item_unavailable`; if empty, remove block;
       - `trade_url_invalid` → `tradeUrl.invalidate(steamId)`, toast, `bridge.openTradeSettings()`;
       - `cannot_buy` → toast `LL.skins.cannot_buy({message})`;
       - `temporarily_unavailable` → toast `LL.skins.temporarily_unavailable`;
       - `http` 429 → toast `LL.skins.rate_limited`; 422/400 → toast the backend `message`;
       - `transport` → toast `LL.skins.timeout`;
       - finally `busyItemId=null`; re-render.
     - `onShowMore`: if `shown < lots.length`, `shown += 10`; else if `page1.hasMore` and !loadingMore, fetch next page, append, `page++`, `shown += 10`; re-render.
  7. `watchDom` re-mounts the block if React removed it (debounced); keep state.
  8. `onUrlChange`: abort old run, remove block, `run(newUrl)`.
  9. Cleanup: abort, remove block, remove styles if unused, unsubscribe.
- Use `textContent`; no untrusted `innerHTML`.
- Toasts: a small fixed-position `div.booster-skins-toast` appended to body, auto-remove after 5 s; tests can query it. No modal.
- `getUserConfig` default:
  ```ts
  const cfg = (window as any).UserConfig;
  return { loggedIn: cfg?.logged_in === true && typeof cfg.steamid === 'string' && cfg.steamid !== '0', steamId: cfg?.steamid ?? null };
  ```
  If loggedIn but steamId missing, call `bridge.whoami()`; if still null, proceed with `null` (fetch trade URL, no cache).
- `formatRub` helper in `lot-format`? Keep in component/page; no hardcoded URL.

- [ ] **Step 4: Run the item page tests**

Run: `bun --cwd packages/booster-skins test tests/item-page.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/booster-skins/src/pages/item.ts packages/booster-skins/tests/item-page.test.ts
git commit -m "feat(skins): add item page lots and buy flow"
```

---

### Task 9: Install, plugin registration and page wiring

**Files:**
- Create: `packages/booster-skins/src/install.ts`
- Modify: `packages/booster-skins/src/index.ts`
- Test: `packages/booster-skins/tests/install.test.ts`

**Interfaces:**
- Produces: `installSkinsWeb(ctx: PluginContext): Promise<() => void>`.
- Produces: `installSkinsMain(ctx: PluginContext): Promise<() => void>` (from Task 5).
- `index.ts` branches on `ctx.contextKind`.

- [ ] **Step 1: Write the failing install tests**

Create `packages/booster-skins/tests/install.test.ts` with a fake `PluginContext`:
- `sb.lifecycle.ready`, `sb.pages.register` records registrations, `sb.net.fetch` returns payment/service responses, `sb.bus`, `sb.configs`, `sb.steam`, `sb.ui`.
- Test: `installSkinsWeb` resolves paymentId and itemId, registers exactly two pages (`skins-item`, `skins-search`), and returns a cleanup.
- Test: no SBP method → no pages registered; no service item → no pages registered.
- Test `selectInstaller(kind)` from `install.ts`:
  ```ts
  import { ContextKind } from '@steambalance/booster-framework';
  expect(selectInstaller(ContextKind.Web)).toBe(installSkinsWeb);
  expect(selectInstaller(ContextKind.Main)).toBe(installSkinsMain);
  ```
- Test cleanup unregisters page handles (fake handles record `unregister`).

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun --cwd packages/booster-skins test tests/install.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement `src/install.ts`**

- Re-export `installSkinsMain` from `./main/install` at the top of `src/install.ts` so `index.ts` can import both installers from `./install`.
- `selectInstaller(kind: ContextKind): (ctx) => Promise<() => void>` returns `installSkinsMain` for Main, `installSkinsWeb` otherwise.
- `installSkinsWeb(ctx)`:
  - `await ctx.sb.lifecycle.ready()`.
  - `const api = createSkinsApi(ctx.sb.net)`.
  - `const paymentId = await api.getPaymentId(); if (!paymentId) return () => {};`
  - `const itemId = await api.getServiceItem(paymentId); if (itemId == null) return () => {};`
  - `const ssr = createSsrMapService(); const tradeUrl = createTradeUrlService({ configs: ctx.sb.configs }); const bridge = createSkinsBridge(ctx.sb.bus);`
  - `const itemHandle = ctx.sb.pages.register({ name:'skins-item', match:{ url: (u) => isItemPage(u) }, mount: (page) => mountItemPage(page, { api, ssr, tradeUrl, bridge, paymentId, itemId }) });`
  - `const searchHandle = ctx.sb.pages.register({ name:'skins-search', match:{ url: (u) => isSearchPage(u) }, mount: (page) => mountSearchPage(page, { api, ssr, paymentId }) });`
  - `return () => { itemHandle.unregister(); searchHandle.unregister(); bridge.dispose(); };`
- `isItemPage(u)`: `hostname === 'steamcommunity.com' && /^\/market\/listings\/(730|570)\//.test(u.pathname)`.
- `isSearchPage(u)`: `hostname === 'steamcommunity.com' && (u.pathname === '/market/search' || u.pathname === '/market/' || u.pathname === '/market')`; appid filter is done by row parsing.
- No page registration if the service/payment is unavailable.

- [ ] **Step 4: Replace `src/index.ts` with the real branch**

```ts
import { ContextKind, Capability, type PluginContext } from '@steambalance/booster-framework';
import { installSkinsMain, installSkinsWeb } from './install';
import { SKINS_URL_PATTERNS } from './url-patterns';

declare const sb: { plugins: { register: (m: unknown) => void } };
declare const __SB_PLUGIN_VERSION__: string;

sb.plugins.register({
  id: 'booster-skins',
  version: __SB_PLUGIN_VERSION__,
  apiVersion: 1,
  displayName: 'SteamBalance — Skins',
  contextKinds: [ContextKind.Web, ContextKind.Main],
  urlPatterns: SKINS_URL_PATTERNS,
  capabilities: [
    Capability.Ui, Capability.Steam, Capability.Configs,
    Capability.Pages, Capability.Net, Capability.Bus,
  ],
  async init(ctx: PluginContext): Promise<() => void> {
    if (ctx.contextKind === ContextKind.Main) return await installSkinsMain(ctx);
    return await installSkinsWeb(ctx);
  },
});
```

- [ ] **Step 5: Run install tests and the whole package suite**

Run:
`bun --cwd packages/booster-skins test tests/install.test.ts`
Expected: PASS.

Run:
`bun --cwd packages/booster-skins test`
Expected: PASS (all tests).

- [ ] **Step 6: Commit**

```bash
git add packages/booster-skins/src/install.ts packages/booster-skins/src/index.ts packages/booster-skins/tests/install.test.ts
git commit -m "feat(skins): wire pages and plugin entrypoints"
```

---

### Task 10: Build smoke, production flags, docs and final verification

**Files:**
- Create: `packages/booster-skins/tests/prod-build-flags.test.ts` (copy `booster-addfunds/tests/prod-build-flags.test.ts`, change paths/bundle name/defines; assert no `.map`, bundle contains `#booster-skins-offers{` and not `__SB_SKINS_OFFERS_CSS__`).
- Modify: `packages/booster-skins/README.md` (create a short package README: purpose, contexts, capabilities, build/test commands, no polling/no card, main companion rationale).
- Ensure `trade_settings_title`/`trade_settings_taskbar` are used by the Main companion (they are in the Task 1 strings).
- Modify: `booster-plugins/docs/superpowers/specs/2026-12-09-skins-plugin-design.md` only if implementation deviates; otherwise no change.

- [ ] **Step 1: Write the failing production build test**

Copy the addfunds prod-build-flags test; change `ADDFUNDS_ROOT` → `SKINS_ROOT`, bundle `booster-skins-${version}.js`; run `SB_PRODUCTION=1 bun run build.ts` via `spawnSync` with env; assert the bundle exists, no `.map`, contains `#booster-skins-offers{`, does not contain `__SB_SKINS_OFFERS_CSS__`.

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun --cwd packages/booster-skins test tests/prod-build-flags.test.ts`
Expected: FAIL if CSS define/bundle name is wrong; otherwise pass.

- [ ] **Step 3: Fix build defines and CSS placeholders**

Ensure `build.ts` defines `__SB_SKINS_BADGE_CSS__` and `__SB_SKINS_OFFERS_CSS__` from `loadCss` and that components use the `typeof __SB_...__ !== 'undefined' ? ... : RAW` pattern. Ensure the CSS files contain at least `.booster-skins-badge{}` / `#booster-skins-offers{}` so the prod assertion is stable.

- [ ] **Step 4: Run the full verification**

Run:
- `bun run scripts/gen-strings.ts`
- `bun --cwd packages/booster-skins test`
- `bun --cwd packages/booster-skins run build`
- `bun run test` (root; all packages)
- `bun run build` (root; all packages)
Expected: all green; new bundle and sidecar present; no hardcoded-string/url guard failures.

- [ ] **Step 5: Manual dev smoke (operator-assisted)**

1. Ensure `steambooster-dev.exe` + testserver are running with sibling paths.
2. The testserver must discover `booster-skins` and include it in `requiredPlugins`; its manifest must carry `contextKinds: ['web','main']`, `grantedCapabilities` incl. `bus`, `allowedHosts: [FRONT_HOST]`.
3. Open a CS2 market item page in Steam's embedded browser; verify:
   - our block appears after the native purchase panel, lots show float/price;
   - clicking «Купить» with a valid trade URL opens the SBP payment window;
   - the market page remains open and no polling requests are made;
   - a logged-out page shows no purchase (login message), no POST.
4. Open `/market/search?appid=730`; verify badges on mapped rows only; click follows the native row link.
5. Navigate item A → item B in-page; verify the block reloads for B and never offers A's lots.
6. Test a Dota 2 item page (`appid=570`).

- [ ] **Step 6: Commit**

```bash
git add packages/booster-skins README.md docs/superpowers/specs/2026-12-09-skins-plugin-design.md
git commit -m "test(skins): verify production build and document plugin"
```

---

## Final Acceptance Checklist

- [ ] `bun --cwd packages/booster-skins test` is green.
- [ ] `bun run test` at the monorepo root is green.
- [ ] `bun run build` produces `out/booster-skins-<version>.js` + `.meta.json`.
- [ ] No hardcoded Cyrillic outside generated strings; no URL literals outside `src/urls.ts`.
- [ ] Plugin meta: web+main, bus, allowed host, whole-site community pattern.
- [ ] `POST /api/services/skins` body uses `lot_id = item.id`, `price_rub` from the clicked lot, and `account = tradeUrl`.
- [ ] No polling, no card method, no auto-retry on POST, no reservation/no-refund copy.
- [ ] Search badges only for exact SSR-resolved names; unresolved rows untouched.
- [ ] Item block re-renders on `onUrlChange`; buy flow uses the current lot.
- [ ] Main companion opens/reuses the payment window and the fixed trade-settings page.
- [ ] No C++/injector changes required.
