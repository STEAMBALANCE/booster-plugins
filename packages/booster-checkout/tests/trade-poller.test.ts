import { describe, test, expect } from 'bun:test';
import { createTradePoller, shouldStartTradePoller, subscribeIncomingOffer } from '../src/main/trade-poller';
import { URLS } from '../src/urls';

const UID = 'aaaaaaaa-1111-2222';
const NOW = 1_000_000_000;

function setup(opts: {
  tickGapMs?: number;
  trade?: Record<string, unknown>;
  enabled?: boolean;
  acceptResults?: Array<any>;
  reportThrows?: boolean;
  store?: Record<string, unknown>;
  orders?: Array<{ uid: string; added_at: number }>;
  /** Per-uid trade (multi-order ticks); falls back to `trade`. */
  tradesByUid?: Record<string, Record<string, unknown>>;
  /** Uids the orders list returns; default [UID]. */
  listUids?: string[];
  /** Like the backend: stored id -> the order uids it lists (newest first). */
  ordersOf?: Record<string, string[]>;
  isEnabled?: () => Promise<boolean>;
  /** 'none' = notify dep absent; 'throw' = rejects; 'throwSync' = throws. */
  notify?: 'none' | 'ok' | 'throw' | 'throwSync';
  /** trades.find dep; absent by default (old framework). */
  find?: (expected: any) => Promise<any>;
} = {}) {
  const store: Record<string, unknown> = opts.store ?? {};
  if (!('skin_orders' in store)) store['skin_orders'] = opts.orders ?? [{ uid: UID, added_at: NOW - 1000 }];
  const calls: Array<{ url: string; method: string; body?: any }> = [];
  const accepts: Array<[string, any]> = [];
  const results: any[] = [...(opts.acceptResults ?? [{ status: 'accepted' }])];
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
        const asked = new URL(url).searchParams.getAll('uid[]');
        const listed = opts.ordersOf ? asked.flatMap((id) => opts.ordersOf![id] ?? []) : opts.listUids ?? [UID];
        const data = listed.map((uid) => ({ uid }));
        return { ok: true, status: 200, headers: {}, json: async () => ({ success: true, data }), text: async () => '' };
      }
      hooks.onDetail?.();
      const uid = decodeURIComponent(url.slice(URLS.ordersApi.length + 1));
      const tr = opts.tradesByUid?.[uid] ?? trade;
      return { ok: true, status: 200, headers: {}, json: async () => ({ success: true, data: { uid, trade: tr } }), text: async () => '' };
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
  const notifies: Array<[string, string]> = [];
  const mode = opts.notify ?? 'ok';
  const notify = mode === 'none' ? undefined : ((k: string, i: string) => {
    notifies.push([k, i]);
    if (mode === 'throwSync') throw new Error('nope');
    if (mode === 'throw') return Promise.reject(new Error('nope'));
    return Promise.resolve();
  }) as any;
  const finds: any[] = [];
  const find = opts.find ? (async (e: any) => { finds.push(e); return opts.find!(e); }) : undefined;
  const clock = { t: NOW };
  const mk = () => createTradePoller({ net, trades, configs, log, now: () => clock.t, isEnabled: opts.isEnabled ?? (async () => opts.enabled ?? true), notify, ...(find ? { find } : {}) });
  // Each setup tick() advances the clock (default 10 s).
  const wrap = (p: ReturnType<typeof mk>) => ({ ...p, tick: async () => { await p.tick(); clock.t += opts.tickGapMs ?? 10_000; } });
  const poller = wrap(mk());
  /** Ticks every 10 s for `ms`: past every retry of a failing accept by default. */
  const run = async (ms = 12 * 60_000) => { for (let t = 0; t <= ms; t += 10_000) await poller.tick(); };
  return { run, clock, finds, notifies, throwKeys, hooks, mk, poller, store, calls, accepts, warns, reports: () => calls.filter((c) => c.url.endsWith('/trade-result')) };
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
  test('setting off still polls and remembers the offer id, but never accepts', async () => {
    const t = setup({ enabled: false });
    await t.poller.tick();
    expect(t.calls.length).toBe(2);
    expect(t.accepts.length).toBe(0);
    expect(t.store['our_trades']).toEqual(['777']);
    expect(t.notifies).toEqual([]);
  });
  test('final status and auto_accept false still remember the offer id', async () => {
    for (const trade of [
      { status: 'completed', tradeofferid: '555' },
      { status: 'waiting_buyer', tradeofferid: '556', auto_accept: false, appid: 730, market_hash_name: 'X', assetid: '1' },
    ]) {
      const t = setup({ trade });
      await t.poller.tick();
      expect(t.store['our_trades']).toEqual([trade.tradeofferid]);
      expect(t.accepts.length).toBe(0);
    }
  });
  test('accepted remembers the id once across ticks', async () => {
    const t = setup();
    await t.poller.tick(); await t.poller.tick();
    expect(t.store['our_trades']).toEqual(['777']);
  });
  test('notify: accepted / needs_confirmation', async () => {
    const a = setup({ trade: { status: 'waiting_buyer', tradeofferid: '777', auto_accept: true, appid: 730, market_hash_name: 'AK', assetid: '1' } });
    await a.poller.tick();
    expect(a.notifies).toEqual([['accepted', 'AK']]);
    const b = setup({ acceptResults: [{ status: 'accepted', needs_confirmation: true }] });
    await b.poller.tick();
    expect(b.notifies).toEqual([['needs_confirmation', 'X']]);
  });
  test('notify: final security skips -> not_accepted; transient skip -> none yet', async () => {
    for (const reason of ['our_offer', 'gives_items', 'item_count', 'item_mismatch']) {
      const t = setup({ acceptResults: [{ status: 'skipped', reason }] });
      await t.poller.tick();
      expect(t.notifies).toEqual([['not_accepted', 'X']]);
    }
    const t = setup({ acceptResults: [{ status: 'skipped', reason: 'not_found' }] });
    await t.poller.tick();
    expect(t.notifies).toEqual([]);
  });
  test('notify: failure cap -> not_accepted except not_found/not_active', async () => {
    const n = setup({ acceptResults: [{ status: 'failed', reason: 'network' }] });
    await n.run();
    expect(n.notifies).toEqual([['not_accepted', 'X']]);
    for (const reason of ['not_found', 'not_active']) {
      const t = setup({ acceptResults: [{ status: 'skipped', reason }] });
      await t.run();
      expect(t.reports().length).toBe(1);
      expect(t.notifies).toEqual([]);
    }
  });
  test('notify missing or throwing changes nothing', async () => {
    for (const notify of ['none', 'throw', 'throwSync'] as const) {
      const t = setup({ notify });
      await t.poller.tick(); await t.poller.tick();
      expect(t.accepts.length).toBe(1);
      expect(t.reports().length).toBe(1);
      expect(t.reports()[0]!.body).toMatchObject({ tradeofferid: '777', result: 'accepted' });
      expect(t.store['trade_accept_done']).toEqual(['777']);
    }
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
  test('gives up on failures after 10 minutes', async () => {
    const t = setup({ acceptResults: [{ status: 'failed', reason: 'no_session' }] });
    await t.run(9 * 60_000);
    expect(t.reports().length).toBe(0);
    await t.run(3 * 60_000);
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
    // the accepted order was dropped from skin_orders; re-add it so the next
    // tick reaches the done-list guard
    t.store['skin_orders'] = [{ uid: UID, added_at: NOW - 1000 }];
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
  test('transient skips (not_found, not_active) are retried like failures', async () => {
    for (const reason of ['not_found', 'not_active']) {
      const t = setup({ acceptResults: [{ status: 'skipped', reason }] });
      await t.poller.tick();
      expect(t.accepts.length).toBe(1);
      expect(t.reports().length).toBe(0);
      expect(t.store['trade_accept_done']).toBeUndefined();
      await t.run();
      expect(t.accepts.length).toBeGreaterThan(3);
      expect(t.reports().length).toBe(1);
      expect(t.reports()[0]!.body).toMatchObject({ tradeofferid: '777', result: 'failed', reason });
      expect(t.store['trade_accept_done']).toEqual(['777']);
    }
  });
  test('transient skip then accepted on retry', async () => {
    const t = setup({ acceptResults: [{ status: 'skipped', reason: 'not_found' }, { status: 'accepted' }] });
    await t.poller.tick(); await t.poller.tick(); await t.poller.tick();
    expect(t.accepts.length).toBe(2);
    expect(t.reports().length).toBe(1);
    expect(t.reports()[0]!.body).toMatchObject({ tradeofferid: '777', result: 'accepted' });
  });
  test('verification skips are final on first occurrence', async () => {
    for (const reason of ['gives_items', 'item_count', 'item_mismatch', 'our_offer', 'something_new']) {
      const t = setup({ acceptResults: [{ status: 'skipped', reason }] });
      await t.poller.tick(); await t.poller.tick();
      expect(t.accepts.length).toBe(1);
      expect(t.reports().length).toBe(1);
      expect(t.reports()[0]!.body).toMatchObject({ tradeofferid: '777', result: 'skipped', reason });
      expect(t.store['trade_accept_done']).toEqual(['777']);
    }
  });
  test('final status removes the order', async () => {
    for (const status of ['completed', 'accepted_buyer_and_waiting_verification', 'checking_who_did_rollback']) {
      const t = setup({ trade: { status, tradeofferid: '777', auto_accept: true } });
      await t.poller.tick();
      expect(t.store['skin_orders']).toEqual([]);
      expect(t.accepts.length).toBe(0);
    }
  });
  test('order whose tradeofferid is done is removed', async () => {
    const t = setup({ store: { trade_accept_done: ['777'] } });
    await t.poller.tick();
    expect(t.accepts.length).toBe(0);
    expect(t.store['skin_orders']).toEqual([]);
  });
  test('order is removed after its offer is accepted', async () => {
    const t = setup();
    await t.poller.tick();
    expect(t.accepts.length).toBe(1);
    expect(t.store['skin_orders']).toEqual([]);
  });
  test('waiting order without a final result stays', async () => {
    const t = setup({ acceptResults: [{ status: 'failed', reason: 'network' }] });
    await t.poller.tick();
    expect(t.store['skin_orders']).toEqual([{ uid: UID, added_at: NOW - 1000 }]);
  });
  test('setting switched off mid-tick stops later accepts in the same tick', async () => {
    const U2 = 'bbbbbbbb-3333-4444';
    let enabled = true;
    const t = setup({
      orders: [{ uid: UID, added_at: NOW - 1000 }, { uid: U2, added_at: NOW - 1000 }],
      listUids: [UID, U2],
      tradesByUid: {
        [UID]: { status: 'waiting_buyer', tradeofferid: '777', auto_accept: true, appid: 730, market_hash_name: 'X', assetid: '1' },
        [U2]: { status: 'waiting_buyer', tradeofferid: '888', auto_accept: true, appid: 730, market_hash_name: 'Y', assetid: '2' },
      },
      isEnabled: async () => enabled,
    });
    t.hooks.onDetail = () => { if (t.accepts.length === 1) enabled = false; };
    await t.poller.tick();
    expect(t.accepts.map((a) => a[0])).toEqual(['777']);
  });
  test('malformed accept result counts as a failure', async () => {
    for (const bad of [undefined, null, {}, { status: 'weird' }, 'accepted']) {
      const t = setup({ acceptResults: [bad] });
      await t.poller.tick();
      expect(t.reports().length).toBe(0);
      expect(t.store['trade_accept_done']).toBeUndefined();
      await t.run();
      expect(t.reports().length).toBe(1);
      expect(t.reports()[0]!.body).toMatchObject({ tradeofferid: '777', result: 'failed', reason: 'bad_result' });
    }
  });
  test('accepted with needs_confirmation reports the reason', async () => {
    const t = setup({ acceptResults: [{ status: 'accepted', needs_confirmation: true }] });
    await t.poller.tick();
    expect(t.reports().length).toBe(1);
    expect(t.reports()[0]!.body).toEqual({ tradeofferid: '777', result: 'accepted', reason: 'needs_confirmation' });
  });
  test('accepted without needs_confirmation reports no reason', async () => {
    const t = setup({ acceptResults: [{ status: 'accepted', needs_confirmation: false }] });
    await t.poller.tick();
    expect(t.reports()[0]!.body).toEqual({ tradeofferid: '777', result: 'accepted' });
  });
  test('start returns a stop function', () => {
    const t = setup();
    const stop = t.poller.start(1_000_000);
    stop();
  });
});

describe('trade poller: an order paid in the confirmation window (its uid is not the stored id)', () => {
  const WINDOW = 'bbbbbbbb-1111-2222';
  const ORDER = 'cccccccc-1111-2222';
  const OLDER = 'dddddddd-1111-2222';
  const OPEN = { status: null };
  const orders = [{ uid: WINDOW, added_at: NOW - 1000 }];

  test('the window id is dropped once its order is settled: no more requests', async () => {
    const t = setup({ orders, ordersOf: { [WINDOW]: [ORDER] } });
    await t.poller.tick();
    expect(t.accepts.length).toBe(1);
    expect(t.store['skin_orders']).toEqual([]);
    const before = t.calls.length;
    await t.poller.tick();
    expect(t.calls.length).toBe(before);
  });
  test('only that window id is dropped, and an open one is matched once', async () => {
    const other = { uid: 'eeeeeeee-1111-2222', added_at: NOW - 1000 };
    const t = setup({
      orders: [...orders, other],
      ordersOf: { [WINDOW]: [ORDER], [other.uid]: [OLDER] },
      tradesByUid: { [OLDER]: OPEN },
    });
    await t.poller.tick();
    expect(t.store['skin_orders']).toEqual([other]);
    const lists = () => t.calls.filter((c) => c.url.startsWith(`${URLS.ordersApi}?`)).length;
    const before = lists();
    await t.poller.tick(); await t.poller.tick();
    expect(lists()).toBe(before + 2);
  });
  test('several orders of one window: the newest one decides', async () => {
    const done = setup({ orders, ordersOf: { [WINDOW]: [ORDER, OLDER] }, tradesByUid: { [OLDER]: OPEN } });
    await done.poller.tick();
    expect(done.store['skin_orders']).toEqual([]);
    const open = setup({
      orders, ordersOf: { [WINDOW]: [ORDER, OLDER] },
      tradesByUid: { [ORDER]: OPEN, [OLDER]: { status: 'error' } },
    });
    await open.poller.tick();
    expect(open.store['skin_orders']).toEqual(orders);
  });
});

describe('trade poller: an accept whose answer was lost', () => {
  const already = { status: 'skipped', reason: 'already_accepted' };
  test('Steam says accepted on the retry: reported and notified as accepted', async () => {
    for (const lost of [{ status: 'failed', reason: 'network' }, null]) {
      const t = setup({ acceptResults: [lost, already] });
      await t.poller.tick(); await t.poller.tick();
      expect(t.reports().map((r) => r.body)).toEqual([{ tradeofferid: '777', result: 'accepted' }]);
      expect(t.notifies).toEqual([['accepted', 'X']]);
      expect(t.store['skin_orders']).toEqual([]);
    }
  });
  test('accepted by the user themself: final at once, no notification', async () => {
    const t = setup({ acceptResults: [already] });
    await t.poller.tick();
    expect(t.reports().map((r) => r.body)).toEqual([{ tradeofferid: '777', result: 'skipped', reason: 'already_accepted' }]);
    expect(t.notifies).toEqual([]);
    expect(t.store['trade_accept_done']).toEqual(['777']);
  });
});

describe('trade poller: stop during a tick', () => {
  test('nothing is accepted after stop', async () => {
    let stop = () => {};
    const t = setup({ isEnabled: async () => { stop(); return true; } });
    stop = t.poller.start(1_000_000);
    await new Promise((r) => setTimeout(r, 10));
    expect(t.accepts).toEqual([]);
  });
});

describe('trade poller: retries while Steam is failing', () => {
  const fail = { status: 'failed', reason: 'network' };
  async function at(t: ReturnType<typeof setup>, ms: number) { t.clock.t = NOW + ms; await t.poller.tick(); }
  test('event-driven ticks do not hurry the retries: 10, 20, 40, then every 60 s', async () => {
    const t = setup({ tickGapMs: 0, acceptResults: [fail] });
    const tried: number[] = [];
    for (let s = 0; s <= 200; s++) {
      const before = t.accepts.length;
      await at(t, s * 1000);
      if (t.accepts.length > before) tried.push(s);
    }
    expect(tried).toEqual([0, 10, 30, 70, 130, 190]);
  });
  test('the user is told once, at the third failure, while it goes on trying', async () => {
    const t = setup({ tickGapMs: 0, acceptResults: [fail] });
    await at(t, 0); await at(t, 10_000);
    expect(t.notifies).toEqual([]);
    await at(t, 30_000);
    expect(t.notifies).toEqual([['not_accepted', 'X']]);
    expect(t.reports()).toEqual([]);
    expect(t.store['trade_accept_done']).toBeUndefined();
    await at(t, 70_000); await at(t, 130_000);
    expect(t.notifies.length).toBe(1);
  });
  test('Steam is back after two minutes: accepted, reported once', async () => {
    const t = setup({ acceptResults: [fail, fail, fail, fail, fail, { status: 'accepted' }] });
    await t.run();
    expect(t.reports().map((r) => r.body)).toEqual([{ tradeofferid: '777', result: 'accepted' }]);
    expect(t.notifies).toEqual([['not_accepted', 'X'], ['accepted', 'X']]);
  });
});

describe('trade poller: find in Steam first', () => {
  const PENDING = { status: null, tradeofferid: null, auto_accept: true, appid: 730, market_hash_name: 'AK', assetid: '42' };
  const EXP = { appid: 730, market_hash_name: 'AK', assetid: '42' };
  const found = (id: string) => async () => ({ status: 'found', tradeofferid: id });

  test('backend without tradeofferid: found offer is accepted, remembered, reported, notified', async () => {
    for (const trade of [PENDING, { ...PENDING, status: 'waiting_buyer' }]) {
      const t = setup({ trade, find: found('900') });
      await t.poller.tick();
      expect(t.finds).toEqual([EXP]);
      expect(t.accepts).toEqual([['900', EXP]]);
      expect(t.store['our_trades']).toEqual(['900']);
      expect(t.store['trade_accept_done']).toEqual(['900']);
      expect(t.reports().length).toBe(1);
      expect(t.reports()[0]!.body).toEqual({ tradeofferid: '900', result: 'accepted' });
      expect(t.notifies).toEqual([['accepted', 'AK']]);
      expect(t.store['skin_orders']).toEqual([]);
    }
  });
  test('setting off: find still runs and the id is remembered, never accepted', async () => {
    const t = setup({ trade: PENDING, enabled: false, find: found('900') });
    await t.poller.tick();
    expect(t.finds.length).toBe(1);
    expect(t.store['our_trades']).toEqual(['900']);
    expect(t.accepts.length).toBe(0);
    expect(t.reports().length).toBe(0);
    expect(t.notifies).toEqual([]);
  });
  test('auto_accept false: id remembered, not accepted', async () => {
    const t = setup({ trade: { ...PENDING, auto_accept: false }, find: found('900') });
    await t.poller.tick();
    expect(t.finds.length).toBe(1);
    expect(t.store['our_trades']).toEqual(['900']);
    expect(t.accepts.length).toBe(0);
  });
  test('backend has a waiting_buyer id: find is not called, the backend id is accepted', async () => {
    const t = setup({ trade: { ...PENDING, status: 'waiting_buyer', tradeofferid: '777' }, find: found('900') });
    await t.poller.tick();
    expect(t.finds.length).toBe(0);
    expect(t.accepts).toEqual([['777', EXP]]);
    expect(t.reports()[0]!.body).toEqual({ tradeofferid: '777', result: 'accepted' });
    expect(t.store['our_trades']).toEqual(['777']);
  });
  test('backend path: numeric assetid is passed to accept as a string', async () => {
    const t = setup({ trade: { ...PENDING, status: 'waiting_buyer', tradeofferid: '777', assetid: 37503086969 } });
    await t.poller.tick();
    expect(t.accepts).toEqual([['777', { ...EXP, assetid: '37503086969' }]]);
  });
  test('old injector without trades_find: find is dropped after "unknown op", backend path still works', async () => {
    const U2 = 'bbbbbbbb-3333-4444';
    const t = setup({
      orders: [{ uid: UID, added_at: NOW - 1000 }, { uid: U2, added_at: NOW - 1000 }],
      listUids: [UID, U2],
      tradesByUid: { [UID]: PENDING, [U2]: { ...PENDING, status: 'waiting_buyer', tradeofferid: '777' } },
      find: async () => { throw new Error('unknown op: trades_find'); },
    });
    await t.poller.tick();
    await t.poller.tick();
    expect(t.finds.length).toBe(1);
    expect(t.warns.filter((w) => w.includes('unknown op')).length).toBe(1);
    expect(t.accepts).toEqual([['777', EXP]]);
    expect(t.reports().map((r) => r.body)).toEqual([{ tradeofferid: '777', result: 'accepted' }]);
  });
  test('none / ambiguous / failed / throws / malformed: nothing accepted until the backend has the id', async () => {
    const results: Array<() => Promise<any>> = [
      async () => ({ status: 'none' }),
      async () => ({ status: 'ambiguous' }),
      async () => ({ status: 'failed', reason: 'network' }),
      async () => { throw new Error('bridge down'); },
      async () => ({ status: 'found', tradeofferid: 'abc' }),
      async () => null,
    ];
    for (const find of results) {
      const t = setup({ trade: PENDING, find });
      await t.poller.tick();
      expect(t.finds.length).toBe(1);
      expect(t.accepts.length).toBe(0);
      expect(t.reports().length).toBe(0);
    }
  });
  test('find throwing is logged and does not break the tick', async () => {
    const t = setup({ trade: PENDING, find: async () => { throw new Error('bridge down'); } });
    await t.poller.tick();
    expect(t.warns.some((w) => w.includes('trades.find') && w.includes('bridge down'))).toBe(true);
    expect(t.warns.some((w) => w.includes('trade poll tick failed'))).toBe(false);
    expect(t.accepts.length).toBe(0);
    expect(t.store['skin_orders']).toEqual([{ uid: UID, added_at: NOW - 1000 }]);
  });
  test('not found and no backend id: nothing is accepted', async () => {
    for (const find of [async () => ({ status: 'none' }), async () => ({ status: 'ambiguous' }), async () => ({ status: 'failed', reason: 'busy' })]) {
      const t = setup({ trade: PENDING, find });
      await t.poller.tick();
      expect(t.accepts.length).toBe(0);
      expect(t.reports().length).toBe(0);
      expect(t.store['our_trades']).toBeUndefined();
    }
  });
  test('find absent: backend without tradeofferid accepts nothing', async () => {
    const t = setup({ trade: PENDING });
    await t.poller.tick();
    expect(t.accepts.length).toBe(0);
  });
  test('missing or invalid assetid: find is not called', async () => {
    for (const assetid of [undefined, null, '', 'abc', '1'.repeat(21), -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN]) {
      const t = setup({ trade: { ...PENDING, assetid }, find: found('900') });
      await t.poller.tick();
      expect(t.finds.length).toBe(0);
      expect(t.accepts.length).toBe(0);
    }
  });
  test('numeric assetid is passed to find as a string', async () => {
    const t = setup({ trade: { ...PENDING, assetid: 12345 }, find: found('900') });
    await t.poller.tick();
    expect(t.finds).toEqual([{ ...EXP, assetid: '12345' }]);
    expect(t.accepts).toEqual([['900', { ...EXP, assetid: '12345' }]]);
  });
  test('invalid appid or market_hash_name: find is not called', async () => {
    for (const extra of [{ appid: null }, { appid: 0 }, { appid: 1.5 }, { market_hash_name: '' }, { market_hash_name: null }]) {
      const t = setup({ trade: { ...PENDING, ...extra }, find: found('900') });
      await t.poller.tick();
      expect(t.finds.length).toBe(0);
    }
  });
  test('found id already in trade_accept_done is not accepted again', async () => {
    const t = setup({ trade: PENDING, find: found('900'), store: { trade_accept_done: ['900'] } });
    await t.poller.tick();
    expect(t.accepts.length).toBe(0);
    expect(t.reports().length).toBe(0);
    expect(t.store['skin_orders']).toEqual([]);
  });
  test('final status: find is not called', async () => {
    for (const status of ['error', 'completed', 'accepted_buyer_and_waiting_verification', 'checking_who_did_rollback']) {
      const t = setup({ trade: { ...PENDING, status }, find: found('900') });
      await t.poller.tick();
      expect(t.finds.length).toBe(0);
      expect(t.accepts.length).toBe(0);
    }
  });
  test('found offer is retried and given up on like the backend one', async () => {
    const t = setup({ trade: PENDING, find: found('900'), acceptResults: [{ status: 'failed', reason: 'network' }] });
    await t.run();
    expect(t.reports().length).toBe(1);
    expect(t.reports()[0]!.body).toMatchObject({ tradeofferid: '900', result: 'failed', reason: 'network' });
    expect(t.notifies).toEqual([['not_accepted', 'AK']]);
  });
});

describe('trade poller: event-driven poke', () => {
  function fakeTimers() {
    let nextId = 1;
    const cleared = { n: 0 };
    const active = new Map<number, () => void>();
    return {
      setTimeout: ((fn: () => void, _ms: number) => { const id = nextId++; active.set(id, fn); return id; }) as any,
      clearTimeout: ((id: number) => { if (active.delete(id)) cleared.n++; }) as any,
      active,
      get cleared() { return cleared.n; },
      delays: [] as number[],
      fire() { const fns = [...active.values()]; active.clear(); fns.forEach((f) => f()); },
    };
  }
  function mkPoller() {
    const timers = fakeTimers();
    const delays: number[] = [];
    let gate: Promise<void> | null = null;
    let failNext = false;
    let release: () => void = () => {};
    // Count ticks via config reads of skin_orders.
    let ticks = 0;
    const configs = {
      read: async (k: string) => {
        if (k === 'skin_orders') { ticks++; if (gate) await gate; if (failNext) { failNext = false; throw new Error('boom'); } return []; }
        return undefined;
      },
      write: async () => {},
    } as any;
    const log = { trace() {}, debug() {}, info() {}, warn() {}, error() {} } as any;
    const poller = createTradePoller({
      net: {} as any, trades: {} as any, configs, log, now: () => NOW, isEnabled: async () => true,
      setTimeout: ((fn: () => void, ms: number) => { delays.push(ms); return timers.setTimeout(fn, ms); }) as any,
      clearTimeout: timers.clearTimeout,
    });
    return {
      poller, timers, delays, ticks: () => ticks,
      failOnce() { failNext = true; },
      hold() { gate = new Promise<void>((r) => { release = r; }); },
      release() { gate = null; release(); },
    };
  }
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

  test('poke() with no running tick starts a tick', async () => {
    const m = mkPoller();
    m.poller.poke(); await flush();
    expect(m.ticks()).toBe(1);
  });
  test('poke() twice during a tick -> exactly one extra tick after it', async () => {
    const m = mkPoller();
    m.hold();
    m.poller.poke(); await flush();
    m.poller.poke(); m.poller.poke(); await flush();
    expect(m.ticks()).toBe(1);
    m.release(); await flush(); await flush();
    expect(m.ticks()).toBe(2);
  });
  test('onIncomingOffer() ticks now and once more after 5000 ms', async () => {
    const m = mkPoller();
    m.poller.onIncomingOffer(); await flush();
    expect(m.ticks()).toBe(1);
    expect(m.delays).toEqual([5000]);
    m.timers.fire(); await flush();
    expect(m.ticks()).toBe(2);
  });
  test('each event re-arms the single follow-up timer: fires 5000 ms after the latest event', async () => {
    const m = mkPoller();
    m.poller.onIncomingOffer(); await flush();
    expect(m.timers.active.size).toBe(1);
    m.poller.onIncomingOffer(); await flush(); // 4.9 s later in the scenario
    expect(m.timers.active.size).toBe(1);
    expect(m.delays).toEqual([5000, 5000]);
    expect(m.timers.cleared).toBe(1); // the first timer (at 5 s) was cancelled
    const before = m.ticks();
    m.timers.fire(); await flush(); await flush(); // only the 9.9 s timer remains
    expect(m.ticks()).toBe(before + 1);
  });
  test('three onIncomingOffer() calls keep a single pending timer', async () => {
    const m = mkPoller();
    m.poller.onIncomingOffer(); m.poller.onIncomingOffer(); m.poller.onIncomingOffer(); await flush();
    expect(m.timers.active.size).toBe(1);
    expect(m.delays).toEqual([5000, 5000, 5000]);
    expect(m.ticks()).toBe(2); // first tick + one coalesced re-run
    m.timers.fire(); await flush(); await flush();
    expect(m.ticks()).toBe(3);
    m.poller.onIncomingOffer(); await flush();
    expect(m.timers.active.size).toBe(1); // a new window opens after the old one fired
  });
  test('poke during a tick, then stop: the queued re-run does not start', async () => {
    const m = mkPoller();
    const stop = m.poller.start(1_000_000);
    await flush();
    m.hold();
    m.poller.poke(); await flush();
    m.poller.poke(); await flush();
    const before = m.ticks();
    stop();
    m.release(); await flush(); await flush();
    expect(m.ticks()).toBe(before);
  });
  test('onIncomingOffer/poke after stop: no tick, no timer', async () => {
    const m = mkPoller();
    const stop = m.poller.start(1_000_000);
    await flush();
    stop();
    const before = m.ticks();
    m.poller.onIncomingOffer(); m.poller.poke(); await flush();
    expect(m.ticks()).toBe(before);
    expect(m.timers.active.size).toBe(0);
    expect(m.delays).toEqual([]);
  });
  test('a failing tick clears running and the queued re-run still runs', async () => {
    const m = mkPoller();
    m.hold(); m.failOnce();
    m.poller.poke(); await flush();
    m.poller.poke(); await flush();
    m.release(); await flush(); await flush();
    expect(m.ticks()).toBe(2);
  });
  test('stop returned by start() clears the follow-up timer', async () => {
    const m = mkPoller();
    const stop = m.poller.start(1_000_000);
    m.poller.onIncomingOffer(); await flush();
    expect(m.timers.active.size).toBe(1);
    stop();
    expect(m.timers.active.size).toBe(0);
    m.timers.fire(); await flush();
    expect(m.ticks()).toBe(2); // start + onIncomingOffer only; no follow-up
  });
});

describe('subscribeIncomingOffer', () => {
  const log = () => { const w: string[] = []; return { w, log: { warn: (m: string) => { w.push(m); } } as any }; };
  test('subscribes and returns the unsubscribe', () => {
    let cb: (() => void) | null = null; let unsubbed = 0;
    const trades = { onIncomingOffer: (f: () => void) => { cb = f; return () => { unsubbed++; }; } };
    let fired = 0;
    const l = log();
    const un = subscribeIncomingOffer(trades, { onIncomingOffer: () => { fired++; } }, l.log);
    cb!();
    expect(fired).toBe(1);
    un!();
    expect(unsubbed).toBe(1);
  });
  test('absent API -> null, no error', () => {
    const l = log();
    expect(subscribeIncomingOffer({}, { onIncomingOffer() {} }, l.log)).toBeNull();
    expect(l.w).toEqual([]);
  });
  test('throwing subscribe -> warn, null', () => {
    const l = log();
    const trades = { onIncomingOffer: () => { throw new Error('x'); } };
    expect(subscribeIncomingOffer(trades, { onIncomingOffer() {} }, l.log)).toBeNull();
    expect(l.w.length).toBe(1);
  });
});
