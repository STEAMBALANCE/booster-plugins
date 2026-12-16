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
import { installSkinsMain, installSkinsWeb, selectInstaller } from '../src/install';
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
          : [{ id: options.serviceItemId }];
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
  test('resolves payment + item and registers exactly the item and search pages', async () => {
    const { ctx, registrations, readyCalls } = makeCtx({
      sbpType: 'sberbank-sbp',
      serviceItemId: 4242,
    });

    const cleanup = await installSkinsWeb(ctx);

    expect(typeof cleanup).toBe('function');
    expect(readyCalls()).toBe(1);
    expect(registrations.map((entry) => entry.name)).toEqual([
      'skins-item', 'skins-search',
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

    cleanup();
  });

  test('makes no API call at install time or on a non-market page', async () => {
    const calls: string[] = [];
    const { ctx, registrations } = makeCtx({
      sbpType: 'sberbank-sbp', serviceItemId: 4242, calls,
    });

    const cleanup = await installSkinsWeb(ctx);

    expect(registrations).toHaveLength(2);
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

    for (const registration of registrations) {
      expect(await registration.mount(livePage(urlSource))).toBeUndefined();
    }
    cleanup();
  });

  test('mounts nothing when the skins service has no item', async () => {
    installDom();
    const { ctx, registrations, urlSource } = makeCtx({ sbpType: 'sberbank-sbp', serviceItemId: null });
    const cleanup = await installSkinsWeb(ctx);

    for (const registration of registrations) {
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

  test('cleanup unregisters both pages and disposes the bridge exactly once', async () => {
    const { ctx, registrations, bus } = makeCtx({
      sbpType: 'sberbank-sbp',
      serviceItemId: 4242,
    });
    const cleanup = await installSkinsWeb(ctx);

    // The bridge subscribes to payment-result + whoami-response.
    expect(bus.subscribers()).toBe(2);

    cleanup();
    cleanup();

    expect(registrations.map((entry) => entry.unregisters)).toEqual([1, 1]);
    expect(bus.subscribers()).toBe(0);
  });

  test('hands onUrlChange to both mounted pages', async () => {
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

    expect(cleanups).toHaveLength(2);
    expect(urlSource.subscribers()).toBe(2);

    for (const unmount of cleanups) unmount();
    expect(urlSource.subscribers()).toBe(0);

    cleanup();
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
