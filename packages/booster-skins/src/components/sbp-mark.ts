// SBP ribbon on a market item card that shows our price (we sell this skin):
// the SBP mark and wordmark on a grey tag with a notched left side, flush with
// the card's right edge, over the bottom of the item image. Plain DOM; Steam's
// hashed markup is found structurally: the card is `row.firstElementChild`,
// its image box the grandparent of the `--bg-image` element. Only a positioned
// card takes the ribbon (list-view rows are not cards). No <img> and no <span>
// inside: card readers count spans and take the first <img> as the game icon.
// Styles are injected once and go with the last ribbon.
import { SBP_LOGO_DATA_URL } from './sbp-logo';

const STYLE_ID = 'booster-skins-sbp-style';
export const SBP_CLASS = 'booster-skins-sbp';
const WORDMARK = 'СБП'; // strings-allow-cyrillic: payment system wordmark, never translated
const BG_IMAGE = '[style*="--bg-image"]';

// right -11px = card padding 12px minus the card's own 1px border. The logo
// file is the mark followed by a wordmark: `cover` + `left` shows the mark only.
const SBP_CSS = `
.${SBP_CLASS} {
  position: absolute; right: -11px; bottom: 7px; z-index: 1;
  display: flex; align-items: center; justify-content: flex-end; gap: 6px;
  box-sizing: border-box; width: 76px; height: 32px; padding-right: 9px;
  background: #393b41; color: #fff; pointer-events: none;
  clip-path: polygon(0 0, 100% 0, 100% 100%, 0 100%, 13px 50%);
  font: 700 12px/1 Arial, Helvetica, sans-serif; white-space: nowrap;
}
.${SBP_CLASS} i {
  flex: none; width: 16px; height: 19px;
  background: url("${SBP_LOGO_DATA_URL}") left center / cover no-repeat;
}
`;

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = SBP_CSS;
  document.head.appendChild(style);
}

/** Whether `card` (in the document) is a grid card, not a list-view row. */
export function takesSbpMark(card: Element): boolean {
  return card.ownerDocument.defaultView?.getComputedStyle(card).position !== 'static';
}

/** The ribbon itself, for a positioned box as wide as the card's content. */
export function buildSbpMark(): HTMLElement {
  ensureStyles();
  const mark = document.createElement('div');
  mark.className = SBP_CLASS;
  mark.setAttribute('aria-hidden', 'true');
  mark.append(document.createElement('i'), WORDMARK);
  return mark;
}

export function addSbpMark(row: HTMLElement): void {
  const card = row.firstElementChild;
  if (!card || card.querySelector(`.${SBP_CLASS}`) || !takesSbpMark(card)) return;
  const box = card.querySelector(BG_IMAGE)?.parentElement?.parentElement;
  if (!box || box === card || !card.contains(box)) return;
  box.appendChild(buildSbpMark());
}

/** Drops this row's ribbon. */
export function removeSbpMark(row: Element): void {
  row.querySelector(`.${SBP_CLASS}`)?.remove();
  removeSbpStylesIfUnused();
}

export function removeSbpMarks(root: ParentNode = document): void {
  for (const el of root.querySelectorAll(`.${SBP_CLASS}`)) el.remove();
  removeSbpStylesIfUnused();
}

export function removeSbpStylesIfUnused(): void {
  if (document.querySelector(`.${SBP_CLASS}`)) return;
  document.getElementById(STYLE_ID)?.remove();
}
