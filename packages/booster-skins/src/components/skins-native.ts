// Native-styled offers on Steam item pages. Instead of drawing our own panel,
// these builders deep-clone one of Steam's own nodes (the sell-order block on
// commodity pages, a listing card on per-item pages) and refill it with our
// lots, so the result is pixel-identical to the market UI around it and
// follows Steam's restyles for free. Our buy button (and, on a grid card, the
// SBP ribbon) marks it as ours; an order block also gets a green outline.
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
import { buildInspect3dButton } from './inspect-3d-button';
import { buildSbpMark, takesSbpMark } from './sbp-mark';
import { formatRub } from '../lib/format';
import { buildSpinner, markButtonBusy } from './spinner';
import { buildTicketsBadge, ticketCount } from './tickets';

export const NATIVE_ROOT_ID = 'booster-skins-offers';
const GREEN_BUTTON = '[data-accent-color="green"]';
const BG_IMAGE = '[style*="--bg-image"]';
// The live DOM serialises React's style object with a space after the colon
// ("--white-space: pre-wrap;"); captured/SSR markup has none. Match both.
const ATTR_VALUE = '[style*="--white-space:pre-wrap"], [style*="--white-space: pre-wrap"]';
const WEAR_MARKER_STYLE = 'inset-inline-start:calc(';
const ORDER_ROWS = 5;
const MAX_STICKERS = 5;
const PATTERN_RE = /^\d+$/;
const FLOAT_RE = /^\d+[.,]\d+$/;

export type SteamMount =
  /** `wrap`: Steam's single-child wrappers between `grid` and `card`,
   *  outermost first. Empty in the grid view; in the list view every row sits
   *  in two of them and its layout depends on them, so our cards get empty
   *  copies of the same wrappers. */
  | { kind: 'grid'; card: HTMLElement; grid: HTMLElement; wrap: HTMLElement[] }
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

/** Element children other than our own root (an earlier build of ours may
 *  sit beside Steam's card). */
function steamChildCount(el: Element): number {
  let count = 0;
  for (const child of el.children) if (child.id !== NATIVE_ROOT_ID) count += 1;
  return count;
}

/** Steam's listing cards, in document order. A card holds exactly one buy
 *  button and no order table; anything wider (the page column on a commodity
 *  page) is not a card. */
function steamListingCards(): HTMLElement[] {
  const cards: HTMLElement[] = [];
  for (const button of steamGreenButtons()) {
    const card = closestHolding(button, BG_IMAGE);
    if (!card?.parentElement || cards.includes(card)) continue;
    if (card.querySelector('table')) continue;
    if (steamGreenButtons(card).length !== 1) continue;
    cards.push(card);
  }
  return cards;
}

/** Where the items live and how the first one is wrapped. The list is the
 *  closest ancestor shared by the first two cards; the list view puts every
 *  row in single-child wrappers below it. A lone card (nothing to compare
 *  with) or a shape we do not know is taken as a bare grid item. */
function locateGrid(cards: readonly HTMLElement[]): { grid: HTMLElement; wrap: HTMLElement[] } {
  const [card, other] = cards as [HTMLElement, HTMLElement | undefined];
  const bare = { grid: card.parentElement!, wrap: [] };
  if (!other) return bare;
  const wrap: HTMLElement[] = [];
  let el = card.parentElement;
  while (el && !el.contains(other)) {
    if (steamChildCount(el) !== 1) return bare;
    wrap.unshift(el);
    el = el.parentElement;
  }
  return el ? { grid: el, wrap } : bare;
}

function findListingCard(): SteamMount | null {
  const cards = steamListingCards();
  if (cards.length === 0) return null;
  const { grid, wrap } = locateGrid(cards);
  return { kind: 'grid', card: cards[0]!, grid, wrap };
}

/** Steam wraps each listing card in a link to that listing's detail view
 *  (`<a href="?detail=<listing id>">`, laid out as contents). React routes the
 *  click on Steam's own link; a copy keeps only the href, so a click on our
 *  card would fully load the page for Steam's listing. Copies link nowhere. */
function dropLinks(el: HTMLElement): void {
  el.removeAttribute('href');
  for (const linked of el.querySelectorAll('[href]')) linked.removeAttribute('href');
}

/** `card` inside empty copies of `wrap` (outermost returned); the card itself
 *  when there is nothing to wrap. A wrapper may have no box of its own (Steam's
 *  link is `display: contents`), so nothing of ours is drawn on it. */
export function wrapLikeSteam(card: HTMLElement, wrap: readonly HTMLElement[]): HTMLElement {
  if (wrap.length === 0) return card;
  let inner: HTMLElement = card;
  for (let i = wrap.length - 1; i >= 0; i -= 1) {
    const shell = wrap[i]!.cloneNode(false) as HTMLElement;
    shell.removeAttribute('id');
    dropLinks(shell);
    shell.appendChild(inner);
    inner = shell;
  }
  return inner;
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
    const unit = mount.wrap[0] ?? mount.card;
    return mount.card.isConnected && unit.parentElement === mount.grid;
  }
  return mount.block.isConnected && mount.block.parentElement === mount.container;
}

