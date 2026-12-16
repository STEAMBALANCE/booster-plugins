// The offers block is the item-page lot list: one row per lot with float,
// pattern, stickers, price and a buy button. Everything the API returns is
// untrusted text/URL data, so rows are built with createElement/textContent,
// floats are normalised to 8 decimals, and only https image URLs are used.

import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { SkinLot } from '../src/lib/types';
import {
  buildSkinsOffers, ensureSkinsOffersStyles, formatFloat, removeSkinsOffersStylesIfUnused,
} from '../src/components/skins-offers';
import type { SkinsOffersOptions } from '../src/components/skins-offers';
import { LL } from '../src/i18n';

beforeEach(() => {
  const w = new Window({ url: 'https://steamcommunity.com/market/listings/730/AK-47' });
  Object.assign(globalThis, {
    document: w.document, HTMLElement: w.HTMLElement,
    HTMLButtonElement: w.HTMLButtonElement, Event: w.Event,
  });
});

const lotA: SkinLot = {
  itemId: '100',
  float: '0.017588643000000000',
  paintseed: 123,
  paintindex: 482,
  phase: null,
  stickers: [],
  img: 'https://cdn.example.test/a.png',
  rarityColor: 'eb4b4b',
  priceRub: 6800,
};

const lotB: SkinLot = {
  itemId: '123',
  float: null,
  paintseed: 0,
  paintindex: null,
  phase: 'Phase 2',
  stickers: [
    { img: 'https://cdn.example.test/s1.png', marketHashName: 'Sticker | One' },
    { img: 'https://cdn.example.test/s2.png', marketHashName: 'Sticker | Two' },
  ],
  img: 'https://cdn.example.test/b.png',
  rarityColor: '4b69ff',
  priceRub: 1234,
};

const opts: SkinsOffersOptions = {
  lots: [lotA, lotB],
  shown: 2,
  count: 2,
  minPriceRub: 1234,
  busyItemId: null,
  hasMore: false,
  loadingMore: false,
  onBuy: () => {},
  onShowMore: () => {},
};

test('fallback rows identify each version separately', () => {
  const variant = { marketHashName: 'StatTrak™ Test (Factory New)', localizedName: null, type: null };
  const root = buildSkinsOffers({ ...opts, lots: [
    { ...lotA, variant }, { ...lotB, variant: { ...variant, localizedName: 'Test (Worn)' } },
  ] });
  expect(root.querySelector('[data-sb-lot="100"]')!.textContent).toContain(variant.marketHashName);
  expect(root.querySelector('[data-sb-lot="123"]')!.textContent).toContain('Test (Worn)');
});

describe('formatFloat', () => {
  test('formats float to 8 decimals and trims zeros', () => {
    expect(formatFloat('0.017588643000000000')).toBe('0.01758864');
    expect(formatFloat('0.100000000000000000')).toBe('0.1');
    expect(formatFloat(null)).toBeNull();
  });

  test('rejects non-numeric values and trims whole numbers', () => {
    expect(formatFloat('')).toBeNull();
    expect(formatFloat('abc')).toBeNull();
    expect(formatFloat('0.000000000000000000')).toBe('0');
    expect(formatFloat('1')).toBe('1');
  });
});

