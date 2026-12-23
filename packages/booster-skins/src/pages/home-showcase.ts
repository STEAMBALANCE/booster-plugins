// Market home (`/market/`): a «SteamBooster skins» block that looks exactly
// like Steam's own per-game trending block, right above the first of them.
//
// The look is Steam's: the block is a deep clone of Steam's first game
// section (hashed classes, CSS variables and responsive rules come along),
// with the game's background art dropped, its capsule glow painted with our
// gradient, our logo and texts in the header, and the cards re-filled from
// a clone of Steam's first card.
// The section is found structurally, never by localized text: the outermost
// ancestor of a `/market/search?appid=<N>` header link (no image) that holds
// no other game's header link, with listing cards and the two pager buttons.
// A section or card of another shape means no block — never a broken page.
//
// The clone is ours (React never sees it): state is plain JS, the pager and
// links get our own listeners. React may re-render the home at any time; a
// debounced observer puts the same block back, and moves it up whenever an
// earlier game section is recognised (Steam's cards carry the search page's
// pills too — those are not Steam's markup). While the items load the
// block shows 4 shimmering placeholders; fewer than 4 items, an unavailable
// service or a failed load take it away. On the way to another page the block
// stays until Steam drops its game section (lib/dom.ts' lingerUntilDetached).
import type { PageContext } from '@steambalance/booster-framework/api-types';
import { SB_SKINS_LOGO_SVG } from '../components/logo';
import {
  BADGE_OWN_SELECTOR, buildSkinsBadge, ensureSkinsBadgeStyles, removeSkinsBadgeStylesIfUnused,
} from '../components/skins-badge';
import { addSbpMark, removeSbpMarks, removeSbpStylesIfUnused } from '../components/sbp-mark';
import { LL } from '../i18n';
import { COMMUNITY_ORIGIN } from '../urls';
import { lingerUntilDetached } from '../lib/dom';
import { canTouch, waitForHydration } from '../lib/hydration';
import type { ShowcaseItem } from '../lib/showcase';
import type { AppId } from '../lib/types';
import { HOME_LINGER_MS, defaultWatchDom, stillOnHome } from './home';

export const SHOWCASE_ID = 'booster-skins-showcase';
export const SHOWCASE_ATTR = 'data-sb-skins-showcase';
/** The search page's «only SteamBooster» checkbox state (pages/search.ts). */
export const ONLY_OURS_STORAGE_KEY = 'sb-skins-only-ours';
const STYLE_ID = 'booster-skins-showcase-style';
const SKELETON_CLASS = 'booster-skins-showcase-skeleton';
const LOGO_CLASS = 'booster-skins-showcase-logo';
/** The SteamBooster accent: Steam's game glow (the game's capsule art,
 *  blurred, behind the block's left side) painted with our purple → green
 *  gradient, and a green frame around each card. */
const GLOW_CLASS = 'booster-skins-showcase-glow';
/** Steam's glow is its capsule art; the one image of that name in a section. */
const GLOW_IMAGE = 'img[src*="/library_600x900"]';
const CARD_CLASS = 'booster-skins-showcase-card';
/** A game's link at the end of the «show all» label. */
const GAME_CLASS = 'booster-skins-showcase-game';
const PAGE_SIZE = 4;
const MIN_ITEMS = 4;
const CARD_SPANS = 5;
const FALLBACK_CARD_HEIGHT = 280;
const HEADER_LINK = 'a[href*="/market/search?appid="]';
const CARD_LINK = 'a[href*="/market/listings/"]';
/** The games linked while the items load (the load says which are on sale). */
const ALL_APPS: readonly AppId[] = [730, 570];

