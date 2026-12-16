// strings-allow-cyrillic: file — the item-page fixture carries Steam's native
// RU purchase panel and title, plus the rendered RU copy is asserted through
// the real `LL` accessors.
//
// The item page is where money changes hands, so these tests cover the whole
// buy flow: login gate, trade URL, the one-and-only POST, every business /
// HTTP / transport outcome, the price-change and sold-out re-renders, page
// navigation between two items, watcher recovery and teardown.
//
// Every collaborator is a dep: `onUrlChange` is the installer's
// `ctx.sb.context.onUrlChange`; `watchDom` replaces the debounced observer.

import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { PageContext } from '@steambalance/booster-framework/api-types';
import type { ItemDescription, SsrMapService } from '../src/lib/ssr-map';
import type { TradeUrlService } from '../src/lib/trade-url';
import type { SkinsBridge } from '../src/lib/bridge';
import type {
  AppId, CreateOrderOutcome, LotsPage, SkinLot, SkinsApi, SummaryEntry,
} from '../src/lib/types';
import { LL } from '../src/i18n';
import { mountItemPage } from '../src/pages/item';
import { formatSteamRub } from '../src/components/skins-native';
import type { UrlChangeSource } from '../src/pages/search';
import {
  CARD_PLAIN, CARD_STICKERS, COMMODITY_PAGE, listingPage,
} from './fixtures/steam-market';

const NAME_A = 'AK-47 | Nightwish (Factory New)';
const NAME_B = 'AWP | Asiimov (Field-Tested)';
const ITEM_A_URL = 'https://steamcommunity.com/market/listings/730/AK-47%20%7C%20Nightwish%20(Factory%20New)';
const ITEM_B_URL = 'https://steamcommunity.com/market/listings/730/AWP%20%7C%20Asiimov%20(Field-Tested)';
const TRADE_URL = 'https://steamcommunity.com/tradeoffer/new/?partner=123456789&token=AbCdEf-1';
const REDIRECT_URL = 'https://pay.example.test/session/abc';
const STEAM_ID = '76561198000000000';
const ROOT_ID = 'booster-skins-offers';
const STYLE_ID = 'booster-skins-offers-style';
const TOAST_SELECTOR = '.booster-skins-toast';

const DESC_A: ItemDescription = {
  marketHashName: NAME_A,
  bucketGroupId: null,
  localizedName: NAME_A,
};
const DESC_B: ItemDescription = {
  marketHashName: NAME_B,
  bucketGroupId: null,
  localizedName: NAME_B,
};

const ITEM_HTML = `
  <div id="content">
    <h2>AK-47 | Nightwish (Factory New)</h2>
    <div class="purchase-panel">
      <table><tbody><tr><td>67,93 руб.</td></tr></tbody></table>
      <a data-accent-color="green"
         href="https://steamcommunity.com/market/listings/730/AK-47%20%7C%20Nightwish%20(Factory%20New)?buy=1">Купить</a>
    </div>
    <h2>Медиана цен</h2>
  </div>
`;

function installDom(html = ITEM_HTML): Window {
  const w = new Window({ url: ITEM_A_URL });
  // happy-dom 20 leaves window.SyntaxError unset; the selector parser wants it.
  (w as unknown as { SyntaxError: typeof SyntaxError }).SyntaxError = SyntaxError;
  Object.assign(globalThis, {
    window: w,
    document: w.document,
    MutationObserver: w.MutationObserver,
    HTMLElement: w.HTMLElement,
    HTMLButtonElement: w.HTMLButtonElement,
    Event: w.Event,
  });
  document.body.innerHTML = html;
  return w;
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await tick();
  }
}

interface UrlStub {
  source: UrlChangeSource;
  fire(url: string): void;
  unsubscribes(): number;
}

/** Stand-in for `ctx.sb.context.onUrlChange`, handed to the page as a dep. */
function makeUrlSource(): UrlStub {
  const subs = new Set<(url: string) => void>();
  let unsubscribes = 0;
  return {
    source(cb: (url: string) => void): () => void {
      subs.add(cb);
      return () => {
        if (subs.delete(cb)) unsubscribes += 1;
      };
    },
    fire(url: string): void {
      for (const cb of [...subs]) cb(url);
    },
    unsubscribes: () => unsubscribes,
  };
}

/** Manual `watchDom` seam: the test fires the debounced callback itself. */
function makeWatcher(): { watch: (cb: () => void) => () => void; trigger(): void; stops(): number } {
  let cb: (() => void) | null = null;
  let stops = 0;
  return {
    watch(next: () => void): () => void {
      cb = next;
      return () => {
        cb = null;
        stops += 1;
      };
    },
    trigger(): void {
      cb?.();
    },
    stops: () => stops,
  };
}

function makeLots(count: number, offset = 0): SkinLot[] {
  return Array.from({ length: count }, (_, i) => {
    const n = offset + i + 1;
    return {
      itemId: String(100 + n),
      float: n === 1 ? '0.017588643000000000' : '0.2',
      paintseed: n === 1 ? 123 : 0,
      paintindex: n === 1 ? 482 : null,
      phase: null,
      stickers: n === 1
        ? [{ img: 'https://cdn.example.test/s1.png', marketHashName: 'Sticker | One' }]
        : [],
      img: 'https://cdn.example.test/lot.png',
      rarityColor: 'eb4b4b',
      priceRub: 1000 + n,
    };
  });
}

interface SsrStub {
  ssr: SsrMapService;
  loaded(): number;
  refreshed(): number;
  order: string[];
}

function makeSsr(
  descForPath: (pathname: string) => ItemDescription | null,
  behaviour: { failFirstLoad?: boolean; nullUntilRefresh?: boolean } = {},
): SsrStub {
  const order: string[] = [];
  let loaded = 0;
  let okLoads = 0;
  let refreshed = 0;
  const ssr = {
    async ensureLoaded(): Promise<void> {
      loaded += 1;
      order.push('ensureLoaded');
      if (behaviour.failFirstLoad && loaded === 1) throw new Error('ssr load failed');
      okLoads += 1;
    },
    searchNames: () => new Map<string, string>(),
    itemDescription(_appid: AppId, pathname?: string): ItemDescription | null {
      order.push('itemDescription');
      // Simulates a fresh mount that still sees the previous page's SSR state.
      if (behaviour.nullUntilRefresh && refreshed === 0) return null;
      return okLoads > 0 ? descForPath(pathname ?? '') : null;
    },
    refresh(): void {
      refreshed += 1;
      order.push('refresh');
    },
  } as unknown as SsrMapService;
  return { ssr, loaded: () => loaded, refreshed: () => refreshed, order };
}

interface SummaryCall {
  appid: AppId;
  names: readonly string[];
  paymentId: string;
}

interface LotsCall {
  appid: AppId;
  name: string;
  page: number;
  paymentId: string;
}

