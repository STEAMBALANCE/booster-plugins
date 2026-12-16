// strings-allow-cyrillic: file — backend `message` fixtures are served verbatim
// by the API and must survive the client parse unchanged.

import { describe, test, expect } from 'bun:test';
import type { NetApi, NetFetchInit, NetResponse } from '@steambalance/booster-framework/api-types';
import {
  SUMMARY_MAX_IN_FLIGHT, SUMMARY_MAX_QUERY_CHARS, SUMMARY_RATE_LIMIT_RETRIES, chunkNames, createSkinsApi,
  toSkinLot,
} from '../src/lib/api';
import {
  PAYMENTS_API, SERVICES_SKINS_API, MARKET_SUMMARY_API, MARKET_LOTS_API, MARKET_MIN_PRICE_API,
} from '../src/urls';

interface FakeReply {
  status?: number;
  ok?: boolean;
  body?: unknown;
  /** Mimic a `res.json()` failure (non-JSON or truncated body). */
  jsonThrows?: boolean;
  /** Throw from `net.fetch` itself (transport / TLS / timeout). */
  throw?: unknown;
  headers?: Record<string, string>;
}

interface Call {
  url: string;
  init?: NetFetchInit;
}

/** Fake NetApi: records every `{url, init}` and returns a configurable reply. */
function fakeNet(reply: FakeReply | ((call: Call) => FakeReply) = {}) {
  const calls: Call[] = [];
  const net: NetApi = {
    async fetch(url: string, init?: NetFetchInit): Promise<NetResponse> {
      const call: Call = { url, init };
      calls.push(call);
      const r = typeof reply === 'function' ? reply(call) : reply;
      if (r.throw !== undefined) throw r.throw;
      const status = r.status ?? 200;
      const ok = r.ok ?? (status >= 200 && status < 300);
      return {
        ok,
        status,
        headers: r.headers ?? {},
        async text(): Promise<string> {
          return typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? null);
        },
        async json<T = unknown>(): Promise<T> {
          if (r.jsonThrows) throw new Error('invalid json');
          return r.body as T;
        },
      };
    },
  };
  return { net, calls };
}

const SUMMARY_NAME = 'AK-47 | Nightwish (Factory New)';
const SUMMARY_BODY = {
  success: true,
  data: { [SUMMARY_NAME]: { min_price_rub: 6800, count: 3 } },
};

const LOTS_BODY = {
  success: true,
  data: {
    items: [{
      item_id: '123',
      float: '0.017588643000000000',
      paintseed: 254,
      paintindex: 1203,
      phase: null,
      stickers: [{ img: 'https://x/s.png', market_hash_name: 'Sticker | x' }],
      img: 'https://x/i.png',
      rarity_color: 'eb4b4b',
      price_rub: 6800,
    }],
    page: 1,
    has_more: false,
  },
};

const ORDER_INPUT = {
  itemId: 12656,
  paymentId: 'pk-sbp',
  tradeUrl: 'https://steamcommunity.com/tradeoffer/new/?partner=123456789&token=AbCdEf-1',
  lotId: '123',
  priceRub: 6800,
};

