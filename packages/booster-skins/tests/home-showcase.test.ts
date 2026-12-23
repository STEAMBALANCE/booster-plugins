// «SteamBooster skins» block on the market home: a clone of Steam's own game
// section (captured live 2026-12-15, tests/fixtures/market-home-section.html)
// filled with our items.
import { beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Window } from 'happy-dom';
import type { PageContext } from '@steambalance/booster-framework/api-types';
import {
  findGameSection, mountHomeShowcase, SHOWCASE_ATTR, SHOWCASE_ID, type ShowcaseView,
} from '../src/pages/home-showcase';
import type { ShowcaseItem } from '../src/lib/showcase';
import { buildSkinsBadge } from '../src/components/skins-badge';
import { LL } from '../src/i18n';
import { formatRub } from '../src/lib/format';

const HOME_URL = 'https://steamcommunity.com/market/';
const CS2_ALL = 'https://steamcommunity.com/market/search?appid=730';
const DOTA_ALL = 'https://steamcommunity.com/market/search?appid=570';
const BOTH: ShowcaseView['apps'] = [730, 570];
const FIXTURE = readFileSync(join(import.meta.dir, 'fixtures', 'market-home-section.html'), 'utf8');

function installDom(html: string): void {
  const w = new Window({ url: HOME_URL });
  (w as unknown as { SyntaxError: typeof SyntaxError }).SyntaxError = SyntaxError;
  Object.assign(globalThis, {
    window: w, document: w.document, MutationObserver: w.MutationObserver,
    HTMLElement: w.HTMLElement, Event: w.Event, MouseEvent: w.MouseEvent,
  });
  document.body.innerHTML = html;
}

function makePage(): { page: PageContext; abort(): void } {
  const ac = new AbortController();
  return { page: { url: new URL(HOME_URL), signal: ac.signal } as PageContext, abort: () => ac.abort() };
}

function makeWatcher(): { watch: (cb: () => void) => () => void; trigger(): void } {
  let cb: (() => void) | null = null;
  return {
    watch(next) { cb = next; return () => { cb = null; }; },
    trigger() { cb?.(); },
  };
}

function item(i: number): ShowcaseItem {
  const appid = i % 2 === 0 ? 730 : 570;
  return {
    appid, hashName: `item ${i}`, bucketGroupId: appid === 730 ? `G${i}` : null,
    marketName: `Market ${i}`, type: `Type ${i}`, nameColor: 'eb4b4b', iconUrl: `icon${i}`,
    appName: appid === 730 ? 'Counter-Strike 2' : 'Dota 2', appIcon: `https://x.test/app${appid}.jpg`,
    href: `https://steamcommunity.com/market/listings/${appid}/item${i}`,
    image: `https://community.steamstatic.com/economy/image/icon${i}`,
    minPriceRub: 100 + i, count: i + 1,
    steamCount: 1000 * (i + 1) + 234, steamPrice: `${50 + i},50 ₽`,
  };
}

const items = (n: number): ShowcaseItem[] => Array.from({ length: n }, (_, i) => item(i));
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const block = (): HTMLElement | null => document.getElementById(SHOWCASE_ID);
/** Steam's CS2 section (the fixture's first game section, never our block). */
const cs2Section = (): HTMLElement =>
  [...document.querySelector('.market-home')!.children].find((el) =>
    !el.hasAttribute(SHOWCASE_ATTR) && el.querySelector('a[href$="/market/search?appid=730"]')) as HTMLElement;
const blockCards = (): HTMLAnchorElement[] =>
  [...block()!.querySelectorAll<HTMLAnchorElement>('a[href*="/market/listings/"]')];
const buttons = (): HTMLButtonElement[] => [...block()!.querySelectorAll<HTMLButtonElement>('button')];
const headerLinks = (): HTMLAnchorElement[] =>
  [...block()!.querySelectorAll<HTMLAnchorElement>('a[href*="/market/search?appid="]')];

/** Spans of a card that sit in no other span of it. */
function topSpans(card: Element): HTMLElement[] {
  return [...card.querySelectorAll<HTMLElement>('span')].filter((s) => !s.parentElement?.closest('span'));
}

const steamCards = (section: Element): HTMLElement[] =>
  [...section.querySelectorAll<HTMLElement>('a[href*="/market/listings/"]')];

