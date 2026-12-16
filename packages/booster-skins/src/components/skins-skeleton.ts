// Loading placeholders for the item page: shown where our offers are about to
// appear while the lots request is still in flight, so the user can tell that
// SteamBooster offers are loading instead of seeing nothing at all.
//
// Each placeholder takes the exact slot (and, for the native layouts, the box
// styling) of the block that replaces it:
// - listing grid: one tile — a shallow clone of Steam's card, so it keeps the
//   card's grid placement and background — with header / image / footer bars
//   in the card's three subgrid rows;
// - commodity page: a shallow clone of the sell-order block, so it shares the
//   order row exactly like our order block will;
// - legacy layout: the standalone block's frame with a few row bars.
//
// Every placeholder carries the offers root id, so the renderer's "replace,
// never overlap" sweep removes it when the real block goes in. Only our own
// static markup is used; no data reaches these nodes.
import { LL } from '../i18n';
import { SB_SKINS_LOGO_SVG } from './logo';
import { NATIVE_ROOT_ID, wrapLikeSteam } from './skins-native';

export const SKELETON_CLASS = 'booster-skins-skeleton';
const LEGACY_ROWS = 3;
const ORDER_ROWS = 4;

function bar(extra = ''): HTMLElement {
  const el = document.createElement('span');
  el.className = extra ? `booster-skins-shimmer ${extra}` : 'booster-skins-shimmer';
  el.setAttribute('aria-hidden', 'true');
  return el;
}

function caption(): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'booster-skins-skeleton-caption';
  const logo = document.createElement('span');
  logo.className = 'booster-skins-native-logo';
  logo.setAttribute('aria-hidden', 'true');
  logo.innerHTML = SB_SKINS_LOGO_SVG;
  const text = document.createElement('span');
  text.textContent = LL.skins.offers_loading();
  wrap.append(logo, text);
  return wrap;
}

function markBusy(el: HTMLElement): void {
  el.setAttribute('aria-busy', 'true');
  el.setAttribute('role', 'status');
}

/** Shallow copy of a Steam node: its box styling, none of its content. */
function shell(template: HTMLElement): HTMLElement {
  const el = template.cloneNode(false) as HTMLElement;
  el.removeAttribute('id');
  return el;
}

export function buildGridSkeleton(card: HTMLElement, wrap: readonly HTMLElement[] = []): HTMLElement {
  const root = document.createElement('div');
  root.id = NATIVE_ROOT_ID;
  root.className = `booster-skins-native booster-skins-native--grid ${SKELETON_CLASS}`;

  const tile = shell(card);
  tile.classList.add('booster-skins-native-card', 'booster-skins-skeleton-card');
  tile.style.setProperty('--cursor', 'default');
  markBusy(tile);

  const header = document.createElement('div');
  header.className = 'booster-skins-skeleton-card-header';
  header.append(bar('booster-skins-shimmer--line-short'), bar('booster-skins-shimmer--line'));

  const image = document.createElement('div');
  image.className = 'booster-skins-skeleton-card-image';
  image.appendChild(bar('booster-skins-shimmer--image'));

  const footer = document.createElement('div');
  footer.className = 'booster-skins-skeleton-card-footer';
  const actions = document.createElement('div');
  actions.className = 'booster-skins-skeleton-actions';
  actions.append(bar('booster-skins-shimmer--price'), bar('booster-skins-shimmer--button'));
  footer.append(caption(), bar('booster-skins-shimmer--line'), actions);

  tile.append(header, image, footer);
  root.appendChild(wrapLikeSteam(tile, wrap));
  return root;
}

export function buildOrdersSkeleton(block: HTMLElement): HTMLElement {
  const root = shell(block);
  root.id = NATIVE_ROOT_ID;
  root.classList.add(
    'booster-skins-native', 'booster-skins-native--orders', SKELETON_CLASS, 'booster-skins-skeleton-orders',
  );
  markBusy(root);

  const body = document.createElement('div');
  body.className = 'booster-skins-skeleton-orders-body';
  body.appendChild(caption());
  for (let i = 0; i < ORDER_ROWS; i += 1) {
    const row = document.createElement('div');
    row.className = 'booster-skins-skeleton-orders-row';
    row.append(bar('booster-skins-shimmer--price'), bar('booster-skins-shimmer--count'));
    body.appendChild(row);
  }
  root.append(body, bar('booster-skins-shimmer--block-button'));
  return root;
}

export function buildLegacySkeleton(): HTMLElement {
  const root = document.createElement('div');
  root.id = NATIVE_ROOT_ID;
  root.className = `booster-skins-offers ${SKELETON_CLASS}`;
  markBusy(root);

  const header = document.createElement('div');
  header.className = 'booster-skins-offers-header';
  const title = document.createElement('div');
  title.className = 'booster-skins-offers-title';
  title.textContent = LL.skins.offers_title();
  header.append(title, caption());
  root.appendChild(header);

  const list = document.createElement('div');
  list.className = 'booster-skins-offers-list';
  for (let i = 0; i < LEGACY_ROWS; i += 1) {
    const row = document.createElement('div');
    row.className = 'booster-skins-lot';
    const body = document.createElement('div');
    body.className = 'booster-skins-lot-body';
    body.append(bar('booster-skins-shimmer--line'), bar('booster-skins-shimmer--line-short'));
    const footer = document.createElement('div');
    footer.className = 'booster-skins-lot-footer';
    footer.append(bar('booster-skins-shimmer--price'), bar('booster-skins-shimmer--button'));
    row.append(bar('booster-skins-shimmer--thumb'), body, footer);
    list.appendChild(row);
  }
  root.appendChild(list);
  return root;
}
