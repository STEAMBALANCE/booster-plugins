import { describe, test, expect } from 'bun:test';
import { createTradePoller, shouldStartTradePoller } from '../src/main/trade-poller';
import { URLS } from '../src/urls';

const UID = 'aaaaaaaa-1111-2222';
const NOW = 1_000_000_000;

function setup(opts: {
  trade?: Record<string, unknown>;
  enabled?: boolean;
  acceptResults?: Array<{ status: string; reason?: string }>;
  reportThrows?: boolean;
  store?: Record<string, unknown>;
  orders?: Array<{ uid: string; added_at: number }>;
} = {}) {
  const store: Record<string, unknown> = opts.store ?? {};
  if (!('skin_orders' in store)) store['skin_orders'] = opts.orders ?? [{ uid: UID, added_at: NOW - 1000 }];
  const calls: Array<{ url: string; method: string; body?: any }> = [];
  const accepts: Array<[string, any]> = [];
  const results = [...(opts.acceptResults ?? [{ status: 'accepted' }])];
  const trade = opts.trade ?? { status: 'waiting_buyer', tradeofferid: '777', auto_accept: true, appid: 730, market_hash_name: 'X', assetid: '1' };
  const warns: string[] = [];
  const throwKeys = new Set<string>();
  const hooks: { onDetail?: () => void } = {};
  const net = {
    fetch: async (url: string, init?: any) => {
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? JSON.parse(init.body) : undefined });
      if (url.endsWith('/trade-result')) {
        if (opts.reportThrows) throw new Error('boom');
        return { ok: true, status: 200, headers: {}, json: async () => ({ success: true }), text: async () => '' };
      }
      if (url.startsWith(`${URLS.ordersApi}?`)) {
        return { ok: true, status: 200, headers: {}, json: async () => ({ success: true, data: [{ uid: UID }] }), text: async () => '' };
      }
      hooks.onDetail?.();
      return { ok: true, status: 200, headers: {}, json: async () => ({ success: true, data: { uid: UID, trade } }), text: async () => '' };
    },
  } as any;
  const trades = {
    accept: async (id: string, exp: any) => { accepts.push([id, exp]); return results.length > 1 ? results.shift()! : results[0]!; },
  } as any;
  const configs = {
    read: async (k: string) => { if (throwKeys.has(k)) throw new Error('read fail'); return store[k]; },
    write: async (k: string, v: unknown) => { store[k] = v; },
  } as any;
  const log = { trace() {}, debug() {}, info() {}, warn: (m: string) => { warns.push(m); }, error() {} } as any;
  const mk = () => createTradePoller({ net, trades, configs, log, now: () => NOW, isEnabled: async () => opts.enabled ?? true });
  return { throwKeys, hooks, mk, poller: mk(), store, calls, accepts, warns, reports: () => calls.filter((c) => c.url.endsWith('/trade-result')) };
}

