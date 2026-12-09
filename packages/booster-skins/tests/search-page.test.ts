// strings-allow-cyrillic: file — the row fixtures carry Steam's native RU price
// label («От … ₽»), which is exactly what the page module anchors on.
//
// The search/catalog page may only decorate a row when BOTH the exact
// market_hash_name (from Steam's own SSR query state) and a backend summary
// entry exist for it. Everything else stays untouched: no guessing, no badge,
// no request. Badges live inside Steam's native <a>, so a click follows the
// native link.

import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { PageContext } from '@steambalance/booster-framework/api-types';
import type { SsrMapService } from '../src/lib/ssr-map';
import type { AppId, SkinsApi, SummaryEntry } from '../src/lib/types';
import { mountSearchPage } from '../src/pages/search';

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
  fire(url: string): void;
  unsubscribes(): number;
  subscribers(): number;
}

/** Minimal `sb.context.onUrlChange` stand-in (the page reads the global `sb`). */
function installSb(): UrlStub {
  const subs = new Set<(url: string) => void>();
  let unsubscribes = 0;
  (globalThis as unknown as { sb: unknown }).sb = {
    context: {
      onUrlChange(cb: (url: string) => void): () => void {
        subs.add(cb);
        return () => {
          if (subs.delete(cb)) unsubscribes += 1;
        };
      },
    },
  };
  return {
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
  summary: (appid: AppId, names: readonly string[]) => Record<string, SummaryEntry>,
): { api: SkinsApi; calls: SummaryCall[] } {
  const calls: SummaryCall[] = [];
  const api = {
    getPaymentId: async () => 'pk-sbp',
    getServiceItem: async () => 12656,
    getSummary: async (
      appid: AppId, names: readonly string[], paymentId: string,
    ): Promise<Record<string, SummaryEntry>> => {
      calls.push({ appid, names: [...names], paymentId });
      return summary(appid, names);
    },
    getLots: async () => null,
    createOrder: async () => ({ kind: 'transport', message: 'unused' }),
  } as unknown as SkinsApi;
  return { api, calls };
}

function makeSsr(names: Map<string, string>): {
  ssr: SsrMapService;
  loaded: () => number;
  refreshed: () => number;
  order: string[];
} {
  const order: string[] = [];
  let loaded = 0;
  let refreshed = 0;
  const ssr = {
    async ensureLoaded(): Promise<void> {
      loaded += 1;
      order.push('ensureLoaded');
    },
    searchNames: () => names,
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

beforeEach(() => {
  installDom(ROWS_HTML);
});

describe('mountSearchPage', () => {
  test('decorates only rows whose exact hash name resolves', async () => {
    installSb();
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({
      [HASH_NAME]: { minPriceRub: 6800, count: 3 },
    }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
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

    cleanup?.();
  });

  test('badge sits inside the native row anchor so a click follows the link', async () => {
    installSb();
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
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
    installSb();

    const names = new Map<string, string>(many.map((name, i) => [`G${i}`, name]));
    names.set('D1', 'Dota item (Factory New)');
    const { ssr } = makeSsr(names);
    const { api, calls } = makeApi((_appid, requested) =>
      Object.fromEntries(requested.map((name) => [name, { minPriceRub: 10, count: 1 }])));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
    });

    expect(calls.map((call) => call.appid)).toEqual([730, 730, 570]);
    expect(calls[0]!.names).toHaveLength(100);
    expect(calls[1]!.names).toHaveLength(1);
    expect(calls[2]!.names).toEqual(['Dota item (Factory New)']);
    expect(badges()).toHaveLength(102);

    cleanup?.();
  });

  test('renders no badge when the backend has no lots for the name', async () => {
    installSb();
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({}));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
    });

    expect(calls).toHaveLength(1);
    expect(badges()).toHaveLength(0);
    expect(document.getElementById('booster-skins-badge-style')).toBeNull();

    cleanup?.();
  });

  test('renders no badge when the summary request fails', async () => {
    installSb();
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => {
      throw new Error('boom');
    });

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
    });

    expect(calls).toHaveLength(1);
    expect(badges()).toHaveLength(0);

    cleanup?.();
  });

  test('re-decorates new rows from the DOM watcher without re-requesting known names', async () => {
    installSb();
    const names = new Map([['G1', HASH_NAME], ['G3', 'AWP | Asiimov (Field-Tested)']]);
    const { ssr } = makeSsr(names);
    const { api, calls } = makeApi((_appid, requested) => Object.fromEntries(
      requested.map((name) => [name, { minPriceRub: 42, count: 7 }]),
    ));

    let trigger: (() => void) | null = null;
    const cleanup = await mountSearchPage(makePage().page, {
      api,
      ssr,
      paymentId: 'pk-sbp',
      watchDom: (cb) => {
        trigger = cb;
        return () => { trigger = null; };
      },
    });
    expect(calls).toHaveLength(1);

    // React re-render: a new row appears, the old one keeps its badge.
    const added = document.createElement('a');
    added.setAttribute('href', 'https://steamcommunity.com/market/listings/730/G3');
    added.innerHTML = '<div>AWP | Asiimov</div><span>От 500 ₽</span>';
    document.body.appendChild(added);

    trigger!();
    await waitFor(() => badges(rowByBucket('G3')).length === 1);

    expect(calls).toHaveLength(2);
    expect(calls[1]!.names).toEqual(['AWP | Asiimov (Field-Tested)']);
    expect(badges()).toHaveLength(2);

    // Another watcher tick must not re-request anything nor duplicate badges.
    trigger!();
    await tick();
    trigger!();
    await tick();
    expect(calls).toHaveLength(2);
    expect(badges()).toHaveLength(2);

    cleanup?.();
  });

  test('url change clears badges, refreshes the ssr map and re-fetches', async () => {
    const sbStub = installSb();
    const { ssr, refreshed, order } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
    });
    const firstBadge = badges(rowByBucket('G1'))[0]!;
    expect(calls).toHaveLength(1);

    sbStub.fire(PAGE_2_URL);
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
    const sbStub = installSb();
    const { ssr, refreshed } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
    });

    sbStub.fire(SEARCH_URL);
    await tick();
    await tick();

    expect(calls).toHaveLength(1);
    expect(refreshed()).toBe(0);
    expect(badges()).toHaveLength(1);

    cleanup?.();
  });

  test('leaves a non-search url to the page router', async () => {
    const sbStub = installSb();
    const { ssr, refreshed } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
    });

    sbStub.fire('https://steamcommunity.com/market/listings/730/G1');
    await tick();
    await tick();

    expect(calls).toHaveLength(1);
    expect(refreshed()).toBe(0);

    cleanup?.();
  });

  test('teardown removes badges, styles, the watcher and the url subscription', async () => {
    const sbStub = installSb();
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    let watcherStops = 0;
    const cleanup = await mountSearchPage(makePage().page, {
      api,
      ssr,
      paymentId: 'pk-sbp',
      watchDom: () => () => { watcherStops += 1; },
    });

    expect(badges()).toHaveLength(1);
    expect(document.getElementById('booster-skins-badge-style')).not.toBeNull();
    expect(sbStub.subscribers()).toBe(1);

    cleanup!();

    expect(badges()).toHaveLength(0);
    expect(rowByBucket('G1').dataset['sbSkinsName']).toBeUndefined();
    expect(document.getElementById('booster-skins-badge-style')).toBeNull();
    expect(watcherStops).toBe(1);
    expect(sbStub.unsubscribes()).toBe(1);

    // A url change after teardown must not resurrect anything.
    sbStub.fire(PAGE_2_URL);
    await tick();
    expect(badges()).toHaveLength(0);
  });

  test('does nothing without an sbp payment id', async () => {
    const sbStub = installSb();
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const cleanup = await mountSearchPage(makePage().page, {
      api, ssr, paymentId: '', watchDom: () => () => {},
    });

    expect(cleanup).toBeUndefined();
    expect(calls).toHaveLength(0);
    expect(badges()).toHaveLength(0);
    expect(sbStub.subscribers()).toBe(0);
  });

  test('makes no request when the mount is aborted before any row exists', async () => {
    installDom('');
    installSb();
    const { ssr, loaded } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const { page, abort } = makePage();
    const pending = mountSearchPage(page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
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
    installSb();
    const { ssr } = makeSsr(new Map([['G1', HASH_NAME]]));
    const { api, calls } = makeApi(() => ({ [HASH_NAME]: { minPriceRub: 6800, count: 3 } }));

    const pending = mountSearchPage(makePage().page, {
      api, ssr, paymentId: 'pk-sbp', watchDom: () => () => {},
    });
    await tick();
    document.body.innerHTML = ROWS_HTML;

    const cleanup = await pending;
    expect(calls).toHaveLength(1);
    expect(badges(rowByBucket('G1'))).toHaveLength(1);

    cleanup?.();
  });
});
