// The SSR map service is the only place the plugin reads Steam's internal
// query state. Every case here must degrade to an empty map / null instead of
// throwing, and only exact `market_hash_name` values may come back.

import { describe, expect, test } from 'bun:test';
import {
  createLiveQueryReader, createSsrMapService, extractItemDescription, extractItemVariants,
  extractSearchMap, parseQueryData,
} from '../src/lib/ssr-map';
import type { QueryState, SsrDocument } from '../src/lib/ssr-map';
import { Window } from 'happy-dom';

const hashName = 'AK-47 | Nightwish (Factory New)';

const searchQuery = JSON.stringify({ queries: [{
  queryKey: ['market_search', { appid: 730 }],
  state: { data: { pages: [{ results: [{
    strHash: hashName,
    asset_description: { market_bucket_group_id: 'G123' },
  }] }] } },
}] });

const itemQuery = JSON.stringify({ queries: [{
  queryKey: ['market', 'description', 730, 'G123'],
  state: { data: {
    market_hash_name: hashName,
    market_bucket_group_id: 'G123',
    name: hashName,
    market_name: hashName,
  } },
}] });

/** `fetchImpl` stand-in: returns `html` and counts calls. */
function fakeFetch(html: string) {
  let calls = 0;
  const impl = (async () => {
    calls += 1;
    return { ok: true, status: 200, text: async () => html };
  }) as unknown as typeof fetch;
  return { impl, calls: () => calls };
}

function scriptDocument(payload: unknown): SsrDocument {
  return {
    getElementById: (id: string) => (id === 'valve-ssr-data'
      ? { textContent: JSON.stringify(payload) }
      : null),
  };
}

describe('createSsrMapService', () => {
  test('search query data maps bucket ids to exact hash names', async () => {
    const svc = createSsrMapService({ win: { SSR: { renderContext: { queryData: searchQuery } } } });
    await svc.ensureLoaded();
    expect(svc.searchNames().get('G123')).toBe(hashName);
  });

  test('item description resolves the exact name and localized name', async () => {
    const svc = createSsrMapService({ win: { SSR: { renderContext: { queryData: itemQuery } } } });
    await svc.ensureLoaded();
    expect(svc.itemDescription(730)).toEqual({
      marketHashName: hashName,
      bucketGroupId: 'G123',
      localizedName: hashName,
    });
  });

  test('accepts queryData that is already an object', async () => {
    const svc = createSsrMapService({
      win: { SSR: { renderContext: { queryData: JSON.parse(searchQuery) } } },
    });
    await svc.ensureLoaded();
    expect(svc.searchNames().get('G123')).toBe(hashName);
  });

  test('reads the #valve-ssr-data script when window.SSR is absent', async () => {
    const svc = createSsrMapService({
      win: { document: scriptDocument({ renderContext: { queryData: searchQuery } }) },
    });
    await svc.ensureLoaded();
    expect(svc.searchNames().get('G123')).toBe(hashName);
  });

  test('falls back to a same-origin fetch parsing valve-ssr-data', async () => {
    const html = `<script type="application/json" id="valve-ssr-data">${JSON.stringify({ renderContext: { queryData: searchQuery } })}</script>`;
    const svc = createSsrMapService({
      win: {},
      fetchImpl: (async () => ({ ok: true, status: 200, text: async () => html })) as unknown as typeof fetch,
    });
    await svc.ensureLoaded();
    expect(svc.searchNames().get('G123')).toBe(hashName);
  });

  test('missing/malformed data yields empty/null, never throws', async () => {
    const svc = createSsrMapService({ win: { SSR: { renderContext: { queryData: '{' } } } });
    await svc.ensureLoaded();
    expect(svc.searchNames().size).toBe(0);
    expect(svc.itemDescription(730)).toBeNull();
  });

  test('a throwing fetch is swallowed', async () => {
    const svc = createSsrMapService({
      win: {},
      fetchImpl: (async () => { throw new Error('offline'); }) as unknown as typeof fetch,
    });
    await svc.ensureLoaded();
    expect(svc.searchNames().size).toBe(0);
    expect(svc.itemDescription(730)).toBeNull();
  });

  test('caches by location.href for 30 s and refresh() clears it', async () => {
    const html = `<script id="valve-ssr-data" type="application/json">${JSON.stringify({ renderContext: { queryData: searchQuery } })}</script>`;
    const { impl, calls } = fakeFetch(html);
    let clock = 1_000;
    const svc = createSsrMapService({
      win: { location: { href: 'https://steamcommunity.com/market/search?appid=730' } },
      fetchImpl: impl,
      now: () => clock,
    });

    await svc.ensureLoaded();
    expect(calls()).toBe(1);

    clock += 29_999;
    await svc.ensureLoaded();
    expect(calls()).toBe(1);

    clock += 2;
    await svc.ensureLoaded();
    expect(calls()).toBe(2);

    svc.refresh();
    await svc.ensureLoaded();
    expect(calls()).toBe(3);
  });

  test('refresh() forces the fetch after an SPA URL change, ignoring stale SSR', async () => {
    const staleQuery = JSON.stringify({ queries: [{
      queryKey: ['market_search', { appid: 730 }],
      state: { data: { pages: [{ results: [{
        strHash: 'Old Name',
        asset_description: { market_bucket_group_id: 'G111' },
      }] }] } },
    }] });
    const freshQuery = JSON.stringify({ queries: [{
      queryKey: ['market_search', { appid: 730 }],
      state: { data: { pages: [{ results: [{
        strHash: 'Fresh Name',
        asset_description: { market_bucket_group_id: 'G222' },
      }] }] } },
    }] });
    const html = `<script type="application/json" id="valve-ssr-data">${JSON.stringify({ renderContext: { queryData: freshQuery } })}</script>`;
    const { impl, calls } = fakeFetch(html);
    const location = { href: 'https://steamcommunity.com/market/search?appid=730&page=1' };
    const svc = createSsrMapService({
      win: { SSR: { renderContext: { queryData: staleQuery } }, location },
      fetchImpl: impl,
    });

    await svc.ensureLoaded();
    expect(svc.searchNames().get('G111')).toBe('Old Name');
    expect(calls()).toBe(0);

    location.href = 'https://steamcommunity.com/market/search?appid=730&page=2';
    svc.refresh();
    await svc.ensureLoaded();
    expect(calls()).toBe(1);
    expect(svc.searchNames().get('G222')).toBe('Fresh Name');
    expect(svc.searchNames().has('G111')).toBe(false);

    // The forced fetch is one-shot: the fresh result is cached again.
    await svc.ensureLoaded();
    expect(calls()).toBe(1);
  });
});

