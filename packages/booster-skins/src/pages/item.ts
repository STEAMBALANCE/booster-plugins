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
// Which lots: a CS2 item page is a bucket group page listing every exterior
// and StatTrak™ / Souvenir version (`/market/listings/730/G…`), and Steam's
// filter panel narrows it through `category_<Category>=<tag>` URL params.
// The offers follow the same list: every version of the group whose Steam
// tags pass the current filters, merged and sorted by price. Of the price
// filter only the maximum applies: Steam carries it over from the search page,
// where our badge promises a price below Steam's, so a minimum must not hide
// the very lots the user came for. A filter we cannot apply to our lots
// (float, pattern, stickers) shows no offers at all — never lots Steam's own
// list excludes. A filter change re-runs the page like a navigation.
//
// Everything here follows the same rules as the search page:
// - exact `market_hash_name`s come only from Steam's query state (live React
//   Query cache, else SSR);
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
import { removeSbpStylesIfUnused } from '../components/sbp-mark';
import {
  buildListingCards, buildOrdersBlock, cheapestLot, findStickerTemplate, findSteamMount,
  steamMountConnected, type SteamMount,
} from '../components/skins-native';
import {
  PREVIEW_3D_ID, placePreview3d, removePreview3d, removePreview3dStyles,
} from '../components/preview-3d';
import {
  SKELETON_CLASS, buildGridSkeleton, buildLegacySkeleton, buildOrdersSkeleton,
} from '../components/skins-skeleton';
import { lingerUntilDetached, waitForElementBy } from '../lib/dom';
import { waitForHydration } from '../lib/hydration';
import type { SkinsBridge } from '../lib/bridge';
import { formatRub } from '../lib/format';
import { inspectItemForLot } from '../lib/inspect';
import type { ItemVariant, SsrMapService } from '../lib/ssr-map';
import type { TradeUrlService } from '../lib/trade-url';
import type {
  AppId, CreateOrderOutcome, LotsPage, ServiceItems, SkinLot, SkinsApi,
} from '../lib/types';
import { filtersIdentity, matchesFilters, parseListingFilters } from '../lib/variants';
import { LL } from '../i18n';
import { aggregateSummary, type UrlChangeSource } from './search';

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
  /** Service item id per game, cached by the installer. A game without one
   *  is not on sale: its pages render nothing. */
  itemIds: ServiceItems;
  /** The backend said `itemIds` are stale (`game_mismatch`): the installer
   *  forgets its cached answer so the next page asks again. */
  onStaleItems?: () => void;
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
  /** How long the offers may outlive a teardown while Steam still shows the
   *  old page (see lingerUntilDetached). */
  lingerMs?: number;
}

/** Where the offers render: inside Steam's layout, or the legacy fallback. */
type LegacyMount = { kind: 'legacy'; anchor: HTMLElement };
type ItemMount = SteamMount | LegacyMount;

/** Paging position of one version's lots. */
interface VariantCursor {
  variant: ItemVariant;
  page: number;
  hasMore: boolean;
}

interface ItemState {
  appid: AppId;
  /** Name used when a lot carries no version (never on a merged page). */
  name: string;
  localizedName: string;
  mount: ItemMount;
  /** Every version's lots, cheapest first (the shown prefix stays put). */
  lots: SkinLot[];
  shown: number;
  cursors: VariantCursor[];
  minPriceRub: number | null;
  count: number;
  /** The URL's maximum price: dearer lots are never listed. */
  maxPriceRub: number | null;
}

interface ParsedItemUrl {
  appid: AppId;
  pathname: string;
  search: string;
}

/** First page of every version that has lots, merged. */
interface FirstLoad {
  lots: SkinLot[];
  cursors: VariantCursor[];
  minPriceRub: number | null;
  count: number;
}

const ROOT_ID = 'booster-skins-offers';
const TOAST_CLASS = 'booster-skins-toast';
const TOAST_STYLE_ID = 'booster-skins-toast-style';
const TOAST_DURATION_MS = 5000;
const ANCHOR_TIMEOUT_MS = 5000;
const LINGER_MS = 10_000;
const DEBOUNCE_MS = 150;
const RETRY_FLOOR_MS = 3000;
const PAGE_SIZE = 10;
/** Cards per step on a listing grid: one row of cards plus the more tile. */
const GRID_PAGE_SIZE = 5;
const ITEM_PATH_RE = /\/market\/listings\/(730|570)\/([^/?#]+)/;

function removeOwnStylesIfUnused(): void {
  removeSkinsOffersStylesIfUnused();
  removeSbpStylesIfUnused();
}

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
  return { appid: match[1] === '730' ? 730 : 570, pathname: parsed.pathname, search: parsed.search };
}

/** appid + decoded item segment + the list filters. Sorting, paging and the
 *  hash keep the identity; a filter change (StatTrak™, exterior) does not. */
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
  return `${match[1]}/${name}?${filtersIdentity(parsed.search)}`;
}

