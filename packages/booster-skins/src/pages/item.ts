// Item page (`/market/listings/<appid>/<item>`): mounts our offers inside
// Steam's own layout and owns the whole buy flow.
//
// Where the offers go (see components/skins-native.ts):
// - commodity pages (cases, stickers, …): a copy of Steam's sell-order block,
//   placed first in the row of order blocks; its "Buy" takes the cheapest lot;
// - per-item listing pages: copies of Steam's listing card, one per lot,
//   prepended to the listing grid, each with its own "Buy";
// - neither found within the timeout: the standalone block after the
//   localized title (legacy layout).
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
import {
  buildListingCards, buildOrdersBlock, findStickerTemplate, findSteamMount,
  steamMountConnected, type SteamMount,
} from '../components/skins-native';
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
  /** Clock seam for the failed-`getLots` retry floor. */
  now?: () => number;
  /** How long to wait for Steam's purchase panel / listing grid before
   *  falling back to the standalone block under the title. */
  mountTimeoutMs?: number;
}

/** Where the offers render: inside Steam's layout, or the legacy fallback. */
type LegacyMount = { kind: 'legacy'; anchor: HTMLElement };
type ItemMount = SteamMount | LegacyMount;

interface ItemState {
  appid: AppId;
  name: string;
  localizedName: string;
  mount: ItemMount;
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
const RETRY_FLOOR_MS = 3000;
const PAGE_SIZE = 10;
/** Cards per step on a listing grid: one row of cards plus the more tile. */
const GRID_PAGE_SIZE = 5;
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

/** appid + decoded item segment; query/hash changes keep the same identity. */
function itemIdentity(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const match = ITEM_PATH_RE.exec(parsed.pathname);
  if (!match) return null;
  let name = match[2] ?? '';
  try {
    name = decodeURIComponent(name);
  } catch {
    // keep the raw segment
  }
  return `${match[1]}/${name}`;
}

function isItemUrl(url: string): boolean {
  return parseItemUrl(url) !== null;
}

/** Legacy purchase panel: the first `table` whose nearest ancestor also
 *  holds a green-accent buy *link* (the pre-React market markup). */
function findLegacyPanel(): LegacyMount | null {
  for (const table of document.querySelectorAll<HTMLElement>('table')) {
    if (table.closest(`#${ROOT_ID}`)) continue;
    let candidate: HTMLElement | null = table.parentElement;
    while (candidate && candidate !== document.body && candidate !== document.documentElement) {
      if (candidate.querySelector('a[data-accent-color="green"]')) {
        return { kind: 'legacy', anchor: candidate };
      }
      candidate = candidate.parentElement;
    }
  }
  return null;
}

/** Last resort: the H2 carrying the localized item name. */
function findHeadingMount(localizedName: string): LegacyMount | null {
  for (const heading of document.querySelectorAll<HTMLElement>('h2')) {
    if ((heading.textContent ?? '').trim() === localizedName) {
      return { kind: 'legacy', anchor: heading };
    }
  }
  return null;
}

/** Steam's own layout first; every lookup is structural, independent of the
 *  client language. */
function findMountNow(): ItemMount | null {
  return findSteamMount() ?? findLegacyPanel();
}

function mountConnected(mount: ItemMount): boolean {
  return mount.kind === 'legacy' ? mount.anchor.isConnected : steamMountConnected(mount);
}

function pageStep(target: ItemState): number {
  return target.mount.kind === 'grid' ? GRID_PAGE_SIZE : PAGE_SIZE;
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
    // Login is independent of a usable id: a logged-in session without a
    // SteamID64 still reaches the `whoami` fallback in the buy flow.
    loggedIn: cfg?.logged_in === true,
    steamId: typeof cfg?.steamid === 'string' && cfg.steamid !== '0'
      ? cfg.steamid
      : null,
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
  const now = deps.now ?? Date.now;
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
  // A null `getLots` page leaves `settled` false but must not loop on every
  // DOM mutation: the watcher waits at least RETRY_FLOOR_MS before retrying.
  let retryNotBefore = 0;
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
    let mount: ItemMount | null = target.mount;
    if (!mountConnected(mount)) {
      // React re-rendered the panel / grid. A Steam layout is only ever
      // replaced by a Steam layout: while it is mid-render the watcher simply
      // tries again on the next mutation.
      mount = mount.kind === 'legacy'
        ? findMountNow() ?? findHeadingMount(target.localizedName)
        : findSteamMount();
      if (!mount) return;
      target.mount = mount;
    }

    // Replace, never overlap, the offers root.
    for (const existing of document.querySelectorAll(`#${ROOT_ID}`)) existing.remove();

    let native: HTMLElement | null = null;
    if (mount.kind === 'orders') {
      native = buildOrdersBlock(mount.block, {
        lots: target.lots,
        minPriceRub: target.minPriceRub,
        count: target.count,
        busy: busyItemId !== null,
        onBuy: (lot) => { void handleBuy(lot); },
      });
      if (native) mount.container.insertBefore(native, mount.container.firstChild);
    } else if (mount.kind === 'grid') {
      native = buildListingCards(mount.card, findStickerTemplate(mount.grid), {
        lots: target.lots,
        shown: target.shown,
        busyItemId,
        hasMore: target.hasMore,
        loadingMore,
        onBuy: (lot) => { void handleBuy(lot); },
        onShowMore: () => { void handleShowMore(); },
      });
      if (native) mount.grid.insertBefore(native, mount.grid.firstChild);
    }
    if (native) {
      ensureSkinsOffersStyles();
      block = native;
      return;
    }

    // Unexpected Steam markup: the standalone block keeps the offers usable.
    let legacy: LegacyMount;
    if (mount.kind === 'legacy') {
      legacy = mount;
    } else {
      const fallback = findHeadingMount(target.localizedName);
      if (!fallback) return;
      legacy = fallback;
      target.mount = fallback;
      target.shown = Math.min(Math.max(target.shown, PAGE_SIZE), target.lots.length);
    }
    const anchor = legacy.anchor;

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
    target: ItemState | null,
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
          // A late outcome for page A must not rewrite page B's row or header.
          if (target !== null && state === target) {
            lot.priceRub = newPrice;
            recomputeMinPrice(target);
          }
          showToast(LL.skins.price_changed({ old: oldPrice, new: newPrice }));
          return;
        }
        case 'item_unavailable': {
          showToast(LL.skins.item_unavailable());
          if (target !== null && state === target) {
            target.lots = target.lots.filter((entry) => entry.itemId !== lot.itemId);
            target.count = Math.max(0, target.count - 1);
            target.shown = Math.min(target.shown, target.lots.length);
            recomputeMinPrice(target);
            if (target.lots.length === 0) {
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
          showToast(outcome.message === null ? LL.skins.order_failed() : LL.skins.cannot_buy({ message: outcome.message }));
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
        return;
      }
      if (outcome.status < 500) {
        // 400/422 (and any other HTTP refusal): backend message, else generic.
        showToast(outcome.message ?? LL.skins.order_failed());
        return;
      }
      // 5xx leaves the order state unknown: fall through to the timeout copy.
    }

    showToast(LL.skins.timeout());
  }