/** `1234.5` → `1 234,5 ₽` — the same shape Steam prints in RUB. */
export function formatSteamRub(value: number): string {
  return `${formatRub(value)} ₽`;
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
  dropLinks(clone);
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
  // A disabled buy button means its order is being placed: the swirl turns
  // into a spinner so the click visibly does something.
  if (disabled) {
    icon.appendChild(buildSpinner());
    button.setAttribute('aria-busy', 'true');
  } else {
    icon.innerHTML = SB_SWIRL_SVG;
  }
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
  /** Event tickets for buying at this level (max over its lots); null = none,
   *  and always null on the «… or higher» row (its lots are not loaded). */
  tickets: number | null;
}

/** Steam-style depth table: up to ORDER_ROWS price levels from the loaded
 *  lots, then one "<next price> or higher" row for everything else. */
export function orderRows(lots: readonly SkinLot[], total: number): OrderRow[] {
  const levels = new Map<number, { count: number; tickets: number | null }>();
  for (const lot of [...lots].sort((a, b) => a.priceRub - b.priceRub)) {
    const level = levels.get(lot.priceRub) ?? { count: 0, tickets: null };
    level.count += 1;
    const t = ticketCount(lot.tickets);
    if (t !== null && (level.tickets === null || t > level.tickets)) level.tickets = t;
    levels.set(lot.priceRub, level);
  }
  const entries = [...levels.entries()];
  const shown = entries.slice(0, ORDER_ROWS);
  const rows: OrderRow[] = shown.map(([price, level]) => ({
    price: formatSteamRub(price), count: level.count, tickets: level.tickets,
  }));
  const listed = shown.reduce((sum, [, level]) => sum + level.count, 0);
  const rest = Math.max(total, lots.length) - listed;
  if (rest > 0 && shown.length > 0) {
    const next = entries[ORDER_ROWS]?.[0] ?? shown[shown.length - 1]![0];
    rows.push({ price: LL.skins.orders_or_more({ price: formatSteamRub(next) }), count: rest, tickets: null });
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

  const entries = orderRows(opts.lots, opts.count);
  // Event tickets: a third column cloned from Steam's last one, only when at
  // least one level grants tickets — otherwise the table stays Steam's own.
  const withTickets = entries.some((e) => e.tickets !== null);
  const headRow = table.querySelector('thead tr');
  const lastTh = headRow?.lastElementChild as HTMLElement | null | undefined;
  if (withTickets && headRow && lastTh) {
    const th = lastTh.cloneNode(true) as HTMLElement;
    setCellText(th, LL.skins.tickets_column());
    headRow.appendChild(th);
  }

  tbody.textContent = '';
  for (const entry of entries) {
    const row = rowTemplate.cloneNode(true) as HTMLElement;
    const cells = row.querySelectorAll<HTMLElement>('td');
    setCellText(cells[0], entry.price);
    setCellText(cells[1], String(entry.count));
    const lastTd = cells[cells.length - 1];
    if (withTickets && lastTd) {
      const td = lastTd.cloneNode(true) as HTMLElement;
      const target = td.querySelector<HTMLElement>('span') ?? td;
      target.textContent = '';
      const badge = buildTicketsBadge(entry.tickets);
      if (badge) target.appendChild(badge);
      row.appendChild(td);
    }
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
  /** Whether a lot can be shown in 3D (no «3D» button on that card otherwise). */
  canInspect3d?(lot: SkinLot): boolean;
  /** Opens the 3D viewer for a lot. */
  onInspect3d?(lot: SkinLot): void;
  /** The mount's row wrappers (list view); each card goes in copies of them. */
  wrap?: readonly HTMLElement[];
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
  // Clean copy of a native row, taken before the rows below are rewritten,
  // for the rows Steam's sample card may not have.
  const template = rows[0]!.row.cloneNode(true) as HTMLElement;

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

  if (!container) return;
  // "Label: value" row in the native style. Values go in as text only: the
  // name tag is free text typed by the seller.
  const labelled = (label: string, value: string): HTMLElement | null => {
    const row = template.cloneNode(true) as HTMLElement;
    const valueEl = row.querySelector<HTMLElement>(ATTR_VALUE);
    if (!valueEl) return null;
    for (const node of [...row.childNodes]) {
      if (node !== valueEl && !node.contains(valueEl)) node.remove();
    }
    valueEl.textContent = value;
    row.insertBefore(document.createTextNode(`${label}: `), valueEl);
    return row;
  };

  // Like Steam's card: the name tag comes first, phase and charm pattern
  // after the float.
  if (lot.nametag) {
    const row = labelled(LL.skins.nametag_label(), lot.nametag);
    if (row) container.insertBefore(row, container.firstChild);
  }
  const charmPattern = lot.stickers.find(
    (s) => s.type === 'keychain' && s.pattern != null,
  )?.pattern;
  const tail = [
    lot.phase ? labelled(LL.skins.phase_label(), lot.phase) : null,
    charmPattern != null ? labelled(LL.skins.charm_pattern_label(), String(charmPattern)) : null,
  ];
  let after = (anchor as HTMLElement | null)?.nextSibling ?? null;
  for (const row of tail) {
    if (!row) continue;
    if (anchor) container.insertBefore(row, after);
    else container.appendChild(row);
    anchor = row;
    after = row.nextSibling;
  }
}

/** Puts the «3D» button in the bottom-right corner of the card image. Steam's
 *  image box carries an absolute, end-aligned overlay layer: when present the
 *  button replaces whatever the template had there (it belonged to another
 *  listing and lost its handlers in the clone); otherwise it floats in the
 *  corner of the image box. */
function attachInspect3d(image: HTMLElement, onOpen: () => void): void {
  const box = image.parentElement?.parentElement;
  if (!box) return;
  const overlay = [...box.children].find((child) =>
    child instanceof HTMLElement
    && !child.contains(image)
    && (child.getAttribute('style') ?? '').replace(/\s+/g, '').includes('--position:absolute'),
  ) as HTMLElement | undefined;
  if (overlay) {
    overlay.replaceChildren(buildInspect3dButton(onOpen, 'booster-skins-native-3d'));
    return;
  }
  box.style.setProperty('position', 'relative');
  box.appendChild(buildInspect3dButton(
    onOpen, 'booster-skins-native-3d booster-skins-native-3d--float',
  ));
}

/** The template card is one of Steam's listings, possibly another version
 *  (exterior, StatTrak™) than our lot: write the lot's own Steam name and type
 *  line into the header. The header is the card's first child; its two leaf
 *  spans are, in order, the type line and the title. Reject an unrecognized header
 *  so the caller can render the standalone rows instead. */
function fillHeader(card: HTMLElement, lot: SkinLot): boolean {
  const variant = lot.variant;
  if (!variant) return true;
  const header = card.firstElementChild;
  if (!(header instanceof HTMLElement)) return false;
  if (header.querySelector(BG_IMAGE) || header.querySelector('button')) return false;
  const leaves = [...header.querySelectorAll<HTMLElement>('span')]
    .filter((span) => span.children.length === 0);
  if (leaves.length !== 2) return false;
  const [typeLine, title] = leaves as [HTMLElement, HTMLElement];
  title.textContent = variant.localizedName || variant.marketHashName;
  typeLine.textContent = variant.type ?? '';
  return true;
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
  if (!fillHeader(card, lot)) return false;

  const image = card.querySelector<HTMLElement>(BG_IMAGE);
  const src = httpsUrl(lot.img);
  // URL.href percent-encodes quotes, so the value cannot break out of url("").
  if (image) image.style.setProperty('--bg-image', src ? `url("${src}")` : 'none');

  const onInspect3d = opts.onInspect3d;
  if (image && onInspect3d && opts.canInspect3d?.(lot)) {
    attachInspect3d(image, () => onInspect3d(lot));
  }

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
  const tickets = buildTicketsBadge(lot.tickets);
  if (tickets) {
    // Steam sizes the price by its own class, not the card: without it the
    // badge inherits the card's larger font. Our id rule keeps it green.
    tickets.classList.add(...price.classList);
    price.after(tickets);
  }

  const busy = opts.busyItemId != null && opts.busyItemId === lot.itemId;
  button.replaceWith(buildBuyButton('card', busy, () => opts.onBuy(lot)));
  return true;
}

/** Grid card: the «3D» button (left) and the SBP ribbon (right) hang over the
 *  first row of the details column. Steam aligns that column to the bottom and
 *  stretches it to the tallest card of the grid row, so the tags follow the
 *  card's own content (stickers, else the attributes), not the image. */
function attachTags(card: HTMLElement): void {
  const column = [...card.children].find((child) => child.querySelector('.booster-skins-native-buy'));
  if (!column) return;
  const tags = document.createElement('div');
  tags.className = 'booster-skins-native-tags';
  if (column.querySelector('img')) tags.classList.add('booster-skins-native-tags--stickers');
  const inspect = card.querySelector('[data-sb-3d]');
  if (inspect) tags.appendChild(inspect);
  tags.appendChild(buildSbpMark());
  column.insertBefore(tags, column.firstChild);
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
  button.textContent = opts.loadingMore ? LL.skins.loading() : LL.skins.show_more();
  button.disabled = opts.loadingMore;
  if (opts.loadingMore) markButtonBusy(button);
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
  // Asked of Steam's card: our copies are not in the document yet.
  const withSbp = takesSbpMark(template);
  for (const lot of opts.lots.slice(0, shown)) {
    const card = cloneTemplate(template);
    if (!fillCard(card, lot, stickerTemplate, opts)) return null;
    if (withSbp) attachTags(card);
    root.appendChild(wrapLikeSteam(card, opts.wrap ?? []));
  }
  if (root.children.length === 0) return null;

  if (opts.hasMore || shown < opts.lots.length) root.appendChild(buildMoreTile(opts));
  return root;
}
