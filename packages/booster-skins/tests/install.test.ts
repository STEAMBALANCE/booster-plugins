// The installer is the one place that resolves backend availability and owns
// page registration. It must NOT touch Steam's DOM when the skins service is
// unavailable, and it must hand both pages the framework's onUrlChange so
// in-page navigation (search → search, item A → item B) is handled.
//
// Every collaborator is a fake: sb.net answers the payments + service requests,
// sb.pages records the registrations, sb.bus counts bridge subscriptions.

import { describe, expect, test } from 'bun:test';
import { ContextKind } from '@steambalance/booster-framework';
import type {
  NetApi, NetResponse, PageContext, PluginContext,
} from '@steambalance/booster-framework/api-types';
import { Window } from 'happy-dom';
import { installSkinsMain, installSkinsWeb, selectInstaller, showcaseApps } from '../src/install';
import type { ServiceItems } from '../src/lib/types';
import { PAYMENTS_API, SERVICES_SKINS_API } from '../src/urls';

interface NetOptions {
  /** Test hook: every fetched URL is pushed here. */
  calls?: string[];
  /** Test hook: throw instead of answering. */
  failing?: () => boolean;
  /** `null` → the backend offers only card methods (no SBP). */
  sbpType: string | null;
  /** `null` → the skins service returns no items. */
  serviceItemId: number | null;
}

function jsonResponse(body: unknown): NetResponse {
  return {
    ok: true,
    status: 200,
    headers: {},
    async text(): Promise<string> {
      return JSON.stringify(body);
    },
    async json<T = unknown>(): Promise<T> {
      return body as T;
    },
  };
}

function makeNet(options: NetOptions): NetApi {
  return {
    async fetch(url: string): Promise<NetResponse> {
      options.calls?.push(url);
      if (options.failing?.()) throw new Error('boom');
      if (url.startsWith(PAYMENTS_API)) {
        const data = options.sbpType === null
          ? [{ type: 'bank-card' }]
          : [{ type: options.sbpType }];
        return jsonResponse({ success: true, data });
      }
      if (url.startsWith(SERVICES_SKINS_API)) {
        const items = options.serviceItemId === null
          ? []
          : [{ id: options.serviceItemId, appid: 730, is_active: true }];
        return jsonResponse({ success: true, data: { items } });
      }
      throw new Error(`unexpected net url: ${url}`);
    },
  };
}

interface FakeBus {
  api: {
    publish(topic: string, data?: unknown): void;
    subscribe(topic: string, cb: (data: unknown) => void): () => void;
  };
  subscribers(): number;
}

function makeBus(): FakeBus {
  const subs = new Map<string, Set<(data: unknown) => void>>();
  return {
    api: {
      publish(): void {},
      subscribe(topic: string, cb: (data: unknown) => void): () => void {
        const set = subs.get(topic) ?? new Set<(data: unknown) => void>();
        subs.set(topic, set);
        set.add(cb);
        return () => { set.delete(cb); };
      },
    },
    subscribers(): number {
      let total = 0;
      for (const set of subs.values()) total += set.size;
      return total;
    },
  };
}

interface FakeUrlSource {
  /** Runs when a page subscribes, i.e. right before its first run. */
  onSubscribe: (() => void) | null;
  source(cb: (url: string) => void): () => void;
  subscribers(): number;
}

/** Stand-in for `ctx.sb.context.onUrlChange`. */
function makeUrlSource(): FakeUrlSource {
  const subs = new Set<(url: string) => void>();
  const fake: FakeUrlSource = {
    onSubscribe: null,
    source(cb: (url: string) => void): () => void {
      subs.add(cb);
      fake.onSubscribe?.();
      return () => { subs.delete(cb); };
    },
    subscribers(): number {
      return subs.size;
    },
  };
  return fake;
}

type UrlMatcher = RegExp | ((u: URL) => boolean);

interface RegisterOptions {
  name: string;
  match: { url: UrlMatcher };
  mount: (page: PageContext) => unknown;
}

