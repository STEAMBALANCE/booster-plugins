// Min-price badge for native Steam market rows. Plain DOM: the row is an <a>,
// so the badge is a non-interactive pill (pointer-events: none in the CSS) that
// follows the native link. It shows the white SteamBooster mark (the same
// assets/icons/sb.svg as booster-checkout's top-up header button) followed by
// the localized min price. While our price for a row is still being fetched the
// row carries a same-sized skeleton pill instead, so the user sees that a price
// is on its way; the real badge then replaces it in place (fading in). Styles
// are injected once and torn down with the last badge / skeleton on the page.
import { LL } from '../i18n';
import SB_SKINS_BADGE_CSS_RAW from './skins-badge.css' with { type: 'text' };
import { SB_SKINS_LOGO_SVG } from './logo';
import { formatRub } from '../lib/format';

declare const __SB_SKINS_BADGE_CSS__: string | undefined;
const SB_SKINS_BADGE_CSS =
  typeof __SB_SKINS_BADGE_CSS__ !== 'undefined' ? __SB_SKINS_BADGE_CSS__ : SB_SKINS_BADGE_CSS_RAW;

const STYLE_ID = 'booster-skins-badge-style';
export const BADGE_CLASS = 'booster-skins-badge';
export const BADGE_SKELETON_CLASS = 'booster-skins-badge-skeleton';
/** Everything this module puts into a Steam row. */
export const BADGE_OWN_SELECTOR = `.${BADGE_CLASS}, .${BADGE_SKELETON_CLASS}`;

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
  if (document.querySelector(BADGE_OWN_SELECTOR)) return;
  document.getElementById(STYLE_ID)?.remove();
}

function logoSpan(className: string): HTMLElement {
  const logo = document.createElement('span');
  logo.className = className;
  logo.setAttribute('aria-hidden', 'true');
  logo.innerHTML = SB_SKINS_LOGO_SVG;
  return logo;
}

export function buildSkinsBadge(input: SkinsBadgeInput): HTMLElement {
  const el = document.createElement('div');
  el.className = BADGE_CLASS;

  const text = document.createElement('span');
  text.className = 'booster-skins-badge__text';
  text.textContent = LL.skins.badge_text({ price: formatRub(input.priceRub) });

  el.append(logoSpan('booster-skins-badge__logo'), text);
  const title = LL.skins.badge_title({ count: input.count });
  el.setAttribute('title', title);
  el.setAttribute('aria-label', title);
  return el;
}

/** Loading placeholder with the badge's footprint: the brand mark and a
 *  shimmering bar where the price will be. Carries no digits, so it can never
 *  be mistaken for a price by the row parser. */
export function buildSkinsBadgeSkeleton(): HTMLElement {
  const el = document.createElement('div');
  el.className = BADGE_SKELETON_CLASS;
  el.setAttribute('aria-busy', 'true');
  const title = LL.skins.badge_loading();
  el.setAttribute('title', title);
  el.setAttribute('aria-label', title);

  const bar = document.createElement('span');
  bar.className = 'booster-skins-badge-skeleton__bar';
  el.append(logoSpan('booster-skins-badge__logo'), bar);
  return el;
}

/** The badge's pill with the brand mark alone (no price), e.g. in the header
 *  of one of our trade offers. `label` is its title and accessible name. */
export function buildSkinsLogoMark(label: string): HTMLElement {
  const el = document.createElement('span');
  el.className = `${BADGE_CLASS} ${BADGE_CLASS}--mark`;
  el.setAttribute('title', label);
  el.setAttribute('aria-label', label);
  el.appendChild(logoSpan('booster-skins-badge__logo'));
  return el;
}
