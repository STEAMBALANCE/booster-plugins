// strings-allow-cyrillic: file — the row fixtures carry Steam's native RU price
// label («От … ₽»), which is exactly what the page module anchors on.
//
// The search/catalog page may only decorate a row when BOTH the exact
// market_hash_name (from Steam's own SSR query state) and a backend summary
// entry exist for it. Everything else stays untouched: no guessing, no badge,
// no request. Badges live inside Steam's native <a>, so a click follows the
// native link.
//
// Every collaborator is a dep: `onUrlChange` is the installer's
// `ctx.sb.context.onUrlChange` (the injected global `sb` only publishes
// `plugins.register`, so the page must never read it), `watchDom` replaces the
// debounced MutationObserver.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { PageContext } from '@steambalance/booster-framework/api-types';
import type { SsrMapService } from '../src/lib/ssr-map';
import type { AppId, SkinsApi, SummaryEntry } from '../src/lib/types';
import {
  SUMMARY_TTL_MS,
  aggregateSummary, startSearchPage, parseSteamPrice, shouldShowBadge,
} from '../src/pages/search';
import { expandGroupNames } from '../src/lib/variants';
import type { UrlChangeSource } from '../src/pages/search';
import { searchRow } from './fixtures/steam-market';

async function mountSearchPage(...args: Parameters<typeof startSearchPage>) {
  const mount = startSearchPage(...args);
  await mount?.ready;
  return mount?.cleanup;
}

const SEARCH_URL = 'https://steamcommunity.com/market/search?appid=730';
const PAGE_2_URL = 'https://steamcommunity.com/market/search?appid=730&page=2';
const ITEM_URL = 'https://steamcommunity.com/market/listings/730/G1';
const HASH_NAME = 'AK-47 | Nightwish (Factory New)';

const ROWS_HTML = `
  <a href="https://steamcommunity.com/market/listings/730/G1">
    <div>AK-47 | Nightwish</div><span>От 6 800 ₽</span>
  </a>
  <a href="https://steamcommunity.com/market/listings/730/G2"><span>От 100 ₽</span></a>
`;

function installDom(html: string): Window {
  const w = new Window({ url: SEARCH_URL });
  // happy-dom 20 leaves window.SyntaxError unset; the selector parser wants it.
  (w as unknown as { SyntaxError: typeof SyntaxError }).SyntaxError = SyntaxError;
  Object.assign(globalThis, {
    window: w,
    document: w.document,
    MutationObserver: w.MutationObserver,
    HTMLElement: w.HTMLElement,
    Event: w.Event,
  });
  document.body.innerHTML = html;
  return w;
}

interface UrlStub {
  source: UrlChangeSource;
  fire(url: string): void;
  unsubscribes(): number;
  subscribers(): number;
}

/** Stand-in for `ctx.sb.context.onUrlChange`, handed to the page as a dep. */
function makeUrlSource(): UrlStub {
  const subs = new Set<(url: string) => void>();
  let unsubscribes = 0;
  return {
    source(cb: (url: string) => void): () => void {
      subs.add(cb);
      return () => {
        if (subs.delete(cb)) unsubscribes += 1;
      };
    },
    fire(url: string): void {
      for (const cb of [...subs]) cb(url);
    },
    unsubscribes: () => unsubscribes,
    subscribers: () => subs.size,
  };
}

interface SummaryCall {
  appid: AppId;
  names: readonly string[];
  paymentId: string;
}

function makeApi(
  summary: (appid: AppId, names: readonly string[], call: number) => Record<string, SummaryEntry> | null,
): { api: SkinsApi; calls: SummaryCall[] } {
  const calls: SummaryCall[] = [];
  const api = {
    getPaymentId: async () => 'pk-sbp',
    getServiceItems: async () => ({ 730: 12656, 570: 12657 }),
    getSummary: async (
      appid: AppId, names: readonly string[], paymentId: string,
    ): Promise<Record<string, SummaryEntry> | null> => {
      calls.push({ appid, names: [...names], paymentId });
      return summary(appid, names, calls.length);
    },
    getLots: async () => null,
    createOrder: async () => ({ kind: 'transport', message: 'unused' }),
  } as unknown as SkinsApi;
  return { api, calls };
}

interface SsrBehaviour {
  /** The first `ensureLoaded()` rejects. */
  failFirstLoad?: boolean;
  /** The first N loads leave `searchNames()` empty. */
  emptyLoads?: number;
  /** The map stays empty until `refresh()` forces a new read. */
  emptyMapUntilRefresh?: boolean;
}

function makeSsr(names: Map<string, string>, behaviour: SsrBehaviour = {}): {
  ssr: SsrMapService;
  loaded: () => number;
  refreshed: () => number;
  order: string[];
} {
  const order: string[] = [];
  let loaded = 0;
  let okLoads = 0;
  let refreshed = 0;
  const ssr = {
    async ensureLoaded(): Promise<void> {
      loaded += 1;
      order.push('ensureLoaded');
      if (behaviour.failFirstLoad && loaded === 1) throw new Error('ssr load failed');
      okLoads += 1;
    },
    // Empty until a load actually succeeded — mirrors the real service, whose
    // map stays empty while the query state is unreadable. A stale SSR read is
    // represented by keeping it empty until `refresh()` bumps `refreshed`.
    searchNames: () => (okLoads > (behaviour.emptyLoads ?? 0)
      && !(behaviour.emptyMapUntilRefresh && refreshed === 0)
      ? names
      : new Map<string, string>()),
    itemDescription: () => null,
    refresh(): void {
      refreshed += 1;
      order.push('refresh');
    },
  } as unknown as SsrMapService;
  return { ssr, loaded: () => loaded, refreshed: () => refreshed, order };
}

function makePage(url = SEARCH_URL): { page: PageContext; abort(): void } {
  const ac = new AbortController();
  return {
    page: { url: new URL(url), signal: ac.signal } as PageContext,
    abort: () => ac.abort(),
  };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await tick();
  }
}

function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('a[href*="/market/listings/"]')];
}

function rowByBucket(bucket: string): HTMLElement {
  const row = rows().find((el) => (el.getAttribute('href') ?? '').endsWith(`/${bucket}`));
  if (!row) throw new Error(`no row for ${bucket}`);
  return row;
}

function badges(root: ParentNode = document): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('.booster-skins-badge')];
}

/** Manual `watchDom` seam: the test fires the debounced callback itself. */
function makeWatcher(): { watch: (cb: () => void) => () => void; trigger(): void; stops(): number } {
  let cb: (() => void) | null = null;
  let stops = 0;
  return {
    watch(next: () => void): () => void {
      cb = next;
      return () => {
        cb = null;
        stops += 1;
      };
    },
    trigger(): void {
      cb?.();
    },
    stops: () => stops,
  };
}

beforeEach(() => {
  installDom(ROWS_HTML);
});