describe('extractSearchMap', () => {
  test('skips rows without an exact hash name; unbucketed rows key by name', () => {
    const data = parseQueryData(JSON.stringify({ queries: [{
      queryKey: ['market_search', { appid: 730 }],
      state: { data: { pages: [{ results: [
        { strHash: hashName, asset_description: { market_bucket_group_id: 'G1' } },
        { strHash: '', asset_description: { market_bucket_group_id: 'G2' } },
        { strHash: 'No bucket', asset_description: {} },
        { asset_description: { market_hash_name: 'Fallback Name', market_bucket_group_id: 'G3' } },
        { strHash: 'Missing description' },
        null,
      ] }] } },
    }] })) as QueryState;

    const map = extractSearchMap(data);
    expect([...map]).toEqual([
      ['G1', hashName],
      ['No bucket', 'No bucket'],
      ['G3', 'Fallback Name'],
    ]);
  });

  test('Dota 2 results (empty bucket id, real Steam shape) key by exact hash name', () => {
    const data = parseQueryData(JSON.stringify({ queries: [{
      queryKey: ['market_search', { appid: 570, filters: {}, price: { eCurrency: 5 }, accessoryFilters: {} }],
      state: { data: { pages: [{ results: [
        { strHash: 'Dead Reckoning Chest', asset_description: {
          appid: 570, market_hash_name: 'Dead Reckoning Chest', market_bucket_group_id: '',
        } },
        { strHash: 'Taunt: Fiendish Swag!', asset_description: {
          appid: 570, market_hash_name: 'Taunt: Fiendish Swag!', market_bucket_group_id: '',
        } },
      ] }] } },
    }] })) as QueryState;

    expect([...extractSearchMap(data)]).toEqual([
      ['Dead Reckoning Chest', 'Dead Reckoning Chest'],
      ['Taunt: Fiendish Swag!', 'Taunt: Fiendish Swag!'],
    ]);
  });
});