interface FakeRegistration extends RegisterOptions {
  unregisters: number;
}

function makeCtx(options: NetOptions) {
  const registrations: FakeRegistration[] = [];
  const bus = makeBus();
  const urlSource = makeUrlSource();
  let readyCalls = 0;

  const ctx = {
    pluginId: 'booster-skins',
    contextKind: ContextKind.Web,
    sb: {
      lifecycle: {
        ready: async (): Promise<void> => { readyCalls += 1; },
      },
      net: makeNet(options),
      configs: {
        read: async (): Promise<null> => null,
        write: async (): Promise<void> => {},
      },
      bus: bus.api,
      steam: {
        getCurrentUser: (): null => null,
      },
      ui: {},
      context: {
        kind: ContextKind.Web,
        url: 'https://steamcommunity.com/',
        onUrlChange: urlSource.source,
      },
      pages: {
        register(opts: RegisterOptions) {
          const entry: FakeRegistration = { ...opts, unregisters: 0 };
          registrations.push(entry);
          return {
            unregister: (): void => { entry.unregisters += 1; },
          };
        },
      },
    },
    log: {
      trace: (): void => {},
      debug: (): void => {},
      info: (): void => {},
      warn: (): void => {},
      error: (): void => {},
    },
  } as unknown as PluginContext;

  return {
    ctx,
    registrations,
    bus,
    urlSource,
    readyCalls: (): number => readyCalls,
  };
}

function matcherOf(registration: FakeRegistration): (u: URL) => boolean {
  return registration.match.url as (u: URL) => boolean;
}

