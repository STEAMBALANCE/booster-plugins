// Green frame around the items box of one of our trade offers, with the
// SteamBooster tag (notched left side) flush with its right edge. Plain DOM
// over Steam's server-rendered markup; takes no space and no clicks (Steam's
// own link overlay covers the box). Styles are injected once.
import { SB_SKINS_LOGO_SVG, SB_SKINS_WORDMARK_SVG } from './logo';

const STYLE_ID = 'booster-skins-trade-frame-style';
export const TRADE_FRAME_CLASS = 'booster-skins-trade-frame';
/** On Steam's box: its own corners (5px) would show outside the frame's. */
const BOX_CLASS = 'booster-skins-trade-box';

const FRAME_CSS = `
.${BOX_CLASS} { border-radius: 7px; }
.${TRADE_FRAME_CLASS} {
  /* -1px: over the box's own light border. */
  position: absolute; inset: -1px; box-sizing: border-box; pointer-events: none;
  border: 4px solid #34a37b; border-radius: 7px;
}
.${TRADE_FRAME_CLASS}__tag {
  position: absolute; top: 10px; right: -1px;
  display: flex; align-items: center; gap: 4px;
  box-sizing: border-box; width: 69px; height: 22px; padding-left: 15px;
  background: #34a37b; clip-path: polygon(0 0, 100% 0, 100% 100%, 0 100%, 8px 50%);
}
.${TRADE_FRAME_CLASS}__tag svg { display: block; flex: none; width: 13px; height: 11px; }
.${TRADE_FRAME_CLASS}__tag svg + svg { width: 32px; height: 13px; }
`;

/** Frames `box` (Steam's `.tradeoffer_items_ctn`); false when it already is. */
export function addTradeFrame(box: HTMLElement, label: string): boolean {
  if (box.querySelector(`.${TRADE_FRAME_CLASS}`)) return false;
  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = FRAME_CSS;
    document.head.appendChild(style);
  }
  const tag = document.createElement('div');
  tag.className = `${TRADE_FRAME_CLASS}__tag`;
  tag.setAttribute('role', 'img');
  tag.setAttribute('aria-label', label);
  // Trusted build-time markup (see logo.ts).
  tag.innerHTML = SB_SKINS_LOGO_SVG + SB_SKINS_WORDMARK_SVG;
  const frame = document.createElement('div');
  frame.className = TRADE_FRAME_CLASS;
  frame.appendChild(tag);
  // First: Steam's full-width status banner comes later and stays on top.
  box.insertBefore(frame, box.firstChild);
  box.classList.add(BOX_CLASS);
  return true;
}

export function removeTradeFrames(): void {
  for (const el of document.querySelectorAll(`.${TRADE_FRAME_CLASS}`)) el.remove();
  for (const el of document.querySelectorAll(`.${BOX_CLASS}`)) el.classList.remove(BOX_CLASS);
  document.getElementById(STYLE_ID)?.remove();
}
