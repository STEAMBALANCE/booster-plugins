// Search / catalog page mod (`/market/search`, `/market/`, `/market`).
//
// It adds one small min-price badge per visible row — and nothing else. The
// badge lives INSIDE Steam's native row <a>, so a click follows the native link
// to the item page; this module never attaches a click handler.
//
// Two hard rules shape everything below:
// - a row is decorated only when its exact `market_hash_name` came out of
//   Steam's own query state (SsrMapService: the live React Query cache, so
//   rows added by infinite scroll or another sort order resolve too) AND the
//   backend returned a summary entry. An unresolved row is skipped, never
//   guessed from localized text.
// - a CS2 row is a bucket group (every exterior and StatTrak™ / Souvenir
//   version of a finish) and Steam's name for it is one arbitrary version.
//   The row asks for every version of the group (lib/variants.ts) and shows
//   the cheapest one, which is what Steam's own «from» price means.
// - names are grouped per appid (`/market/` mixes apps and `summary` is
//   appid-scoped); the API client splits long name lists into requests.
// - when Steam shows the row's price in rubles and our min price is higher,
//   the badge is hidden (re-checked on every pass, since Steam may re-render
//   its price). Any other wallet currency is not comparable — always shown.
//
// Idempotency: a row is skipped when it already carries a badge; React
// re-renders are picked up by a debounced MutationObserver that re-runs the
// same decorate pass. Answers are cached for SUMMARY_TTL_MS per `appid:name`
// — including "no lots", and across in-search URL changes (filters, sort,
// view: Steam re-renders the same items) — so a re-render never re-requests a
// name the backend already answered for; a failed request caches nothing.
//
// Perceived latency:
// - a row whose name was never asked for is asked for at once, and shows a
//   skeleton pill in the badge's place from the very mutation that brought it
//   (before its serialized pass runs); the badge replaces it in place, and a
//   row that ends up without a badge (or whose request failed) drops it;
// - only a FAILED name is throttled (SUMMARY_FLOOR_MS per name, retried once
//   by a timer, later only by mutations), so a down backend is not polled;
// - links that are not result rows (Steam's search-box suggestions, anything
//   without a Steam price in it) are never touched;
// - an in-search URL change (filters, paging) does not wipe the badges: React
//   swaps the rows, and a badge whose row now links elsewhere is pruned;
// - nothing is inserted before React has hydrated the rows (lib/hydration);
// - the «Только предметы от SteamBooster» filter hides every row without our
//   badge and drives Steam's infinite scroll itself, within a budget and one
//   step at a time: no new page while loaded rows still wait for their answers
//   (see refreshFilter). Rows the backend never answered for are reported as
//   such («Повторить»), not as «nothing found»;
// - on teardown (the user clicked a row and left the search page) the badges
//   stay until Steam removes the old rows itself — the URL changes on click,
//   long before the item page replaces the list (lib/dom.ts' lingerUntilDetached).
//
// The URL subscription is a DEP, not a global: the injected `sb` object only
// publishes `plugins.register`, so the installer (Task 9) must hand the page
// `ctx.sb.context.onUrlChange`. Without it the page still decorates; it simply
// does not react to in-match URL changes.

import type { PageContext } from '@steambalance/booster-framework/api-types';
import {
  BADGE_CLASS, BADGE_OWN_SELECTOR, BADGE_SKELETON_CLASS, buildSkinsBadge,
  buildSkinsBadgeSkeleton, ensureSkinsBadgeStyles, removeSkinsBadgeStylesIfUnused,
} from '../components/skins-badge';
import { addSbpMark, removeSbpMark } from '../components/sbp-mark';
import {
  FILTERING_ATTR, HIDDEN_ATTR, HOLD_ATTR, ONLY_OURS_ID, SHOWN_ATTR, STATUS_ID, VEIL_ATTR, buildOnlyOursStatus,
  buildOnlyOursToggle, ensureOnlyOursStyles, removeOnlyOursStyles, renderOnlyOursStatus,
  setOnlyOursBusy, type OnlyOursStatus,
} from '../components/only-ours-toggle';
import { lingerUntilDetached, waitForElement } from '../lib/dom';
import { canTouch, waitForHydration } from '../lib/hydration';
import type { SsrMapService } from '../lib/ssr-map';
import type { AppId, SkinsApi, SummaryEntry } from '../lib/types';
import { expandGroupNames } from '../lib/variants';
import { ONLY_OURS_STORAGE_KEY, SHOWCASE_ATTR } from './home-showcase';

/** `sb.context.onUrlChange` — subscribe returns the unsubscribe. */
export type UrlChangeSource = (cb: (url: string) => void) => () => void;

export interface SearchPageDeps {
  api: SkinsApi;
  ssr: SsrMapService;
  /** SBP method. A string is already resolved (empty = return early, never
   *  call the backend). A promise lets the page show its loading state at
   *  once while availability is still being asked for; null/empty from it
   *  means the service is unavailable and the page removes everything. */
  paymentId: string | Promise<string | null>;
  /** Optimistic until paymentId settles, then limited to games on sale. */
  isAvailable?: (appid: AppId) => boolean;
  /** Seam for tests: replaces the default debounced MutationObserver. */
  watchDom?: (cb: () => void) => () => void;
  /** `ctx.sb.context.onUrlChange` from the installer. Absent → no URL handling. */
  onUrlChange?: UrlChangeSource;
  /** Clock seam for the summary-request floor. */
  now?: () => number;
  /** Timer seam for the retry once the request floor is over; returns a
   *  cancel function. Defaults to setTimeout. */
  schedule?: (cb: () => void, ms: number) => () => void;
  /** How long badges may outlive a teardown while Steam still shows the old
   *  rows (see lingerUntilDetached). */
  lingerMs?: number;
  /** Where the «only SteamBooster» checkbox state lives; defaults to
   *  localStorage (an unavailable storage just means "off, not remembered"). */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  /** Seam: make Steam's infinite scroll load its next page. The default moves
   *  the load-more trigger off screen for a frame and back, which is what
   *  Steam's observer reacts to (it fires on entering the viewport only). */
  nudgeLoadMore?: (trigger: HTMLElement) => void | Promise<void>;
  /** Seam: whether Steam's load-more trigger is on screen. */
  inView?: (el: HTMLElement) => boolean;
  /** How long the first run waits for rows (the watcher picks up later ones). */
  rowTimeoutMs?: number;
  /** The game's cheapest lot in whole rubles (null = unknown / no lots). With
   *  it, the filter's status says no row below it can be ours and offers to
   *  start Steam's list from that price. Absent → no such hint. */
  minPrice?: (appid: AppId) => Promise<number | null>;
  /** Seam: in-app navigation to another search URL (default: pushState +
   *  popstate, which Steam's router follows without a reload). */
  navigate?: (url: string) => void;
}

const ONLY_OURS_KEY = ONLY_OURS_STORAGE_KEY;
/** With the filter on, how many result rows the page may load by itself
 *  without finding a new row of ours before it pauses and asks the user
 *  («Искать дальше»): keeps a filtered sort like "price ascending" from
 *  paging through the whole market. Five Steam pages. */
export const AUTO_SCAN_ROWS = 150;
/** After a nudge, how long Steam gets to append the next page before the
 *  results count as exhausted. */