describe('getSummary', () => {
  test('sends appid/names[]/payment_id and maps numeric entries', async () => {
    const { net, calls } = fakeNet({ body: SUMMARY_BODY });
    const summary = await createSkinsApi(net).getSummary(730, [SUMMARY_NAME], 'pk-sbp');

    expect(summary).toEqual({ [SUMMARY_NAME]: { minPriceRub: 6800, count: 3 } });
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url.startsWith(`${MARKET_SUMMARY_API}?`)).toBe(true);
    expect(url).toContain('appid=730');
    expect(url).toContain('names%5B%5D=');
    expect(url).toContain('payment_id=pk-sbp');
    expect(init?.method).toBe('GET');
    expect(init?.headers?.['Accept']).toBe('application/json');
  });

  test('drops malformed entries and keeps valid ones', async () => {
    const { net } = fakeNet({ body: {
      success: true,
      data: {
        [SUMMARY_NAME]: { min_price_rub: 6800, count: 3 },
        badPrice: { min_price_rub: 'cheap', count: 1 },
        badCount: { min_price_rub: 1, count: null },
        notAnObject: 'nope',
      },
    } });
    const summary = await createSkinsApi(net).getSummary(730, [SUMMARY_NAME], 'pk-sbp');
    expect(summary).toEqual({ [SUMMARY_NAME]: { minPriceRub: 6800, count: 3 } });
  });

  test('any failure → null, told apart from an answer without lots', async () => {
    const failure = await createSkinsApi(fakeNet({ status: 500 }).net)
      .getSummary(730, [SUMMARY_NAME], 'pk-sbp');
    expect(failure).toBeNull();

    const refusal = await createSkinsApi(fakeNet({ body: { success: false } }).net)
      .getSummary(730, [SUMMARY_NAME], 'pk-sbp');
    expect(refusal).toBeNull();

    const thrown = await createSkinsApi(fakeNet({ throw: new Error('network down') }).net)
      .getSummary(730, [SUMMARY_NAME], 'pk-sbp');
    expect(thrown).toBeNull();
  });

  test('long name lists are split by URL length and merged', async () => {
    const names = Array.from({ length: 150 }, (_, i) => `StatTrak™ Desert Eagle | Printstream ${i} (Battle-Scarred)`);
    const chunks = chunkNames(names);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.flat()).toEqual(names);
    for (const chunk of chunks) {
      const query = new URLSearchParams(chunk.map((name) => ['names[]', name])).toString();
      expect(query.length).toBeLessThanOrEqual(SUMMARY_MAX_QUERY_CHARS + chunk.length);
    }
  });

  test('one failed chunk fails the whole summary', async () => {
    let call = 0;
    const net = {
      fetch: async () => {
        call += 1;
        return call === 1
          ? { ok: true, status: 200, json: async () => ({ success: true, data: {} }) }
          : { ok: false, status: 502, json: async () => ({}) };
      },
    } as unknown as Parameters<typeof createSkinsApi>[0];
    const names = Array.from({ length: 150 }, (_, i) => `Item ${i} with a fairly long market hash name`);
    expect(await createSkinsApi(net).getSummary(730, names, 'pk-sbp')).toBeNull();
  });
});