/** What the search page (it runs on the market home too) puts on a Steam
 *  card while it loads our price, then once it has it: a pill in Steam's
 *  price bar, right after the price (pages/search.ts placeInRow). */
function decorateLikeSearch(card: Element, pill: HTMLElement): void {
  topSpans(card)[4]!.parentElement!.appendChild(pill);
}

async function mounted(
  view: Promise<ShowcaseView | null>, storage?: Pick<Storage, 'setItem'>, lingerMs = 0,
) {
  view.catch(() => {});
  const watcher = makeWatcher();
  const page = makePage();
  const cleanup = await mountHomeShowcase(page.page, {
    load: () => view, watchDom: watcher.watch, storage, lingerMs,
  });
  await flush();
  /** Teardown, past the (zero by default) linger time. */
  const dispose = async (): Promise<void> => {
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 10));
  };
  return { cleanup, dispose, watcher, page };
}

/** What Steam's router does on a click: the URL first, the page later. */
const goTo = (url: string): void => window.history.pushState({}, '', url);

beforeEach(() => installDom(FIXTURE));

describe('findGameSection', () => {
  test('returns the outermost single-game section', () => {
    const section = findGameSection()!;
    expect(section).toBe(cs2Section());
    expect(section.querySelectorAll('a[href*="/market/listings/"]').length).toBeGreaterThan(0);
    expect(section.querySelectorAll('button')).toHaveLength(2);
    const apps = new Set([...section.querySelectorAll('a[href*="/market/search?appid="]')]
      .map((a) => new URL(a.getAttribute('href')!).searchParams.get('appid')));
    expect([...apps]).toEqual(['730']);
  });

  test('ignores our own block', () => {
    const ours = document.createElement('div');
    ours.setAttribute(SHOWCASE_ATTR, '');
    ours.append(cs2Section().cloneNode(true));
    document.querySelector('.market-home')!.prepend(ours);
    expect(findGameSection()).toBe(cs2Section());
  });

  test("sees through our own pills on Steam's cards", () => {
    for (const card of steamCards(cs2Section())) decorateLikeSearch(card, buildSkinsBadge({ priceRub: 1, count: 1 }));
    expect(findGameSection()).toBe(cs2Section());
  });

  test('none without a game section', () => {
    document.body.innerHTML = '<div><a href="https://steamcommunity.com/market/search?appid=730">x</a></div>';
    expect(findGameSection()).toBeNull();
  });
});