function annotate(lot: SkinLot, variant: ItemVariant): SkinLot {
  return {
    ...lot,
    variant: {
      marketHashName: variant.marketHashName,
      localizedName: variant.localizedName,
      type: variant.type,
    },
  };
}

function byPrice(a: SkinLot, b: SkinLot): number {
  return a.priceRub - b.priceRub;
}

/** One page of a version's lots under the maximum price. The backend lists
 *  them cheapest first, so a page that reaches the maximum is the last one. */
function capPage(page: LotsPage, maxPriceRub: number | null): LotsPage {
  if (maxPriceRub === null) return page;
  const items = page.items.filter((lot) => lot.priceRub <= maxPriceRub);
  return items.length === page.items.length ? page : { ...page, items, hasMore: false };
}

/** Append one version's page to the merged list: lots already present are
 *  skipped and only the part not shown yet is re-sorted, so cards on screen
 *  never move. */
function mergeLots(
  current: readonly SkinLot[],
  shown: number,
  incoming: readonly SkinLot[],
): SkinLot[] {
  const seen = new Set(current.map((lot) => lot.itemId));
  const fresh: SkinLot[] = [];
  for (const lot of incoming) {
    if (seen.has(lot.itemId)) continue;
    seen.add(lot.itemId);
    fresh.push(lot);
  }
  const head = current.slice(0, shown);
  const tail = [...current.slice(shown), ...fresh].sort(byPrice);
  return [...head, ...tail];
}

function hasMoreLots(target: ItemState): boolean {
  return target.cursors.some((cursor) => cursor.hasMore);
}

/** The versions Steam's list shows under the URL's filters; none when the
 *  URL filters by something our lots cannot be matched against. */
function filterVariants(variants: readonly ItemVariant[], search: string): ItemVariant[] {
  const filters = parseListingFilters(search);
  return filters.supported
    ? variants.filter((variant) => matchesFilters(variant.tags, filters))
    : [];
}

