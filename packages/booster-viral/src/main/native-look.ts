// Make the event button look like a native supernav tab.
//
// Steam's supernav tabs use hashed CSS-module classes we must not hardcode
// (see booster-framework supernav-selectors.ts), so instead we copy the
// COMPUTED typography/geometry of a sibling tab onto our button inline.
// box-sizing is copied too: the framework pill is border-box, so a copied
// content-box height would otherwise swallow the padding and clip the text.
// Inline beats the framework's (non-!important) pill rules, so the button
// inherits Steam's exact font, size, colour, spacing and vertical rhythm.
//
// Reference tab = a tab-like sibling from the largest same-className group:
// the inactive tabs share one class, while the active tab (extra class) and
// the profile <НИК> tab (bold, extra class) are singletons.

// Box/layout comes from the tab itself; typography from the element that
// actually holds the text — Steam wraps the label in an inner div whose
// colour (rgb(220,222,223)) differs from the tab's own (rgb(172,178,184)).
// `display` is copied so the label sits where native text does (Steam tabs
// are display:block with the text at the top, leaving room below for the
// active underline) instead of the framework's centred inline-flex.
const BOX_PROPS = [
  'display', 'box-sizing', 'height', 'align-self',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'margin-left', 'margin-right',
] as const;
const TEXT_PROPS = [
  'font-family', 'font-size', 'font-weight', 'font-style', 'line-height',
  'letter-spacing', 'text-transform', 'color',
] as const;

function isTabLike(el: Element): boolean {
  return el.childElementCount <= 1 && (el.textContent ?? '').trim().length > 0;
}

export function pickReferenceTab(button: HTMLElement): HTMLElement | null {
  const parent = button.parentElement;
  if (!parent) return null;
  const groups = new Map<string, HTMLElement[]>();
  for (const k of Array.from(parent.children)) {
    if (k === button || !isTabLike(k) || k.hasAttribute('data-booster-supernav-btn')) continue;
    const key = k.className;
    const list = groups.get(key) ?? [];
    list.push(k as HTMLElement);
    groups.set(key, list);
  }
  let best: HTMLElement[] | null = null;
  for (const list of groups.values()) {
    if (!best || list.length > best.length) best = list;
  }
  return best?.[0] ?? null;
}

/** Descend through single-element-child wrappers to the node holding the text. */
export function textHolder(tab: HTMLElement): HTMLElement {
  let n = tab;
  while (n.childElementCount === 1) n = n.firstElementChild as HTMLElement;
  return n;
}

function copyProps(cs: CSSStyleDeclaration, props: readonly string[], to: HTMLElement): void {
  for (const p of props) {
    const v = cs.getPropertyValue(p);
    if (v) to.style.setProperty(p, v);
  }
}

/** Copy the reference tab's computed look onto `button`. False if none found. */
export function applyNativeLook(button: HTMLElement): boolean {
  const ref = pickReferenceTab(button);
  if (!ref) return false;
  copyProps(getComputedStyle(ref), BOX_PROPS, button);
  copyProps(getComputedStyle(textHolder(ref)), TEXT_PROPS, button);
  // Drop the framework's optical nudge for the pill — the copied geometry
  // already sits on the native tabs' line.
  button.style.setProperty('top', '0px');
  return true;
}

/** Poll for the (framework-inserted, reconcile-moved) button and restyle it
 *  whenever it lands in a new parent. Returns a stop function. */
export function watchNativeLook(buttonId: string, intervalMs = 500): () => void {
  let styledParent: Element | null = null;
  const tick = (): void => {
    const el = document.getElementById(buttonId);
    const parent = el?.parentElement ?? null;
    if (!el || !parent || parent === styledParent) return;
    try {
      if (applyNativeLook(el)) styledParent = parent;
    } catch { /* best-effort cosmetic */ }
  };
  tick();
  const id = setInterval(tick, intervalMs);
  return () => clearInterval(id);
}