interface ApiStub {
  api: SkinsApi;
  summaryCalls: SummaryCall[];
  lotsCalls: LotsCall[];
  orderCalls: Array<{
    itemId: number;
    paymentId: string;
    tradeUrl: string;
    lotId: string;
    priceRub: number;
  }>;
}

function makeApi(opts: {
  summary?: Record<string, SummaryEntry>;
  lots?: (name: string, page: number) => LotsPage | null;
  outcome?: CreateOrderOutcome;
  orderGate?: (call: number) => Promise<void>;
} = {}): ApiStub {
  const summaryCalls: SummaryCall[] = [];
  const lotsCalls: LotsCall[] = [];
  const orderCalls: ApiStub['orderCalls'] = [];

  const api = {
    getPaymentId: async () => 'pk-sbp',
    getServiceItem: async () => 12656,
    getSummary: async (
      appid: AppId, names: readonly string[], paymentId: string,
    ): Promise<Record<string, SummaryEntry>> => {
      summaryCalls.push({ appid, names: [...names], paymentId });
      return opts.summary ?? { [NAME_A]: { minPriceRub: 1001, count: 2 } };
    },
    getLots: async (
      appid: AppId, name: string, page: number, paymentId: string,
    ): Promise<LotsPage | null> => {
      lotsCalls.push({ appid, name, page, paymentId });
      if (opts.lots) return opts.lots(name, page);
      return { items: makeLots(2), page: 1, hasMore: false };
    },
    createOrder: async (input: ApiStub['orderCalls'][number]): Promise<CreateOrderOutcome> => {
      const call = orderCalls.length;
      orderCalls.push({ ...input });
      if (opts.orderGate) await opts.orderGate(call);
      return opts.outcome ?? { kind: 'ok', redirectUrl: REDIRECT_URL, uid: 'uid-1' };
    },
  } as unknown as SkinsApi;

  return { api, summaryCalls, lotsCalls, orderCalls };
}

interface TradeStub {
  service: TradeUrlService;
  gets: Array<string | null>;
  invalidated: Array<string | null>;
}

function makeTradeUrl(
  value: string | null = TRADE_URL,
  rejects = false,
  gate?: () => Promise<void>,
): TradeStub {
  const gets: Array<string | null> = [];
  const invalidated: Array<string | null> = [];
  const service = {
    async get(steamId: string | null): Promise<string | null> {
      gets.push(steamId);
      if (gate) await gate();
      if (rejects) throw new Error('trade url fetch failed');
      return value;
    },
    async invalidate(steamId: string | null): Promise<void> {
      invalidated.push(steamId);
    },
  } as TradeUrlService;
  return { service, gets, invalidated };
}

interface BridgeStub {
  bridge: SkinsBridge;
  opened: string[];
  tradeSettings(): number;
  whoamiCalls(): number;
}

function makeBridge(opts: {
  openPaymentResult?: boolean;
  whoami?: string | null;
  tradeSettingsThrows?: boolean;
} = {}): BridgeStub {
  const opened: string[] = [];
  let tradeSettings = 0;
  let whoamiCalls = 0;
  const bridge = {
    async openPayment(url: string): Promise<boolean> {
      opened.push(url);
      return opts.openPaymentResult ?? true;
    },
    openTradeSettings(): void {
      tradeSettings += 1;
      if (opts.tradeSettingsThrows) throw new Error('bridge unavailable');
    },
    async whoami(): Promise<string | null> {
      whoamiCalls += 1;
      return opts.whoami ?? null;
    },
    dispose(): void {},
  } as SkinsBridge;
  return {
    bridge,
    opened,
    tradeSettings: () => tradeSettings,
    whoamiCalls: () => whoamiCalls,
  };
}

interface SetupOptions {
  url?: string;
  desc?: (pathname: string) => ItemDescription | null;
  ssrBehaviour?: { failFirstLoad?: boolean; nullUntilRefresh?: boolean };
  summary?: Record<string, SummaryEntry>;
  lots?: (name: string, page: number) => LotsPage | null;
  outcome?: CreateOrderOutcome;
  orderGate?: (call: number) => Promise<void>;
  tradeUrlValue?: string | null;
  tradeUrlRejects?: boolean;
  tradeUrlGate?: () => Promise<void>;
  whoami?: string | null;
  openPaymentResult?: boolean;
  tradeSettingsThrows?: boolean;
  userConfig?: { loggedIn: boolean; steamId: string | null };
  useDefaultUserConfig?: boolean;
  watchDom?: (cb: () => void) => () => void;
  onUrlChange?: UrlChangeSource;
  paymentId?: string;
  itemId?: number;
  now?: () => number;
  mountTimeoutMs?: number;
}

async function setup(opts: SetupOptions = {}) {
  const ssrStub = makeSsr(opts.desc ?? (() => DESC_A), opts.ssrBehaviour);
  const apiStub = makeApi({
    summary: opts.summary,
    lots: opts.lots,
    outcome: opts.outcome,
    orderGate: opts.orderGate,
  });
  const trade = makeTradeUrl(
    opts.tradeUrlValue === undefined ? TRADE_URL : opts.tradeUrlValue,
    opts.tradeUrlRejects ?? false,
    opts.tradeUrlGate,
  );
  const bridge = makeBridge({
    openPaymentResult: opts.openPaymentResult ?? true,
    whoami: opts.whoami ?? null,
    tradeSettingsThrows: opts.tradeSettingsThrows ?? false,
  });
  const pageAc = new AbortController();
  const page = {
    url: new URL(opts.url ?? ITEM_A_URL),
    signal: pageAc.signal,
  } as PageContext;

  const deps = {
    api: apiStub.api,
    ssr: ssrStub.ssr,
    tradeUrl: trade.service,
    bridge: bridge.bridge,
    paymentId: opts.paymentId ?? 'pk-sbp',
    itemId: opts.itemId ?? 12656,
    now: opts.now ?? Date.now,
    ...(opts.mountTimeoutMs !== undefined ? { mountTimeoutMs: opts.mountTimeoutMs } : {}),
    watchDom: opts.watchDom ?? (() => () => {}),
    ...(opts.useDefaultUserConfig
      ? {}
      : { getUserConfig: () => opts.userConfig ?? { loggedIn: true, steamId: STEAM_ID } }),
    ...(opts.onUrlChange ? { onUrlChange: opts.onUrlChange } : {}),
  };

  const cleanup = await mountItemPage(page, deps);
  return { cleanup, page, abort: () => pageAc.abort(), ssr: ssrStub, api: apiStub, trade, bridge };
}

function root(): HTMLElement | null {
  return document.getElementById(ROOT_ID);
}

function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-sb-lot]')];
}

function row(itemId: string): HTMLElement {
  const found = rows().find((row) => row.getAttribute('data-sb-lot') === itemId);
  if (!found) throw new Error(`no lot row ${itemId}`);
  return found;
}

function buyButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('[data-sb-buy]')];
}

