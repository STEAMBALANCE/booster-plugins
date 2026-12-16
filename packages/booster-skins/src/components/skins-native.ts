// Native-styled offers on Steam item pages. Instead of drawing our own panel,
// these builders deep-clone one of Steam's own nodes (the sell-order block on
// commodity pages, a listing card on per-item pages) and refill it with our
// lots, so the result is pixel-identical to the market UI around it and
// follows Steam's restyles for free. Only a green outline marks it as ours.
//
// Steam ships hashed class names, so every lookup here is structural:
// - commodity page: a green-accent button whose nearest ancestor holding a
//   `<table>` is the sell block; its parent is the row of order blocks;
// - listing page: a green-accent button whose nearest ancestor holding a
//   `--bg-image` element is a listing card; its parent is the card grid.
// Nodes inside our own root are never used as templates.
//
// Safety: the clones carry only Steam's static markup. Every value we put in
// goes through textContent / setAttribute / style.setProperty, the image URL
// must be https, and React's event wiring is not copied by cloneNode — the
// only listeners on our clones are the ones attached here.
import type { SkinLot, SkinSticker } from '../lib/types';
import { LL } from '../i18n';
import { SB_SKINS_LOGO_SVG, SB_SWIRL_SVG } from './logo';

export const NATIVE_ROOT_ID = 'booster-skins-offers';
const GREEN_BUTTON = '[data-accent-color="green"]';
const BG_IMAGE = '[style*="--bg-image"]';
const ATTR_VALUE = '[style*="--white-space:pre-wrap"]';
const WEAR_MARKER_STYLE = 'inset-inline-start:calc(';
const ORDER_ROWS = 5;
const MAX_STICKERS = 5;
const PATTERN_RE = /^\d+$/;
const FLOAT_RE = /^\d+[.,]\d+$/;

export type SteamMount =
  | { kind: 'grid'; card: HTMLElement; grid: HTMLElement }
  | { kind: 'orders'; block: HTMLElement; container: HTMLElement };

function insideOurRoot(el: Element): boolean {
  return el.closest(`#${NATIVE_ROOT_ID}`) !== null;
}

function steamGreenButtons(scope: ParentNode = document): HTMLElement[] {
  return [...scope.querySelectorAll<HTMLElement>(GREEN_BUTTON)]
    .filter((el) => el.tagName === 'BUTTON' && !insideOurRoot(el));
}

/** Nearest ancestor of `from` (exclusive) that contains `selector`. */
function closestHolding(from: HTMLElement, selector: string): HTMLElement | null {
  let el = from.parentElement;
  while (el && el !== document.body && el !== document.documentElement) {
    if (el.querySelector(selector)) return el;
    el = el.parentElement;
  }
  return null;
}

function findListingCard(): SteamMount | null {
  for (const button of steamGreenButtons()) {
    const card = closestHolding(button, BG_IMAGE);
    const grid = card?.parentElement;
    if (!card || !grid) continue;
    // A card holds exactly one buy button and no order table; anything wider
    // (the page column on a commodity page) is not a card.
    if (card.querySelector('table')) continue;
    if (steamGreenButtons(card).length !== 1) continue;
    return { kind: 'grid', card, grid };
  }
  return null;
}

function findSellBlock(): SteamMount | null {
  for (const button of steamGreenButtons()) {
    const block = closestHolding(button, 'table');
    const container = block?.parentElement;
    if (!block || !container) continue;
    if (block.querySelectorAll('table').length !== 1) continue;
    if (!block.querySelector('tbody tr')) continue;
    return { kind: 'orders', block, container };
  }
  return null;
}

/** Steam's listing grid wins over the order blocks: a per-item page is the
 *  more specific layout. */
export function findSteamMount(): SteamMount | null {
  return findListingCard() ?? findSellBlock();
}

export function steamMountConnected(mount: SteamMount): boolean {
  if (mount.kind === 'grid') {
    return mount.card.isConnected && mount.card.parentElement === mount.grid;
  }
  return mount.block.isConnected && mount.block.parentElement === mount.container;
}

/** `1234.5` → `1 234,5 ₽` — the same shape Steam prints in RUB. */
export function formatSteamRub(value: number): string {
  const amount = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value);
  return `${amount} ₽`;
}