describe('mountSearchPage', () => {
  test('decorates only rows whose exact hash name resolves', async () => {
    const { ssr, refreshed } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({
      [HASH_NAME]: { minPriceRub: 6800, count: 3 },
    }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: makeUrlSource().source,
    });

    // The row is a bucket group: every version of the finish is asked for.
    expect(calls).toEqual([{ appid: 730, names: expandGroupNames(730, HASH_NAME), paymentId: 'pk-sbp' }]);

    const g1 = rowByBucket('G1');
    const badge = badges(g1)[0];
    expect(badge).toBeDefined();
    expect(badge!.textContent).toContain('6\u00a0800');
    expect(badge!.getAttribute('title')).toContain('3');
    expect(g1.dataset['sbSkinsName']).toBe(HASH_NAME);

    // The unresolved row is left exactly as Steam rendered it.
    expect(badges(rowByBucket('G2'))).toHaveLength(0);
    expect(rowByBucket('G2').dataset['sbSkinsName']).toBeUndefined();
    expect(refreshed()).toBe(0);

    cleanup?.();
  });

  test('rows inside the home showcase get no badge', async () => {
    // Our own block on the market home (pages/home-showcase.ts) re-uses Steam's
    // card markup: its cards already show our price and must not get a badge.
    installDom(
      '<div data-sb-skins-showcase=""><a href="https://steamcommunity.com/market/listings/730/G1">'
      + '<div>AK-47 | Nightwish</div><span>От 6 800 ₽</span></a></div>'
      + ROWS_HTML,
    );
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const cleanup = await mountSearchPage(makePage('https://steamcommunity.com/market/').page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: makeUrlSource().source,
    });
    await waitFor(() => badges().length > 0);
    const ours = document.querySelector('[data-sb-skins-showcase]')!;
    expect(badges(ours)).toHaveLength(0);
    expect(badges().length).toBe(1);
    cleanup?.();
  });

  test("the home showcase's own badges are never pruned or cleared by the search page", async () => {
    // The showcase puts the search badge on its cards itself (pages/home-showcase.ts);
    // those rows carry none of the search page's marks.
    installDom(
      '<div data-sb-skins-showcase=""><a href="https://steamcommunity.com/market/listings/730/G1">'
      + '<div>AK-47 | Nightwish</div><div><span>От 6 900 ₽</span>'
      + '<div class="booster-skins-badge"><span>от 6 800 ₽</span></div></div></a></div>'
      + ROWS_HTML,
    );
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const cleanup = await mountSearchPage(makePage('https://steamcommunity.com/market/').page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: makeUrlSource().source, lingerMs: 0,
    });
    await waitFor(() => badges().length > 1);
    const ours = document.querySelector('[data-sb-skins-showcase]')!;
    expect(badges(ours)).toHaveLength(1);
    cleanup?.();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(badges(ours)).toHaveLength(1);
  });

  test('a search suggestion (role=option, no price) gets no badge', async () => {
    // Steam's search-box dropdown: every suggestion is a listing link wrapping
    // a role=option item, with no price.
    installDom(
      '<div role="listbox"><a href="https://steamcommunity.com/market/listings/730/G1">'
      + '<div role="option"><img alt=""><span>AK-47 | Nightwish</span></div></a></div>'
      + '<a href="https://steamcommunity.com/market/listings/730/G1"><div>AK-47 | Nightwish</div>'
      + '<span>От 9 000 ₽</span></a>',
    );
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: makeUrlSource().source,
    });

    const [suggestion, result] = rows();
    expect(badges(suggestion!)).toHaveLength(0);
    expect(suggestion!.querySelector('.booster-skins-badge-skeleton')).toBeNull();
    expect(badges(result!)).toHaveLength(1);

    cleanup?.();
  });

  test('a row without a visible Steam price gets no badge', async () => {
    installDom(
      '<a href="https://steamcommunity.com/market/listings/730/G1"><div>AK-47 | Nightwish</div></a>',
    );
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: makeUrlSource().source,
    });

    expect(badges()).toHaveLength(0);
    expect(calls).toHaveLength(0);

    cleanup?.();
  });

  test('refreshes once when rows exist but the ssr map is empty', async () => {
    const { ssr, refreshed, loaded } = makeSsr(
      new Map([['G1', HASH_NAME]]),
      { emptyMapUntilRefresh: true },
    );
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: makeUrlSource().source,
    });

    expect(refreshed()).toBe(1);
    expect(loaded()).toBe(2);
    expect(badges(rowByBucket('G1'))).toHaveLength(1);

    cleanup?.();
  });

  test('badge sits inside the native row anchor so a click follows the link', async () => {
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: makeUrlSource().source,
    });

    const row = rowByBucket('G1');
    const badge = badges(row)[0]!;
    expect(badge.closest('a')).toBe(row);
    expect(row.getAttribute('href')).toBe(ITEM_URL);
    expect(badges()).toHaveLength(1);

    cleanup?.();
  });

  test('groups names by appid, one request per app (the client splits long lists)', async () => {
    const many = Array.from({ length: 101 }, (_, i) => `Item ${i} (Factory New)`);
    const html = many
      .map((_, i) => `<a href="https://steamcommunity.com/market/listings/730/G${i}">`
        + `<div>row ${i}</div><span>От 100 ₽</span></a>`)
      .join('')
      + '<a href="https://steamcommunity.com/market/listings/570/D1">'
      + '<div>dota</div><span>От 200 ₽</span></a>';
    installDom(html);

    const names = new Map<string, string>(many.map((name, i) => [`G${i}`, name]));
    names.set('D1', 'Dota item (Factory New)');
    const { ssr } = makeSsr(names);
    const { api, calls } = makeApi((_appid, requested) =>
      Object.fromEntries(requested.map((name) => [name, { minPriceRub: 10, count: 1 }])));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: makeUrlSource().source,
    });

    expect(calls.map((call) => call.appid)).toEqual([730, 570]);
    expect(calls[0]!.names).toHaveLength(101 * 15);
    expect(calls[1]!.names).toEqual(['Dota item (Factory New)']);
    expect(badges()).toHaveLength(102);

    cleanup?.();
  });

  test('ruble price: hides the badge when ours is higher, shows when lower or equal', async () => {
    installDom(
      '<a href="https://steamcommunity.com/market/listings/730/G1"><div><span>От 50,00 ₽</span></div></a>'
      + '<a href="https://steamcommunity.com/market/listings/730/G2"><div><span>От 87,00 ₽</span></div></a>'
      + '<a href="https://steamcommunity.com/market/listings/730/G3"><div><span>От 1 344,00 ₽</span></div></a>',
    );
    const { ssr } = makeSsr(new Map([['G1', 'Cheap on Steam'], ['G2', 'Same price'], ['G3', 'Pricey on Steam']]));
    const { api } = makeApi(() => ({
      'Cheap on Steam': { minPriceRub: 87, count: 1 },
      'Same price': { minPriceRub: 87, count: 1 },
      'Pricey on Steam': { minPriceRub: 1158, count: 1 },
    }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, onUrlChange: makeUrlSource().source,
    });

    expect(badges(rowByBucket('G1'))).toHaveLength(0);
    expect(badges(rowByBucket('G2'))).toHaveLength(1);
    expect(badges(rowByBucket('G3'))).toHaveLength(1);
    // The badge still lands next to Steam's own price.
    expect(badges(rowByBucket('G3'))[0]!.parentElement!.querySelector('span')!.textContent)
      .toContain('1 344,00');

    cleanup?.();
  });

  test('non-ruble price: the badge is always shown, next to Steam\'s price', async () => {
    installDom(
      '<a href="https://steamcommunity.com/market/listings/730/G1"><div>name</div><div><span>От $0.05</span></div></a>'
      + '<a href="https://steamcommunity.com/market/listings/730/G2"><div>name</div><div><span>От 1,23€</span></div></a>',
    );
    const { ssr } = makeSsr(new Map([['G1', 'Dollar item'], ['G2', 'Euro item']]));
    const { api } = makeApi(() => ({
      'Dollar item': { minPriceRub: 5000, count: 1 },
      'Euro item': { minPriceRub: 5000, count: 1 },
    }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, onUrlChange: makeUrlSource().source,
    });

    for (const bucket of ['G1', 'G2']) {
      const [badge] = badges(rowByBucket(bucket));
      expect(badge).toBeDefined();
      expect(badge!.parentElement!.querySelector('span')!.textContent).toMatch(/^От /);
    }

    cleanup?.();
  });

  test('drops a shown badge once Steam re-renders a cheaper ruble price', async () => {
    installDom('<a href="https://steamcommunity.com/market/listings/730/G1"><div><span>От 100 ₽</span></div></a>');
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 87, count: 1 } }));
    const watcher = makeWatcher();

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch, onUrlChange: makeUrlSource().source,
    });
    expect(badges()).toHaveLength(1);

    rowByBucket('G1').querySelector('span')!.textContent = 'От 80 ₽';
    watcher.trigger();
    await waitFor(() => badges().length === 0);
    expect(rowByBucket('G1').hasAttribute('data-sb-skins-name')).toBe(false);

    cleanup?.();
  });

  test('decorates Dota 2 rows that link by URL-encoded hash name (no bucket id)', async () => {
    // Real Steam shape: Dota rows link to /market/listings/570/<encoded name>
    // and the SSR map keys them by the exact decoded hash name.
    const dotaName = 'Taunt: Fiendish Swag!';
    const dotaHref = `https://steamcommunity.com/market/listings/570/${encodeURIComponent(dotaName)}`;
    installDom(`<a href="${dotaHref}"><div>dota</div><span>От 200 ₽</span></a>`
      + '<a href="https://steamcommunity.com/market/listings/570/Unknown%20Item">'
      + '<div>unknown</div><span>От 300 ₽</span></a>'
      + '<a href="https://steamcommunity.com/market/listings/570/%E0%A4%A">'
      + '<div>malformed</div><span>От 400 ₽</span></a>');
    const { ssr } = makeSsr(new Map([[dotaName, dotaName]]));
    const { api, calls } = makeApi((_appid, requested) =>
      Object.fromEntries(requested.map((name) => [name, { minPriceRub: 87, count: 2 }])));

    const cleanup = await mountSearchPage(
      makePage('https://steamcommunity.com/market/search?appid=570').page,
      { api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, onUrlChange: makeUrlSource().source },
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.appid).toBe(570);
    expect(calls[0]!.names).toEqual([dotaName]);
    const decorated = badges();
    expect(decorated).toHaveLength(1);
    expect(decorated[0]!.closest('a')!.getAttribute('href')).toBe(dotaHref);
    expect(decorated[0]!.textContent).toContain('87');

    cleanup?.();
  });

  test('renders no badge when the backend has no lots, and caches that answer', async () => {
    let clock = 0;
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({}));
    const watcher = makeWatcher();

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
      now: () => clock,
      onUrlChange: makeUrlSource().source,
    });

    expect(calls).toHaveLength(1);
    expect(badges()).toHaveLength(0);
    expect(document.getElementById('booster-skins-badge-style')).toBeNull();

    // A successful answer without the name means "no lots" (failures are
    // null): it is cached, so neither a mutation burst nor the end of the
    // request floor re-asks it — only the cache TTL does.
    watcher.trigger();
    await tick();
    clock = 3001;
    watcher.trigger();
    await tick();
    expect(calls).toHaveLength(1);

    clock = SUMMARY_TTL_MS + 1;
    watcher.trigger();
    await waitFor(() => calls.length === 2);
    expect(badges()).toHaveLength(0);

    cleanup?.();
  });

  test('retries a summary batch that failed and decorates once it succeeds', async () => {
    let clock = 0;
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi((_appid, _names, call) => {
      if (call === 1) throw new Error('boom');
      return { [HASH_NAME]: { minPriceRub: 6800, count: 3 } };
    });
    const watcher = makeWatcher();

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
      now: () => clock,
      onUrlChange: makeUrlSource().source,
    });

    expect(calls).toHaveLength(1);
    expect(badges()).toHaveLength(0);

    clock = 3001;
    watcher.trigger();
    await waitFor(() => badges().length === 1);

    expect(calls).toHaveLength(2);
    expect(badges(rowByBucket('G1'))).toHaveLength(1);

    cleanup?.();
  });

  test('re-decorates new rows from the DOM watcher without re-requesting known names', async () => {
    let clock = 0;
    const names = new Map([['G1', HASH_NAME], ['G3', 'AWP | Asiimov (Field-Tested)']]);
    const { ssr } = makeSsr(names);
    const { api, calls } = makeApi((_appid, requested) => Object.fromEntries(
      requested.map((name) => [name, { minPriceRub: 42, count: 7 }]),
    ));
    const watcher = makeWatcher();

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
      now: () => clock,
      onUrlChange: makeUrlSource().source,
    });
    expect(calls).toHaveLength(1);

    // React re-render: a new row appears, the old one keeps its badge.
    const added = document.createElement('a');
    added.setAttribute('href', 'https://steamcommunity.com/market/listings/730/G3');
    added.innerHTML = '<div>AWP | Asiimov</div><span>От 500 ₽</span>';
    document.body.appendChild(added);

    clock = 3001;
    watcher.trigger();
    await waitFor(() => badges(rowByBucket('G3')).length === 1);

    expect(calls).toHaveLength(2);
    expect(calls[1]!.names).toEqual(expandGroupNames(730, 'AWP | Asiimov (Field-Tested)'));
    expect(badges()).toHaveLength(2);

    // Another watcher tick must not re-request anything nor duplicate badges.
    watcher.trigger();
    await tick();
    watcher.trigger();
    await tick();
    expect(calls).toHaveLength(2);
    expect(badges()).toHaveLength(2);

    cleanup?.();
  });

  test('a new name is requested at once, even right after another request', async () => {
    let clock = 0;
    const names = new Map([
      ['G1', HASH_NAME],
      ['G2', 'AWP | Asiimov (Field-Tested)'],
      ['G3', HASH_NAME],
      ['G4', 'M4A4 | Howl (Field-Tested)'],
    ]);
    const { ssr } = makeSsr(names);
    const { api, calls } = makeApi((_appid, requested) => Object.fromEntries(
      requested
        .filter((name) => name === HASH_NAME)
        .map((name) => [name, { minPriceRub: 42, count: 7 }]),
    ));
    const watcher = makeWatcher();

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
      now: () => clock,
      onUrlChange: makeUrlSource().source,
    });
    expect(calls).toHaveLength(1);

    const added = document.createElement('a');
    added.setAttribute('href', 'https://steamcommunity.com/market/listings/730/G3');
    added.innerHTML = '<div>AK-47 | Nightwish</div><span>От 500 ₽</span>';
    document.body.appendChild(added);

    const howl = document.createElement('a');
    howl.setAttribute('href', 'https://steamcommunity.com/market/listings/730/G4');
    howl.innerHTML = '<div>M4A4 | Howl</div><span>От 500 ₽</span>';
    document.body.appendChild(howl);

    clock = 1000;
    watcher.trigger();
    await waitFor(() => calls.length === 2);
    // Only the never-asked G4 group goes out; the cached G3 badge appears.
    expect(calls[1]!.names).toEqual(expandGroupNames(730, 'M4A4 | Howl (Field-Tested)'));
    await waitFor(() => badges(rowByBucket('G3')).length === 1);

    cleanup?.();
  });

  test('rows React swaps in right after a url change are fetched at once', async () => {
    // Client-side navigation (market home → search): the run asks for the
    // old rows still on screen, then React swaps in the new rows.
    let clock = 0;
    const urls = makeUrlSource();
    const howl = 'M4A4 | Howl (Field-Tested)';
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME], ['G4', howl]]));
    const { api, calls } = makeApi((_appid, requested) => Object.fromEntries(
      requested
        .filter((name) => name === howl)
        .map((name) => [name, { minPriceRub: 42, count: 7 }]),
    ));
    const watcher = makeWatcher();
    const timers: { cb: () => void; ms: number }[] = [];

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
      now: () => clock,
      onUrlChange: urls.source,
      schedule: (cb, ms) => {
        const timer = { cb, ms };
        timers.push(timer);
        return () => { timers.splice(timers.indexOf(timer), 1); };
      },
    });
    expect(calls).toHaveLength(1);

    urls.fire(PAGE_2_URL);
    await tick();
    // The old rows were answered already: nothing to ask again.
    expect(calls).toHaveLength(1);

    clock = 1000;
    document.body.innerHTML =
      '<a href="https://steamcommunity.com/market/listings/730/G4"><div>M4A4 | Howl</div><span>От 500 ₽</span></a>';
    watcher.trigger();
    await waitFor(() => badges(rowByBucket('G4')).length === 1);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.names).toEqual(expandGroupNames(730, howl));
    expect(timers).toHaveLength(0);

    cleanup?.();
  });

  test('a failed name waits for the floor, then retries once by itself', async () => {
    let clock = 0;
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi((_appid, _names, call) => {
      if (call <= 2) throw new Error('boom');
      return { [HASH_NAME]: { minPriceRub: 6800, count: 3 } };
    });
    const watcher = makeWatcher();
    const timers: { cb: () => void; ms: number }[] = [];

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
      now: () => clock,
      onUrlChange: makeUrlSource().source,
      schedule: (cb, ms) => {
        const timer = { cb, ms };
        timers.push(timer);
        return () => { timers.splice(timers.indexOf(timer), 1); };
      },
    });
    expect(calls).toHaveLength(1);
    // The failed request keeps its loading pill (a retry is coming, so it
    // must not blink off and on) and queues one retry for the end of the floor.
    expect(document.querySelector('.booster-skins-badge-skeleton')).not.toBeNull();
    expect(timers).toHaveLength(1);
    expect(timers[0]!.ms).toBe(3000);

    // A mutation inside the floor neither re-requests nor queues another.
    clock = 1000;
    watcher.trigger();
    await tick();
    await tick();
    expect(calls).toHaveLength(1);
    expect(timers).toHaveLength(1);

    clock = 3000;
    timers.shift()!.cb();
    await waitFor(() => calls.length === 2);
    // The retry failed too: no retry of its own is coming, the pill goes.
    await waitFor(() => document.querySelector('.booster-skins-badge-skeleton') === null);

    // The automatic retry is spent: a pass inside the next floor queues none.
    clock = 3500;
    watcher.trigger();
    await tick();
    await tick();
    expect(timers).toHaveLength(0);
    expect(calls).toHaveLength(2);

    // A mutation after the floor still retries.
    clock = 6500;
    watcher.trigger();
    await waitFor(() => badges().length === 1);
    expect(calls).toHaveLength(3);

    cleanup?.();
  });

  test('cleanup stops the observer without waiting for a delayed summary', async () => {
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const watcher = makeWatcher();
    const { api } = makeApi(() => ({}));
    let release!: () => void;
    api.getSummary = () => new Promise((resolve) => {
      release = () => resolve({ [HASH_NAME]: { minPriceRub: 10, count: 1 } });
    });
    const mounted = startSearchPage(makePage().page, {
      api, ssr, paymentId: 'sbp', watchDom: watcher.watch,
    })!;
    await waitFor(() => !!release);
    mounted.cleanup();
    expect(watcher.stops()).toBe(1);
    release();
    await mounted.ready;
    expect(badges()).toHaveLength(0);
  });

  test('a row reused during the request gets the new item price', async () => {
    const awp = 'AWP | Asiimov (Field-Tested)';
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME], ['G3', awp]]));
    const watcher = makeWatcher();
    let release!: () => void;
    let calls = 0;
    const api = {
      async getSummary(_appid: AppId, names: readonly string[]) {
        if (++calls === 1) await new Promise<void>((r) => { release = r; });
        return Object.fromEntries(names.map((n) => [n, { minPriceRub: calls * 42, count: 1 }]));
      },
    } as unknown as SkinsApi;
    const mounting = mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
    });
    await waitFor(() => calls === 1);
    const reused = rowByBucket('G1');
    reused.setAttribute('href', 'https://steamcommunity.com/market/listings/730/G3');
    watcher.trigger();
    release();
    const cleanup = await mounting;
    await waitFor(() => badges(reused).length === 1);
    expect(reused.dataset['sbSkinsName']).toBe(awp);
    expect(badges(reused)[0]!.textContent).toContain('84');
    cleanup?.();
  });

  test('a row added while a request is in flight shows a loading pill at once', async () => {
    const awp = 'AWP | Asiimov (Field-Tested)';
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME], ['G3', awp]]));
    let release: (() => void) | null = null;
    const calls: string[][] = [];
    const api = {
      getSummary: async (_appid: AppId, names: readonly string[]) => {
        calls.push([...names]);
        if (calls.length === 1) await new Promise<void>((r) => { release = r; });
        return Object.fromEntries(names.map((n) => [n, { minPriceRub: 42, count: 1 }]));
      },
    } as unknown as SkinsApi;
    const watcher = makeWatcher();

    const mounting = mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
      onUrlChange: makeUrlSource().source,
    });
    await waitFor(() => release !== null);

    document.body.insertAdjacentHTML('beforeend',
      '<a href="https://steamcommunity.com/market/listings/730/G3"><div>AWP</div><span>От 500 ₽</span></a>');
    watcher.trigger();
    // Synchronously: the pill is there before any pass could run.
    expect(rowByBucket('G3').querySelector('.booster-skins-badge-skeleton')).not.toBeNull();

    release!();
    const cleanup = await mounting;
    await waitFor(() => badges(rowByBucket('G3')).length === 1);
    expect(rowByBucket('G3').querySelector('.booster-skins-badge-skeleton')).toBeNull();
    expect(calls).toHaveLength(2);

    cleanup?.();
  });

  test('teardown cancels a pending floor retry', async () => {
    let clock = 0;
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => null);
    const watcher = makeWatcher();
    const timers: (() => void)[] = [];
    let cancelled = 0;

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
      now: () => clock,
      onUrlChange: makeUrlSource().source,
      schedule: (cb) => { timers.push(cb); return () => { cancelled += 1; }; },
    });
    expect(calls).toHaveLength(1);

    clock = 1000;
    watcher.trigger();
    await waitFor(() => timers.length === 1);
    // A second floored pass does not queue another retry.
    watcher.trigger();
    await tick();
    await tick();
    expect(timers).toHaveLength(1);

    cleanup?.();
    expect(cancelled).toBe(1);
    expect(calls).toHaveLength(1);
  });

  test('a watcher pass loads the ssr map when the first run bailed out', async () => {
    const { ssr, loaded } = makeSsr(new Map([['G1', HASH_NAME]]), { failFirstLoad: true });
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const watcher = makeWatcher();

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
      onUrlChange: makeUrlSource().source,
    });

    // The run's load failed: nothing was requested and nothing was decorated.
    expect(loaded()).toBe(1);
    expect(calls).toHaveLength(0);
    expect(badges()).toHaveLength(0);

    watcher.trigger();
    await waitFor(() => badges().length === 1);

    expect(loaded()).toBe(2);
    expect(calls).toHaveLength(1);
    expect(badges(rowByBucket('G1'))).toHaveLength(1);

    cleanup?.();
  });

  test('the initial pass retries an empty ssr map and decorates', async () => {
    const { ssr, loaded, refreshed } = makeSsr(
      new Map([['G1', HASH_NAME]]),
      { emptyLoads: 1 },
    );
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: makeUrlSource().source,
    });

    expect(loaded()).toBe(2);
    expect(refreshed()).toBe(1);
    expect(calls).toHaveLength(1);
    expect(badges(rowByBucket('G1'))).toHaveLength(1);

    cleanup?.();
  });

  test('url change keeps the old badges until React swaps the rows, then decorates them from the answers it has', async () => {
    const urls = makeUrlSource();
    const { ssr, refreshed, order } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: urls.source,
    });
    const firstBadge = badges(rowByBucket('G1'))[0]!;
    expect(calls).toHaveLength(1);

    urls.fire(PAGE_2_URL);
    // Steam still shows page 1 while page 2 loads: its badges stay.
    expect(firstBadge.isConnected).toBe(true);
    // React renders page 2 (new row nodes).
    document.body.innerHTML = ROWS_HTML;
    await waitFor(() => badges().length === 1);
    // The same item again: its answer is per item, not per page.
    expect(calls).toHaveLength(1);

    expect(refreshed()).toBe(1);
    // refresh() must land before the new ensureLoaded() so a stale window.SSR
    // cannot repopulate the map.
    expect(order).toEqual(['ensureLoaded', 'refresh', 'ensureLoaded']);
    expect(firstBadge.isConnected).toBe(false);
    expect(badges(rowByBucket('G1'))[0]).not.toBe(firstBadge);

    cleanup?.();
  });

  test('a row React reuses for another item loses its badge on the next mutation', async () => {
    const urls = makeUrlSource();
    const watcher = makeWatcher();
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
      onUrlChange: urls.source,
    });
    const row = rowByBucket('G1');
    expect(badges(row)).toHaveLength(1);

    urls.fire(PAGE_2_URL);
    row.setAttribute('href', 'https://steamcommunity.com/market/listings/730/G9');
    watcher.trigger();

    expect(badges(row)).toHaveLength(0);
    expect(row.dataset['sbSkinsName']).toBeUndefined();

    cleanup?.();
  });

  test('ignores a url change event that repeats the current url', async () => {
    const urls = makeUrlSource();
    const { ssr, refreshed } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: urls.source,
    });

    urls.fire(SEARCH_URL);
    await tick();
    await tick();

    expect(calls).toHaveLength(1);
    expect(refreshed()).toBe(0);
    expect(badges()).toHaveLength(1);

    cleanup?.();
  });

  test('leaves a non-search url to the page router', async () => {
    const urls = makeUrlSource();
    const { ssr, refreshed } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: urls.source,
    });

    urls.fire('https://steamcommunity.com/market/listings/730/G1');
    await tick();
    await tick();

    expect(calls).toHaveLength(1);
    expect(refreshed()).toBe(0);

    cleanup?.();
  });

  test('decorates without a url subscription when the dep is absent', async () => {
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
    });

    expect(calls).toHaveLength(1);
    expect(badges(rowByBucket('G1'))).toHaveLength(1);

    cleanup?.();
  });

  test('teardown keeps badges on screen until Steam drops the rows, then the styles go', async () => {
    const urls = makeUrlSource();
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const watcher = makeWatcher();

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
      onUrlChange: urls.source,
    });

    expect(badges()).toHaveLength(1);
    expect(document.getElementById('booster-skins-badge-style')).not.toBeNull();
    expect(urls.subscribers()).toBe(1);

    // The user clicked a row: the URL already changed, the list is still shown.
    cleanup!();

    expect(badges()).toHaveLength(1);
    expect(document.getElementById('booster-skins-badge-style')).not.toBeNull();
    expect(watcher.stops()).toBe(1);
    expect(urls.unsubscribes()).toBe(1);

    // Steam renders the item page: the rows (and our badges with them) go.
    document.body.innerHTML = '<div>item page</div>';
    await waitFor(() => document.getElementById('booster-skins-badge-style') === null);

    // Nothing may resurrect after teardown — not a url change, not a mutation.
    document.body.innerHTML = ROWS_HTML;
    urls.fire(PAGE_2_URL);
    watcher.trigger();
    await tick();
    expect(badges()).toHaveLength(0);
    expect(calls).toHaveLength(1);
  });

  test('teardown removes badges Steam never replaced once the linger time is up', async () => {
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, lingerMs: 20,
    });
    expect(badges()).toHaveLength(1);

    cleanup!();
    expect(badges()).toHaveLength(1);

    await waitFor(() => badges().length === 0);
    expect(rowByBucket('G1').dataset['sbSkinsName']).toBeUndefined();
    expect(rowByBucket('G1').dataset['sbSkinsHref']).toBeUndefined();
    expect(document.getElementById('booster-skins-badge-style')).toBeNull();
  });

  test('a row shows a loading pill while its price is fetched, then the badge in its place', async () => {
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME], ['G2', 'Other']]));
    let release!: (value: Record<string, SummaryEntry>) => void;
    const calls: string[][] = [];
    const api = {
      getSummary: (_appid: AppId, names: readonly string[]) => {
        calls.push([...names]);
        return new Promise<Record<string, SummaryEntry>>((resolve) => { release = resolve; });
      },
    } as unknown as SkinsApi;

    const pending = mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
    });
    await waitFor(() => calls.length === 1);

    const skeletons = [...document.querySelectorAll<HTMLElement>('.booster-skins-badge-skeleton')];
    expect(skeletons).toHaveLength(2);
    expect(skeletons.every((s) => s.closest('a[href*="/market/listings/"]') !== null)).toBe(true);
    expect(skeletons[0]!.getAttribute('aria-busy')).toBe('true');
    expect(badges()).toHaveLength(0);
    expect(document.getElementById('booster-skins-badge-style')).not.toBeNull();
    // The pill carries no price, so Steam's price is still found next to it.
    const host = skeletons[0]!.parentElement!;

    release({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } });
    const cleanup = await pending;

    expect(document.querySelectorAll('.booster-skins-badge-skeleton')).toHaveLength(0);
    // G1's pill became its badge in place; G2 had no answer and is left bare.
    expect(badges()).toHaveLength(1);
    expect(badges(rowByBucket('G1'))[0]!.parentElement).toBe(host);
    expect(badges(rowByBucket('G2'))).toHaveLength(0);

    cleanup?.();
  });

  test('a failed request keeps its loading pill for the retry; leaving the page drops it', async () => {
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    let reject!: (error: Error) => void;
    let calls = 0;
    const api = {
      getSummary: () => {
        calls += 1;
        return new Promise<Record<string, SummaryEntry>>((_resolve, fail) => { reject = fail; });
      },
    } as unknown as SkinsApi;

    const pending = mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
    });
    await waitFor(() => calls === 1);
    expect(document.querySelectorAll('.booster-skins-badge-skeleton')).toHaveLength(1);

    reject(new Error('network'));
    const cleanup = await pending;
    // The floor timer retries it by itself: the pill stays meanwhile.
    expect(document.querySelectorAll('.booster-skins-badge-skeleton')).toHaveLength(1);
    expect(badges()).toHaveLength(0);

    cleanup?.();
    expect(document.querySelectorAll('.booster-skins-badge-skeleton')).toHaveLength(0);
    expect(document.getElementById('booster-skins-badge-style')).toBeNull();
  });

  test('an aborted mount drops its loading pills and never inserts a late badge', async () => {
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    let release!: (value: Record<string, SummaryEntry>) => void;
    let calls = 0;
    const api = {
      getSummary: () => {
        calls += 1;
        return new Promise<Record<string, SummaryEntry>>((resolve) => { release = resolve; });
      },
    } as unknown as SkinsApi;

    const { page, abort } = makePage();
    const pending = mountSearchPage(page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
    });
    await waitFor(() => calls === 1);
    expect(document.querySelectorAll('.booster-skins-badge-skeleton')).toHaveLength(1);

    abort();
    release({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } });
    const cleanup = await pending;

    expect(document.querySelectorAll('.booster-skins-badge-skeleton')).toHaveLength(0);
    expect(badges()).toHaveLength(0);
    cleanup?.();
  });

  test('does nothing without an sbp payment id', async () => {
    const urls = makeUrlSource();
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: '', watchDom: () => () => {},
      onUrlChange: urls.source,
    });

    expect(cleanup).toBeUndefined();
    expect(calls).toHaveLength(0);
    expect(badges()).toHaveLength(0);
    expect(urls.subscribers()).toBe(0);
  });

  test('makes no request when the mount is aborted before any row exists', async () => {
    installDom('');
    const { ssr, loaded } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const { page, abort } = makePage();
    const pending = mountSearchPage(page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: makeUrlSource().source,
    });
    abort();
    const cleanup = await pending;

    expect(calls).toHaveLength(0);
    expect(loaded()).toBe(0);
    expect(badges()).toHaveLength(0);

    cleanup?.();
  });

  test('waits for rows that React renders after the mount starts', async () => {
    installDom('');
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const pending = mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: makeUrlSource().source,
    });
    await tick();
    document.body.innerHTML = ROWS_HTML;

    const cleanup = await pending;
    expect(calls).toHaveLength(1);
    expect(badges(rowByBucket('G1'))).toHaveLength(1);

    cleanup?.();
  });
});

