// Min-price badge for native Steam market rows. Plain DOM: the row is an <a>,
// so the badge is a non-interactive pill (pointer-events: none in the CSS) that
// follows the native link. Styles are injected once and torn down with the last
// badge on the page.
import { LL } from '../i18n';
import SB_SKINS_BADGE_CSS_RAW from './skins-badge.css' with { type: 'text' };

declare const __SB_SKINS_BADGE_CSS__: string | undefined;
const SB_SKINS_BADGE_CSS =
  typeof __SB_SKINS_BADGE_CSS__ !== 'undefined' ? __SB_SKINS_BADGE_CSS__ : SB_SKINS_BADGE_CSS_RAW;

const STYLE_ID = 'booster-skins-badge-style';

export interface SkinsBadgeInput {
  priceRub: number;
  count: number;
}

export function ensureSkinsBadgeStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = SB_SKINS_BADGE_CSS;
  document.head.appendChild(style);
}

export function removeSkinsBadgeStylesIfUnused(): void {
  if (document.querySelectorAll('.booster-skins-badge').length > 0) return;
  document.getElementById(STYLE_ID)?.remove();
}

export function buildSkinsBadge(input: SkinsBadgeInput): HTMLElement {
  const el = document.createElement('div');
  el.className = 'booster-skins-badge';
  el.textContent = LL.skins.badge_text({ price: input.priceRub });
  const title = LL.skins.badge_title({ count: input.count });
  el.setAttribute('title', title);
  el.setAttribute('aria-label', title);
  return el;
}