function variantsKey(variants: readonly ItemVariant[]): string {
  return variants.map((variant) => variant.marketHashName).sort().join('\n');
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

export function startItemPage(
  page: PageContext,
  deps: ItemPageDeps,
): { ready: Promise<void>; cleanup: () => void } | undefined {
  const { api, ssr, tradeUrl, bridge, paymentId, itemIds } = deps;
  const now = deps.now ?? Date.now;
  if (!paymentId) return;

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
  /** Versions the current run resolved (variantsKey); null before that. */
  let resolvedKey: string | null = null;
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
    removePreview3d();
    // Never overlap the root: a stale block from a previous run is removed.
    for (const existing of document.querySelectorAll(`#${ROOT_ID}`)) existing.remove();
  }

  function recomputeMinPrice(target: ItemState): void {
    target.minPriceRub = minPriceOf(target.lots);
  }

  /** «3D» button wiring: the viewer input is built from the lot + exact
   *  market_hash_name; the click goes to the Main companion via the bridge. */
  function inspect3dOptions(target: ItemState): {
    canInspect3d(lot: SkinLot): boolean;
    onInspect3d(lot: SkinLot): void;
  } {
    const itemOf = (lot: SkinLot) =>
      inspectItemForLot(target.appid, lot.variant?.marketHashName ?? target.name, lot);
    return {
      canInspect3d: (lot) => itemOf(lot) !== null,
      onInspect3d: (lot) => {
        const item = itemOf(lot);
        if (!item) return;
        try {
          bridge.openInspect3d(item);
        } catch {
          // A failed publish only means no window; nothing to undo.
        }
      },
    };
  }

  /** Commodity pages: the «3D» button for the cheapest lot (it stands for all
   *  of them) sits on the item preview, not in the order block. */
  function syncPreview3d(target: ItemState): void {
    const cheapest = target.mount.kind === 'orders' ? cheapestLot(target.lots) : null;
    const options = inspect3dOptions(target);
    if (!cheapest || !options.canInspect3d(cheapest)) {
      removePreview3d();
      return;
    }
    placePreview3d(() => options.onInspect3d(cheapest));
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
        wrap: mount.wrap,
        lots: target.lots,
        shown: target.shown,
        busyItemId,
        hasMore: hasMoreLots(target),
        loadingMore,
        onBuy: (lot) => { void handleBuy(lot); },
        onShowMore: () => { void handleShowMore(); },
        ...inspect3dOptions(target),
      });
      if (native) mount.grid.insertBefore(native, mount.grid.firstChild);
    }
    if (native) {
      ensureSkinsOffersStyles();
      block = native;
      syncPreview3d(target);
      return;
    }
    removePreview3d();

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
      hasMore: hasMoreLots(target),
      loadingMore,
      onBuy: (lot) => { void handleBuy(lot); },
      onShowMore: () => { void handleShowMore(); },
      ...inspect3dOptions(target),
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
      // The order exists from here on, paid or not: record it for "My orders"
      // before the payment window, as checkout does for keys and top-ups.
      bridge.reportOrder(outcome.uid);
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
          showToast(LL.skins.price_changed({ old: formatRub(oldPrice), new: formatRub(newPrice) }));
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
        case 'game_mismatch': {
          // Our item ids are stale (items were reconfigured): forget them so
          // the next page asks the backend again instead of failing for the
          // rest of the cache TTL.
          try {
            deps.onStaleItems?.();
          } catch {
            // Best effort: the cache still expires with its TTL.
          }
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
    let busyShown = false;
    try {
      const cfg = (deps.getUserConfig ?? readUserConfig)();
      if (!cfg.loggedIn) {
        showToast(LL.skins.login_required());
        return;
      }

      // The clicked button turns busy right away: the steam id / trade URL
      // lookups below can take a network round trip before the POST.
      busyItemId = lot.itemId;
      busyShown = true;
      if (target) renderBlock(target);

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

      // The order goes to the service item of the lot's game.
      const itemId = target === null ? undefined : itemIds[target.appid];
      if (itemId === undefined) {
        showToast(LL.skins.temporarily_unavailable());
        return;
      }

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
        if (busyShown && !disposed && target !== null && state === target) {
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
    const open = target.cursors.filter((cursor) => cursor.hasMore);
    if (open.length === 0) return;

    loadingMore = true;
    renderBlock(target);
    try {
      // The next page of every version that has one; a failed version is
      // simply not appended and stays open for the next click.
      const pages = await Promise.all(open.map((cursor) => api
        .getLots(target.appid, cursor.variant.marketHashName, cursor.page + 1, paymentId)
        .catch(() => null)));
      if (disposed || state !== target) return;
      let lots = target.lots;
      open.forEach((cursor, index) => {
        const answer = pages[index];
        if (!answer) return;
        const next = capPage(answer, target.maxPriceRub);
        lots = mergeLots(lots, target.shown, next.items.map((lot) => annotate(lot, cursor.variant)));
        cursor.page = next.page > 0 ? next.page : cursor.page + 1;
        cursor.hasMore = next.hasMore;
      });
      target.lots = lots;
      target.shown = Math.min(target.shown + step, target.lots.length);
      recomputeMinPrice(target);
    } catch {
      // A failed page is simply not appended; the user can click again.
    } finally {
      loadingMore = false;
      if (!disposed && state === target) renderBlock(target);
    }
  }

  /** Summary for every shown version, then page 1 of each version that has
   *  lots. null when any request failed (the caller retries the whole load). */
  async function loadFirst(
    appid: AppId,
    variants: readonly ItemVariant[],
    maxPriceRub: number | null,
    signal: AbortSignal,
  ): Promise<FirstLoad | null> {
    const summary = await api.getSummary(appid, variants.map((v) => v.marketHashName), paymentId, signal);
    if (signal.aborted || summary === null) return null;
    // A single exact item always asks for its lots (as before groups existed);
    // in a group only the versions the summary lists are worth a request.
    const minOf = (variant: ItemVariant) =>
      summary[variant.marketHashName]?.minPriceRub ?? Number.POSITIVE_INFINITY;
    const withLots = (variants.length === 1
      ? [...variants]
      : variants.filter((variant) => (summary[variant.marketHashName]?.count ?? 0) > 0
        && (maxPriceRub === null || minOf(variant) <= maxPriceRub)))
      .sort((a, b) => minOf(a) - minOf(b));
    const pages: (LotsPage | null)[] = await Promise.all(withLots.map((variant) =>
      api.getLots(appid, variant.marketHashName, 1, paymentId)));
    if (pages.some((page) => page === null)) return null;

    let lots: SkinLot[] = [];
    const cursors: VariantCursor[] = [];
    withLots.forEach((variant, index) => {
      const page = capPage(pages[index]!, maxPriceRub);
      lots = mergeLots(lots, 0, page.items.map((lot) => annotate(lot, variant)));
      cursors.push({ variant, page: page.page > 0 ? page.page : 1, hasMore: page.hasMore });
    });
    const total = aggregateSummary(withLots.map((variant) => summary[variant.marketHashName] ?? null));
    // The summary counts every lot. Under a maximum price the loaded list is
    // the exact answer once no version has more pages.
    const exact = maxPriceRub !== null && !cursors.some((cursor) => cursor.hasMore);
    return {
      lots,
      cursors,
      minPriceRub: total?.minPriceRub ?? null,
      count: exact ? lots.length : total?.count ?? lots.length,
    };
  }

  /** Loading placeholder in the slot the offers are about to take. Steam's
   *  layout kinds each get their own; null when nothing fits. */
  function showSkeleton(mount: ItemMount): HTMLElement | null {
    for (const existing of document.querySelectorAll(`#${ROOT_ID}`)) existing.remove();
    let skeleton: HTMLElement;
    if (mount.kind === 'grid') {
      skeleton = buildGridSkeleton(mount.card, mount.wrap);
      mount.grid.insertBefore(skeleton, mount.grid.firstChild);
    } else if (mount.kind === 'orders') {
      skeleton = buildOrdersSkeleton(mount.block);
      mount.container.insertBefore(skeleton, mount.container.firstChild);
    } else {
      skeleton = buildLegacySkeleton();
      mount.anchor.insertAdjacentElement('afterend', skeleton);
    }
    ensureSkinsOffersStyles();
    return skeleton;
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
    resolvedKey = null;
    runInFlight = true;
    removeBlock();
    let skeleton: HTMLElement | null = null;

    try {
      const parsed = parseItemUrl(url);
      if (!parsed) return;
      // This game is not on sale: nothing to show until a real URL change.
      if (itemIds[parsed.appid] === undefined) {
        settled = true;
        return;
      }

      try {
        await ssr.ensureLoaded();
      } catch {
        return;
      }
      if (disposed || id !== runId || signal.aborted) return;

      let variants = ssr.itemVariants(parsed.appid, parsed.pathname);
      if (variants.length === 0 && !ssr.isLive()) {
        // A fresh mount after SPA navigation can still see the previous page's
        // hydrated query state. Drop it and try one same-origin read.
        ssr.refresh();
        try {
          await ssr.ensureLoaded();
        } catch {
          return;
        }
        if (disposed || id !== runId || signal.aborted) return;
        variants = ssr.itemVariants(parsed.appid, parsed.pathname);
      }
      if (variants.length === 0) {
        if (ssr.isLive()) {
          // Steam is still loading this item into its live cache: the next
          // DOM mutation retries (no request involved).
          retryNotBefore = 0;
          return;
        }
        // Still missing after the one forced read: repeating the same forced
        // fetch on every DOM mutation cannot recover it. Settle and wait for
        // a real URL change to start a fresh run.
        settled = true;
        retryNotBefore = now() + RETRY_FLOOR_MS;
        return;
      }

      // Only the versions Steam's own list shows under the current filters.
      const shownVariants = filterVariants(variants, parsed.search);
      resolvedKey = variantsKey(shownVariants);
      if (shownVariants.length === 0) {
        settled = true;
        return;
      }
      const primary = shownVariants[0]!;

      // The exact names are known: ask for the lots right away, while Steam is
      // still rendering the layout we mount into, instead of after it.
      // `null` stands for "a request failed or threw" — the watcher retries.
      let dataReady = false;
      const { maxPriceRub } = parseListingFilters(parsed.search);
      const data = loadFirst(parsed.appid, shownVariants, maxPriceRub, signal).then(
        (result) => result,
        () => null,
      ).finally(() => {
        dataReady = true;
      });

      const found = await waitForElementBy(
        findMountNow,
        signal,
        deps.mountTimeoutMs ?? ANCHOR_TIMEOUT_MS,
      );
      if (disposed || id !== runId || signal.aborted) return;
      const mount = found ?? findHeadingMount(primary.localizedName);
      if (!mount) {
        if (!disposed && id === runId && !signal.aborted) {
          console.warn('[booster-skins] item page anchor not found');
        }
        return;
      }
      if (disposed || id !== runId || signal.aborted) return;
      // Not a node into Steam's server markup before React owns it (a
      // hydration mismatch makes React re-render the whole page).
      await waitForHydration(
        mount.kind === 'grid' ? mount.grid : mount.kind === 'orders' ? mount.container : mount.anchor,
        signal,
      );
      if (disposed || id !== runId || signal.aborted) return;

      // The layout is there but our lots are not: hold their slot with a
      // placeholder so the user sees they are on the way.
      if (!dataReady) {
        try {
          skeleton = showSkeleton(mount);
        } catch {
          skeleton = null;
        }
      }

      const first = await data;
      if (disposed || id !== runId || signal.aborted) return;

      // A null load is a failure (transport / 429 / 5xx / bad envelope), not
      // an empty result: leave `settled` false so the watcher may retry,
      // bounded by the floor. A real answer — even with zero lots — settles.
      if (first === null) {
        retryNotBefore = now() + RETRY_FLOOR_MS;
        return;
      }
      settled = true;
      if (first.lots.length === 0) return;

      const lots = first.lots;
      state = {
        appid: parsed.appid,
        name: primary.marketHashName,
        localizedName: primary.localizedName,
        mount,
        lots,
        shown: 0,
        cursors: first.cursors,
        minPriceRub: first.minPriceRub ?? minPriceOf(lots),
        count: first.count,
        maxPriceRub,
      };
      state.shown = Math.min(pageStep(state), lots.length);
      const replacing = skeleton?.isConnected === true;
      renderBlock(state);
      if (replacing && block) block.classList.add('booster-skins-enter');
    } finally {
      // Whatever happened, a placeholder never outlives its run: rendering
      // swept it already, and a failed / empty / stale run must not leave it.
      if (skeleton && skeleton !== block) {
        skeleton.remove();
        if (!disposed) removeOwnStylesIfUnused();
      }
      if (id === runId) runInFlight = false;
    }
  }

  /** Watcher pass: reload the SSR map first, then re-render the stored block.
   *  A run that bailed before `settled` is retried in full. */
  async function pass(signal: AbortSignal, id: number): Promise<void> {
    if (disposed || id !== runId || signal.aborted) return;
    // Steam's live cache fills in while the page loads (after an SPA
    // navigation the URL changes first): a run that resolved its versions
    // early re-runs once the set for this URL changed. No request involved.
    if (ssr.isLive() && resolvedKey !== null && !runInFlight && !buying && !loadingMore) {
      const parsed = parseItemUrl(currentUrl);
      if (parsed) {
        try {
          await ssr.ensureLoaded();
        } catch {
          return;
        }
        if (disposed || id !== runId || signal.aborted) return;
        const key = variantsKey(filterVariants(ssr.itemVariants(parsed.appid, parsed.pathname), parsed.search));
        if (key !== '' && key !== resolvedKey) {
          await run(currentUrl);
          return;
        }
      }
    }
    if (block && block.isConnected) {
      // React re-rendered the hero alone: put the preview's 3D button back.
      if (state?.mount.kind === 'orders' && !document.getElementById(PREVIEW_3D_ID)) {
        syncPreview3d(state);
      }
      return;
    }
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

  const ready = run(currentUrl);

  function cleanup(): void {
    disposed = true;
    runId += 1;
    runController?.abort();
    stopWatching();
    unsubscribeUrl?.();
    clearOwnToasts();
    // The URL changes the moment a link is clicked, while Steam keeps showing
    // this page until the next one has loaded: the offers stay (inert) until
    // Steam replaces the markup they sit in, then the styles go too.
    const leaving = block;
    block = null;
    const preview = document.getElementById(PREVIEW_3D_ID);
    if (preview) preview.setAttribute('inert', '');
    for (const placeholder of document.querySelectorAll(`#${ROOT_ID}.${SKELETON_CLASS}`)) {
      placeholder.remove();
    }
    if (leaving?.isConnected) leaving.setAttribute('inert', '');
    lingerUntilDetached(
      [leaving, preview].filter((node): node is HTMLElement => node !== null),
      deps.lingerMs ?? LINGER_MS,
      () => {
        removeOwnStylesIfUnused();
        if (!document.getElementById(PREVIEW_3D_ID)) removePreview3dStyles();
      },
    );
  }
  return { ready, cleanup };
}