describe('extractItemDescription', () => {
  const multi = parseQueryData(JSON.stringify({ queries: [
    {
      queryKey: ['market', 'description', 730, 'G111'],
      state: { data: {
        market_hash_name: 'First Name',
        market_bucket_group_id: 'G111',
        name: 'First Name',
        market_name: 'First Name',
      } },
    },
    {
      queryKey: ['market', 'description', 730, 'G999'],
      state: { data: {
        market_hash_name: 'Second Name',
        market_bucket_group_id: 'G999',
        name: 'Second Name',
        market_name: 'Second Name',
      } },
    },
  ] })) as QueryState;

  test('prefers the description whose bucket matches the path', () => {
    expect(extractItemDescription(multi, 730, '/market/listings/730/G999')).toEqual({
      marketHashName: 'Second Name',
      bucketGroupId: 'G999',
      localizedName: 'Second Name',
    });
  });

  test('falls back to the first description without a path hint', () => {
    expect(extractItemDescription(multi, 730)?.marketHashName).toBe('First Name');
  });

  test('prefers the description whose name appears in a name-based path', () => {
    const data = parseQueryData(JSON.stringify({ queries: [{
      queryKey: ['market', 'description', 730, 'G1'],
      state: { data: { market_hash_name: 'Dreams & Nightmares Case', market_bucket_group_id: 'G1' } },
    }, {
      queryKey: ['market', 'description', 730, 'G2'],
      state: { data: { market_hash_name: 'Other Case', market_bucket_group_id: 'G2' } },
    }] })) as QueryState;
    expect(extractItemDescription(
      data, 730, '/market/listings/730/Dreams%20%26%20Nightmares%20Case',
    )?.marketHashName).toBe('Dreams & Nightmares Case');
  });

  test('uses market_item_search listing descriptions as a fallback', () => {
    const data = parseQueryData(JSON.stringify({ queries: [{
      queryKey: ['market_item_search', { appid: 730 }],
      state: { data: { pages: [{ results: [{
        description: {
          market_hash_name: hashName,
          market_bucket_group_id: 'G123',
          market_name: hashName,
        },
      }] }] } },
    }] })) as QueryState;
    expect(extractItemDescription(data, 730, '/market/listings/730/G123')).toEqual({
      marketHashName: hashName,
      bucketGroupId: 'G123',
      localizedName: hashName,
    });
  });

  test('rejects listing rows hydrated for another appid', () => {
    const data = parseQueryData(JSON.stringify({ queries: [{
      queryKey: ['market_item_search', { appid: 730 }],
      state: { data: { pages: [{ results: [{
        description: { market_hash_name: hashName, market_bucket_group_id: 'G123' },
      }] }] } },
    }] })) as QueryState;
    expect(extractItemDescription(data, 570)).toBeNull();
  });

  test('decodes a non-G path segment as the exact name', () => {
    const data = { queries: [] } as QueryState;
    expect(extractItemDescription(
      data, 730, '/market/listings/730/Dreams%20%26%20Nightmares%20Case',
    )).toEqual({
      marketHashName: 'Dreams & Nightmares Case',
      bucketGroupId: null,
      localizedName: 'Dreams & Nightmares Case',
    });
  });

  test('never guesses from a G path without query data', () => {
    const data = { queries: [] } as QueryState;
    expect(extractItemDescription(data, 730, '/market/listings/730/G18D2253004')).toBeNull();
  });

  test('ignores a path for another appid', () => {
    const data = { queries: [] } as QueryState;
    expect(extractItemDescription(data, 730, '/market/listings/570/Some%20Item')).toBeNull();
  });

  test('ignores a description query hydrated for another appid', () => {
    const data = parseQueryData(itemQuery) as QueryState;
    expect(extractItemDescription(data, 570)).toBeNull();
  });
});

describe('parseQueryData', () => {
  test('returns null for non-JSON and for shapes without queries', () => {
    expect(parseQueryData('{')).toBeNull();
    expect(parseQueryData('null')).toBeNull();
    expect(parseQueryData('{"queries":{}}')).toBeNull();
    expect(parseQueryData('{"renderContext":{}}')).toBeNull();
  });

  test('drops malformed query entries instead of throwing', () => {
    const data = parseQueryData(
      '{"queries":[null,1,{"queryKey":"x"},{"queryKey":["market_search"]}]}',
    );
    expect(data).not.toBeNull();
    if (!data) return;
    expect(data.queries.length).toBe(1);
    expect(data.queries[0]?.queryKey).toEqual(['market_search']);
    expect(extractSearchMap(data).size).toBe(0);
  });
});