function httpsUrl(value: string | null): string | null {
  if (value == null) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function cloneTemplate(template: HTMLElement): HTMLElement {
  const clone = template.cloneNode(true) as HTMLElement;
  clone.removeAttribute('id');
  for (const el of clone.querySelectorAll('[id]')) el.removeAttribute('id');
  return clone;
}

function logoSpan(): HTMLElement {
  const logo = document.createElement('span');
  logo.className = 'booster-skins-native-logo';
  logo.setAttribute('aria-hidden', 'true');
  logo.innerHTML = SB_SKINS_LOGO_SVG;
  return logo;
}

/** Our branded buy button (same look as booster-addfunds' key «Купить»:
 *  brand green, white label, SteamBalance swirl after the text). It replaces
 *  Steam's green button in the clone, so Steam's button styles never apply. */
function buildBuyButton(
  size: 'card' | 'block',
  disabled: boolean,
  onClick: () => void,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `booster-skins-native-buy booster-skins-native-buy--${size}`;
  button.setAttribute('data-sb-buy', '1');
  button.disabled = disabled;
  const label = document.createElement('span');
  label.textContent = LL.skins.buy();
  const icon = document.createElement('span');
  icon.className = 'booster-skins-native-buy-icon';
  icon.innerHTML = SB_SWIRL_SVG;
  button.append(label, icon);
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    onClick();
  });
  return button;
}

function setCellText(cell: HTMLElement | undefined, text: string): void {
  if (!cell) return;
  const target = cell.querySelector<HTMLElement>('span') ?? cell;
  target.textContent = text;
}

// ---------------------------------------------------------------------------
// Commodity page: the order block.

export interface OrdersBlockOptions {
  lots: readonly SkinLot[];
  minPriceRub: number | null;
  count: number;
  busy: boolean;
  onBuy(lot: SkinLot): void;
}

export interface OrderRow {
  price: string;
  count: number;
}

/** Steam-style depth table: up to ORDER_ROWS price levels from the loaded
 *  lots, then one "<next price> or higher" row for everything else. */
export function orderRows(lots: readonly SkinLot[], total: number): OrderRow[] {
  const levels = new Map<number, number>();
  for (const lot of [...lots].sort((a, b) => a.priceRub - b.priceRub)) {
    levels.set(lot.priceRub, (levels.get(lot.priceRub) ?? 0) + 1);
  }
  const entries = [...levels.entries()];
  const shown = entries.slice(0, ORDER_ROWS);
  const rows: OrderRow[] = shown.map(([price, count]) => ({ price: formatSteamRub(price), count }));
  const listed = shown.reduce((sum, [, count]) => sum + count, 0);
  const rest = Math.max(total, lots.length) - listed;
  if (rest > 0 && shown.length > 0) {
    const next = entries[ORDER_ROWS]?.[0] ?? shown[shown.length - 1]![0];
    rows.push({ price: LL.skins.orders_or_more({ price: formatSteamRub(next) }), count: rest });
  }
  return rows;
}

export function cheapestLot(lots: readonly SkinLot[]): SkinLot | null {
  let best: SkinLot | null = null;
  for (const lot of lots) {
    if (best === null || lot.priceRub < best.priceRub) best = lot;
  }
  return best;
}

/** Clone of Steam's sell-order block with our heading, depth table and a buy
 *  button for the cheapest lot. `null` when the template is not the expected
 *  shape (the caller falls back to the standalone block). */
export function buildOrdersBlock(
  template: HTMLElement,
  opts: OrdersBlockOptions,
): HTMLElement | null {
  const cheapest = cheapestLot(opts.lots);
  if (!cheapest) return null;

  const block = cloneTemplate(template);
  const table = block.querySelector('table');
  const tbody = table?.querySelector('tbody');
  const rowTemplate = tbody?.querySelector('tr');
  const button = block.querySelector<HTMLButtonElement>(`button${GREEN_BUTTON}`);
  const heading = [...block.querySelectorAll<HTMLElement>('span')]
    .find((span) => !span.closest('table'));
  if (!table || !tbody || !rowTemplate || !button || !heading) return null;

  block.id = NATIVE_ROOT_ID;
  block.classList.add('booster-skins-native', 'booster-skins-native--orders');

  // Heading: "<logo> SteamBooster skins from <price> and up: <count>", with
  // the two values in Steam's highlighted span style.
  const valueTemplate = heading.querySelector('span');
  const value = (text: string): HTMLElement => {
    const span = valueTemplate
      ? (valueTemplate.cloneNode(false) as HTMLElement)
      : document.createElement('span');
    span.textContent = text;
    return span;
  };
  const minPrice = opts.minPriceRub ?? cheapest.priceRub;
  heading.textContent = '';
  heading.append(
    logoSpan(),
    `${LL.skins.orders_heading_prefix()} `,
    value(formatSteamRub(minPrice)),
    ` ${LL.skins.orders_heading_suffix()} `,
    value(String(Math.max(opts.count, opts.lots.length))),
  );

  tbody.textContent = '';
  for (const entry of orderRows(opts.lots, opts.count)) {
    const row = rowTemplate.cloneNode(true) as HTMLElement;
    const cells = row.querySelectorAll<HTMLElement>('td');
    setCellText(cells[0], entry.price);
    setCellText(cells[1], String(entry.count));
    tbody.appendChild(row);
  }

  const buy = buildBuyButton('block', opts.busy, () => opts.onBuy(cheapest));
  buy.setAttribute('data-sb-lot-buy', cheapest.itemId);
  button.replaceWith(buy);

  return block;
}

