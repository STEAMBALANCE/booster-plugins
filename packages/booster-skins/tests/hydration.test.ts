import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { canTouch, isHydrated, waitForHydration } from '../src/lib/hydration';

let win: Window;
beforeEach(() => {
  win = new Window({ url: 'https://steamcommunity.com/market/search' });
  Object.assign(globalThis, { window: win, document: win.document, HTMLElement: win.HTMLElement });
});
afterEach(() => {
  delete (globalThis as { SSR?: unknown }).SSR;
});

describe('hydration gate', () => {
  test('a page without Steam SSR state is never waited for', async () => {
    const el = document.createElement('a');
    document.body.appendChild(el);
    expect(canTouch(el)).toBe(true);
    await waitForHydration(el, new AbortController().signal, 10_000);
  });

  test('server-rendered markup is touched only once React tagged it', async () => {
    (globalThis as { SSR?: unknown }).SSR = {};
    const el = document.createElement('a');
    document.body.appendChild(el);
    expect(canTouch(el)).toBe(false);
    let done = false;
    const waiting = waitForHydration(el, new AbortController().signal, 10_000).then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 60));
    expect(done).toBe(false);
    (el as unknown as Record<string, unknown>)['__reactFiber$abc'] = {};
    await waiting;
    expect(isHydrated(el)).toBe(true);
    expect(canTouch(el)).toBe(true);
  });

  test('gives up on timeout, abort, or a detached element', async () => {
    (globalThis as { SSR?: unknown }).SSR = {};
    const el = document.createElement('a');
    document.body.appendChild(el);
    await waitForHydration(el, new AbortController().signal, 40);
    const ac = new AbortController();
    ac.abort();
    await waitForHydration(el, ac.signal, 10_000);
    el.remove();
    await waitForHydration(el, new AbortController().signal, 10_000);
  });
});