const SHOWCASE_CSS = `
/* Drawn outside the content box: Steam's layout does not move. */
.${GLOW_CLASS} { background-image: linear-gradient(160deg, #664cfe 0%, #34a37b 100%); }
.${CARD_CLASS} { outline: 1px solid rgba(52, 163, 123, 0.75); outline-offset: -1px; }
.${GAME_CLASS} { color: rgb(52, 163, 123); text-decoration: none; }
.${GAME_CLASS}:hover { color: rgb(79, 194, 147); text-decoration: underline; }
.${LOGO_CLASS} { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; flex: none; }
.${LOGO_CLASS} svg { display: block; width: 28px; height: 22px; }
.${SKELETON_CLASS} {
  grid-row: span 3; position: relative; overflow: hidden; border-radius: 4px;
  background: var(--color-dull-6, rgba(255, 255, 255, 0.06));
  outline: 1px dashed rgba(52, 163, 123, 0.5); outline-offset: -1px;
}
.${SKELETON_CLASS}::after {
  content: ""; position: absolute; inset: 0;
  background: linear-gradient(90deg, rgba(255,255,255,0) 0%, rgba(255,255,255,0.08) 50%, rgba(255,255,255,0) 100%);
  transform: translateX(-100%); animation: booster-skins-showcase-shimmer 1.2s ease-in-out infinite;
}
@keyframes booster-skins-showcase-shimmer { to { transform: translateX(100%); } }
@media (prefers-reduced-motion: reduce) { .${SKELETON_CLASS}::after { animation: none; } }
`;

export interface ShowcaseView {
  items: ShowcaseItem[];
  /** The games on sale: each gets a link to its search, the filter turned on. */
  apps: readonly AppId[];
}

export interface HomeShowcaseDeps {
  /** The items; null = the service is unavailable. Called once, when
   *  Steam's game section is first seen (no section, no requests). */
  load: () => Promise<ShowcaseView | null>;
  /** Where the search checkbox state lives; defaults to localStorage. */
  storage?: Pick<Storage, 'setItem'> | null;
  /** Seam for tests: replaces the default debounced MutationObserver. */
  watchDom?: (cb: () => void) => () => void;
  /** How long to wait for React to claim the section before inserting anyway. */
  hydrationTimeoutMs?: number;
  /** How long the block may outlive a teardown (see lingerUntilDetached). */
  lingerMs?: number;
}

function isHeaderLink(link: Element): boolean {
  if (link.querySelector('img') || link.closest(`[${SHOWCASE_ATTR}]`)) return false;
  try {
    const url = new URL(link.getAttribute('href') ?? '', COMMUNITY_ORIGIN);
    return url.pathname === '/market/search' && [...url.searchParams.keys()].join() === 'appid';
  } catch {
    return false;
  }
}

function headerApp(link: Element): string {
  return new URL(link.getAttribute('href') ?? '', COMMUNITY_ORIGIN).searchParams.get('appid') ?? '';
}

function headerLinks(root: ParentNode): HTMLAnchorElement[] {
  return [...root.querySelectorAll<HTMLAnchorElement>(HEADER_LINK)].filter(isHeaderLink);
}

/** Spans of a card that sit in no other span of it (type, name, game,
 *  «on sale», price). Our own pills are not Steam's markup: the search page
 *  (it runs on the market home too) puts its badge and SBP ribbon on
 *  Steam's cards, often before this block is placed. */
function cardSpans(card: Element): HTMLElement[] {
  return [...card.querySelectorAll<HTMLElement>('span')].filter((span) => {
    if (span.closest(BADGE_OWN_SELECTOR)) return false;
    const outer = span.parentElement?.closest('span');
    return !outer || !card.contains(outer);
  });
}

/** A clone of Steam's markup without the search page's pills on it. */
function withoutOwnPills<T extends Element>(clone: T): T {
  for (const own of clone.querySelectorAll(BADGE_OWN_SELECTOR)) own.remove();
  removeSbpMarks(clone);
  return clone;
}

function isCardTemplate(card: Element): boolean {
  return cardSpans(card).length === CARD_SPANS
    && card.querySelector('[style*="--bg-image"]') !== null
    && card.querySelector('img') !== null;
}

/** The outermost single-game section around `link`, when it has Steam's
 *  section shape. */