describe('mountSearchPage: locale-independent Steam price', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const c of cleanups.splice(0)) c();
  });

  async function mountWithLabel(label: string, ours: number): Promise<HTMLElement> {
    installDom(searchRow(label));
    const { ssr } = makeSsr(new Map([['G1', 'Case']]));
    const { api } = makeApi(() => ({ Case: { minPriceRub: ours, count: 3 } }));
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, onUrlChange: makeUrlSource().source,
    });
    if (cleanup) cleanups.push(cleanup);
    return rowByBucket('G1');
  }

  for (const label of ['От 62,94\u00a0₽', '62,94 руб.', '62,94 pуб.']) {
    test(`ruble label «${label}»: hidden when ours is higher, shown when lower or equal`, async () => {
      expect(badges(await mountWithLabel(label, 70))).toHaveLength(0);
      expect(badges(await mountWithLabel(label, 62.94))).toHaveLength(1);
      expect(badges(await mountWithLabel(label, 50))).toHaveLength(1);
    });
  }

  for (const label of [
    'Starting at: $1.23', 'From $1.23', '1,23 USD',
    // Every Steam wallet currency, as the market prints it (ISO code or sign).
    'От 14 912 IDR', 'Rp 14 912', 'RM12.34', '₱123.00', 'S$1.23', '฿12.00',
    '12₫', '₩ 1,234', 'NT$ 12', 'HK$ 1.23', 'NZ$ 1.23', 'R 12.34', '12.34 SR', '12.34 AED',
    '₪12.34', '₸123', '1.234 KD', '12.34 QR', '₡123', '$U12', '12,34 kr', '12,34 TL',
    'S/.12.34', '12,34 Br', '12,34 MYR', '12.34 PHP', '12 VND',
  ]) {
    test(`foreign label «${label}»: badge always shown`, async () => {
      expect(badges(await mountWithLabel(label, 5000))).toHaveLength(1);
    });
  }

  test('the badge sits in the price container, next to the price span', async () => {
    const row = await mountWithLabel('From $1.23', 5000);
    const [badge] = badges(row);
    const price = [...row.querySelectorAll('span')].find((s) => s.textContent === 'From $1.23')!;
    expect(badge!.parentElement).toBe(price.parentElement);
    expect(badge!.parentElement).not.toBe(row.querySelector('div'));
  });

  test('a «$» in the item name: the badge still goes next to Steam\'s price', async () => {
    installDom(searchRow('From $1.23'));
    document.querySelector('a')!.querySelector('div')!.insertAdjacentHTML(
      'afterbegin', '<div><span>Sticker | Ramz1kBO$$ | Berlin 2019</span></div>');
    const { ssr } = makeSsr(new Map([['G1', 'Case']]));
    const { api } = makeApi(() => ({ Case: { minPriceRub: 5000, count: 3 } }));
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, onUrlChange: makeUrlSource().source,
    });
    if (cleanup) cleanups.push(cleanup);
    const row = rowByBucket('G1');
    const [badge] = badges(row);
    const price = [...row.querySelectorAll('span')].find((s) => s.textContent === 'From $1.23')!;
    expect(badge!.parentElement).toBe(price.parentElement);
  });

  for (const name of [
    'Sticker | Try Hard 2020', '\u0420\u0443\u0431\u0438\u043d 2', '\u0413\u0440\u0443\u0431\u0430\u044f 2 Pen',
    'Sticker | RMR 2020', 'Krakow 2017 Legends', 'Brutal 2', 'Rpg 7', 'Rio 2022',
    'Sticker | Ramz1kBO$$ | Berlin 2019', 'Sticker | $tanislaw 2 \u20ac',
  ]) {
    test(`item name «${name}» before the price is not taken for the price`, async () => {
      installDom(searchRow('62,94 руб.'));
      document.querySelector('a')!.querySelector('div')!.insertAdjacentHTML(
        'afterbegin', `<span>${name}</span>`);
      const { ssr } = makeSsr(new Map([['G1', 'Case']]));
      const { api } = makeApi(() => ({ Case: { minPriceRub: 70, count: 3 } }));
      const cleanup = await mountSearchPage(makePage().page, {
        api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, onUrlChange: makeUrlSource().source,
      });
      if (cleanup) cleanups.push(cleanup);
      // Steam's real price (62.94) is found: ours (70) is higher -> hidden.
      expect(badges(rowByBucket('G1'))).toHaveLength(0);
    });
  }

  test('our own badge price is never mistaken for Steam\'s (re-run on a decorated row)', async () => {
    installDom(searchRow('From $1.23'));
    const { ssr } = makeSsr(new Map([['G1', 'Case']]));
    const { api } = makeApi(() => ({ Case: { minPriceRub: 5000, count: 3 } }));
    const watcher = makeWatcher();
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch, onUrlChange: makeUrlSource().source,
    });
    const row = rowByBucket('G1');
    const [badge] = badges(row);
    expect(badge).toBeDefined();
    // Put a ruble-looking badge BEFORE Steam's price in document order: were it
    // parsed as Steam's price (1 ₽ < 5000), the re-run would drop it.
    badge!.textContent = 'от 1 ₽';
    row.insertBefore(badge!, row.firstChild);
    watcher.trigger();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(badges(row)).toHaveLength(1);
    cleanup?.();
  });
});

