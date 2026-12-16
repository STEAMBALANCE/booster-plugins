// Search / catalog page mod (`/market/search`, `/market/`, `/market`).
//
// It adds one small min-price badge per visible row — and nothing else. The
// badge lives INSIDE Steam's native row <a>, so a click follows the native link
// to the item page; this module never attaches a click handler.
//
// Two hard rules shape everything below:
// - a row is decorated only when the exact `market_hash_name` came out of
//   Steam's own SSR query state (SsrMapService) AND the backend returned a
//   summary entry for that exact name. An unresolved row is skipped, never
//   guessed from localized text.
// - names are grouped per appid (`/market/` mixes apps and `summary` is
//   appid-scoped) and chunked at 100 per request.
// - when Steam shows the row's price in rubles and our min price is higher,
//   the badge is hidden (re-checked on every pass, since Steam may re-render
//   its price). Any other wallet currency is not comparable — always shown.
//
// Idempotency: a row is skipped when it already carries a badge; React
// re-renders are picked up by a debounced MutationObserver that re-runs the
// same decorate pass. Summaries are cached for 30 s per `appid:name` so a
// re-render never re-requests a name the backend already answered for.
//
// The URL subscription is a DEP, not a global: the injected `sb` object only
// publishes `plugins.register`, so the installer (Task 9) must hand the page
// `ctx.sb.context.onUrlChange`. Without it the page still decorates; it simply
// does not react to in-match URL changes.

import type { PageContext } from '@steambalance/booster-framework/api-types';
import {
  buildSkinsBadge, ensureSkinsBadgeStyles, removeSkinsBadgeStylesIfUnused,
} from '../components/skins-badge';
import { waitForElement } from '../lib/dom';
import type { SsrMapService } from '../lib/ssr-map';
import type { AppId, SkinsApi, SummaryEntry } from '../lib/types';

/** `sb.context.onUrlChange` — subscribe returns the unsubscribe. */
export type UrlChangeSource = (cb: (url: string) => void) => () => void;

export interface SearchPageDeps {
  api: SkinsApi;
  ssr: SsrMapService;
  /** Resolved SBP method. Empty/null means the installer never registers the
   *  page; the module still returns early instead of calling the backend. */
  paymentId: string;
  /** Seam for tests: replaces the default debounced MutationObserver. */
  watchDom?: (cb: () => void) => () => void;
  /** `ctx.sb.context.onUrlChange` from the installer. Absent → no URL handling. */
  onUrlChange?: UrlChangeSource;
  /** Clock seam for the summary-request floor. */
  now?: () => number;
}

