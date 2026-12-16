// strings-allow-cyrillic: file — the non-ASCII URL fixture below is the point of
// the case (isSafeExternalUrl must reject it), not user-visible copy.

// The Web page on steamcommunity.com can reach neither sb.ui nor sb.steam (both
// are BroadcastChannel/relay based and origin-scoped), so every privileged action
// is a bus request to the Main companion. This suite pins the wire contract:
// own-prefix topics only, exactly one ack per request, and a timeout that is a
// plain failure — never a retry, because a second payment window could make the
// user pay twice.

import { describe, expect, test } from 'bun:test';
import type { BusApi } from '@steambalance/booster-framework/api-types';
import { createSkinsBridge, isSafeExternalUrl, TOPICS } from '../src/lib/bridge';

interface Published {
  topic: string;
  data: unknown;
}

/** Fake BusApi: records publishes, keeps subscribers, fires replies by hand. */
function makeBus() {
  const subs = new Map<string, Set<(data: unknown) => void>>();
  const published: Published[] = [];
  const bus: BusApi = {
    publish(topic: string, data?: unknown): void {
      published.push({ topic, data });
      // No local echo: the framework delivers a same-instance publish on a
      // microtask; these tests fire every reply explicitly instead.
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

function reqIdOf(entry: Published | undefined): string {
  expect(entry).toBeTruthy();
  return (entry!.data as { reqId: string }).reqId;
}

describe('TOPICS', () => {
  test('names the agreed own-prefix wire topics', () => {
    expect(TOPICS).toEqual({
      paymentOpen: 'booster-skins.payment.open',
      paymentResult: 'booster-skins.payment.open.result',
      tradeSettings: 'booster-skins.trade-settings.open',
      inspect3dOpen: 'booster-skins.inspect3d.open',
      whoamiRequest: 'booster-skins.whoami.request',
      whoamiResponse: 'booster-skins.whoami.response',
      orderCreated: 'booster-skins.order.created',
    });
  });
});

describe('isSafeExternalUrl', () => {
  test('accepts a plain https url', () => {
    expect(isSafeExternalUrl('https://pay.example/x')).toBe(true);
    expect(isSafeExternalUrl('https://pay.example')).toBe(true);
  });

  test('rejects http, userinfo, ports, non-ascii and >2048', () => {
    expect(isSafeExternalUrl('http://pay.example/x')).toBe(false);
    expect(isSafeExternalUrl('https://user:pass@pay.example/x')).toBe(false);
    expect(isSafeExternalUrl('https://user@pay.example/x')).toBe(false);
    expect(isSafeExternalUrl('https://pay.example:8443/x')).toBe(false);
    expect(isSafeExternalUrl('https://pay.example/ы')).toBe(false);
    expect(isSafeExternalUrl('https://pay.example/' + 'a'.repeat(2040))).toBe(false);
  });

  test('rejects other schemes, unparseable input and control characters', () => {
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeExternalUrl('https://')).toBe(false);
    expect(isSafeExternalUrl('')).toBe(false);
    // A leading space parses in `new URL` but is not an https:// literal.
    expect(isSafeExternalUrl(' https://pay.example/x')).toBe(false);
    expect(isSafeExternalUrl('https://pay.example/x\n')).toBe(false);
  });

  test('accepts exactly 2048 characters and rejects 2049', () => {
    const base = 'https://pay.example/';
    expect(isSafeExternalUrl(base + 'a'.repeat(2048 - base.length))).toBe(true);
    expect(isSafeExternalUrl(base + 'a'.repeat(2049 - base.length))).toBe(false);
  });

  test('rejects non-string input', () => {
    expect(isSafeExternalUrl(undefined as unknown as string)).toBe(false);
    expect(isSafeExternalUrl(42 as unknown as string)).toBe(false);
  });
});

describe('createSkinsBridge', () => {
  test('openPayment publishes and resolves true on a matching result', async () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus);

    const pending = bridge.openPayment('https://pay.example/x');
    const request = bus.last(TOPICS.paymentOpen);
    const reqId = reqIdOf(request);
    expect(typeof reqId).toBe('string');
    expect(request!.data).toEqual({ reqId, url: 'https://pay.example/x' });

    bus.fire(TOPICS.paymentResult, { reqId, ok: true });
    expect(await pending).toBe(true);
    bridge.dispose();
  });

  test('openPayment resolves false on a failure result', async () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus);

    const pending = bridge.openPayment('https://pay.example/x');
    const reqId = reqIdOf(bus.last(TOPICS.paymentOpen));

    bus.fire(TOPICS.paymentResult, { reqId, ok: false, error: 'unsafe-url' });
    expect(await pending).toBe(false);
    bridge.dispose();
  });

  test('openPayment resolves false on timeout', async () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus, { timeoutMs: 1 });
    expect(await bridge.openPayment('https://pay.example/x')).toBe(false);
    bridge.dispose();
  });

  test('openPayment refuses an unsafe url without publishing', async () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus);
    expect(await bridge.openPayment('http://pay.example/x')).toBe(false);
    expect(bus.published).toEqual([]);
    bridge.dispose();
  });

  test('a result for another request never settles this one', async () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus);

    const pending = bridge.openPayment('https://pay.example/x');
    bus.fire(TOPICS.paymentResult, { reqId: 'someone-else', ok: true });
    bus.fire(TOPICS.paymentResult, null);
    expect(bus.published).toHaveLength(1);

    // dispose() settles everything still waiting.
    bridge.dispose();
    expect(await pending).toBe(false);
  });

  test('every request gets its own reqId', () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus);
    void bridge.openPayment('https://pay.example/a');
    void bridge.openPayment('https://pay.example/b');
    void bridge.whoami();

    const ids = bus.published.map((entry) => (entry.data as { reqId: string }).reqId);
    expect(new Set(ids).size).toBe(ids.length);
    bridge.dispose();
  });

  test('whoami returns the steamId from the matching response', async () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus);

    const pending = bridge.whoami();
    const request = bus.last(TOPICS.whoamiRequest);
    const reqId = reqIdOf(request);
    expect(request!.data).toEqual({ reqId });

    bus.fire(TOPICS.whoamiResponse, { reqId, steamId: '76561198000000001' });
    expect(await pending).toBe('76561198000000001');
    bridge.dispose();
  });

  test('whoami resolves null on timeout', async () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus, { whoamiTimeoutMs: 1 });
    expect(await bridge.whoami()).toBeNull();
    bridge.dispose();
  });

  // §6.4 bounds the whoami wait at ≤1.5 s while the payment ack must keep the
  // framework's own 5000 ms openExternalWindow budget — one knob cannot serve
  // both, so the deadlines are independent.
  test('a short whoami deadline does not cut the payment ack short', async () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus, { timeoutMs: 5000, whoamiTimeoutMs: 1 });

    const who = bridge.whoami();
    const payment = bridge.openPayment('https://pay.example/x');
    const paymentReqId = reqIdOf(bus.last(TOPICS.paymentOpen));

    // The whoami waiter is already gone; the payment one must still be alive.
    expect(await who).toBeNull();
    bus.fire(TOPICS.paymentResult, { reqId: paymentReqId, ok: true });
    expect(await payment).toBe(true);
    bridge.dispose();
  });

  test('a short payment deadline does not cut whoami short', async () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus, { timeoutMs: 1, whoamiTimeoutMs: 5000 });

    const payment = bridge.openPayment('https://pay.example/x');
    const who = bridge.whoami();
    const whoReqId = reqIdOf(bus.last(TOPICS.whoamiRequest));

    // The payment waiter is already gone; the whoami one must still be alive.
    expect(await payment).toBe(false);
    bus.fire(TOPICS.whoamiResponse, { reqId: whoReqId, steamId: '76561198000000001' });
    expect(await who).toBe('76561198000000001');
    bridge.dispose();
  });

  // Pins the shipped defaults relationally: whoami gives up at 1500 ms while the
  // payment ack is still waiting on its own 5000 ms budget.
  test('defaults bound whoami at 1500 ms and payment at 5000 ms', async () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus);

    const who = bridge.whoami();
    const payment = bridge.openPayment('https://pay.example/x');
    let paymentSettled = false;
    void payment.then(() => { paymentSettled = true; });

    expect(await who).toBeNull();
    await new Promise((resolve) => { setTimeout(resolve, 400); });
    expect(paymentSettled).toBe(false);

    bridge.dispose();
    expect(await payment).toBe(false);
  });

  test('whoami resolves null for an empty or missing steamId', async () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus);

    const empty = bridge.whoami();
    bus.fire(TOPICS.whoamiResponse, { reqId: reqIdOf(bus.last(TOPICS.whoamiRequest)), steamId: '' });
    expect(await empty).toBeNull();

    const missing = bridge.whoami();
    bus.fire(TOPICS.whoamiResponse, { reqId: reqIdOf(bus.last(TOPICS.whoamiRequest)) });
    expect(await missing).toBeNull();

    const wrongType = bridge.whoami();
    bus.fire(TOPICS.whoamiResponse, {
      reqId: reqIdOf(bus.last(TOPICS.whoamiRequest)), steamId: 123,
    });
    expect(await wrongType).toBeNull();
    bridge.dispose();
  });

  test('openTradeSettings publishes the fixed topic with an empty payload', () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus);

    bridge.openTradeSettings();
    expect(bus.published).toEqual([{ topic: TOPICS.tradeSettings, data: {} }]);
    bridge.dispose();
  });

  test('openInspect3d publishes only a well-formed item', () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus);
    const item = { defindex: 7, paintindex: 1141, paintseed: 327, paintwear: 0.07 };

    bridge.openInspect3d({ ...item, defindex: 0 });
    bridge.openInspect3d({ ...item, paintwear: 2 });
    expect(bus.published).toEqual([]);

    bridge.openInspect3d({ ...item, extra: 'x' } as typeof item);
    expect(bus.published).toEqual([{ topic: TOPICS.inspect3dOpen, data: { item } }]);
    bridge.dispose();
  });

  test('reportOrder publishes the uid and drops an empty one', () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus);

    bridge.reportOrder('');
    expect(bus.published).toEqual([]);

    bridge.reportOrder('3f2a9c1e-0b4d-4e7a-9c2f-1a2b3c4d5e6f');
    expect(bus.published).toEqual([
      { topic: TOPICS.orderCreated, data: { uid: '3f2a9c1e-0b4d-4e7a-9c2f-1a2b3c4d5e6f' } },
    ]);
    bridge.dispose();
  });

  test('reportOrder swallows a throwing publish', () => {
    const bus = makeBus();
    const throwing: BusApi = { ...bus.bus, publish() { throw new Error('payload'); } };
    const bridge = createSkinsBridge(throwing);

    expect(() => bridge.reportOrder('abcdef12')).not.toThrow();
    bridge.dispose();
  });

  test('dispose unsubscribes and settles every pending request', async () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus);

    const payment = bridge.openPayment('https://pay.example/x');
    const who = bridge.whoami();
    expect(bus.subscribers(TOPICS.paymentResult)).toBe(1);
    expect(bus.subscribers(TOPICS.whoamiResponse)).toBe(1);

    bridge.dispose();

    expect(await payment).toBe(false);
    expect(await who).toBeNull();
    expect(bus.subscribers(TOPICS.paymentResult)).toBe(0);
    expect(bus.subscribers(TOPICS.whoamiResponse)).toBe(0);

    // Nothing is listening any more: a late reply must not throw.
    bus.fire(TOPICS.paymentResult, { reqId: 'late', ok: true });
    bus.fire(TOPICS.whoamiResponse, { reqId: 'late', steamId: '1' });
  });

  test('touches own-prefix topics only', () => {
    const bus = makeBus();
    const bridge = createSkinsBridge(bus.bus);

    void bridge.openPayment('https://pay.example/x');
    bridge.openTradeSettings();
    bridge.reportOrder('abcdef12');
    void bridge.whoami();

    const touched = [...bus.topics(), ...bus.published.map((entry) => entry.topic)];
    expect(touched.length).toBeGreaterThan(0);
    for (const topic of touched) expect(topic.startsWith('booster-skins.')).toBe(true);
    bridge.dispose();
  });
});