describe('parseSteamPrice', () => {
  test('reads ruble labels with digit-group spaces and decimal comma', () => {
    expect(parseSteamPrice('От 62,88 ₽')).toEqual({ rub: 62.88 });
    expect(parseSteamPrice('От 6 800 ₽')).toEqual({ rub: 6800 });
    expect(parseSteamPrice('От 1 344,00 ₽')).toEqual({ rub: 1344 });
    expect(parseSteamPrice('От 12 345,50 ₽')).toEqual({ rub: 12345.5 });
  });

  test('any other currency or an unreadable amount is not comparable', () => {
    expect(parseSteamPrice('От $0.05')).toEqual({ rub: null });
    expect(parseSteamPrice('От 1,23€')).toEqual({ rub: null });
    expect(parseSteamPrice('От 5,00 USD')).toEqual({ rub: null });
    expect(parseSteamPrice('От ?? ₽')).toEqual({ rub: null });
    expect(parseSteamPrice('From $1.23')).toEqual({ rub: null });
    expect(parseSteamPrice('\u0420\u0443\u0431\u0438\u043d 2')).toEqual({ rub: null });
  });
});

describe('shouldShowBadge', () => {
  test('hides only when Steam shows rubles and ours is higher', () => {
    expect(shouldShowBadge(87, { rub: 62.88 })).toBe(false);
    expect(shouldShowBadge(87, { rub: 87 })).toBe(true);
    expect(shouldShowBadge(87, { rub: 100 })).toBe(true);
  });

  test('always shows for other currencies or when the price is unknown', () => {
    expect(shouldShowBadge(87, { rub: null })).toBe(true);
    expect(shouldShowBadge(87, null)).toBe(true);
  });
});

