// Item page (`/market/listings/<appid>/<item>`): mounts the offers block after
// Steam's native purchase panel and owns the whole buy flow.
//
// Everything here follows the same rules as the search page:
// - the exact `market_hash_name` comes only from Steam's SSR query state;
// - plain DOM (`createElement` / `textContent`), never untrusted `innerHTML`;
// - the URL subscription is a dep: the injected `sb` object only publishes
//   `plugins.register`, so the installer passes `ctx.sb.context.onUrlChange`.
//
// The money path is deliberately narrow: one click → one POST, no automatic
// retry, and every backend outcome maps to one explicit user message. A
// transport timeout may leave an unknown order, so the copy tells the user to
// check orders before paying again.

import type { PageContext } from '@steambalance/booster-framework/api-types';
import {
  buildSkinsOffers, ensureSkinsOffersStyles, removeSkinsOffersStylesIfUnused,
} from '../components/skins-offers';
import { waitForElementBy } from '../lib/dom';
import type { SkinsBridge } from '../lib/bridge';
import type { ItemDescription, SsrMapService } from '../lib/ssr-map';
import type { TradeUrlService } from '../lib/trade-url';
import type {
  AppId, CreateOrderOutcome, LotsPage, SkinLot, SkinsApi, SummaryEntry,
} from '../lib/types';
import { LL } from '../i18n';
import type { UrlChangeSource } from './search';

/** `sb.context.onUrlChange` — subscribe returns the unsubscribe. */
export type { UrlChangeSource };

export interface UserConfigState {
  loggedIn: boolean;
  steamId: string | null;
}

export interface ItemPageDeps {
  api: SkinsApi;
  ssr: SsrMapService;
  tradeUrl: TradeUrlService;
  bridge: SkinsBridge;
  /** Resolved SBP method from the installer. Empty → the page does nothing. */
  paymentId: string;
  /** Service item id cached by the installer. */
  itemId: number;
  /** Seam for tests: replaces the default debounced MutationObserver. */
  watchDom?: (cb: () => void) => () => void;
  /** `window.UserConfig` reader seam. */
  getUserConfig?: () => UserConfigState;
  /** `ctx.sb.context.onUrlChange` from the installer. Absent → no URL handling. */
  onUrlChange?: UrlChangeSource;
}

interface ItemState {
  appid: AppId;
  name: string;
  localizedName: string;
  anchor: HTMLElement;
  lots: SkinLot[];
  shown: number;
  page: number;
  hasMore: boolean;
  minPriceRub: number | null;
  count: number;
}

interface ParsedItemUrl {
  appid: AppId;
  pathname: string;
}

