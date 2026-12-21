// Steam's incoming trade offers (/tradeoffers/, ?history=1): our SalesPanel
// orders get the SteamBalance mark in the offer header. Sent offers
// (/tradeoffers/sent/) are never touched.
//
// The ids come from booster-checkout over the bus (lib/our-trades.ts); the
// offers are server-rendered, so one pass after the answer and the end of parsing is enough.
import type { BusApi, PageContext } from '@steambalance/booster-framework/api-types';
import { LL } from '../i18n';
import {
  ensureSkinsBadgeStyles, removeSkinsBadgeStylesIfUnused, buildSkinsLogoMark,
} from '../components/skins-badge';
import { requestOurTrades } from '../lib/our-trades';

const PATH_RE = /^\/(?:id\/[^/]+|profiles\/\d+)\/tradeoffers\/?$/;
const OFFER_ID_RE = /^tradeofferid_(\d+)$/;
export const TRADEOFFER_LOGO_CLASS = 'booster-skins-tradeoffer-logo';

export function isTradeOffersUrl(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && url.hostname === 'steamcommunity.com' && PATH_RE.test(url.pathname);
}

/** Adds the logo to the header of every offer whose id is in `ids`; returns
 *  how many were newly marked. */
export function markOurTradeOffers(root: ParentNode, ids: ReadonlySet<string>): number {
  let added = 0;
  for (const offer of root.querySelectorAll<HTMLElement>('.tradeoffer')) {
    const id = OFFER_ID_RE.exec(offer.id)?.[1];
    if (id === undefined || !ids.has(id)) continue;
    const header = offer.querySelector<HTMLElement>('.tradeoffer_header');
    if (!header || header.querySelector(`.${TRADEOFFER_LOGO_CLASS}`)) continue;
    const logo = buildSkinsLogoMark(LL.skins.tradeoffer_logo());
    logo.classList.add(TRADEOFFER_LOGO_CLASS);
    header.appendChild(logo);
    added += 1;
  }
  if (added > 0) ensureSkinsBadgeStyles();
  return added;
}

export function startTradeOffersPage(
  page: PageContext,
  deps: { bus: BusApi; timeoutMs?: number },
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
  void Promise.all([requestOurTrades(deps.bus, deps.timeoutMs, signal), parsed]).then(([ids]) => {
    if (disposed || signal.aborted || ids.size === 0) return;
    markOurTradeOffers(document, ids);
  });
  return () => {
    disposed = true;
    for (const el of document.querySelectorAll(`.${TRADEOFFER_LOGO_CLASS}`)) el.remove();
    removeSkinsBadgeStylesIfUnused();
  };
}

