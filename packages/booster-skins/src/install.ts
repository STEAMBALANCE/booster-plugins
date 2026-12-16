// Installer for booster-skins: the single place that asks the backend whether
// the skins service is available and, only if it is, registers the two
// page-mods.
//
// Both pages are registered immediately, but backend availability (SBP payment
// id + skins service item) is resolved lazily the first time one of them
// mounts, through one memoized promise shared by both. The web installer runs
// on every steamcommunity.com page, so nothing is requested elsewhere. No SBP
// method / no service item (or a failed request) makes that mount render
// nothing; such a failure is retried by a later mount, no sooner than 60 s
// after it. Both pages get the framework's `onUrlChange` as a dep (the injected global `sb` only publishes
// `plugins.register`), so in-page navigation is handled by the pages
// themselves while sb.pages owns entering/leaving a match.

import { ContextKind } from '@steambalance/booster-framework';
import type { PluginContext } from '@steambalance/booster-framework/api-types';
import { createSkinsApi } from './lib/api';
import type { SkinsApi } from './lib/types';
import { createSkinsBridge } from './lib/bridge';
import { createSsrMapService } from './lib/ssr-map';
import { createTradeUrlService } from './lib/trade-url';
import { installSkinsMain } from './main/install';
import { mountItemPage } from './pages/item';
import { mountSearchPage } from './pages/search';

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

/** Search/catalog page. The appid filter is done later by row parsing. */
export function isSearchPage(url: URL): boolean {
  return url.hostname === COMMUNITY_HOST && SEARCH_PATHS.has(url.pathname);
}

export function selectInstaller(kind: ContextKind): SkinsInstaller {
  return kind === ContextKind.Main ? installSkinsMain : installSkinsWeb;
}

/** Minimum gap between two availability attempts after a failed one. */
export const AVAILABILITY_RETRY_MS = 60_000;

export interface Availability {
  paymentId: string;
  itemId: number;
}

export interface InstallOptions {
  /** Clock for the retry floor; defaults to Date.now. */
  now?: () => number;
}

/**
 * One memoized availability lookup. Success is kept for good; a null result or
 * a rejection is remembered as "failed at T" and not retried for 60 s.
 * Concurrent callers share the in-flight promise. Never rejects.
 */
export function createAvailability(
  api: Pick<SkinsApi, 'getPaymentId' | 'getServiceItem'>,
  now: () => number = Date.now,
): () => Promise<Availability | null> {
  let inflight: Promise<Availability | null> | null = null;
  let success: Availability | null = null;
  let failedAt: number | null = null;

  async function resolve(): Promise<Availability | null> {
    try {
      const paymentId = await api.getPaymentId();
      if (!paymentId) return null;
      const itemId = await api.getServiceItem(paymentId);
      if (itemId === null) return null;
      return { paymentId, itemId };
    } catch {
      return null;
    }
  }

  return () => {
    if (success) return Promise.resolve(success);
    if (inflight) return inflight;
    if (failedAt !== null && now() - failedAt < AVAILABILITY_RETRY_MS) {
      return Promise.resolve(null);
    }
    const current = resolve().then((result) => {
      if (result) success = result;
      else failedAt = now();
      inflight = null;
      return result;
    });
    inflight = current;
    return current;
  };
}

export async function installSkinsWeb(
  ctx: PluginContext,
  options: InstallOptions = {},
): Promise<() => void> {
  await ctx.sb.lifecycle.ready();

  const api = createSkinsApi(ctx.sb.net);
  const availability = createAvailability(api, options.now);
  const ssr = createSsrMapService();
  const tradeUrl = createTradeUrlService({ configs: ctx.sb.configs });
  const bridge = createSkinsBridge(ctx.sb.bus);
  const onUrlChange = ctx.sb.context.onUrlChange.bind(ctx.sb.context);

  const itemHandle = ctx.sb.pages.register({
    name: 'skins-item',
    match: { url: isItemPage },
    mount: async (page) => {
      const avail = await availability();
      if (!avail || page.signal.aborted) return;
      return mountItemPage(page, {
        api, ssr, tradeUrl, bridge, ...avail, onUrlChange,
      });
    },
  });

  const searchHandle = ctx.sb.pages.register({
    name: 'skins-search',
    match: { url: isSearchPage },
    mount: async (page) => {
      const avail = await availability();
      if (!avail || page.signal.aborted) return;
      return mountSearchPage(page, {
        api, ssr, paymentId: avail.paymentId, onUrlChange,
      });
    },
  });

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    itemHandle.unregister();
    searchHandle.unregister();
    bridge.dispose();
  };
}