describe('trade poller', () => {
  test('accepts waiting_buyer offer once', async () => {
    const t = setup();
    await t.poller.tick(); await t.poller.tick();
    expect(t.accepts).toEqual([['777', { appid: 730, market_hash_name: 'X', assetid: '1' }]]);
    expect(t.reports().length).toBe(1);
    expect(t.reports()[0]!.body).toMatchObject({ tradeofferid: '777', result: 'accepted' });
    expect(t.reports()[0]!.method).toBe('POST');
    expect(t.store['trade_accept_done']).toEqual(['777']);
  });
  test('setting off skips accept', async () => {
    const t = setup({ enabled: false });
    await t.poller.tick();
    expect(t.calls.length).toBe(0);
    expect(t.accepts.length).toBe(0);
  });
  test('empty order list makes no requests', async () => {
    const t = setup({ orders: [] });
    await t.poller.tick();
    expect(t.calls.length).toBe(0);
  });
  test('auto_accept false skips', async () => {
    const t = setup({ trade: { status: 'waiting_buyer', tradeofferid: '777', auto_accept: false } });
    await t.poller.tick();
    expect(t.accepts.length).toBe(0);
  });
  test('null/invalid appid or market_hash_name skips', async () => {
    for (const extra of [{ appid: null }, { appid: 0 }, { market_hash_name: null }, { market_hash_name: '' }]) {
      const t = setup({ trade: { status: 'waiting_buyer', tradeofferid: '777', auto_accept: true, appid: 730, market_hash_name: 'X', assetid: '1', ...extra } });
      await t.poller.tick();
      expect(t.accepts.length).toBe(0);
    }
  });
  test('null assetid passes empty string', async () => {
    const t = setup({ trade: { status: 'waiting_buyer', tradeofferid: '777', auto_accept: true, appid: 730, market_hash_name: 'X', assetid: null } });
    await t.poller.tick();
    expect(t.accepts[0]![1].assetid).toBe('');
  });
  test('done list survives restart', async () => {
    const t = setup({ store: { trade_accept_done: ['777'] } });
    await t.poller.tick();
    expect(t.accepts.length).toBe(0);
  });
  test('gives up after 3 failures', async () => {
    const t = setup({ acceptResults: [{ status: 'failed', reason: 'no_session' }] });
    for (let i = 0; i < 5; i++) await t.poller.tick();
    expect(t.accepts.length).toBe(3);
    expect(t.reports().length).toBe(1);
    expect(t.reports()[0]!.body).toMatchObject({ tradeofferid: '777', result: 'failed', reason: 'no_session' });
    expect(t.store['trade_accept_done']).toEqual(['777']);
  });
  test('report failure does not retry accept', async () => {
    const t = setup({ reportThrows: true });
    await t.poller.tick(); await t.poller.tick();
    expect(t.accepts.length).toBe(1);
    expect(t.store['trade_accept_done']).toEqual(['777']);
    expect(t.warns.length).toBeGreaterThan(0);
  });
  test('done-list read failure fails closed (no repeat accept, list kept)', async () => {
    const t = setup({ reportThrows: true, store: { trade_accept_done: ['1', '2'] } });
    await t.poller.tick();
    expect(t.accepts.length).toBe(1);
    t.throwKeys.add('trade_accept_done');
    await t.poller.tick();
    expect(t.accepts.length).toBe(1);
    t.throwKeys.delete('trade_accept_done');
    expect(t.store['trade_accept_done']).toEqual(['1', '2', '777']);
    // fresh poller (restart) with unreadable list: must not accept nor overwrite
    const t2 = setup({ store: { trade_accept_done: ['1', '2'] } });
    t2.throwKeys.add('trade_accept_done');
    await t2.poller.tick();
    expect(t2.accepts.length).toBe(0);
    expect(t2.store['trade_accept_done']).toEqual(['1', '2']);
  });
  test('order added during a tick survives the tick write', async () => {
    const NEW = 'bbbbbbbb-3333-4444';
    const t = setup({ trade: { status: 'error', tradeofferid: null } });
    t.hooks.onDetail = () => {
      (t.store['skin_orders'] as any[]).push({ uid: NEW, added_at: NOW });
    };
    await t.poller.tick();
    expect(t.store['skin_orders']).toEqual([{ uid: NEW, added_at: NOW }]);
  });
  test('done list capped at 50 FIFO', async () => {
    const done = Array.from({ length: 50 }, (_, i) => String(1000 + i));
    const t = setup({ store: { trade_accept_done: done } });
    await t.poller.tick();
    const d = t.store['trade_accept_done'] as string[];
    expect(d.length).toBe(50);
    expect(d[49]).toBe('777');
    expect(d[0]).toBe('1001');
  });
  test('prunes orders older than 2h', async () => {
    const t = setup({ orders: [{ uid: UID, added_at: NOW - 3 * 3600_000 }] });
    await t.poller.tick();
    expect(t.store['skin_orders']).toEqual([]);
    expect(t.calls.length).toBe(0);
  });
  test('error status removes the order', async () => {
    const t = setup({ trade: { status: 'error', tradeofferid: null } });
    await t.poller.tick();
    expect(t.store['skin_orders']).toEqual([]);
    expect(t.accepts.length).toBe(0);
  });
  test('no trades api → poller disabled', () => {
    expect(shouldStartTradePoller({} as any)).toBe(false);
    expect(shouldStartTradePoller({ trades: { accept: async () => ({}) } } as any)).toBe(true);
  });
  test('overlapping tick is skipped', async () => {
    const t = setup();
    await Promise.all([t.poller.tick(), t.poller.tick()]);
    expect(t.accepts.length).toBe(1);
    expect(t.calls.filter((c) => c.url.startsWith(`${URLS.ordersApi}?`)).length).toBe(1);
  });
  test('start returns a stop function', () => {
    const t = setup();
    const stop = t.poller.start(1_000_000);
    stop();
  });
});