// ---------------------------------------------------------------------------
// Listing page: cards in Steam's grid.

export interface ListingCardsOptions {
  lots: readonly SkinLot[];
  shown: number;
  busyItemId: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  onBuy(lot: SkinLot): void;
  onShowMore(): void;
}

/** First sticker strip found on any Steam card (cards without stickers carry
 *  none, so the template card itself may not have one). */
export function findStickerTemplate(grid: ParentNode): HTMLElement | null {
  for (const img of grid.querySelectorAll<HTMLElement>('img')) {
    if (insideOurRoot(img)) continue;
    const wrapper = img.parentElement;
    const strip = wrapper?.parentElement;
    if (!wrapper || !strip) continue;
    if (strip.querySelector(GREEN_BUTTON) || strip.querySelector(BG_IMAGE)) continue;
    return strip;
  }
  return null;
}

function formatCardFloat(raw: string, sample: string): string | null {
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || raw.trim() === '') return null;
  const text = parsed.toFixed(9).replace(/\.?0+$/, '');
  return sample.includes(',') ? text.replace('.', ',') : text;
}

function buildStickerStrip(
  template: HTMLElement,
  stickers: readonly SkinSticker[],
): HTMLElement | null {
  const itemTemplate = template.firstElementChild as HTMLElement | null;
  if (!itemTemplate || !itemTemplate.querySelector('img')) return null;
  const strip = template.cloneNode(false) as HTMLElement;
  for (const sticker of stickers.slice(0, MAX_STICKERS)) {
    const src = httpsUrl(sticker.img);
    if (!src) continue;
    const item = itemTemplate.cloneNode(true) as HTMLElement;
    // Steam's tooltip hooks key on this class; ours relies on `title`.
    item.classList.remove('tool-tip-source');
    const img = item.querySelector('img')!;
    img.src = src;
    const name = sticker.marketHashName ?? '';
    img.alt = name;
    if (name) item.title = name;
    strip.appendChild(item);
  }
  return strip.children.length > 0 ? strip : null;
}

function positiveInt(value: number | null): string | null {
  return value != null && Number.isFinite(value) && value > 0 ? String(value) : null;
}

/** Fills the attribute rows from the lot. Rows are classified by position
 *  relative to the float row (the only one with a recognisable value): the
 *  integer row right before it is the pattern, the one before that the
 *  catalogue number. Everything else belongs to the template and is removed. */
function fillAttributeRows(card: HTMLElement, lot: SkinLot): void {
  const rows = [...card.querySelectorAll<HTMLElement>(ATTR_VALUE)]
    .filter((valueEl) => valueEl.parentElement)
    .map((valueEl) => ({
      valueEl,
      row: valueEl.parentElement as HTMLElement,
      sample: (valueEl.textContent ?? '').trim(),
    }));
  if (rows.length === 0) return;
  const container = rows[0]!.row.parentElement;
  const phaseRow = lot.phase ? rows[0]!.row.cloneNode(true) as HTMLElement : null;

  const floatAt = rows.findIndex((r) => FLOAT_RE.test(r.sample));
  const isInt = (i: number) => i >= 0 && PATTERN_RE.test(rows[i]!.sample);
  const patternAt = floatAt >= 0 && isInt(floatAt - 1) ? floatAt - 1 : -1;
  const catalogueAt = patternAt >= 0 && isInt(patternAt - 1) ? patternAt - 1 : -1;

  const values = new Map<number, string | null>();
  if (floatAt >= 0) {
    values.set(floatAt, lot.float == null ? null : formatCardFloat(lot.float, rows[floatAt]!.sample));
  }
  if (patternAt >= 0) values.set(patternAt, positiveInt(lot.paintseed));
  if (catalogueAt >= 0) values.set(catalogueAt, positiveInt(lot.paintindex));

  let anchor: HTMLElement | null = null;
  rows.forEach((r, i) => {
    const text = values.get(i);
    if (text == null) {
      r.row.remove();
      return;
    }
    r.valueEl.textContent = text;
    if (i === floatAt) anchor = r.row;
  });

  if (!phaseRow || !container) return;
  const phaseValue = phaseRow.querySelector<HTMLElement>(ATTR_VALUE);
  if (!phaseValue) return;
  for (const node of [...phaseRow.childNodes]) {
    if (node !== phaseValue && !node.contains(phaseValue)) node.remove();
  }
  phaseValue.textContent = lot.phase;
  phaseRow.insertBefore(document.createTextNode(`${LL.skins.phase_label()}: `), phaseValue);
  const after = (anchor as HTMLElement | null)?.nextSibling ?? null;
  if (anchor) container.insertBefore(phaseRow, after);
  else container.appendChild(phaseRow);
}

