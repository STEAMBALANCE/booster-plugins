// strings-allow-cyrillic: file — fixtures are Steam's RU markup and the
// rendered RU copy is asserted through the real `LL` accessors.
//
// The native builders clone Steam's own nodes and refill them with our lots,
// so the tests run against verbatim excerpts of the live market markup and
// check both the structural lookup and every value we write into the clone.

import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { SkinLot } from '../src/lib/types';
import { LL } from '../src/i18n';
import {
  buildListingCards, buildOrdersBlock, cheapestLot, findStickerTemplate, findSteamMount,
  formatSteamRub, orderRows, steamMountConnected,
  type ListingCardsOptions,
} from '../src/components/skins-native';
import {
  CARD_DOPPLER, CARD_DOTA, CARD_PLAIN, CARD_STICKERS, COMMODITY_PAGE, listingPage,
} from './fixtures/steam-market';

function installDom(html: string): void {
  const w = new Window({ url: 'https://steamcommunity.com/market/listings/730/x' });
  (w as unknown as { SyntaxError: typeof SyntaxError }).SyntaxError = SyntaxError;
  Object.assign(globalThis, {
    window: w, document: w.document, HTMLElement: w.HTMLElement,
    HTMLButtonElement: w.HTMLButtonElement, Event: w.Event,
  });
  document.body.innerHTML = html;
}

function lot(n: number, extra: Partial<SkinLot> = {}): SkinLot {
  return {
    itemId: String(500 + n),
    float: '0.15',
    paintseed: 42,
    paintindex: 1,
    phase: null,
    stickers: [],
    img: `https://cdn.example.test/lot${n}.png`,
    rarityColor: 'd32ce6',
    priceRub: 300 + n,
    ...extra,
  };
}

function cardOpts(lots: SkinLot[], extra: Partial<ListingCardsOptions> = {}): ListingCardsOptions {
  return {
    lots, shown: lots.length, busyItemId: null, hasMore: false, loadingMore: false,
    onBuy: () => {}, onShowMore: () => {}, ...extra,
  };
}

const NBSP = ' ';

beforeEach(() => installDom(''));

describe('formatSteamRub / orderRows / cheapestLot', () => {
  test('prints rubles the way Steam does', () => {
    expect(formatSteamRub(1234.5)).toBe(`1${NBSP}234,5${NBSP}₽`);
    expect(formatSteamRub(87)).toBe(`87${NBSP}₽`);
  });

  test('groups equal prices, caps at five levels and adds an or-higher row', () => {
    const lots = [7, 1, 1, 2, 3, 4, 5, 6].map((n, i) => lot(i, { priceRub: n * 100 }));
    const rows = orderRows(lots, 20);
    expect(rows).toHaveLength(6);
    expect(rows[0]).toEqual({ price: formatSteamRub(100), count: 2 });
    expect(rows[4]).toEqual({ price: formatSteamRub(500), count: 1 });
    expect(rows[5]).toEqual({
      price: LL.skins.orders_or_more({ price: formatSteamRub(600) }),
      count: 20 - 6,
    });
  });

  test('no or-higher row when every lot is listed', () => {
    expect(orderRows([lot(1), lot(2)], 2)).toHaveLength(2);
    expect(orderRows([], 0)).toEqual([]);
  });

  test('cheapestLot picks the minimum price', () => {
    expect(cheapestLot([lot(5), lot(1), lot(3)])!.itemId).toBe('501');
    expect(cheapestLot([])).toBeNull();
  });
});

