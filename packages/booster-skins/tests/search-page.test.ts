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
import { mountSearchPage, parseSteamPrice, shouldShowBadge } from '../src/pages/search';
import type { UrlChangeSource } from '../src/pages/search';
import { searchRow } from './fixtures/steam-market';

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
  summary: (appid: AppId, names: readonly string[], call: number) => Record<string, SummaryEntry>,
): { api: SkinsApi; calls: SummaryCall[] } {
  const calls: SummaryCall[] = [];
  const api = {
    getPaymentId: async () => 'pk-sbp',
    getServiceItem: async () => 12656,
    getSummary: async (
      appid: AppId, names: readonly string[], paymentId: string,
    ): Promise<Record<string, SummaryEntry>> => {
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

    expect(calls).toEqual([{ appid: 730, names: [HASH_NAME], paymentId: 'pk-sbp' }]);

    const g1 = rowByBucket('G1');
    const badge = badges(g1)[0];
    expect(badge).toBeDefined();
    expect(badge!.textContent).toContain('6800');
    expect(badge!.getAttribute('title')).toContain('3');
    expect(g1.dataset['sbSkinsName']).toBe(HASH_NAME);

    // The unresolved row is left exactly as Steam rendered it.
    expect(badges(rowByBucket('G2'))).toHaveLength(0);
    expect(rowByBucket('G2').dataset['sbSkinsName']).toBeUndefined();
    expect(refreshed()).toBe(0);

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

  test('groups names by appid and chunks at 100 per group', async () => {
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

    expect(calls.map((call) => call.appid)).toEqual([730, 730, 570]);
    expect(calls[0]!.names).toHaveLength(100);
    expect(calls[1]!.names).toHaveLength(1);
    expect(calls[2]!.names).toEqual(['Dota item (Factory New)']);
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

  test('renders no badge when the backend has no lots, and retries after the floor', async () => {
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

    // A name the backend did not answer for must NOT be negatively cached:
    // the real client resolves to `{}` on transport/non-ok/bad-envelope, so an
    // absent name is indistinguishable from a failure. A mutation burst within
    // 3 s must not re-request it, though.
    watcher.trigger();
    await tick();
    expect(calls).toHaveLength(1);

    clock = 3001;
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
    expect(calls[1]!.names).toEqual(['AWP | Asiimov (Field-Tested)']);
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

  test('cached summaries still decorate during the request floor', async () => {
    let clock = 0;
    const names = new Map([
      ['G1', HASH_NAME],
      ['G2', 'AWP | Asiimov (Field-Tested)'],
      ['G3', HASH_NAME],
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

    clock = 1000;
    watcher.trigger();
    await waitFor(() => badges(rowByBucket('G3')).length === 1);
    // The unanswered G2 batch was floored; the cached G3 badge still appeared.
    expect(calls).toHaveLength(1);

    clock = 3001;
    watcher.trigger();
    await waitFor(() => calls.length === 2);
    expect(calls[1]!.names).toEqual(['AWP | Asiimov (Field-Tested)']);

    cleanup?.();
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

  test('url change clears badges, refreshes the ssr map and re-fetches', async () => {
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
    await waitFor(() => calls.length === 2);

    expect(refreshed()).toBe(1);
    // refresh() must land before the new ensureLoaded() so a stale window.SSR
    // cannot repopulate the map.
    expect(order).toEqual(['ensureLoaded', 'refresh', 'ensureLoaded']);
    expect(firstBadge.isConnected).toBe(false);
    expect(badges()).toHaveLength(1);
    expect(badges(rowByBucket('G1'))[0]).not.toBe(firstBadge);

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

  test('teardown removes badges, styles, the watcher and the url subscription', async () => {
    const urls = makeUrlSource();
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));
    const watcher = makeWatcher();

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: watcher.watch,
      onUrlChange: urls.source,
    });

    expect(badges()).toHaveLength(1);
    expect(document.getElementById('booster-skins-badge-style')).not.toBeNull();
    expect(urls.subscribers()).toBe(1);

    cleanup!();

    expect(badges()).toHaveLength(0);
    expect(rowByBucket('G1').dataset['sbSkinsName']).toBeUndefined();
    expect(document.getElementById('booster-skins-badge-style')).toBeNull();
    expect(watcher.stops()).toBe(1);
    expect(urls.unsubscribes()).toBe(1);

    // Nothing may resurrect after teardown — not a url change, not a mutation.
    urls.fire(PAGE_2_URL);
    watcher.trigger();
    await tick();
    expect(badges()).toHaveLength(0);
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

  for (const label of ['Starting at: $1.23', 'From $1.23', '1,23 USD']) {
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

  for (const name of ['Sticker | Try Hard 2020', '\u0420\u0443\u0431\u0438\u043d 2', '\u0413\u0440\u0443\u0431\u0430\u044f 2 Pen']) {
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