describe('mountHomeShowcase', () => {
  test('skeleton first, right before the first game section', async () => {
    await mounted(new Promise(() => {}));
    const el = block()!;
    expect(el).not.toBeNull();
    expect(el.nextElementSibling).toBe(cs2Section());
    expect(el.getAttribute('aria-busy')).toBe('true');
    expect(el.querySelectorAll('.booster-skins-showcase-skeleton')).toHaveLength(4);
    expect(blockCards()).toHaveLength(0);
    expect(headerLinks().map((a) => a.href)).toEqual([CS2_ALL, DOTA_ALL]);
  });

  test('first, even while the search page puts its badge on the section (none of it cloned)', async () => {
    for (const card of steamCards(cs2Section())) {
      decorateLikeSearch(card, buildSkinsBadge({ priceRub: 1, count: 1 }));
    }
    await mounted(Promise.resolve({ items: items(8), apps: BOTH }));
    expect(block()!.nextElementSibling).toBe(cs2Section());
    expect(blockCards()).toHaveLength(4);
    for (const card of blockCards()) {
      expect(card.querySelectorAll('.booster-skins-badge')).toHaveLength(1);
    }
  });

  test('moves up to the first game section once that one is recognisable again', async () => {
    // Steam briefly renders the CS2 card in another shape (a span of its own).
    const extra = document.createElement('span');
    decorateLikeSearch(steamCards(cs2Section())[0]!, extra);
    const { watcher } = await mounted(Promise.resolve({ items: items(8), apps: BOTH }));
    expect(block()!.nextElementSibling).not.toBe(cs2Section());
    expect(blockCards()).toHaveLength(4);

    extra.remove();
    watcher.trigger();
    expect(block()!.nextElementSibling).toBe(cs2Section());
    expect(document.querySelectorAll(`#${SHOWCASE_ID}`)).toHaveLength(1);
    expect(blockCards()).toHaveLength(4);
  });

  test("renders the first 4 cards: Steam's look and numbers, our price badge on the right", async () => {
    const list = items(12);
    await mounted(Promise.resolve({ items: list, apps: BOTH }));
    expect(block()!.hasAttribute('aria-busy')).toBe(false);
    expect(block()!.querySelectorAll('.booster-skins-showcase-skeleton')).toHaveLength(0);
    const cards = blockCards();
    expect(cards.map((c) => c.getAttribute('href'))).toEqual(list.slice(0, 4).map((i) => i.href));
    const card = cards[0]!;
    const first = list[0]!;
    expect(card.querySelector<HTMLElement>('[style*="--item-color"]')!.style.getPropertyValue('--item-color'))
      .toBe('#eb4b4b');
    // Steam's own texts around Steam's numbers, as on Steam's cards (the
    // fixture's template is Russian: «В продаже: <span>N</span> шт.», «От …»).
    const spans = topSpans(card).filter((s) => !s.closest('.booster-skins-badge'));
    expect(spans.map((s) => s.textContent)).toEqual([
      first.type, first.marketName, first.appName, 'В продаже: 1,234 шт.', 'От 50,50 ₽',
    ]);
    // Our price: the search page's badge, in Steam's price bar after its price.
    const badge = card.querySelector<HTMLElement>('.booster-skins-badge')!;
    expect(badge).not.toBeNull();
    expect(badge.querySelector('.booster-skins-badge__text')!.textContent).toBe(LL.skins.badge_text({ price: formatRub(first.minPriceRub) }));
    expect(badge.previousElementSibling).toBe(spans[4]!);
    expect(card.querySelectorAll('.booster-skins-badge')).toHaveLength(1);
    expect(document.getElementById('booster-skins-badge-style')).not.toBeNull();
    expect(card.querySelector<HTMLElement>('[style*="--bg-image"]')!.style.getPropertyValue('--bg-image'))
      .toContain(first.image);
    expect(card.querySelector('img')!.getAttribute('src')).toBe(first.appIcon!);
  });

  test("a row without Steam's numbers keeps no stale template number", async () => {
    const list = items(4).map((i) => ({ ...i, steamCount: null, steamPrice: null }));
    await mounted(Promise.resolve({ items: list, apps: BOTH }));
    const spans = topSpans(blockCards()[0]!).filter((s) => !s.closest('.booster-skins-badge'));
    expect(spans.slice(3).map((s) => s.textContent)).toEqual(['', '']);
    expect(blockCards()[0]!.querySelector('.booster-skins-badge')).not.toBeNull();
  });

  test('the header is ours: plain texts, a link per game at the end', async () => {
    await mounted(Promise.resolve({ items: items(8), apps: BOTH }));
    const el = block()!;
    expect(el.querySelector('img[src*="page_bg_raw"]')).toBeNull();
    expect(el.querySelector('img[src*="library_600x900"]')).toBeNull();
    const title = [...el.querySelectorAll('*')]
      .find((e) => e.textContent === LL.skins.showcase_title())!;
    expect(title).toBeDefined();
    expect(title.closest('a')).toBeNull();
    expect(title.parentElement!.querySelector('svg')).not.toBeNull();
    expect(title.parentElement!.querySelector('img')).toBeNull();
    const links = headerLinks();
    expect(links.map((a) => a.textContent)).toEqual([LL.skins.showcase_game_730(), LL.skins.showcase_game_570()]);
    expect(links.map((a) => a.getAttribute('href'))).toEqual([CS2_ALL, DOTA_ALL]);
    const label = links[0]!.parentElement!;
    expect(label.closest('a')).toBeNull();
    expect(label.textContent).toBe(
      `${LL.skins.showcase_all()} ${LL.skins.showcase_game_730()} | ${LL.skins.showcase_game_570()}`,
    );
  });

  test('only the games on sale get a link', async () => {
    await mounted(Promise.resolve({ items: items(8), apps: [570] }));
    const links = headerLinks();
    expect(links.map((a) => a.getAttribute('href'))).toEqual([DOTA_ALL]);
    expect(links[0]!.parentElement!.textContent).toBe(`${LL.skins.showcase_all()} ${LL.skins.showcase_game_570()}`);
  });

  test('carries the SteamBooster accent: our gradient glow and framed cards', async () => {
    await mounted(Promise.resolve({ items: items(8), apps: BOTH }));
    // Steam's game glow (its capsule art, blurred) keeps its place and look,
    // painted with our gradient instead of the game's art.
    const steamGlow = cs2Section().querySelector('img[src*="library_600x900"]')!;
    const glow = block()!.querySelector<HTMLElement>('.booster-skins-showcase-glow')!;
    expect(glow).not.toBeNull();
    expect(glow.tagName).toBe('DIV');
    expect(glow.className).toContain(steamGlow.className);
    expect(block()!.querySelectorAll('.booster-skins-showcase-glow')).toHaveLength(1);
    // No frame around the whole block any more.
    expect(block()!.querySelector('.booster-skins-showcase-frame')).toBeNull();
    for (const card of blockCards()) {
      expect(card.firstElementChild!.classList.contains('booster-skins-showcase-card')).toBe(true);
    }
    const css = document.getElementById('booster-skins-showcase-style')!.textContent!;
    expect(css).toMatch(/\.booster-skins-showcase-glow \{[^}]*linear-gradient\([^)]*#664cfe[^)]*#34a37b/);
    expect(css).not.toContain('.booster-skins-showcase-frame');
    expect(css).toContain('.booster-skins-showcase-card');
  });

  test('pager pages by 4 and disables its ends', async () => {
    const list = items(12);
    await mounted(Promise.resolve({ items: list, apps: BOTH }));
    const [prev, next] = buttons();
    expect(prev!.disabled).toBe(true);
    expect(next!.disabled).toBe(false);
    next!.click();
    expect(blockCards().map((c) => c.getAttribute('href'))).toEqual(list.slice(4, 8).map((i) => i.href));
    expect(prev!.disabled).toBe(false);
    next!.click();
    expect(blockCards().map((c) => c.getAttribute('href'))).toEqual(list.slice(8, 12).map((i) => i.href));
    expect(next!.disabled).toBe(true);
    prev!.click();
    expect(blockCards()[0]!.getAttribute('href')).toBe(list[4]!.href);
  });

  test('6 items make 2 pages', async () => {
    await mounted(Promise.resolve({ items: items(6), apps: BOTH }));
    const [, next] = buttons();
    next!.click();
    expect(blockCards()).toHaveLength(2);
    expect(next!.disabled).toBe(true);
  });

  test('fewer than 4, unavailable or a failed load → no block', async () => {
    await mounted(Promise.resolve({ items: items(3), apps: BOTH }));
    expect(block()).toBeNull();
    installDom(FIXTURE);
    await mounted(Promise.resolve(null));
    expect(block()).toBeNull();
    installDom(FIXTURE);
    await mounted(Promise.reject(new Error('boom')));
    expect(block()).toBeNull();
  });

  test('a game link turns the search filter on and still navigates', async () => {
    const writes: Array<[string, string]> = [];
    await mounted(Promise.resolve({ items: items(8), apps: BOTH }), {
      setItem: (k, v) => { writes.push([k, v]); },
    });
    for (const link of headerLinks()) {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(writes).toEqual([['sb-skins-only-ours', '1'], ['sb-skins-only-ours', '1']]);
  });

  test('no usable template → nothing, no throw', async () => {
    document.body.innerHTML = '<div><p>nothing here</p></div>';
    await mounted(Promise.resolve({ items: items(8), apps: BOTH }));
    expect(block()).toBeNull();

    installDom(FIXTURE);
    // A card of another shape (one text span too many) is not a template.
    for (const card of document.querySelectorAll('a[href*="/market/listings/"] > div')) {
      card.append(document.createElement('span'));
    }
    await mounted(Promise.resolve({ items: items(8), apps: BOTH }));
    expect(block()).toBeNull();
  });

  test('loads only once a game section is there', async () => {
    document.body.innerHTML = '<div class="market-home"></div>';
    let loads = 0;
    const watcher = makeWatcher();
    await mountHomeShowcase(makePage().page, {
      load: async () => { loads += 1; return { items: items(8), apps: BOTH }; },
      watchDom: watcher.watch,
    });
    await flush();
    expect(loads).toBe(0);
    document.querySelector('.market-home')!.innerHTML = FIXTURE;
    watcher.trigger();
    watcher.trigger();
    await flush();
    expect(loads).toBe(1);
    expect(blockCards()).toHaveLength(4);
  });

  test('re-inserted after React drops it, on the same page', async () => {
    const list = items(12);
    const { watcher } = await mounted(Promise.resolve({ items: list, apps: BOTH }));
    buttons()[1]!.click();
    block()!.remove();
    watcher.trigger();
    expect(document.querySelectorAll(`#${SHOWCASE_ID}`)).toHaveLength(1);
    expect(block()!.nextElementSibling).toBe(cs2Section());
    expect(blockCards()[0]!.getAttribute('href')).toBe(list[4]!.href);
    watcher.trigger();
    expect(document.querySelectorAll(`#${SHOWCASE_ID}`)).toHaveLength(1);
  });

  test('each of our cards carries the SBP logo, taken back with the block', async () => {
    const { dispose } = await mounted(Promise.resolve({ items: items(8), apps: BOTH }));
    for (const card of blockCards()) {
      expect(card.querySelectorAll('.booster-skins-sbp')).toHaveLength(1);
    }
    expect(document.getElementById('booster-skins-sbp-style')).not.toBeNull();
    await dispose();
    expect(document.querySelector('.booster-skins-sbp')).toBeNull();
    expect(document.getElementById('booster-skins-sbp-style')).toBeNull();
  });

  // Steam changes the URL on the click and shows the old page until the next
  // one has loaded: the block must not vanish (and the page jump) before it.
  test('teardown keeps the block until Steam drops its game section', async () => {
    const { dispose } = await mounted(Promise.resolve({ items: items(8), apps: BOTH }), undefined, 5000);
    goTo(CS2_ALL);
    await dispose();
    expect(blockCards()).toHaveLength(4);
    expect(document.getElementById('booster-skins-showcase-style')).not.toBeNull();

    cs2Section().remove();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(block()).toBeNull();
    expect(document.getElementById('booster-skins-showcase-style')).toBeNull();
    expect(document.getElementById('booster-skins-sbp-style')).toBeNull();
  });

  test('back on the home before Steam swapped the page: one block, the new one', async () => {
    const first = await mounted(Promise.resolve({ items: items(8), apps: BOTH }), undefined, 30);
    goTo(CS2_ALL);
    first.cleanup();
    goTo(HOME_URL);
    const old = block()!;
    const second = await mounted(Promise.resolve({ items: items(8), apps: BOTH }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(document.querySelectorAll(`#${SHOWCASE_ID}`)).toHaveLength(1);
    expect(block()).not.toBe(old);
    expect(document.getElementById('booster-skins-showcase-style')).not.toBeNull();
    await second.dispose();
    expect(block()).toBeNull();
  });

  test('teardown with the home still open (a booster update) removes the block at once', async () => {
    const { cleanup } = await mounted(Promise.resolve({ items: items(8), apps: BOTH }), undefined, 5000);
    cleanup();
    expect(block()).toBeNull();
    expect(document.getElementById('booster-skins-showcase-style')).toBeNull();
  });

  test('a lost style comes back with the next pass', async () => {
    const { watcher } = await mounted(Promise.resolve({ items: items(8), apps: BOTH }));
    document.getElementById('booster-skins-showcase-style')!.remove();
    watcher.trigger();
    expect(document.getElementById('booster-skins-showcase-style')).not.toBeNull();
  });

  test('dispose removes the block and its styles; an aborted page gets nothing', async () => {
    const { dispose } = await mounted(Promise.resolve({ items: items(8), apps: BOTH }));
    expect(document.getElementById('booster-skins-showcase-style')).not.toBeNull();
    await dispose();
    expect(block()).toBeNull();
    expect(document.getElementById('booster-skins-showcase-style')).toBeNull();

    installDom(FIXTURE);
    const page = makePage();
    page.abort();
    await mountHomeShowcase(page.page, { load: async () => ({ items: items(8), apps: BOTH }), watchDom: () => () => {} });
    await flush();
    expect(block()).toBeNull();
  });
});
