// Market home (`/market/`, `/market`): a «Цена ниже» pill under the CS2 and
// Dota 2 tiles of Steam's "filter by game" block — the two games SteamBooster
// sells skins for.
//
// Tiles are found structurally, never by localized text: an <a> whose URL is
// exactly `/market/search?appid=<730|570>` and that holds an image (the
// library capsule). The pill sits INSIDE that link, absolutely positioned
// under the capsule, so a click on it is a click on the link and goes to the
// game's items natively. React may re-render the block at any time; a
// debounced MutationObserver re-adds what it dropped. Plain DOM only; the one
// innerHTML is the static logo SVG. On the way to another page the pills stay
// until Steam drops the tiles (lib/dom.ts' lingerUntilDetached).
//
// The pill only advertises a service that is actually available. Until the
// installer's availability answer is in (`ready`), each tile carries a
// loading pill of the same footprint; a positive answer swaps in the real
// pill, a negative one removes everything.
import type { PageContext } from '@steambalance/booster-framework/api-types';
import { SB_SKINS_LOGO_SVG } from '../components/logo';
import { LL } from '../i18n';
import { COMMUNITY_ORIGIN } from '../urls';
import { lingerUntilDetached } from '../lib/dom';
import { canTouch, waitForHydration } from '../lib/hydration';

export const HOME_PILL_CLASS = 'booster-skins-home-pill';
const LOADING_CLASS = `${HOME_PILL_CLASS}--loading`;
const TILE_CLASS = 'booster-skins-home-tile';
const TILES_CLASS = 'booster-skins-home-tiles';
const STYLE_ID = 'booster-skins-home-style';
const APPS: ReadonlySet<string> = new Set(['730', '570']);
const DEBOUNCE_MS = 150;
/** How long our home blocks may outlive a teardown while Steam still shows
 *  the old page (shared with the home showcase). */
export const HOME_LINGER_MS = 10_000;

const HOME_CSS = `
.${TILE_CLASS} { position: relative; }
.${TILES_CLASS} { padding-bottom: 30px; }
/* Narrower than the tile (Steam scales the tile, pill included, on hover). */
.${HOME_PILL_CLASS} {
  position: absolute; top: calc(100% + 7px); left: 50%; transform: translateX(-50%);
  z-index: 1; cursor: pointer;
  display: inline-flex; align-items: center; gap: 3px;
  padding: 3px 6px; border-radius: 4px;
  background: #34a37b; color: #fff;
  font-size: 9px; font-weight: 700; line-height: 11px;
  letter-spacing: 0; text-transform: uppercase; white-space: nowrap;
  box-shadow: 0 2px 5px rgba(0, 0, 0, 0.35);
}
.${HOME_PILL_CLASS}::before {
  content: ""; position: absolute; bottom: 100%; left: 50%; transform: translateX(-50%);
  border: 5px solid transparent; border-bottom-color: #34a37b; border-top-width: 0;
}
.${HOME_PILL_CLASS} svg { display: block; width: 10px; height: 8px; }
.${LOADING_CLASS} { background: rgba(52, 163, 123, 0.35); overflow: hidden; box-shadow: none; }
.${LOADING_CLASS}::before { border-bottom-color: rgba(52, 163, 123, 0.35); }
.${LOADING_CLASS} svg { opacity: 0.7; }
.${HOME_PILL_CLASS}__bar {
  display: block; width: 52px; height: 7px; border-radius: 2px; background: rgba(255, 255, 255, 0.28);
}
.${LOADING_CLASS}::after {
  content: ""; position: absolute; inset: 0;
  background: linear-gradient(90deg, rgba(255,255,255,0) 0%, rgba(255,255,255,0.22) 50%, rgba(255,255,255,0) 100%);
  transform: translateX(-100%);
  animation: booster-skins-home-shimmer 1.1s ease-in-out infinite;
}
@keyframes booster-skins-home-shimmer { to { transform: translateX(100%); } }
@keyframes booster-skins-home-in { from { opacity: 0; } to { opacity: 1; } }
.${HOME_PILL_CLASS}:not(.${LOADING_CLASS}) { animation: booster-skins-home-in 180ms ease-out; }
@media (prefers-reduced-motion: reduce) {
  .${LOADING_CLASS}::after, .${HOME_PILL_CLASS}:not(.${LOADING_CLASS}) { animation: none; }
}
`;