describe('mountSearchPage bucket groups', () => {
  test('aggregateSummary keeps the cheapest version and sums the counts', () => {
    expect(aggregateSummary([null, { minPriceRub: 3080, count: 23 }, { minPriceRub: 2934, count: 38 }]))
      .toEqual({ minPriceRub: 2934, count: 61 });
    expect(aggregateSummary([null, null])).toBeNull();
    expect(aggregateSummary([{ minPriceRub: 5, count: 0 }])).toBeNull();
  });

  test('a row shows our cheapest version even when Steam names another one', async () => {
    installDom(`<a href="https://steamcommunity.com/market/listings/730/G1">
      <div>AK-47 | Азимов</div><span>От 4 000 ₽</span></a>`);
    // Steam picked Minimal Wear for the row; we only have other versions.
    const { ssr } = makeSsr(new Map([['G1', 'AK-47 | Asiimov (Minimal Wear)']]));
    const { api } = makeApi(() => ({
      'AK-47 | Asiimov (Battle-Scarred)': { minPriceRub: 2934, count: 38 },
      'AK-47 | Asiimov (Field-Tested)': { minPriceRub: 3080, count: 23 },
    }));
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: makeUrlSource().source,
    });
    const badge = badges(rowByBucket('G1'))[0];
    expect(badge).toBeDefined();
    expect(badge!.textContent?.replace(/\s/g, '')).toContain('2934');
    expect(badge!.getAttribute('title')).toContain('61');
    cleanup?.();
  });

  test('a failed summary caches nothing and retries once the floor is over', async () => {
    let clock = 0;
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi((_appid, _names, call) => (call === 1
      ? null
      : { [HASH_NAME]: { minPriceRub: 100, count: 1 } }));
    const watcher = makeWatcher();
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
      now: () => clock,
      onUrlChange: makeUrlSource().source,
    });
    expect(calls).toHaveLength(1);
    expect(badges()).toHaveLength(0);

    watcher.trigger();
    await tick();
    expect(calls).toHaveLength(1);

    clock = 3001;
    watcher.trigger();
    await waitFor(() => badges(rowByBucket('G1')).length === 1);
    expect(calls).toHaveLength(2);
    cleanup?.();
  });
});

describe('mountSearchPage: only-SteamBooster filter', () => {
  const HOME_URL = 'https://steamcommunity.com/market/';
  const AWP = 'AWP | Asiimov (Field-Tested)';
  const row = (bucket: string, price: string): string =>
    `<a href="https://steamcommunity.com/market/listings/730/${bucket}"><div>${bucket}</div><span>${price}</span></a>`;
  // Filter panel (heading, item-kind tabs, Steam's own checkbox in the
  // filter body) beside the results column, whose header carries the sort
  // dropdown; a search-box suggestion floats on top. Captured shape (2026-12).
  const PAGE_HTML = `
    <div class="suggest"><div role="listbox"><a href="https://steamcommunity.com/market/listings/730/G2"><div role="option">AWP</div></a></div></div>
    <div class="layout">
      <div class="filters">
        <span class="heading">Фильтры</span>
        <div class="tabs">Внутриигровые предметы</div>
        <div class="body">
          <div role="combobox">Counter-Strike 2</div>
          <div role="checkbox" aria-checked="false" data-state="unchecked"><div class="box"></div><span>Искать в описаниях</span></div>
        </div>
      </div>
      <div class="results">
        <div class="header"><span>Найдено результатов: 3</span>
          <div class="sortbar"><span>Сортировать по:</span><div role="combobox" aria-haspopup="listbox">Повышенный интерес</div></div>
        </div>
        <div class="grid">${row('G1', 'От 9 000 ₽')}${row('G2', 'От 500 ₽')}${row('G9', 'От 1 ₽')}</div>
      </div>
    </div>`;

  function makeStorage(initial: string | null): { storage: Pick<Storage, 'getItem' | 'setItem'>; value(): string | null } {
    let value = initial;
    return {
      storage: {
        getItem: () => value,
        setItem: (_key: string, next: string) => { value = next; },
      },
      value: () => value,
    };
  }

  const toggle = (): HTMLElement | null => document.getElementById('booster-skins-only-ours');
  const hidden = (bucket: string): boolean => rowByBucket(bucket).hasAttribute('data-sb-skins-hidden');
  const resultRow = (bucket: string): HTMLElement =>
    document.querySelector<HTMLElement>(`.grid a[href$="/${bucket}"]`)!;

  async function mount(stored: string | null, url = SEARCH_URL, lingerMs?: number) {
    installDom(PAGE_HTML);
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME], ['G2', AWP]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const store = makeStorage(stored);
    const cleanup = await mountSearchPage(makePage(url).page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: makeUrlSource().source, storage: store.storage, lingerMs,
    });
    return { cleanup, calls, store };
  }

  test('the green bar tops the filter panel, under its heading, off by default', async () => {
    const { cleanup } = await mount(null);
    const box = toggle();
    expect(box).not.toBeNull();
    expect(box!.parentElement!.classList.contains('filters')).toBe(true);
    expect(box!.previousElementSibling!.classList.contains('heading')).toBe(true);
    expect(box!.nextElementSibling!.classList.contains('tabs')).toBe(true);
    expect(box!.classList.contains('booster-skins-only-ours--compact')).toBe(false);
    expect(box!.textContent).toContain('Только предметы от SteamBooster');
    expect(box!.querySelector('svg')).not.toBeNull();
    expect(box!.getAttribute('role')).toBe('checkbox');
    expect(box!.getAttribute('aria-checked')).toBe('false');
    expect(box!.textContent).toContain('SteamBooster');
    expect(document.querySelectorAll('[data-sb-skins-hidden]')).toHaveLength(0);
    cleanup?.();
  });

  test('without a filter panel (narrow window) a compact pill sits next to the sort dropdown', async () => {
    installDom(PAGE_HTML.replace(/<div class="filters">[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/, ''));
    expect(document.querySelector('.filters')).toBeNull();
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api } = makeApi(() => ({}));
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: makeUrlSource().source, storage: null,
    });
    const box = toggle()!;
    expect(box.parentElement!.classList.contains('sortbar')).toBe(true);
    expect(box.parentElement!.firstElementChild).toBe(box);
    expect(box.classList.contains('booster-skins-only-ours--compact')).toBe(true);
    cleanup?.();
  });

  test('when on, rows without our offer are hidden and ours stay', async () => {
    const { cleanup } = await mount('1');
    expect(toggle()!.getAttribute('aria-checked')).toBe('true');
    expect(resultRow('G1').hasAttribute('data-sb-skins-hidden')).toBe(false);
    // G2: answered, no lots. G9: no name in Steam's data.
    expect(resultRow('G2').hasAttribute('data-sb-skins-hidden')).toBe(true);
    expect(resultRow('G9').hasAttribute('data-sb-skins-hidden')).toBe(true);
    // The suggestion for the same item is never touched.
    expect(document.querySelector('.suggest a')!.hasAttribute('data-sb-skins-hidden')).toBe(false);
    cleanup?.();
  });

  test('clicking toggles the filter, persists it, and needs no request', async () => {
    const { cleanup, calls, store } = await mount(null);
    expect(calls).toHaveLength(1);

    toggle()!.dispatchEvent(new Event('click', { bubbles: true }));
    expect(store.value()).toBe('1');
    expect(toggle()!.getAttribute('aria-checked')).toBe('true');
    expect(resultRow('G2').hasAttribute('data-sb-skins-hidden')).toBe(true);

    toggle()!.dispatchEvent(new Event('click', { bubbles: true }));
    expect(store.value()).toBe('0');
    expect(toggle()!.getAttribute('aria-checked')).toBe('false');
    expect(document.querySelectorAll('[data-sb-skins-hidden]')).toHaveLength(0);

    await tick();
    expect(calls).toHaveLength(1);
    cleanup?.();
  });

  test('teardown removes the checkbox at once; hidden rows stay hidden until Steam drops them', async () => {
    const { cleanup } = await mount('1', SEARCH_URL, 30);
    expect(hidden('G9')).toBe(true);
    cleanup?.();
    expect(toggle()).toBeNull();
    // Steam still shows the old list: no flash of every row on the way out.
    expect(hidden('G9')).toBe(true);
    // The old markup outlived the linger time: our marks go, Steam's rows stay.
    await waitFor(() => document.querySelectorAll('[data-sb-skins-hidden]').length === 0);
    expect(document.querySelector('.grid a[href$="/G9"]')).not.toBeNull();
  });

  test('the filter turned on elsewhere (home showcase link) applies after an in-app navigation', async () => {
    // Steam opens plain links on the market home in-app: this mount, started
    // on the home, is the one that shows the search the link opened.
    installDom(PAGE_HTML);
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME], ['G2', AWP]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const store = makeStorage('0');
    const url = makeUrlSource();
    const cleanup = await mountSearchPage(makePage(HOME_URL).page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: url.source, storage: store.storage,
    });
    store.storage.setItem('sb-skins-only-ours', '1');
    url.fire(SEARCH_URL);
    await waitFor(() => toggle()?.getAttribute('aria-checked') === 'true');
    await waitFor(() => resultRow('G2').hasAttribute('data-sb-skins-hidden'));
    cleanup?.();
  });

  test('the market home gets no checkbox and hides nothing', async () => {
    const { cleanup } = await mount('1', HOME_URL);
    expect(toggle()).toBeNull();
    expect(document.querySelectorAll('[data-sb-skins-hidden]')).toHaveLength(0);
    cleanup?.();
  });
});