export const NUDGE_SETTLE_MS = 4000;

function defaultInView(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  // Not rendered (held): Steam's observer cannot see it either.
  if (rect.width === 0 && rect.height === 0) return false;
  const height = globalThis.innerHeight || document.documentElement.clientHeight;
  return rect.top < height && rect.bottom >= 0;
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 16);
  });
}

async function defaultNudgeLoadMore(trigger: HTMLElement): Promise<void> {
  const spacer = document.createElement('div');
  spacer.setAttribute('aria-hidden', 'true');
  spacer.style.cssText = 'grid-column:1/-1;height:200vh;pointer-events:none';
  // Before our status block too, so «searching» does not jump off screen.
  const before = trigger.previousElementSibling?.id === STATUS_ID ? trigger.previousElementSibling : trigger;
  trigger.parentElement?.insertBefore(spacer, before);
  try {
    await nextFrame();
    await nextFrame();
  } finally {
    spacer.remove();
  }
}

function defaultNavigate(url: string): void {
  history.pushState(history.state, '', url);
  dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
}

/** Steam's price filter in the search URL: kopecks, with the currency code
 *  (5 = RUB) the amounts are in. */
const PRICE_MIN_PARAM = 'price_min';
const PRICE_MAX_PARAM = 'price_max';
const PRICE_CURRENCY_PARAM = 'price_currency';
const RUB_CURRENCY = '5';

/** The game the results page is for (`?appid=`), when it is one of ours. */
function resultsAppid(url: string): AppId | null {
  try {
    const appid = new URL(url).searchParams.get('appid');
    return appid === '730' ? 730 : appid === '570' ? 570 : null;
  } catch {
    return null;
  }
}

/** A ruble bound of Steam's price filter in the URL, in rubles; null = none
 *  (or in another currency). */
function urlPriceRub(url: string, param: string): number | null {
  try {
    const params = new URL(url).searchParams;
    const raw = params.get(param);
    if (raw === null || params.get(PRICE_CURRENCY_PARAM) !== RUB_CURRENCY) return null;
    const kopecks = Number(raw);
    return Number.isFinite(kopecks) ? kopecks / 100 : null;
  } catch {
    return null;
  }
}

/** The same search, Steam's list starting from `rub` rubles. */
export function withMinPrice(url: string, rub: number): string {
  const next = new URL(url);
  next.searchParams.set(PRICE_MIN_PARAM, String(Math.round(rub * 100)));
  next.searchParams.set(PRICE_CURRENCY_PARAM, RUB_CURRENCY);
  return next.href;
}

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** The filter bar lives on the results page only (the market home has no
 *  result list to filter). */
function isResultsUrl(url: string): boolean {
  try {
    return new URL(url).pathname === '/market/search';
  } catch {
    return false;
  }
}

const ROW_SELECTOR = 'a[href*="/market/listings/"]';
/** `/market/listings/<appid>/<bucket group id>` — relative or absolute. */
const LISTING_RE = /\/market\/listings\/(730|570)\/([^/?#]+)/;
const BADGE_SELECTOR = `.${BADGE_CLASS}`;
const SKELETON_SELECTOR = `.${BADGE_SKELETON_CLASS}`;
const NAME_ATTR = 'data-sb-skins-name';
/** The row href a badge was computed for: React may reuse a row anchor for
 *  another item, and such a badge must not stay on it. */
const HREF_ATTR = 'data-sb-skins-href';
const LINGER_MS = 10_000;
// Currency markers Steam prints next to an amount. The ruble spellings use
// unicode escapes (not UI strings): U+0440 U+0443 U+0431 is the ruble
// abbreviation, optionally with a Latin "p" as its first letter.
// Case-sensitive on purpose (ISO codes must not match words like "Try"); the
// abbreviation needs its period and no letter right before it (not "Rubin").
const RUB_MARKER_RE = /\u20bd|(?<!\p{L})[\u0440\u0420pP]\u0443\u0431\./u;
// Every Steam wallet currency must be here: a row whose price is not
// recognized is not a result row, and a page without result rows gets no
// badges and no filter. Short letter signs (Rp, RM, kr, …) and the ZAR «R»
// need no letter on either side, so item names («RMR», «Krakow») never match.
const CURRENCY_MARKER_RE = new RegExp(
  RUB_MARKER_RE.source
  + '|[$\\u20ac\\u00a3\\u00a5\\u20b4\\u20b8\\u20a9\\u20b9\\u20ba\\u20ab\\u20aa\\u20b1\\u20a1\\u0e3f]|z\\u0142|R\\$'
  + '|(?<!\\p{L})(?:Rp|RM|kr|TL|SR|KD|QR|Br|S/\\.)(?!\\p{L})|(?<!\\p{L})R(?=\\s?\\d)'
  + '|\\b(?:USD|EUR|GBP|CNY|JPY|UAH|KZT|BRL|TRY|PLN|CHF|CAD|AUD|RUB|NOK|SEK|KRW|INR|CLP|PEN|COP|MXN|ARS'
  + '|IDR|MYR|PHP|SGD|THB|VND|TWD|HKD|NZD|ZAR|SAR|AED|ILS|KWD|QAR|CRC|UYU|BYN)\\b',
  'u',
);
const ROW_TIMEOUT_MS = 5000;
const DEBOUNCE_MS = 150;
/** How long an answer stands. Steam re-renders the same items into fresh
 *  rows on every filter, sort or view change; re-asking for them each time
 *  only burns the backend's rate limit (one CS2 row is ~15 names). */
export const SUMMARY_TTL_MS = 5 * 60_000;
const SUMMARY_FLOOR_MS = 3000;

interface RowTarget {
  row: HTMLElement;
  appid: AppId;
  /** Steam's name for the row (one version of the group). */
  name: string;
  /** Every name of the row's group, `name` first. */
  names: string[];
}

interface CachedSummary {
  at: number;
  /** null = the backend answered and has no lots for this name. */
  entry: SummaryEntry | null;
}

/** Cheapest version and total count over a group's answered names. */
export function aggregateSummary(entries: readonly (SummaryEntry | null)[]): SummaryEntry | null {
  let result: SummaryEntry | null = null;
  for (const entry of entries) {
    if (!entry || entry.count <= 0) continue;
    result = result === null
      ? { minPriceRub: entry.minPriceRub, count: entry.count }
      : {
        minPriceRub: Math.min(result.minPriceRub, entry.minPriceRub),
        count: result.count + entry.count,
      };
  }
  return result;
}

function defaultSchedule(cb: () => void, ms: number): () => void {
  const timer = setTimeout(cb, ms);
  return () => clearTimeout(timer);
}

function isSearchUrl(url: string): boolean {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return false;
  }
  return pathname === '/market/search' || pathname === '/market/' || pathname === '/market';
}

function defaultWatchDom(cb: () => void): () => void {
  const target = document.body ?? document.documentElement;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const observer = new MutationObserver(() => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      cb();
    }, DEBOUNCE_MS);
  });
  observer.observe(target, { childList: true, subtree: true });
  return () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    observer.disconnect();
  };
}