function toast(): HTMLElement | null {
  return document.querySelector<HTMLElement>(TOAST_SELECTOR);
}

beforeEach(() => {
  installDom();
});

describe('mountItemPage', () => {
  test('mounts after the purchase panel and shows at most ten lots', async () => {
    const ctx = await setup({
      lots: () => ({ items: makeLots(12), page: 1, hasMore: false }),
      summary: { [NAME_A]: { minPriceRub: 1001, count: 12 } },
    });

    const block = root();
    const panel = document.querySelector('.purchase-panel')!;
    expect(block).not.toBeNull();
    expect(block!.previousElementSibling).toBe(panel);
    expect(rows()).toHaveLength(10);
    expect(document.querySelector('[data-sb-more]')).not.toBeNull();

    const first = row('101');
    expect(first.textContent).toContain('0.01758864');
    expect(first.textContent).toContain('Паттерн 123');
    expect(first.querySelectorAll('.booster-skins-lot-sticker')).toHaveLength(1);
    expect(first.textContent).toContain('1001');

    expect(ctx.api.lotsCalls).toEqual([{
      appid: 730, name: NAME_A, page: 1, paymentId: 'pk-sbp',
    }]);
    expect(ctx.api.summaryCalls).toEqual([{
      appid: 730, names: [NAME_A], paymentId: 'pk-sbp',
    }]);
    expect(ctx.ssr.refreshed()).toBe(0);

    ctx.cleanup?.();
  });

  test('refreshes once when a fresh mount sees a stale ssr map', async () => {
    const ctx = await setup({ ssrBehaviour: { nullUntilRefresh: true } });

    expect(root()).not.toBeNull();
    expect(ctx.ssr.refreshed()).toBe(1);
    expect(ctx.ssr.loaded()).toBe(2);
    expect(ctx.ssr.order.indexOf('refresh')).toBeLessThan(ctx.ssr.order.lastIndexOf('ensureLoaded'));

    ctx.cleanup?.();
  });

  test('a description that stays missing is a terminal one-shot retry', async () => {
    const watcher = makeWatcher();
    const ctx = await setup({
      ssrBehaviour: { nullUntilRefresh: true },
      desc: () => null,
      watchDom: watcher.watch,
    });

    expect(root()).toBeNull();
    expect(ctx.ssr.loaded()).toBe(2);
    expect(ctx.ssr.refreshed()).toBe(1);
    expect(ctx.api.lotsCalls).toHaveLength(0);

    watcher.trigger();
    await tick();
    watcher.trigger();
    await tick();

    expect(ctx.ssr.loaded()).toBe(2);
    expect(ctx.ssr.refreshed()).toBe(1);
    expect(ctx.api.summaryCalls).toHaveLength(0);
    expect(ctx.api.lotsCalls).toHaveLength(0);
    expect(root()).toBeNull();

    ctx.cleanup?.();
  });

  test('falls back to the localized h2 when the purchase panel is missing', async () => {
    installDom(`
      <div id="content">
        <h2>AK-47 | Nightwish (Factory New)</h2>
        <h2>Медиана цен</h2>
      </div>
    `);
    const ctx = await setup({ mountTimeoutMs: 20 });

    const block = root();
    expect(block).not.toBeNull();
    const heading = [...document.querySelectorAll('h2')]
      .find((h2) => h2.textContent === NAME_A)!;
    expect(block!.previousElementSibling).toBe(heading);

    ctx.cleanup?.();
  });

  test('clicking buy posts the clicked lot and opens the returned payment url', async () => {
    const ctx = await setup({ lots: () => ({ items: makeLots(2), page: 1, hasMore: false }) });

    buyButtons()[1]!.click();
    await waitFor(() => ctx.api.orderCalls.length === 1);
    await waitFor(() => ctx.bridge.opened.length === 1);

    expect(ctx.api.orderCalls[0]).toEqual({
      itemId: 12656,
      paymentId: 'pk-sbp',
      tradeUrl: TRADE_URL,
      lotId: '102',
      priceRub: 1002,
    });
    expect(ctx.bridge.opened).toEqual([REDIRECT_URL]);
    expect(ctx.trade.gets).toEqual([STEAM_ID]);

    ctx.cleanup?.();
  });

  test('a second click during an in-flight POST toasts order_pending and posts once', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const ctx = await setup({
      lots: () => ({ items: makeLots(2), page: 1, hasMore: false }),
      orderGate: () => gate,
    });

    buyButtons()[0]!.click();
    await waitFor(() => ctx.api.orderCalls.length === 1);
    expect(buyButtons()[0]!.disabled).toBe(true);
    expect(buyButtons()[1]!.disabled).toBe(false);

    buyButtons()[1]!.click();
    await waitFor(() => toast()?.textContent === LL.skins.order_pending());
    await tick();

    expect(toast()!.textContent).toBe(LL.skins.order_pending());
    expect(ctx.api.orderCalls).toHaveLength(1);

    release();
    await tick();
    await tick();
    ctx.cleanup?.();
  });

  test('same-item query/hash changes and encoded spelling do not re-run', async () => {
    const urls = makeUrlSource();
    const ctx = await setup({
      onUrlChange: urls.source,
      lots: () => ({ items: makeLots(2), page: 1, hasMore: false }),
    });
    const block = root();
    expect(block).not.toBeNull();
    const lots = ctx.api.lotsCalls.length;
    const summaries = ctx.api.summaryCalls.length;
    const refreshed = ctx.ssr.refreshed();

    urls.fire(`${ITEM_A_URL}?page=2`);
    urls.fire(`${ITEM_A_URL}#x`);
    urls.fire('https://steamcommunity.com/market/listings/730/AK-47 | Nightwish (Factory New)?q=1');
    await tick();
    await tick();

    expect(ctx.api.lotsCalls).toHaveLength(lots);
    expect(ctx.api.summaryCalls).toHaveLength(summaries);
    expect(ctx.ssr.refreshed()).toBe(refreshed);
    expect(root()).toBe(block);
    ctx.cleanup?.();
  });

  test('a same-item url change during an in-flight POST keeps the single-POST guard', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const urls = makeUrlSource();
    const ctx = await setup({
      onUrlChange: urls.source,
      lots: () => ({ items: makeLots(2), page: 1, hasMore: false }),
      orderGate: () => gate,
    });

    buyButtons()[0]!.click();
    await waitFor(() => ctx.api.orderCalls.length === 1);

    urls.fire(`${ITEM_A_URL}?page=2`);
    await tick();
    await tick();

    buyButtons()[1]!.click();
    await waitFor(() => toast()?.textContent === LL.skins.order_pending());
    await tick();
    expect(ctx.api.orderCalls).toHaveLength(1);

    release();
    await tick();
    await tick();
    ctx.cleanup?.();
  });

  test('a url change clears the in-flight buy flags for the new page', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const urls = makeUrlSource();
    const ctx = await setup({
      onUrlChange: urls.source,
      desc: (pathname) => (pathname.includes('Asiimov') ? DESC_B : DESC_A),
      lots: () => ({ items: makeLots(2), page: 1, hasMore: true }),
      orderGate: () => gate,
    });

    buyButtons()[0]!.click();
    await waitFor(() => ctx.api.orderCalls.length === 1);
    expect(buyButtons()[0]!.disabled).toBe(true);

    urls.fire(ITEM_B_URL);
    await waitFor(() => ctx.api.lotsCalls.length === 2);
    await waitFor(() => buyButtons().length === 2 && buyButtons().every((button) => !button.disabled));
    expect(buyButtons().every((button) => !button.disabled)).toBe(true);
    expect(document.querySelector<HTMLButtonElement>('[data-sb-more]')!.disabled).toBe(false);

    // A stuck `buying`/`busyItemId` would silently drop this click.
    buyButtons()[0]!.click();
    await waitFor(() => ctx.api.orderCalls.length === 2);
    expect(ctx.api.orderCalls).toHaveLength(2);

    release();
    await tick();
    await tick();
    ctx.cleanup?.();
  });

  test('an old A POST resolving does not unlock a second B POST', async () => {
    let releaseA!: () => void;
    let releaseB!: () => void;
    const gateA = new Promise<void>((resolve) => { releaseA = resolve; });
    const gateB = new Promise<void>((resolve) => { releaseB = resolve; });
    const urls = makeUrlSource();
    const ctx = await setup({
      onUrlChange: urls.source,
      desc: (pathname) => (pathname.includes('Asiimov') ? DESC_B : DESC_A),
      lots: () => ({ items: makeLots(2), page: 1, hasMore: false }),
      orderGate: (call) => (call === 0 ? gateA : gateB),
    });

    buyButtons()[0]!.click();
    await waitFor(() => ctx.api.orderCalls.length === 1);

    urls.fire(ITEM_B_URL);
    await waitFor(() => ctx.api.lotsCalls.length === 2);
    await waitFor(() => buyButtons().length === 2 && buyButtons().every((button) => !button.disabled));

    // POST_B starts while POST_A is still in flight.
    buyButtons()[0]!.click();
    await waitFor(() => ctx.api.orderCalls.length === 2);

    // A's finally must not clear B's `buying`/`busyItemId`.
    releaseA();
    await waitFor(() => ctx.bridge.opened.length === 1);
    await tick();
    expect(buyButtons()[0]!.disabled).toBe(true);

    buyButtons()[1]!.click();
    await waitFor(() => toast()?.textContent === LL.skins.order_pending());
    await tick();
    expect(ctx.api.orderCalls).toHaveLength(2);

    releaseB();
    await waitFor(() => ctx.bridge.opened.length === 2);
    await tick();
    ctx.cleanup?.();
  });

  test('a navigated-away buy cannot render A onto B or POST', async () => {
    let releaseTrade!: () => void;
    const tradeGate = new Promise<void>((resolve) => { releaseTrade = resolve; });
    const urls = makeUrlSource();
    const watcher = makeWatcher();
    const ctx = await setup({
      onUrlChange: urls.source,
      desc: (pathname) => (pathname.includes('Asiimov') ? DESC_B : DESC_A),
      lots: () => ({ items: makeLots(2), page: 1, hasMore: false }),
      tradeUrlGate: () => tradeGate,
      watchDom: watcher.watch,
    });

    buyButtons()[0]!.click();
    await waitFor(() => ctx.trade.gets.length === 1);

    urls.fire(ITEM_B_URL);
    await waitFor(() => ctx.api.lotsCalls.length === 2);
    await waitFor(() => root() !== null);
    const bBlock = root()!;

    releaseTrade();
    await tick();
    await tick();

    expect(ctx.api.orderCalls).toHaveLength(0);
    expect(root()).toBe(bBlock);

    // B's watcher must still be able to remount its own block.
    bBlock.remove();
    watcher.trigger();
    await waitFor(() => root() !== null);
    expect(rows()).toHaveLength(2);

    ctx.cleanup?.();
  });

  test('a logged-out user gets a message and no POST', async () => {
    const ctx = await setup({ userConfig: { loggedIn: false, steamId: null } });

    buyButtons()[0]!.click();
    await waitFor(() => toast() !== null);

    expect(toast()!.textContent).toBe(LL.skins.login_required());
    expect(ctx.api.orderCalls).toHaveLength(0);
    expect(ctx.trade.gets).toHaveLength(0);

    ctx.cleanup?.();
  });

  test('a missing trade url opens trade settings and never posts', async () => {
    const ctx = await setup({ tradeUrlValue: null });

    buyButtons()[0]!.click();
    await waitFor(() => ctx.bridge.tradeSettings() === 1);

    expect(toast()!.textContent).toBe(LL.skins.trade_url_missing());
    expect(ctx.api.orderCalls).toHaveLength(0);

    ctx.cleanup?.();
  });

  test('a rejecting trade URL fetch toasts timeout and posts nothing', async () => {
    const ctx = await setup({ tradeUrlRejects: true });
    const button = buyButtons()[0]!;

    button.click();
    await waitFor(() => toast() !== null);
    await tick();

    expect(toast()!.textContent).toBe(LL.skins.timeout());
    expect(ctx.api.orderCalls).toHaveLength(0);
    expect(button.disabled).toBe(false);

    ctx.cleanup?.();
  });

  test('a throwing trade-settings bridge keeps the missing-url toast and clears busy', async () => {
    const ctx = await setup({ tradeUrlValue: null, tradeSettingsThrows: true });
    const button = buyButtons()[0]!;

    button.click();
    await waitFor(() => toast() !== null);
    await tick();

    expect(toast()!.textContent).toBe(LL.skins.trade_url_missing());
    expect(ctx.api.orderCalls).toHaveLength(0);
    expect(button.disabled).toBe(false);

    ctx.cleanup?.();
  });

  test('default config reads window.UserConfig', async () => {
    const w = installDom();
    (w as unknown as { UserConfig: unknown }).UserConfig = {
      logged_in: true, steamid: STEAM_ID,
    };
    const ctx = await setup({ useDefaultUserConfig: true });

    buyButtons()[0]!.click();
    await waitFor(() => ctx.api.orderCalls.length === 1);

    expect(ctx.trade.gets).toEqual([STEAM_ID]);
    expect(ctx.api.orderCalls).toHaveLength(1);

    ctx.cleanup?.();
  });

  test('real window.UserConfig can be logged in without a steamid and reach whoami', async () => {
    const w = installDom();
    (w as unknown as { UserConfig: unknown }).UserConfig = { logged_in: true };
    const ctx = await setup({
      useDefaultUserConfig: true,
      whoami: '76561198000000001',
    });

    buyButtons()[0]!.click();
    await waitFor(() => ctx.api.orderCalls.length === 1);

    expect(ctx.bridge.whoamiCalls()).toBe(1);
    expect(ctx.trade.gets).toEqual(['76561198000000001']);

    ctx.cleanup?.();
  });

  test('asks whoami when the config has no steamid, then keeps going', async () => {
    const ctx = await setup({
      userConfig: { loggedIn: true, steamId: null },
      whoami: '76561198000000001',
    });

    buyButtons()[0]!.click();
    await waitFor(() => ctx.api.orderCalls.length === 1);

    expect(ctx.bridge.whoamiCalls()).toBe(1);
    expect(ctx.trade.gets).toEqual(['76561198000000001']);

    ctx.cleanup?.();
  });

  test('a missing steamid does not block the buy when the trade url resolves', async () => {
    const ctx = await setup({
      userConfig: { loggedIn: true, steamId: null },
      whoami: null,
    });

    buyButtons()[0]!.click();
    await waitFor(() => ctx.api.orderCalls.length === 1);

    expect(ctx.trade.gets).toEqual([null]);
    expect(ctx.api.orderCalls).toHaveLength(1);

    ctx.cleanup?.();
  });

  test('price_changed updates the row and min price without a second POST', async () => {
    const ctx = await setup({
      lots: () => ({ items: makeLots(1), page: 1, hasMore: false }),
      outcome: { kind: 'business', code: 'price_changed', message: 'changed', priceRub: 1010 },
    });

    buyButtons()[0]!.click();
    await waitFor(() => toast() !== null);
    await waitFor(() => row('101').querySelector('.booster-skins-lot-price')!.textContent === '1010 ₽');

    expect(ctx.api.orderCalls).toHaveLength(1);
    expect(row('101').querySelector('.booster-skins-lot-price')!.textContent).toBe('1010 ₽');
    expect(document.querySelector('.booster-skins-offers-min-price')!.textContent)
      .toBe(LL.skins.offers_min_price({ price: 1010 }));
    expect(toast()!.textContent).toBe(LL.skins.price_changed({ old: 1001, new: 1010 }));

    ctx.cleanup?.();
  });

  test('item_unavailable removes the sold lot and does not retry', async () => {
    const ctx = await setup({
      lots: () => ({ items: makeLots(2), page: 1, hasMore: false }),
      outcome: { kind: 'business', code: 'item_unavailable', message: 'sold' },
    });

    buyButtons()[0]!.click();
    await waitFor(() => rows().length === 1);

    expect(ctx.api.orderCalls).toHaveLength(1);
    expect(document.querySelector('[data-sb-lot="101"]')).toBeNull();
    expect(row('102')).toBeDefined();
    expect(toast()!.textContent).toBe(LL.skins.item_unavailable());

    ctx.cleanup?.();
  });

  test('item_unavailable removes the whole block when it was the last lot', async () => {
    const ctx = await setup({
      lots: () => ({ items: makeLots(1), page: 1, hasMore: false }),
      outcome: { kind: 'business', code: 'item_unavailable', message: 'sold' },
    });

    buyButtons()[0]!.click();
    await waitFor(() => root() === null);

    expect(ctx.api.orderCalls).toHaveLength(1);
    expect(toast()!.textContent).toBe(LL.skins.item_unavailable());

    ctx.cleanup?.();
  });

  test('trade_url_invalid invalidates the url, toasts and opens trade settings', async () => {
    const ctx = await setup({
      outcome: { kind: 'business', code: 'trade_url_invalid', message: 'bad url' },
    });

    buyButtons()[0]!.click();
    await waitFor(() => ctx.trade.invalidated.length === 1);
    await waitFor(() => ctx.bridge.tradeSettings() === 1);

    expect(ctx.trade.invalidated).toEqual([STEAM_ID]);
    expect(toast()!.textContent).toBe(LL.skins.trade_url_missing());
    expect(ctx.api.orderCalls).toHaveLength(1);

    ctx.cleanup?.();
  });

  test('cannot_buy shows the backend message', async () => {
    const ctx = await setup({
      outcome: { kind: 'business', code: 'cannot_buy', message: 'no balance' },
    });

    buyButtons()[0]!.click();
    await waitFor(() => toast() !== null);

    expect(toast()!.textContent).toBe(LL.skins.cannot_buy({ message: 'no balance' }));

    ctx.cleanup?.();
  });

  test('temporarily_unavailable shows the temporary copy', async () => {
    const ctx = await setup({
      outcome: { kind: 'business', code: 'temporarily_unavailable', message: 'later' },
    });

    buyButtons()[0]!.click();
    await waitFor(() => toast() !== null);

    expect(toast()!.textContent).toBe(LL.skins.temporarily_unavailable());

    ctx.cleanup?.();
  });

  test('429 shows the rate-limit copy', async () => {
    const ctx = await setup({
      outcome: { kind: 'http', status: 429, message: 'slow down' },
    });

    buyButtons()[0]!.click();
    await waitFor(() => toast() !== null);

    expect(ctx.api.orderCalls).toHaveLength(1);
    expect(toast()!.textContent).toBe(LL.skins.rate_limited());

    ctx.cleanup?.();
  });

  test('422 shows the backend message as text', async () => {
    const ctx = await setup({
      outcome: { kind: 'http', status: 422, message: '<b>bad</b> price' },
    });

    buyButtons()[0]!.click();
    await waitFor(() => toast() !== null);

    expect(ctx.api.orderCalls).toHaveLength(1);
    expect(toast()!.textContent).toBe('<b>bad</b> price');
    expect(toast()!.querySelector('b')).toBeNull();

    ctx.cleanup?.();
  });

  test('422 without a backend message shows the generic order_failed copy', async () => {
    const ctx = await setup({ outcome: { kind: 'http', status: 422, message: null } });

    buyButtons()[0]!.click();
    await waitFor(() => toast() !== null);
    await tick();

    expect(ctx.api.orderCalls).toHaveLength(1);
    expect(toast()!.textContent).toBe(LL.skins.order_failed());

    ctx.cleanup?.();
  });

  for (const status of [500, 502, 504]) {
    test(`${status} shows the timeout copy even with a backend message`, async () => {
      const ctx = await setup({ outcome: { kind: 'http', status, message: 'upstream' } });

      buyButtons()[0]!.click();
      await waitFor(() => toast() !== null);
      await tick();

      expect(ctx.api.orderCalls).toHaveLength(1);
      expect(toast()!.textContent).toBe(LL.skins.timeout());

      ctx.cleanup?.();
    });
  }

  test('a transport timeout posts once and tells the user not to repay blindly', async () => {
    const ctx = await setup({ outcome: { kind: 'transport', message: 'timeout' } });

    buyButtons()[0]!.click();
    await waitFor(() => toast() !== null);
    await tick();

    expect(ctx.api.orderCalls).toHaveLength(1);
    expect(toast()!.textContent).toBe(LL.skins.timeout());

    ctx.cleanup?.();
  });

  test('show more reveals the rest of the fetched page before making a request', async () => {
    const ctx = await setup({
      lots: () => ({ items: makeLots(12), page: 1, hasMore: false }),
    });

    document.querySelector<HTMLButtonElement>('[data-sb-more]')!.click();
    await waitFor(() => rows().length === 12);

    expect(ctx.api.lotsCalls).toHaveLength(1);

    ctx.cleanup?.();
  });

  test('show more fetches page two when the first page is exhausted', async () => {
    const ctx = await setup({
      lots: (_name, page) => (page === 1
        ? { items: makeLots(10), page: 1, hasMore: true }
        : { items: makeLots(2, 10), page: 2, hasMore: false }),
    });

    document.querySelector<HTMLButtonElement>('[data-sb-more]')!.click();
    await waitFor(() => rows().length === 12);

    expect(ctx.api.lotsCalls.map((call) => call.page)).toEqual([1, 2]);

    ctx.cleanup?.();
  });

  test('onUrlChange A -> B replaces the block and fetches B', async () => {
    const urls = makeUrlSource();
    const ctx = await setup({
      onUrlChange: urls.source,
      desc: (pathname) => (pathname.includes('Asiimov') ? DESC_B : DESC_A),
    });
    const oldBlock = root()!;
    expect(ctx.api.lotsCalls).toHaveLength(1);

    urls.fire(ITEM_B_URL);
    await waitFor(() => ctx.api.lotsCalls.length === 2);

    expect(ctx.ssr.refreshed()).toBe(1);
    expect(ctx.ssr.order.indexOf('refresh')).toBeLessThan(ctx.ssr.order.lastIndexOf('ensureLoaded'));
    expect(ctx.api.lotsCalls[1]).toEqual({
      appid: 730, name: NAME_B, page: 1, paymentId: 'pk-sbp',
    });
    expect(oldBlock.isConnected).toBe(false);
    expect(root()).not.toBeNull();
    expect(root()).not.toBe(oldBlock);

    ctx.cleanup?.();
  });

  test('an A price_changed outcome after navigating to B leaves B untouched', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const urls = makeUrlSource();
    const ctx = await setup({
      onUrlChange: urls.source,
      desc: (pathname) => (pathname.includes('Asiimov') ? DESC_B : DESC_A),
      summary: { [NAME_B]: { minPriceRub: 2001, count: 5 } },
      lots: (name) => ({
        items: makeLots(2, name === NAME_B ? 1000 : 0),
        page: 1,
        hasMore: false,
      }),
      outcome: { kind: 'business', code: 'price_changed', message: 'changed', priceRub: 9999 },
      orderGate: () => gate,
    });

    buyButtons()[0]!.click();
    await waitFor(() => ctx.api.orderCalls.length === 1);
    urls.fire(ITEM_B_URL);
    await waitFor(() => ctx.api.lotsCalls.length === 2);
    await waitFor(() => document.querySelector('[data-sb-lot="1101"]') !== null);

    const bCount = document.querySelector('.booster-skins-offers-count')!.textContent;
    const bMin = document.querySelector('.booster-skins-offers-min-price')!.textContent;
    expect(row('1101').querySelector('.booster-skins-lot-price')!.textContent).toBe('2001 ₽');

    release();
    await waitFor(() => toast()?.textContent === LL.skins.price_changed({ old: 1001, new: 9999 }));
    await tick();

    expect(row('1101').querySelector('.booster-skins-lot-price')!.textContent).toBe('2001 ₽');
    expect(document.querySelector('.booster-skins-offers-min-price')!.textContent).toBe(bMin);
    expect(document.querySelector('.booster-skins-offers-count')!.textContent).toBe(bCount);

    ctx.cleanup?.();
  });

  test('an A item_unavailable outcome after navigating to B leaves B rows and count untouched', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const urls = makeUrlSource();
    const ctx = await setup({
      onUrlChange: urls.source,
      desc: (pathname) => (pathname.includes('Asiimov') ? DESC_B : DESC_A),
      summary: { [NAME_B]: { minPriceRub: 2001, count: 5 } },
      lots: (name) => ({
        items: makeLots(2, name === NAME_B ? 1000 : 0),
        page: 1,
        hasMore: false,
      }),
      outcome: { kind: 'business', code: 'item_unavailable', message: 'sold' },
      orderGate: () => gate,
    });

    buyButtons()[0]!.click();
    await waitFor(() => ctx.api.orderCalls.length === 1);
    urls.fire(ITEM_B_URL);
    await waitFor(() => ctx.api.lotsCalls.length === 2);
    await waitFor(() => document.querySelector('[data-sb-lot="1101"]') !== null);

    const bCount = document.querySelector('.booster-skins-offers-count')!.textContent;
    expect(rows()).toHaveLength(2);

    release();
    await waitFor(() => toast()?.textContent === LL.skins.item_unavailable());
    await tick();

    expect(rows()).toHaveLength(2);
    expect(document.querySelector('[data-sb-lot="1101"]')).not.toBeNull();
    expect(document.querySelector('.booster-skins-offers-count')!.textContent).toBe(bCount);

    ctx.cleanup?.();
  });

  test('ignores the initial url-change fire with the same url', async () => {
    const urls = makeUrlSource();
    const ctx = await setup({ onUrlChange: urls.source });

    urls.fire(ITEM_A_URL);
    await tick();
    await tick();

    expect(ctx.ssr.refreshed()).toBe(0);
    expect(ctx.api.lotsCalls).toHaveLength(1);

    ctx.cleanup?.();
  });

  test('the watcher re-mounts a block removed by React and reloads the ssr map', async () => {
    const watcher = makeWatcher();
    const ctx = await setup({ watchDom: watcher.watch });
    const first = root()!;

    first.remove();
    expect(root()).toBeNull();

    watcher.trigger();
    await waitFor(() => root() !== null);

    expect(ctx.ssr.loaded()).toBe(2);
    expect(ctx.api.lotsCalls).toHaveLength(1);
    expect(root()).not.toBe(first);

    ctx.cleanup?.();
  });

  test('a null lots page retries through the watcher only after the floor', async () => {
    let clock = 0;
    let attempts = 0;
    const watcher = makeWatcher();
    const ctx = await setup({
      now: () => clock,
      watchDom: watcher.watch,
      lots: () => {
        attempts += 1;
        return attempts === 1
          ? null
          : { items: makeLots(2), page: 1, hasMore: false };
      },
    });

    expect(root()).toBeNull();
    expect(ctx.api.lotsCalls).toHaveLength(1);

    // A mutation inside the floor may run the pass but must not re-request.
    watcher.trigger();
    await waitFor(() => ctx.ssr.loaded() >= 2);
    await tick();
    expect(ctx.api.lotsCalls).toHaveLength(1);

    clock = 3001;
    watcher.trigger();
    await waitFor(() => root() !== null);

    expect(ctx.api.lotsCalls).toHaveLength(2);
    expect(rows()).toHaveLength(2);

    ctx.cleanup?.();
  });

  test('does not mount when the backend has no lots', async () => {
    const ctx = await setup({ lots: () => null });
    expect(root()).toBeNull();

    ctx.cleanup?.();
  });

  test('does not mount when the lots page is empty', async () => {
    const ctx = await setup({ lots: () => ({ items: [], page: 1, hasMore: false }) });
    expect(root()).toBeNull();

    ctx.cleanup?.();
  });

  test('does nothing without an sbp payment id', async () => {
    const ctx = await setup({ paymentId: '' });

    expect(ctx.cleanup).toBeUndefined();
    expect(ctx.ssr.loaded()).toBe(0);
    expect(ctx.api.lotsCalls).toHaveLength(0);
    expect(root()).toBeNull();
  });

  test('teardown removes the block, styles, watcher and url subscription', async () => {
    const watcher = makeWatcher();
    const urls = makeUrlSource();
    const ctx = await setup({ watchDom: watcher.watch, onUrlChange: urls.source });

    expect(root()).not.toBeNull();
    expect(document.getElementById(STYLE_ID)).not.toBeNull();

    ctx.cleanup!();

    expect(root()).toBeNull();
    expect(document.getElementById(STYLE_ID)).toBeNull();
    expect(watcher.stops()).toBe(1);
    expect(urls.unsubscribes()).toBe(1);

    // Nothing may resurrect after teardown.
    urls.fire(ITEM_B_URL);
    watcher.trigger();
    await tick();
    expect(root()).toBeNull();
  });

  test('teardown keeps the styles while another offers block still exists', async () => {
    const ctx = await setup();
    const other = document.createElement('div');
    other.id = ROOT_ID;
    other.className = 'booster-skins-offers';
    document.body.appendChild(other);

    ctx.cleanup!();

    expect(other.isConnected).toBe(true);
    expect(document.getElementById(STYLE_ID)).not.toBeNull();

    other.remove();
  });
});

