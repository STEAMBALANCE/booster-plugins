// Business-facing URLs owned by this plugin. Per project convention plugins
// hardcode their own URLs here; framework code never hardcodes URLs.
//
// The front-end ORIGIN is build-parameterised so a dev-channel release can
// point the plugin at a test front-end without that host appearing as a
// literal in the repo (`release.ts --front-url <url>`). Absent an override
// every constant below resolves byte-identically to production.

// Injected by build.ts via bun's `define`. Declared (not imported) because
// the identifier does not exist outside a bundled build — the `typeof`
// guard below keeps that from throwing.
declare const __SB_FRONT_ORIGIN__: string | undefined;

/** Production front-end. The default for every build that passes no override. */
const PROD_FRONT_ORIGIN = 'https://steambalance.cc';

function resolveFrontOrigin(): string {
  // Bundled path — bun's `define` substitutes a string literal here.
  const fromDefine =
    typeof __SB_FRONT_ORIGIN__ === 'string' ? __SB_FRONT_ORIGIN__ : '';
  // Non-bundled path — build.ts (feeding the define) and plugin-meta.ts
  // (allowedHosts) import this module in the Bun runtime, where release.ts
  // has exported SB_FRONT_URL.
  const fromEnv =
    typeof process !== 'undefined' ? (process.env?.['SB_FRONT_URL'] ?? '') : '';
  return (fromDefine || fromEnv || PROD_FRONT_ORIGIN).replace(/\/+$/, '');
}

/** Origin (scheme + host) every business URL below is built from. */
export const FRONT_ORIGIN = resolveFrontOrigin();

/** Bare host of FRONT_ORIGIN — must reach the signed manifest's
 *  `allowedHosts` or every sb.net call fails the native host gate
 *  (see plugin-meta.ts). */
export const FRONT_HOST = new URL(FRONT_ORIGIN).host;

/** Service descriptor for the skins service (availability, item lookup). */
export const SERVICES_SKINS_API = `${FRONT_ORIGIN}/api/services/skins`;

/** Min-price summary for the market_hash_names visible on a Steam page. */
export const MARKET_SUMMARY_API = `${FRONT_ORIGIN}/api/booster/market/summary`;

/** Paginated lots for one exact market_hash_name (item-page offer block). */
export const MARKET_LOTS_API = `${FRONT_ORIGIN}/api/booster/market/lots`;

/** Payment methods list, fetched via sb.net; the client keeps only *-sbp. */
export const PAYMENTS_API = `${FRONT_ORIGIN}/api/payments`;

/** Steam trade-offer privacy page, opened in the main window so the user can
 *  create/fix their trade URL (never caller-supplied). */
export const TRADE_PRIVACY_URL = 'https://steamcommunity.com/my/tradeoffers/privacy';