function parseRow(row: HTMLElement): { appid: AppId; segment: string } | null {
  const match = LISTING_RE.exec(row.getAttribute('href') ?? '');
  if (!match) return null;
  return { appid: match[1] === '730' ? 730 : 570, segment: match[2] };
}

/** Malformed percent-encoding yields '' (never a map key) instead of a throw. */
function decodeSlug(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return '';
  }
}

function looksLikePrice(text: string | null): boolean {
  return !!text && /\d/.test(text) && CURRENCY_MARKER_RE.test(text);
}

/** Steam's native price column, found structurally (UI-locale independent):
 *  the innermost element whose text holds a digit and a currency marker. Our
 *  own badge also prints a price, so it is never considered. Null when the row
 *  shape changed — the caller then falls back to the row's own container. */
function findPriceElement(row: HTMLElement): HTMLElement | null {
  // One synchronous pass reads every row several times (watcher, filter,
  // decorate); Steam cannot re-render in between, so the scan is memoized
  // until the next microtask. Our own badge never counts, so inserting it
  // does not change the answer.
  if (!priceMemo) {
    priceMemo = new Map();
    queueMicrotask(() => { priceMemo = null; });
  }
  const cached = priceMemo.get(row);
  if (cached !== undefined) return cached;
  const found = scanPriceElement(row);
  priceMemo.set(row, found);
  return found;
}

let priceMemo: Map<HTMLElement, HTMLElement | null> | null = null;

/** The LAST match wins: Steam prints the price after the item name in both
 *  views, and a name may itself look like a price («Ramz1kBO$$ | 2019»). */
function scanPriceElement(row: HTMLElement): HTMLElement | null {
  const own = (el: Element): boolean => !el.closest(BADGE_OWN_SELECTOR);
  let found: HTMLElement | null = null;
  for (const el of row.querySelectorAll<HTMLElement>('*')) {
    if (!own(el) || !looksLikePrice(el.textContent)) continue;
    const nested = [...el.children].some((c) => own(c) && looksLikePrice(c.textContent));
    if (!nested) found = el;
  }
  return found;
}

const SUGGESTION_SELECTOR = '[role="option"], [role="listbox"]';

/** A results row, as opposed to any other listing link: Steam's search-box
 *  suggestions (role=option items in a listbox) link to listings too but show
 *  no price, so a badge there would claim "cheaper" against nothing. A link
 *  is a row only when Steam prints a price in it. */
/** Ours to manage: anything outside the search-box suggestions (those
 *  pills belong to pages/suggestions.ts) and the home showcase (its cards
 *  carry badges of its own, pages/home-showcase.ts). */
function inResults(el: Element): boolean {
  return el.closest(SUGGESTION_SELECTOR) === null && el.closest(`[${SHOWCASE_ATTR}]`) === null;
}

/** Our badges / pills / row marks on the page, minus the suggestions'. */
function ownInResults<T extends Element>(selector: string): T[] {
  return [...document.querySelectorAll<T>(selector)].filter(inResults);
}

export function isResultRow(row: HTMLElement): boolean {
  if (row.closest(SUGGESTION_SELECTOR) || row.querySelector(SUGGESTION_SELECTOR)) return false;
  return findPriceElement(row) !== null;
}

/** Steam's own min price as shown on the row. `rub: null` means the price is
 *  in another currency (or not a readable ruble amount) — not comparable. */
export interface SteamRowPrice {
  rub: number | null;
}

/** Parse Steam's price label in any UI language («От 1 344,00 ₽», «835,78 руб.»,
 *  «From $0.05»). Only ruble labels yield a number: any leading non-digit text
 *  is dropped, digit-group spaces (incl. NBSP / narrow NBSP) are removed and
 *  the decimal comma becomes a dot. */
export function parseSteamPrice(text: string): SteamRowPrice {
  if (!RUB_MARKER_RE.test(text)) return { rub: null };
  const amount = text
    .replace(RUB_MARKER_RE, '')
    .replace(/^\D+/, '')
    .replace(/[\s\u00a0\u202f]/g, '')
    .replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(amount)) return { rub: null };
  const rub = Number(amount);
  return Number.isFinite(rub) ? { rub } : { rub: null };
}

/** Hide the badge only when Steam shows a ruble price and ours is higher;
 *  any other currency (or an unreadable price) always shows it. */
export function shouldShowBadge(minPriceRub: number, steam: SteamRowPrice | null): boolean {
  if (!steam || steam.rub === null) return true;
  return minPriceRub <= steam.rub;
}

function rowSteamPrice(row: HTMLElement): SteamRowPrice | null {
  const price = findPriceElement(row);
  return price ? parseSteamPrice((price.textContent ?? '').trim()) : null;
}

