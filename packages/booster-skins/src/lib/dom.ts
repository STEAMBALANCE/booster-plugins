// DOM helpers shared by the page modules.
//
// Copied verbatim from booster-addfunds/src/lib/wait-for-element.ts: every
// plugin ships as a standalone IIFE bundle and cannot import another package's
// internals, so small helpers are duplicated the same way the keys helpers are.
//
// Both helpers resolve (never reject): `null` means "timeout or aborted", which
// every caller treats as "render nothing".

/** Wait for the first element matching `selector` to appear in the DOM. */
export async function waitForElement<T extends HTMLElement>(
  selector: string,
  signal: AbortSignal,
  timeoutMs = 5000,
): Promise<T | null> {
  if (signal.aborted) return null;
  const existing = document.querySelector<T>(selector);
  if (existing) return existing;
  return new Promise<T | null>((resolve) => {
    let done = false;
    const finish = (val: T | null): void => {
      if (done) return;
      done = true;
      observer.disconnect();
      clearTimeout(timer);
      resolve(val);
    };
    const observer = new MutationObserver(() => {
      const el = document.querySelector<T>(selector);
      if (el) finish(el);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    const timer = setTimeout(() => finish(null), timeoutMs);
    signal.addEventListener('abort', () => finish(null), { once: true });
  });
}

/**
 * Keep `nodes` on screen after their owner unmounted, until the host page
 * drops them itself.
 *
 * An SPA route change fires the URL change (and so the page-mod teardown) the
 * moment the link is clicked, while Steam keeps showing the old page until the
 * next one has loaded. Removing our nodes right away makes them blink out
 * before the page actually changes. Instead each node stays where it is: it
 * normally leaves together with Steam's own markup around it. Whatever is still
 * attached after `timeoutMs` (the old markup survived the navigation) is
 * removed then. `onDone` runs exactly once, after the last node is gone.
 *
 * Returns a cancel function that removes the remaining nodes immediately.
 *
 * `removeRest: false` is for nodes that are not ours (Steam rows we only
 * marked): they are never removed, `onDone` alone undoes our marks.
 */
export function lingerUntilDetached(
  nodes: readonly Element[],
  timeoutMs: number,
  onDone: () => void = () => {},
  removeRest = true,
): () => void {
  const alive = nodes.filter((node) => node.isConnected);
  const removeOwned = removeRest;
  let done = false;
  let observer: MutationObserver | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const finish = (removeRest: boolean): void => {
    if (done) return;
    done = true;
    observer?.disconnect();
    if (timer !== null) clearTimeout(timer);
    if (removeRest && removeOwned) for (const node of alive) node.remove();
    onDone();
  };

  if (alive.length === 0) {
    finish(false);
    return () => {};
  }

  observer = new MutationObserver(() => {
    if (alive.every((node) => !node.isConnected)) finish(false);
  });
  observer.observe(document.body ?? document.documentElement, { childList: true, subtree: true });
  timer = setTimeout(() => finish(true), timeoutMs);
  (timer as unknown as { unref?: () => void }).unref?.();
  return () => finish(true);
}

/** Resolve when `predicate()` returns a non-null value (or null on timeout/abort).
 *  Like waitForElement but for matches that can't be expressed as a single
 *  selector — the result need not be an element (e.g. a resolved insert point). */
export async function waitForElementBy<T>(
  predicate: () => T | null,
  signal: AbortSignal,
  timeoutMs = 5000,
): Promise<T | null> {
  if (signal.aborted) return null;
  const existing = predicate();
  if (existing) return existing;
  return new Promise<T | null>((resolve) => {
    let done = false;
    const finish = (val: T | null): void => {
      if (done) return;
      done = true;
      observer.disconnect();
      clearTimeout(timer);
      resolve(val);
    };
    const observer = new MutationObserver(() => { const el = predicate(); if (el) finish(el); });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    const timer = setTimeout(() => finish(null), timeoutMs);
    signal.addEventListener('abort', () => finish(null), { once: true });
  });
}
