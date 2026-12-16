// Steam's market pages are server-rendered React, hydrated over the whole
// document. A node we add inside server markup before React has claimed it
// is a hydration mismatch (React error #418): React then throws the server
// markup away and renders the page again from scratch — our nodes vanish and
// come back (a visible blink), and the page does all its work twice. So
// nothing is inserted into Steam's markup until React owns the element we
// insert into. React claims nodes in document order and tags each with a
// `__reactFiber$<id>` property, so a claimed element (or a later one in
// document order) is safe to touch.
//
// Markup React renders on the client (after an in-app navigation) is tagged
// the moment it appears, so the wait only ever applies to a hard load. A page
// without Steam's SSR state (and a DOM-less test) is never waited for.

const FIBER_PREFIX = '__reactFiber$';
const SSR_SCRIPT_ID = 'valve-ssr-data';
const POLL_MS = 30;
export const HYDRATION_TIMEOUT_MS = 5000;

export function isHydrated(el: Element): boolean {
  for (const key of Object.keys(el)) {
    if (key.startsWith(FIBER_PREFIX)) return true;
  }
  return false;
}

/** The document came with server-rendered React markup. */
export function isServerRendered(): boolean {
  try {
    const win = globalThis as unknown as { SSR?: unknown };
    return win.SSR !== undefined || document.getElementById(SSR_SCRIPT_ID) !== null;
  } catch {
    return false;
  }
}

/** Safe to insert into `el` now. */
export function canTouch(el: Element): boolean {
  return !isServerRendered() || isHydrated(el);
}

/** Resolves once React owns `el` (or it left the DOM, the signal aborted, or
 *  the timeout passed — a page whose React never shows up is decorated
 *  anyway rather than never). */
export async function waitForHydration(
  el: Element,
  signal: AbortSignal,
  timeoutMs = HYDRATION_TIMEOUT_MS,
): Promise<void> {
  if (canTouch(el)) return;
  const deadline = Date.now() + timeoutMs;
  while (!signal.aborted && el.isConnected && !isHydrated(el) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
