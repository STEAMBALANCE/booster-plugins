// Installer for booster-skins: the single place that asks the backend whether
// the skins service is available, and registers the page-mods.
//
// The pages are registered immediately, but backend availability (SBP payment
// id + skins service item) is resolved lazily the first time one of them
// mounts, through one memoized promise shared by all. The web installer runs
// on every steamcommunity.com page, so nothing is requested elsewhere. No SBP
// method / no service item (or a failed request) makes that mount render
// nothing; such a failure is retried by a later mount, no sooner than 60 s
// after it.
//
// Each Steam page is a fresh document, so the answer (two sequential backend
// requests, 3–5 s together) is remembered in localStorage for
// AVAILABILITY_CACHE_TTL_MS. The search page and the market home do not wait
// for it: they show their loading state at once and take it back if the
// service turns out to be unavailable. The item page still waits for it. A
// negative answer is remembered too, for the rest of its retry floor.
//
// The search-box suggestions badges (pages/suggestions.ts) run on every
// market page, beside whichever of the other pages matches.
//
// The item and search pages get the framework's `onUrlChange` as a dep (the injected global `sb` only publishes
// `plugins.register`), so in-page navigation is handled by the pages
// themselves while sb.pages owns entering/leaving a match.

import { ContextKind } from '@steambalance/booster-framework';
import type { PluginContext } from '@steambalance/booster-framework/api-types';
import { createSkinsApi } from './lib/api';
import type { AppId, ServiceItems, SkinsApi } from './lib/types';
import { createSkinsBridge } from './lib/bridge';
import { createSsrMapService } from './lib/ssr-map';
import { createTradeUrlService } from './lib/trade-url';
import { installSkinsMain } from './main/install';
import { mountHomePills } from './pages/home';
import { mountHomeShowcase } from './pages/home-showcase';
import { loadShowcase } from './lib/showcase';
import { startItemPage } from './pages/item';
import { startSearchPage } from './pages/search';
import { isTradeOffersUrl, startTradeOffersPage } from './pages/tradeoffers';
import { isTradeOfferWindowUrl, startTradeOfferWindowPage } from './pages/tradeoffer-window';
import { startSuggestionBadges } from './pages/suggestions';

export { installSkinsMain };

/** Installer signature shared by both context kinds. */
export type SkinsInstaller = (ctx: PluginContext) => Promise<() => void>;

const COMMUNITY_HOST = 'steamcommunity.com';
const ITEM_PATH_RE = /^\/market\/listings\/(730|570)\//;
const SEARCH_PATHS: ReadonlySet<string> = new Set([
  '/market/search', '/market/', '/market',
]);

/** Item page: a 730/570 listing on the Community Market. */
export function isItemPage(url: URL): boolean {
  return url.hostname === COMMUNITY_HOST && ITEM_PATH_RE.test(url.pathname);
}

/** Market home: the «Цена ниже» pills under the CS2 / Dota 2 tiles. */
export function isHomePage(url: URL): boolean {
  return url.hostname === COMMUNITY_HOST
    && (url.pathname === '/market/' || url.pathname === '/market');
}

/** Any Community Market page: they all carry Steam's search box. */
export function isMarketPage(url: URL): boolean {
  return url.hostname === COMMUNITY_HOST
    && (url.pathname === '/market' || url.pathname.startsWith('/market/'));
}

/** Search/catalog page. The appid filter is done later by row parsing. */
export function isSearchPage(url: URL): boolean {
  return url.hostname === COMMUNITY_HOST && SEARCH_PATHS.has(url.pathname);
}

/** The games the home showcase links to (their search, the «only
 *  SteamBooster» filter on): the ones on sale, CS2 first. */
export function showcaseApps(itemIds: ServiceItems): AppId[] {
  return ([730, 570] as const).filter((app) => itemIds[app] !== undefined);
}

export function selectInstaller(kind: ContextKind): SkinsInstaller {
  return kind === ContextKind.Main ? installSkinsMain : installSkinsWeb;
}

/** Minimum gap between two availability attempts after a failed one. */
export const AVAILABILITY_RETRY_MS = 60_000;
/** How long a successful availability answer is reused by later pages. */
export const AVAILABILITY_CACHE_TTL_MS = 10 * 60_000;
const AVAILABILITY_KEY = 'sb-skins-availability';

type AvailabilityStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultAvailabilityStorage(): AvailabilityStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export interface Availability {
  paymentId: string;
  /** Order `itemId` per game on sale (at least one). */
  itemIds: ServiceItems;
}

export interface InstallOptions {
  /** Clock for the retry floor; defaults to Date.now. */
  now?: () => number;
  /** Where the availability answer is remembered; defaults to localStorage. */
  storage?: AvailabilityStorage | null;
}

/** The memoized lookup, plus what is already known without waiting:
 *  undefined = not known yet, null = known unavailable (retry floor). */
export interface AvailabilityLookup {
  (): Promise<Availability | null>;
  peek(): Availability | null | undefined;
  /** Forget a success whose `itemIds` turned out stale (`game_mismatch`):
   *  here and in storage, so the next lookup asks the backend at once. */
  invalidate(): void;
}

