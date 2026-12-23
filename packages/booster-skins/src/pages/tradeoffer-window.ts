// Steam's trade offer window (/tradeoffer/<id>/): when the offer is one of our
// SalesPanel trades, a green SteamBalance banner goes above Steam's accept
// area. The ids come from booster-checkout over the bus (lib/our-trades.ts).
import type { BusApi, PageContext } from '@steambalance/booster-framework/api-types';
import { LL } from '../i18n';
import { SB_SKINS_LOGO_SVG } from '../components/logo';
import { watchOurTrades } from '../lib/our-trades';

const OFFER_PATH_RE = /^\/tradeoffer\/(\d+)\/?$/;
// Steam's plaques above the accept button: #trade_escrow_notice_near_button,
// .trade_protected_status_callout (both hidden unless they apply).
const WARNING_RE = /warning|notice|plaque|callout|escrow|protected/i;
const STYLE_ID = 'booster-skins-tradeoffer-window-style';
export const TRADE_BANNER_CLASS = 'booster-skins-trade-banner';

const BANNER_CSS = `
.${TRADE_BANNER_CLASS} {
  display: flex;
  align-items: center;
  gap: 10px;
  box-sizing: border-box;
  width: 100%;
  margin: 0 0 12px;
  padding: 10px 12px;
  border-radius: 3px;
  background: #34a37b;
  color: #ffffff;
  font-size: 12px;
  font-weight: 600;
  line-height: 16px;
  /* Steam centres text in .trade_confirm_box. */
  text-align: left;
}
.${TRADE_BANNER_CLASS}__text { flex: 1 1 auto; min-width: 0; }
.${TRADE_BANNER_CLASS}__logo { display: inline-flex; flex: 0 0 auto; }
.${TRADE_BANNER_CLASS}__logo svg { display: block; width: 22px; height: 18px; }
`;

/** The offer id of a trade offer window URL, or null (also for /tradeoffer/new/). */
export function tradeOfferIdFromUrl(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'steamcommunity.com') return null;
  return OFFER_PATH_RE.exec(url.pathname)?.[1] ?? null;
}

export function isTradeOfferWindowUrl(href: string): boolean {
  return tradeOfferIdFromUrl(href) !== null;
}

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = BANNER_CSS;
  document.head.appendChild(style);
}

function buildBanner(): HTMLElement {
  const el = document.createElement('div');
  el.className = TRADE_BANNER_CLASS;
  const logo = document.createElement('span');
  logo.className = `${TRADE_BANNER_CLASS}__logo`;
  logo.setAttribute('aria-hidden', 'true');
  logo.innerHTML = SB_SKINS_LOGO_SVG; // trusted build-time constant
  const text = document.createElement('span');
  text.className = `${TRADE_BANNER_CLASS}__text`;
  text.textContent = LL.skins.tradeoffer_banner();
  el.append(logo, text);
  return el;
}

/** Puts the banner before Steam's accept block (and above any warning plaques
 *  directly preceding it). Returns whether it was newly inserted. */
export function insertOurTradeBanner(root: ParentNode): boolean {
  if (root.querySelector(`.${TRADE_BANNER_CLASS}`)) return false;
  const button = root.querySelector<HTMLElement>('#trade_confirmbtn');
  if (!button) return false;
  // The block container: climb while the element is its parent's only child.
  let block: HTMLElement = button;
  while (block.parentElement && block.parentElement.children.length === 1
    && block.parentElement !== document.body) {
    block = block.parentElement;
  }
  if (!block.parentElement) return false;
  let anchor: Element = block;
  while (anchor.previousElementSibling
    && WARNING_RE.test(`${anchor.previousElementSibling.id} ${anchor.previousElementSibling.className}`)) {
    anchor = anchor.previousElementSibling;
  }
  ensureStyles();
  anchor.parentElement!.insertBefore(buildBanner(), anchor);
  return true;
}

export function startTradeOfferWindowPage(
  page: PageContext,
  deps: { bus: BusApi; timeoutMs?: number; askAtMs?: readonly number[] },
): () => void {
  let disposed = false;
  const { signal } = page;
  const offerId = tradeOfferIdFromUrl(globalThis.location?.href ?? '');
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
  const stop = offerId === null ? () => {} : watchOurTrades(deps.bus, (ids) => {
    if (!ids.has(offerId)) return;
    stop(); // ours: nothing more to ask
    void parsed.then(() => {
      if (!disposed && !signal.aborted) insertOurTradeBanner(document);
    });
  }, { signal, timeoutMs: deps.timeoutMs, askAtMs: deps.askAtMs });
  return () => {
    disposed = true;
    stop();
    for (const el of document.querySelectorAll(`.${TRADE_BANNER_CLASS}`)) el.remove();
    document.getElementById(STYLE_ID)?.remove();
  };
}