describe('getSummary: backend rate limit', () => {
  const LIMITED = { status: 429, body: { success: false, message: 'too many' } };
  const longNames = (n: number): string[] =>
    Array.from({ length: n }, (_, i) => `StatTrak™ Desert Eagle | Printstream ${i} (Battle-Scarred)`);

  test('a page closed during a 429 pause never retries its summary', async () => {
    const controller = new AbortController();
    const { net, calls } = fakeNet(() => LIMITED);
    const api = createSkinsApi(net, { sleep: async () => controller.abort() });
    expect(await api.getSummary(730, [SUMMARY_NAME], 'pk-sbp', controller.signal)).toBeNull();
    expect(calls).toHaveLength(1);
  });

  test('a 429 is waited out and the chunk asked again, not reported as a failure', async () => {
    let call = 0;
    const { net, calls } = fakeNet(() => (++call === 1 ? LIMITED : { body: SUMMARY_BODY }));
    const waits: number[] = [];
    const api = createSkinsApi(net, { sleep: async (ms) => { waits.push(ms); } });
    const summary = await api.getSummary(730, [SUMMARY_NAME], 'pk-sbp');
    expect(summary).toEqual({ [SUMMARY_NAME]: { minPriceRub: 6800, count: 3 } });
    expect(calls).toHaveLength(2);
    expect(waits).toHaveLength(1);
    expect(waits[0]!).toBeGreaterThan(0);
  });

  test('Retry-After (seconds) sets the pause', async () => {
    let call = 0;
    const { net } = fakeNet(() => (++call === 1 ? { ...LIMITED, headers: { 'retry-after': '12' } } : { body: SUMMARY_BODY }));
    const waits: number[] = [];
    await createSkinsApi(net, { sleep: async (ms) => { waits.push(ms); } }).getSummary(730, [SUMMARY_NAME], 'pk-sbp');
    expect(waits).toEqual([12_000]);
  });

  test('a limit that never lifts fails the summary after SUMMARY_RATE_LIMIT_RETRIES pauses', async () => {
    const { net, calls } = fakeNet(LIMITED);
    const waits: number[] = [];
    const api = createSkinsApi(net, { sleep: async (ms) => { waits.push(ms); } });
    expect(await api.getSummary(730, [SUMMARY_NAME], 'pk-sbp')).toBeNull();
    expect(waits).toHaveLength(SUMMARY_RATE_LIMIT_RETRIES);
    expect(calls).toHaveLength(SUMMARY_RATE_LIMIT_RETRIES + 1);
    // Backs off: every pause is at least as long as the one before.
    for (let i = 1; i < waits.length; i += 1) expect(waits[i]!).toBeGreaterThanOrEqual(waits[i - 1]!);
  });

  test('one 429 pauses every other summary request of the client too', async () => {
    let call = 0;
    const order: string[] = [];
    const { net } = fakeNet(() => {
      call += 1;
      order.push(`fetch${call}`);
      return call === 1 ? LIMITED : { body: SUMMARY_BODY };
    });
    const api = createSkinsApi(net, {
      maxInFlight: 1,
      sleep: async () => { order.push('sleep'); },
    });
    await Promise.all([
      api.getSummary(730, [SUMMARY_NAME], 'pk-sbp'),
      api.getSummary(730, ['AWP | Asiimov (Field-Tested)'], 'pk-sbp'),
    ]);
    // The second request does not go out before the pause the first one hit.
    expect(order.indexOf('sleep')).toBeLessThan(order.indexOf('fetch2'));
  });

  test('chunks go out at most SUMMARY_MAX_IN_FLIGHT at a time', async () => {
    let inFlight = 0;
    let peak = 0;
    const net: NetApi = {
      async fetch(): Promise<NetResponse> {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 2));
        inFlight -= 1;
        return {
          ok: true, status: 200, headers: {},
          text: async () => '',
          json: async <T = unknown>() => ({ success: true, data: {} }) as T,
        };
      },
    };
    const names = longNames(400);
    expect(chunkNames(names).length).toBeGreaterThan(SUMMARY_MAX_IN_FLIGHT);
    expect(await createSkinsApi(net).getSummary(730, names, 'pk-sbp')).toEqual({});
    expect(peak).toBe(SUMMARY_MAX_IN_FLIGHT);
  });
});

describe('getMinPrice', () => {
  test('sends appid and payment_id and reads min_price_rub', async () => {
    const { net, calls } = fakeNet({ body: { success: true, data: { appid: 730, min_price_rub: 10, count: 390841 } } });
    expect(await createSkinsApi(net).getMinPrice(730, 'paypalych-sbp')).toBe(10);
    const { url, init } = calls[0]!;
    expect(url.startsWith(`${MARKET_MIN_PRICE_API}?`)).toBe(true);
    expect(url).toContain('appid=730');
    expect(url).toContain('payment_id=paypalych-sbp');
    expect(init?.method).toBe('GET');
  });

  test('no lots, a malformed answer or any failure → null', async () => {
    const replies: FakeReply[] = [
      { body: { success: true, data: { appid: 730, min_price_rub: null, count: 0 } } },
      { body: { success: true, data: { appid: 730, min_price_rub: '10' } } },
      { body: { success: true, data: { appid: 730, min_price_rub: 0 } } },
      { body: { success: true, data: { appid: 730, min_price_rub: -5 } } },
      { body: { success: false } },
      { status: 429 },
      { status: 422 },
      { throw: new Error('network down') },
    ];
    for (const reply of replies) {
      expect(await createSkinsApi(fakeNet(reply).net).getMinPrice(570, 'pk-sbp')).toBeNull();
    }
  });
});

