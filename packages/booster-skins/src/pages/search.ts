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
//
// Idempotency: a row is skipped when it already carries a badge; React
// re-renders are picked up by a debounced MutationObserver that re-runs the
// same decorate pass. Summaries are cached for 30 s per `appid:name` so a
// re-render never re-requests a name that was already asked for.

import type { PageContext } from '@steambalance/booster-framework/api-types';
import {
  buildSkinsBadge, ensureSkinsBadgeStyles, removeSkinsBadgeStylesIfUnused,
} from '../components/skins-badge';
import { waitForElement } from '../lib/dom';
import type { SsrMapService } from '../lib/ssr-map';
import type { AppId, SkinsApi, SummaryEntry } from '../lib/types';

export interface SearchPageDeps {
  api: SkinsApi;
  ssr: SsrMapService;
  /** Resolved SBP method. Empty/null means the installer never registers the
   *  page; the module still returns early instead of calling the backend. */
  paymentId: string;
  /** Seam for tests: replaces the default debounced MutationObserver. */
  watchDom?: (cb: () => void) => () => void;
}

const ROW_SELECTOR = 'a[href*="/market/listings/"]';
/** `/market/listings/<appid>/<bucket group id>` — relative or absolute. */
const LISTING_RE = /\/market\/listings\/(730|570)\/([^/?#]+)/;
const BADGE_SELECTOR = '.booster-skins-badge';
const NAME_ATTR = 'data-sb-skins-name';
/** Steam's localized "from …" price label; the currency sign is locale-neutral. */
const PRICE_PREFIX_RE = /^От\s/; // strings-allow-cyrillic
const CURRENCY_SIGN = '₽';
const ROW_TIMEOUT_MS = 5000;
const DEBOUNCE_MS = 150;
const SUMMARY_TTL_MS = 30_000;
const CHUNK_SIZE = 100;

interface RowTarget {
  row: HTMLElement;
  appid: AppId;
  name: string;
}

interface CachedSummary {
  at: number;
  /** `null` = the backend has no lots for this name (negative cache). */
  entry: SummaryEntry | null;
}

type UrlChangeSource = { onUrlChange?: (cb: (url: string) => void) => () => void };

function isSearchUrl(url: string): boolean {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return false;
  }
  return pathname === '/market/search' || pathname === '/market/' || pathname === '/market';
}

/** The page is mounted by `sb.pages`, but the URL subscription lives on the
 *  injected global `sb.context` — the installer does not hand it to the page. */
function subscribeUrlChange(cb: (url: string) => void): (() => void) | null {
  const context = (globalThis as { sb?: { context?: UrlChangeSource } }).sb?.context;
  if (typeof context?.onUrlChange !== 'function') return null;
  try {
    return context.onUrlChange(cb);
  } catch {
    return null;
  }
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

/** Steam's native price column: the «От … ₽» span. Null when the row shape
 *  changed — the caller then falls back to the row's own container. */
function findPriceElement(row: HTMLElement): HTMLElement | null {
  for (const span of row.querySelectorAll<HTMLElement>('span')) {
    const text = (span.textContent ?? '').trim();
    if (PRICE_PREFIX_RE.test(text) && text.includes(CURRENCY_SIGN)) return span;
  }
  return null;
}

export async function mountSearchPage(
  page: PageContext,
  deps: SearchPageDeps,
): Promise<(() => void) | void> {
  const { api, ssr, paymentId } = deps;
  if (!paymentId) return;

  const summaryCache = new Map<string, CachedSummary>();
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

  /** Fresh cache hit (including a negative one), or null when unknown/expired. */
  function lookup(appid: AppId, name: string): CachedSummary | null {
    const cached = summaryCache.get(cacheKey(appid, name));
    if (!cached) return null;
    return Date.now() - cached.at < SUMMARY_TTL_MS ? cached : null;
  }

  function collectRows(names: Map<string, string>): RowTarget[] {
    const targets: RowTarget[] = [];
    for (const row of document.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
      const parsed = parseRow(row);
      if (!parsed) continue;
      const name = names.get(parsed.segment);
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

      for (const [appid, group] of pending) {
        const names = [...group];
        for (let offset = 0; offset < names.length; offset += CHUNK_SIZE) {
          if (signal.aborted) return;
          const chunk = names.slice(offset, offset + CHUNK_SIZE);
          let summary: Record<string, SummaryEntry> = {};
          try {
            summary = await api.getSummary(appid, chunk, paymentId);
          } catch {
            // A failed batch decorates nothing; the next trigger retries.
            summary = {};
          }
          if (signal.aborted) return;
          const at = Date.now();
          for (const name of chunk) {
            summaryCache.set(cacheKey(appid, name), { at, entry: summary[name] ?? null });
          }
        }
      }

      for (const target of targets) {
        if (signal.aborted || disposed) return;
        if (target.row.querySelector(BADGE_SELECTOR)) continue;
        const cached = lookup(target.appid, target.name);
        if (!cached?.entry) continue;
        insertBadge(target, cached.entry);
      }
    } catch {
      // Steam's DOM changed shape — degrade to no badges, never throw.
    }
  }

  function enqueue(signal: AbortSignal): Promise<void> {
    const task = chain.then(() => decorateOnce(signal));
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
    try {
      await ssr.ensureLoaded();
    } catch {
      return;
    }
    if (id !== runId || signal.aborted) return;
    await enqueue(signal);
  }

  const stopWatching = (deps.watchDom ?? defaultWatchDom)(() => {
    if (disposed) return;
    void enqueue(activeSignal);
  });

  const unsubscribeUrl = subscribeUrlChange((url) => {
    if (disposed) return;
    // The initial fire repeats the URL this run already decorated.
    if (url === currentUrl) return;
    // Leaving the match is sb.pages' job: it calls the cleanup below.
    if (!isSearchUrl(url)) return;
    // A different page: drop the per-page summary cache and force a fresh
    // same-origin read, so a stale `window.SSR` cannot map the new rows.
    summaryCache.clear();
    ssr.refresh();
    void run(url);
  });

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