describe('findSteamMount', () => {
  test('finds the listing card and its grid', () => {
    installDom(listingPage([CARD_PLAIN, CARD_STICKERS]));
    const mount = findSteamMount();
    expect(mount?.kind).toBe('grid');
    if (mount?.kind !== 'grid') return;
    expect(mount.grid.classList.contains('listing-grid')).toBe(true);
    expect(mount.card.parentElement).toBe(mount.grid);
    expect(steamMountConnected(mount)).toBe(true);
    mount.card.remove();
    expect(steamMountConnected(mount)).toBe(false);
  });

  test('finds the sell block (first in DOM order) on a commodity page', () => {
    installDom(COMMODITY_PAGE);
    const mount = findSteamMount();
    expect(mount?.kind).toBe('orders');
    if (mount?.kind !== 'orders') return;
    expect(mount.block.classList.contains('sell-block')).toBe(true);
    expect(mount.container.classList.contains('orders-row')).toBe(true);
  });

  test('ignores our own clones and legacy links', () => {
    installDom(`<div id="booster-skins-offers">${CARD_PLAIN}</div>
      <div><table><tbody><tr><td>1</td></tr></tbody></table><a data-accent-color="green">x</a></div>`);
    expect(findSteamMount()).toBeNull();
  });
});

describe('buildListingCards', () => {
  test('fills a cloned card with the lot and keeps the template untouched', () => {
    installDom(listingPage([CARD_PLAIN]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const bought: SkinLot[] = [];
    const lotA = lot(1, { float: '0.0175886430000', paintseed: 661, priceRub: 1234.5 });
    const root = buildListingCards(mount.card, null, cardOpts([lotA], {
      onBuy: (l) => bought.push(l),
    }))!;
    expect(root.id).toBe('booster-skins-offers');
    expect(root.classList.contains('booster-skins-native--grid')).toBe(true);

    const card = root.querySelector<HTMLElement>('[data-sb-lot="501"]')!;
    expect(card.classList.contains('booster-skins-native-card')).toBe(true);
    // Same item: Steam's category and name stay.
    expect(card.textContent).toContain('M4A1-S | Чёрный лотос (Поношенное)');
    const values = [...card.querySelectorAll('[style*="--white-space:pre-wrap"]')]
      .map((el) => el.textContent);
    expect(values).toEqual(['661', '0,017588643']);
    const image = card.querySelector<HTMLElement>('[style*="--bg-image"]')!;
    expect(image.style.getPropertyValue('--bg-image')).toBe('url("https://cdn.example.test/lot1.png")');
    const marker = card.querySelector<HTMLElement>('.wear-marker')!;
    expect(marker.style.getPropertyValue('inset-inline-start')).toContain('1.7589%');
    expect(card.textContent).toContain(`1${NBSP}234,5${NBSP}₽`);
    expect(card.textContent).not.toContain('329,70');

    const button = card.querySelector<HTMLButtonElement>('[data-sb-buy]')!;
    expect(button.textContent).toBe(LL.skins.buy());
    // Our branded button (green + swirl), not Steam's green-accent one.
    expect(button.classList.contains('booster-skins-native-buy--card')).toBe(true);
    expect(button.querySelector('.booster-skins-native-buy-icon svg')).not.toBeNull();
    expect(button.hasAttribute('data-accent-color')).toBe(false);
    expect(card.querySelector('[data-accent-color]')).toBeNull();
    button.click();
    expect(bought.map((l) => l.itemId)).toEqual(['501']);

    // The Steam card itself is not modified.
    expect(mount.card.textContent).toContain('329,70');
    expect(mount.card.hasAttribute('data-sb-lot')).toBe(false);
  });

  test('drops rows the lot cannot fill and the wear bar without a float', () => {
    installDom(listingPage([CARD_STICKERS]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([
      lot(1, { float: null, paintseed: 0 }),
    ]))!;
    const card = root.firstElementChild as HTMLElement;
    expect(card.querySelectorAll('[style*="--white-space:pre-wrap"]')).toHaveLength(0);
    expect(card.textContent).not.toContain('мой ярлык');
    expect(card.querySelector('.wear-marker')).toBeNull();
    // The template's stickers belong to Steam's listing, not ours.
    expect(card.querySelector('img')).toBeNull();
  });

  test('renders our stickers with the sticker strip borrowed from any card', () => {
    installDom(listingPage([CARD_PLAIN, CARD_STICKERS]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const strip = findStickerTemplate(mount.grid);
    expect(strip?.classList.contains('sticker-strip')).toBe(true);
    const root = buildListingCards(mount.card, strip, cardOpts([lot(1, {
      stickers: [
        { img: 'https://cdn.example.test/s1.png', marketHashName: 'Sticker | One' },
        { img: 'javascript:alert(1)', marketHashName: 'Bad' },
      ],
    })]))!;
    const imgs = [...root.querySelectorAll<HTMLImageElement>('img')];
    expect(imgs.map((img) => img.getAttribute('src'))).toEqual(['https://cdn.example.test/s1.png']);
    expect(imgs[0]!.alt).toBe('Sticker | One');
    expect(imgs[0]!.parentElement!.classList.contains('tool-tip-source')).toBe(false);
  });

  test('hides the Steam image for a null or non-https lot image', () => {
    for (const img of ['http://insecure.example/x.png', null]) {
      installDom(listingPage([CARD_DOTA]));
      const mount = findSteamMount();
      if (mount?.kind !== 'grid') throw new Error('no grid');
      const root = buildListingCards(mount.card, null, cardOpts([
        lot(1, { img, float: null, paintseed: null }),
      ]))!;
      const image = root.querySelector<HTMLElement>('[style*="--bg-image"]')!;
      expect(image.getAttribute('style')).toMatch(/--bg-image:\s*none/);
      expect(root.innerHTML).not.toContain('economy/image/dota');
    }
  });

  test('fills catalogue, pattern and float rows of a Doppler card from the lot', () => {
    installDom(listingPage([CARD_DOPPLER]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([
      lot(1, { paintindex: 415, paintseed: 77, float: '0.0123', phase: null }),
    ]))!;
    const rows = [...root.querySelectorAll('[style*="--white-space:pre-wrap"]')]
      .map((v) => v.parentElement!.textContent);
    expect(rows).toEqual(['Номер в каталоге: 415', 'Шаблон раскраски: 77', 'Степень износа: 0,0123']);
  });

  test('a missing paintindex removes only the catalogue row', () => {
    installDom(listingPage([CARD_DOPPLER]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([
      lot(1, { paintindex: null, paintseed: 77 }),
    ]))!;
    const rows = [...root.querySelectorAll('[style*="--white-space:pre-wrap"]')]
      .map((v) => v.parentElement!.textContent);
    expect(rows).toEqual(['Шаблон раскраски: 77', 'Степень износа: 0,15']);
  });

  test('adds a phase row after the float row', () => {
    installDom(listingPage([CARD_DOPPLER]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([
      lot(1, { paintindex: 415, phase: 'Ruby<b>' }),
    ]))!;
    const rows = [...root.querySelectorAll('[style*="--white-space:pre-wrap"]')]
      .map((v) => v.parentElement!);
    expect(rows).toHaveLength(4);
    expect(rows[3]!.textContent).toBe(`${LL.skins.phase_label()}: Ruby<b>`);
    expect(rows[3]!.querySelector('b')).toBeNull();
    expect(rows[2]!.nextElementSibling).toBe(rows[3]!);
  });

  test('removes a numeric name-tag row after the float row', () => {
    installDom(listingPage([CARD_DOPPLER.replace('</div></div><div class="-WLDzX6sZ1c-',
      '</div><div class="NWgTAn1-iiQ-">Ярлык<!-- -->: <span style="--white-space:pre-wrap">777</span></div></div><div class="-WLDzX6sZ1c-')]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([lot(1)]))!;
    expect(root.textContent).not.toContain('777');
    expect(root.querySelectorAll('[style*="--white-space:pre-wrap"]')).toHaveLength(3);
  });

  test('returns null when the price span next to the buy button is missing', () => {
    installDom(listingPage([CARD_PLAIN.replace(/<span class="IokSIloSPlA-"[^>]*>[^<]*<\/span>(<button)/, '$1')]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    expect(buildListingCards(mount.card, null, cardOpts([lot(1)]))).toBeNull();
  });

  test('shows the requested count, a more tile and the busy state', () => {
    installDom(listingPage([CARD_PLAIN]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    let more = 0;
    const lots = [1, 2, 3, 4, 5, 6, 7].map((n) => lot(n));
    const root = buildListingCards(mount.card, null, cardOpts(lots, {
      shown: 5, busyItemId: '502', onShowMore: () => { more += 1; },
    }))!;
    expect(root.querySelectorAll('[data-sb-lot]')).toHaveLength(5);
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('[data-sb-buy]')];
    expect(buttons.map((b) => b.disabled)).toEqual([false, true, false, false, false]);
    const tile = root.querySelector<HTMLElement>('.booster-skins-native-more')!;
    expect(tile.querySelector('.booster-skins-native-more-logo svg')).not.toBeNull();
    expect(tile.querySelector('.booster-skins-native-more-caption')!.textContent)
      .toBe(LL.skins.offers_title());
    root.querySelector<HTMLButtonElement>('[data-sb-more]')!.click();
    expect(more).toBe(1);
  });

  test('returns null for a template without a buy button', () => {
    installDom('<div><div style="--bg-image:url(https://x.test/a)"></div></div>');
    expect(buildListingCards(document.body.firstElementChild as HTMLElement, null,
      cardOpts([lot(1)]))).toBeNull();
  });
});

describe('buildOrdersBlock', () => {
  test('clones the sell block with our heading, depth table and cheapest buy', () => {
    installDom(COMMODITY_PAGE);
    const mount = findSteamMount();
    if (mount?.kind !== 'orders') throw new Error('no orders');
    const bought: SkinLot[] = [];
    const lots = [lot(3, { priceRub: 900 }), lot(1, { priceRub: 850 }), lot(2, { priceRub: 850 })];
    const block = buildOrdersBlock(mount.block, {
      lots, minPriceRub: 850, count: 9, busy: false, onBuy: (l) => bought.push(l),
    })!;
    expect(block.id).toBe('booster-skins-offers');
    expect(block.classList.contains('booster-skins-native--orders')).toBe(true);

    const heading = block.querySelector<HTMLElement>('.heading')!;
    expect(heading.querySelector('.booster-skins-native-logo svg')).not.toBeNull();
    expect(heading.textContent!.trim()).toBe(
      `${LL.skins.orders_heading_prefix()} ${formatSteamRub(850)} ${LL.skins.orders_heading_suffix()} 9`,
    );
    // Values keep Steam's highlighted span style.
    expect([...heading.querySelectorAll('.value')].map((s) => s.textContent))
      .toEqual([formatSteamRub(850), '9']);

    const cells = [...block.querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td span')].map((s) => s.textContent));
    expect(cells).toEqual([
      [formatSteamRub(850), '2'],
      [formatSteamRub(900), '1'],
      [LL.skins.orders_or_more({ price: formatSteamRub(900) }), '6'],
    ]);
    // Steam's own column headers stay.
    expect(block.querySelector('thead')!.textContent).toBe('ЦенаКол-во');

    const button = block.querySelector<HTMLButtonElement>('[data-sb-buy]')!;
    expect(button.classList.contains('booster-skins-native-buy--block')).toBe(true);
    expect(button.querySelector('svg')).not.toBeNull();
    expect(block.querySelector('[data-accent-color]')).toBeNull();
    button.click();
    expect(bought.map((l) => l.itemId)).toEqual(['501']);
    expect(mount.block.textContent).toContain('Заявок на продажу');
  });

  test('busy disables the buy button; no lots or no table rows → null', () => {
    installDom(COMMODITY_PAGE);
    const mount = findSteamMount();
    if (mount?.kind !== 'orders') throw new Error('no orders');
    const block = buildOrdersBlock(mount.block, {
      lots: [lot(1)], minPriceRub: null, count: 1, busy: true, onBuy: () => {},
    })!;
    expect(block.querySelector<HTMLButtonElement>('[data-sb-buy]')!.disabled).toBe(true);
    expect(buildOrdersBlock(mount.block, {
      lots: [], minPriceRub: null, count: 0, busy: false, onBuy: () => {},
    })).toBeNull();
    mount.block.querySelector('tbody')!.textContent = '';
    expect(buildOrdersBlock(mount.block, {
      lots: [lot(1)], minPriceRub: null, count: 1, busy: false, onBuy: () => {},
    })).toBeNull();
  });
});
