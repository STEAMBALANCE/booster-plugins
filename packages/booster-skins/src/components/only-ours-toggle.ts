// «Только предметы от SteamBooster» filter: a green bar at the top of the
// search page's filter panel (or, without the panel, a compact pill next to
// the sort dropdown). When it is on, the search page hides every result row
// that has no offer of ours, and a status block at the end of the results
// says what the filter is doing (searching / paused / nothing found / failed). While
// the page is still looking, the bar itself shows a spinner.
//
// The markup is ours: React never sees it, so the state lives in our
// aria-checked / data-state attributes, and our CSS draws the tick.
import { LL } from '../i18n';
import { SB_SKINS_LOGO_SVG } from './logo';
import { formatRub } from '../lib/format';

export const ONLY_OURS_ID = 'booster-skins-only-ours';
/** Set on a result row the filter hides (see ONLY_OURS_CSS). */
export const HIDDEN_ATTR = 'data-sb-skins-hidden';
/** Set on a result row the filter keeps (it carries our badge). */
export const SHOWN_ATTR = 'data-sb-skins-shown';
/** Set on the rows' container while the filter is on: a row Steam has just
 *  added is hidden by CSS before it is ever painted, until a pass marks it. */
export const FILTERING_ATTR = 'data-sb-skins-filtering';
/** Set on Steam's load-more trigger while the filter holds paging: a
 *  trigger that is not rendered never intersects, so Steam loads nothing
 *  (its observer reacts well below the viewport, so pushing it down is not
 *  enough). */
export const HOLD_ATTR = 'data-sb-skins-hold';
/** Set on the rows' container while our status block shows: Steam's own
 *  paging spinner (the element right after the container) is hidden, so the
 *  page does not show two loaders for one wait. Paging itself is untouched —
 *  Steam's trigger lives inside the container. */
export const VEIL_ATTR = 'data-sb-skins-veil';
const STYLE_ID = 'booster-skins-only-ours-style';
const CLS = 'booster-skins-only-ours';
export const STATUS_ID = 'booster-skins-only-ours-status';
const STATUS_CLS = 'booster-skins-only-ours-status';