const ROW_SELECTOR = 'a[href*="/market/listings/"]';
/** `/market/listings/<appid>/<bucket group id>` — relative or absolute. */
const LISTING_RE = /\/market\/listings\/(730|570)\/([^/?#]+)/;
const BADGE_SELECTOR = '.booster-skins-badge';
const NAME_ATTR = 'data-sb-skins-name';
// Currency markers Steam prints next to an amount. The ruble spellings use
// unicode escapes (not UI strings): U+0440 U+0443 U+0431 is the ruble
// abbreviation, optionally with a Latin "p" as its first letter.
// Case-sensitive on purpose (ISO codes must not match words like "Try"); the
// abbreviation needs its period and no letter right before it (not "Rubin").
const RUB_MARKER_RE = /\u20bd|(?<!\p{L})[\u0440\u0420pP]\u0443\u0431\./u;
const CURRENCY_MARKER_RE = new RegExp(
  RUB_MARKER_RE.source
  + '|[$\\u20ac\\u00a3\\u00a5\\u20b4\\u20b8\\u20a9\\u20b9\\u20ba\\u20ab\\u20aa]|z\\u0142|R\\$'
  + '|\\b(?:USD|EUR|GBP|CNY|JPY|UAH|KZT|BRL|TRY|PLN|CHF|CAD|AUD|RUB|NOK|SEK|KRW|INR|CLP|PEN|COP|MXN|ARS)\\b',
  'u',
);
const ROW_TIMEOUT_MS = 5000;
const DEBOUNCE_MS = 150;
const SUMMARY_TTL_MS = 30_000;
const SUMMARY_FLOOR_MS = 3000;
const CHUNK_SIZE = 100;

interface RowTarget {
  row: HTMLElement;
  appid: AppId;
  name: string;
}

interface CachedSummary {
  at: number;
  entry: SummaryEntry;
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
  const own = (el: Element): boolean => !el.closest(BADGE_SELECTOR);
  for (const el of row.querySelectorAll<HTMLElement>('*')) {
    if (!own(el) || !looksLikePrice(el.textContent)) continue;
    const nested = [...el.children].some((c) => own(c) && looksLikePrice(c.textContent));
    if (!nested) return el;
  }
  return null;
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

export async function mountSearchPage(
  page: PageContext,
  deps: SearchPageDeps,
): Promise<(() => void) | void> {
  const { api, ssr, paymentId } = deps;
  const now = deps.now ?? Date.now;
  if (!paymentId) return;

  const summaryCache = new Map<string, CachedSummary>();
  /** Run id that already retried an empty map with one forced fetch. */
  let emptyMapRetriedFor = -1;
  /** Last time a summary batch was issued, for the 3 s request floor. */
  let lastSummaryAt: number | null = null;
  let runId = 0;
  let runController: AbortController | null = null;
  let activeSignal: AbortSignal = page.signal;
  let currentUrl = page.url.href;
  let disposed = false;
  /** Decorate passes are serialized so two overlapping triggers cannot issue
   *  the same request twice or insert two badges into one row. */
  let chain: Promise<void> = Promise.resolve();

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
      const parsed = parseRow(row);
      if (!parsed) continue;
      // CS2 slugs are bucket ids; Dota 2 slugs are the URL-encoded hash name,
      // which the SSR map keys by its exact (decoded) form.
      const name = names.get(parsed.segment) ?? names.get(decodeSlug(parsed.segment));
      // No exact name from Steam's own data — skip the row, never guess.
      if (!name) continue;
      targets.push({ row, appid: parsed.appid, name });
    }
    return targets;
  }

  function clearBadges(): void {
    for (const badge of document.querySelectorAll(BADGE_SELECTOR)) badge.remove();
    for (const row of document.querySelectorAll(`[${NAME_ATTR}]`)) {
      row.removeAttribute(NAME_ATTR);
    }
  }

  function insertBadge(target: RowTarget, entry: SummaryEntry): void {
    ensureSkinsBadgeStyles();
    const badge = buildSkinsBadge({ priceRub: entry.minPriceRub, count: entry.count });
    const price = findPriceElement(target.row);
    // Inside the row's <a> in every branch: the native link keeps working.
    const host = price?.parentElement ?? target.row.querySelector('div') ?? target.row;
    host.appendChild(badge);
    target.row.setAttribute(NAME_ATTR, target.name);
  }

  async function decorateOnce(signal: AbortSignal): Promise<void> {
    if (signal.aborted || disposed) return;
    try {
      const targets = collectRows(ssr.searchNames());

      const pending = new Map<AppId, Set<string>>();
      for (const target of targets) {
        if (target.row.querySelector(BADGE_SELECTOR)) continue;
        if (lookup(target.appid, target.name)) continue;
        const group = pending.get(target.appid) ?? new Set<string>();
        group.add(target.name);
        pending.set(target.appid, group);
      }

      // A mutation burst on a page whose names have no SBP lots would otherwise
      // re-request the same unanswered batch on every pass. Keep the batches
      // uncached (so a genuine failure still retries), but never issue one
      // within SUMMARY_FLOOR_MS of the previous request. Cached rows below are
      // still decorated while the floor is active.
      const floorActive = lastSummaryAt !== null
        && now() - lastSummaryAt < SUMMARY_FLOOR_MS;
      if (!floorActive) {
        for (const [appid, group] of pending) {
          const names = [...group];
          for (let offset = 0; offset < names.length; offset += CHUNK_SIZE) {
            if (signal.aborted) return;
            const chunk = names.slice(offset, offset + CHUNK_SIZE);
            const at = now();
            lastSummaryAt = at;
            let summary: Record<string, SummaryEntry>;
            try {
              summary = await api.getSummary(appid, chunk, paymentId);
            } catch {
              // Nothing is cached, so the next trigger retries this batch
              // after the floor expires.
              continue;
            }
            if (signal.aborted) return;
            // Only names the backend actually answered for are cached. The real
            // client resolves to `{}` on transport / non-ok / bad-envelope
            // failures, so an absent name is indistinguishable from a failure —
            // leaving it uncached lets the next pass retry instead of hiding the
            // row for the rest of the page view.
            for (const name of chunk) {
              const entry = summary[name];
              if (!entry) continue;
              summaryCache.set(cacheKey(appid, name), { at, entry });
            }
          }
        }
      }

      for (const target of targets) {
        if (signal.aborted || disposed) return;
        const existing = target.row.querySelector(BADGE_SELECTOR);
        const cached = lookup(target.appid, target.name);
        if (existing) {
          // Steam may re-render its price after we decorated; drop the badge
          // once our offer is no longer the cheaper (ruble) one.
          if (cached && !shouldShowBadge(cached.entry.minPriceRub, rowSteamPrice(target.row))) {
            existing.remove();
            target.row.removeAttribute(NAME_ATTR);
          }
          continue;
        }
        if (!cached) continue;
        if (!shouldShowBadge(cached.entry.minPriceRub, rowSteamPrice(target.row))) continue;
        insertBadge(target, cached.entry);
      }
      removeSkinsBadgeStylesIfUnused();
    } catch {
      // Steam's DOM changed shape — degrade to no badges, never throw.
    }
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
  }

  function enqueue(signal: AbortSignal, id: number): Promise<void> {
    const task = chain.then(() => pass(signal, id));
    chain = task.catch(() => undefined);
    return task;
  }

  async function run(url: string): Promise<void> {
    const id = ++runId;
    runController?.abort();
    const controller = new AbortController();
    runController = controller;
    const signal = AbortSignal.any([controller.signal, page.signal]);
    activeSignal = signal;
    currentUrl = url;

    clearBadges();

    const first = await waitForElement<HTMLElement>(ROW_SELECTOR, signal, ROW_TIMEOUT_MS);
    if (!first || id !== runId) return;
    await enqueue(signal, id);
  }

  const stopWatching = (deps.watchDom ?? defaultWatchDom)(() => {
    if (disposed) return;
    void enqueue(activeSignal, runId);
  });

  let unsubscribeUrl: (() => void) | null = null;
  if (deps.onUrlChange) {
    try {
      unsubscribeUrl = deps.onUrlChange((url) => {
        if (disposed) return;
        // The initial fire repeats the URL this run already decorated.
        if (url === currentUrl) return;
        // Leaving the match is sb.pages' job: it calls the cleanup below.
        if (!isSearchUrl(url)) return;
        // A different page: drop the per-page summary cache/floor and force a
        // fresh same-origin read, so a stale `window.SSR` cannot map the new
        // rows and a page-open request is not blocked by the old page's floor.
        summaryCache.clear();
        lastSummaryAt = null;
        ssr.refresh();
        void run(url);
      });
    } catch {
      // A throwing subscribe must not break the mount; the page still decorates.
      unsubscribeUrl = null;
    }
  }

  await run(currentUrl);

  return () => {
    disposed = true;
    runController?.abort();
    stopWatching();
    unsubscribeUrl?.();
    clearBadges();
    removeSkinsBadgeStylesIfUnused();
  };
}
