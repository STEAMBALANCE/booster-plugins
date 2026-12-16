// The Main companion is the only place allowed to touch sb.ui / sb.steam for the
// skins flow: the Web page asks over sb.bus and this module answers. It never
// opens a caller-supplied URL for trade settings, never accepts an unsafe payment
// URL, and tears everything down (subscriptions + payment window) on cleanup.

import { describe, expect, test } from 'bun:test';
import type {
  OpenExternalWindowOptions, PluginContext,
} from '@steambalance/booster-framework/api-types';
import { LL } from '../src/i18n';
import { TOPICS } from '../src/lib/bridge';
import { installSkinsMain } from '../src/main/install';
import type { InspectItem } from '../src/lib/inspect';
import { TRADE_PRIVACY_URL } from '../src/urls';

const LINK_A: InspectItem = { defindex: 7, paintindex: 1141, paintseed: 327, paintwear: 0.0697 };
const LINK_B: InspectItem = { defindex: 9, paintindex: 279, paintseed: 661, paintwear: 0.18 };
const inspectUrl = (item: InspectItem): string =>
  `https://3d.cs2inspects.com/view/?defindex=${item.defindex}&paintindex=${item.paintindex}`
  + `&paintseed=${item.paintseed}&paintwear=${item.paintwear}`;

interface Published {
  topic: string;
  data: unknown;
}

/** Fake BusApi: records publishes, keeps subscribers, fires requests by hand. */
function makeBus() {
  const subs = new Map<string, Set<(data: unknown) => void>>();
  const published: Published[] = [];
  const bus = {
    publish(topic: string, data?: unknown): void {
      published.push({ topic, data });
    },
    subscribe(topic: string, cb: (data: unknown) => void): () => void {
      const set = subs.get(topic) ?? new Set<(data: unknown) => void>();
      subs.set(topic, set);
      set.add(cb);
      return () => { set.delete(cb); };
    },
  };
  return {
    bus,
    published,
    fire(topic: string, data: unknown): void {
      for (const cb of [...(subs.get(topic) ?? [])]) cb(data);
    },
    subscribers(topic: string): number {
      return subs.get(topic)?.size ?? 0;
    },
    topics(): string[] {
      return [...subs.keys()];
    },
    last(topic: string): Published | undefined {
      return [...published].reverse().find((entry) => entry.topic === topic);
    },
  };
}

/** Stand-in for OpenExternalWindowHandle; `fireClose` mimics the relay event. */
function makeHandle(id: string) {
  const closeCallbacks: Array<() => void> = [];
  const handle = {
    id,
    setUrls: [] as string[],
    closes: 0,
    setUrl(url: string): void {
      handle.setUrls.push(url);
    },
    close(): void {
      handle.closes += 1;
    },
    on(event: 'close', cb: () => void): () => void {
      if (event !== 'close') throw new Error(`unknown event: ${event}`);
      closeCallbacks.push(cb);
      return () => {
        const index = closeCallbacks.indexOf(cb);
        if (index >= 0) closeCallbacks.splice(index, 1);
      };
    },
    fireClose(): void {
      for (const cb of closeCallbacks.splice(0)) cb();
    },
  };
  return handle;
}

interface CtxOptions {
  /** undefined / null ⇒ getCurrentUser() returns null. */
  steamId?: string | null;
  /** Make openExternalWindow reject, like a relay refusal. */
  openFails?: boolean;
  /** Extra gate behind lifecycle.ready(), to observe ordering. */
  readyGate?: Promise<void>;
}

function makeCtx(options: CtxOptions = {}) {
  const bus = makeBus();
  const opened: OpenExternalWindowOptions[] = [];
  const handles: Array<ReturnType<typeof makeHandle>> = [];
  const warnings: string[] = [];
  let readyCalls = 0;

  const ctx = {
    pluginId: 'booster-skins',
    contextKind: 'main',
    sb: {
      lifecycle: {
        ready: async (): Promise<void> => {
          readyCalls += 1;
          if (options.readyGate) await options.readyGate;
        },
      },
      bus: bus.bus,
      ui: {
        openExternalWindow: async (opts: OpenExternalWindowOptions) => {
          opened.push(opts);
          if (options.openFails) throw new Error('relay refused');
          const handle = makeHandle(opts.id);
          handles.push(handle);
          return handle;
        },
      },
      steam: {
        getCurrentUser: () => (
          typeof options.steamId === 'string' ? { steamId: options.steamId } : null
        ),
      },
    },
    log: {
      trace: (): void => {},
      debug: (): void => {},
      info: (): void => {},
      warn: (msg: string): void => { warnings.push(msg); },
      error: (): void => {},
    },
  } as unknown as PluginContext;

  return {
    ctx,
    bus,
    opened,
    handles,
    warnings,
    readyCalls: (): number => readyCalls,
  };
}

/** The companion answers on a microtask chain; one macrotask drains it. */
function flush(): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, 0); });
}