function sectionOf(link: HTMLAnchorElement): HTMLElement | null {
  const app = headerApp(link);
  let el: HTMLElement = link;
  let found: HTMLElement | null = null;
  while (el.parentElement && el.parentElement !== document.body) {
    const parent = el.parentElement;
    if (headerLinks(parent).some((other) => headerApp(other) !== app)) break;
    el = parent;
    const card = el.querySelector(CARD_LINK);
    if (card && el.querySelectorAll('button').length === 2 && isCardTemplate(card)) found = el;
  }
  return found;
}

/** Steam's first game section of the market home. */
export function findGameSection(root: ParentNode = document): HTMLElement | null {
  const seen = new Set<string>();
  for (const link of headerLinks(root)) {
    const app = headerApp(link);
    if (seen.has(app)) continue;
    seen.add(app);
    const section = sectionOf(link);
    if (section) return section;
  }
  return null;
}

interface Shell {
  root: HTMLElement;
  grid: HTMLElement;
  prev: HTMLButtonElement;
  next: HTMLButtonElement;
  /** «Show all …:» followed by the games' links. */
  label: HTMLElement;
  card: HTMLElement;
  cardHeight: number;
}

function logo(): HTMLElement {
  const el = document.createElement('span');
  el.className = LOGO_CLASS;
  el.setAttribute('aria-hidden', 'true');
  // Trusted build-time markup (see logo.ts).
  el.innerHTML = SB_SKINS_LOGO_SVG;
  return el;
}

/** A span standing in for Steam's header link: same look, no link. */
function plain(link: HTMLAnchorElement, text: string): HTMLElement {
  const el = document.createElement('span');
  el.className = link.className;
  const style = link.getAttribute('style');
  if (style) el.setAttribute('style', style);
  el.textContent = text;
  link.replaceWith(el);
  return el;
}

/** The block, cloned from `section`; null when the clone has another shape. */
function buildShell(section: HTMLElement): Shell | null {
  const original = section.querySelector<HTMLElement>(CARD_LINK);
  if (!original || !isCardTemplate(original)) return null;
  const card = withoutOwnPills(original.cloneNode(true) as HTMLElement);
  const height = (original.firstElementChild ?? original).getBoundingClientRect().height;

  const root = withoutOwnPills(section.cloneNode(true) as HTMLElement);
  const cards = [...root.querySelectorAll<HTMLElement>(CARD_LINK)];
  const grid = cards[0]?.parentElement;
  const links = headerLinks(root);
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('button')];
  const title = links[0];
  if (!grid || !title || buttons.length !== 2) return null;
  // Marked only now: header links inside a marked block are not looked at.
  root.id = SHOWCASE_ID;
  root.setAttribute(SHOWCASE_ATTR, '');
  for (const el of cards) el.remove();

  // The game's art goes: its glow keeps Steam's place and look with our
  // gradient, its header icon becomes our logo.
  const steamGlow = root.querySelector(GLOW_IMAGE);
  if (steamGlow) {
    const glow = document.createElement('div');
    glow.className = steamGlow.className;
    glow.classList.add(GLOW_CLASS);
    glow.setAttribute('aria-hidden', 'true');
    steamGlow.replaceWith(glow);
  }
  const icon = title.parentElement?.querySelector('img');
  if (icon) icon.replaceWith(logo());
  for (const img of root.querySelectorAll('img')) img.remove();

  const all = links[links.length - 1]!;
  const titleText = plain(title, LL.skins.showcase_title());
  let label: HTMLElement;
  if (all !== title) {
    label = plain(all, '');
  } else {
    label = document.createElement('span');
    titleText.after(label);
  }
  return {
    root, grid, prev: buttons[0]!, next: buttons[1]!, label, card,
    cardHeight: height > 0 ? height : FALLBACK_CARD_HEIGHT,
  };
}

/** Steam's own number format on its cards («501,798»). */
const STEAM_COUNT_FORMAT = new Intl.NumberFormat('en-US');
/** The words before the price in Steam's «От 0,07 $» / «From $0.07». */
const PRICE_PREFIX_RE = /^\p{L}[\p{L} ]*\s/u;

