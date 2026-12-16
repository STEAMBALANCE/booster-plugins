// The home showcase's item selection: Steam's popular order, kept only where
// SteamBooster has lots, 6 + 6 alternating, cached for 10 minutes.
import { describe, expect, test } from 'bun:test';
import {
  interleave, loadShowcase, SHOWCASE_KEY, SHOWCASE_MIN_PRICE_RUB, SHOWCASE_RETRY_MS, SHOWCASE_TTL_MS,
  type ShowcaseDeps,
} from '../src/lib/showcase';
import type { PopularRow } from '../src/lib/steam-search';
import type { AppId, SummaryEntry } from '../src/lib/types';

function row(appid: AppId, name: string): PopularRow {
  return {
    appid, hashName: name, bucketGroupId: appid === 730 ? `G-${name}` : null,
    marketName: name, type: 't', nameColor: 'ffffff', iconUrl: `icon-${name}`,
    appName: appid === 730 ? 'Counter-Strike 2' : 'Dota 2', appIcon: null,
    steamCount: 77, steamPrice: `${name} ₽`,
  };
}

/** Steam's first 90 popular rows, named by 30-row slice: `cs:<slice>:<i>` / `dota:<slice>:<i>`. */
function popular(appid: AppId, count: number): PopularRow[] {
  const tag = appid === 730 ? 'cs' : 'dota';
  return Array.from({ length: count }, (_, n) => row(appid, `${tag}:${Math.floor(n / 30)}:${n % 30}`));
}

interface Harness {
  deps: ShowcaseDeps;
  /** Steam requests: [appid, count]. */
  rowCalls: Array<[AppId, number]>;
  /** Backend summary requests: appid and the slice of their first name. */
  summaryCalls: Array<[AppId, string]>;
  store: Map<string, string>;
  setNow(ms: number): void;
}

/** `ours`: names with lots. */
function harness(ours: Iterable<string>, overrides: Partial<ShowcaseDeps> = {}): Harness {
  const owned = new Set(ours);
  const rowCalls: Array<[AppId, number]> = [];
  const summaryCalls: Array<[AppId, string]> = [];
  const store = new Map<string, string>();
  let now = 1_000_000;
  const h: Harness = {
    rowCalls,
    summaryCalls,
    store,
    setNow(ms) { now = ms; },
    deps: {
      paymentId: 'pk-sbp',
      apps: new Set<AppId>([730, 570]),
      fetchRows: async (appid, count) => { rowCalls.push([appid, count]); return popular(appid, count); },
      getSummary: async (appid, names) => {
        summaryCalls.push([appid, names[0]!.split(':').slice(0, 2).join(':')]);
        const out: Record<string, SummaryEntry> = {};
        for (const name of names) if (owned.has(name)) out[name] = { minPriceRub: name.length * 10, count: 2 };
        return out;
      },
      storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); } },
      now: () => now,
      ...overrides,
    },
  };
  return h;
}

const names = (tag: string, pageNo: number, count: number): string[] =>
  Array.from({ length: count }, (_, i) => `${tag}:${pageNo}:${i}`);

