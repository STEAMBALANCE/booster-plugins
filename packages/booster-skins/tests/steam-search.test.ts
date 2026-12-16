// Steam's popular-sorted market search, read through the same query action
// the React search page pages with (`/market/actions?q=Search`).
import { describe, expect, test } from 'bun:test';
import {
  fetchPopular, parseSearchAction, rowHref, rowImage,
} from '../src/lib/steam-search';
import { ECON_IMAGE_BASE } from '../src/urls';
import cs2 from './fixtures/steam-search-action-730.json';
import dota from './fixtures/steam-search-action-570.json';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe('parseSearchAction', () => {
  test('maps a CS2 result', () => {
    const rows = parseSearchAction(cs2, 730)!;
    expect(rows).toHaveLength(3);
    const weapon = rows[1]!;
    expect(weapon.appid).toBe(730);
    expect(weapon.hashName).toBe('AK-47 | Slate (Field-Tested)');
    expect(weapon.bucketGroupId).toBe('G1807208B083004');
    expect(weapon.marketName.length).toBeGreaterThan(0);
    expect(weapon.type.length).toBeGreaterThan(0);
    expect(weapon.nameColor).toBe('8847ff');
    expect(weapon.iconUrl.length).toBeGreaterThan(20);
    expect(weapon.appName).toBe('Counter-Strike 2');
    expect(weapon.appIcon).toStartWith('https://');
    // What Steam's own card prints: «В продаже: N шт.», «От <price>».
    expect(weapon.steamCount).toBe(9196);
    expect(weapon.steamPrice).toBe('3,95\u00a0$'); // Steam's NBSP
  });

  test("Steam's count and price are null when missing or malformed", () => {
    const body = clone(cs2) as { data: { results: Array<Record<string, unknown>> } };
    delete body.data.results[0]!['cSellOrders'];
    body.data.results[0]!['strMinSellSubtotal'] = '';
    body.data.results[1]!['cSellOrders'] = -3;
    const rows = parseSearchAction(body, 730)!;
    expect([rows[0]!.steamCount, rows[0]!.steamPrice]).toEqual([null, null]);
    expect(rows[1]!.steamCount).toBeNull();
  });

  test('keys Dota rows by name', () => {
    const rows = parseSearchAction(dota, 570)!;
    expect(rows).toHaveLength(2);
    const row = rows[0]!;
    expect(row.bucketGroupId).toBeNull();
    expect(rowHref(row)).toBe(
      `https://steamcommunity.com/market/listings/570/${encodeURIComponent(row.hashName)}`,
    );
  });

  test('rowHref uses the bucket id for CS2, rowImage the economy image base', () => {
    const row = parseSearchAction(cs2, 730)![1]!;
    expect(rowHref(row)).toBe('https://steamcommunity.com/market/listings/730/G1807208B083004');
    expect(rowImage(row)).toBe(`${ECON_IMAGE_BASE}${row.iconUrl}`);
  });

  test('rejects bad shapes', () => {
    expect(parseSearchAction(null, 730)).toBeNull();
    expect(parseSearchAction({}, 730)).toBeNull();
    expect(parseSearchAction({ data: { eResult: 2, results: [] } }, 730)).toBeNull();
    expect(parseSearchAction({ data: { eResult: 1 } }, 730)).toBeNull();
  });

  test('skips results without a name or of another game', () => {
    const body = clone(cs2) as { data: { results: Record<string, unknown>[] } };
    const [first, second, third] = body.data.results;
    delete first!['strHash'];
    delete (first!['asset_description'] as Record<string, unknown>)['market_hash_name'];
    (second!['asset_description'] as Record<string, unknown>)['appid'] = 570;
    const rows = parseSearchAction(body, 730)!;
    expect(rows.map((r) => r.hashName)).toEqual([third!['strHash'] as string]);
  });
});

describe('fetchPopular', () => {
  test("sends Steam's query action", async () => {
    let seen: { url: URL; init: RequestInit | undefined } | null = null;
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      seen = { url: new URL(String(input)), init };
      return new Response(JSON.stringify(dota), { status: 200 });
    }) as typeof fetch;
    const rows = await fetchPopular(570, 90, fetchImpl);
    expect(rows).toHaveLength(2);
    expect(seen!.url.origin).toBe('https://steamcommunity.com');
    expect(seen!.url.pathname).toBe('/market/actions');
    expect(seen!.url.searchParams.get('q')).toBe('Search');
    expect(JSON.parse(seen!.url.searchParams.get('qp')!)).toEqual([
      { appid: 570, filters: {}, accessoryFilters: {}, start: 0, count: 90 },
    ]);
    expect(new Headers(seen!.init?.headers).get('x-valve-request-type')).toBe('queryAction');
    expect(seen!.init?.redirect).toBe('manual');
  });

  test('returns null on failure, never throws', async () => {
    const answers: Array<() => Promise<Response>> = [
      () => Promise.reject(new Error('offline')),
      async () => new Response('nope', { status: 500 }),
      async () => new Response('<html>', { status: 200 }),
      async () => {
        const response = new Response(null, { status: 200 });
        Object.defineProperty(response, 'type', { value: 'opaqueredirect' });
        return response;
      },
    ];
    for (const answer of answers) {
      const fetchImpl = (() => answer()) as unknown as typeof fetch;
      expect(await fetchPopular(730, 90, fetchImpl)).toBeNull();
    }
  });
});
