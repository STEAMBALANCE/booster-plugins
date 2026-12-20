import { describe, test, expect } from 'bun:test';
import {
  readTradeAutoAccept,
  writeTradeAutoAccept,
  installTradeAutoAccept,
  TRADE_AUTO_ACCEPT_KEY,
  TRADE_AUTO_ACCEPT_TOPIC,
  TRADE_AUTO_ACCEPT_RESULT_TOPIC,
} from '../src/main/trade-auto-accept';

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

function makeConfigs(initial: Record<string, unknown> = {}, failWrite = false) {
  const store = { ...initial };
  return {
    store,
    read: async (k: string) => store[k],
    write: async (k: string, v: unknown) => {
      if (failWrite) throw new Error('boom');
      store[k] = v;
    },
  } as any;
}

const results = (bus: ReturnType<typeof makeBus>) =>
  bus.published.filter((p) => p.topic === TRADE_AUTO_ACCEPT_RESULT_TOPIC).map((p) => p.data);
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('trade auto-accept setting', () => {
  test('missing config → false', async () => {
    expect(await readTradeAutoAccept(makeConfigs())).toBe(false);
  });
  test('garbage config → false', async () => {
    expect(await readTradeAutoAccept(makeConfigs({ [TRADE_AUTO_ACCEPT_KEY]: 'yes' }))).toBe(false);
    expect(await readTradeAutoAccept(makeConfigs({ [TRADE_AUTO_ACCEPT_KEY]: { enabled: 1 } }))).toBe(false);
  });
  test('write stores enabled + ISO changed_at', async () => {
    const c = makeConfigs();
    await writeTradeAutoAccept(c, true, () => new Date('2026-12-20T10:00:00.000Z'));
    expect(c.store[TRADE_AUTO_ACCEPT_KEY]).toEqual({ enabled: true, changed_at: '2026-12-20T10:00:00.000Z' });
    expect(await readTradeAutoAccept(c)).toBe(true);
  });
});

describe('installTradeAutoAccept', () => {
  test('set → write + ok reply + onChange', async () => {
    const bus = makeBus(); const c = makeConfigs(); const changes: boolean[] = [];
    installTradeAutoAccept({ bus } as any, c, (e) => changes.push(e));
    bus.publish(TRADE_AUTO_ACCEPT_TOPIC, { reqId: 'r', op: 'set', enabled: true });
    await tick();
    expect(c.store[TRADE_AUTO_ACCEPT_KEY].enabled).toBe(true);
    expect(results(bus)).toEqual([{ reqId: 'r', ok: true, enabled: true }]);
    expect(changes).toEqual([true]);
  });
  test('get → current value', async () => {
    const bus = makeBus();
    installTradeAutoAccept({ bus } as any, makeConfigs(), () => {});
    bus.publish(TRADE_AUTO_ACCEPT_TOPIC, { reqId: 'g', op: 'get' });
    await tick();
    expect(results(bus)).toEqual([{ reqId: 'g', ok: true, enabled: false }]);
  });
  test('no reqId → ignored', async () => {
    const bus = makeBus();
    installTradeAutoAccept({ bus } as any, makeConfigs(), () => {});
    bus.publish(TRADE_AUTO_ACCEPT_TOPIC, { op: 'get' });
    bus.publish(TRADE_AUTO_ACCEPT_TOPIC, null);
    await tick();
    expect(results(bus)).toEqual([]);
  });
  test('write rejects → failed, no onChange', async () => {
    const bus = makeBus(); const changes: boolean[] = [];
    installTradeAutoAccept({ bus } as any, makeConfigs({}, true), (e) => changes.push(e));
    bus.publish(TRADE_AUTO_ACCEPT_TOPIC, { reqId: 'x', op: 'set', enabled: true });
    await tick();
    expect(results(bus)).toEqual([{ reqId: 'x', ok: false, error: 'failed' }]);
    expect(changes).toEqual([]);
  });
  test('bad args → bad-args', async () => {
    const bus = makeBus();
    installTradeAutoAccept({ bus } as any, makeConfigs(), () => {});
    bus.publish(TRADE_AUTO_ACCEPT_TOPIC, { reqId: 'a', op: 'set', enabled: 'yes' });
    bus.publish(TRADE_AUTO_ACCEPT_TOPIC, { reqId: 'b', op: 'nope' });
    await tick();
    expect(results(bus)).toEqual([
      { reqId: 'a', ok: false, error: 'bad-args' },
      { reqId: 'b', ok: false, error: 'bad-args' },
    ]);
  });
  test('unsubscribe stops handling', async () => {
    const bus = makeBus();
    const off = installTradeAutoAccept({ bus } as any, makeConfigs(), () => {});
    off();
    bus.publish(TRADE_AUTO_ACCEPT_TOPIC, { reqId: 'r', op: 'get' });
    await tick();
    expect(results(bus)).toEqual([]);
  });
});