describe('local SSR is trusted only for the hard-loaded document', () => {
  const origin = 'https://steamcommunity.com';
  const docA = `${origin}/market/listings/730/G111`;
  const docB = `${origin}/market/listings/730/G222`;
  const itemOf = (name: string, bucket: string) => JSON.stringify({ queries: [{
    queryKey: ['market', 'description', 730, bucket],
    state: { data: { market_hash_name: name, market_bucket_group_id: bucket, name, market_name: name } },
  }] });
  const htmlOf = (queryData: string) => `<script type="application/json" id="valve-ssr-data">${JSON.stringify({ renderContext: { queryData } })}</script>`;
  const searchOf = (name: string, bucket: string) => JSON.stringify({ queries: [{
    queryKey: ['market_search', { appid: 730 }],
    state: { data: { pages: [{ results: [{ strHash: name, asset_description: { market_bucket_group_id: bucket } }] }] } },
  }] });

  test('item B after SPA navigation resolves from the fetch, not window.SSR', async () => {
    const { impl, calls } = fakeFetch(htmlOf(itemOf('Item B', 'G222')));
    let fetched = '';
    const spy = (async (href: string) => { fetched = href; return impl(href); }) as unknown as typeof fetch;
    const svc = createSsrMapService({
      win: {
        SSR: { renderContext: { queryData: itemOf('Item A', 'G111') } },
        location: { href: docB, pathname: '/market/listings/730/G222' },
      },
      fetchImpl: spy,
      documentHref: () => docA,
    });
    await svc.ensureLoaded();
    expect(fetched).toBe(docB);
    expect(calls()).toBe(1);
    expect(svc.itemDescription(730)?.marketHashName).toBe('Item B');
  });

  test('without fetch the stale item A is never returned for B', async () => {
    const svc = createSsrMapService({
      win: {
        SSR: { renderContext: { queryData: itemOf('Item A', 'G111') } },
        location: { href: docB, pathname: '/market/listings/730/G222' },
      },
      documentHref: () => docA,
    });
    await svc.ensureLoaded();
    expect(svc.itemDescription(730)).toBeNull();
  });

  test('Dota name-slug page B resolves from the fetch, not item A', async () => {
    const a = `${origin}/market/listings/570/Item%20A`;
    const b = `${origin}/market/listings/570/Item%20B`;
    const dota = (name: string) => JSON.stringify({ queries: [{
      queryKey: ['market', 'description', 570, name],
      state: { data: { market_hash_name: name, market_bucket_group_id: null, name } },
    }] });
    const { impl, calls } = fakeFetch(htmlOf(dota('Item B')));
    const svc = createSsrMapService({
      win: {
        SSR: { renderContext: { queryData: dota('Item A') } },
        location: { href: b, pathname: '/market/listings/570/Item%20B' },
      },
      fetchImpl: impl,
      documentHref: () => a,
    });
    await svc.ensureLoaded();
    expect(calls()).toBe(1);
    expect(svc.itemDescription(570)?.marketHashName).toBe('Item B');
  });

  test('current href equal to the document href uses local SSR without fetching', async () => {
    const { impl, calls } = fakeFetch(htmlOf(itemOf('Item B', 'G222')));
    const svc = createSsrMapService({
      win: {
        SSR: { renderContext: { queryData: itemOf('Item A', 'G111') } },
        location: { href: `${docA}#frag`, pathname: '/market/listings/730/G111' },
      },
      fetchImpl: impl,
      documentHref: () => docA,
    });
    await svc.ensureLoaded();
    expect(calls()).toBe(0);
    expect(svc.itemDescription(730)?.marketHashName).toBe('Item A');
  });

  test('search Y after navigation from search X uses the fetched Y html', async () => {
    const x = `${origin}/market/search?appid=730&q=x`;
    const y = `${origin}/market/search?appid=730&q=y`;
    const { impl, calls } = fakeFetch(htmlOf(searchOf('Y Name', 'G222')));
    const svc = createSsrMapService({
      win: { SSR: { renderContext: { queryData: searchOf('X Name', 'G111') } }, location: { href: y } },
      fetchImpl: impl,
      documentHref: () => x,
    });
    await svc.ensureLoaded();
    expect(calls()).toBe(1);
    expect(svc.searchNames().get('G222')).toBe('Y Name');
    expect(svc.searchNames().has('G111')).toBe(false);
  });
});