describe('getLots', () => {
  test('sends appid/name/page/payment_id and maps the lot page', async () => {
    const { net, calls } = fakeNet({ body: LOTS_BODY });
    const page = await createSkinsApi(net).getLots(730, SUMMARY_NAME, 1, 'pk-sbp');

    expect(page).toEqual({
      items: [{
        itemId: '123',
        float: '0.017588643000000000',
        paintseed: 254,
        paintindex: 1203,
        phase: null,
        stickers: [{ type: 'sticker', img: 'https://x/s.png', marketHashName: 'Sticker | x' }],
        img: 'https://x/i.png',
        rarityColor: 'eb4b4b',
        priceRub: 6800,
        inspectLink: null,
        defindex: null,
        nametag: null,
        stattrakKills: null,
        tickets: null,
      }],
      page: 1,
      hasMore: false,
    });
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url.startsWith(`${MARKET_LOTS_API}?`)).toBe(true);
    expect(url).toContain('appid=730');
    expect(url).toContain('name=');
    expect(url).toContain('page=1');
    expect(url).toContain('payment_id=pk-sbp');
    expect(init?.method).toBe('GET');
  });

  test('any failure → null', async () => {
    const failure = await createSkinsApi(fakeNet({ status: 502 }).net)
      .getLots(730, SUMMARY_NAME, 1, 'pk-sbp');
    expect(failure).toBeNull();

    const malformed = await createSkinsApi(fakeNet({ body: { success: true, data: {} } }).net)
      .getLots(730, SUMMARY_NAME, 1, 'pk-sbp');
    expect(malformed).toBeNull();

    const thrown = await createSkinsApi(fakeNet({ throw: new Error('timeout') }).net)
      .getLots(730, SUMMARY_NAME, 1, 'pk-sbp');
    expect(thrown).toBeNull();
  });
});

describe('toSkinLot', () => {
  test('accepts a numeric item_id and nulls missing optional fields', () => {
    expect(toSkinLot({ item_id: 456, price_rub: 10 })).toEqual({
      itemId: '456',
      float: null,
      paintseed: null,
      paintindex: null,
      phase: null,
      stickers: [],
      img: null,
      rarityColor: null,
      priceRub: 10,
      inspectLink: null,
      defindex: null,
      nametag: null,
      stattrakKills: null,
      tickets: null,
    });
  });

  test('returns null without a usable item_id or price_rub', () => {
    expect(toSkinLot(null)).toBeNull();
    expect(toSkinLot('nope')).toBeNull();
    expect(toSkinLot({ price_rub: 10 })).toBeNull();
    expect(toSkinLot({ item_id: '', price_rub: 10 })).toBeNull();
    expect(toSkinLot({ item_id: 1 })).toBeNull();
    expect(toSkinLot({ item_id: 1, price_rub: '10' })).toBeNull();
  });

  test('keeps only https images, ignores unknown sticker fields, keeps known ones', () => {
    const lot = toSkinLot({
      item_id: '1',
      price_rub: 1,
      img: 'http://insecure/i.png',
      stickers: [
        { img: 'http://insecure/s.png', market_hash_name: 'S', extra: 'ignored' },
        { img: 'https://x/s.png', market_hash_name: 'T', wear: 1 },
        'junk',
      ],
    });
    expect(lot!.img).toBeNull();
    expect(lot!.stickers).toEqual([
      { type: 'sticker', img: null, marketHashName: 'S' },
      { type: 'sticker', img: 'https://x/s.png', marketHashName: 'T', wear: 1 },
    ]);
  });
});

