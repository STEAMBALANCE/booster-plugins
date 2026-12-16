// booster-plugins/packages/booster-checkout/popup-svelte/__tests__/InfoRow.test.ts
//
// Component-level tests for InfoRow: plain value, plus the optional event
// tickets suffix ("+ 10200 <ticket icon>") on the «Получите» row.

import { test, expect, afterEach } from 'bun:test';
import { mount, unmount } from 'svelte';
import { Window } from 'happy-dom';
import InfoRow from '../components/InfoRow.svelte';

const MUTATED_GLOBAL_KEYS = [
  'window', 'document', 'MutationObserver',
  'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle',
  'Element', 'HTMLElement', 'Node', 'Text', 'Comment',
  'DocumentFragment', 'Event', 'CustomEvent', 'MouseEvent',
  'KeyboardEvent', 'InputEvent', 'FocusEvent', 'MessageEvent',
  'HTMLInputElement', 'HTMLButtonElement', 'HTMLDivElement',
  'HTMLImageElement', 'HTMLAnchorElement', 'HTMLSpanElement',
  'HTMLMediaElement',
  'SVGElement', 'SVGSVGElement',
] as const;

interface Mounted {
  instance: ReturnType<typeof mount>;
  win: Window;
  saved: Map<string, unknown>;
}
const live: Mounted[] = [];

function installGlobals(win: Window): Map<string, unknown> {
  const saved = new Map<string, unknown>();
  for (const key of MUTATED_GLOBAL_KEYS) saved.set(key, (globalThis as any)[key]);
  (globalThis as any).window = win;
  (globalThis as any).document = win.document;
  // Patch SyntaxError onto the win instance so happy-dom's CSS selector
  // parser (SelectorParser.js) can use it for error construction.
  (win as unknown as { SyntaxError: typeof SyntaxError }).SyntaxError = SyntaxError;
  (globalThis as any).MutationObserver = (win as any).MutationObserver;
  for (const name of MUTATED_GLOBAL_KEYS) {
    if (name === 'window' || name === 'document' || name === 'MutationObserver'
        || name === 'requestAnimationFrame' || name === 'cancelAnimationFrame'
        || name === 'getComputedStyle') continue;
    const ctor = (win as any)[name];
    if (ctor !== undefined) (globalThis as any)[name] = ctor;
  }
  (globalThis as any).requestAnimationFrame =
    (win as any).requestAnimationFrame?.bind(win) ?? ((cb: any) => setTimeout(cb, 16));
  (globalThis as any).cancelAnimationFrame =
    (win as any).cancelAnimationFrame?.bind(win) ?? ((id: any) => clearTimeout(id));
  (globalThis as any).getComputedStyle =
    (win as any).getComputedStyle?.bind(win);
  return saved;
}

function restoreGlobals(saved: Map<string, unknown>): void {
  for (const [key, val] of saved) {
    if (val === undefined) delete (globalThis as any)[key];
    else (globalThis as any)[key] = val;
  }
}

function mountBox(props: Record<string, unknown>): Mounted {
  const win = new Window();
  const saved = installGlobals(win);
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  const instance = mount(InfoRow, {
    target: root as unknown as HTMLElement,
    props,
  });
  const m: Mounted = { instance, win, saved };
  live.push(m);
  return m;
}

afterEach(() => {
  while (live.length > 0) {
    const m = live.pop()!;
    try { unmount(m.instance); } catch { /* already torn down */ }
    restoreGlobals(m.saved);
  }
});

const root = (m: Mounted): HTMLElement => m.win.document.body as unknown as HTMLElement;

test('plain row: label + value, no tickets', () => {
  const m = mountBox({ label: 'Логин:', value: 'player' }); // strings-allow-cyrillic
  expect(root(m).querySelector('.value')?.textContent).toBe('player');
  expect(root(m).querySelector('[data-tickets]')).toBeNull();
});

test('tickets > 0: "+ N" in its own green span with the ticket icon', () => {
  const m = mountBox({ label: 'Получите:', value: '100 ₽', tickets: 10200, ticketIcon: '<svg></svg>' }); // strings-allow-cyrillic
  const value = root(m).querySelector('.value')!;
  expect(value.textContent?.replace(/\s+/g, ' ').trim()).toBe('100 ₽ + 10200');
  const t = value.querySelector('[data-tickets]')!;
  expect(t.getAttribute('data-tickets')).toBe('10200');
  expect(t.querySelector('.ticket-icon svg')).not.toBeNull();
});

test('tickets null / 0 → no suffix', () => {
  for (const tickets of [null, 0]) {
    const m = mountBox({ label: 'x', value: '100 ₽', tickets });
    expect(root(m).querySelector('[data-tickets]')).toBeNull();
    expect(root(m).querySelector('.value')?.textContent).toBe('100 ₽');
  }
});