describe('mountItemPage inside the native Steam layout', () => {
  test('listing page: our cards go first in the grid, five at a time', async () => {
    installDom(listingPage([CARD_PLAIN, CARD_STICKERS]));
    const ctx = await setup({
      lots: () => ({ items: makeLots(7), page: 1, hasMore: false }),
      summary: { [NAME_A]: { minPriceRub: 1001, count: 7 } },
    });

    const grid = document.querySelector('.listing-grid')!;
    const block = root()!;
    expect(block.parentElement).toBe(grid);
    expect(grid.firstElementChild).toBe(block);
    expect(block.classList.contains('booster-skins-native--grid')).toBe(true);
    expect(rows().map((r) => r.getAttribute('data-sb-lot')))
      .toEqual(['101', '102', '103', '104', '105']);
    expect(document.querySelector('.booster-skins-offers')).toBeNull();
    expect(document.getElementById(STYLE_ID)).not.toBeNull();

    document.querySelector<HTMLButtonElement>('[data-sb-more]')!.click();
    await waitFor(() => rows().length === 7);
    expect(ctx.api.lotsCalls).toHaveLength(1);

    buyButtons()[2]!.click();
    await waitFor(() => ctx.bridge.opened.length === 1);
    expect(ctx.api.orderCalls.map((c) => c.lotId)).toEqual(['103']);

    ctx.cleanup?.();
    expect(root()).toBeNull();
    // Steam's own cards survive teardown.
    expect(grid.children).toHaveLength(2);
  });

  test('commodity page: our order block goes first and buys the cheapest lot', async () => {
    installDom(COMMODITY_PAGE);
    const lots = makeLots(3);
    lots[0]!.priceRub = 1500;
    const ctx = await setup({
      lots: () => ({ items: lots, page: 1, hasMore: false }),
      summary: { [NAME_A]: { minPriceRub: 1002, count: 3 } },
    });

    const container = document.querySelector('.orders-row')!;
    const block = root()!;
    expect(container.firstElementChild).toBe(block);
    expect(container.children).toHaveLength(3);
    expect(block.classList.contains('booster-skins-native--orders')).toBe(true);

    const buttons = buyButtons();
    expect(buttons).toHaveLength(1);
    buttons[0]!.click();
    await waitFor(() => ctx.bridge.opened.length === 1);
    expect(ctx.api.orderCalls).toEqual([{
      itemId: 12656, paymentId: 'pk-sbp', tradeUrl: TRADE_URL, lotId: '102', priceRub: 1002,
    }]);

    ctx.cleanup?.();
    expect(container.children).toHaveLength(2);
  });

  test('a grid re-rendered by React gets our cards back from the new template', async () => {
    installDom(listingPage([CARD_PLAIN]));
    const watcher = makeWatcher();
    const ctx = await setup({ watchDom: watcher.watch });

    // React swaps the whole grid out.
    const holder = document.querySelector('.listing-grid')!.parentElement!;
    holder.innerHTML = `<div class="_2GVSg8ucdBQ- listing-grid">${CARD_STICKERS}${CARD_PLAIN}</div>`;
    expect(root()).toBeNull();

    watcher.trigger();
    await waitFor(() => root() !== null);
    const grid = document.querySelector('.listing-grid')!;
    expect(grid.firstElementChild).toBe(root());
    expect(rows()).toHaveLength(2);

    ctx.cleanup?.();
  });

  test('an order block of unexpected shape falls back to the standalone block', async () => {
    // Table + green button, but no heading span to rewrite.
    installDom(`
      <div id="content">
        <h2>AK-47 | Nightwish (Factory New)</h2>
        <div class="orders-row"><div class="sell">
          <table><tbody><tr><td>1</td></tr></tbody></table>
          <button type="button" data-accent-color="green">Купить</button>
        </div></div>
      </div>
    `);
    const ctx = await setup({ lots: () => ({ items: makeLots(2), page: 1, hasMore: false }) });

    const block = root()!;
    expect(block.classList.contains('booster-skins-offers')).toBe(true);
    const heading = [...document.querySelectorAll('h2')].find((h2) => h2.textContent === NAME_A)!;
    expect(block.previousElementSibling).toBe(heading);
    expect(rows()).toHaveLength(2);

    ctx.cleanup?.();
  });

  describe('buy flow', () => {
    /** The price span our code fills in, right before the card's buy button. */
    function cardPrice(itemId: string): string {
      const button = row(itemId).querySelector('.booster-skins-native-buy--card')!;
      return button.previousElementSibling!.textContent ?? '';
    }

    function cardButton(itemId: string): HTMLButtonElement {
      return row(itemId).querySelector<HTMLButtonElement>('.booster-skins-native-buy--card')!;
    }

    function ordersBuy(): HTMLButtonElement {
      return root()!.querySelector<HTMLButtonElement>('.booster-skins-native-buy--block')!;
    }

    test('grid: price_changed shows the new price on that card only', async () => {
      installDom(listingPage([CARD_PLAIN, CARD_STICKERS]));
      const ctx = await setup({
        outcome: { kind: 'business', code: 'price_changed', message: 'changed', priceRub: 1010 },
      });
      expect(cardPrice('101')).toBe(formatSteamRub(1001));

      cardButton('101').click();
      await waitFor(() => toast() !== null);
      await waitFor(() => cardPrice('101') === formatSteamRub(1010));

      expect(cardPrice('102')).toBe(formatSteamRub(1002));
      expect(ctx.api.orderCalls).toHaveLength(1);
      expect(rows()).toHaveLength(2);

      ctx.cleanup?.();
    });

    test('grid: item_unavailable removes that card, and the last one removes our root', async () => {
      installDom(listingPage([CARD_PLAIN]));
      const ctx = await setup({
        outcome: { kind: 'business', code: 'item_unavailable', message: null },
      });

      cardButton('101').click();
      await waitFor(() => toast() !== null);
      await waitFor(() => rows().length === 1);
      expect(rows().map((r) => r.getAttribute('data-sb-lot'))).toEqual(['102']);
      expect(root()).not.toBeNull();

      cardButton('102').click();
      await waitFor(() => root() === null);
      expect(rows()).toHaveLength(0);
      expect(document.querySelector('.listing-grid')!.children).toHaveLength(1);
      expect(ctx.api.orderCalls.map((c) => c.lotId)).toEqual(['101', '102']);

      ctx.cleanup?.();
    });

    test('orders: price_changed re-renders the depth table and the heading min price', async () => {
      installDom(COMMODITY_PAGE);
      const ctx = await setup({
        lots: () => ({ items: makeLots(3), page: 1, hasMore: false }),
        summary: { [NAME_A]: { minPriceRub: 1001, count: 3 } },
        outcome: { kind: 'business', code: 'price_changed', message: 'changed', priceRub: 1500 },
      });
      expect(root()!.textContent).toContain(formatSteamRub(1001));
      expect(root()!.textContent).not.toContain(formatSteamRub(1500));

      ordersBuy().click();
      await waitFor(() => toast() !== null);
      await waitFor(() => root()!.textContent!.includes(formatSteamRub(1500)));

      // The cheapest lot is now 102: heading min price and the buy target follow.
      const next = root()!;
      expect(next.textContent).not.toContain(formatSteamRub(1001));
      expect(next.querySelector('table')!.textContent).toContain(formatSteamRub(1002));
      expect(ordersBuy().getAttribute('data-sb-lot-buy')).toBe('102');
      expect(ctx.api.orderCalls).toHaveLength(1);

      ctx.cleanup?.();
    });

    test('orders: item_unavailable of the cheapest lot retargets the next cheapest', async () => {
      installDom(COMMODITY_PAGE);
      const ctx = await setup({
        lots: () => ({ items: makeLots(3), page: 1, hasMore: false }),
        summary: { [NAME_A]: { minPriceRub: 1001, count: 3 } },
        outcome: { kind: 'business', code: 'item_unavailable', message: null },
      });
      expect(ordersBuy().getAttribute('data-sb-lot-buy')).toBe('101');

      ordersBuy().click();
      await waitFor(() => toast() !== null);
      await waitFor(() => ordersBuy().getAttribute('data-sb-lot-buy') === '102');
      expect(root()!.textContent).not.toContain(formatSteamRub(1001));

      ordersBuy().click();
      await waitFor(() => ctx.api.orderCalls.length === 2);
      expect(ctx.api.orderCalls.map((c) => c.lotId)).toEqual(['101', '102']);
      expect(ctx.api.orderCalls[1]!.priceRub).toBe(1002);

      ctx.cleanup?.();
    });

    test('grid: only the clicked card is disabled during the POST', async () => {
      installDom(listingPage([CARD_PLAIN, CARD_STICKERS]));
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const ctx = await setup({ orderGate: () => gate });

      cardButton('102').click();
      await waitFor(() => ctx.api.orderCalls.length === 1);
      await waitFor(() => cardButton('102').disabled);
      expect(cardButton('101').disabled).toBe(false);

      release();
      await waitFor(() => ctx.bridge.opened.length === 1);
      await waitFor(() => !cardButton('102').disabled);
      expect(cardButton('101').disabled).toBe(false);
      expect(ctx.api.orderCalls).toHaveLength(1);

      ctx.cleanup?.();
    });

    test('grid: A to B swaps the cards and a late A outcome leaves B untouched', async () => {
      installDom(listingPage([CARD_PLAIN]));
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const urls = makeUrlSource();
      const ctx = await setup({
        onUrlChange: urls.source,
        desc: (pathname) => (pathname.includes('Asiimov') ? DESC_B : DESC_A),
        summary: { [NAME_B]: { minPriceRub: 2001, count: 2 } },
        lots: (name) => ({
          items: makeLots(2, name === NAME_B ? 1000 : 0),
          page: 1,
          hasMore: false,
        }),
        outcome: { kind: 'business', code: 'item_unavailable', message: null },
        orderGate: () => gate,
      });
      expect(rows().map((r) => r.getAttribute('data-sb-lot'))).toEqual(['101', '102']);

      cardButton('101').click();
      await waitFor(() => ctx.api.orderCalls.length === 1);

      urls.fire(ITEM_B_URL);
      await waitFor(() => document.querySelector('[data-sb-lot="1101"]') !== null);
      expect(rows().map((r) => r.getAttribute('data-sb-lot'))).toEqual(['1101', '1102']);
      expect(document.querySelectorAll(`#${ROOT_ID}`)).toHaveLength(1);
      const bPrices = [cardPrice('1101'), cardPrice('1102')];

      release();
      await waitFor(() => toast() !== null);
      await tick();

      expect(rows().map((r) => r.getAttribute('data-sb-lot'))).toEqual(['1101', '1102']);
      expect([cardPrice('1101'), cardPrice('1102')]).toEqual(bPrices);
      expect(cardButton('1101').disabled).toBe(false);
      expect(document.querySelectorAll(TOAST_SELECTOR)).toHaveLength(1);
      expect(ctx.api.orderCalls).toHaveLength(1);

      ctx.cleanup?.();
    });

    test('grid: a template card without a price element falls back to the standalone block', async () => {
      const noPrice = CARD_PLAIN.replace(/<span class="IokSIloSPlA-"[^>]*>[^<]*<\/span>/, '');
      expect(noPrice).not.toBe(CARD_PLAIN);
      installDom(listingPage([noPrice]).replace('M4A1-S | Чёрный лотос (Поношенное)', NAME_A));
      const ctx = await setup({ mountTimeoutMs: 20 });

      const block = root()!;
      expect(block.classList.contains('booster-skins-offers')).toBe(true);
      expect(block.classList.contains('booster-skins-native--grid')).toBe(false);
      expect(document.querySelector('.booster-skins-native-buy--card')).toBeNull();
      expect(rows()).toHaveLength(2);

      ctx.cleanup?.();
    });
  });
});