describe('createOrder', () => {
  test('POSTs the documented body and accepts top-level success', async () => {
    const { net, calls } = fakeNet({ body: { success: true, redirectUrl: 'https://pay/x', uid: 'u1' } });
    const outcome = await createSkinsApi(net).createOrder(ORDER_INPUT);

    expect(outcome).toEqual({ kind: 'ok', redirectUrl: 'https://pay/x', uid: 'u1' });
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe(SERVICES_SKINS_API);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ Accept: 'application/json', 'Content-Type': 'application/json' });
    expect(JSON.parse(init!.body!)).toEqual({
      itemId: 12656,
      paymentId: 'pk-sbp',
      account: ORDER_INPUT.tradeUrl,
      lot_id: '123',
      price_rub: 6800,
    });
  });

  test('accepts a nested data.redirectUrl/uid fallback', async () => {
    const { net } = fakeNet({ body: { success: true, data: { redirectUrl: 'https://pay/y', uid: 'u2' } } });
    expect(await createSkinsApi(net).createOrder(ORDER_INPUT))
      .toEqual({ kind: 'ok', redirectUrl: 'https://pay/y', uid: 'u2' });
  });

  test('price_changed → business with the new price', async () => {
    const { net } = fakeNet({ body: {
      success: false, error: 'price_changed', message: 'Цена изменилась', data: { price_rub: 7020 },
    } });
    expect(await createSkinsApi(net).createOrder(ORDER_INPUT)).toEqual({
      kind: 'business', code: 'price_changed', message: 'Цена изменилась', priceRub: 7020,
    });
  });

  test('other business codes never carry priceRub', async () => {
    const { net } = fakeNet({ body: {
      success: false, error: 'item_unavailable', message: 'Нет в наличии', data: { price_rub: 7020 },
    } });
    const outcome = await createSkinsApi(net).createOrder(ORDER_INPUT);
    expect(outcome).toEqual({ kind: 'business', code: 'item_unavailable', message: 'Нет в наличии' });
    expect(outcome).not.toHaveProperty('priceRub');
  });

  test('game_mismatch is a business outcome', async () => {
    const { net } = fakeNet({ body: {
      success: false, error: 'game_mismatch', message: 'Предмет не относится к выбранной игре', data: { price_rub: null },
    } });
    expect(await createSkinsApi(net).createOrder(ORDER_INPUT)).toEqual({
      kind: 'business', code: 'game_mismatch', message: 'Предмет не относится к выбранной игре',
    });
  });

  test('429 JSON → http with the backend message', async () => {
    const { net, calls } = fakeNet({
      status: 429,
      ok: false,
      body: { success: false, message: 'Слишком частые запросы' },
    });
    expect(await createSkinsApi(net).createOrder(ORDER_INPUT)).toEqual({
      kind: 'http', status: 429, message: 'Слишком частые запросы',
    });
    expect(calls).toHaveLength(1);
  });

  test('non-2xx without a message → message null', async () => {
    const { net } = fakeNet({ status: 500, ok: false, body: { success: false } });
    expect(await createSkinsApi(net).createOrder(ORDER_INPUT))
      .toEqual({ kind: 'http', status: 500, message: null });

    const nonJson = await createSkinsApi(fakeNet({ status: 502, ok: false, jsonThrows: true }).net)
      .createOrder(ORDER_INPUT);
    expect(nonJson).toEqual({ kind: 'http', status: 502, message: null });
  });

  test('transport throw → transport outcome, no retry', async () => {
    const { net, calls } = fakeNet({ throw: new Error('network down') });
    expect(await createSkinsApi(net).createOrder(ORDER_INPUT))
      .toEqual({ kind: 'transport', message: 'network down' });
    expect(calls).toHaveLength(1);
  });
});

