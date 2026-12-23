// Steam's incoming trade offers (/tradeoffers/, ?history=1): our SalesPanel
// orders get a green frame with the SteamBooster tag. Sent offers
// (/tradeoffers/sent/) are never touched.
//
// The ids come from booster-checkout over the bus (lib/our-trades.ts); the
// offers are server-rendered, so one pass per answer after parsing is enough.
import type { BusApi, PageContext } from '@steambalance/booster-framework/api-types';
import { LL } from '../i18n';
import { addTradeFrame, removeTradeFrames } from '../components/trade-frame';
import { watchOurTrades } from '../lib/our-trades';

const PATH_RE = /^\/(?:id\/[^/]+|profiles\/\d+)\/tradeoffers\/?$/;
const OFFER_ID_RE = /^tradeofferid_(\d+)$/;

export function isTradeOffersUrl(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && url.hostname === 'steamcommunity.com' && PATH_RE.test(url.pathname);
}

/** Frames every offer whose id is in `ids`; returns how many were newly
 *  framed. */
export function markOurTradeOffers(root: ParentNode, ids: ReadonlySet<string>): number {
  let added = 0;
  for (const offer of root.querySelectorAll<HTMLElement>('.tradeoffer')) {
    const id = OFFER_ID_RE.exec(offer.id)?.[1];
    if (id === undefined || !ids.has(id)) continue;
    const box = offer.querySelector<HTMLElement>('.tradeoffer_items_ctn');
    if (box && addTradeFrame(box, LL.skins.tradeoffer_logo())) added += 1;
  }
  return added;
}

export function startTradeOffersPage(
  page: PageContext,
  deps: { bus: BusApi; timeoutMs?: number; askAtMs?: readonly number[] },
): () => void {
  let disposed = false;
  const { signal } = page;
  // Plugins run at document start: the offers may not be parsed yet.
  const parsed = new Promise<void>((resolve) => {
    if (document.readyState !== 'loading') { resolve(); return; }
    const done = (): void => {
      document.removeEventListener('DOMContentLoaded', done);
      signal.removeEventListener('abort', done);
      resolve();
    };
    document.addEventListener('DOMContentLoaded', done);
    signal.addEventListener('abort', done, { once: true });
  });
  const stop = watchOurTrades(deps.bus, (ids) => {
    void parsed.then(() => {
      if (!disposed && !signal.aborted) markOurTradeOffers(document, ids);
    });
  }, { signal, timeoutMs: deps.timeoutMs, askAtMs: deps.askAtMs });
  return () => {
    disposed = true;
    stop();
    removeTradeFrames();
  };
}