describe('extractItemDescription path without a matching candidate', () => {
  const data = parseQueryData(itemQuery) as QueryState;

  test('a bucket path that matches nothing is null, not the first candidate', () => {
    expect(extractItemDescription(data, 730, '/market/listings/730/G999')).toBeNull();
  });

  test('a name path that matches nothing is not the first candidate', () => {
    const r = extractItemDescription(data, 730, '/market/listings/730/Other%20Item');
    expect(r?.marketHashName).toBe('Other Item');
  });
});

// Shapes captured from the live 2026-12 market (AK-47 | Asiimov group page).
const GROUP = 'G180720A1063004';
const describeQuery = (name: string, quality: string, wear: string, bucket: string | null = GROUP) => ({
  queryKey: ['market', 'description', 730, name],
  state: { data: {
    market_hash_name: name,
    market_name: `${name} (ru)`,
    type: quality === 'strange' ? 'Винтовка StatTrak™, Тайное' : 'Винтовка, Тайное', // strings-allow-cyrillic
    ...(bucket ? { market_bucket_group_id: bucket } : {}),
    tags: [
      { category: 'Quality', internal_name: quality },
      { category: 'Exterior', internal_name: wear },
    ],
  } },
});

describe('extractItemVariants', () => {
  const groupPath = `/market/listings/730/${GROUP}`;

  test('a bucket page lists every description of its group, with tags', () => {
    const state: QueryState = { queries: [
      describeQuery('AK-47 | Asiimov (Field-Tested)', 'normal', 'WearCategory2'),
      describeQuery('StatTrak™ AK-47 | Asiimov (Factory New)', 'strange', 'WearCategory0'),
      // Another item the session saw earlier must not leak in.
      describeQuery('AWP | Asiimov (Field-Tested)', 'normal', 'WearCategory2', 'G999'),
    ] };
    const variants = extractItemVariants(state, 730, groupPath);
    expect(variants.map((v) => v.marketHashName)).toEqual([
      'AK-47 | Asiimov (Field-Tested)', 'StatTrak™ AK-47 | Asiimov (Factory New)',
    ]);
    expect(variants[1]!.tags).toEqual([
      { category: 'Quality', internalName: 'strange' },
      { category: 'Exterior', internalName: 'WearCategory0' },
    ]);
    expect(variants[1]!.type).toContain('StatTrak');
  });

  test('SSR descriptions without a bucket id join through a listing of the bucket', () => {
    const state: QueryState = { queries: [
      describeQuery('AK-47 | Asiimov (Field-Tested)', 'normal', 'WearCategory2', null),
      describeQuery('Souvenir AK-47 | Asiimov (Well-Worn)', 'tournament', 'WearCategory3', null),
      describeQuery('AWP | Asiimov (Field-Tested)', 'normal', 'WearCategory2', null),
      {
        queryKey: ['market_item_search', { appid: 730, strItemName: GROUP }],
        state: { data: { pages: [{ listings: [], results: [{ description: {
          market_hash_name: 'AK-47 | Asiimov (Battle-Scarred)', market_bucket_group_id: GROUP,
        } }] }] } },
      },
    ] };
    expect(extractItemVariants(state, 730, groupPath).map((v) => v.marketHashName)).toEqual([
      'AK-47 | Asiimov (Field-Tested)', 'Souvenir AK-47 | Asiimov (Well-Worn)',
    ]);
  });

  test('an exact-name page is that one item; unknown data is empty', () => {
    const state: QueryState = { queries: [
      describeQuery('AK-47 | Asiimov (Field-Tested)', 'normal', 'WearCategory2'),
      describeQuery('StatTrak™ AK-47 | Asiimov (Field-Tested)', 'strange', 'WearCategory2'),
    ] };
    const path = `/market/listings/730/${encodeURIComponent('AK-47 | Asiimov (Field-Tested)')}`;
    expect(extractItemVariants(state, 730, path).map((v) => v.marketHashName))
      .toEqual(['AK-47 | Asiimov (Field-Tested)']);
    expect(extractItemVariants({ queries: [] }, 730, groupPath)).toEqual([]);
  });
});

