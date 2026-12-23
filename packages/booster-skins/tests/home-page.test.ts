// strings-allow-cyrillic: file — Steam's RU block heading and our RU pill label.
// «Цена ниже» pills under the CS2 and Dota 2 tiles of the market home's
// "filter by game" block.
import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { PageContext } from '@steambalance/booster-framework/api-types';
import { findGameTiles, mountHomePills } from '../src/pages/home';

const HOME_URL = 'https://steamcommunity.com/market/';

const tile = (appid: number, name: string): string =>
  `<a href="https://steamcommunity.com/market/search?appid=${appid}" class="tile"><div><img alt="${name}" src="https://x.test/${appid}.jpg"></div></a>`;

// Captured shape (2026-12): a flex row of game tiles, each an <a> to the
// app's search with the library capsule inside; other links to a search
// (with more params, or without an image) are not tiles.
const HOME_HTML = `
  <div class="games"><span>Фильтровать по игре</span>
    <div class="tiles">${tile(570, 'Dota 2')}${tile(730, 'Counter-Strike 2')}${tile(440, 'Team Fortress 2')}</div>
  </div>
  <a class="more" href="https://steamcommunity.com/market/search?appid=730">Показать все</a>
  <a class="filtered" href="https://steamcommunity.com/market/search?appid=730&q=case"><img alt=""></a>`;

function installDom(html: string): void {
  const w = new Window({ url: HOME_URL });
  (w as unknown as { SyntaxError: typeof SyntaxError }).SyntaxError = SyntaxError;
  Object.assign(globalThis, {
    window: w, document: w.document, MutationObserver: w.MutationObserver,
    HTMLElement: w.HTMLElement, Event: w.Event,
  });
  document.body.innerHTML = html;
}

function makePage(): { page: PageContext; abort(): void } {
  const ac = new AbortController();
  return { page: { url: new URL(HOME_URL), signal: ac.signal } as PageContext, abort: () => ac.abort() };
}

function makeWatcher(): { watch: (cb: () => void) => () => void; trigger(): void; stops(): number } {
  let cb: (() => void) | null = null;
  let stops = 0;
  return {
    watch(next) { cb = next; return () => { cb = null; stops += 1; }; },
    trigger() { cb?.(); },
    stops: () => stops,
  };
}

const tick = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms));
const pills = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.booster-skins-home-pill')];
const tileOf = (appid: number): HTMLElement =>
  document.querySelector<HTMLElement>(`.tiles a[href$="appid=${appid}"]`)!;

/** What Steam's router does on a click: the URL first, the page later. */
const goTo = (url: string): void => window.history.pushState({}, '', url);
const SEARCH_URL = 'https://steamcommunity.com/market/search?appid=730';

beforeEach(() => installDom(HOME_HTML));

describe('mountHomePills', () => {
  test('one pill under the CS2 and the Dota 2 tile, none elsewhere', async () => {
    const cleanup = await mountHomePills(makePage().page, { watchDom: () => () => {} });
    expect(pills()).toHaveLength(2);
    expect(tileOf(730).querySelectorAll('.booster-skins-home-pill')).toHaveLength(1);
    expect(tileOf(570).querySelectorAll('.booster-skins-home-pill')).toHaveLength(1);
    expect(tileOf(440).querySelector('.booster-skins-home-pill')).toBeNull();
    expect(document.querySelector('.more .booster-skins-home-pill')).toBeNull();
    expect(document.querySelector('.filtered .booster-skins-home-pill')).toBeNull();

    const pill = tileOf(730).querySelector<HTMLElement>('.booster-skins-home-pill')!;
    // Inside the tile link: a click on the pill opens the game's items.
    expect(pill.closest('a')).toBe(tileOf(730));
    expect(pill.textContent).toContain('Цена ниже');
    expect(pill.querySelector('svg')).not.toBeNull();
    expect(pill.getAttribute('title')).toBeTruthy();
    expect(document.querySelector('.tiles')!.classList.contains('booster-skins-home-tiles')).toBe(true);
    expect(document.getElementById('booster-skins-home-style')).not.toBeNull();
    cleanup();
  });

  test('re-adds a pill React dropped, never twice', async () => {
    const watcher = makeWatcher();
    const cleanup = await mountHomePills(makePage().page, { watchDom: watcher.watch });
    watcher.trigger();
    expect(pills()).toHaveLength(2);

    // React re-rendered the CS2 tile.
    tileOf(730).outerHTML = tile(730, 'Counter-Strike 2');
    expect(pills()).toHaveLength(1);
    watcher.trigger();
    expect(pills()).toHaveLength(2);
    expect(tileOf(730).querySelectorAll('.booster-skins-home-pill')).toHaveLength(1);
    cleanup();
  });

  test('waits for tiles React renders after the mount', async () => {
    installDom('<div class="games"></div>');
    const watcher = makeWatcher();
    const cleanup = await mountHomePills(makePage().page, { watchDom: watcher.watch });
    expect(pills()).toHaveLength(0);
    document.querySelector('.games')!.innerHTML = `<div class="tiles">${tile(730, 'CS2')}</div>`;
    watcher.trigger();
    expect(pills()).toHaveLength(1);
    cleanup();
  });

  // Steam changes the URL on the click and shows the old page until the next
  // one has loaded: the pills must not blink out before it.
  test('teardown keeps the pills until Steam drops the tiles, then cleans up', async () => {
    const watcher = makeWatcher();
    const cleanup = await mountHomePills(makePage().page, { watchDom: watcher.watch });
    goTo(SEARCH_URL);
    cleanup();
    cleanup();
    expect(watcher.stops()).toBe(1);
    await tick();
    expect(pills()).toHaveLength(2);
    expect(document.getElementById('booster-skins-home-style')).not.toBeNull();

    document.querySelector('.games')!.remove();
    await tick();
    expect(document.getElementById('booster-skins-home-style')).toBeNull();
  });

  test('back on the home before Steam swapped the page: the new mount owns the pills', async () => {
    const first = await mountHomePills(makePage().page, { watchDom: () => () => {}, lingerMs: 20 });
    goTo(SEARCH_URL);
    first();
    goTo(HOME_URL);
    const second = await mountHomePills(makePage().page, { watchDom: () => () => {}, lingerMs: 0 });
    await tick(50);
    expect(pills()).toHaveLength(2);
    expect(document.getElementById('booster-skins-home-style')).not.toBeNull();
    second();
    await tick();
    expect(pills()).toHaveLength(0);
  });

  test('teardown with the home still open (a booster update) cleans up at once', async () => {
    const cleanup = await mountHomePills(makePage().page, { watchDom: () => () => {} });
    cleanup();
    expect(pills()).toHaveLength(0);
    expect(document.getElementById('booster-skins-home-style')).toBeNull();
  });

  test('tiles that outlive the linger time lose the pills, the row class and the style', async () => {
    const watcher = makeWatcher();
    const cleanup = await mountHomePills(makePage().page, { watchDom: watcher.watch, lingerMs: 0 });
    goTo(SEARCH_URL);
    cleanup();
    await tick();
    expect(tileOf(730).isConnected).toBe(true);
    expect(pills()).toHaveLength(0);
    expect(document.querySelector('.booster-skins-home-tiles')).toBeNull();
    expect(document.querySelector('.booster-skins-home-tile')).toBeNull();
    expect(document.getElementById('booster-skins-home-style')).toBeNull();
    expect(watcher.stops()).toBe(1);
  });

  test('tiles React never claims get their pills once the hydration wait gave up', async () => {
    installDom(`<script id="valve-ssr-data"></script>${HOME_HTML}`);
    const watcher = makeWatcher();
    const cleanup = await mountHomePills(makePage().page, { watchDom: watcher.watch, hydrationTimeoutMs: 20 });
    expect(pills()).toHaveLength(2);
    cleanup();
  });

  test('a tile whose class React rewrote gets its layout class back', async () => {
    const watcher = makeWatcher();
    const cleanup = await mountHomePills(makePage().page, { watchDom: watcher.watch });
    tileOf(730).className = 'tile';
    watcher.trigger();
    expect(tileOf(730).classList.contains('booster-skins-home-tile')).toBe(true);
    cleanup();
  });
});