describe('getPaymentId', () => {
  test('returns the first *-sbp method and skips card', async () => {
    const { net, calls } = fakeNet({ body: { success: true, data: [
      { name: 'Карта', type: 'paypalych-card' },
      { name: 'СБП', type: 'pk-sbp' },
      { name: 'СБП', type: 'paypalych-sbp' },
    ] } });
    expect(await createSkinsApi(net).getPaymentId()).toBe('pk-sbp');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(PAYMENTS_API);
    expect(calls[0]!.init?.method).toBe('GET');
  });

  test('falls back to the unboosted `value` key', async () => {
    const { net } = fakeNet({ body: { success: true, data: [
      { name: 'Карта', value: 'paypalych-card' },
      { name: 'СБП', value: 'paypalych-sbp' },
    ] } });
    expect(await createSkinsApi(net).getPaymentId()).toBe('paypalych-sbp');
  });

  test('no SBP method → null', async () => {
    const { net } = fakeNet({ body: { success: true, data: [
      { name: 'Карта', type: 'paypalych-card' },
    ] } });
    expect(await createSkinsApi(net).getPaymentId()).toBeNull();
  });

  test('any failure → null', async () => {
    expect(await createSkinsApi(fakeNet({ status: 503 }).net).getPaymentId()).toBeNull();
    expect(await createSkinsApi(fakeNet({ throw: new Error('offline') }).net).getPaymentId()).toBeNull();
    expect(await createSkinsApi(fakeNet({ body: { success: false, data: [] } }).net).getPaymentId()).toBeNull();
  });
});

describe('getServiceItems', () => {
  test('reads one item id per game from the services endpoint', async () => {
    const { net, calls } = fakeNet({ body: { success: true, data: {
      items: [
        { id: 12656, name: 'Скины CS2', appid: 730, is_active: true, price: null },
        { id: 12657, name: 'Скины Dota 2', appid: 570, is_active: true, price: null },
      ],
    } } });
    expect(await createSkinsApi(net).getServiceItems('pk-sbp')).toEqual({ 730: 12656, 570: 12657 });
    expect(calls[0]!.url.startsWith(`${SERVICES_SKINS_API}?`)).toBe(true);
    expect(calls[0]!.url).toContain('paymentId=pk-sbp');
    expect(calls[0]!.init?.method).toBe('GET');
  });

  test('skips inactive items, unknown games and duplicates: the first item of a game wins', async () => {
    const { net } = fakeNet({ body: { success: true, data: {
      items: [
        { id: 1, appid: 570, is_active: false },
        { id: 2, appid: 730, is_active: true },
        { id: 3, appid: 730, is_active: true },
        { id: 4, appid: 440, is_active: true },
        { id: 5, is_active: true },
      ],
    } } });
    expect(await createSkinsApi(net).getServiceItems('pk-sbp')).toEqual({ 730: 2 });
  });

  test('no game on sale, non-numeric id, or any failure → null', async () => {
    const empty = fakeNet({ body: { success: true, data: { items: [] } } });
    expect(await createSkinsApi(empty.net).getServiceItems('pk-sbp')).toBeNull();

    const inactive = fakeNet({ body: { success: true, data: { items: [{ id: 12656, appid: 730, is_active: false }] } } });
    expect(await createSkinsApi(inactive.net).getServiceItems('pk-sbp')).toBeNull();

    const stringId = fakeNet({ body: { success: true, data: { items: [{ id: '12656', appid: 730, is_active: true }] } } });
    expect(await createSkinsApi(stringId.net).getServiceItems('pk-sbp')).toBeNull();

    // An older backend without per-game items: nothing is sold.
    const legacy = fakeNet({ body: { success: true, data: { items: [{ id: 12656, is_active: true }] } } });
    expect(await createSkinsApi(legacy.net).getServiceItems('pk-sbp')).toBeNull();

    const failure = fakeNet({ status: 500 });
    expect(await createSkinsApi(failure.net).getServiceItems('pk-sbp')).toBeNull();

    const thrown = fakeNet({ throw: new Error('offline') });
    expect(await createSkinsApi(thrown.net).getServiceItems('pk-sbp')).toBeNull();
  });
});


