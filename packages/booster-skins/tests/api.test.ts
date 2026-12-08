// strings-allow-cyrillic: file — backend `message` fixtures are served verbatim
// by the API and must survive the client parse unchanged.

import { describe, test, expect } from 'bun:test';
import type { NetApi, NetFetchInit, NetResponse } from '@steambalance/booster-framework/api-types';
import { createSkinsApi, toSkinLot } from '../src/lib/api';
import {
  PAYMENTS_API, SERVICES_SKINS_API, MARKET_SUMMARY_API, MARKET_LOTS_API,
} from '../src/urls';

interface FakeReply {
  status?: number;
  ok?: boolean;
  body?: unknown;
  /** Mimic a `res.json()` failure (non-JSON or truncated body). */
  jsonThrows?: boolean;
  /** Throw from `net.fetch` itself (transport / TLS / timeout). */
  throw?: unknown;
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
        headers: {},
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

  test('any failure → {} so the badge is simply not rendered', async () => {
    const failure = await createSkinsApi(fakeNet({ status: 500 }).net)
      .getSummary(730, [SUMMARY_NAME], 'pk-sbp');
    expect(failure).toEqual({});

    const refusal = await createSkinsApi(fakeNet({ body: { success: false } }).net)
      .getSummary(730, [SUMMARY_NAME], 'pk-sbp');
    expect(refusal).toEqual({});

    const thrown = await createSkinsApi(fakeNet({ throw: new Error('network down') }).net)
      .getSummary(730, [SUMMARY_NAME], 'pk-sbp');
    expect(thrown).toEqual({});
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
        stickers: [{ img: 'https://x/s.png', marketHashName: 'Sticker | x' }],
        img: 'https://x/i.png',
        rarityColor: 'eb4b4b',
        priceRub: 6800,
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

  test('keeps only https images and ignores unknown sticker fields', () => {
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
      { img: null, marketHashName: 'S' },
      { img: 'https://x/s.png', marketHashName: 'T' },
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

  test('non-2xx without a message → HTTP <status>', async () => {
    const { net } = fakeNet({ status: 500, ok: false, body: { success: false } });
    expect(await createSkinsApi(net).createOrder(ORDER_INPUT))
      .toEqual({ kind: 'http', status: 500, message: 'HTTP 500' });

    const nonJson = await createSkinsApi(fakeNet({ status: 502, ok: false, jsonThrows: true }).net)
      .createOrder(ORDER_INPUT);
    expect(nonJson).toEqual({ kind: 'http', status: 502, message: 'HTTP 502' });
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

describe('getServiceItem', () => {
  test('reads data.items[0].id from the services endpoint', async () => {
    const { net, calls } = fakeNet({ body: { success: true, data: {
      items: [{ id: 12656, name: 'Скин CS2/Dota 2', price: null }],
    } } });
    expect(await createSkinsApi(net).getServiceItem('pk-sbp')).toBe(12656);
    expect(calls[0]!.url.startsWith(`${SERVICES_SKINS_API}?`)).toBe(true);
    expect(calls[0]!.url).toContain('paymentId=pk-sbp');
    expect(calls[0]!.init?.method).toBe('GET');
  });

  test('empty items, non-numeric id, or any failure → null', async () => {
    const empty = fakeNet({ body: { success: true, data: { items: [] } } });
    expect(await createSkinsApi(empty.net).getServiceItem('pk-sbp')).toBeNull();

    const stringId = fakeNet({ body: { success: true, data: { items: [{ id: '12656' }] } } });
    expect(await createSkinsApi(stringId.net).getServiceItem('pk-sbp')).toBeNull();

    const failure = fakeNet({ status: 500 });
    expect(await createSkinsApi(failure.net).getServiceItem('pk-sbp')).toBeNull();

    const thrown = fakeNet({ throw: new Error('offline') });
    expect(await createSkinsApi(thrown.net).getServiceItem('pk-sbp')).toBeNull();
  });
});