function fillCard(
  card: HTMLElement,
  lot: SkinLot,
  stickerTemplate: HTMLElement | null,
  opts: ListingCardsOptions,
): boolean {
  const button = card.querySelector<HTMLButtonElement>(`button${GREEN_BUTTON}`);
  if (!button) return false;
  const column = [...card.children].find((child) => child.contains(button)) as
    | HTMLElement
    | undefined;
  if (!column) return false;
  // Fail closed before touching anything: without our price slot the clone
  // would show Steam's template price next to our buy button.
  const price = button.previousElementSibling;
  if (!(price instanceof HTMLElement) || price.tagName !== 'SPAN') return false;

  card.classList.add('booster-skins-native-card');
  card.setAttribute('data-sb-lot', lot.itemId);
  card.style.setProperty('--cursor', 'default');

  const image = card.querySelector<HTMLElement>(BG_IMAGE);
  const src = httpsUrl(lot.img);
  // URL.href percent-encodes quotes, so the value cannot break out of url("").
  if (image) image.style.setProperty('--bg-image', src ? `url("${src}")` : 'none');

  // Stickers: drop the template's own strip, add ours when we have any.
  for (const child of [...column.children]) {
    if (child.querySelector('img') && !child.contains(button)) child.remove();
  }
  if (lot.stickers.length > 0 && stickerTemplate) {
    const strip = buildStickerStrip(stickerTemplate, lot.stickers);
    if (strip) column.insertBefore(strip, column.firstChild);
  }

  fillAttributeRows(card, lot);

  // Wear bar: move the marker to our float, or drop the bar without one.
  const marker = [...card.querySelectorAll<HTMLElement>('[style]')]
    .find((el) => (el.getAttribute('style') ?? '').replace(/\s+/g, '').includes(WEAR_MARKER_STYLE));
  if (marker) {
    const value = lot.float == null ? Number.NaN : Number(lot.float);
    if (Number.isFinite(value) && value >= 0 && value <= 1) {
      marker.style.setProperty('inset-inline-start', `calc(${(value * 100).toFixed(4)}% - 7px)`);
    } else {
      const bar = [...column.children].find((child) => child.contains(marker));
      bar?.remove();
    }
  }

  price.textContent = formatSteamRub(lot.priceRub);

  const busy = opts.busyItemId != null && opts.busyItemId === lot.itemId;
  button.replaceWith(buildBuyButton('card', busy, () => opts.onBuy(lot)));
  return true;
}

function buildMoreTile(opts: ListingCardsOptions): HTMLElement {
  const tile = document.createElement('div');
  tile.className = 'booster-skins-native-more';
  // Brand mark + "SteamBooster skins" so the tile reads as ours, not Steam's.
  const brand = document.createElement('div');
  brand.className = 'booster-skins-native-more-brand';
  const logo = document.createElement('span');
  logo.className = 'booster-skins-native-more-logo';
  logo.setAttribute('aria-hidden', 'true');
  logo.innerHTML = SB_SKINS_LOGO_SVG;
  const caption = document.createElement('span');
  caption.className = 'booster-skins-native-more-caption';
  caption.textContent = LL.skins.offers_title();
  brand.append(logo, caption);
  tile.appendChild(brand);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'booster-skins-native-more-button';
  button.setAttribute('data-sb-more', '1');
  button.textContent = LL.skins.show_more();
  button.disabled = opts.loadingMore;
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    opts.onShowMore();
  });
  tile.appendChild(button);
  return tile;
}

/** `display: contents` root holding one cloned card per shown lot (plus a
 *  "show more" tile), meant to be the grid's first child. `null` when the
 *  template card is not the expected shape. */
export function buildListingCards(
  template: HTMLElement,
  stickerTemplate: HTMLElement | null,
  opts: ListingCardsOptions,
): HTMLElement | null {
  const root = document.createElement('div');
  root.id = NATIVE_ROOT_ID;
  root.className = 'booster-skins-native booster-skins-native--grid';

  const shown = Math.max(0, Math.floor(opts.shown));
  for (const lot of opts.lots.slice(0, shown)) {
    const card = cloneTemplate(template);
    if (!fillCard(card, lot, stickerTemplate, opts)) return null;
    root.appendChild(card);
  }
  if (root.children.length === 0) return null;

  if (opts.hasMore || shown < opts.lots.length) root.appendChild(buildMoreTile(opts));
  return root;
}
