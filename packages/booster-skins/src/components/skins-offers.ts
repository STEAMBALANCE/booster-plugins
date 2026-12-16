// Item-page offers block: header (title, lot count, min price) plus one row per
// lot with a rarity stripe, https-only thumbnail, float/pattern/phase, up to
// four sticker icons, price and a buy button. Plain DOM only: every API string
// goes through textContent, URL-shaped data is checked for https, and the
// rarity colour must be a bare 6-digit hex before it reaches the style object.
import type { SkinLot, SkinSticker } from '../lib/types';
import { LL } from '../i18n';
import { buildInspect3dButton } from './inspect-3d-button';
import { formatRub } from '../lib/format';
import { markButtonBusy } from './spinner';
import { buildTicketsBadge } from './tickets';
import SB_SKINS_OFFERS_CSS_RAW from './skins-offers.css' with { type: 'text' };

declare const __SB_SKINS_OFFERS_CSS__: string | undefined;
const SB_SKINS_OFFERS_CSS =
  typeof __SB_SKINS_OFFERS_CSS__ !== 'undefined' ? __SB_SKINS_OFFERS_CSS__ : SB_SKINS_OFFERS_CSS_RAW;

const STYLE_ID = 'booster-skins-offers-style';
const ROOT_ID = 'booster-skins-offers';
const RARITY_COLOR_RE = /^[0-9a-fA-F]{6}$/;
const MAX_STICKERS = 4;

export interface SkinsOffersOptions {
  lots: readonly SkinLot[];
  shown: number;
  minPriceRub: number | null;
  count: number;
  busyItemId: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  onBuy(lot: SkinLot): void;
  onShowMore(): void;
  /** Whether a lot can be shown in 3D (no «3D» button in that row otherwise). */
  canInspect3d?(lot: SkinLot): boolean;
  /** Opens the 3D viewer for a lot. */
  onInspect3d?(lot: SkinLot): void;
}

/** Normalise a backend float string to at most 8 decimals, trimming zeros. */
export function formatFloat(value: string | null): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return parsed.toFixed(8).replace(/\.?0+$/, '');
}

/** `6800` → `6 800 ₽` (Steam's grouping); the sign is not locale copy. */
function formatRubPrice(value: number): string {
  return `${formatRub(value)} ₽`;
}

/** Accept only absolute https URLs; everything else is dropped. */
function httpsUrl(value: string | null): string | null {
  if (value == null) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export function ensureSkinsOffersStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = SB_SKINS_OFFERS_CSS;
  document.head.appendChild(style);
}

export function removeSkinsOffersStylesIfUnused(): void {
  if (document.querySelector(`#${ROOT_ID}, .booster-skins-offers`)) return;
  document.getElementById(STYLE_ID)?.remove();
}

function buildStickers(stickers: readonly SkinSticker[]): HTMLElement | null {
  if (stickers.length === 0) return null;

  const wrap = document.createElement('div');
  wrap.className = 'booster-skins-lot-stickers';

  const shown = stickers.slice(0, MAX_STICKERS);
  for (const sticker of shown) {
    const src = httpsUrl(sticker.img);
    if (src) {
      const img = document.createElement('img');
      img.className = 'booster-skins-lot-sticker';
      img.src = src;
      img.alt = '';
      img.loading = 'lazy';
      if (sticker.marketHashName != null) img.title = sticker.marketHashName;
      wrap.appendChild(img);
    } else if (sticker.marketHashName != null && sticker.marketHashName !== '') {
      // No usable icon: keep the name visible as text (never as markup).
      const fallback = document.createElement('span');
      fallback.className = 'booster-skins-lot-sticker booster-skins-lot-sticker--text';
      fallback.textContent = sticker.marketHashName;
      fallback.title = sticker.marketHashName;
      wrap.appendChild(fallback);
    }
  }

  const overflow = stickers.length - shown.length;
  if (overflow > 0) {
    const more = document.createElement('span');
    more.className = 'booster-skins-lot-sticker-more';
    more.textContent = LL.skins.stickers_more({ count: overflow });
    wrap.appendChild(more);
  }

  return wrap;
}