describe('interleave', () => {
  test('alternates starting with CS2', () => {
    const cs = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'];
    const dota = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'];
    expect(interleave(cs, dota)).toEqual(['c1', 'd1', 'c2', 'd2', 'c3', 'd3', 'c4', 'd4', 'c5', 'd5', 'c6', 'd6']);
  });

  test('fills a short game from the other, never more than 12', () => {
    const cs = Array.from({ length: 13 }, (_, i) => `c${i + 1}`);
    expect(interleave(cs.slice(0, 8), ['d1', 'd2', 'd3']))
      .toEqual(['c1', 'd1', 'c2', 'd2', 'c3', 'd3', 'c4', 'c5', 'c6', 'c7', 'c8']);
    expect(interleave(cs, [])).toEqual(cs.slice(0, 12));
    expect(interleave(['c1'], Array.from({ length: 13 }, (_, i) => `d${i + 1}`)))
      .toEqual(['c1', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8', 'd9', 'd10', 'd11']);
  });
});

describe('loadShowcase', () => {
  test('a row is ours when any name of its group has lots', async () => {
    const weapon = row(730, 'AK-47 | Slate (Field-Tested)');
    const h = harness(['StatTrak™ AK-47 | Slate (Minimal Wear)', 'AK-47 | Slate (Battle-Scarred)'], {
      apps: new Set<AppId>([730]),
      fetchRows: async () => [weapon],
    });
    const items = await loadShowcase(h.deps);
    expect(items).toHaveLength(1);
    const item = items[0]!;
    expect(item.hashName).toBe(weapon.hashName);
    expect(item.count).toBe(4);
    expect(item.minPriceRub).toBe('AK-47 | Slate (Battle-Scarred)'.length * 10);
    expect(item.href).toBe(`https://steamcommunity.com/market/listings/730/${weapon.bucketGroupId}`);
    expect(item.image).toBe(`https://community.steamstatic.com/economy/image/${weapon.iconUrl}`);
  });

  test('one Steam request of 90 per game; the backend is asked 30 rows at a time until 6 are ours', async () => {
    const h = harness([
      ...names('cs', 0, 6),
      ...names('dota', 0, 2), ...names('dota', 1, 1), ...names('dota', 2, 1),
    ]);
    const items = await loadShowcase(h.deps);
    expect(h.rowCalls).toContainEqual([730, 90]);
    expect(h.rowCalls).toContainEqual([570, 90]);
    expect(h.rowCalls).toHaveLength(2);
    expect(h.summaryCalls.filter(([a]) => a === 730).map(([, s]) => s)).toEqual(['cs:0']);
    expect(h.summaryCalls.filter(([a]) => a === 570).map(([, s]) => s)).toEqual(['dota:0', 'dota:1', 'dota:2']);
    expect(items.map((i) => i.hashName)).toEqual([
      'cs:0:0', 'dota:0:0', 'cs:0:1', 'dota:0:1', 'cs:0:2', 'dota:1:0', 'cs:0:3', 'dota:2:0',
      'cs:0:4', 'cs:0:5',
    ]);
  });

  test('items ours from under 10 ₽ are left out and do not count towards the 6', async () => {
    const cheap = new Set(['cs:0:0', 'cs:0:2']);
    const ours = new Set([...names('cs', 0, 7), 'cs:1:0', 'cs:1:1']);
    const h = harness([], { apps: new Set<AppId>([730]) });
    h.deps.getSummary = async (appid, list) => {
      h.summaryCalls.push([appid, list[0]!.split(':').slice(0, 2).join(':')]);
      const out: Record<string, SummaryEntry> = {};
      for (const name of list) {
        if (ours.has(name)) out[name] = { minPriceRub: cheap.has(name) ? 9.99 : 10, count: 1 };
      }
      return out;
    };
    const items = await loadShowcase(h.deps);
    expect(SHOWCASE_MIN_PRICE_RUB).toBe(10);
    expect(h.summaryCalls.map(([, s]) => s)).toEqual(['cs:0', 'cs:1']);
    expect(items.map((i) => i.hashName)).toEqual([
      'cs:0:1', 'cs:0:3', 'cs:0:4', 'cs:0:5', 'cs:0:6', 'cs:1:0',
      'cs:1:1', // no Dota 2: the scanned page's extra fills its place
    ]);
  });

  test('a cache holding an item under 10 ₽ (an older build) is scanned again', async () => {
    const h = harness(names('cs', 0, 6), { apps: new Set<AppId>([730]) });
    const first = await loadShowcase(h.deps);
    const stale = JSON.parse(h.store.get(SHOWCASE_KEY)!) as { items: Array<{ minPriceRub: number }> };
    stale.items[0]!.minPriceRub = 4;
    h.store.set(SHOWCASE_KEY, JSON.stringify(stale));
    expect(await loadShowcase(h.deps)).toEqual(first);
    expect(h.rowCalls).toHaveLength(2);
  });

  test("items carry Steam's count and price; a cache without them (an older build) is scanned again", async () => {
    const h = harness(names('cs', 0, 6), { apps: new Set<AppId>([730]) });
    const first = await loadShowcase(h.deps);
    expect([first[0]!.steamCount, first[0]!.steamPrice]).toEqual([77, 'cs:0:0 ₽']);
    const stale = JSON.parse(h.store.get(SHOWCASE_KEY)!) as { items: Array<Record<string, unknown>> };
    for (const it of stale.items) { delete it['steamCount']; delete it['steamPrice']; }
    h.store.set(SHOWCASE_KEY, JSON.stringify(stale));
    expect(await loadShowcase(h.deps)).toEqual(first);
    expect(h.rowCalls).toHaveLength(2);
  });

  test('extras of a scanned page fill the other game', async () => {
    const h = harness([...names('cs', 0, 9), ...names('dota', 2, 3)]);
    const items = await loadShowcase(h.deps);
    expect(h.summaryCalls.filter(([a]) => a === 730).map(([, s]) => s)).toEqual(['cs:0']);
    expect(items.map((i) => i.hashName)).toEqual([
      'cs:0:0', 'dota:2:0', 'cs:0:1', 'dota:2:1', 'cs:0:2', 'dota:2:2',
      'cs:0:3', 'cs:0:4', 'cs:0:5', 'cs:0:6', 'cs:0:7', 'cs:0:8',
    ]);
  });

  test('only games on sale are scanned', async () => {
    const h = harness(names('cs', 0, 6), { apps: new Set<AppId>([730]) });
    await loadShowcase(h.deps);
    expect(h.rowCalls.some(([a]) => a === 570)).toBe(false);
  });

  test('the cache follows game availability even with the same payment id', async () => {
    const h = harness([...names('cs', 0, 6), ...names('dota', 0, 6)]);
    await loadShowcase(h.deps);
    const cs = await loadShowcase({ ...h.deps, apps: new Set<AppId>([730]) });
    expect(cs.length).toBeGreaterThan(0);
    expect(cs.every((item) => item.appid === 730)).toBe(true);
    expect(await loadShowcase(h.deps)).toHaveLength(12);
  });

  test('cache hit skips the network until it expires or the payment id changes', async () => {
    const h = harness([...names('cs', 0, 6), ...names('dota', 0, 6)]);
    const first = await loadShowcase(h.deps);
    expect(first).toHaveLength(12);
    const calls = h.rowCalls.length;
    const summaries = h.summaryCalls.length;

    h.setNow(1_000_000 + SHOWCASE_TTL_MS - 1);
    expect(await loadShowcase(h.deps)).toEqual(first);
    expect(h.rowCalls.length).toBe(calls);
    expect(h.summaryCalls.length).toBe(summaries);

    expect(await loadShowcase({ ...h.deps, paymentId: 'other-sbp' })).toHaveLength(12);
    expect(h.rowCalls.length).toBeGreaterThan(calls);

    const afterOther = h.rowCalls.length;
    h.setNow(1_000_000 + 2 * SHOWCASE_TTL_MS + 1);
    await loadShowcase(h.deps);
    expect(h.rowCalls.length).toBeGreaterThan(afterOther);
  });

  test('an empty complete result is cached', async () => {
    const h = harness([]);
    expect(await loadShowcase(h.deps)).toEqual([]);
    expect(h.store.has(SHOWCASE_KEY)).toBe(true);
    const calls = h.rowCalls.length;
    expect(await loadShowcase(h.deps)).toEqual([]);
    expect(h.rowCalls.length).toBe(calls);
  });

  test('a failed summary keeps what was found; it is reused, not rescanned, for a minute', async () => {
    const h = harness([...names('cs', 0, 2), ...names('cs', 1, 5), ...names('dota', 0, 6)]);
    const getSummary = h.deps.getSummary;
    h.deps.getSummary = async (appid, list, paymentId) =>
      (list.some((n) => n.startsWith('cs:1:')) ? null : getSummary(appid, list, paymentId));
    const items = await loadShowcase(h.deps);
    expect(items.filter((i) => i.appid === 730).map((i) => i.hashName)).toEqual(['cs:0:0', 'cs:0:1']);
    expect(items.filter((i) => i.appid === 570)).toHaveLength(6);

    const steam = h.rowCalls.length;
    const backend = h.summaryCalls.length;
    h.setNow(1_000_000 + SHOWCASE_RETRY_MS - 1);
    expect(await loadShowcase(h.deps)).toEqual(items);
    expect(h.rowCalls.length).toBe(steam);
    expect(h.summaryCalls.length).toBe(backend);

    h.setNow(1_000_000 + SHOWCASE_RETRY_MS);
    await loadShowcase(h.deps);
    expect(h.rowCalls.length).toBeGreaterThan(steam);
  });

  test('a failed Steam request is not repeated for a minute', async () => {
    const h = harness(names('dota', 0, 6), {
      fetchRows: async (appid, count) => { h.rowCalls.push([appid, count]); return appid === 730 ? null : popular(appid, count); },
    });
    expect(await loadShowcase(h.deps)).toHaveLength(6);
    const steam = h.rowCalls.length;
    h.setNow(1_000_000 + 30_000);
    expect(await loadShowcase(h.deps)).toHaveLength(6);
    expect(h.rowCalls.length).toBe(steam);
  });

  test('storage errors and malformed cache are ignored', async () => {
    const h = harness(names('cs', 0, 6), {
      storage: { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); } },
    });
    expect(await loadShowcase(h.deps)).toHaveLength(6);

    const bad = harness(names('cs', 0, 6));
    bad.store.set(SHOWCASE_KEY, '{not json');
    expect(await loadShowcase(bad.deps)).toHaveLength(6);
    bad.store.set(SHOWCASE_KEY, JSON.stringify({ at: 1_000_000, paymentId: 'pk-sbp', items: [{ junk: true }] }));
    expect(await loadShowcase(bad.deps)).toHaveLength(6);
  });
});