function fillCard(template: HTMLElement, item: ShowcaseItem): HTMLElement {
  const card = template.cloneNode(true) as HTMLElement;
  card.setAttribute('href', item.href);
  card.firstElementChild?.classList.add(CARD_CLASS);
  const color = card.querySelector<HTMLElement>('[style*="--item-color"]');
  if (color && item.nameColor) color.style.setProperty('--item-color', `#${item.nameColor}`);
  const [type, name, game, onSale, price] = cardSpans(card);
  type!.textContent = item.type;
  name!.textContent = item.marketName;
  game!.textContent = item.appName;
  // Steam's texts with Steam's numbers, exactly as on its own cards; never
  // the template item's numbers.
  const countEl = onSale!.querySelector('span');
  if (item.steamCount === null || !countEl) onSale!.textContent = '';
  else countEl.textContent = STEAM_COUNT_FORMAT.format(item.steamCount);
  const prefix = PRICE_PREFIX_RE.exec(price!.textContent ?? '')?.[0] ?? '';
  price!.textContent = item.steamPrice === null ? '' : `${prefix}${item.steamPrice}`;
  // Our price on the right: the search page's badge, in Steam's price bar.
  ensureSkinsBadgeStyles();
  price!.after(buildSkinsBadge({ priceRub: item.minPriceRub, count: item.count }));
  addSbpMark(card);
  card.querySelector<HTMLElement>('[style*="--bg-image"]')!
    .style.setProperty('--bg-image', `url("${item.image}")`);
  const appIcon = card.querySelector('img')!;
  if (item.appIcon) appIcon.setAttribute('src', item.appIcon);
  return card;
}

function skeleton(height: number): HTMLElement {
  const el = document.createElement('div');
  el.className = SKELETON_CLASS;
  el.style.minHeight = `${height}px`;
  el.setAttribute('aria-hidden', 'true');
  return el;
}

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = SHOWCASE_CSS;
  document.head.appendChild(style);
}

function defaultStorage(): Pick<Storage, 'setItem'> | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function setDisabled(button: HTMLButtonElement, disabled: boolean): void {
  button.disabled = disabled;
  if (disabled) button.setAttribute('disabled', '');
  else button.removeAttribute('disabled');
}

/** Ends the previous mount's linger at once: a new mount has its own block. */
let endLinger: () => void = () => {};