describe('installSkinsWeb', () => {
  test('resolves payment + item and registers exactly the item, search, home and suggestions pages', async () => {
    const { ctx, registrations, readyCalls } = makeCtx({
      sbpType: 'sberbank-sbp',
      serviceItemId: 4242,
    });

    const cleanup = await installSkinsWeb(ctx);

    expect(typeof cleanup).toBe('function');
    expect(readyCalls()).toBe(1);
    expect(registrations.map((entry) => entry.name)).toEqual([
      'skins-item', 'skins-search', 'skins-home', 'skins-home-showcase', 'skins-suggestions', 'skins-tradeoffers',
      'skins-tradeoffer-window',
    ]);

    const item = matcherOf(registrations[0]!);
    expect(item(new URL('https://steamcommunity.com/market/listings/730/G1'))).toBe(true);
    expect(item(new URL('https://steamcommunity.com/market/listings/570/G1'))).toBe(true);
    expect(item(new URL('https://steamcommunity.com/market/search'))).toBe(false);
    expect(item(new URL('https://steamcommunity.com/market/listings/440/G1'))).toBe(false);
    expect(
      item(new URL('https://steamcommunity.com.evil.example/market/listings/730/G1')),
    ).toBe(false);

    const search = matcherOf(registrations[1]!);
    expect(search(new URL('https://steamcommunity.com/market/search'))).toBe(true);
    expect(search(new URL('https://steamcommunity.com/market/'))).toBe(true);
    expect(search(new URL('https://steamcommunity.com/market'))).toBe(true);
    expect(search(new URL('https://steamcommunity.com/market/listings/730/G1'))).toBe(false);
    expect(search(new URL('https://evil.example/market/search'))).toBe(false);

    const home = matcherOf(registrations[2]!);
    expect(home(new URL('https://steamcommunity.com/market/'))).toBe(true);
    expect(home(new URL('https://steamcommunity.com/market'))).toBe(true);
    expect(home(new URL('https://steamcommunity.com/market/search'))).toBe(false);
    expect(home(new URL('https://evil.example/market/'))).toBe(false);

    // Steam's search box is on every market page.
    const showcase = matcherOf(registrations[3]!);
    expect(showcase(new URL('https://steamcommunity.com/market/'))).toBe(true);
    expect(showcase(new URL('https://steamcommunity.com/market'))).toBe(true);
    expect(showcase(new URL('https://steamcommunity.com/market/search?appid=730'))).toBe(false);
    expect(showcase(new URL('https://evil.example/market/'))).toBe(false);

    const suggestions = matcherOf(registrations[4]!);
    expect(suggestions(new URL('https://steamcommunity.com/market/'))).toBe(true);
    expect(suggestions(new URL('https://steamcommunity.com/market'))).toBe(true);
    expect(suggestions(new URL('https://steamcommunity.com/market/search?appid=730'))).toBe(true);
    expect(suggestions(new URL('https://steamcommunity.com/market/listings/730/G1'))).toBe(true);
    expect(suggestions(new URL('https://steamcommunity.com/marketplace'))).toBe(false);
    expect(suggestions(new URL('https://evil.example/market/'))).toBe(false);

    cleanup();
  });

  test('makes no API call at install time or on a non-market page', async () => {
    const calls: string[] = [];
    const { ctx, registrations } = makeCtx({
      sbpType: 'sberbank-sbp', serviceItemId: 4242, calls,
    });

    const cleanup = await installSkinsWeb(ctx);

    expect(registrations).toHaveLength(7);
    expect(calls).toEqual([]);
    for (const registration of registrations) {
      expect(matcherOf(registration)(new URL('https://steamcommunity.com/id/someone'))).toBe(false);
    }
    cleanup();
  });

  test('mounts nothing when no SBP method is available', async () => {
    installDom();
    const { ctx, registrations, urlSource } = makeCtx({ sbpType: null, serviceItemId: 4242 });
    const cleanup = await installSkinsWeb(ctx);

    for (const registration of registrations.filter((r) => !r.name.startsWith('skins-tradeoffer'))) {
      expect(await registration.mount(livePage(urlSource))).toBeUndefined();
    }
    cleanup();
  });

  test('mounts nothing when the skins service has no item', async () => {
    installDom();
    const { ctx, registrations, urlSource } = makeCtx({ sbpType: 'sberbank-sbp', serviceItemId: null });
    const cleanup = await installSkinsWeb(ctx);

    // The trade-offers mark needs no service: it is not gated on availability.
    for (const registration of registrations.filter((r) => !r.name.startsWith('skins-tradeoffer'))) {
      expect(await registration.mount(livePage(urlSource))).toBeUndefined();
    }
    cleanup();
  });

  test('first mount resolves once; the other page reuses it (concurrent too)', async () => {
    installDom();
    const calls: string[] = [];
    const { ctx, registrations, urlSource } = makeCtx({
      sbpType: 'sberbank-sbp', serviceItemId: 4242, calls,
    });
    const cleanup = await installSkinsWeb(ctx);

    const [a, b] = await Promise.all(registrations.map((r) => r.mount(livePage(urlSource))));
    expect(calls.filter((u) => u.startsWith(PAYMENTS_API))).toHaveLength(1);
    expect(calls.filter((u) => u.startsWith(SERVICES_SKINS_API))).toHaveLength(1);

    const again = await registrations[1]!.mount(livePage(urlSource));
    expect(calls).toHaveLength(2);
    for (const fn of [a, b, again]) if (typeof fn === 'function') fn();
    cleanup();
  });

  test('a failed resolution is retried only after 60 s and then memoized', async () => {
    installDom();
    const calls: string[] = [];
    let fail = true;
    let clock = 1_000;
    const { ctx, registrations, urlSource } = makeCtx({
      sbpType: 'sberbank-sbp', serviceItemId: 4242, calls, failing: () => fail,
    });
    const cleanup = await installSkinsWeb(ctx, { now: () => clock });
    const item = registrations[0]!;

    expect(await item.mount(livePage(urlSource))).toBeUndefined();
    expect(calls).toHaveLength(1);

    clock += 59_999;
    fail = false;
    expect(await item.mount(livePage(urlSource))).toBeUndefined();
    expect(calls).toHaveLength(1);

    clock += 1;
    const mounted = await item.mount(livePage(urlSource));
    expect(calls).toHaveLength(3);
    expect(typeof mounted).toBe('function');

    await item.mount(livePage(urlSource));
    expect(calls).toHaveLength(3);
    if (typeof mounted === 'function') mounted();
    cleanup();
  });

  test('a resolution finishing after the page was aborted mounts nothing', async () => {
    installDom();
    const { ctx, registrations, urlSource } = makeCtx({
      sbpType: 'sberbank-sbp', serviceItemId: 4242,
    });
    const cleanup = await installSkinsWeb(ctx);
    const controller = new AbortController();
    const pending = registrations[0]!.mount({
      url: new URL('https://steamcommunity.com/'), signal: controller.signal,
    });
    controller.abort();

    expect(await pending).toBeUndefined();
    expect(urlSource.subscribers()).toBe(0);
    cleanup();
  });

  test('cleanup unregisters every page and disposes the bridge exactly once', async () => {
    const { ctx, registrations, bus } = makeCtx({
      sbpType: 'sberbank-sbp',
      serviceItemId: 4242,
    });
    const cleanup = await installSkinsWeb(ctx);

    // The bridge subscribes to payment-result + whoami-response.
    expect(bus.subscribers()).toBe(2);

    cleanup();
    cleanup();

    expect(registrations.map((entry) => entry.unregisters)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(bus.subscribers()).toBe(0);
  });

  test('hands onUrlChange to the item and search pages (the home pills need none)', async () => {
    installDom();
    const { ctx, registrations, urlSource } = makeCtx({
      sbpType: 'sberbank-sbp',
      serviceItemId: 4242,
    });
    const cleanup = await installSkinsWeb(ctx);

    // Both mounts bail out on the non-item URL, but each subscribes to
    // onUrlChange before its first run.
    const cleanups: Array<() => void> = [];
    for (const registration of registrations) {
      const mounted = await registration.mount(livePage(urlSource));
      if (typeof mounted === 'function') cleanups.push(mounted);
    }

    // The suggestions badges need no URL: the dropdown is the same everywhere.
    expect(cleanups).toHaveLength(7);
    expect(urlSource.subscribers()).toBe(2);

    for (const unmount of cleanups) unmount();
    expect(urlSource.subscribers()).toBe(0);

    cleanup();
  });
});

describe('createMinPriceLookup', () => {
  test('asks once per game with the payment id, and asks again after the TTL', async () => {
    const { createMinPriceLookup, MIN_PRICE_TTL_MS } = await import('../src/install');
    const calls: [number, string][] = [];
    let clock = 1_000;
    const lookup = createMinPriceLookup(
      { getMinPrice: async (appid, paymentId) => { calls.push([appid, paymentId]); return appid === 730 ? 10 : 12; } },
      async () => ({ paymentId: 'paypalych-sbp', itemIds: { 730: 1, 570: 2 } }),
      () => clock,
    );
    expect(await lookup(730)).toBe(10);
    expect(await lookup(730)).toBe(10);
    expect(await lookup(570)).toBe(12);
    expect(calls).toEqual([[730, 'paypalych-sbp'], [570, 'paypalych-sbp']]);
    clock += MIN_PRICE_TTL_MS;
    expect(await lookup(730)).toBe(10);
    expect(calls).toHaveLength(3);
  });

  test('unavailable → null without a request; a null answer is retried sooner', async () => {
    const { createMinPriceLookup, MIN_PRICE_RETRY_MS } = await import('../src/install');
    let calls = 0;
    const none = createMinPriceLookup({ getMinPrice: async () => { calls += 1; return 10; } }, async () => null);
    expect(await none(730)).toBeNull();
    expect(calls).toBe(0);

    let clock = 0;
    let answer: number | null = null;
    const lookup = createMinPriceLookup(
      { getMinPrice: async () => { calls += 1; return answer; } },
      async () => ({ paymentId: 'p-sbp', itemIds: { 730: 1 } }),
      () => clock,
    );
    expect(await lookup(730)).toBeNull();
    expect(await lookup(730)).toBeNull();
    expect(calls).toBe(1);
    answer = 10;
    clock += MIN_PRICE_RETRY_MS;
    expect(await lookup(730)).toBe(10);
    expect(calls).toBe(2);
  });
});

describe('selectInstaller', () => {
  test('picks the main installer for Main and the web installer otherwise', () => {
    expect(selectInstaller(ContextKind.Main)).toBe(installSkinsMain);
    expect(selectInstaller(ContextKind.Web)).toBe(installSkinsWeb);
    expect(selectInstaller(ContextKind.Shared)).toBe(installSkinsWeb);
  });
});

function installDom(): void {
  const w = new Window({ url: 'https://steamcommunity.com/' });
  // happy-dom 20 leaves window.SyntaxError unset; the selector parser wants it.
  (w as unknown as { SyntaxError: typeof SyntaxError }).SyntaxError = SyntaxError;
  Object.assign(globalThis, {
    window: w,
    document: w.document,
    MutationObserver: w.MutationObserver,
    HTMLElement: w.HTMLElement,
    Event: w.Event,
  });
}

/** A page whose signal aborts as soon as the mount subscribes to onUrlChange,
 * so the page's first run bails out instead of hitting the network. */
function livePage(urlSource: FakeUrlSource): PageContext {
  const controller = new AbortController();
  const previous = urlSource.onSubscribe;
  urlSource.onSubscribe = (): void => { previous?.(); controller.abort(); };
  return { url: new URL('https://steamcommunity.com/'), signal: controller.signal };
}

describe('createAvailability: remembered across pages', () => {
  function memStorage(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => { data.set(k, v); },
      removeItem: (k: string) => { data.delete(k); },
      raw: data,
    };
  }
  function countingApi(result: { paymentId: string | null; itemIds: ServiceItems | null }) {
    let calls = 0;
    return {
      api: {
        getPaymentId: async () => { calls += 1; return result.paymentId; },
        getServiceItems: async () => { calls += 1; return result.itemIds; },
      },
      calls: () => calls,
    };
  }

  test('a success is stored; the next page within the TTL resolves with no request', async () => {
    const { createAvailability, AVAILABILITY_CACHE_TTL_MS } = await import('../src/install');
    const storage = memStorage();
    let clock = 1_000;
    const first = countingApi({ paymentId: 'pk-sbp', itemIds: { 730: 7 } });
    const a = createAvailability(first.api, () => clock, storage);
    expect(a.peek()).toBeUndefined();
    expect(await a()).toEqual({ paymentId: 'pk-sbp', itemIds: { 730: 7 } });
    expect(first.calls()).toBe(2);

    // A fresh document (new installer) a while later.
    clock += AVAILABILITY_CACHE_TTL_MS - 1;
    const second = countingApi({ paymentId: 'other', itemIds: { 730: 9 } });
    const b = createAvailability(second.api, () => clock, storage);
    expect(b.peek()).toEqual({ paymentId: 'pk-sbp', itemIds: { 730: 7 } });
    expect(await b()).toEqual({ paymentId: 'pk-sbp', itemIds: { 730: 7 } });
    expect(second.calls()).toBe(0);
  });

  test('an expired or malformed entry is asked for again', async () => {
    const { createAvailability, AVAILABILITY_CACHE_TTL_MS } = await import('../src/install');
    const storage = memStorage();
    let clock = 1_000;
    await createAvailability(countingApi({ paymentId: 'pk-sbp', itemIds: { 730: 7 } }).api, () => clock, storage)();
    clock += AVAILABILITY_CACHE_TTL_MS;
    const later = countingApi({ paymentId: 'pk2-sbp', itemIds: { 730: 8 } });
    expect(await createAvailability(later.api, () => clock, storage)()).toEqual({ paymentId: 'pk2-sbp', itemIds: { 730: 8 } });
    expect(later.calls()).toBe(2);

    for (const raw of [
      '{',
      '{"paymentId":"","itemIds":{"730":1},"at":1}',
      '{"paymentId":"x","itemIds":{"730":"1"},"at":1}',
      '{"paymentId":"x","itemIds":{},"at":1}',
      // The single-item answer of the previous version.
      '{"paymentId":"x","itemId":1,"at":1}',
    ]) {
      const bad = memStorage({ 'sb-skins-availability': raw });
      const api = countingApi({ paymentId: 'pk-sbp', itemIds: { 730: 7 } });
      expect(await createAvailability(api.api, () => clock, bad)()).toEqual({ paymentId: 'pk-sbp', itemIds: { 730: 7 } });
      expect(api.calls()).toBe(2);
    }
  });

  test('a failure is remembered across pages for the retry floor only', async () => {
    const { createAvailability, AVAILABILITY_RETRY_MS } = await import('../src/install');
    const storage = memStorage();
    let clock = 1_000;
    const failing = countingApi({ paymentId: null, itemIds: null });
    const a = createAvailability(failing.api, () => clock, storage);
    expect(await a()).toBeNull();
    expect(a.peek()).toBeNull();

    // A fresh document inside the floor knows at once: no loading state, no request.
    clock += AVAILABILITY_RETRY_MS - 1;
    const second = countingApi({ paymentId: 'pk-sbp', itemIds: { 730: 7 } });
    const b = createAvailability(second.api, () => clock, storage);
    expect(b.peek()).toBeNull();
    expect(await b()).toBeNull();
    expect(second.calls()).toBe(0);

    // After the floor it asks again, and a success replaces the entry.
    clock += 1;
    const third = countingApi({ paymentId: 'pk-sbp', itemIds: { 730: 7 } });
    const c = createAvailability(third.api, () => clock, storage);
    expect(c.peek()).toBeUndefined();
    expect(await c()).toEqual({ paymentId: 'pk-sbp', itemIds: { 730: 7 } });
    expect(createAvailability(countingApi({ paymentId: null, itemIds: null }).api, () => clock, storage).peek())
      .toEqual({ paymentId: 'pk-sbp', itemIds: { 730: 7 } });
  });

  test('a throwing storage just means no memory', async () => {
    const { createAvailability } = await import('../src/install');
    const throwing = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
      removeItem: () => { throw new Error('denied'); },
    };
    const api = countingApi({ paymentId: 'pk-sbp', itemIds: { 730: 7 } });
    expect(await createAvailability(api.api, () => 1, throwing)()).toEqual({ paymentId: 'pk-sbp', itemIds: { 730: 7 } });
    // Forgetting with a throwing storage still forgets the in-memory answer.
    const lookup = createAvailability(api.api, () => 1, throwing);
    await lookup();
    lookup.invalidate();
    expect(lookup.peek()).toBeUndefined();
  });

  test('invalidate (stale item ids) forgets the answer here and for later pages', async () => {
    const { createAvailability } = await import('../src/install');
    const storage = memStorage();
    const clock = 1_000;
    const stale = countingApi({ paymentId: 'pk-sbp', itemIds: { 730: 7 } });
    const a = createAvailability(stale.api, () => clock, storage);
    await a();
    a.invalidate();
    expect(storage.raw.has('sb-skins-availability')).toBe(false);
    expect(a.peek()).toBeUndefined();

    // A later page (new installer) asks the backend again, at once.
    const fresh = countingApi({ paymentId: 'pk-sbp', itemIds: { 730: 8 } });
    expect(await createAvailability(fresh.api, () => clock, storage)()).toEqual({ paymentId: 'pk-sbp', itemIds: { 730: 8 } });
    expect(fresh.calls()).toBe(2);
    // This document asks again too, not inside any retry floor.
    expect(await a()).toEqual({ paymentId: 'pk-sbp', itemIds: { 730: 7 } });
    expect(stale.calls()).toBe(4);
  });
});

describe('showcaseApps', () => {
  test('the games on sale, CS2 first', () => {
    expect(showcaseApps({ 570: 2, 730: 1 })).toEqual([730, 570]);
    expect(showcaseApps({ 730: 1 })).toEqual([730]);
    expect(showcaseApps({ 570: 2 })).toEqual([570]);
  });
});
