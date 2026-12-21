// SBP payment logo in the top-right corner of a market item card that shows
// our price (we sell this skin). Plain DOM; classes on Steam's hashed markup
// are found structurally: the card is `row.firstElementChild`, its header
// `card.firstElementChild`. Only a positioned card takes the logo (list-view
// rows are not cards). Styles are injected once and go with the last mark.
import { SBP_LOGO_DATA_URL } from './sbp-logo';

const STYLE_ID = 'booster-skins-sbp-style';
export const SBP_CLASS = 'booster-skins-sbp';
export const SBP_HEADER_CLASS = 'booster-skins-sbp-header';

// top 15px = card padding 12px + ~3.5px from the category line box to its
// glyph tops (13px/17px Motiva Sans): the logo top meets the text top.
const SBP_CSS = `
.${SBP_CLASS} {
  position: absolute; top: 15px; right: 12px; z-index: 1;
  height: 26px; width: auto; pointer-events: none;
}
.${SBP_HEADER_CLASS} { padding-right: 56px; box-sizing: border-box; }
`;

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = SBP_CSS;
  document.head.appendChild(style);
}

export function addSbpMark(row: HTMLElement): void {
  const card = row.firstElementChild as HTMLElement | null;
  if (!card) return;
  if (card.querySelector(`:scope > .${SBP_CLASS}`)) return;
  if (card.ownerDocument.defaultView?.getComputedStyle(card).position === 'static') return;
  ensureStyles();
  const img = document.createElement('img');
  img.className = SBP_CLASS;
  img.src = SBP_LOGO_DATA_URL;
  img.alt = '';
  img.setAttribute('aria-hidden', 'true');
  card.appendChild(img);
  card.firstElementChild?.classList.add(SBP_HEADER_CLASS);
}

/** Drops this row's mark (and its header class). */
export function removeSbpMark(row: Element): void {
  row.querySelector(`.${SBP_CLASS}`)?.remove();
  row.querySelector(`.${SBP_HEADER_CLASS}`)?.classList.remove(SBP_HEADER_CLASS);
  removeSbpStylesIfUnused();
}

export function removeSbpMarks(root: ParentNode = document): void {
  for (const el of root.querySelectorAll(`.${SBP_CLASS}`)) el.remove();
  for (const el of root.querySelectorAll(`.${SBP_HEADER_CLASS}`)) el.classList.remove(SBP_HEADER_CLASS);
  removeSbpStylesIfUnused();
}

export function removeSbpStylesIfUnused(): void {
  if (document.querySelector(`.${SBP_CLASS}`)) return;
  document.getElementById(STYLE_ID)?.remove();
}