export interface HomePillsDeps {
  /** Seam for tests: replaces the default debounced MutationObserver. */
  watchDom?: (cb: () => void) => () => void;
  /** Whether the service is available: false, true (both games) or the
   *  appids on sale. Absent = already known to be, for both games. */
  ready?: Promise<boolean | ReadonlySet<string>>;
  /** How long to wait for React to claim the tiles before decorating anyway. */
  hydrationTimeoutMs?: number;
  /** How long the pills may outlive a teardown (see lingerUntilDetached). */
  lingerMs?: number;
}

/** Whether the page is still the market home. A teardown then is not Steam
 *  leaving it (a booster update or restart re-injects us in place): nothing
 *  will drop our nodes, and the next instance draws its own right away. */
export function stillOnHome(): boolean {
  return /^\/market\/?$/.test(window.location.pathname);
}

/** Debounced body MutationObserver (shared with the home showcase). */
export function defaultWatchDom(cb: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const observer = new MutationObserver(() => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      cb();
    }, DEBOUNCE_MS);
  });
  observer.observe(document.body ?? document.documentElement, { childList: true, subtree: true });
  return () => {
    if (timer !== null) clearTimeout(timer);
    observer.disconnect();
  };
}

/** The CS2 / Dota 2 tile links of the "filter by game" block. */
export function findGameTiles(root: ParentNode = document): HTMLElement[] {
  const tiles: HTMLElement[] = [];
  for (const link of root.querySelectorAll<HTMLAnchorElement>('a[href*="/market/search?appid="]')) {
    let url: URL;
    try {
      url = new URL(link.getAttribute('href') ?? '', COMMUNITY_ORIGIN);
    } catch {
      continue;
    }
    const params = [...url.searchParams.keys()];
    if (url.pathname !== '/market/search' || params.length !== 1) continue;
    if (!APPS.has(url.searchParams.get('appid') ?? '')) continue;
    if (!link.querySelector('img')) continue;
    // Links inside our own showcase block (a clone of Steam's markup) are not tiles.
    if (link.closest('[data-sb-skins-showcase]')) continue;
    tiles.push(link);
  }
  return tiles;
}

/** `730` / `570` of a tile found by findGameTiles. */
function tileAppId(tile: HTMLElement): string {
  return new URL(tile.getAttribute('href') ?? '', COMMUNITY_ORIGIN).searchParams.get('appid') ?? '';
}

function logo(): HTMLElement {
  const el = document.createElement('span');
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = SB_SKINS_LOGO_SVG;
  return el;
}

function buildPill(): HTMLElement {
  const pill = document.createElement('span');
  pill.className = HOME_PILL_CLASS;
  const title = LL.skins.home_pill_title();
  pill.title = title;
  pill.setAttribute('aria-label', title);
  const dot = document.createElement('span');
  dot.setAttribute('aria-hidden', 'true');
  dot.textContent = '·';
  const label = document.createElement('span');
  label.textContent = LL.skins.home_pill();
  pill.append(logo(), dot, label);
  return pill;
}

/** Same footprint as the pill: logo and a shimmering bar, no text. */
function buildLoadingPill(): HTMLElement {
  const pill = document.createElement('span');
  pill.className = `${HOME_PILL_CLASS} ${LOADING_CLASS}`;
  pill.setAttribute('aria-busy', 'true');
  const title = LL.skins.home_pill_loading();
  pill.title = title;
  pill.setAttribute('aria-label', title);
  const bar = document.createElement('span');
  bar.className = `${HOME_PILL_CLASS}__bar`;
  pill.append(logo(), bar);
  return pill;
}

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = HOME_CSS;
  document.head.appendChild(style);
}