  async function handleBuy(lot: SkinLot): Promise<void> {
    if (disposed) return;
    if (buying) {
      // The synchronous guard keeps the single-POST invariant; the toast keeps
      // a second click from being a silent no-op during the POST budget.
      showToast(LL.skins.order_pending());
      return;
    }
    const target = state;
    const runIdAtStart = runId;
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
      // A navigated-away run must not touch B's block or POST A's lot.
      if (disposed || state !== target) return;

      let url: string | null;
      try {
        url = await tradeUrl.get(steamId);
      } catch {
        if (disposed || state !== target) return;
        // The privacy-page fetch failed. Treat it like any other transport
        // failure: no POST and no retry.
        showToast(LL.skins.timeout());
        return;
      }
      if (disposed || state !== target) return;
      if (url === null) {
        showToast(LL.skins.trade_url_missing());
        openTradeSettingsSafely();
        return;
      }

      busyItemId = lot.itemId;
      if (target) renderBlock(target);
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

      await applyOutcome(target, lot, outcome, steamId);
    } finally {
      // Only the run that placed this order may clear the flags. An old A POST
      // resolving after B started its own POST must not unlock a second B POST.
      if (runId === runIdAtStart) {
        buying = false;
        busyItemId = null;
        // No automatic retry: only the busy state / mutated rows re-render, and
        // never a different page's block after an A → B navigation.
        if (posted && !disposed && target !== null && state === target) {
          renderBlock(target);
        }
      }
    }
  }

  async function handleShowMore(): Promise<void> {
    const target = state;
    if (target === null || loadingMore) return;

    const step = pageStep(target);
    if (target.shown < target.lots.length) {
      target.shown = Math.min(target.shown + step, target.lots.length);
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
        target.shown = Math.min(target.shown + step, target.lots.length);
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

      let desc: ItemDescription | null =
        ssr.itemDescription(parsed.appid, parsed.pathname);
      if (!desc) {
        // A fresh mount after SPA navigation can still see the previous page's
        // hydrated query state. Drop it and try one same-origin read.
        ssr.refresh();
        try {
          await ssr.ensureLoaded();
        } catch {
          return;
        }
        if (disposed || id !== runId || signal.aborted) return;
        desc = ssr.itemDescription(parsed.appid, parsed.pathname);
        if (!desc) {
          // Still missing after the one forced read: repeating the same forced
          // fetch on every DOM mutation cannot recover it. Settle and wait for
          // a real URL change to start a fresh run.
          settled = true;
          retryNotBefore = now() + RETRY_FLOOR_MS;
          return;
        }
      }

      const found = await waitForElementBy(
        findMountNow,
        signal,
        deps.mountTimeoutMs ?? ANCHOR_TIMEOUT_MS,
      );
      if (disposed || id !== runId || signal.aborted) return;
      const mount = found ?? findHeadingMount(desc.localizedName);
      if (!mount) {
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

      // A null page is a failure (transport / 429 / 5xx / bad envelope), not an
      // empty result: leave `settled` false so the watcher may retry, bounded
      // by the floor. A non-null page — even with zero lots — is settled.
      if (first === null) {
        retryNotBefore = now() + RETRY_FLOOR_MS;
        return;
      }
      settled = true;
      if (first.items.length === 0) return;

      const lots = [...first.items];
      const entry = summary[desc.marketHashName];
      state = {
        appid: parsed.appid,
        name: desc.marketHashName,
        localizedName: desc.localizedName,
        mount,
        lots,
        shown: 0,
        page: first.page > 0 ? first.page : 1,
        hasMore: first.hasMore,
        minPriceRub: entry?.minPriceRub ?? minPriceOf(lots),
        count: entry?.count ?? lots.length,
      };
      state.shown = Math.min(pageStep(state), lots.length);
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
    // A settled run with no state (terminal missing description / an empty
    // lots page) cannot change by reloading the same map on every mutation.
    if (!state && settled) return;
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
    if (!settled) {
      if (now() < retryNotBefore) return;
      await run(currentUrl);
    }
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
        // Same item (query/hash/pagination): keep the run, block and flags.
        if (itemIdentity(url) === itemIdentity(currentUrl)) {
          currentUrl = url;
          return;
        }

        // Order matters: abort the old run, drop its block, then force a fresh
        // same-origin SSR read so B can never be mapped from A's data.
        runController?.abort();
        // Per-page flags must not leak into B (a stuck `buying` would silently
        // drop every click there).
        buying = false;
        busyItemId = null;
        loadingMore = false;
        retryNotBefore = 0;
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
