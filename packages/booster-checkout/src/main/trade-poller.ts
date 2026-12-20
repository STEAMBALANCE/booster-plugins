import type { ConfigsApi, LogApi, NetApi, SbApi, TradesApi } from '@steambalance/booster-framework/api-types';
import { URLS } from '../urls';
import { buildOrdersUrl } from './urls-helper';
import { isValidUid } from './order-uids';
import { SKIN_ORDERS_KEY, pruneSkinOrders, sanitizeSkinOrders, type SkinOrder } from './skin-orders-store';

export const TRADE_ACCEPT_DONE_KEY = 'trade_accept_done';
export const TRADE_POLL_INTERVAL_MS = 20_000;
const DONE_MAX = 50;
const MAX_FAILURES = 3;

export interface TradePollerDeps {
  net: NetApi;
  trades: TradesApi;
  configs: ConfigsApi;
  log: LogApi;
  now: () => number;
  isEnabled: () => Promise<boolean>;
}

/** The poller runs only when the framework grants the `trades` capability. */
export function shouldStartTradePoller(sb: Pick<SbApi, 'trades'> | { trades?: unknown }): boolean {
  return !!(sb as { trades?: unknown }).trades;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function getJson(net: NetApi, url: string): Promise<unknown> {
  const r = await net.fetch(url, { method: 'GET' });
  if (!r.ok) throw new Error(`http_${r.status}`);
  return r.json();
}

export function createTradePoller(deps: TradePollerDeps): {
  tick(): Promise<void>;
  start(intervalMs?: number): () => void;
} {
  const { net, trades, configs, log, now, isEnabled } = deps;
  const failures = new Map<string, number>();
  let running = false;

  async function readDone(): Promise<string[]> {
    try {
      const raw = await configs.read(TRADE_ACCEPT_DONE_KEY);
      return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
    } catch { return []; }
  }

  async function markDone(id: string): Promise<void> {
    const done = (await readDone()).filter((x) => x !== id);
    done.push(id);
    try {
      await configs.write(TRADE_ACCEPT_DONE_KEY, done.slice(-DONE_MAX));
    } catch (e) {
      log.warn(`trade_accept_done write failed: ${errMsg(e)}`);
    }
  }

  async function report(uid: string, tradeofferid: string, result: string, reason?: string): Promise<void> {
    try {
      const body: Record<string, unknown> = { tradeofferid, result };
      if (reason) body['reason'] = reason.slice(0, 64);
      const r = await net.fetch(`${URLS.ordersApi}/${encodeURIComponent(uid)}/trade-result`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!r.ok) log.warn(`trade-result report failed: http_${r.status}`);
    } catch (e) {
      log.warn(`trade-result report failed: ${errMsg(e)}`);
    }
  }

  async function handleOrder(uid: string, orders: SkinOrder[]): Promise<SkinOrder[]> {
    let detail: unknown;
    try {
      detail = await getJson(net, `${URLS.ordersApi}/${encodeURIComponent(uid)}`);
    } catch (e) {
      log.warn(`order fetch failed: ${errMsg(e)}`);
      return orders;
    }
    const trade = (detail as { data?: { trade?: Record<string, unknown> } } | null)?.data?.trade;
    if (!trade || typeof trade !== 'object') return orders;

    if (trade['status'] === 'error') return orders.filter((o) => o.uid !== uid);

    const id = trade['tradeofferid'];
    if (trade['status'] !== 'waiting_buyer' || typeof id !== 'string' || !id || trade['auto_accept'] !== true) {
      return orders;
    }
    if ((await readDone()).includes(id)) return orders;

    const appid = trade['appid'];
    const hash = trade['market_hash_name'];
    if (typeof appid !== 'number' || !Number.isInteger(appid) || appid <= 0) return orders;
    if (typeof hash !== 'string' || hash.length === 0) return orders;
    const assetid = typeof trade['assetid'] === 'string' ? trade['assetid'] : '';

    let res;
    try {
      res = await trades.accept(id, { appid, market_hash_name: hash, assetid });
    } catch (e) {
      res = { status: 'failed' as const, reason: 'bridge_error' };
      log.warn(`trades.accept threw: ${errMsg(e)}`);
    }

    if (res.status === 'accepted' || res.status === 'skipped') {
      await markDone(id); // before the report: a failed report must not re-accept
      failures.delete(id);
      await report(uid, id, res.status, res.reason);
    } else {
      const n = (failures.get(id) ?? 0) + 1;
      failures.set(id, n);
      log.warn(`trade accept failed (${n}/${MAX_FAILURES}): ${res.reason ?? 'unknown'}`);
      if (n >= MAX_FAILURES) {
        await markDone(id);
        failures.delete(id);
        await report(uid, id, 'failed', res.reason);
      }
    }
    return orders;
  }

  async function tickInner(): Promise<void> {
    let orders: SkinOrder[];
    try {
      const raw = sanitizeSkinOrders(await configs.read(SKIN_ORDERS_KEY));
      orders = pruneSkinOrders(raw, now());
      if (orders.length !== raw.length) await configs.write(SKIN_ORDERS_KEY, orders);
    } catch (e) {
      log.warn(`skin_orders read failed: ${errMsg(e)}`);
      return;
    }
    if (orders.length === 0) return;
    if (!(await isEnabled())) return;

    let uids: string[];
    try {
      const body = await getJson(net, buildOrdersUrl(URLS.ordersApi, orders.map((o) => o.uid)));
      const data = (body as { data?: unknown } | null)?.data;
      uids = Array.isArray(data)
        ? data.map((x) => (x as { uid?: unknown } | null)?.uid).filter(isValidUid)
        : [];
    } catch (e) {
      log.warn(`orders fetch failed: ${errMsg(e)}`);
      return;
    }

    let current = orders;
    for (const uid of uids) current = await handleOrder(uid, current);
    if (current.length !== orders.length) {
      try { await configs.write(SKIN_ORDERS_KEY, current); }
      catch (e) { log.warn(`skin_orders write failed: ${errMsg(e)}`); }
    }
  }

  async function tick(): Promise<void> {
    if (running) return;
    running = true;
    try { await tickInner(); }
    catch (e) { log.warn(`trade poll tick failed: ${errMsg(e)}`); }
    finally { running = false; }
  }

  function start(intervalMs: number = TRADE_POLL_INTERVAL_MS): () => void {
    const h = setInterval(() => { void tick(); }, intervalMs);
    void tick();
    return () => clearInterval(h);
  }

  return { tick, start };
}