describe('mountSearchPage: client-side navigation latency', () => {
  test('after a url change, new rows do not wait for the previous page\'s request', async () => {
    const urls = makeUrlSource();
    const awp = 'AWP | Asiimov (Field-Tested)';
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME], ['G3', awp]]));
    const calls: string[][] = [];
    const api = {
      getSummary: async (_appid: AppId, names: readonly string[]) => {
        calls.push([...names]);
        // The old page's request never comes back.
        if (calls.length === 1) return new Promise<never>(() => {});
        return Object.fromEntries(names.map((n) => [n, { minPriceRub: 42, count: 1 }]));
      },
    } as unknown as SkinsApi;
    const watcher = makeWatcher();

    void mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch, onUrlChange: urls.source,
    });
    await waitFor(() => calls.length === 1);

    urls.fire(PAGE_2_URL);
    document.body.innerHTML =
      '<a href="https://steamcommunity.com/market/listings/730/G3"><div>AWP</div><span>От 500 ₽</span></a>';
    watcher.trigger();
    await waitFor(() => badges(rowByBucket('G3')).length === 1);
    expect(calls[1]).toEqual(expandGroupNames(730, awp));
  });

  test('the instant pill reads fresh names from Steam\'s live query cache', async () => {
    const awp = 'AWP | Asiimov (Field-Tested)';
    const names = new Map([['G1', HASH_NAME]]);
    let synced = 0;
    const { ssr } = makeSsr(names);
    Object.assign(ssr, {
      syncLive: () => { synced += 1; names.set('G3', awp); return true; },
    });
    let release: (() => void) | null = null;
    const api = {
      getSummary: async (_appid: AppId, requested: readonly string[]) => {
        if (!release) await new Promise<void>((r) => { release = r; });
        return Object.fromEntries(requested.map((n) => [n, { minPriceRub: 42, count: 1 }]));
      },
    } as unknown as SkinsApi;
    const watcher = makeWatcher();
    const mounting = mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch, onUrlChange: makeUrlSource().source,
    });
    await waitFor(() => release !== null);

    document.body.insertAdjacentHTML('beforeend',
      '<a href="https://steamcommunity.com/market/listings/730/G3"><div>AWP</div><span>От 500 ₽</span></a>');
    watcher.trigger();
    expect(synced).toBeGreaterThan(0);
    expect(rowByBucket('G3').querySelector('.booster-skins-badge-skeleton')).not.toBeNull();

    release!();
    const cleanup = await mounting;
    cleanup?.();
  });
});

describe('mountSearchPage: review fixes', () => {
  test('a failure slower than the floor does not start back-to-back requests', async () => {
    let clock = 0;
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => {
      clock += 3500; // the backend takes 3.5 s to fail
      return null;
    });
    const watcher = makeWatcher();
    const timers: { cb: () => void; ms: number }[] = [];
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
      now: () => clock,
      onUrlChange: makeUrlSource().source,
      schedule: (cb, ms) => {
        const timer = { cb, ms };
        timers.push(timer);
        return () => { timers.splice(timers.indexOf(timer), 1); };
      },
    });
    expect(calls).toHaveLength(1);
    // Our own pill insert/remove mutations: inside the floor, counted from
    // the failure, nothing goes out.
    watcher.trigger();
    await tick();
    await tick();
    expect(calls).toHaveLength(1);
    expect(timers).toHaveLength(1);
    expect(timers[0]!.ms).toBe(3000);

    clock += 3000;
    timers.shift()!.cb();
    await waitFor(() => calls.length === 2);
    watcher.trigger();
    await tick();
    await tick();
    // The one automatic retry is spent; nothing else is queued.
    expect(calls).toHaveLength(2);
    expect(timers).toHaveLength(0);
    cleanup?.();
  });

  test('turning the filter on after the answers expired still hides rows without our offer', async () => {
    let clock = 0;
    installDom(`
      <div class="results"><div class="sortbar"><div role="combobox">Sort</div></div>
        <div class="grid">
          <a href="https://steamcommunity.com/market/listings/730/G1"><div>G1</div><span>От 9 000 ₽</span></a>
          <a href="https://steamcommunity.com/market/listings/730/G2"><div>G2</div><span>От 500 ₽</span></a>
        </div></div>`);
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME], ['G2', 'AWP | Asiimov (Field-Tested)']]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, now: () => clock,
      onUrlChange: makeUrlSource().source, storage: null,
    });
    clock = 40_000;
    document.getElementById('booster-skins-only-ours')!.dispatchEvent(new Event('click', { bubbles: true }));
    expect(rowByBucket('G2').hasAttribute('data-sb-skins-hidden')).toBe(true);
    expect(rowByBucket('G1').hasAttribute('data-sb-skins-hidden')).toBe(false);
    cleanup?.();
  });
});