const ONLY_OURS_CSS = `
[${HIDDEN_ATTR}],
[${HOLD_ATTR}],
[${FILTERING_ATTR}] > a[href*="/market/listings/"]:not([${SHOWN_ATTR}]),
[${VEIL_ATTR}] + div { display: none !important; }
#${ONLY_OURS_ID} {
  display: flex; align-items: center; gap: 9px; box-sizing: border-box; width: 100%;
  padding: 11px 12px; border-radius: 3px; background: #34a37b; color: #fff;
  font-size: 13px; line-height: 18px; cursor: pointer; user-select: none;
  transition: background-color .15s ease;
}
#${ONLY_OURS_ID}:hover { background: #3cb588; }
#${ONLY_OURS_ID}:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
#${ONLY_OURS_ID} .${CLS}__box {
  position: relative; flex: none; width: 18px; height: 18px; border-radius: 3px;
  box-sizing: border-box; background: rgba(0, 0, 0, 0.55);
}
#${ONLY_OURS_ID}[data-state="checked"] .${CLS}__box::after {
  content: ""; position: absolute; left: 50%; top: 45%; width: 5px; height: 9px;
  border: solid #fff; border-width: 0 2px 2px 0; transform: translate(-50%, -50%) rotate(45deg);
}
#${ONLY_OURS_ID} .${CLS}__label {
  flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
#${ONLY_OURS_ID} .${CLS}__logo { flex: none; display: inline-flex; }
#${ONLY_OURS_ID} .${CLS}__logo svg { width: 20px; height: 16px; display: block; }
#${ONLY_OURS_ID}.${CLS}--compact {
  display: inline-flex; width: auto; gap: 8px; padding: 5px 10px; font-size: 13px; line-height: 16px;
  margin-right: 8px;
}
#${ONLY_OURS_ID}.${CLS}--compact .${CLS}__box { width: 14px; height: 14px; }
#${ONLY_OURS_ID}.${CLS}--compact .${CLS}__box::after { width: 4px; height: 7px; }
#${ONLY_OURS_ID}.${CLS}--compact .${CLS}__logo svg { width: 15px; height: 12px; }
#${ONLY_OURS_ID} .${CLS}__spinner,
#${STATUS_ID} .${STATUS_CLS}__spinner {
  flex: none; display: inline-block; width: 12px; height: 12px; box-sizing: border-box;
  border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%;
  animation: booster-skins-only-ours-spin .7s linear infinite;
}
#${ONLY_OURS_ID}[aria-busy="true"] .${CLS}__logo { display: none; }
#${ONLY_OURS_ID}:not([aria-busy="true"]) .${CLS}__spinner { display: none; }
#${STATUS_ID} {
  grid-column: 1 / -1; display: flex; flex-direction: column; align-items: center; justify-content: flex-start;
  gap: 10px; box-sizing: border-box; padding: 24px 12px; color: #c6d4df; font-size: 14px; line-height: 20px;
  text-align: center;
}
#${STATUS_ID}[data-kind="searching"] { flex-direction: row; justify-content: center; }
#${STATUS_ID} .${STATUS_CLS}__more {
  padding: 7px 16px; border: 0; border-radius: 3px; background: #34a37b; color: #fff;
  font: inherit; cursor: pointer;
}
#${STATUS_ID} .${STATUS_CLS}__more:hover { background: #3cb588; }
#${STATUS_ID} .${STATUS_CLS}__more:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
#${STATUS_ID} .${STATUS_CLS}__actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
#${STATUS_ID} .${STATUS_CLS}__more--secondary { background: transparent; box-shadow: inset 0 0 0 1px #34a37b; color: #c6d4df; }
#${STATUS_ID} .${STATUS_CLS}__more--secondary:hover { background: rgba(52, 163, 123, 0.2); }
@keyframes booster-skins-only-ours-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  #${ONLY_OURS_ID} .${CLS}__spinner, #${STATUS_ID} .${STATUS_CLS}__spinner { animation-duration: 1.6s; }
}
`;

export function ensureOnlyOursStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = ONLY_OURS_CSS;
  document.head.appendChild(style);
}

export function removeOnlyOursStyles(): void {
  document.getElementById(STYLE_ID)?.remove();
}

function setState(el: HTMLElement, checked: boolean): void {
  el.setAttribute('aria-checked', String(checked));
  el.setAttribute('data-state', checked ? 'checked' : 'unchecked');
}

function part(name: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = `${CLS}__${name}`;
  return span;
}

/** The filter bar; `compact` is the sort-bar variant. */
export function buildOnlyOursToggle(
  checked: boolean,
  onChange: (checked: boolean) => void,
  options: { compact?: boolean } = {},
): HTMLElement {
  const el = document.createElement('div');
  el.id = ONLY_OURS_ID;
  el.className = options.compact ? `${CLS} ${CLS}--compact` : CLS;
  el.setAttribute('role', 'checkbox');
  el.setAttribute('tabindex', '0');
  el.title = LL.skins.only_ours_title();

  const label = part('label');
  label.textContent = LL.skins.only_ours_label();
  const logo = part('logo');
  logo.setAttribute('aria-hidden', 'true');
  // Trusted build-time markup (see logo.ts).
  logo.innerHTML = SB_SKINS_LOGO_SVG;
  el.append(part('box'), label, logo, part('spinner'));
  setState(el, checked);

  let state = checked;
  const toggle = (event: Event): void => {
    event.preventDefault();
    event.stopPropagation();
    state = !state;
    setState(el, state);
    onChange(state);
  };
  el.addEventListener('click', toggle);
  el.addEventListener('keydown', (event) => {
    const key = (event as KeyboardEvent).key;
    if (key === ' ' || key === 'Enter') toggle(event);
  });
  return el;
}

