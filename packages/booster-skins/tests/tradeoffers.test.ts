// Our trade offers on /tradeoffers get the SteamBalance logo in their header.
import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { BusApi } from '@steambalance/booster-framework/api-types';
import { requestOurTrades } from '../src/lib/our-trades';
import { isTradeOffersUrl, markOurTradeOffers, startTradeOffersPage } from '../src/pages/tradeoffers';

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

describe('requestOurTrades abort signal', () => {
  test('aborted signal → empty set, unsubscribed immediately', async () => {
    const { bus, count } = makeBus();
    const ac = new AbortController();
    const p = requestOurTrades(bus, 5000, ac.signal);
    expect(count()).toBe(1);
    ac.abort();
    expect((await p).size).toBe(0);
    expect(count()).toBe(0);
  });
  test('already aborted → empty set, no subscription', async () => {
    const { bus, published, count } = makeBus();
    const ac = new AbortController();
    ac.abort();
    expect((await requestOurTrades(bus, 5000, ac.signal)).size).toBe(0);
    expect(count()).toBe(0);
    expect(published.length).toBe(0);
  });
});

describe('startTradeOffersPage', () => {
  type Listener = () => void;
  function setup(readyState: 'loading' | 'complete') {
    const win = new Window();
    const doc = win.document as unknown as Document;
    doc.body.innerHTML = offer('1') + offer('2');
    const listeners = new Set<Listener>();
    let state: string = readyState;
    Object.defineProperty(doc, 'readyState', { get: () => state, configurable: true });
    const add = doc.addEventListener.bind(doc);
    const remove = doc.removeEventListener.bind(doc);
    (doc as unknown as { addEventListener: unknown }).addEventListener = (t: string, cb: Listener, o?: unknown) => {
      if (t === 'DOMContentLoaded') listeners.add(cb);
      add(t, cb as never, o as never);
    };
    (doc as unknown as { removeEventListener: unknown }).removeEventListener = (t: string, cb: Listener, o?: unknown) => {
      if (t === 'DOMContentLoaded') listeners.delete(cb);
      remove(t, cb as never, o as never);
    };
    (globalThis as unknown as { document: Document }).document = doc;
    const fireLoaded = () => { state = 'interactive'; doc.dispatchEvent(new (doc.defaultView as unknown as { Event: typeof Event }).Event('DOMContentLoaded')); };
    return { doc, listeners, fireLoaded };
  }
  const logos = (doc: Document) => doc.querySelectorAll('.booster-skins-tradeoffer-logo').length;
  const answer = (h: ReturnType<typeof makeBus>) => {
    const reqId = (h.published[0]!.data as { reqId: string }).reqId;
    h.fire(RES, { reqId, ids: ['1'] });
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  test('loading document: no logos until DOMContentLoaded', async () => {
    const { doc, fireLoaded } = setup('loading');
    const h = makeBus();
    const ac = new AbortController();
    startTradeOffersPage({ signal: ac.signal } as never, { bus: h.bus });
    answer(h);
    await tick();
    expect(logos(doc)).toBe(0);
    fireLoaded();
    await tick();
    expect(logos(doc)).toBe(1);
  });

  test('loaded document: logos right after the reply', async () => {
    const { doc } = setup('complete');
    const h = makeBus();
    const ac = new AbortController();
    startTradeOffersPage({ signal: ac.signal } as never, { bus: h.bus });
    answer(h);
    await tick();
    expect(logos(doc)).toBe(1);
  });

  test('checkout silent → no logos, no errors', async () => {
    const { doc } = setup('complete');
    const h = makeBus();
    const ac = new AbortController();
    startTradeOffersPage({ signal: ac.signal } as never, { bus: h.bus, timeoutMs: 10 });
    await new Promise((r) => setTimeout(r, 40));
    expect(logos(doc)).toBe(0);
  });

  test('aborted before DOMContentLoaded: no logos, listener removed', async () => {
    const { doc, listeners, fireLoaded } = setup('loading');
    const h = makeBus();
    const ac = new AbortController();
    startTradeOffersPage({ signal: ac.signal } as never, { bus: h.bus });
    answer(h);
    await tick();
    expect(listeners.size).toBe(1);
    ac.abort();
    await tick();
    expect(listeners.size).toBe(0);
    fireLoaded();
    await tick();
    expect(logos(doc)).toBe(0);
  });
});
