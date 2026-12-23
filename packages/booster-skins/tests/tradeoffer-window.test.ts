// The SteamBalance banner in Steam's trade offer window.
import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { BusApi } from '@steambalance/booster-framework/api-types';
import {
  insertOurTradeBanner, isTradeOfferWindowUrl, startTradeOfferWindowPage, TRADE_BANNER_CLASS,
} from '../src/pages/tradeoffer-window';

const TEXT = 'Это обмен от SteamBalance — ваш купленный скин';

describe('isTradeOfferWindowUrl', () => {
  const yes = [
    'https://steamcommunity.com/tradeoffer/123456/',
    'https://steamcommunity.com/tradeoffer/123456',
    'https://steamcommunity.com/tradeoffer/123456/?partner=1&token=x',
    'https://steamcommunity.com/tradeoffer/123456?foo=1',
  ];
  const no = [
    'https://steamcommunity.com/tradeoffer/new/?partner=1',
    'https://steamcommunity.com/tradeoffer/new/',
    'https://steamcommunity.com/tradeoffers/',
    'https://steamcommunity.com/tradeoffer/12ab/',
    'https://example.com/tradeoffer/123456/',
    'https://steamcommunity.com.evil.com/tradeoffer/123456/',
    'http://steamcommunity.com/tradeoffer/123456/',
    'garbage',
  ];
  test.each(yes)('accepts %s', (href) => { expect(isTradeOfferWindowUrl(href)).toBe(true); });
  test.each(no)('rejects %s', (href) => { expect(isTradeOfferWindowUrl(href)).toBe(false); });
});

const PAGE = (warning = false) => `
  <div id="col"><div id="received">items</div>
    ${warning ? '<div id="warn" class="trade_warning">protection</div>' : ''}
    <div id="acceptblock"><a id="trade_confirmbtn">Accept</a></div>
  </div>`;

describe('insertOurTradeBanner', () => {
  let doc: Document;
  beforeEach(() => {
    doc = new Window().document as unknown as Document;
    (globalThis as unknown as { document: Document }).document = doc;
  });

  test('inserts before the accept block, once, with text and logo', () => {
    doc.body.innerHTML = PAGE();
    expect(insertOurTradeBanner(doc)).toBe(true);
    expect(insertOurTradeBanner(doc)).toBe(false);
    const banners = doc.querySelectorAll(`.${TRADE_BANNER_CLASS}`);
    expect(banners.length).toBe(1);
    expect(banners[0]!.textContent).toContain(TEXT);
    expect(banners[0]!.querySelector('svg')).not.toBeNull();
    expect(banners[0]!.nextElementSibling?.id).toBe('acceptblock');
  });

  test('goes above a preceding Steam warning plaque', () => {
    doc.body.innerHTML = PAGE(true);
    insertOurTradeBanner(doc);
    const banner = doc.querySelector(`.${TRADE_BANNER_CLASS}`)!;
    expect(banner.nextElementSibling?.id).toBe('warn');
  });

  test('real Steam markup: goes above the escrow notice and the protection callout', () => {
    doc.body.innerHTML = `
      <div class="trade_confirm_box tutorial_arrow_ctn">
        <div id="trade_escrow_notice_near_button" style="display:none"></div>
        <div class="trade_protected_status_callout" style="display:none"></div>
        <div id="trade_confirmbtn" class="trade_confirmbtn ellipsis">Принять обмен</div>
        <div id="trade_confirm_message"></div>
      </div>`;
    insertOurTradeBanner(doc);
    const box = doc.querySelector('.trade_confirm_box')!;
    expect(box.firstElementChild?.classList.contains(TRADE_BANNER_CLASS)).toBe(true);
  });

  test('no accept button → nothing, no throw', () => {
    doc.body.innerHTML = '<div id="col"></div>';
    expect(insertOurTradeBanner(doc)).toBe(false);
    expect(doc.querySelector(`.${TRADE_BANNER_CLASS}`)).toBeNull();
  });
});

describe('startTradeOfferWindowPage', () => {
  const RES = 'booster-checkout.our-trades.result';
  const tick = () => new Promise((r) => setTimeout(r, 0));
  function setup(href: string) {
    const win = new Window({ url: href });
    const doc = win.document as unknown as Document;
    doc.body.innerHTML = PAGE();
    (globalThis as unknown as { document: Document; location: Location }).document = doc;
    (globalThis as unknown as { location: unknown }).location = win.location;
    const subs = new Set<(d: unknown) => void>();
    const published: unknown[] = [];
    const bus: BusApi = {
      publish(_t: string, d?: unknown) { published.push(d); },
      subscribe(_t: string, cb: (d: unknown) => void) { subs.add(cb); return () => { subs.delete(cb); }; },
    };
    const answer = (ids: string[]) => {
      const reqId = (published[0] as { reqId: string }).reqId;
      for (const cb of [...subs]) cb({ reqId, ids });
    };
    return { doc, bus, answer, published, RES };
  }
  const count = (doc: Document) => doc.querySelectorAll(`.${TRADE_BANNER_CLASS}`).length;

  test('our id → banner; dispose removes banner and style', async () => {
    const { doc, bus, answer } = setup('https://steamcommunity.com/tradeoffer/777/');
    const dispose = startTradeOfferWindowPage({ signal: new AbortController().signal } as never, { bus });
    answer(['777']);
    await tick();
    expect(count(doc)).toBe(1);
    expect(doc.querySelector('style[id^="booster-skins"]')).not.toBeNull();
    dispose();
    expect(count(doc)).toBe(0);
    expect(doc.querySelector('style[id^="booster-skins"]')).toBeNull();
  });

  test('an id checkout learns later still gets the banner, then no more asks', async () => {
    const { doc, bus, answer, published } = setup('https://steamcommunity.com/tradeoffer/777/');
    const dispose = startTradeOfferWindowPage(
      { signal: new AbortController().signal } as never, { bus, askAtMs: [0, 10, 40] },
    );
    answer(['1']);
    await new Promise((r) => setTimeout(r, 20));
    expect(count(doc)).toBe(0);
    published.shift();
    answer(['1', '777']);
    await new Promise((r) => setTimeout(r, 50));
    expect(count(doc)).toBe(1);
    expect(published).toHaveLength(1);
    dispose();
  });

  test('not our id → no banner', async () => {
    const { doc, bus, answer } = setup('https://steamcommunity.com/tradeoffer/778/');
    startTradeOfferWindowPage({ signal: new AbortController().signal } as never, { bus });
    answer(['777']);
    await tick();
    expect(count(doc)).toBe(0);
  });

  test('empty set → no banner', async () => {
    const { doc, bus, answer } = setup('https://steamcommunity.com/tradeoffer/777/');
    startTradeOfferWindowPage({ signal: new AbortController().signal } as never, { bus });
    answer([]);
    await tick();
    expect(count(doc)).toBe(0);
  });
});