export function startSearchPage(
  page: PageContext,
  deps: SearchPageDeps,
): { ready: Promise<void>; cleanup: () => void } | undefined {
  const { api, ssr } = deps;
  const now = deps.now ?? Date.now;
  const schedule = deps.schedule ?? defaultSchedule;
  const inView = deps.inView ?? defaultInView;
  const nudgeLoadMore = deps.nudgeLoadMore ?? defaultNudgeLoadMore;
  if (typeof deps.paymentId === 'string' && !deps.paymentId) return;
  /** Never rejects; null = the service is unavailable. */
  const paymentReady: Promise<string | null> = Promise.resolve(deps.paymentId)
    .then((id) => id || null, () => null);

  const summaryCache = new Map<string, CachedSummary>();
  /** Run id that already retried an empty map with one forced fetch. */
  let emptyMapRetriedFor = -1;
  /** When each `appid:name` was last asked for. A name is asked again only
   *  once SUMMARY_FLOOR_MS has passed since (a successful answer is cached,
   *  so this only ever throttles failed names). Never-asked names go out at
   *  once. */
  const attemptedAt = new Map<string, number>();
  /** Failed requests per name: the floor timer retries a name by itself only
   *  after its first failure, so a backend that stays down is not polled. */
  const failures = new Map<string, number>();
  /** Cancels the pass queued for the end of the floor; null when none. */
  let cancelFloorRetry: (() => void) | null = null;
  let runId = 0;
  let runController: AbortController | null = null;
  let activeSignal: AbortSignal = page.signal;
  let currentUrl = page.url.href;
  let disposed = false;
  /** React owns the rows (see lib/hydration): until then nothing of ours
   *  goes into the page — not even from the watcher. */
  let hydrated = false;
  /** The hydration wait timed out: React is not coming for this markup, so
   *  the per-element check (filter panel) is skipped too. */
  let hydrationGaveUp = false;
  /** Decorate passes are serialized so two overlapping triggers cannot issue
   *  the same request twice or insert two badges into one row. */
  let chain: Promise<void> = Promise.resolve();
  const storage = deps.storage === undefined ? defaultStorage() : deps.storage;
  let onlyOurs = false;
  try {
    onlyOurs = storage?.getItem(ONLY_OURS_KEY) === '1';
  } catch {
    onlyOurs = false;
  }
  /** Filter paging budget: the result-row count and our visible-row count
   *  when it was last reset (filter on, new search, «Искать дальше», or a
   *  newly found row of ours). */
  let scanFrom = 0;
  let visibleAtReset = 0;
  /** Result-row count at the last nudge (-1: none since the last reset) and
   *  when it happened: one nudge per page, and a nudge Steam did not answer
   *  with more rows means the results are over. */
  let nudgedAtRows = -1;
  let nudgedAt = 0;
  let cancelSettle: (() => void) | null = null;
  /** Run id whose first decorate pass has finished: until then the rows'
   *  names may not even be known, so the filter still counts as searching. */
  let settledRun = -1;
  /** The checkbox and status blocks this mount built: teardown removes only
   *  these, never a newer mount's. */
  const ownUi = new WeakSet<Element>();
  /** Our cheapest lot per game, once asked for (null: unknown / no lots). */
  const floors = new Map<AppId, number | null>();
  const navigate = deps.navigate ?? defaultNavigate;
  /** Ask for the game's price floor once per mount; the answer re-renders
   *  the status. */
  function floorOf(appid: AppId): number | null {
    if (!deps.minPrice) return null;
    if (!floors.has(appid)) {
      floors.set(appid, null);
      void Promise.resolve()
        .then(() => deps.minPrice!(appid))
        .then((rub) => {
          floors.set(appid, typeof rub === 'number' && rub > 0 ? rub : null);
          if (!disposed && rub) safeRefreshFilter();
        }, () => undefined);
    }
    return floors.get(appid) ?? null;
  }
  /** The floor to offer: rows below it are loaded (none of them can be ours),
   *  Steam's list does not start from it yet, and its max price allows it. */
  function offeredFloor(cheapestRub: number | null): number | null {
    const appid = resultsAppid(currentUrl);
    const floor = appid === null ? null : floorOf(appid);
    if (floor === null || cheapestRub === null || cheapestRub >= floor) return null;
    if ((urlPriceRub(currentUrl, PRICE_MIN_PARAM) ?? 0) >= floor) return null;
    const max = urlPriceRub(currentUrl, PRICE_MAX_PARAM);
    if (max !== null && max < floor) return null;
    return floor;
  }
  const onFloor = (): void => {
    const appid = resultsAppid(currentUrl);
    const floor = appid === null ? null : floors.get(appid) ?? null;
    if (floor === null) return;
    try {
      navigate(withMinPrice(currentUrl, floor));
    } catch {
      return;
    }
    // Steam's router took the new URL; the page follows it like any other
    // in-search URL change (the framework's own notification is a no-op then).
    handleUrl(globalThis.location?.href ?? currentUrl);
  };
  /** The status block's "Искать дальше" handler, kept stable for re-renders. */
  const onMore = (): void => {
    resetScan(countResultRows());
    safeRefreshFilter();
  };
  /** «Повторить»: names given up on are asked again, from this page on. */
  const onRetry = (): void => {
    failures.clear();
    attemptedAt.clear();
    resetScan(countResultRows());
    safeRefreshFilter();
    void enqueue(activeSignal, runId);
  };

  function cacheKey(appid: AppId, name: string): string {
    return `${appid}:${name}`;
  }

  /** Fresh cache hit, or null when unknown/expired. */
  function lookup(appid: AppId, name: string): CachedSummary | null {
    const cached = summaryCache.get(cacheKey(appid, name));
    if (!cached) return null;
    return now() - cached.at < SUMMARY_TTL_MS ? cached : null;
  }

  function collectRows(names: Map<string, string>): RowTarget[] {
    const targets: RowTarget[] = [];
    for (const row of document.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
      if (!isResultRow(row)) continue;
      // Our home showcase re-uses Steam's card markup and already shows our price.
      if (row.closest(`[${SHOWCASE_ATTR}]`)) continue;
      const parsed = parseRow(row);
      if (!parsed || deps.isAvailable?.(parsed.appid) === false) continue;
      // CS2 slugs are bucket ids; Dota 2 slugs are the URL-encoded hash name,
      // which the SSR map keys by its exact (decoded) form.
      const name = names.get(parsed.segment) ?? names.get(decodeSlug(parsed.segment));
      // No exact name from Steam's own data — skip the row, never guess.
      if (!name) continue;
      targets.push({ row, appid: parsed.appid, name, names: expandGroupNames(parsed.appid, name) });
    }
    return targets;
  }

  /** The row's group summary: undefined while some name is not answered yet
   *  (or its answer expired), null when no version has lots. */
  function rowSummary(target: RowTarget): SummaryEntry | null | undefined {
    const entries: (SummaryEntry | null)[] = [];
    for (const name of target.names) {
      const cached = lookup(target.appid, name);
      if (!cached) return undefined;
      entries.push(cached.entry);
    }
    return aggregateSummary(entries);
  }

  /** A result row's name that is not answered yet and not given up on (a
   *  name that failed twice is no longer retried by itself). "Answered"
   *  ignores the cache TTL: an expired answer is still the last word on that
   *  row until a pass asks again. */
  function isRowWaiting(target: RowTarget): boolean {
    return target.names.some((name) => {
      const key = cacheKey(target.appid, name);
      return !summaryCache.has(key) && (failures.get(key) ?? 0) < 2;
    });
  }

  /** A result row with a name whose request failed twice: the page stopped
   *  asking for it, so the row is hidden for want of an answer, not for want
   *  of an offer. */
  function isRowGivenUp(target: RowTarget): boolean {
    return target.names.some((name) => {
      const key = cacheKey(target.appid, name);
      return !summaryCache.has(key) && (failures.get(key) ?? 0) >= 2;
    });
  }

  /** The filter works only on the results page and only while its checkbox
   *  is on screen: rows never disappear without a visible way back. */
  function filterActive(): boolean {
    return onlyOurs && isResultsUrl(currentUrl) && document.getElementById(ONLY_OURS_ID) !== null;
  }

  function countResultRows(): number {
    let total = 0;
    for (const row of document.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
      if (isResultRow(row)) total += 1;
    }
    return total;
  }

  /** The paging budget starts over, counting from `fromRows` loaded rows. */
  function resetScan(fromRows = 0): void {
    scanFrom = fromRows;
    visibleAtReset = 0;
    nudgedAtRows = -1;
    cancelSettle?.();
    cancelSettle = null;
  }

  /** Steam's load-more trigger: the element after the last result row in
   *  the rows' container (Steam loads the next page when it scrolls in). */
  function loadMoreTrigger(lastRow: HTMLElement | undefined): HTMLElement | null {
    const last = lastRow?.parentElement?.lastElementChild;
    if (!(last instanceof HTMLElement) || last.id === STATUS_ID) return null;
    if (last.matches(ROW_SELECTOR) || last.querySelector(ROW_SELECTOR)) return null;
    return last;
  }

  function clearFilterMarks(): void {
    for (const el of document.querySelectorAll(`[${HIDDEN_ATTR}]`)) el.removeAttribute(HIDDEN_ATTR);
    for (const el of document.querySelectorAll(`[${SHOWN_ATTR}]`)) el.removeAttribute(SHOWN_ATTR);
    for (const el of document.querySelectorAll(`[${FILTERING_ATTR}]`)) el.removeAttribute(FILTERING_ATTR);
    releaseVeil();
    releaseHold();
  }

  function releaseVeil(except: Element | null = null): void {
    for (const el of document.querySelectorAll(`[${VEIL_ATTR}]`)) {
      if (el !== except) el.removeAttribute(VEIL_ATTR);
    }
  }

  function releaseHold(except: Element | null = null): void {
    for (const el of document.querySelectorAll(`[${HOLD_ATTR}]`)) {
      if (el !== except) el.removeAttribute(HOLD_ATTR);
    }
  }

  function nudge(trigger: HTMLElement, total: number): void {
    nudgedAtRows = total;
    nudgedAt = now();
    cancelSettle?.();
    // Re-check once Steam had its chance: no new rows by then = results over.
    cancelSettle = schedule(() => {
      cancelSettle = null;
      if (!disposed) safeRefreshFilter();
    }, NUDGE_SETTLE_MS + 50);
    try {
      void Promise.resolve(nudgeLoadMore(trigger)).catch(() => undefined);
    } catch {
      // A failed nudge just means no auto-loading.
    }
  }

  /**
   * «Only SteamBooster» filter. While on, a result row is shown only when it
   * carries our badge; every other one — no lots, pricier in rubles, no exact
   * name in Steam's data, or still loading — is hidden (a row that is still
   * loading would otherwise flash in and out). A status block after the rows
   * says whether the page is still looking, and the page pages on by itself
   * (Steam's infinite scroll sees no movement once rows are hidden) until
   * AUTO_SCAN_ROWS rows went by without a row of ours; then it pauses and
   * offers «Искать дальше». Anything that is not a result row (suggestions)
   * is never touched.
   */
  function refreshFilter(): void {
    ensureToggle();
    const toggle = document.getElementById(ONLY_OURS_ID);
    if (!filterActive()) {
      clearFilterMarks();
      document.getElementById(STATUS_ID)?.remove();
      if (toggle) setOnlyOursBusy(toggle, false);
      return;
    }
    ensureOnlyOursStyles();
    const targets = new Map(collectRows(ssr.searchNames()).map((t) => [t.row, t]));
    let total = 0;
    let visible = 0;
    let waiting = false;
    let gaveUp = false;
    let lastRow: HTMLElement | undefined;
    /** Steam's cheapest ruble price among the loaded rows. */
    let cheapestRub: number | null = null;
    for (const row of document.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
      if (!isResultRow(row)) {
        row.removeAttribute(HIDDEN_ATTR);
        row.removeAttribute(SHOWN_ATTR);
        continue;
      }
      total += 1;
      lastRow = row;
      const rub = rowSteamPrice(row)?.rub ?? null;
      if (rub !== null && (cheapestRub === null || rub < cheapestRub)) cheapestRub = rub;
      row.parentElement?.setAttribute(FILTERING_ATTR, '');
      if (row.querySelector(BADGE_SELECTOR)) {
        visible += 1;
        row.removeAttribute(HIDDEN_ATTR);
        row.setAttribute(SHOWN_ATTR, '');
        continue;
      }
      row.setAttribute(HIDDEN_ATTR, '');
      row.removeAttribute(SHOWN_ATTR);
      const target = targets.get(row);
      if (target && isRowWaiting(target)) waiting = true;
      else if (target && isRowGivenUp(target)) gaveUp = true;
    }

    // The list was replaced or rows of ours appeared: the budget starts over.
    if (total < scanFrom || visible < visibleAtReset) {
      scanFrom = Math.min(scanFrom, total);
      visibleAtReset = Math.min(visibleAtReset, visible);
    }
    if (visible > visibleAtReset) {
      scanFrom = total;
      visibleAtReset = visible;
    }
    if (nudgedAtRows !== -1 && total > nudgedAtRows) {
      // Steam answered the nudge.
      cancelSettle?.();
      cancelSettle = null;
    }

    const trigger = loadMoreTrigger(lastRow);
    const settling = nudgedAtRows === total && now() - nudgedAt < NUDGE_SETTLE_MS;
    const firstPassPending = settledRun !== runId;
    const ended = nudgedAtRows === total && !settling;
    // Steam re-checks its trigger after every page it renders, so while the
    // trigger is near the screen and new rows are hidden at once it keeps
    // loading by itself: once the budget is spent the trigger is held (not
    // rendered) — even while the last pages' answers are still coming in.
    const exhausted = total - scanFrom >= AUTO_SCAN_ROWS;
    const busy = total === 0 || waiting || settling || firstPassPending;
    // Rows whose answers are still on their way: Steam gets no new page
    // until they are in. It would only add rows to hide (the list jumps on
    // every page) and requests to the backend's rate limit.
    const answersPending = waiting || firstPassPending;
    // A held trigger is not rendered: let it render before asking whether it
    // is on screen (it is held again below if it still has to be).
    if (!exhausted) trigger?.removeAttribute(HOLD_ATTR);
    let status: OnlyOursStatus | null = null;
    const floorRub = offeredFloor(cheapestRub) ?? undefined;
    if (exhausted) {
      status = busy ? { kind: 'searching', hold: true }
        : gaveUp ? { kind: 'failed' } : { kind: 'paused', scanned: total, floorRub };
    } else if (busy) {
      status = answersPending ? { kind: 'searching', hold: true } : { kind: 'searching' };
    } else if (gaveUp) {
      // Not «nothing found»: the backend did not answer for some rows.
      status = { kind: 'failed' };
    } else if (!ended && trigger && inView(trigger)) {
      nudge(trigger, total);
      status = { kind: 'searching' };
    } else if (visible === 0 && (ended || !trigger)) {
      status = { kind: 'none', floorRub };
    }
    if (toggle) setOnlyOursBusy(toggle, status?.kind === 'searching');
    const hold = status !== null && (status.kind !== 'searching' || status.hold === true);
    if (hold && trigger) trigger.setAttribute(HOLD_ATTR, '');
    releaseHold(hold ? trigger : null);
    placeStatus(status, lastRow, trigger);
  }

  /** The status block sits after the last result row, before Steam's
   *  trigger; React appends new rows before the trigger too, so the block is
   *  moved back to the end whenever rows arrived after it. */
  function placeStatus(
    status: OnlyOursStatus | null,
    lastRow: HTMLElement | undefined,
    trigger: HTMLElement | null,
  ): void {
    let el = document.getElementById(STATUS_ID);
    if (!status || !lastRow?.parentElement) {
      el?.remove();
      releaseVeil();
      return;
    }
    // Steam shows its own spinner after the rows while it fetches a page;
    // next to our status that is a second loader for the same wait.
    lastRow.parentElement.setAttribute(VEIL_ATTR, '');
    releaseVeil(lastRow.parentElement);
    if (!el) {
      el = buildOnlyOursStatus();
      ownUi.add(el);
    }
    renderOnlyOursStatus(el, status, onMore, onFloor, onRetry);
    const parent = lastRow.parentElement;
    if (trigger) {
      if (el.nextElementSibling !== trigger) parent.insertBefore(el, trigger);
    } else if (el.previousElementSibling !== lastRow || el.parentElement !== parent) {
      lastRow.after(el);
    }
  }

  /**
   * The left filter panel column («Фильтры», game tabs, filters): the
   * outermost ancestor of Steam's own filter checkbox that holds no result
   * row, whose parent does (the panel and results columns share it).
   */
  function findFilterPanel(): HTMLElement | null {
    const checkbox = document.querySelector<HTMLElement>(`[role="checkbox"]:not(#${ONLY_OURS_ID})`);
    const hasRows = (el: Element): boolean =>
      [...el.querySelectorAll<HTMLElement>(ROW_SELECTOR)].some(isResultRow);
    for (let el = checkbox?.parentElement ?? null; el?.parentElement; el = el.parentElement) {
      if (hasRows(el)) return null;
      if (hasRows(el.parentElement)) return el;
    }
    return null;
  }

  /** At least one CS2 / Dota 2 result row: elsewhere (another game's market)
   *  nothing could ever be ours, so the checkbox would only empty the page. */
  function hasOurAppRows(): boolean {
    return [...document.querySelectorAll<HTMLElement>(ROW_SELECTOR)]
      .some((row) => {
        const parsed = parseRow(row);
        return parsed !== null && deps.isAvailable?.(parsed.appid) !== false && isResultRow(row);
      });
  }

  function ensureToggle(): void {
    const existing = document.getElementById(ONLY_OURS_ID);
    if (!isResultsUrl(currentUrl)) {
      existing?.remove();
      return;
    }
    if (!hasOurAppRows()) {
      // Steam empties the list while it swaps it (sort, filters): the
      // checkbox stays through that, and goes only when rows are back and
      // none of them could be ours.
      if (countResultRows() > 0) existing?.remove();
      return;
    }
    if (existing) return;
    const panel = findFilterPanel();
    let bar: HTMLElement | null | undefined = panel;
    if (!panel) {
      // Narrow window, no filter panel: next to the sort dropdown.
      const first = [...document.querySelectorAll<HTMLElement>(ROW_SELECTOR)].find(isResultRow);
      let combobox: HTMLElement | null = null;
      for (let el = first?.parentElement ?? null; el && !combobox; el = el.parentElement) {
        combobox = el.querySelector<HTMLElement>('div[role="combobox"]');
      }
      bar = combobox?.parentElement;
    }
    // Not into server markup React has not claimed yet (lib/hydration).
    if (!bar || (!hydrationGaveUp && !canTouch(bar))) return;
    ensureOnlyOursStyles();
    const toggle = buildOnlyOursToggle(onlyOurs, (checked) => {
      onlyOurs = checked;
      try {
        storage?.setItem(ONLY_OURS_KEY, checked ? '1' : '0');
      } catch {
        // Not remembered; the filter still applies on this page.
      }
      resetScan(countResultRows());
      safeRefreshFilter();
    }, { compact: !panel });
    ownUi.add(toggle);
    // Under the panel's «Фильтры» heading, above the game tabs.
    const heading = panel?.firstElementChild;
    const before = heading && heading.tagName === 'SPAN' ? heading.nextSibling : bar.firstChild;
    bar.insertBefore(toggle, before);
  }

  function removeOnlyOurs(): void {
    document.getElementById(ONLY_OURS_ID)?.remove();
    document.getElementById(STATUS_ID)?.remove();
    clearFilterMarks();
    removeOnlyOursStyles();
  }


  /** Unanswered and never asked for: a request for it is about to go out. */
  function isUnasked(appid: AppId, name: string): boolean {
    return !attemptedAt.has(cacheKey(appid, name)) && !lookup(appid, name);
  }

  function hasUnaskedName(target: RowTarget): boolean {
    return target.names.some((name) => isUnasked(target.appid, name));
  }

  /** A loading pill on every result row whose price is about to be asked
   *  for, without waiting for the serialized pass. */
  function markUnaskedRows(targets: readonly RowTarget[]): void {
    for (const target of targets) {
      if (target.row.querySelector(BADGE_OWN_SELECTOR)) continue;
      if (hasUnaskedName(target)) insertSkeleton(target);
    }
  }

  /** A name whose answer is still to come: never asked, in flight, or failed
   *  once (the floor timer retries it by itself). Answered names and names
   *  given up on (failed twice) are settled. */
  function isNamePending(appid: AppId, name: string): boolean {
    return !lookup(appid, name) && (failures.get(cacheKey(appid, name)) ?? 0) < 2;
  }

  /** A pill stays while its row still waits for an answer — including a
   *  failed request the floor timer is about to retry, so the pill does not
   *  blink off and on; an answered, given-up or vanished row drops it. */
  function dropSettledSkeletons(): void {
    const pendingRows = new Set<HTMLElement>();
    for (const target of collectRows(ssr.searchNames())) {
      if (target.names.some((name) => isNamePending(target.appid, name))) pendingRows.add(target.row);
    }
    for (const skeleton of ownInResults<HTMLElement>(SKELETON_SELECTOR)) {
      const row = skeleton.closest<HTMLElement>(ROW_SELECTOR);
      if (!row || !pendingRows.has(row)) skeleton.remove();
    }
  }

  function clearRowMarks(row: Element): void {
    row.removeAttribute(NAME_ATTR);
    row.removeAttribute(HREF_ATTR);
    removeSbpMark(row);
  }

  function clearBadges(): void {
    for (const own of ownInResults(BADGE_OWN_SELECTOR)) own.remove();
    for (const row of ownInResults(`[${NAME_ATTR}], [${HREF_ATTR}]`)) {
      clearRowMarks(row);
    }
  }

  function clearSkeletons(): void {
    for (const skeleton of ownInResults(SKELETON_SELECTOR)) skeleton.remove();
  }

  /** Drop badges whose row anchor now links to another item (React reused the
   *  node for a different listing) or that lost their row altogether. */
  function pruneStaleBadges(): void {
    for (const badge of ownInResults<HTMLElement>(BADGE_SELECTOR)) {
      const row = badge.closest(ROW_SELECTOR);
      if (row && row.getAttribute(HREF_ATTR) === row.getAttribute('href')) continue;
      badge.remove();
      if (row) clearRowMarks(row);
    }
  }

  /** Where the badge (or its skeleton) goes: next to Steam's price, always
   *  inside the row's <a> so the native link keeps working. */
  function badgeHost(row: HTMLElement): HTMLElement {
    const price = findPriceElement(row);
    return price?.parentElement ?? row.querySelector('div') ?? row;
  }

  /** List view prints Steam's price inside a button of its own: our pill
   *  goes right after that button, or it reads as part of Steam's price. */
  function placeInRow(row: HTMLElement, el: HTMLElement): void {
    const button = findPriceElement(row)?.closest('button');
    if (button && button !== row && row.contains(button)) button.after(el);
    else badgeHost(row).appendChild(el);
  }

  function insertSkeleton(target: RowTarget): HTMLElement {
    ensureSkinsBadgeStyles();
    const skeleton = buildSkinsBadgeSkeleton();
    placeInRow(target.row, skeleton);
    return skeleton;
  }

  function insertBadge(target: RowTarget, entry: SummaryEntry): void {
    ensureSkinsBadgeStyles();
    const badge = buildSkinsBadge({ priceRub: entry.minPriceRub, count: entry.count });
    // The loading pill turns into the badge in place, so nothing jumps.
    const skeleton = target.row.querySelector(SKELETON_SELECTOR);
    if (skeleton) skeleton.replaceWith(badge);
    else placeInRow(target.row, badge);
    target.row.setAttribute(NAME_ATTR, target.name);
    target.row.setAttribute(HREF_ATTR, target.row.getAttribute('href') ?? '');
    addSbpMark(target.row);
  }

  async function decorateOnce(signal: AbortSignal): Promise<void> {
    if (signal.aborted || disposed) return;
    try {
      pruneStaleBadges();
      const targets = collectRows(ssr.searchNames());

      // Unanswered names of undecorated rows. A name asked less than
      // SUMMARY_FLOOR_MS ago (it failed: answers are cached) waits for the
      // floor, so a mutation burst never re-sends a failing batch; a name
      // never asked for goes out at once.
      const pending = new Map<AppId, Set<string>>();
      let blockedSince: number | null = null;
      let blockedRetryable = false;
      for (const target of targets) {
        if (target.row.querySelector(BADGE_SELECTOR)) continue;
        for (const name of target.names) {
          if (lookup(target.appid, name)) continue;
          const key = cacheKey(target.appid, name);
          const at = attemptedAt.get(key);
          if (at !== undefined && now() - at < SUMMARY_FLOOR_MS) {
            blockedSince = blockedSince === null ? at : Math.min(blockedSince, at);
            if ((failures.get(key) ?? 0) < 2) blockedRetryable = true;
            continue;
          }
          const group = pending.get(target.appid) ?? new Set<string>();
          group.add(name);
          pending.set(target.appid, group);
        }
      }
      if (blockedSince !== null && blockedRetryable) scheduleFloorRetry(blockedSince);

      if (pending.size > 0) {
        // Every row about to be asked for shows a loading pill until its
        // answer is in (expired or failed names asked again included).
        for (const target of targets) {
          if (target.row.querySelector(BADGE_OWN_SELECTOR)) continue;
          if (!target.names.some((name) => pending.get(target.appid)?.has(name) === true)) continue;
          insertSkeleton(target);
        }
        // With the filter on, the rows now waiting stay hidden and the bar
        // shows it is busy while the answers are on their way.
        safeRefreshFilter();
        // The pills are up; on a first visit availability may still be on
        // its way. Unavailable → the page takes everything back.
        const paymentId = await paymentReady;
        if (!paymentId) {
          shutDownUnavailable();
          return;
        }
        if (signal.aborted || disposed) return;
        let failedSince: number | null = null;
        for (const [appid, group] of pending) {
          if (signal.aborted) return;
          if (deps.isAvailable?.(appid) === false) continue;
          const names = [...group];
          const at = now();
          for (const name of names) attemptedAt.set(cacheKey(appid, name), at);
          let summary: Record<string, SummaryEntry> | null;
          try {
            summary = await api.getSummary(appid, names, paymentId, signal);
          } catch {
            summary = null;
          }
          if (signal.aborted) return;
          // A failed request caches nothing; the floor timer retries it once
          // by itself (later mutations still retry after the floor). A
          // successful one is a full answer: a name it leaves out has no
          // lots, and that is cached too (most expanded group names do not
          // exist at all).
          if (summary === null) {
            // The floor counts from the failure, not from the request: a
            // backend that takes longer than the floor to fail must not be
            // hit again by the passes our own pill changes trigger.
            const failedAt = now();
            let retryable = false;
            for (const name of names) {
              const key = cacheKey(appid, name);
              attemptedAt.set(key, failedAt);
              const count = (failures.get(key) ?? 0) + 1;
              failures.set(key, count);
              if (count < 2) retryable = true;
            }
            if (retryable) failedSince = failedSince === null ? failedAt : Math.min(failedSince, failedAt);
            continue;
          }
          for (const name of names) {
            const key = cacheKey(appid, name);
            failures.delete(key);
            summaryCache.set(key, { at, entry: summary[name] ?? null });
          }
        }
        if (failedSince !== null) scheduleFloorRetry(failedSince);
      }

      // React can reuse an anchor while availability or prices are pending.
      // Read the current row identity before looking up its cached answer.
      for (const target of collectRows(ssr.searchNames())) {
        if (signal.aborted || disposed) return;
        const existing = target.row.querySelector(BADGE_SELECTOR);
        const summary = rowSummary(target);
        if (existing) {
          // Steam may re-render its price after we decorated; drop the badge
          // once our offer is no longer the cheaper (ruble) one.
          if (summary && !shouldShowBadge(summary.minPriceRub, rowSteamPrice(target.row))) {
            existing.remove();
            clearRowMarks(target.row);
          }
          continue;
        }
        if (!summary) continue;
        if (!shouldShowBadge(summary.minPriceRub, rowSteamPrice(target.row))) continue;
        insertBadge(target, summary);
      }
    } catch {
      // Steam's DOM changed shape — degrade to no badges, never throw.
    } finally {
      try {
        // The mount is over: its pills belong to requests never applied. A
        // pass aborted by a URL change instead runs beside the new run's
        // passes, and the page state is theirs now.
        if (page.signal.aborted) clearSkeletons();
        else if (!signal.aborted) dropSettledSkeletons();
        if (!disposed && !signal.aborted) {
          settledRun = runId;
          refreshFilter();
        }
      } catch {
        // Same: a pass never throws.
      }
      removeSkinsBadgeStylesIfUnused();
    }
  }

  function scheduleFloorRetry(since: number): void {
    if (cancelFloorRetry || disposed) return;
    const wait = Math.max(0, SUMMARY_FLOOR_MS - (now() - since));
    cancelFloorRetry = schedule(() => {
      cancelFloorRetry = null;
      if (!disposed) void enqueue(activeSignal, runId);
    }, wait);
  }

  /** Load the bucket→name map. False = stale run, aborted, or the load failed —
   *  every caller then leaves the DOM alone and a later pass may retry. */
  async function loadMap(signal: AbortSignal, id: number): Promise<boolean> {
    if (disposed || id !== runId || signal.aborted) return false;
    try {
      await ssr.ensureLoaded();
    } catch {
      return false;
    }
    return !disposed && id === runId && !signal.aborted;
  }

  /** One decorate pass: map first, then rows. The watcher path uses the same
   *  function, so a run that bailed out (no rows in time, failed SSR load)
   *  recovers on the next mutation instead of staying undecorated. */
  async function pass(signal: AbortSignal, id: number): Promise<void> {
    try {
      if (!(await loadMap(signal, id))) return;
      // Rows rendered by the SPA can still be paired with the previous page's
      // `window.SSR` on a fresh mount. If the map is empty while rows exist,
      // force one same-origin read and re-check once per run.
      if (emptyMapRetriedFor !== id
        && ssr.searchNames().size === 0
        && document.querySelector(ROW_SELECTOR)) {
        emptyMapRetriedFor = id;
        ssr.refresh();
        if (!(await loadMap(signal, id))) return;
      }
      await decorateOnce(signal);
    } finally {
      // A pass that could not even load the map still ends the run's first
      // pass: the filter must not say «searching» until some later mutation.
      if (!disposed && !signal.aborted && id === runId && settledRun !== id) {
        settledRun = id;
        safeRefreshFilter();
      }
    }
  }

  function enqueue(signal: AbortSignal, id: number): Promise<void> {
    const task = chain.then(() => pass(signal, id));
    chain = task.catch(() => undefined);
    return task;
  }

  /** `fresh` = the mount's first run: whatever an earlier mount left behind
   *  (lingering badges) is dropped. A later in-search URL change keeps the
   *  badges — Steam still shows the old rows until the new ones arrive, and
   *  pruneStaleBadges() drops each badge as soon as its row changes. */
  async function run(url: string, fresh: boolean): Promise<void> {
    const id = ++runId;
    runController?.abort();
    // The aborted run's pass may still be awaiting its summary request; it
    // applies nothing once it returns, so the new run does not queue behind
    // it (client-side navigation would otherwise wait for the old page).
    chain = Promise.resolve();
    const controller = new AbortController();
    runController = controller;
    const signal = AbortSignal.any([controller.signal, page.signal]);
    activeSignal = signal;
    currentUrl = url;

    if (fresh) clearBadges();

    const first = await waitForElement<HTMLElement>(ROW_SELECTOR, signal, deps.rowTimeoutMs ?? ROW_TIMEOUT_MS);
    if (!first || id !== runId) return;
    const last = lastResultRow() ?? first;
    await waitForHydration(last, signal);
    if (id !== runId || signal.aborted || disposed) return;
    if (last.isConnected && !canTouch(last)) hydrationGaveUp = true;
    hydrated = true;
    // The checkbox (and, when on, the filter with its «searching» state)
    // shows up with the rows, not after the first answer.
    safeRefreshFilter();
    await enqueue(signal, id);
  }

  /** The last result row (a suggestion or another listing link may come
   *  later in the document and never be claimed by React). */
  function lastResultRow(): HTMLElement | null {
    const all = document.querySelectorAll<HTMLElement>(ROW_SELECTOR);
    for (let i = all.length - 1; i >= 0; i -= 1) {
      if (isResultRow(all[i]!)) return all[i]!;
    }
    return all[all.length - 1] ?? null;
  }

  const stopWatching = (deps.watchDom ?? defaultWatchDom)(() => {
    if (disposed) return;
    if (!hydrated) {
      // The first run gave up before any row came: rows that came later are
      // ours once React owns them (claiming them is no mutation of its own,
      // but Steam keeps rendering around them).
      const last = lastResultRow();
      if (!last || !canTouch(last)) return;
      hydrated = true;
    }
    // Cheap and synchronous: a reused row must not show the old item's price
    // while the serialized pass waits for an earlier request.
    try {
      pruneStaleBadges();
      // The rows React just rendered come from its live query cache: read it
      // now (a URL change emptied the map) instead of waiting for the pass.
      ssr.syncLive?.();
      markUnaskedRows(collectRows(ssr.searchNames()));
      // Rows Steam just added are hidden (or kept) right away when filtering.
      refreshFilter();
    } catch {
      // Never let a DOM surprise break the watcher.
    }
    void enqueue(activeSignal, runId);
  });

  function handleUrl(url: string): void {
    if (disposed) return;
    // The initial fire repeats the URL this run already decorated.
    if (url === currentUrl) return;
    // Leaving the match is sb.pages' job: it calls the cleanup below.
    if (!isSearchUrl(url)) return;
    // A different page: drop the request floor and force a fresh
    // same-origin read, so a stale `window.SSR` cannot map the new rows and
    // a page-open request is not blocked by the old page's floor. Answers
    // stay (they are per item, not per page): a filter or sort change shows
    // mostly the same items again.
    attemptedAt.clear();
    failures.clear();
    resetScan();
    syncStoredFilter();
    ssr.refresh();
    void run(url, false);
  }

  /** The checkbox state may have been set elsewhere since this mount read it
   *  (the home showcase's «show all» link, then an in-app navigation): the
   *  stored value wins, and a checkbox showing the old state is rebuilt. */
  function syncStoredFilter(): void {
    let stored: boolean;
    try {
      stored = storage?.getItem(ONLY_OURS_KEY) === '1';
    } catch {
      return;
    }
    if (stored === onlyOurs) return;
    onlyOurs = stored;
    document.getElementById(ONLY_OURS_ID)?.remove();
  }

  let unsubscribeUrl: (() => void) | null = null;
  if (deps.onUrlChange) {
    try {
      unsubscribeUrl = deps.onUrlChange(handleUrl);
    } catch {
      // A throwing subscribe must not break the mount; the page still decorates.
      unsubscribeUrl = null;
    }
  }

  function safeRefreshFilter(): void {
    try {
      refreshFilter();
    } catch {
      // Steam's DOM changed shape: no filter UI, never a broken page.
    }
  }

  /** Stop timers and observers; idempotent. */
  function stopAll(): void {
    disposed = true;
    runController?.abort();
    cancelFloorRetry?.();
    cancelFloorRetry = null;
    cancelSettle?.();
    cancelSettle = null;
    stopWatching();
    unsubscribeUrl?.();
    unsubscribeUrl = null;
  }

  /** Availability came back negative after the loading state went up: take
   *  everything back at once (nothing here is ours to show). */
  function shutDownUnavailable(): void {
    if (disposed) return;
    stopAll();
    clearSkeletons();
    clearBadges();
    removeOnlyOurs();
    removeSkinsBadgeStylesIfUnused();
  }

  // Unavailable is taken back even when no request ever had to wait for it
  // (no row resolved a name, so nothing awaited the payment id).
  void paymentReady.then((id) => {
    if (!id) shutDownUnavailable();
    else if (!disposed && hydrated) {
      dropSettledSkeletons();
      safeRefreshFilter();
    }
  });

  const ready = run(currentUrl, true);

  function cleanup(): void {
    stopAll();
    // Loading pills belong to requests that will never be applied.
    clearSkeletons();
    // The checkbox and status go now; rows the filter hid stay hidden while
    // Steam still shows the old list (no flash of every row on the way out),
    // like the badges. A newer mount that already put its own checkbox up
    // owns the marks by then — they are left alone.
    const ownedOrNone = (el: Element | null): boolean => el === null || ownUi.has(el);
    const newerMount = !ownedOrNone(document.getElementById(ONLY_OURS_ID));
    for (const id of [ONLY_OURS_ID, STATUS_ID]) {
      const el = document.getElementById(id);
      if (el && ownUi.has(el)) el.remove();
    }
    if (!newerMount) {
      // Steam's own infinite scroll is never left held, nor its spinner veiled.
      releaseHold();
      releaseVeil();
      lingerUntilDetached(
        [...document.querySelectorAll(`[${HIDDEN_ATTR}], [${FILTERING_ATTR}]`)],
        deps.lingerMs ?? LINGER_MS,
        () => {
          if (!document.getElementById(ONLY_OURS_ID)) removeOnlyOurs();
        },
        false,
      );
    }
    // Badges stay until Steam replaces the rows they sit in (the URL changed
    // on click, the list is still on screen), then the styles go too.
    lingerUntilDetached(
      ownInResults(BADGE_SELECTOR),
      deps.lingerMs ?? LINGER_MS,
      () => {
        // Rows that outlived their badge (another mount may own badged rows
        // by now — those keep their marks).
        for (const row of ownInResults(`[${NAME_ATTR}], [${HREF_ATTR}]`)) {
          if (!row.querySelector(BADGE_SELECTOR)) clearRowMarks(row);
        }
        removeSkinsBadgeStylesIfUnused();
      },
    );
  }
  return { ready, cleanup };
}