function buildLotRow(lot: SkinLot, opts: SkinsOffersOptions): HTMLElement {
  const row = document.createElement('div');
  row.className = 'booster-skins-lot';
  row.setAttribute('data-sb-lot', lot.itemId);

  const stripe = document.createElement('span');
  stripe.className = 'booster-skins-lot-rarity';
  if (lot.rarityColor != null && RARITY_COLOR_RE.test(lot.rarityColor)) {
    stripe.style.backgroundColor = `#${lot.rarityColor}`;
  }
  row.appendChild(stripe);

  const thumb = document.createElement('div');
  thumb.className = 'booster-skins-lot-img';
  const imgSrc = httpsUrl(lot.img);
  if (imgSrc) {
    const img = document.createElement('img');
    img.src = imgSrc;
    img.alt = '';
    img.loading = 'lazy';
    thumb.appendChild(img);
  }
  row.appendChild(thumb);

  const body = document.createElement('div');
  body.className = 'booster-skins-lot-body';
  if (lot.variant) {
    const name = document.createElement('span');
    name.textContent = lot.variant.localizedName || lot.variant.marketHashName;
    body.appendChild(name);
  }

  const meta = document.createElement('div');
  meta.className = 'booster-skins-lot-meta';

  const floatText = formatFloat(lot.float);
  if (floatText != null) {
    const floatEl = document.createElement('span');
    floatEl.className = 'booster-skins-lot-float';
    floatEl.textContent = LL.skins.float_label({ value: floatText });
    meta.appendChild(floatEl);
  }

  if (lot.paintseed != null && Number.isFinite(lot.paintseed) && lot.paintseed > 0) {
    const pattern = document.createElement('span');
    pattern.className = 'booster-skins-lot-pattern';
    pattern.textContent = LL.skins.pattern_label({ seed: lot.paintseed });
    meta.appendChild(pattern);
  }

  if (lot.phase != null && lot.phase !== '') {
    const phase = document.createElement('span');
    phase.className = 'booster-skins-lot-phase';
    phase.textContent = lot.phase;
    meta.appendChild(phase);
  }

  body.appendChild(meta);
  const stickers = buildStickers(lot.stickers);
  if (stickers) body.appendChild(stickers);
  row.appendChild(body);

  const footer = document.createElement('div');
  footer.className = 'booster-skins-lot-footer';

  const price = document.createElement('span');
  price.className = 'booster-skins-lot-price';
  price.textContent = formatRubPrice(lot.priceRub);
  footer.appendChild(price);
  const tickets = buildTicketsBadge(lot.tickets);
  if (tickets) footer.appendChild(tickets);

  const onInspect3d = opts.onInspect3d;
  if (onInspect3d && opts.canInspect3d?.(lot)) {
    footer.appendChild(buildInspect3dButton(() => onInspect3d(lot)));
  }

  const buy = document.createElement('button');
  buy.type = 'button';
  buy.className = 'booster-skins-lot-buy';
  buy.setAttribute('data-sb-buy', '1');
  buy.textContent = LL.skins.buy();
  buy.disabled = opts.busyItemId != null && opts.busyItemId === lot.itemId;
  if (buy.disabled) markButtonBusy(buy);
  buy.addEventListener('click', () => opts.onBuy(lot));
  footer.appendChild(buy);

  row.appendChild(footer);
  return row;
}

function buildHeader(opts: SkinsOffersOptions): HTMLElement {
  const header = document.createElement('div');
  header.className = 'booster-skins-offers-header';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'booster-skins-offers-title-wrap';

  const title = document.createElement('div');
  title.className = 'booster-skins-offers-title';
  title.textContent = LL.skins.offers_title();
  titleWrap.appendChild(title);

  const meta = document.createElement('div');
  meta.className = 'booster-skins-offers-meta';

  const count = document.createElement('span');
  count.className = 'booster-skins-offers-count';
  count.textContent = LL.skins.offers_count({ count: opts.count });
  meta.appendChild(count);

  if (opts.minPriceRub != null) {
    const minPrice = document.createElement('span');
    minPrice.className = 'booster-skins-offers-min-price';
    minPrice.textContent = LL.skins.offers_min_price({ price: formatRub(opts.minPriceRub) });
    meta.appendChild(minPrice);
  }

  titleWrap.appendChild(meta);
  header.appendChild(titleWrap);
  return header;
}

export function buildSkinsOffers(opts: SkinsOffersOptions): HTMLElement {
  const root = document.createElement('div');
  root.id = ROOT_ID;
  root.className = 'booster-skins-offers';

  root.appendChild(buildHeader(opts));

  const list = document.createElement('div');
  list.className = 'booster-skins-offers-list';
  const shown = Math.max(0, Math.floor(opts.shown));
  for (const lot of opts.lots.slice(0, shown)) {
    list.appendChild(buildLotRow(lot, opts));
  }
  root.appendChild(list);

  if (opts.hasMore || shown < opts.lots.length) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'booster-skins-offers-more';
    more.setAttribute('data-sb-more', '1');
    more.textContent = opts.loadingMore ? LL.skins.loading() : LL.skins.show_more();
    more.disabled = opts.loadingMore;
    if (opts.loadingMore) markButtonBusy(more);
    more.addEventListener('click', () => opts.onShowMore());
    root.appendChild(more);
  }

  return root;
}