describe('live query source', () => {
  test('the service prefers live entries and re-reads them on every load', async () => {
    let entries: unknown[] = [{
      queryKey: ['market_search', { appid: 730 }],
      state: { data: { pages: [{ results: [{
        strHash: hashName, asset_description: { market_bucket_group_id: 'G1' },
      }] }] } },
    }];
    const svc = createSsrMapService({
      win: { SSR: { renderContext: { queryData: searchQuery } } },
      liveQueries: () => entries,
    });
    await svc.ensureLoaded();
    expect(svc.isLive()).toBe(true);
    expect([...svc.searchNames().keys()]).toEqual(['G1']);

    // Infinite scroll: Steam appends a page; the next load sees it at once.
    entries = [...entries, {
      queryKey: ['market_search', { appid: 730, start: 10 }],
      state: { data: { pages: [{ results: [{
        strHash: 'AWP | Asiimov (Field-Tested)', asset_description: { market_bucket_group_id: 'G2' },
      }] }] } },
    }];
    await svc.ensureLoaded();
    expect(svc.searchNames().get('G2')).toBe('AWP | Asiimov (Field-Tested)');
  });

  test('versions Steam evicts from its live cache stay known for their page', async () => {
    // React Query drops a description nobody renders after five minutes.
    const ft = describeQuery('AK-47 | Asiimov (Field-Tested)', 'normal', 'WearCategory2');
    const fn = describeQuery('AK-47 | Asiimov (Factory New)', 'normal', 'WearCategory0');
    const other = describeQuery('AWP | Asiimov (Field-Tested)', 'normal', 'WearCategory2', 'G999');
    let entries: unknown[] = [ft, fn, other];
    const svc = createSsrMapService({ win: {}, liveQueries: () => entries });
    const names = (path: string) => svc.itemVariants(730, path).map((v) => v.marketHashName).sort();
    const path = `/market/listings/730/${GROUP}`;
    const both = ['AK-47 | Asiimov (Factory New)', 'AK-47 | Asiimov (Field-Tested)'];
    await svc.ensureLoaded();
    expect(names(path)).toEqual(both);

    entries = [fn, other];
    await svc.ensureLoaded();
    expect(names(path)).toEqual(both);
    expect(svc.itemVariants(730, path).every((v) => v.tags?.length === 2)).toBe(true);
    // Another group's page never gets them.
    expect(names('/market/listings/730/G999')).toEqual(['AWP | Asiimov (Field-Tested)']);
  });

  test('syncLive reads the live entries synchronously, even right after a refresh', () => {
    const entries: unknown[] = [{
      queryKey: ['market_search', { appid: 730 }],
      state: { data: { pages: [{ results: [{
        strHash: hashName, asset_description: { market_bucket_group_id: 'G1' },
      }] }] } },
    }];
    const svc = createSsrMapService({
      win: { SSR: { renderContext: { queryData: searchQuery } } },
      liveQueries: () => entries,
    });
    svc.refresh();
    expect(svc.searchNames().size).toBe(0);
    expect(svc.syncLive()).toBe(true);
    expect(svc.searchNames().get('G1')).toBe(hashName);
  });

  test('syncLive leaves the cache alone without live entries', async () => {
    const svc = createSsrMapService({
      win: { SSR: { renderContext: { queryData: searchQuery } } },
      liveQueries: () => null,
    });
    await svc.ensureLoaded();
    expect(svc.syncLive()).toBe(false);
    expect(svc.searchNames().get('G123')).toBe(hashName);
  });

  test('without live entries the service falls back to SSR', async () => {
    const svc = createSsrMapService({
      win: { SSR: { renderContext: { queryData: searchQuery } } },
      liveQueries: () => null,
    });
    await svc.ensureLoaded();
    expect(svc.isLive()).toBe(false);
    expect(svc.searchNames().get('G123')).toBe(hashName);
  });

  test('the reader finds the QueryClient up the React fiber chain', () => {
    const w = new Window({ url: 'https://steamcommunity.com/market/search?appid=730' });
    const doc = w.document as unknown as Document;
    doc.body.innerHTML = '<div><a href="/market/listings/730/G1">row</a></div>';
    const all = [{ queryKey: ['x'], state: {} }];
    const client = { getQueryCache: () => ({ getAll: () => all }) };
    const providerFiber = { memoizedProps: { client }, return: null };
    const rowFiber = { memoizedProps: { href: '/x' }, return: { memoizedProps: {}, return: providerFiber } };
    Object.assign(doc.querySelector('a')!, { '__reactFiber$abc': rowFiber });
    expect(createLiveQueryReader(doc)()).toBe(all);
  });

  test('the reader is null when the page has no React app', () => {
    const w = new Window({ url: 'https://steamcommunity.com/market/' });
    const doc = w.document as unknown as Document;
    doc.body.innerHTML = '<a href="/market/listings/730/G1">row</a>';
    expect(createLiveQueryReader(doc)()).toBeNull();
  });
});