describe('buildSkinsOffers', () => {
  test('renders the first N lots, price, float, pattern and stickers', () => {
    const root = buildSkinsOffers({
      lots: [lotA, lotB], shown: 1, count: 2, minPriceRub: 6800,
      busyItemId: null, hasMore: false, loadingMore: false,
      onBuy: () => {}, onShowMore: () => {},
    });
    expect(root.id).toBe('booster-skins-offers');
    expect(root.classList.contains('booster-skins-offers')).toBe(true);
    expect(root.querySelectorAll('[data-sb-lot]')).toHaveLength(1);
    expect(root.textContent).toContain('0.01758864');
    expect(root.textContent).toContain('Паттерн');
    expect(root.textContent).toContain('6\u00a0800');
  });

  test('shows event tickets after the price only for lots that grant them', () => {
    const root = buildSkinsOffers({ ...opts, lots: [{ ...lotA, tickets: 3 }, lotB] });
    const badge = root.querySelector<HTMLElement>('[data-sb-lot="100"] [data-sb-tickets]')!;
    expect(badge.textContent).toBe('+3');
    expect(badge.querySelector('svg')).not.toBeNull();
    expect(badge.previousElementSibling?.classList.contains('booster-skins-lot-price')).toBe(true);
    expect(root.querySelector('[data-sb-lot="123"] [data-sb-tickets]')).toBeNull();
  });

  test('renders header count and min price', () => {
    const root = buildSkinsOffers(opts);
    expect(root.textContent).toContain('2 лотов');
    expect(root.textContent).toContain('от 1\u00a0234');
  });

  test('omits pattern for zero/null seed and omits float when null', () => {
    const root = buildSkinsOffers({ ...opts, lots: [lotB] });
    const row = root.querySelector('[data-sb-lot]')!;
    expect(row.textContent).not.toContain('Паттерн');
    expect(row.textContent).not.toContain('Float');
    expect(row.textContent).toContain('Phase 2');
  });

  test('renders a lot image only for https urls', () => {
    const root = buildSkinsOffers({ ...opts, lots: [lotA] });
    const img = root.querySelector<HTMLImageElement>('.booster-skins-lot-img img')!;
    expect(img.getAttribute('src')).toBe('https://cdn.example.test/a.png');
    expect(img.getAttribute('alt')).toBe('');
    expect(img.getAttribute('loading')).toBe('lazy');
  });

  test('sanitizes rarity colour into the left stripe', () => {
    const root = buildSkinsOffers(opts);
    const stripes = root.querySelectorAll<HTMLElement>('.booster-skins-lot-rarity');
    expect(stripes).toHaveLength(2);
    expect(stripes[0]!.getAttribute('style') ?? '').toContain('eb4b4b');
    expect(stripes[1]!.getAttribute('style') ?? '').toContain('4b69ff');

    const bad = buildSkinsOffers({
      ...opts,
      lots: [{ ...lotA, rarityColor: 'red; background:url(javascript:alert(1))' }],
    });
    const stripe = bad.querySelector<HTMLElement>('.booster-skins-lot-rarity')!;
    expect(stripe.getAttribute('style') ?? '').not.toContain('javascript:');
  });

  test('renders up to four sticker icons and a +N overflow', () => {
    const stickers = Array.from({ length: 5 }, (_, i) => ({
      img: `https://cdn.example.test/s${i}.png`,
      marketHashName: `Sticker | ${i}`,
    }));
    const root = buildSkinsOffers({ ...opts, lots: [{ ...lotA, stickers }] });
    const icons = root.querySelectorAll<HTMLImageElement>('.booster-skins-lot-sticker');
    expect(icons).toHaveLength(4);
    expect(icons[0]!.getAttribute('title')).toBe('Sticker | 0');
    expect(root.querySelector('.booster-skins-lot-sticker-more')!.textContent).toBe('+1');
  });

  test('buy button passes the clicked lot and disabled while busy', () => {
    const seen: string[] = [];
    const root = buildSkinsOffers({
      ...opts, busyItemId: '100', onBuy: (lot) => seen.push(lot.itemId),
    });
    const buttons = root.querySelectorAll<HTMLButtonElement>('[data-sb-buy]');
    expect(buttons).toHaveLength(2);
    expect(buttons[0]!.disabled).toBe(true);
    expect(buttons[1]!.disabled).toBe(false);
    // The busy one says so: spinner + aria-busy; the idle one has neither.
    expect(buttons[0]!.getAttribute('aria-busy')).toBe('true');
    expect(buttons[0]!.querySelector('.booster-skins-spinner')).not.toBeNull();
    expect(buttons[0]!.textContent).toBe(LL.skins.buy());
    expect(buttons[1]!.hasAttribute('aria-busy')).toBe(false);
    expect(buttons[1]!.querySelector('.booster-skins-spinner')).toBeNull();

    buttons[1]!.click();
    expect(seen).toEqual(['123']);
  });

  test('show more appears while more lots remain and calls onShowMore', () => {
    let calls = 0;
    const root = buildSkinsOffers({
      ...opts, shown: 1, hasMore: false, onShowMore: () => calls++,
    });
    const more = root.querySelector<HTMLButtonElement>('[data-sb-more]')!;
    expect(more.textContent).toBe('Показать ещё');
    expect(more.disabled).toBe(false);
    more.click();
    expect(calls).toBe(1);
  });

  test('show more is hidden when everything is shown', () => {
    const root = buildSkinsOffers(opts);
    expect(root.querySelector('[data-sb-more]')).toBeNull();
  });

  test('show more is disabled while loading', () => {
    const root = buildSkinsOffers({ ...opts, shown: 1, loadingMore: true });
    const more = root.querySelector<HTMLButtonElement>('[data-sb-more]')!;
    expect(more.disabled).toBe(true);
    expect(more.textContent).toBe(LL.skins.loading());
    expect(more.getAttribute('aria-busy')).toBe('true');
    expect(more.querySelector('.booster-skins-spinner')).not.toBeNull();
  });

  test('never injects untrusted html/image urls', () => {
    const root = buildSkinsOffers({
      ...opts,
      lots: [{
        ...lotA,
        img: 'javascript:alert(1)',
        stickers: [{ img: 'javascript:x', marketHashName: '<img>' }],
      }],
    });
    expect(root.innerHTML).not.toContain('javascript:');
    expect(root.textContent).toContain('<img>');
    expect(root.querySelector('.booster-skins-lot-img img')).toBeNull();
    expect(root.querySelector('img[src^="javascript:"]')).toBeNull();
  });
});

describe('buildSkinsOffers 3D button', () => {
  test('adds a 3D button next to the price only for lots that can be shown', () => {
    const opened: string[] = [];
    const root = buildSkinsOffers({
      ...opts,
      canInspect3d: (l) => l.itemId === '100',
      onInspect3d: (l) => opened.push(l.itemId),
    });
    const button = root.querySelector<HTMLButtonElement>('[data-sb-lot="100"] [data-sb-3d]')!;
    expect(button.parentElement!.classList.contains('booster-skins-lot-footer')).toBe(true);
    button.click();
    expect(opened).toEqual(['100']);
    expect(root.querySelector('[data-sb-lot="123"] [data-sb-3d]')).toBeNull();
    expect(buildSkinsOffers(opts).querySelector('[data-sb-3d]')).toBeNull();
  });
});

describe('offers styles', () => {
  test('styles are injected once and removed when unused', () => {
    ensureSkinsOffersStyles();
    ensureSkinsOffersStyles();
    expect(document.querySelectorAll('#booster-skins-offers-style')).toHaveLength(1);
    expect(document.getElementById('booster-skins-offers-style')!.textContent)
      .toContain('#booster-skins-offers');

    const root = buildSkinsOffers(opts);
    document.body.appendChild(root);
    removeSkinsOffersStylesIfUnused();
    expect(document.getElementById('booster-skins-offers-style')).not.toBeNull();

    root.remove();
    removeSkinsOffersStylesIfUnused();
    expect(document.getElementById('booster-skins-offers-style')).toBeNull();
  });
});