describe('installSkinsMain', () => {
  test('subscribes to its own topics only after lifecycle.ready', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { ctx, bus, readyCalls } = makeCtx({ readyGate: gate });

    const installing = installSkinsMain(ctx);
    expect(bus.topics()).toEqual([]);

    release();
    const dispose = await installing;

    expect(readyCalls()).toBe(1);
    expect([...bus.topics()].sort()).toEqual([
      TOPICS.paymentOpen, TOPICS.tradeSettings, TOPICS.whoamiRequest, TOPICS.inspect3dOpen,
    ].sort());
    for (const topic of bus.topics()) expect(topic.startsWith('booster-skins.')).toBe(true);
    dispose();
  });

  test('opens the payment window and reuses it with setUrl', async () => {
    const { ctx, bus, opened, handles } = makeCtx();
    const dispose = await installSkinsMain(ctx);

    bus.fire(TOPICS.paymentOpen, { reqId: 'r1', url: 'https://pay.example/a' });
    await flush();

    expect(opened).toEqual([{
      id: 'skins_payment',
      url: 'https://pay.example/a',
      title: LL.skins.payment_window_title(),
      taskbarTitle: LL.skins.payment_window_taskbar(),
    }]);
    expect(bus.last(TOPICS.paymentResult)?.data).toEqual({ reqId: 'r1', ok: true });

    bus.fire(TOPICS.paymentOpen, { reqId: 'r2', url: 'https://pay.example/b' });
    await flush();

    expect(opened).toHaveLength(1);
    expect(handles[0]!.setUrls).toEqual(['https://pay.example/b']);
    expect(bus.last(TOPICS.paymentResult)?.data).toEqual({ reqId: 'r2', ok: true });
    dispose();
  });

  test('opens a fresh window after the user closed the previous one', async () => {
    const { ctx, bus, opened, handles } = makeCtx();
    const dispose = await installSkinsMain(ctx);

    bus.fire(TOPICS.paymentOpen, { reqId: 'r1', url: 'https://pay.example/a' });
    await flush();
    handles[0]!.fireClose();

    bus.fire(TOPICS.paymentOpen, { reqId: 'r2', url: 'https://pay.example/b' });
    await flush();

    expect(opened.map((opts) => opts.url)).toEqual([
      'https://pay.example/a', 'https://pay.example/b',
    ]);
    expect(handles[0]!.setUrls).toEqual([]);
    expect(bus.last(TOPICS.paymentResult)?.data).toEqual({ reqId: 'r2', ok: true });
    dispose();
  });

  test('rejects an unsafe url and reports failure without opening', async () => {
    const { ctx, bus, opened } = makeCtx();
    const dispose = await installSkinsMain(ctx);

    bus.fire(TOPICS.paymentOpen, { reqId: 'r1', url: 'http://pay.example/a' });
    await flush();

    expect(opened).toEqual([]);
    expect(bus.last(TOPICS.paymentResult)?.data).toEqual({
      reqId: 'r1', ok: false, error: 'unsafe-url',
    });
    dispose();
  });

  test('ignores a payment request without a string reqId and url', async () => {
    const { ctx, bus, opened } = makeCtx();
    const dispose = await installSkinsMain(ctx);

    const payloads: unknown[] = [
      null, undefined, {}, { reqId: 'r1' }, { url: 'https://pay.example/a' },
      { reqId: 1, url: 'https://pay.example/a' }, { reqId: 'r1', url: 42 },
    ];
    for (const payload of payloads) bus.fire(TOPICS.paymentOpen, payload);
    await flush();

    expect(opened).toEqual([]);
    expect(bus.published).toEqual([]);
    dispose();
  });

  test('reports a failed window open without throwing and without logging the url', async () => {
    const { ctx, bus, opened, warnings } = makeCtx({ openFails: true });
    const dispose = await installSkinsMain(ctx);

    bus.fire(TOPICS.paymentOpen, { reqId: 'r1', url: 'https://pay.example/a' });
    await flush();

    expect(opened).toHaveLength(1);
    expect(bus.last(TOPICS.paymentResult)?.data).toEqual({
      reqId: 'r1', ok: false, error: 'Error: relay refused',
    });
    expect(warnings).toHaveLength(1);
    // The redirect URL carries a payment session — it must never reach a log.
    expect(warnings[0]).not.toContain('pay.example');
    dispose();
  });

  test('opens the fixed trade settings url', async () => {
    const { ctx, bus, opened } = makeCtx();
    const dispose = await installSkinsMain(ctx);

    bus.fire(TOPICS.tradeSettings, {});
    await flush();

    expect(opened).toEqual([{
      id: 'skins_trade_settings',
      url: TRADE_PRIVACY_URL,
      title: LL.skins.trade_settings_title(),
      taskbarTitle: LL.skins.trade_settings_taskbar(),
    }]);
    dispose();
  });

  test('never opens a caller-supplied trade settings url', async () => {
    const { ctx, bus, opened } = makeCtx();
    const dispose = await installSkinsMain(ctx);

    bus.fire(TOPICS.tradeSettings, { url: 'https://evil.example/x' });
    await flush();

    expect(opened.map((opts) => opts.url)).toEqual([TRADE_PRIVACY_URL]);
    dispose();
  });

  test('answers whoami with the current steam id', async () => {
    const { ctx, bus } = makeCtx({ steamId: '76561198000000001' });
    const dispose = await installSkinsMain(ctx);

    bus.fire(TOPICS.whoamiRequest, { reqId: 'w1' });

    expect(bus.last(TOPICS.whoamiResponse)?.data).toEqual({
      reqId: 'w1', steamId: '76561198000000001',
    });
    dispose();
  });

  test('answers whoami with null when no user is signed in', async () => {
    const { ctx, bus } = makeCtx({ steamId: null });
    const dispose = await installSkinsMain(ctx);

    bus.fire(TOPICS.whoamiRequest, { reqId: 'w1' });

    expect(bus.last(TOPICS.whoamiResponse)?.data).toEqual({ reqId: 'w1', steamId: null });
    dispose();
  });

  test('ignores a whoami request without a string reqId', async () => {
    const { ctx, bus } = makeCtx({ steamId: '76561198000000001' });
    const dispose = await installSkinsMain(ctx);

    for (const payload of [null, undefined, {}, { reqId: 7 }]) {
      bus.fire(TOPICS.whoamiRequest, payload);
    }

    expect(bus.published).toEqual([]);
    dispose();
  });

  test('teardown unsubscribes and closes the payment handle', async () => {
    const { ctx, bus, opened, handles } = makeCtx();
    const dispose = await installSkinsMain(ctx);

    bus.fire(TOPICS.paymentOpen, { reqId: 'r1', url: 'https://pay.example/a' });
    await flush();
    expect(handles[0]!.closes).toBe(0);

    dispose();
    dispose();

    expect(handles[0]!.closes).toBe(1);
    for (const topic of [TOPICS.paymentOpen, TOPICS.tradeSettings, TOPICS.whoamiRequest]) {
      expect(bus.subscribers(topic)).toBe(0);
    }

    // A late message after teardown must not open anything.
    bus.fire(TOPICS.paymentOpen, { reqId: 'r2', url: 'https://pay.example/b' });
    bus.fire(TOPICS.tradeSettings, {});
    bus.fire(TOPICS.whoamiRequest, { reqId: 'w2' });
    await flush();

    expect(opened).toHaveLength(1);
  });

  test('opens the 3d viewer for a valid item and reuses the window', async () => {
    const { ctx, bus, opened, handles } = makeCtx();
    const dispose = await installSkinsMain(ctx);

    bus.fire(TOPICS.inspect3dOpen, { item: LINK_A });
    await flush();
    expect(opened).toEqual([{
      id: 'skins_inspect_3d',
      url: inspectUrl(LINK_A),
      title: LL.skins.inspect_window_title(),
      taskbarTitle: LL.skins.inspect_window_taskbar(),
    }]);

    bus.fire(TOPICS.inspect3dOpen, { item: LINK_B });
    await flush();
    expect(opened).toHaveLength(1);
    expect(handles[0]!.setUrls).toEqual([inspectUrl(LINK_B)]);

    // Closed by the user: the next click opens a fresh window.
    handles[0]!.fireClose();
    bus.fire(TOPICS.inspect3dOpen, { item: LINK_A });
    await flush();
    expect(opened).toHaveLength(2);

    dispose();
    expect(handles[1]!.closes).toBe(1);
  });

  test('a second click while the inspector is opening lands via setUrl', async () => {
    const { ctx, bus, opened, handles } = makeCtx();
    const dispose = await installSkinsMain(ctx);

    bus.fire(TOPICS.inspect3dOpen, { item: LINK_A });
    bus.fire(TOPICS.inspect3dOpen, { item: LINK_B });
    await flush();

    expect(opened).toHaveLength(1);
    expect(handles[0]!.setUrls).toEqual([inspectUrl(LINK_B)]);
    dispose();
  });

  test('never opens the viewer for a malformed item', async () => {
    const { ctx, bus, opened } = makeCtx();
    const dispose = await installSkinsMain(ctx);

    for (const item of [
      'https://evil.example/',
      { ...LINK_A, defindex: 0 },
      { ...LINK_A, defindex: 7.5 },
      { ...LINK_A, paintindex: -1 },
      { ...LINK_A, paintseed: '327' },
      { ...LINK_A, paintwear: 1.5 },
      { ...LINK_A, paintwear: Number.NaN },
      [LINK_A],
      42,
    ]) {
      bus.fire(TOPICS.inspect3dOpen, { item });
    }
    bus.fire(TOPICS.inspect3dOpen, { url: 'https://evil.example/' });
    bus.fire(TOPICS.inspect3dOpen, null);
    await flush();

    expect(opened).toEqual([]);
    dispose();
  });

  test('a failed inspector open is logged, not thrown', async () => {
    const { ctx, bus, opened, warnings } = makeCtx({ openFails: true });
    const dispose = await installSkinsMain(ctx);

    bus.fire(TOPICS.inspect3dOpen, { item: LINK_A });
    await flush();

    expect(opened).toHaveLength(1);
    expect(warnings).toEqual(['skins: 3d inspect window failed']);
    dispose();
  });
});
