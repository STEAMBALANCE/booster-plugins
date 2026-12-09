// Installer for booster-skins: the single place that asks the backend whether
// the skins service is available and, only if it is, registers the two
// page-mods.
//
// Availability is resolved BEFORE registering anything: no SBP payment method
// or no service item means Steam's DOM is never touched. Both pages get the
// framework's `onUrlChange` as a dep (the injected global `sb` only publishes
// `plugins.register`), so in-page navigation is handled by the pages
// themselves while sb.pages owns entering/leaving a match.

import { ContextKind } from '@steambalance/booster-framework';
import type { PluginContext } from '@steambalance/booster-framework/api-types';
import { createSkinsApi } from './lib/api';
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

export async function installSkinsWeb(ctx: PluginContext): Promise<() => void> {
  await ctx.sb.lifecycle.ready();

  const api = createSkinsApi(ctx.sb.net);
  const paymentId = await api.getPaymentId();
  if (!paymentId) return () => {};

  const itemId = await api.getServiceItem(paymentId);
  if (itemId === null) return () => {};

  const ssr = createSsrMapService();
  const tradeUrl = createTradeUrlService({ configs: ctx.sb.configs });
  const bridge = createSkinsBridge(ctx.sb.bus);
  const onUrlChange = ctx.sb.context.onUrlChange.bind(ctx.sb.context);

  const itemHandle = ctx.sb.pages.register({
    name: 'skins-item',
    match: { url: isItemPage },
    mount: (page) => mountItemPage(page, {
      api, ssr, tradeUrl, bridge, paymentId, itemId, onUrlChange,
    }),
  });

  const searchHandle = ctx.sb.pages.register({
    name: 'skins-search',
    match: { url: isSearchPage },
    mount: (page) => mountSearchPage(page, {
      api, ssr, paymentId, onUrlChange,
    }),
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