describe('mountSearchPage: only-SteamBooster filter paging', () => {
  const AWP = 'AWP | Asiimov (Field-Tested)';
  const row = (bucket: string, price: string, appid = 730): string =>
    `<a href="https://steamcommunity.com/market/listings/${appid}/${bucket}"><div>${bucket}</div><span>${price}</span></a>`;
  const PANEL = `
    <div class="filters">
      <span class="heading">Фильтры</span>
      <div class="tabs">Внутриигровые предметы</div>
      <div class="body"><div role="checkbox" aria-checked="false"><span>Искать в описаниях</span></div></div>
    </div>`;
  const page = (rowsHtml: string, panel = PANEL): string => `
    <div class="layout">${panel}
      <div class="results"><div class="grid">${rowsHtml}<div class="sentinel"></div></div></div>
    </div>`;

  const toggle = (): HTMLElement | null => document.getElementById('booster-skins-only-ours');
  const status = (): HTMLElement | null => document.getElementById('booster-skins-only-ours-status');
  const hiddenCount = (): number => document.querySelectorAll('[data-sb-skins-hidden]').length;
  const storage = (value: string | null) => ({ getItem: () => value, setItem: () => {} });

  function makeTimers() {
    const timers: { cb: () => void; ms: number }[] = [];
    return {
      timers,
      schedule: (cb: () => void, ms: number) => {
        const timer = { cb, ms };
        timers.push(timer);
        return () => { const i = timers.indexOf(timer); if (i >= 0) timers.splice(i, 1); };
      },
    };
  }

  test('rows still loading are hidden too; the bar is busy and the status says it is searching', async () => {
    installDom(page(row('G1', 'От 9 000 ₽') + row('G2', 'От 500 ₽')));
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME], ['G2', AWP]]));
    let release!: (v: Record<string, SummaryEntry>) => void;
    const api = {
      getSummary: () => new Promise<Record<string, SummaryEntry>>((r) => { release = r; }),
    } as unknown as SkinsApi;
    const mounting = mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, storage: storage('1'),
      inView: () => false, nudgeLoadMore: () => {},
    });
    await waitFor(() => typeof release === 'function');
    // Nothing flashes: both rows wait for their answer behind the filter.
    expect(rowByBucket('G1').hasAttribute('data-sb-skins-hidden')).toBe(true);
    expect(rowByBucket('G2').hasAttribute('data-sb-skins-hidden')).toBe(true);
    expect(document.querySelector('.grid')!.hasAttribute('data-sb-skins-filtering')).toBe(true);
    expect(toggle()!.getAttribute('aria-busy')).toBe('true');
    expect(status()!.getAttribute('data-kind')).toBe('searching');
    // The status block sits after the rows, before Steam's load-more trigger.
    expect(status()!.nextElementSibling!.classList.contains('sentinel')).toBe(true);

    release({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } });
    const cleanup = await mounting;
    expect(rowByBucket('G1').hasAttribute('data-sb-skins-hidden')).toBe(false);
    expect(rowByBucket('G1').hasAttribute('data-sb-skins-shown')).toBe(true);
    expect(rowByBucket('G2').hasAttribute('data-sb-skins-hidden')).toBe(true);
    expect(toggle()!.hasAttribute('aria-busy')).toBe(false);
    expect(status()).toBeNull();
    cleanup?.();
    expect(status()).toBeNull();
  });

  test('without a checkbox on screen the filter hides nothing', async () => {
    // No filter panel and no sort dropdown: nowhere to put the checkbox.
    installDom(page(row('G1', 'От 9 000 ₽') + row('G2', 'От 500 ₽'), ''));
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME], ['G2', AWP]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, storage: storage('1'),
      inView: () => false, nudgeLoadMore: () => {},
    });
    expect(toggle()).toBeNull();
    expect(hiddenCount()).toBe(0);
    expect(status()).toBeNull();
    cleanup?.();
  });

  test('another game\'s market gets no checkbox and hides nothing', async () => {
    installDom(page(row('Mann%20Co.%20Supply%20Crate%20Key', '$2.49', 440)));
    const { ssr } = makeSsr(new Map());
    const { api, calls } = makeApi(() => ({}));
    const cleanup = await mountSearchPage(makePage('https://steamcommunity.com/market/search?appid=440').page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, storage: storage('1'),
      inView: () => true, nudgeLoadMore: () => { throw new Error('must not page'); },
    });
    expect(toggle()).toBeNull();
    expect(hiddenCount()).toBe(0);
    expect(calls).toHaveLength(0);
    cleanup?.();
  });

  test('every row hidden: nudges Steam once per page, then reports nothing found when no page comes', async () => {
    installDom(page(row('G2', 'От 5 ₽')));
    const { ssr } = makeSsr(new Map([['G2', AWP]]));
    const { api } = makeApi(() => ({}));
    let clock = 0;
    const { timers, schedule } = makeTimers();
    const nudges: HTMLElement[] = [];
    const watcher = makeWatcher();
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch, storage: storage('1'),
      now: () => clock, schedule, inView: () => true, nudgeLoadMore: (t) => { nudges.push(t); },
    });
    expect(nudges).toHaveLength(1);
    expect(nudges[0]!.classList.contains('sentinel')).toBe(true);
    expect(status()!.getAttribute('data-kind')).toBe('searching');
    expect(toggle()!.getAttribute('aria-busy')).toBe('true');

    // Our own mutations re-run the pass: still one nudge for this page.
    watcher.trigger();
    await tick();
    expect(nudges).toHaveLength(1);

    // Steam never appended a page: the results are over.
    clock = 5000;
    const settle = timers.find((t) => t.ms > 4000)!;
    timers.splice(timers.indexOf(settle), 1);
    settle.cb();
    expect(status()!.getAttribute('data-kind')).toBe('none');
    expect(status()!.textContent).toBe('Предложений SteamBooster не найдено');
    expect(toggle()!.hasAttribute('aria-busy')).toBe(false);
    expect(nudges).toHaveLength(1);
    cleanup?.();
  });

  test('pauses after AUTO_SCAN_ROWS rows without ours; «Искать дальше» pages on', async () => {
    const { AUTO_SCAN_ROWS } = await import('../src/pages/search');
    const names = new Map<string, string>();
    let html = '';
    for (let i = 0; i < AUTO_SCAN_ROWS; i += 1) {
      names.set(`G${i}`, `Sticker | n${i}`);
      html += row(`G${i}`, 'От 3 ₽');
    }
    installDom(page(html));
    const { ssr } = makeSsr(names);
    const { api } = makeApi(() => ({}));
    const nudges: HTMLElement[] = [];
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, storage: storage('1'),
      schedule: makeTimers().schedule, inView: () => true, nudgeLoadMore: (t) => { nudges.push(t); },
    });
    expect(nudges).toHaveLength(0);
    expect(status()!.getAttribute('data-kind')).toBe('paused');
    expect(status()!.textContent).toContain(String(AUTO_SCAN_ROWS));
    expect(toggle()!.hasAttribute('aria-busy')).toBe(false);

    status()!.querySelector('button')!.dispatchEvent(new Event('click', { bubbles: true }));
    expect(nudges).toHaveLength(1);
    expect(status()!.getAttribute('data-kind')).toBe('searching');
    cleanup?.();
  });

  test('a new row of ours resets the paging budget', async () => {
    const { AUTO_SCAN_ROWS } = await import('../src/pages/search');
    const names = new Map<string, string>([['G0', HASH_NAME]]);
    let html = row('G0', 'От 9 000 ₽');
    for (let i = 1; i < AUTO_SCAN_ROWS + 5; i += 1) {
      names.set(`G${i}`, `Sticker | n${i}`);
      html += row(`G${i}`, 'От 3 ₽');
    }
    installDom(page(html));
    const { ssr } = makeSsr(names);
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const nudges: HTMLElement[] = [];
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, storage: storage('1'),
      schedule: makeTimers().schedule, inView: () => true, nudgeLoadMore: (t) => { nudges.push(t); },
    });
    // One row of ours among AUTO_SCAN_ROWS+5: the budget counts from it.
    expect(rowByBucket('G0').hasAttribute('data-sb-skins-shown')).toBe(true);
    expect(nudges).toHaveLength(1);
    cleanup?.();
  });

  test('a saved filter leaves a disabled game visible when availability resolves', async () => {
    installDom(page(row('G1', 'От 9 000 ₽')));
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({}));
    let active = true;
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: Promise.resolve().then(() => { active = false; return 'sbp'; }),
      isAvailable: () => active, watchDom: () => () => {}, storage: storage('1'),
    });
    expect(calls).toHaveLength(0);
    expect(toggle()).toBeNull();
    expect(rowByBucket('G1').hasAttribute('data-sb-skins-hidden')).toBe(false);
    expect(document.querySelector('.booster-skins-badge-skeleton')).toBeNull();
    cleanup?.();
  });

  test('a pending availability shows pills and the checkbox at once; unavailable takes them back', async () => {
    installDom(page(row('G1', 'От 9 000 ₽')));
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    let resolve!: (id: string | null) => void;
    const mounting = mountSearchPage(makePage().page, {
      api, ssr, paymentId: new Promise<string | null>((r) => { resolve = r; }),
      watchDom: () => () => {}, storage: storage(null), inView: () => false, nudgeLoadMore: () => {},
    });
    await waitFor(() => document.querySelector('.booster-skins-badge-skeleton') !== null);
    expect(toggle()).not.toBeNull();
    expect(calls).toHaveLength(0);

    resolve(null);
    const cleanup = await mounting;
    expect(document.querySelector('.booster-skins-badge-skeleton')).toBeNull();
    expect(toggle()).toBeNull();
    expect(calls).toHaveLength(0);
    cleanup?.();
  });

  test('a pending availability that resolves decorates as usual', async () => {
    installDom(page(row('G1', 'От 9 000 ₽')));
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: Promise.resolve('pk-sbp'),
      watchDom: () => () => {}, storage: storage(null), inView: () => false, nudgeLoadMore: () => {},
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.paymentId).toBe('pk-sbp');
    expect(badges()).toHaveLength(1);
    cleanup?.();
  });

  async function pausedPage(price: string, url = SEARCH_URL) {
    const { AUTO_SCAN_ROWS } = await import('../src/pages/search');
    const names = new Map<string, string>();
    let html = '';
    for (let i = 0; i < AUTO_SCAN_ROWS; i += 1) {
      names.set(`G${i}`, `Sticker | n${i}`);
      html += row(`G${i}`, price);
    }
    installDom(page(html));
    return { ssr: makeSsr(names).ssr, url };
  }

  test('paused below our cheapest lot: says so and offers to start Steam\'s list from it', async () => {
    const { ssr } = await pausedPage('От 3,50 ₽');
    const { api } = makeApi(() => ({}));
    const asked: AppId[] = [];
    const navigated: string[] = [];
    const cleanup = await mountSearchPage(makePage(`${SEARCH_URL}&sort=1&dir=1`).page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, storage: storage('1'),
      schedule: makeTimers().schedule, inView: () => true, nudgeLoadMore: () => {},
      minPrice: async (appid) => { asked.push(appid); return 10; },
      navigate: (url) => { navigated.push(url); },
    });
    await waitFor(() => (status()?.textContent ?? '').includes('Дешевле 10 ₽'));
    expect(asked).toEqual([730]);
    const buttons = [...status()!.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Показать от 10 ₽', 'Искать дальше']);
    buttons[0]!.dispatchEvent(new Event('click', { bubbles: true }));
    expect(navigated).toHaveLength(1);
    const next = new URL(navigated[0]!);
    expect(next.pathname).toBe('/market/search');
    expect(next.searchParams.get('appid')).toBe('730');
    expect(next.searchParams.get('sort')).toBe('1');
    expect(next.searchParams.get('price_min')).toBe('1000');
    expect(next.searchParams.get('price_currency')).toBe('5');
    cleanup?.();
  });

  test('no price-floor hint when nothing loaded is below it, or there is no floor', async () => {
    for (const [price, floor] of [['От 50 ₽', 10], ['От 3 ₽', null]] as const) {
      const { ssr } = await pausedPage(price);
      const { api } = makeApi(() => ({}));
      const cleanup = await mountSearchPage(makePage().page, {
        api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, storage: storage('1'),
        schedule: makeTimers().schedule, inView: () => true, nudgeLoadMore: () => {},
        minPrice: async () => floor, navigate: () => { throw new Error('must not navigate'); },
      });
      await tick();
      await tick();
      expect(status()!.getAttribute('data-kind')).toBe('paused');
      expect(status()!.textContent).not.toContain('Дешевле');
      expect([...status()!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Искать дальше']);
      cleanup?.();
    }
  });

  test('no price-floor hint when Steam\'s max price is below our floor', async () => {
    const { ssr } = await pausedPage('От 3 ₽');
    const { api } = makeApi(() => ({}));
    const cleanup = await mountSearchPage(makePage(`${SEARCH_URL}&price_max=500&price_currency=5`).page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, storage: storage('1'),
      schedule: makeTimers().schedule, inView: () => true, nudgeLoadMore: () => {},
      minPrice: async () => 10, navigate: () => {},
    });
    await tick();
    await tick();
    expect(status()!.textContent).not.toContain('Дешевле');
    cleanup?.();
  });

  test('nothing found at all: the floor hint comes with «none» too', async () => {
    installDom(page(row('G2', 'От 5 ₽')));
    const { ssr } = makeSsr(new Map([['G2', AWP]]));
    const { api } = makeApi(() => ({}));
    let clock = 0;
    const { timers, schedule } = makeTimers();
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, storage: storage('1'),
      now: () => clock, schedule, inView: () => true, nudgeLoadMore: () => {},
      minPrice: async () => 10, navigate: () => {},
    });
    clock = 5000;
    const settle = timers.find((t) => t.ms > 4000)!;
    settle.cb();
    await waitFor(() => (status()?.textContent ?? '').includes('Дешевле 10 ₽'));
    expect(status()!.getAttribute('data-kind')).toBe('none');
    expect([...status()!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Показать от 10 ₽']);
    cleanup?.();
  });

  test('a failed map load still settles the run: the bar is not stuck busy', async () => {
    installDom(page(row('G1', 'От 9 000 ₽')));
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]), { failFirstLoad: true });
    const { api } = makeApi(() => ({}));
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, storage: storage('1'),
      schedule: makeTimers().schedule, inView: () => false, nudgeLoadMore: () => {},
    });
    expect(toggle()).not.toBeNull();
    expect(toggle()!.hasAttribute('aria-busy')).toBe(false);
    expect(status()?.getAttribute('data-kind') ?? null).not.toBe('searching');
    cleanup?.();
  });

  test('the checkbox stays while Steam swaps the list (no unfiltered flash)', async () => {
    installDom(page(row('G1', 'От 9 000 ₽') + row('G2', 'От 500 ₽')));
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME], ['G2', AWP]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const watcher = makeWatcher();
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch, storage: storage('1'),
      schedule: makeTimers().schedule, inView: () => false, nudgeLoadMore: () => {},
    });
    const grid = document.querySelector('.grid')!;
    grid.innerHTML = '<div class="sentinel"></div>';
    watcher.trigger();
    expect(toggle()).not.toBeNull();
    expect(grid.hasAttribute('data-sb-skins-filtering')).toBe(true);
    cleanup?.();
  });

  test('unavailable with no resolvable row still takes the checkbox back', async () => {
    installDom(page(row('G1', 'От 9 000 ₽')));
    const { ssr } = makeSsr(new Map());
    const { api, calls } = makeApi(() => ({}));
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: Promise.resolve(null), watchDom: () => () => {}, storage: storage('1'),
      schedule: makeTimers().schedule, inView: () => false, nudgeLoadMore: () => {},
    });
    await waitFor(() => toggle() === null);
    expect(hiddenCount()).toBe(0);
    expect(calls).toHaveLength(0);
    cleanup?.();
  });

  test('«Искать дальше» looks at the trigger only after letting it render again', async () => {
    const { AUTO_SCAN_ROWS } = await import('../src/pages/search');
    const names = new Map<string, string>();
    let html = '';
    for (let i = 0; i < AUTO_SCAN_ROWS; i += 1) {
      names.set(`G${i}`, `Sticker | n${i}`);
      html += row(`G${i}`, 'От 3 ₽');
    }
    installDom(page(html));
    const { ssr } = makeSsr(names);
    const { api } = makeApi(() => ({}));
    const nudges: HTMLElement[] = [];
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, storage: storage('1'),
      schedule: makeTimers().schedule,
      // A held trigger is not rendered, so it is never "in view".
      inView: (t) => !t.hasAttribute('data-sb-skins-hold'),
      nudgeLoadMore: (t) => { nudges.push(t); },
    });
    expect(status()!.getAttribute('data-kind')).toBe('paused');
    status()!.querySelector('button')!.dispatchEvent(new Event('click', { bubbles: true }));
    expect(nudges).toHaveLength(1);
    cleanup?.();
  });
});

describe('mountSearchPage: search-box suggestions are not its own', () => {
  test('pills in the suggestions dropdown survive the search page\'s passes and teardown', async () => {
    installDom(`${ROWS_HTML}
      <div role="listbox"><a href="https://steamcommunity.com/market/listings/730/G7" data-sb-skins-href="x">
        <div role="option"><span>USP-S</span>
          <div class="booster-skins-badge-skeleton" data-sb-skins-href="https://steamcommunity.com/market/listings/730/G7"></div>
        </div></a>
      <a href="https://steamcommunity.com/market/listings/730/G8"><div role="option"><span>AWP</span>
          <div class="booster-skins-badge" data-sb-skins-href="https://steamcommunity.com/market/listings/730/G8">от 5 ₽</div>
        </div></a></div>`);
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const watcher = makeWatcher();
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch, lingerMs: 0,
    });
    watcher.trigger();
    await tick();
    const listbox = document.querySelector('[role="listbox"]')!;
    expect(listbox.querySelector('.booster-skins-badge-skeleton')).not.toBeNull();
    expect(listbox.querySelector('.booster-skins-badge')).not.toBeNull();
    cleanup?.();
    await tick();
    expect(listbox.querySelector('.booster-skins-badge-skeleton')).not.toBeNull();
    expect(listbox.querySelector('.booster-skins-badge')).not.toBeNull();
  });
});