const ROOT_ID = 'booster-skins-offers';
const TOAST_CLASS = 'booster-skins-toast';
const TOAST_STYLE_ID = 'booster-skins-toast-style';
const TOAST_DURATION_MS = 5000;
const ANCHOR_TIMEOUT_MS = 5000;
const DEBOUNCE_MS = 150;
const PAGE_SIZE = 10;
const ITEM_PATH_RE = /\/market\/listings\/(730|570)\/([^/?#]+)/;

/** Scoped toast styles. The toast lives on `document.body`, outside the block,
 *  so it cannot share `#booster-skins-offers`' stylesheet. */
const TOAST_CSS = [
  '.booster-skins-toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);',
  'z-index:2147483000;max-width:420px;padding:10px 14px;border:1px solid rgba(255,255,255,.12);',
  'border-radius:4px;background:#1b2838;box-shadow:0 4px 16px rgba(0,0,0,.5);color:#c7d5e0;',
  'font-size:13px;line-height:1.4;text-align:center}',
].join('');

function parseItemUrl(url: string): ParsedItemUrl | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const match = ITEM_PATH_RE.exec(parsed.pathname);
  if (!match) return null;
  return { appid: match[1] === '730' ? 730 : 570, pathname: parsed.pathname };
}

function isItemUrl(url: string): boolean {
  return parseItemUrl(url) !== null;
}

/** Structural anchor: the first `table` whose nearest ancestor also holds
 *  Steam's green-accent buy link; fallback: the H2 carrying the localized
 *  item name. Independent of the client language. */
function findAnchorNow(localizedName: string): HTMLElement | null {
  for (const table of document.querySelectorAll<HTMLElement>('table')) {
    let candidate: HTMLElement | null = table.parentElement;
    while (candidate && candidate !== document.body && candidate !== document.documentElement) {
      if (candidate.querySelector('a[data-accent-color="green"]')) return candidate;
      candidate = candidate.parentElement;
    }
  }
  for (const heading of document.querySelectorAll<HTMLElement>('h2')) {
    if ((heading.textContent ?? '').trim() === localizedName) return heading;
  }
  return null;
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

function readUserConfig(): UserConfigState {
  const cfg = (window as unknown as {
    UserConfig?: { logged_in?: unknown; steamid?: unknown };
  }).UserConfig;
  return {
    loggedIn: cfg?.logged_in === true
      && typeof cfg.steamid === 'string'
      && cfg.steamid !== '0',
    steamId: typeof cfg?.steamid === 'string' ? cfg.steamid : null,
  };
}

function minPriceOf(lots: readonly SkinLot[]): number | null {
  if (lots.length === 0) return null;
  let min = lots[0]!.priceRub;
  for (const lot of lots) {
    if (lot.priceRub < min) min = lot.priceRub;
  }
  return min;
}

export async function mountItemPage(
  page: PageContext,
  deps: ItemPageDeps,
): Promise<(() => void) | void> {
  const { api, ssr, tradeUrl, bridge, paymentId, itemId } = deps;
  if (!paymentId) return;
  if (!Number.isFinite(itemId)) return;

  let runId = 0;
  let runController: AbortController | null = null;
  let activeSignal: AbortSignal = page.signal;
  let currentUrl = page.url.href;
  let disposed = false;
  let runInFlight = false;
  let state: ItemState | null = null;
  let block: HTMLElement | null = null;
  // True once a run resolved the description, the anchor and both requests.
  // A run that bailed before that (empty/absent SSR map, missing anchor) lets
  // the watcher retry; a page that legitimately has no lots does not.
  let settled = false;
  let busyItemId: string | null = null;
  let loadingMore = false;
  let buying = false;
  const ownToasts = new Set<HTMLElement>();
  let chain: Promise<void> = Promise.resolve();

  function ensureToastStyle(): void {
    if (document.getElementById(TOAST_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = TOAST_STYLE_ID;
    style.textContent = TOAST_CSS;
    document.head.appendChild(style);
  }

  function showToast(text: string): void {
    if (disposed) return;
    ensureToastStyle();
    const element = document.createElement('div');
    element.className = TOAST_CLASS;
    element.setAttribute('role', 'status');
    element.textContent = text;
    document.body.appendChild(element);
    ownToasts.add(element);
    const timer = setTimeout(() => {
      element.remove();
      ownToasts.delete(element);
      if (!document.querySelector(`.${TOAST_CLASS}`)) {
        document.getElementById(TOAST_STYLE_ID)?.remove();
      }
    }, TOAST_DURATION_MS);
    (timer as unknown as { unref?: () => void }).unref?.();
  }

  function clearOwnToasts(): void {
    for (const element of ownToasts) element.remove();
    ownToasts.clear();
    if (!document.querySelector(`.${TOAST_CLASS}`)) {
      document.getElementById(TOAST_STYLE_ID)?.remove();
    }
  }

  /** The trade-settings window is advisory: a throwing bridge must never
   *  escape the buy path or hide the condition's toast. */
  function openTradeSettingsSafely(): void {
    try {
      bridge.openTradeSettings();
    } catch {
      // The user can still open the settings page from Steam directly.
    }
  }

  function removeBlock(): void {
    block?.remove();
    block = null;
    // Never overlap the root: a stale block from a previous run is removed.
    for (const existing of document.querySelectorAll(`#${ROOT_ID}`)) existing.remove();
  }

  function recomputeMinPrice(target: ItemState): void {
    target.minPriceRub = minPriceOf(target.lots);
  }

  function renderBlock(target: ItemState): void {
    if (disposed) return;
    const anchor = target.anchor.isConnected
      ? target.anchor
      : findAnchorNow(target.localizedName);
    if (!anchor || !anchor.isConnected) return;
    target.anchor = anchor;

    // Replace, never overlap, the offers root.
    for (const existing of document.querySelectorAll(`#${ROOT_ID}`)) existing.remove();

    const next = buildSkinsOffers({
      lots: target.lots,
      shown: target.shown,
      minPriceRub: target.minPriceRub,
      count: target.count,
      busyItemId,
      hasMore: target.hasMore,
      loadingMore,
      onBuy: (lot) => { void handleBuy(lot); },
      onShowMore: () => { void handleShowMore(); },
    });
    anchor.insertAdjacentElement('afterend', next);
    ensureSkinsOffersStyles();
    block = next;
  }

  async function applyOutcome(
    lot: SkinLot,
    outcome: CreateOrderOutcome,
    steamId: string | null,
  ): Promise<void> {
    if (outcome.kind === 'ok') {
      try {
        const opened = await bridge.openPayment(outcome.redirectUrl);
        if (!opened) showToast(LL.skins.window_open_failed());
      } catch {
        showToast(LL.skins.window_open_failed());
      }
      return;
    }

    if (outcome.kind === 'business') {
      switch (outcome.code) {
        case 'price_changed': {
          const oldPrice = lot.priceRub;
          const newPrice = typeof outcome.priceRub === 'number' ? outcome.priceRub : oldPrice;
          lot.priceRub = newPrice;
          if (state) recomputeMinPrice(state);
          showToast(LL.skins.price_changed({ old: oldPrice, new: newPrice }));
          return;
        }
        case 'item_unavailable': {
          showToast(LL.skins.item_unavailable());
          if (state) {
            state.lots = state.lots.filter((entry) => entry.itemId !== lot.itemId);
            state.count = Math.max(0, state.count - 1);
            state.shown = Math.min(state.shown, state.lots.length);
            recomputeMinPrice(state);
            if (state.lots.length === 0) {
              removeBlock();
              state = null;
            }
          }
          return;
        }
        case 'trade_url_invalid': {
          try {
            await tradeUrl.invalidate(steamId);
          } catch {
            // The cache is best effort; the next get() re-fetches anyway.
          }
          showToast(LL.skins.trade_url_missing());
          openTradeSettingsSafely();
          return;
        }
        case 'cannot_buy': {
          showToast(LL.skins.cannot_buy({ message: outcome.message }));
          return;
        }
        case 'temporarily_unavailable': {
          showToast(LL.skins.temporarily_unavailable());
          return;
        }
      }
      return;
    }

    if (outcome.kind === 'http') {
      if (outcome.status === 429) {
        showToast(LL.skins.rate_limited());
      } else {
        // 400/422 (and any other HTTP refusal) carry the backend message.
        showToast(outcome.message);
      }
      return;
    }

    showToast(LL.skins.timeout());
  }

  async function handleBuy(lot: SkinLot): Promise<void> {
    if (disposed || buying) return;
    buying = true;
    let posted = false;
    try {
      const cfg = (deps.getUserConfig ?? readUserConfig)();
      if (!cfg.loggedIn) {
        showToast(LL.skins.login_required());
        return;
      }

      let steamId = cfg.steamId;
      if (steamId === null || steamId === '') {
        try {
          steamId = await bridge.whoami();
        } catch {
          steamId = null;
        }
      }

      let url: string | null;
      try {
        url = await tradeUrl.get(steamId);
      } catch {
        // The privacy-page fetch failed. Treat it like any other transport
        // failure: no POST and no retry.
        showToast(LL.skins.timeout());
        return;
      }
      if (url === null) {
        showToast(LL.skins.trade_url_missing());
        openTradeSettingsSafely();
        return;
      }

      busyItemId = lot.itemId;
      if (state) renderBlock(state);
      posted = true;

      let outcome: CreateOrderOutcome;
      try {
        outcome = await api.createOrder({
          itemId,
          paymentId,
          tradeUrl: url,
          lotId: lot.itemId,
          priceRub: lot.priceRub,
        });
      } catch (error) {
        outcome = {
          kind: 'transport',
          message: error instanceof Error && error.message ? error.message : 'network error',
        };
      }

      await applyOutcome(lot, outcome, steamId);
    } finally {
      buying = false;
      busyItemId = null;
      // No automatic retry: only the busy state / mutated rows re-render.
      if (posted && !disposed && state) renderBlock(state);
    }
  }

  async function handleShowMore(): Promise<void> {
    const target = state;
    if (target === null || loadingMore) return;

    if (target.shown < target.lots.length) {
      target.shown = Math.min(target.shown + PAGE_SIZE, target.lots.length);
      renderBlock(target);
      return;
    }
    if (!target.hasMore) return;

    loadingMore = true;
    renderBlock(target);
    try {
      const next = await api.getLots(target.appid, target.name, target.page + 1, paymentId);
      if (disposed || state !== target) return;
      if (next !== null) {
        const seen = new Set(target.lots.map((lot) => lot.itemId));
        for (const lot of next.items) {
          if (seen.has(lot.itemId)) continue;
          seen.add(lot.itemId);
          target.lots.push(lot);
        }
        target.page = next.page > 0 ? next.page : target.page + 1;
        target.hasMore = next.hasMore;
        target.shown = Math.min(target.shown + PAGE_SIZE, target.lots.length);
        recomputeMinPrice(target);
      }
    } catch {
      // A failed page is simply not appended; the user can click again.
    } finally {
      loadingMore = false;
      if (!disposed && state === target) renderBlock(target);
    }
  }

  async function run(url: string): Promise<void> {
    const id = ++runId;
    runController?.abort();
    const controller = new AbortController();
    runController = controller;
    const signal = AbortSignal.any([controller.signal, page.signal]);
    activeSignal = signal;
    currentUrl = url;
    state = null;
    settled = false;
    runInFlight = true;
    removeBlock();

    try {
      const parsed = parseItemUrl(url);
      if (!parsed) return;

      try {
        await ssr.ensureLoaded();
      } catch {
        return;
      }
      if (disposed || id !== runId || signal.aborted) return;

      const desc: ItemDescription | null =
        ssr.itemDescription(parsed.appid, parsed.pathname);
      if (!desc) return;

      const anchor = await waitForElementBy(
        () => findAnchorNow(desc.localizedName),
        signal,
        ANCHOR_TIMEOUT_MS,
      );
      if (!anchor) {
        if (!disposed && id === runId && !signal.aborted) {
          console.warn('[booster-skins] item page anchor not found');
        }
        return;
      }
      if (disposed || id !== runId || signal.aborted) return;

      let summary: Record<string, SummaryEntry>;
      let first: LotsPage | null;
      try {
        [summary, first] = await Promise.all([
          api.getSummary(parsed.appid, [desc.marketHashName], paymentId),
          api.getLots(parsed.appid, desc.marketHashName, 1, paymentId),
        ]);
      } catch {
        // The real client resolves to a fallback, but a throwing fake / future
        // client must not turn the whole mount into a rejected page.
        return;
      }
      if (disposed || id !== runId || signal.aborted) return;

      // The description + anchor + requests resolved; a legitimately empty
      // page must not be re-requested by the watcher.
      settled = true;
      if (first === null || first.items.length === 0) return;

      const lots = [...first.items];
      const entry = summary[desc.marketHashName];
      state = {
        appid: parsed.appid,
        name: desc.marketHashName,
        localizedName: desc.localizedName,
        anchor,
        lots,
        shown: Math.min(PAGE_SIZE, lots.length),
        page: first.page > 0 ? first.page : 1,
        hasMore: first.hasMore,
        minPriceRub: entry?.minPriceRub ?? minPriceOf(lots),
        count: entry?.count ?? lots.length,
      };
      renderBlock(state);
    } finally {
      if (id === runId) runInFlight = false;
    }
  }

  /** Watcher pass: reload the SSR map first, then re-render the stored block.
   *  A run that bailed before `settled` is retried in full. */
  async function pass(signal: AbortSignal, id: number): Promise<void> {
    if (disposed || id !== runId || signal.aborted) return;
    if (block && block.isConnected) return;
    if (runInFlight) return;
    try {
      await ssr.ensureLoaded();
    } catch {
      return;
    }
    if (disposed || id !== runId || signal.aborted) return;
    if (state) {
      renderBlock(state);
      return;
    }
    if (!settled) await run(currentUrl);
  }

  function enqueue(signal: AbortSignal, id: number): Promise<void> {
    const task = chain.then(() => pass(signal, id));
    chain = task.catch(() => undefined);
    return task;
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
        // The initial fire repeats the URL this run already handles.
        if (url === currentUrl) return;
        // Leaving the item page is sb.pages' job: it calls the cleanup below.
        if (!isItemUrl(url)) return;

        // Order matters: abort the old run, drop its block, then force a fresh
        // same-origin SSR read so B can never be mapped from A's data.
        runController?.abort();
        state = null;
        settled = false;
        removeBlock();
        ssr.refresh();
        void run(url);
      });
    } catch {
      // A throwing subscribe must not break the mount; the page still renders.
      unsubscribeUrl = null;
    }
  }

  await run(currentUrl);

  return () => {
    disposed = true;
    runId += 1;
    runController?.abort();
    stopWatching();
    unsubscribeUrl?.();
    block?.remove();
    block = null;
    clearOwnToasts();
    removeSkinsOffersStylesIfUnused();
  };
}