/** What an earlier document learned: a success (for the cache TTL), a
 *  failure (`failedAt`, for the retry floor only — so a hard load inside the
 *  floor shows no loading state it would take back), or nothing usable. */
type Stored = { ok: Availability } | { failedAt: number } | null;

function readStored(storage: AvailabilityStorage | null, now: number): Stored {
  try {
    const raw = storage?.getItem(AVAILABILITY_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return null;
    const { paymentId, itemIds, at, unavailable } = value as Record<string, unknown>;
    if (typeof at !== 'number' || now - at < 0) return null;
    if (unavailable === true) return now - at < AVAILABILITY_RETRY_MS ? { failedAt: at } : null;
    if (typeof paymentId !== 'string' || !paymentId) return null;
    const items = readServiceItems(itemIds);
    if (items === null) return null;
    if (now - at >= AVAILABILITY_CACHE_TTL_MS) return null;
    return { ok: { paymentId, itemIds: items } };
  } catch {
    return null;
  }
}

/** Stored `itemIds`: only known games with numeric ids, at least one. An
 *  older single-`itemId` answer does not pass and is asked again. */
function readServiceItems(value: unknown): ServiceItems | null {
  if (typeof value !== 'object' || value === null) return null;
  const items: ServiceItems = {};
  for (const appid of [730, 570] as const) {
    const id = (value as Record<string, unknown>)[appid];
    if (typeof id === 'number' && Number.isFinite(id)) items[appid] = id;
  }
  return Object.keys(items).length > 0 ? items : null;
}

function writeStored(storage: AvailabilityStorage | null, value: Availability | null, now: number): void {
  try {
    storage?.setItem(AVAILABILITY_KEY, JSON.stringify(value ? { ...value, at: now } : { unavailable: true, at: now }));
  } catch {
    // Not remembered: the next page asks again.
  }
}

/**
 * One memoized availability lookup. Success is kept for good; a null result or
 * a rejection is remembered as "failed at T" and not retried for 60 s. Both
 * are also stored for the next documents (success for the cache TTL, a
 * failure for the rest of its floor).
 * Concurrent callers share the in-flight promise. Never rejects.
 */
export function createAvailability(
  api: Pick<SkinsApi, 'getPaymentId' | 'getServiceItems'>,
  now: () => number = Date.now,
  storage: AvailabilityStorage | null = null,
): AvailabilityLookup {
  let inflight: Promise<Availability | null> | null = null;
  const stored = readStored(storage, now());
  let success: Availability | null = stored && 'ok' in stored ? stored.ok : null;
  let failedAt: number | null = stored && 'failedAt' in stored ? stored.failedAt : null;

  async function resolve(): Promise<Availability | null> {
    try {
      const paymentId = await api.getPaymentId();
      if (!paymentId) return null;
      const itemIds = await api.getServiceItems(paymentId);
      if (itemIds === null) return null;
      return { paymentId, itemIds };
    } catch {
      return null;
    }
  }

  const lookup = (() => {
    if (success) return Promise.resolve(success);
    if (inflight) return inflight;
    if (failedAt !== null && now() - failedAt < AVAILABILITY_RETRY_MS) {
      return Promise.resolve(null);
    }
    const current = resolve().then((result) => {
      if (result) success = result;
      else failedAt = now();
      writeStored(storage, result, now());
      inflight = null;
      return result;
    });
    inflight = current;
    return current;
  }) as AvailabilityLookup;
  lookup.peek = () => {
    if (success) return success;
    if (failedAt !== null && now() - failedAt < AVAILABILITY_RETRY_MS) return null;
    return undefined;
  };
  lookup.invalidate = () => {
    success = null;
    try {
      storage?.removeItem(AVAILABILITY_KEY);
    } catch {
      // Storage denied: the stale entry ages out with the cache TTL.
    }
  };
  return lookup;
}

/** How long a game's cheapest-lot price is reused (the backend refreshes it
 *  every 30 s; a stale floor only means a slightly too low «от» price). */
export const MIN_PRICE_TTL_MS = 5 * 60_000;
/** A null answer (no lots, or a failure) is asked again sooner. */
export const MIN_PRICE_RETRY_MS = 60_000;

/** The game's cheapest lot for the user's payment method, cached per game
 *  across the document's search mounts (the backend's rate limit is shared
 *  with summary). Never rejects. */
export function createMinPriceLookup(
  api: Pick<SkinsApi, 'getMinPrice'>,
  availability: () => Promise<Availability | null>,
  now: () => number = Date.now,
): (appid: AppId) => Promise<number | null> {
  const cache = new Map<AppId, { at: number; value: Promise<number | null> }>();
  return (appid) => {
    const cached = cache.get(appid);
    if (cached) {
      const age = now() - cached.at;
      // The answer is known by the time it is checked; a pending one is shared.
      if (age < MIN_PRICE_RETRY_MS) return cached.value;
      if (age < MIN_PRICE_TTL_MS) {
        return cached.value.then((value) => (value === null ? ask() : value));
      }
    }
    return ask();

    function ask(): Promise<number | null> {
      const value = availability()
        .then((a) => (a && a.itemIds[appid] !== undefined ? api.getMinPrice(appid, a.paymentId) : null))
        .catch(() => null);
      cache.set(appid, { at: now(), value });
      return value;
    }
  };
}

export async function installSkinsWeb(
  ctx: PluginContext,
  options: InstallOptions = {},
): Promise<() => void> {
  await ctx.sb.lifecycle.ready();

  const api = createSkinsApi(ctx.sb.net);
  const availability = createAvailability(
    api,
    options.now,
    options.storage === undefined ? defaultAvailabilityStorage() : options.storage,
  );
  const ssr = createSsrMapService();
  const tradeUrl = createTradeUrlService({ configs: ctx.sb.configs });
  const bridge = createSkinsBridge(ctx.sb.bus);
  const onUrlChange = ctx.sb.context.onUrlChange.bind(ctx.sb.context);
  const minPrice = createMinPriceLookup(api, availability, options.now);

  // sb.pages waits for a pending mount before aborting it. Expose cleanup
  // immediately so summary backoff cannot delay navigation to another page.
  function background(mount?: { ready: Promise<void>; cleanup: () => void }) {
    if (!mount) return;
    void mount.ready.catch((error) => console.warn('[booster-skins] initial render failed', error));
    return mount.cleanup;
  }

  // Use one availability snapshot per mount, including when the cache
  // expires or is invalidated while a summary request is still in flight.
  function marketAccess() {
    let active = availability.peek();
    const paymentId = availability().then((result) => {
      active = result;
      return result?.paymentId ?? null;
    });
    return {
      paymentId,
      isAvailable: (appid: AppId) => active === undefined || active?.itemIds[appid] !== undefined,
    };
  }

  const itemHandle = ctx.sb.pages.register({
    name: 'skins-item',
    match: { url: isItemPage },
    mount: async (page) => {
      const avail = await availability();
      if (!avail || page.signal.aborted) return;
      return background(startItemPage(page, {
        api, ssr, tradeUrl, bridge, ...avail, onUrlChange, onStaleItems: availability.invalidate,
      }));
    },
  });

  const searchHandle = ctx.sb.pages.register({
    name: 'skins-search',
    match: { url: isSearchPage },
    mount: async (page) => {
      // Known unavailable (inside the retry floor): render nothing.
      if (availability.peek() === null || page.signal.aborted) return;
      // Pills and the filter checkbox go up at once; the page waits for the
      // payment id only right before its first request.
      return background(startSearchPage(page, {
        api, ssr, ...marketAccess(), onUrlChange, minPrice,
      }));
    },
  });

  // Pills advertise the service: only when it is actually available.
  const homeHandle = ctx.sb.pages.register({
    name: 'skins-home',
    match: { url: isHomePage },
    mount: async (page) => {
      if (availability.peek() === null || page.signal.aborted) return;
      // Loading pills at once; the real ones once the service is confirmed,
      // and only under the tiles of the games on sale.
      return mountHomePills(page, {
        ready: availability().then((a) => (a ? new Set(Object.keys(a.itemIds)) : false)),
      });
    },
  });

  // «SteamBooster skins» block on the market home: popular items of ours.
  const showcaseHandle = ctx.sb.pages.register({
    name: 'skins-home-showcase',
    match: { url: isHomePage },
    mount: async (page) => {
      if (availability.peek() === null || page.signal.aborted) return;
      return mountHomeShowcase(page, {
        load: async () => {
          const a = await availability();
          if (!a) return null;
          const apps = new Set(Object.keys(a.itemIds).map(Number) as AppId[]);
          const items = await loadShowcase({ getSummary: api.getSummary, paymentId: a.paymentId, apps });
          return { items, apps: showcaseApps(a.itemIds) };
        },
      });
    },
  });

  // «от …» in the search box's suggestions, wherever the search box is.
  const suggestionsHandle = ctx.sb.pages.register({
    name: 'skins-suggestions',
    match: { url: isMarketPage },
    mount: async (page) => {
      if (availability.peek() === null || page.signal.aborted) return;
      return background(startSuggestionBadges(page, {
        api, ...marketAccess(),
      }));
    },
  });

  // The SteamBalance mark on our trade offers; needs no backend availability.
  const tradeOffersHandle = ctx.sb.pages.register({
    name: 'skins-tradeoffers',
    match: { url: (url: URL) => isTradeOffersUrl(url.href) },
    mount: async (page) => startTradeOffersPage(page, { bus: ctx.sb.bus }),
  });

  // The banner in the trade offer window of one of our trades.
  const tradeOfferWindowHandle = ctx.sb.pages.register({
    name: 'skins-tradeoffer-window',
    match: { url: (url: URL) => isTradeOfferWindowUrl(url.href) },
    mount: async (page) => startTradeOfferWindowPage(page, { bus: ctx.sb.bus }),
  });

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    itemHandle.unregister();
    searchHandle.unregister();
    homeHandle.unregister();
    showcaseHandle.unregister();
    suggestionsHandle.unregister();
    tradeOffersHandle.unregister();
    tradeOfferWindowHandle.unregister();
    bridge.dispose();
  };
}