/** One pill per tile, of the current kind; a pill of the other kind is
 *  swapped in place. `force`: React never claimed the tiles in time (see
 *  lib/hydration) — decorate anyway rather than never. */
function decorate(loadingState: boolean, force: boolean, apps: ReadonlySet<string>): void {
  for (const tile of findGameTiles()) {
    const existing = tile.querySelector<HTMLElement>(`.${HOME_PILL_CLASS}`);
    // A game that is not on sale gets no pill (a loading one is taken back).
    if (!apps.has(tileAppId(tile))) {
      existing?.remove();
      continue;
    }
    // Not into server markup React has not claimed yet (lib/hydration).
    if (!force && !canTouch(tile)) continue;
    // React may rewrite the tile's class: the pill's layout needs ours back.
    if (existing) tile.classList.add(TILE_CLASS);
    if (existing && existing.classList.contains(LOADING_CLASS) === loadingState) continue;
    ensureStyles();
    tile.classList.add(TILE_CLASS);
    tile.parentElement?.classList.add(TILES_CLASS);
    const pill = loadingState ? buildLoadingPill() : buildPill();
    if (existing) existing.replaceWith(pill);
    else tile.appendChild(pill);
  }
}

function undecorate(): void {
  for (const el of document.querySelectorAll(`.${HOME_PILL_CLASS}`)) el.remove();
  for (const el of document.querySelectorAll(`.${TILE_CLASS}`)) el.classList.remove(TILE_CLASS);
  for (const el of document.querySelectorAll(`.${TILES_CLASS}`)) el.classList.remove(TILES_CLASS);
  document.getElementById(STYLE_ID)?.remove();
}

/** Ends the previous mount's linger at once: a new mount owns the tiles. */
let endLinger: () => void = () => {};

export async function mountHomePills(
  page: PageContext,
  deps: HomePillsDeps = {},
): Promise<() => void> {
  endLinger();
  let disposed = false;
  /** null while availability is still unknown. */
  let available: boolean | null = deps.ready ? null : true;
  /** Games on sale; both until availability says otherwise. */
  let apps: ReadonlySet<string> = APPS;
  /** The hydration wait timed out: React is not coming for these tiles. */
  let force = false;
  const safeDecorate = (): void => {
    if (disposed || page.signal.aborted || available === false) return;
    try {
      decorate(available === null, force, apps);
    } catch {
      // Steam's markup changed shape: no pills, never a broken page.
    }
  };
  const stopWatching = (deps.watchDom ?? defaultWatchDom)(safeDecorate);
  /** `leaving`: Steam has changed the URL but still shows this page. */
  const dispose = (leaving: boolean): void => {
    if (disposed) return;
    disposed = true;
    stopWatching();
    if (!leaving) {
      undecorate();
      return;
    }
    endLinger = lingerUntilDetached(findGameTiles(), deps.lingerMs ?? HOME_LINGER_MS, undecorate, false);
  };
  const tiles = findGameTiles();
  const lastTile = tiles[tiles.length - 1];
  if (lastTile) {
    await waitForHydration(lastTile, page.signal, deps.hydrationTimeoutMs);
    force = lastTile.isConnected && !canTouch(lastTile);
  }
  safeDecorate();
  if (deps.ready) {
    void deps.ready.then((ok) => ok, () => false).then((ok) => {
      if (disposed) return;
      if (typeof ok !== 'boolean') {
        apps = ok;
        ok = ok.size > 0;
      }
      available = ok;
      if (ok) safeDecorate();
      else dispose(false);
    });
  }
  return () => dispose(!stillOnHome());
}