describe('toSkinLot inspect and card fields', () => {
  const HEX = '00180720A106280838A3D9E1C3044097' + 'AB'.repeat(10);
  const LINK = 'steam://run/730//+csgo_econ_action_preview%20' + HEX;

  test('typed stickers: type defaults to sticker, extras copied only when valid', () => {
    const lot = toSkinLot({
      item_id: 1, price_rub: 10,
      stickers: [
        { img: 'https://x/a.png', market_hash_name: 'Sticker | A', slot: 1, wear: null },
        { img: 'https://x/b.png', market_hash_name: 'Sticker | B', type: 'sticker', sticker_id: 4682, slot: 2, wear: 0.5, offset_x: 0.1, rotation: 15 },
        { img: 'https://x/p.png', market_hash_name: 'Patch | P', type: 'patch', sticker_id: '77', slot: -1, wear: 2 },
        { img: 'https://x/c.png', market_hash_name: 'Charm | C', type: 'keychain', keychain_id: 9, pattern: 41222, highlight_reel: 0, offset_y: -0.5, offset_z: 1.25, scale: 1 },
        { img: 'https://x/d.png', market_hash_name: 'Odd | D', type: 'graffiti' },
      ],
    })!;
    expect(lot.stickers).toEqual([
      { type: 'sticker', img: 'https://x/a.png', marketHashName: 'Sticker | A', slot: 1 },
      { type: 'sticker', img: 'https://x/b.png', marketHashName: 'Sticker | B', stickerId: 4682, slot: 2, wear: 0.5, offsetX: 0.1, rotation: 15 },
      { type: 'patch', img: 'https://x/p.png', marketHashName: 'Patch | P' },
      { type: 'keychain', img: 'https://x/c.png', marketHashName: 'Charm | C', keychainId: 9, pattern: 41222, highlightReel: 0, offsetY: -0.5, offsetZ: 1.25, scale: 1 },
      { type: 'sticker', img: 'https://x/d.png', marketHashName: 'Odd | D' },
    ]);
  });

  test('lot-level inspect link, defindex, nametag and StatTrak™ kills', () => {
    const lot = toSkinLot({
      item_id: 1, price_rub: 10,
      inspect_link: LINK, defindex: 7, nametag: '  Мой <b>калаш</b>  ', stattrak_kills: 0,
    })!;
    expect(lot.inspectLink).toBe(LINK);
    expect(lot.defindex).toBe(7);
    expect(lot.nametag).toBe('Мой <b>калаш</b>');
    expect(lot.stattrakKills).toBe(0);
  });

  test('event tickets: a non-negative integer, anything else is null', () => {
    expect(toSkinLot({ item_id: 1, price_rub: 10, tickets: 2 })!.tickets).toBe(2);
    expect(toSkinLot({ item_id: 1, price_rub: 10, tickets: 0 })!.tickets).toBe(0);
    for (const bad of [-1, 1.5, '2', null, undefined, Number.NaN]) {
      expect(toSkinLot({ item_id: 1, price_rub: 10, tickets: bad })!.tickets).toBeNull();
    }
  });

  test('malformed values become null', () => {
    for (const link of [
      'steam://run/730//+csgo_econ_action_preview%20' + HEX.toLowerCase(),
      'steam://run/730//+csgo_econ_action_preview%20ABC',
      'steam://rungame/730/76561202255233023/+csgo_econ_action_preview%20' + HEX,
      'https://evil.example/?' + HEX,
      LINK + '&x=1',
      'steam://run/730//+csgo_econ_action_preview%20' + 'A'.repeat(5000),
      42,
    ]) {
      expect(toSkinLot({ item_id: 1, price_rub: 10, inspect_link: link })!.inspectLink).toBeNull();
    }
    const bad = toSkinLot({
      item_id: 1, price_rub: 10, defindex: -1, nametag: '   ', stattrak_kills: 1.5,
    })!;
    expect(bad.defindex).toBeNull();
    expect(bad.nametag).toBeNull();
    expect(bad.stattrakKills).toBeNull();
    expect(toSkinLot({ item_id: 1, price_rub: 10, nametag: 'x'.repeat(65) })!.nametag).toBeNull();
    expect(toSkinLot({ item_id: 1, price_rub: 10, defindex: '7' })!.defindex).toBeNull();
  });
});