/** The bar shows a spinner instead of the logo while the page is still
 *  looking for rows of ours. */
export function setOnlyOursBusy(el: HTMLElement, busy: boolean): void {
  if (busy) el.setAttribute('aria-busy', 'true');
  else el.removeAttribute('aria-busy');
}

/** What the filter is doing, shown at the end of the results. */
export type OnlyOursStatus =
  /** `hold`: the paging budget is spent while answers are still coming in —
   *  Steam's trigger is held meanwhile. */
  | { kind: 'searching'; hold?: boolean }
  /** `floorRub`: our cheapest lot for the game, when Steam's list holds
   *  rows below it — none of those can ever be ours, and the block offers to
   *  start Steam's list from that price. */
  | { kind: 'paused'; scanned: number; floorRub?: number }
  | { kind: 'none'; floorRub?: number }
  /** Some rows never got an answer (the backend kept failing): offer to ask again. */
  | { kind: 'failed' };

export function buildOnlyOursStatus(): HTMLElement {
  const el = document.createElement('div');
  el.id = STATUS_ID;
  el.className = STATUS_CLS;
  el.setAttribute('aria-live', 'polite');
  return el;
}

/** Re-renders only when the state changed, so a pass that finds nothing new
 *  does not churn the DOM (and our own MutationObserver). */
export function renderOnlyOursStatus(
  el: HTMLElement,
  status: OnlyOursStatus,
  onMore: () => void,
  onFloor: () => void = () => {},
  onRetry: () => void = () => {},
): void {
  const hold = status.kind === 'searching' && status.hold === true;
  const floor = status.kind === 'searching' || status.kind === 'failed' ? undefined : status.floorRub;
  const key = status.kind === 'paused'
    ? `paused:${status.scanned}:${floor ?? ''}`
    : `${status.kind}:${hold}:${floor ?? ''}`;
  if (el.getAttribute('data-key') === key) return;
  el.setAttribute('data-key', key);
  el.setAttribute('data-kind', status.kind);
  if (hold) el.setAttribute('data-hold', '');
  else el.removeAttribute('data-hold');
  el.replaceChildren();
  const text = document.createElement('span');
  if (status.kind === 'searching') {
    const spinner = document.createElement('span');
    spinner.className = `${STATUS_CLS}__spinner`;
    spinner.setAttribute('aria-hidden', 'true');
    text.textContent = LL.skins.only_ours_searching();
    el.append(spinner, text);
    return;
  }
  const actions = document.createElement('div');
  actions.className = `${STATUS_CLS}__actions`;
  if (status.kind === 'failed') {
    text.textContent = LL.skins.only_ours_failed();
    actions.append(statusButton(LL.skins.only_ours_retry(), false, onRetry));
    el.append(text, actions);
    return;
  }
  text.textContent = status.kind === 'none'
    ? LL.skins.only_ours_none()
    : LL.skins.only_ours_paused({ count: status.scanned });
  el.append(text);
  if (floor !== undefined) {
    const hint = document.createElement('span');
    hint.textContent = LL.skins.only_ours_floor({ price: formatRub(floor) });
    el.append(hint);
    actions.append(statusButton(LL.skins.only_ours_floor_button({ price: formatRub(floor) }), false, onFloor));
  }
  if (status.kind === 'paused') {
    // Next to the price floor, paging on is the lesser option.
    actions.append(statusButton(LL.skins.only_ours_more(), floor !== undefined, onMore));
  }
  if (actions.childElementCount > 0) el.append(actions);
}

function statusButton(label: string, secondary: boolean, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `${STATUS_CLS}__more${secondary ? ` ${STATUS_CLS}__more--secondary` : ''}`;
  button.textContent = label;
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    onClick();
  });
  return button;
}
