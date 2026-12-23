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
import { buildGridSkeleton } from '../src/components/skins-skeleton';
import {
  CARD_DOPPLER, CARD_DOTA, CARD_PLAIN, CARD_STICKERS, COMMODITY_PAGE, linkedCard, listingListPage, listingPage,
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
    expect(rows[0]).toEqual({ price: formatSteamRub(100), count: 2, tickets: null });
    expect(rows[4]).toEqual({ price: formatSteamRub(500), count: 1, tickets: null });
    expect(rows[5]).toEqual({
      price: LL.skins.orders_or_more({ price: formatSteamRub(600) }),
      count: 20 - 6,
      tickets: null,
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

  test('grid view: no wrappers between the card and the grid', () => {
    installDom(listingPage([CARD_PLAIN, CARD_STICKERS]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    expect(mount.wrap).toEqual([]);
  });

  test('list view: the list is the grid, the row wrappers are kept for cloning', () => {
    installDom(listingListPage([CARD_PLAIN, CARD_STICKERS]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    expect(mount.grid.classList.contains('listing-list')).toBe(true);
    expect(mount.wrap.map((w) => w.classList[1])).toEqual(['list-item', 'list-frame']);
    expect(mount.wrap[0]!.parentElement).toBe(mount.grid);
    expect(mount.card.parentElement).toBe(mount.wrap[1]!);
    expect(steamMountConnected(mount)).toBe(true);
    mount.wrap[0]!.remove();
    expect(steamMountConnected(mount)).toBe(false);
  });

  test('list view: our block already inside a row frame does not count as a sibling', () => {
    installDom(listingListPage([CARD_PLAIN, CARD_STICKERS]));
    document.querySelector('.list-frame')!.insertAdjacentHTML('afterbegin', '<div id="booster-skins-offers"></div>');
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    expect(mount.grid.classList.contains('listing-list')).toBe(true);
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

describe('list view', () => {
  test('each card is wrapped in empty copies of Steam\'s row wrappers', () => {
    installDom(listingListPage([CARD_PLAIN, CARD_STICKERS]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([lot(1), lot(2)], { wrap: mount.wrap }))!;
    const units = [...root.children].filter((el) => el.querySelector('[data-sb-lot]'));
    expect(units).toHaveLength(2);
    for (const unit of units) {
      expect(unit.classList.contains('list-item')).toBe(true);
      const frame = unit.firstElementChild!;
      expect(unit.children).toHaveLength(1);
      expect(frame.classList.contains('list-frame')).toBe(true);
      expect(frame.children).toHaveLength(1);
      expect(frame.firstElementChild!.hasAttribute('data-sb-lot')).toBe(true);
    }
    // Steam's own row keeps its card.
    expect(mount.wrap[1]!.children).toHaveLength(1);
    expect(mount.wrap[1]!.firstElementChild).toBe(mount.card);
  });

  test('grid view: cards stay bare', () => {
    installDom(listingPage([CARD_PLAIN]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([lot(1)], { wrap: mount.wrap }))!;
    expect(root.firstElementChild!.hasAttribute('data-sb-lot')).toBe(true);
  });

  test('no SBP ribbon on a row card', () => {
    installDom(listingListPage([CARD_PLAIN, CARD_STICKERS]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    mount.card.style.setProperty('position', 'static');
    const root = buildListingCards(mount.card, null, cardOpts([lot(1)], { wrap: mount.wrap }))!;
    expect(root.querySelector('.booster-skins-sbp')).toBeNull();
    expect(root.querySelector('.booster-skins-native-tags')).toBeNull();
  });

  test('the loading placeholder is wrapped the same way', () => {
    installDom(listingListPage([CARD_PLAIN, CARD_STICKERS]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const skeleton = buildGridSkeleton(mount.card, mount.wrap);
    const unit = skeleton.firstElementChild!;
    expect(unit.classList.contains('list-item')).toBe(true);
    expect(unit.querySelector('.booster-skins-skeleton-card')).not.toBeNull();
  });
});

describe('cards linked to Steam listings', () => {
  // A copied link keeps its href but not React's click handler: a click on our
  // card would load the page for Steam's own listing.
  const linkedPage = () => listingPage([linkedCard(CARD_PLAIN, '111'), linkedCard(CARD_STICKERS, '222')]);

  test('the link is a row wrapper of the card', () => {
    installDom(linkedPage());
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    expect(mount.grid.classList.contains('listing-grid')).toBe(true);
    expect(mount.wrap.map((w) => w.tagName)).toEqual(['A']);
  });

  test('our cards keep the wrapper but link nowhere', () => {
    installDom(linkedPage());
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([lot(1), lot(2)], { wrap: mount.wrap }))!;
    const units = [...root.children].filter((el) => el.querySelector('[data-sb-lot]'));
    expect(units).toHaveLength(2);
    for (const unit of units) expect(unit.classList.contains('card-link')).toBe(true);
    expect(root.querySelector('[href]')).toBeNull();
    // Steam's own link is untouched.
    expect(mount.wrap[0]!.getAttribute('href')).toBe('?detail=111');
  });

  // The link has no box (display: contents), so anything positioned against it
  // lands on the whole listing grid: it once drew our frame around all items.
  test('the wrapper carries no class of ours', () => {
    installDom(linkedPage());
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([lot(1)], { wrap: mount.wrap }))!;
    expect(root.firstElementChild!.className).toBe(mount.wrap[0]!.className);
    expect(buildGridSkeleton(mount.card, mount.wrap).firstElementChild!.className)
      .toBe(mount.wrap[0]!.className);
  });

  test('links inside the template card are dropped too', () => {
    installDom(listingPage([CARD_PLAIN, CARD_STICKERS]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    mount.card.firstElementChild!.insertAdjacentHTML('beforeend', '<a href="?detail=333">x</a>');
    const root = buildListingCards(mount.card, null, cardOpts([lot(1)], { wrap: mount.wrap }))!;
    expect(root.querySelector('[href]')).toBeNull();
  });

  test('the loading placeholder links nowhere', () => {
    installDom(linkedPage());
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const skeleton = buildGridSkeleton(mount.card, mount.wrap);
    expect(skeleton.querySelector('.booster-skins-skeleton-card')).not.toBeNull();
    expect(skeleton.querySelector('[href]')).toBeNull();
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

  test('puts a 3D button into the image overlay for lots that can be shown', () => {
    installDom(listingPage([CARD_PLAIN]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    mount.card.style.setProperty('position', 'static'); // list view: no tags row
    const opened: string[] = [];
    const bought: SkinLot[] = [];
    const root = buildListingCards(mount.card, null, cardOpts([lot(1), lot(2)], {
      canInspect3d: (l) => l.itemId === '501',
      onInspect3d: (l) => opened.push(l.itemId),
      onBuy: (l) => bought.push(l),
    }))!;

    const withLink = root.querySelector<HTMLElement>('[data-sb-lot="501"]')!;
    const button = withLink.querySelector<HTMLButtonElement>('[data-sb-3d]')!;
    expect(button).not.toBeNull();
    expect(button.textContent).toBe(LL.skins.inspect_3d());
    expect(button.title).toBe(LL.skins.inspect_3d_title());
    // Inside Steam's absolute overlay of the image box, not floating.
    const overlay = button.parentElement!;
    expect(overlay.getAttribute('style')).toContain('--position:absolute');
    expect(overlay.children).toHaveLength(1);
    expect(button.classList.contains('booster-skins-native-3d--float')).toBe(false);

    button.click();
    expect(opened).toEqual(['501']);
    expect(bought).toEqual([]);

    expect(root.querySelector('[data-sb-lot="502"] [data-sb-3d]')).toBeNull();
    // The Steam template is untouched.
    expect(mount.card.querySelector('[data-sb-3d]')).toBeNull();
  });

  // Steam's grid row grows with a neighbour's stickers: tags tied to the image
  // would hang in the middle of a card that has none.
  test('the 3D button and the ribbon sit right above the first details row', () => {
    installDom(listingPage([CARD_STICKERS]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    mount.card.style.setProperty('position', 'relative');
    const sticker = { img: 'https://cdn.example.test/s.png', marketHashName: 'S', type: 'sticker' } as SkinLot['stickers'][number];
    const root = buildListingCards(mount.card, findStickerTemplate(mount.grid), cardOpts(
      [lot(1), lot(2, { stickers: [sticker] })],
      { canInspect3d: () => true, onInspect3d: () => {} },
    ))!;
    const column = (id: string): HTMLElement =>
      [...root.querySelector(`[data-sb-lot="${id}"]`)!.children]
        .find((el) => el.querySelector('[data-sb-lot-buy], .booster-skins-native-buy')) as HTMLElement;
    for (const id of ['501', '502']) {
      const tags = column(id).firstElementChild!;
      expect(tags.classList.contains('booster-skins-native-tags')).toBe(true);
      expect(tags.querySelectorAll('[data-sb-3d]')).toHaveLength(1);
      expect(tags.querySelectorAll('.booster-skins-sbp')).toHaveLength(1);
      expect(root.querySelectorAll(`[data-sb-lot="${id}"] [data-sb-3d]`)).toHaveLength(1);
    }
    const above = 'booster-skins-native-tags--stickers';
    expect(column('501').firstElementChild!.classList.contains(above)).toBe(false);
    expect(column('502').firstElementChild!.classList.contains(above)).toBe(true);
    expect(column('502').children[1]!.querySelector('img')).not.toBeNull();
  });

  test('a grid card carries one SBP ribbon', () => {
    installDom(listingPage([CARD_PLAIN]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    mount.card.style.setProperty('position', 'relative');
    const root = buildListingCards(mount.card, null, cardOpts([lot(1), lot(2)]))!;
    for (const card of root.querySelectorAll('[data-sb-lot]')) {
      expect(card.querySelectorAll('.booster-skins-sbp')).toHaveLength(1);
    }
    expect(mount.card.querySelector('.booster-skins-sbp')).toBeNull();
  });

  test('floats the 3D button in the image box when Steam has no overlay', () => {
    installDom(listingPage([CARD_PLAIN]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    mount.card.style.setProperty('position', 'static');
    mount.card.querySelector('[style*="--position:absolute"]')!.remove();
    const root = buildListingCards(mount.card, null, cardOpts([lot(1)], {
      canInspect3d: () => true,
      onInspect3d: () => {},
    }))!;
    const button = root.querySelector<HTMLButtonElement>('[data-sb-3d]')!;
    expect(button.classList.contains('booster-skins-native-3d--float')).toBe(true);
    expect(button.parentElement!.style.getPropertyValue('position')).toBe('relative');
  });

  test('no 3D button without the inspect wiring', () => {
    installDom(listingPage([CARD_PLAIN]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([lot(1)], {
      canInspect3d: () => true,
    }))!;
    expect(root.querySelector('[data-sb-3d]')).toBeNull();
  });

  test('fills attribute rows in live-DOM markup (space after the style colon)', () => {
    // Steam's live DOM serialises styles as "--white-space: pre-wrap;"; the
    // captured fixtures have no space. Both must be filled from the lot.
    const live = CARD_PLAIN.replace(/style="([^"]*)"/g, (_m, s: string) =>
      `style="${s.replace(/:/g, ': ').replace(/;/g, '; ')}"`);
    expect(live).toContain('--white-space: pre-wrap');
    installDom(listingPage([live]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([
      lot(1, { float: '0.75049603', paintseed: 490 }),
    ]))!;
    const values = [...root.querySelectorAll('[style*="--white-space: pre-wrap"]')]
      .map((el) => el.textContent);
    expect(values).toEqual(['490', '0,75049603']);
    expect(root.textContent).not.toContain('937');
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

  test('name tag first, phase and charm pattern after the float, all as text', () => {
    installDom(listingPage([CARD_DOPPLER]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([
      lot(1, {
        paintindex: 415, paintseed: 77, float: '0.0123', phase: 'Ruby',
        nametag: '<img src=x onerror=alert(1)>Мой',
        stickers: [
          { type: 'sticker', img: null, marketHashName: 'Sticker | A', slot: 0 },
          { type: 'keychain', img: null, marketHashName: 'Charm | B', keychainId: 9, pattern: 41222 },
        ],
      }),
    ]))!;
    const rows = [...root.querySelectorAll('[style*="--white-space:pre-wrap"]')]
      .map((v) => v.parentElement!);
    expect(rows.map((r) => r.textContent)).toEqual([
      `${LL.skins.nametag_label()}: <img src=x onerror=alert(1)>Мой`,
      'Номер в каталоге: 415',
      'Шаблон раскраски: 77',
      'Степень износа: 0,0123',
      `${LL.skins.phase_label()}: Ruby`,
      `${LL.skins.charm_pattern_label()}: 41222`,
    ]);
    expect(root.querySelector('img[src="x"]')).toBeNull();
    expect(new Set(rows.map((r) => r.parentElement)).size).toBe(1);
  });

  test('no name tag or charm pattern → no extra rows', () => {
    installDom(listingPage([CARD_DOPPLER]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([
      lot(1, {
        paintindex: 415, paintseed: 77, nametag: null,
        stickers: [{ type: 'keychain', img: null, marketHashName: 'Charm | B' }],
      }),
    ]))!;
    expect(root.querySelectorAll('[style*="--white-space:pre-wrap"]')).toHaveLength(3);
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
    // Only the busy card swaps its swirl for a spinner.
    expect(buttons.map((b) => b.querySelector('.booster-skins-spinner') !== null))
      .toEqual([false, true, false, false, false]);
    expect(buttons[1]!.getAttribute('aria-busy')).toBe('true');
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
    expect(block.querySelector('[data-sb-buy] .booster-skins-spinner')).not.toBeNull();
    expect(buildOrdersBlock(mount.block, {
      lots: [], minPriceRub: null, count: 0, busy: false, onBuy: () => {},
    })).toBeNull();
    mount.block.querySelector('tbody')!.textContent = '';
    expect(buildOrdersBlock(mount.block, {
      lots: [lot(1)], minPriceRub: null, count: 1, busy: false, onBuy: () => {},
    })).toBeNull();
  });
});

describe('buildListingCards: per-lot version', () => {
  test('missing translations use the exact name and malformed headers reject the clone', () => {
    installDom(listingPage([CARD_PLAIN]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const variant = { marketHashName: 'StatTrak™ Test (Factory New)', localizedName: null, type: null };
    const options = cardOpts([lot(1, { variant })]);
    const root = buildListingCards(mount.card, null, options)!;
    expect(root.textContent).toContain(variant.marketHashName);
    expect(root.textContent).not.toContain('Засекреченное');
    mount.card.firstElementChild!.appendChild(document.createElement('span'));
    expect(buildListingCards(mount.card, null, options)).toBeNull();
  });

  test('a lot of another version gets its own Steam name and type line', () => {
    installDom(listingPage([CARD_PLAIN]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([
      lot(1, { variant: { marketHashName: 'StatTrak™ M4A1-S | Black Lotus (Factory New)', localizedName: 'StatTrak™ M4A1-S | Чёрный лотос (Прямо с завода)', type: 'Винтовка StatTrak™, Засекреченное' } }),
      lot(2),
    ]))!;
    const first = root.querySelector<HTMLElement>('[data-sb-lot="501"]')!;
    expect(first.textContent).toContain('StatTrak™ M4A1-S | Чёрный лотос (Прямо с завода)');
    expect(first.textContent).toContain('Винтовка StatTrak™, Засекреченное');
    expect(first.textContent).not.toContain('(Поношенное)');
    // A lot without a version keeps the template's header.
    const second = root.querySelector<HTMLElement>('[data-sb-lot="502"]')!;
    expect(second.textContent).toContain('M4A1-S | Чёрный лотос (Поношенное)');
    // Steam's own card is untouched.
    expect(mount.card.textContent).toContain('M4A1-S | Чёрный лотос (Поношенное)');
  });
});

describe('event tickets', () => {
  const tickets = (el: ParentNode): string[] =>
    [...el.querySelectorAll('[data-sb-tickets]')].map((t) => t.textContent ?? '');

  test('orderRows: max tickets per price level, none on the or-higher row', () => {
    const lots = [
      lot(1, { priceRub: 100, tickets: 2 }), lot(2, { priceRub: 100, tickets: 3 }),
      lot(3, { priceRub: 200 }),
    ];
    const rows = orderRows(lots, 10);
    expect(rows.map((r) => r.tickets)).toEqual([3, null, null]);
  });

  test('order table gets a «Билеты» column with +N and the ticket icon', () => {
    installDom(COMMODITY_PAGE);
    const mount = findSteamMount();
    if (mount?.kind !== 'orders') throw new Error('no orders');
    const block = buildOrdersBlock(mount.block, {
      lots: [lot(1, { priceRub: 850, tickets: 2 }), lot(2, { priceRub: 900 })],
      minPriceRub: 850, count: 5, busy: false, onBuy: () => {},
    })!;
    const head = [...block.querySelectorAll('thead th')].map((th) => th.textContent);
    expect(head).toEqual(['Цена', 'Кол-во', LL.skins.tickets_column()]);
    const rows = [...block.querySelectorAll('tbody tr')];
    expect(rows.every((tr) => tr.querySelectorAll('td').length === 3)).toBe(true);
    expect(tickets(rows[0]!)).toEqual(['+2']);
    expect(rows[0]!.querySelector('[data-sb-tickets] svg')).not.toBeNull();
    expect(tickets(rows[1]!)).toEqual([]);
    expect(tickets(rows[2]!)).toEqual([]);   // «… or higher»
    // Steam's own template is untouched.
    expect(mount.block.querySelectorAll('thead th')).toHaveLength(2);
  });

  test('no lot with tickets → the table keeps Steam\'s two columns', () => {
    installDom(COMMODITY_PAGE);
    const mount = findSteamMount();
    if (mount?.kind !== 'orders') throw new Error('no orders');
    const block = buildOrdersBlock(mount.block, {
      lots: [lot(1, { tickets: 0 }), lot(2, { tickets: null })],
      minPriceRub: null, count: 2, busy: false, onBuy: () => {},
    })!;
    expect(block.querySelectorAll('thead th')).toHaveLength(2);
    expect(block.querySelector('[data-sb-tickets]')).toBeNull();
  });

  test('listing card shows +N between the price and «Купить»', () => {
    installDom(listingPage([CARD_PLAIN]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([
      lot(1, { tickets: 2 }), lot(2),
    ]))!;
    const withTickets = root.querySelector<HTMLElement>('[data-sb-lot="501"]')!;
    const badge = withTickets.querySelector<HTMLElement>('[data-sb-tickets]')!;
    expect(badge.textContent).toBe('+2');
    expect(badge.nextElementSibling?.hasAttribute('data-sb-buy')).toBe(true);
    expect(badge.previousElementSibling?.textContent).toBe(formatSteamRub(301));
    expect(tickets(root.querySelector('[data-sb-lot="502"]')!)).toEqual([]);
  });

  test('listing card tickets take the price\'s font classes', () => {
    installDom(listingPage([CARD_PLAIN]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    const root = buildListingCards(mount.card, null, cardOpts([lot(1, { tickets: 2 })]))!;
    const badge = root.querySelector<HTMLElement>('[data-sb-tickets]')!;
    const price = badge.previousElementSibling as HTMLElement;
    expect(price.classList.length).toBeGreaterThan(0);
    for (const cls of price.classList) expect(badge.classList.contains(cls)).toBe(true);
    expect(badge.classList.contains('booster-skins-tickets')).toBe(true);
  });
});

describe('list view: a lone row', () => {
  test('one Steam row: nothing to compare with, taken as a bare item', () => {
    installDom(listingListPage([CARD_PLAIN]));
    const mount = findSteamMount();
    if (mount?.kind !== 'grid') throw new Error('no grid');
    expect(mount.wrap).toEqual([]);
    expect(mount.card.parentElement).toBe(mount.grid);
  });
});
