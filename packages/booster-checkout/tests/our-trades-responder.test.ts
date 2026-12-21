import { describe, test, expect } from 'bun:test';
import { installOurTradesResponder, OUR_TRADES_REQUEST_TOPIC, OUR_TRADES_RESULT_TOPIC } from '../src/main/our-trades-responder';
import { refreshTradeAutoAccept, TRADE_AUTO_ACCEPT_KEY } from '../src/main/trade-auto-accept';
import { pluginMeta } from '../src/plugin-meta';

function makeBus() {
  const subs = new Map<string, Set<(d: unknown) => void>>();
  const published: Array<{ topic: string; data: unknown }> = [];
  return {
    published,
    publish: (topic: string, data: unknown) => {
      published.push({ topic, data });
      subs.get(topic)?.forEach((cb) => cb(data));
    },
    subscribe: (topic: string, cb: (d: unknown) => void) => {
      let s = subs.get(topic); if (!s) { s = new Set(); subs.set(topic, s); }
      s.add(cb); return () => { s!.delete(cb); };
    },
  };
}
const makeConfigs = (store: Record<string, unknown>) => ({ read: async (k: string) => store[k], write: async () => {} }) as any;
const tick = () => new Promise((r) => setTimeout(r, 0));
const results = (bus: ReturnType<typeof makeBus>) => bus.published.filter((p) => p.topic === OUR_TRADES_RESULT_TOPIC).map((p) => p.data);

describe('our-trades responder', () => {
  test('topics', () => {
    expect(OUR_TRADES_REQUEST_TOPIC).toBe('booster-skins.our-trades.request');
    expect(OUR_TRADES_RESULT_TOPIC).toBe('booster-checkout.our-trades.result');
  });
  test('replies with deduped union of our_trades and trade_accept_done', async () => {
    const bus = makeBus();
    installOurTradesResponder({ bus } as any, makeConfigs({ our_trades: ['1', '2'], trade_accept_done: ['2', '3', 'x', 7] }));
    bus.publish(OUR_TRADES_REQUEST_TOPIC, { reqId: 'r1' });
    await tick();
    expect(results(bus)).toEqual([{ reqId: 'r1', ids: ['1', '2', '3'] }]);
  });
  test('empty stores → empty ids', async () => {
    const bus = makeBus();
    installOurTradesResponder({ bus } as any, makeConfigs({}));
    bus.publish(OUR_TRADES_REQUEST_TOPIC, { reqId: 'r' });
    await tick();
    expect(results(bus)).toEqual([{ reqId: 'r', ids: [] }]);
  });
  test('no string reqId → ignored', async () => {
    const bus = makeBus();
    installOurTradesResponder({ bus } as any, makeConfigs({ our_trades: ['1'] }));
    bus.publish(OUR_TRADES_REQUEST_TOPIC, {});
    bus.publish(OUR_TRADES_REQUEST_TOPIC, { reqId: 5 });
    bus.publish(OUR_TRADES_REQUEST_TOPIC, null);
    await tick();
    expect(results(bus)).toEqual([]);
  });
  test('unsubscribe stops replies', async () => {
    const bus = makeBus();
    const off = installOurTradesResponder({ bus } as any, makeConfigs({}));
    off();
    bus.publish(OUR_TRADES_REQUEST_TOPIC, { reqId: 'r' });
    await tick();
    expect(results(bus)).toEqual([]);
  });
});

test('pluginMeta subscribes to booster-skins.our-trades.request', () => {
  expect(pluginMeta.subscribeTopics).toContain('booster-skins.our-trades.request');
});

describe('refreshTradeAutoAccept', () => {
  test('setting changed behind the plugin back is picked up on next refresh', async () => {
    const store: Record<string, unknown> = {};
    const configs = makeConfigs(store);
    const seen: boolean[] = [];
    await refreshTradeAutoAccept(configs, (e) => seen.push(e));
    store[TRADE_AUTO_ACCEPT_KEY] = { enabled: true, changed_at: 'x' };
    await refreshTradeAutoAccept(configs, (e) => seen.push(e));
    expect(seen).toEqual([false, true]);
  });
});
