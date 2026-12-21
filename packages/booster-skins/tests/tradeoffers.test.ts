// Our trade offers on /tradeoffers get the SteamBalance logo in their header.
import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { BusApi } from '@steambalance/booster-framework/api-types';
import { requestOurTrades } from '../src/lib/our-trades';
import { isTradeOffersUrl, markOurTradeOffers } from '../src/pages/tradeoffers';

const TITLE = 'Трейд SteamBalance';

describe('isTradeOffersUrl', () => {
  const yes = [
    'https://steamcommunity.com/id/vanity/tradeoffers/',
    'https://steamcommunity.com/id/vanity/tradeoffers',
    'https://steamcommunity.com/id/vanity/tradeoffers/?history=1',
    'https://steamcommunity.com/profiles/76561198000000000/tradeoffers/',
    'https://steamcommunity.com/profiles/76561198000000000/tradeoffers?history=1',
  ];
  const no = [
    'https://steamcommunity.com/id/vanity/tradeoffers/sent/',
    'https://steamcommunity.com/id/vanity/tradeoffers/sent',
    'https://steamcommunity.com/id/vanity/tradeoffers/privacy',
    'https://steamcommunity.com/profiles/abc/tradeoffers/',
    'https://steamcommunity.com/id/vanity/inventory/',
    'https://steamcommunity.com/market/',
    'https://steamcommunity.com.evil.com/id/vanity/tradeoffers/',
    'http://steamcommunity.com/id/vanity/tradeoffers/',
    'https://example.com/id/vanity/tradeoffers/',
    'garbage',
  ];
  test.each(yes)('accepts %s', (href) => { expect(isTradeOffersUrl(href)).toBe(true); });
  test.each(no)('rejects %s', (href) => { expect(isTradeOffersUrl(href)).toBe(false); });
});

function offer(id: string, header = true): string {
  return `<div class="tradeoffer" id="tradeofferid_${id}">
    <div class="tradeoffer_partner">p</div>
    ${header ? '<div class="tradeoffer_header">X предложил вам обмен:</div>' : ''}
    <div class="tradeoffer_items_ctn"></div><div class="tradeoffer_footer"></div></div>`;
}

describe('markOurTradeOffers', () => {
  let doc: Document;
  beforeEach(() => {
    const win = new Window();
    doc = win.document as unknown as Document;
    (globalThis as unknown as { document: Document }).document = doc;
    doc.body.innerHTML = offer('1') + offer('2') + offer('3') + offer('4', false);
  });

  test('logos only our offers, once', () => {
    expect(markOurTradeOffers(doc, new Set(['1', '2', '4']))).toBe(2);
    const logos = doc.querySelectorAll('.tradeoffer_header [aria-label]');
    expect(logos.length).toBe(2);
    for (const el of logos) {
      expect(el.getAttribute('title')).toBe(TITLE);
      expect(el.getAttribute('aria-label')).toBe(TITLE);
      expect(el.querySelector('svg')).not.toBeNull();
    }
    expect(doc.querySelector('#tradeofferid_3 svg')).toBeNull();
    expect(markOurTradeOffers(doc, new Set(['1', '2', '4']))).toBe(0);
    expect(doc.querySelectorAll('.tradeoffer_header [aria-label]').length).toBe(2);
  });

  test('empty set marks nothing', () => {
    expect(markOurTradeOffers(doc, new Set())).toBe(0);
    expect(doc.querySelector('svg')).toBeNull();
  });
});

function makeBus() {
  const subs = new Map<string, Set<(d: unknown) => void>>();
  const published: Array<{ topic: string; data: unknown }> = [];
  const bus: BusApi = {
    publish(topic: string, data?: unknown) { published.push({ topic, data }); },
    subscribe(topic: string, cb: (d: unknown) => void) {
      const set = subs.get(topic) ?? new Set();
      subs.set(topic, set);
      set.add(cb);
      return () => { set.delete(cb); };
    },
  };
  const fire = (topic: string, data: unknown) => { for (const cb of [...(subs.get(topic) ?? [])]) cb(data); };
  const count = () => [...subs.values()].reduce((n, s) => n + s.size, 0);
  return { bus, published, fire, count };
}
const REQ = 'booster-skins.our-trades.request';
const RES = 'booster-checkout.our-trades.result';

describe('requestOurTrades', () => {
  test('resolves with the ids of the matching response, ignoring other reqIds', async () => {
    const { bus, published, fire, count } = makeBus();
    const p = requestOurTrades(bus, 1000);
    expect(published.length).toBe(1);
    expect(published[0]!.topic).toBe(REQ);
    const reqId = (published[0]!.data as { reqId: string }).reqId;
    expect(typeof reqId).toBe('string');
    fire(RES, { reqId: 'other', ids: ['9'] });
    fire(RES, { reqId, ids: ['123', 'abc', '', '1'.repeat(21), 5, '45'] });
    expect([...(await p)].sort()).toEqual(['123', '45']);
    expect(count()).toBe(0);
  });

  test('timeout → empty set, unsubscribed', async () => {
    const { bus, count } = makeBus();
    expect((await requestOurTrades(bus, 10)).size).toBe(0);
    expect(count()).toBe(0);
  });

  test('garbage response keeps waiting, then empty', async () => {
    const { bus, published, fire } = makeBus();
    const p = requestOurTrades(bus, 20);
    const reqId = (published[0]!.data as { reqId: string }).reqId;
    fire(RES, null);
    fire(RES, { reqId, ids: 'nope' });
    expect((await p).size).toBe(0);
  });

  test('throwing publish → empty set', async () => {
    const { bus } = makeBus();
    bus.publish = () => { throw new Error('x'); };
    expect((await requestOurTrades(bus, 1000)).size).toBe(0);
  });
});