describe('mountHomePills: loading state', () => {
  const loading = (): HTMLElement[] =>
    [...document.querySelectorAll<HTMLElement>('.booster-skins-home-pill--loading')];

  test('loading pills at once; the real pill replaces each once the service is confirmed', async () => {
    let resolve!: (ok: boolean) => void;
    const ready = new Promise<boolean>((r) => { resolve = r; });
    const watcher = makeWatcher();
    const cleanup = await mountHomePills(makePage().page, { watchDom: watcher.watch, ready });
    expect(loading()).toHaveLength(2);
    expect(loading()[0]!.getAttribute('aria-busy')).toBe('true');
    expect(loading()[0]!.textContent).not.toContain('Цена ниже');
    // React re-renders meanwhile: still one (loading) pill per tile.
    watcher.trigger();
    expect(pills()).toHaveLength(2);

    resolve(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(loading()).toHaveLength(0);
    expect(pills()).toHaveLength(2);
    expect(pills()[0]!.textContent).toContain('Цена ниже');
    cleanup();
  });

  test('an unavailable service takes the loading pills back and adds none later', async () => {
    const watcher = makeWatcher();
    const cleanup = await mountHomePills(makePage().page, { watchDom: watcher.watch, ready: Promise.resolve(false) });
    await new Promise((r) => setTimeout(r, 0));
    expect(pills()).toHaveLength(0);
    watcher.trigger();
    expect(pills()).toHaveLength(0);
    expect(document.getElementById('booster-skins-home-style')).toBeNull();
    cleanup();
  });

  test('only the games on sale keep a pill', async () => {
    const watcher = makeWatcher();
    const cleanup = await mountHomePills(makePage().page, { watchDom: watcher.watch, ready: Promise.resolve(new Set(['730'])) });
    await new Promise((r) => setTimeout(r, 0));
    expect(loading()).toHaveLength(0);
    expect(pills()).toHaveLength(1);
    expect(pills()[0]!.closest('a')).toBe(tileOf(730));
    watcher.trigger();
    expect(tileOf(570).querySelector('.booster-skins-home-pill')).toBeNull();
    cleanup();
  });
  test('the pill does not swallow clicks: it sits inside the tile link, so a click opens the game', async () => {
    const cleanup = await mountHomePills(makePage().page, { watchDom: () => () => {} });
    const css = document.getElementById('booster-skins-home-style')!.textContent!;
    const pillRule = css.slice(css.indexOf('.booster-skins-home-pill {'));
    expect(pillRule.slice(0, pillRule.indexOf('}'))).not.toContain('pointer-events: none');
    expect(pills()[0]!.closest('a')).toBe(tileOf(570));
    cleanup();
  });
});

describe('findGameTiles', () => {
  test('ignores the SteamBooster showcase block', () => {
    const ours = document.createElement('div');
    ours.setAttribute('data-sb-skins-showcase', '');
    ours.innerHTML = tile(730, 'ours');
    document.body.prepend(ours);
    const tiles = findGameTiles();
    expect(tiles).toHaveLength(2);
    expect(tiles.some((t) => ours.contains(t))).toBe(false);
  });
});