export async function mountHomeShowcase(
  page: PageContext,
  deps: HomeShowcaseDeps,
): Promise<() => void> {
  endLinger();
  const storage = deps.storage === undefined ? defaultStorage() : deps.storage;
  let disposed = false;
  let shell: Shell | null = null;
  let items: ShowcaseItem[] | null = null;
  let pageNo = 0;
  let apps = ALL_APPS;
  /** React never claimed the section in time: insert anyway. */
  let force = false;

  const turnFilterOn = (): void => {
    try {
      storage?.setItem(ONLY_OURS_STORAGE_KEY, '1');
    } catch {
      // Not remembered: the search opens with the filter as it was.
    }
  };

  const gameLink = (app: AppId): HTMLAnchorElement => {
    const link = document.createElement('a');
    link.className = GAME_CLASS;
    link.href = `${COMMUNITY_ORIGIN}/market/search?appid=${app}`;
    link.textContent = app === 730 ? LL.skins.showcase_game_730() : LL.skins.showcase_game_570();
    link.addEventListener('click', turnFilterOn);
    link.addEventListener('auxclick', turnFilterOn);
    return link;
  };

  /** «Show all …: CS2 | Dota 2», the games on sale only. */
  const renderGames = (): void => {
    if (!shell) return;
    const parts: Array<Node | string> = [LL.skins.showcase_all()];
    apps.forEach((app, i) => parts.push(i === 0 ? ' ' : ' | ', gameLink(app)));
    shell.label.replaceChildren(...parts);
  };

  const render = (): void => {
    if (!shell) return;
    if (items === null) {
      shell.root.setAttribute('aria-busy', 'true');
      shell.root.setAttribute('aria-label', LL.skins.showcase_loading());
      shell.grid.replaceChildren(...Array.from({ length: PAGE_SIZE }, () => skeleton(shell!.cardHeight)));
      setDisabled(shell.prev, true);
      setDisabled(shell.next, true);
      return;
    }
    shell.root.removeAttribute('aria-busy');
    shell.root.removeAttribute('aria-label');
    const pages = Math.ceil(items.length / PAGE_SIZE);
    pageNo = Math.min(Math.max(pageNo, 0), pages - 1);
    const template = shell.card;
    shell.grid.replaceChildren(
      ...items.slice(pageNo * PAGE_SIZE, (pageNo + 1) * PAGE_SIZE).map((item) => fillCard(template, item)),
    );
    setDisabled(shell.prev, pageNo === 0);
    setDisabled(shell.next, pageNo >= pages - 1);
  };

  const build = (section: HTMLElement): Shell | null => {
    const built = buildShell(section);
    if (!built) return null;
    const turn = (delta: number) => (event: Event): void => {
      event.preventDefault();
      event.stopPropagation();
      pageNo += delta;
      render();
    };
    built.prev.addEventListener('click', turn(-1));
    built.next.addEventListener('click', turn(1));
    return built;
  };

  let loading = false;
  const startLoading = (): void => {
    if (loading) return;
    loading = true;
    void Promise.resolve().then(deps.load).then((view) => view, () => null).then((view) => {
      if (disposed) return;
      if (!view || view.items.length < MIN_ITEMS) {
        dispose();
        return;
      }
      items = view.items;
      apps = view.apps;
      pageNo = 0;
      try {
        if (shell) {
          renderGames();
          render();
        }
      } catch {
        dispose();
      }
    });
  };

  let stopWatching: () => void = () => {};
  const removeBlock = (): void => {
    shell?.root.remove();
    document.getElementById(STYLE_ID)?.remove();
    removeSkinsBadgeStylesIfUnused();
    removeSbpStylesIfUnused();
  };
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    stopWatching();
    removeBlock();
  };
  /** Teardown: Steam has changed the URL but still shows this page. The block
   *  goes with the game section it stands before, not with its own parent,
   *  which the next page may keep. */
  const leave = (): void => {
    if (disposed) return;
    if (stillOnHome()) {
      dispose();
      return;
    }
    disposed = true;
    stopWatching();
    const section = shell?.root.isConnected ? findGameSection() : null;
    endLinger = lingerUntilDetached(
      section ? [section] : [], deps.lingerMs ?? HOME_LINGER_MS, removeBlock, false,
    );
  };

  /** Keeps the block right before Steam's first game section: puts it (back)
   *  when React dropped it, and moves it up when an earlier section turns
   *  recognisable only after the block went in (a section is skipped while
   *  it has another shape) — so the block never stays further down. */
  const place = (): void => {
    if (disposed || page.signal.aborted) return;
    try {
      const section = findGameSection();
      const parent = section?.parentElement;
      if (!section || !parent) return;
      if (shell?.root.isConnected && shell.root.nextElementSibling === section) {
        ensureStyles();
        return;
      }
      startLoading();
      if (!force && !canTouch(parent)) return;
      if (!shell) {
        shell = build(section);
        if (!shell) {
          dispose();
          return;
        }
        renderGames();
        render();
      }
      ensureStyles();
      parent.insertBefore(shell.root, section);
    } catch {
      // Steam's markup changed shape: no block, never a broken page.
      dispose();
    }
  };

  stopWatching = (deps.watchDom ?? defaultWatchDom)(place);
  const first = findGameSection();
  if (first?.parentElement && !page.signal.aborted) {
    startLoading();
    await waitForHydration(first.parentElement, page.signal, deps.hydrationTimeoutMs);
    force = first.parentElement.isConnected && !canTouch(first.parentElement);
  }
  place();

  return leave;
}