describe('mountSearchPage: hydration gate', () => {
  const tag = (el: Element): void => { (el as unknown as Record<string, unknown>)['__reactFiber$t'] = {}; };

  test('rows that came after the first run gave up are decorated once React owns them', async () => {
    installDom('<script id="valve-ssr-data"></script><div class="grid"></div>');
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const watcher = makeWatcher();
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch, rowTimeoutMs: 20,
    });
    // Late server markup React has not claimed yet: hands off.
    document.querySelector('.grid')!.innerHTML = ROWS_HTML;
    watcher.trigger();
    await tick();
    expect(calls).toHaveLength(0);
    expect(document.querySelector('.booster-skins-badge-skeleton')).toBeNull();

    for (const el of rows()) tag(el);
    watcher.trigger();
    await waitFor(() => badges().length === 1);
    expect(calls).toHaveLength(1);
    cleanup?.();
  });
});

describe('mountSearchPage: filter budget while answers are pending', () => {
  test('a spent budget holds Steam back even while the last answers are still coming in', async () => {
    const { AUTO_SCAN_ROWS } = await import('../src/pages/search');
    const names = new Map<string, string>();
    let html = '';
    for (let i = 0; i < AUTO_SCAN_ROWS; i += 1) {
      names.set(`G${i}`, `Sticker | n${i}`);
      html += `<a href="https://steamcommunity.com/market/listings/730/G${i}"><div>G${i}</div><span>От 3 ₽</span></a>`;
    }
    installDom(`<div class="layout"><div class="filters"><span>Фильтры</span><div role="checkbox"></div></div>
      <div class="results"><div class="grid">${html}<div class="sentinel"></div></div></div></div>`);
    const { ssr } = makeSsr(names);
    let release!: (v: Record<string, SummaryEntry>) => void;
    const api = {
      getSummary: () => new Promise<Record<string, SummaryEntry>>((r) => { release = r; }),
    } as unknown as SkinsApi;
    const mounting = mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      storage: { getItem: () => '1', setItem: () => {} }, inView: () => true, nudgeLoadMore: () => {},
    });
    await waitFor(() => typeof release === 'function');
    const status = document.getElementById('booster-skins-only-ours-status')!;
    expect(status.getAttribute('data-kind')).toBe('searching');
    expect(status.hasAttribute('data-hold')).toBe(true);
    // Steam's trigger is not rendered: its observer cannot fire.
    const sentinel = document.querySelector('.sentinel')!;
    expect(sentinel.hasAttribute('data-sb-skins-hold')).toBe(true);
    release({});
    const cleanup = await mounting;
    expect(status.getAttribute('data-kind')).toBe('paused');
    expect(sentinel.hasAttribute('data-sb-skins-hold')).toBe(true);
    // «Искать дальше» lets Steam load again.
    status.querySelector('button')!.dispatchEvent(new Event('click', { bubbles: true }));
    expect(sentinel.hasAttribute('data-sb-skins-hold')).toBe(false);
    cleanup?.();
    expect(sentinel.hasAttribute('data-sb-skins-hold')).toBe(false);
  });
});

describe('mountSearchPage: filters, pacing and failures', () => {
  const AWP = 'AWP | Asiimov (Field-Tested)';
  const row = (bucket: string, price: string): string =>
    `<a href="https://steamcommunity.com/market/listings/730/${bucket}"><div>${bucket}</div><span>${price}</span></a>`;
  const page = (rowsHtml: string): string => `
    <div class="layout">
      <div class="filters"><span>Фильтры</span><div role="checkbox"></div></div>
      <div class="results"><div class="grid">${rowsHtml}<div class="sentinel"></div></div><div class="steam-spinner"></div></div>
    </div>`;
  const status = (): HTMLElement | null => document.getElementById('booster-skins-only-ours-status');
  const sentinel = (): Element => document.querySelector('.sentinel')!;
  const on = { getItem: () => '1', setItem: () => {} };

  test('an in-search url change (filters, sort, view) does not ask again for rows already answered', async () => {
    const urls = makeUrlSource();
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const watcher = makeWatcher();
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch, onUrlChange: urls.source,
    });
    expect(calls).toHaveLength(1);

    urls.fire(`${SEARCH_URL}&category_730_Type%5B%5D=tag_CSGO_Type_Pistol`);
    // React re-renders the same item into a fresh row.
    document.body.innerHTML = ROWS_HTML;
    watcher.trigger();
    await waitFor(() => badges(rowByBucket('G1')).length === 1);
    expect(calls).toHaveLength(1);
    cleanup?.();
  });

  test('while rows wait for their answers Steam\'s trigger is held: no new page before they are in', async () => {
    installDom(page(row('G1', 'От 9 000 ₽') + row('G2', 'От 500 ₽')));
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME], ['G2', AWP]]));
    let release!: (v: Record<string, SummaryEntry>) => void;
    const api = {
      getSummary: () => new Promise<Record<string, SummaryEntry>>((r) => { release = r; }),
    } as unknown as SkinsApi;
    const nudges: HTMLElement[] = [];
    const mounting = mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, storage: on,
      inView: (t) => !t.hasAttribute('data-sb-skins-hold'), nudgeLoadMore: (t) => { nudges.push(t); },
    });
    await waitFor(() => typeof release === 'function');
    expect(status()!.getAttribute('data-kind')).toBe('searching');
    expect(sentinel().hasAttribute('data-sb-skins-hold')).toBe(true);
    expect(nudges).toHaveLength(0);

    release({});
    const cleanup = await mounting;
    // Answered, none ours: Steam may load the next page now.
    expect(sentinel().hasAttribute('data-sb-skins-hold')).toBe(false);
    expect(nudges).toHaveLength(1);
    cleanup?.();
  });

  test('while our status shows, Steam\'s own paging spinner after the rows is veiled', async () => {
    installDom(page(row('G1', 'От 9 000 ₽') + row('G2', 'От 500 ₽')));
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME], ['G2', AWP]]));
    let release!: (v: Record<string, SummaryEntry>) => void;
    const api = {
      getSummary: () => new Promise<Record<string, SummaryEntry>>((r) => { release = r; }),
    } as unknown as SkinsApi;
    const mounting = mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, storage: on,
      inView: () => false, nudgeLoadMore: () => {},
    });
    await waitFor(() => typeof release === 'function');
    const grid = document.querySelector('.grid')!;
    expect(status()).not.toBeNull();
    expect(grid.hasAttribute('data-sb-skins-veil')).toBe(true);
    const css = document.getElementById('booster-skins-only-ours-style')!.textContent!;
    expect(css).toContain('[data-sb-skins-veil] + div');

    release({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } });
    const cleanup = await mounting;
    expect(status()).toBeNull();
    expect(grid.hasAttribute('data-sb-skins-veil')).toBe(false);
    cleanup?.();
  });

  test('answers that keep failing say so and offer a retry, instead of «nothing found»', async () => {
    installDom(page(row('G1', 'От 9 000 ₽')));
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    let fail = true;
    const { api, calls } = makeApi(() => (fail ? null : { [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    let clock = 0;
    const timers: { cb: () => void; ms: number }[] = [];
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {}, storage: on, now: () => clock,
      schedule: (cb, ms) => {
        const t = { cb, ms };
        timers.push(t);
        return () => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); };
      },
      inView: () => true, nudgeLoadMore: () => {},
    });
    expect(calls).toHaveLength(1);
    // The floor timer retries once by itself; it fails again.
    clock = 3001;
    timers.find((t) => t.ms <= 3000)!.cb();
    await waitFor(() => calls.length === 2);
    await waitFor(() => status()?.getAttribute('data-kind') === 'failed');
    expect(status()!.textContent).toContain('Не удалось загрузить предложения SteamBooster');
    expect(sentinel().hasAttribute('data-sb-skins-hold')).toBe(true);

    fail = false;
    const retry = [...status()!.querySelectorAll('button')].find((b) => b.textContent === 'Повторить')!;
    retry.dispatchEvent(new Event('click', { bubbles: true }));
    await waitFor(() => badges(rowByBucket('G1')).length === 1);
    expect(calls).toHaveLength(3);
    cleanup?.();
  });

  test('list view: the badge goes next to Steam\'s price button, not inside it', async () => {
    installDom(`<a href="https://steamcommunity.com/market/listings/730/G1">
      <div class="name">AK-47 | Nightwish</div>
      <div class="buy"><span>В продаже: 9</span><button><span><span>От 9 000 ₽</span></span></button></div>
    </a>`);
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
    });
    const badge = badges()[0]!;
    expect(badge.closest('button')).toBeNull();
    expect(badge.previousElementSibling!.tagName).toBe('BUTTON');
    expect(badge.closest('a')).toBe(rowByBucket('G1'));
    cleanup?.();
  });
});

describe('SBP logo on cards we sell', () => {
  const CARD_ROW = `
    <a href="https://steamcommunity.com/market/listings/730/G1">
      <div style="position:relative"><div><span>Cat</span><div><span>AK-47 | Nightwish</span></div></div>
        <div>img</div><div><span>От 6 800 ₽</span></div></div>
    </a>
    <a href="https://steamcommunity.com/market/listings/730/G2">
      <div style="position:relative"><div><span>Cat</span></div><div><span>От 100 ₽</span></div></div>
    </a>`;

  test('a row that gets our badge gets the logo; a pruned badge takes it along', async () => {
    installDom(CARD_ROW);
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const watcher = makeWatcher();
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
      onUrlChange: makeUrlSource().source,
    });

    const g1 = rowByBucket('G1');
    expect(badges(g1)).toHaveLength(1);
    expect(g1.querySelectorAll('img.booster-skins-sbp')).toHaveLength(1);
    expect(g1.querySelector('.booster-skins-sbp-header')).not.toBeNull();
    // A row without our price is left alone.
    expect(rowByBucket('G2').querySelector('.booster-skins-sbp')).toBeNull();

    // React reuses the node for another item: badge and logo both go.
    g1.setAttribute('href', 'https://steamcommunity.com/market/listings/730/G9');
    watcher.trigger();
    await tick();
    expect(badges(g1)).toHaveLength(0);
    expect(g1.querySelector('.booster-skins-sbp')).toBeNull();
    expect(g1.querySelector('.booster-skins-sbp-header')).toBeNull();
    cleanup?.();
  });

  test('a list-view row (unpositioned card) gets the badge but no logo', async () => {
    installDom(CARD_ROW.replaceAll('position:relative', 'position:static'));
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
      onUrlChange: makeUrlSource().source,
    });
    expect(badges(rowByBucket('G1'))).toHaveLength(1);
    expect(document.querySelector('.booster-skins-sbp')).toBeNull();
    cleanup?.();
  });
});
