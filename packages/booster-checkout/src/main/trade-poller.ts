import type { ConfigsApi, LogApi, NetApi, SbApi, TradesApi } from '@steambalance/booster-framework/api-types';
import { URLS } from '../urls';
import { buildOrdersUrl } from './urls-helper';
import { rememberOurTrade } from './our-trades';
import { isValidUid } from './order-uids';
import { SKIN_ORDERS_KEY, pruneSkinOrders, sanitizeSkinOrders, type SkinOrder } from './skin-orders-store';

export const TRADE_ACCEPT_DONE_KEY = 'trade_accept_done';
export const TRADE_POLL_INTERVAL_MS = 20_000;
const DONE_MAX = 50;
/** An offer waits about 10 minutes for the user: a failing accept is tried
 *  again for that long, after 10, 20, 40 and then every 60 s. */
const GIVE_UP_AFTER_MS = 10 * 60_000;
const RETRY_FIRST_MS = 10_000;
const RETRY_MAX_MS = 60_000;
/** The user is told at this failure, while there is time to accept by hand. */
const NOTIFY_AT_FAILURE = 3;
/** SalesPanel trade statuses after which the order needs no more polling. */
const FINAL_TRADE_STATUSES: ReadonlySet<unknown> = new Set([
  'error',
  'completed',
  'accepted_buyer_and_waiting_verification',
  'checking_who_did_rollback',
]);
/** The offer is already in the user's inventory: after an attempt of ours whose
 *  answer was lost that attempt did it, else the user did it by hand. */
const ALREADY_ACCEPTED = 'already_accepted';
/** Skips Steam can return transiently (offer not visible yet, a flaky empty
 *  GetTradeOffer response): retried like a failure, without telling the user. Every
 *  other skip is a verification verdict and is final on first occurrence. */
const TRANSIENT_SKIPS: ReadonlySet<unknown> = new Set(['not_found', 'not_active']);
const KNOWN_STATUSES: ReadonlySet<unknown> = new Set(['accepted', 'skipped', 'failed']);
const DIGITS_RE = /^\d{1,20}$/;

export type TradeNotifyKind = 'accepted' | 'needs_confirmation' | 'not_accepted';

/** Contract of `sb.trades.find` (booster-framework TradesApi.find), typed
 *  locally: the framework copy this package builds against may predate it. */
export interface TradeFindExpected { appid: number; market_hash_name: string; assetid: string }
export type TradeFindResult =
  | { status: 'found'; tradeofferid: string }
  | { status: 'none' }
  | { status: 'ambiguous' }
  | { status: 'failed'; reason: string };

export interface TradePollerDeps {
  net: NetApi;
  trades: TradesApi;
  configs: ConfigsApi;
  log: LogApi;
  now: () => number;
  isEnabled: () => Promise<boolean>;
  /** Optional (absent on an old framework): balloon with the trade result. */
  notify?: (kind: TradeNotifyKind, item: string) => Promise<void>;
  /** Optional (absent on an old framework/injector): finds the SalesPanel
   *  offer among the incoming Steam offers before the backend knows its id. */
  find?: (expected: TradeFindExpected) => Promise<TradeFindResult>;
  /** Optional timer injection (tests); default to the globals. */
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

/** Delay of the follow-up tick after an incoming-offer event: Steam may list
 *  the offer a moment after it announces it. */
export const INCOMING_OFFER_FOLLOWUP_MS = 5000;

/** Subscribes the poller to `sb.trades.onIncomingOffer` when the framework
 *  has it (absent on an old one -> null). A throwing subscribe never breaks
 *  install: it is logged and null is returned. */
export function subscribeIncomingOffer(
  trades: { onIncomingOffer?: unknown },
  poller: { onIncomingOffer(): void },
  log: Pick<LogApi, 'warn'>,
): (() => void) | null {
  if (typeof trades.onIncomingOffer !== 'function') return null;
  try {
    const un = (trades.onIncomingOffer as (cb: () => void) => unknown).call(trades, () => poller.onIncomingOffer());
    return typeof un === 'function' ? (un as () => void) : null;
  } catch (e) {
    log.warn(`trades.onIncomingOffer subscribe failed: ${errMsg(e)}`);
    return null;
  }
}

/** The poller runs only when the framework grants the `trades` capability. */
export function shouldStartTradePoller(sb: Pick<SbApi, 'trades'> | { trades?: unknown }): boolean {
  return !!(sb as { trades?: unknown }).trades;
}

/** assetid from the order detail: a 1–20 digit string or a non-negative safe
 *  integer; anything else → null (no Steam lookup). */
function findAssetid(v: unknown): string | null {
  if (typeof v === 'string') return DIGITS_RE.test(v) ? v : null;
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return String(v);
  return null;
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
  poke(): void;
  onIncomingOffer(): void;
} {
  const { net, trades, configs, log, now, isEnabled, notify, find } = deps;
  /** Offer id → its failed attempts so far; no new one before `nextAt`. */
  const failures = new Map<string, { n: number; since: number; nextAt: number; notified: boolean }>();
  let running = false;
  /** A poke arrived during a tick: run exactly one more after it. */
  let pokePending = false;
  let followUp: unknown = null;
  /** Set by the stop function from start(); poke/onIncomingOffer/re-run are no-ops. */
  let stopped = false;
  const setT = deps.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearT = deps.clearTimeout ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  /** Set once `find` rejects with "unknown op" (older injector). */
  let findUnsupported = false;
  // Second guard besides the persisted list: ids handled in this session,
  // so a failed config read/write can never lead to a repeat accept.
  const doneMem = new Set<string>();
  /** Offers whose accept got no answer: Steam may have completed them. */
  const unanswered = new Set<string>();
  /** Order uid → the stored id that lists it. An order paid in the confirmation
   *  window has a uid of its own; `skin_orders` holds the window's id. */
  const storedIdOf = new Map<string, string>();

  /** null = the list could not be read: callers must fail closed. */
  async function readDone(): Promise<string[] | null> {
    try {
      const raw = await configs.read(TRADE_ACCEPT_DONE_KEY);
      return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
    } catch { return null; }
  }

  async function markDone(id: string): Promise<void> {
    doneMem.add(id);
    const cur = await readDone();
    if (cur === null) {
      log.warn('trade_accept_done read failed; not overwriting the list');
      return;
    }
    const done = cur.filter((x) => x !== id);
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

  /** Re-read skin_orders right before writing and apply only this tick's
   *  removals + TTL prune, so an order added meanwhile is never lost. */
  async function applyRemovals(removed: ReadonlySet<string>): Promise<void> {
    try {
      const fresh = sanitizeSkinOrders(await configs.read(SKIN_ORDERS_KEY));
      const next = pruneSkinOrders(fresh, now()).filter((o) => !removed.has(o.uid));
      if (next.length !== fresh.length) await configs.write(SKIN_ORDERS_KEY, next);
    } catch (e) {
      log.warn(`skin_orders write failed: ${errMsg(e)}`);
    }
  }

  /** Fire-and-forget: a missing or failing notify never affects the poller. */
  function notifyResult(kind: TradeNotifyKind, item: string): void {
    if (!notify) return;
    try {
      void Promise.resolve(notify(kind, item)).catch((e) => log.warn(`trades.notify failed: ${errMsg(e)}`));
    } catch (e) {
      log.warn(`trades.notify failed: ${errMsg(e)}`);
    }
  }

  /** Returns true when the order should be removed from skin_orders. */
  async function handleOrder(uid: string): Promise<boolean> {
    let detail: unknown;
    try {
      detail = await getJson(net, `${URLS.ordersApi}/${encodeURIComponent(uid)}`);
    } catch (e) {
      log.warn(`order fetch failed: ${errMsg(e)}`);
      return false;
    }
    const trade = (detail as { data?: { trade?: Record<string, unknown> } } | null)?.data?.trade;
    if (!trade || typeof trade !== 'object') return false;

    const id = trade['tradeofferid'];
    if (typeof id === 'string' && id) await rememberOurTrade(configs, id, log);

    if (FINAL_TRADE_STATUSES.has(trade['status'])) return true;

    // The backend id wins once SalesPanel has reported it.
    if (trade['status'] === 'waiting_buyer' && typeof id === 'string' && id) {
      return settleOffer(uid, id, trade, findAssetid(trade['assetid']) ?? '');
    }

    // Until then look in Steam: the offer is usually in the incoming list
    // minutes before the backend learns its id from SalesPanel.
    const found = await findOffer(trade);
    if (!found) return false;
    await rememberOurTrade(configs, found.id, log);
    return settleOffer(uid, found.id, trade, found.assetid);
  }

  /** The offer id `find` located in Steam, or null (lookup not possible,
   *  none/ambiguous/failed, threw, `find` absent or unsupported by the
   *  injector) → wait for the backend id. */
  async function findOffer(trade: Record<string, unknown>): Promise<{ id: string; assetid: string } | null> {
    if (!find || findUnsupported) return null;
    const appid = trade['appid'];
    const hash = trade['market_hash_name'];
    const assetid = findAssetid(trade['assetid']);
    if (typeof appid !== 'number' || !Number.isInteger(appid) || appid <= 0) return null;
    if (typeof hash !== 'string' || hash.length === 0 || assetid === null) return null;
    let r: unknown;
    try {
      r = await find({ appid, market_hash_name: hash, assetid });
    } catch (e) {
      const msg = errMsg(e);
      if (msg.includes('unknown op')) {
        // An older injector without trades_find: it will never succeed here.
        findUnsupported = true;
        log.warn(`trades.find unsupported by the injector (${msg}); using the backend offer id only`);
      } else {
        log.warn(`trades.find threw: ${msg}`);
      }
      return null;
    }
    const res = (r && typeof r === 'object' ? r : {}) as { status?: unknown; tradeofferid?: unknown };
    if (res.status !== 'found' || typeof res.tradeofferid !== 'string' || !DIGITS_RE.test(res.tradeofferid)) return null;
    return { id: res.tradeofferid, assetid };
  }

  /** Accepts offer `id` of order `uid` (when allowed) and handles the result.
   *  Shared by the Steam-found and the backend id. Returns true when the order
   *  should be removed from skin_orders. */
  async function settleOffer(uid: string, id: string, trade: Record<string, unknown>, assetid: string): Promise<boolean> {
    if (trade['auto_accept'] !== true) return false;
    if (doneMem.has(id)) return true;
    const done = await readDone();
    if (done === null) { log.warn('trade_accept_done read failed; skipping order'); return false; }
    if (done.includes(id)) { doneMem.add(id); return true; }
    const prev = failures.get(id);
    if (prev && now() < prev.nextAt) return false;

    const appid = trade['appid'];
    const hash = trade['market_hash_name'];
    if (typeof appid !== 'number' || !Number.isInteger(appid) || appid <= 0) return false;
    if (typeof hash !== 'string' || hash.length === 0) return false;

    // The setting may be switched off while earlier orders of this tick were
    // being accepted (each accept can take seconds): re-check right before.
    if (!(await isEnabled())) return false;
    if (stopped) return false; // a newer instance is polling now

    let raw: unknown;
    try {
      raw = await trades.accept(id, { appid, market_hash_name: hash, assetid });
    } catch (e) {
      raw = { status: 'failed', reason: 'bridge_error' };
      log.warn(`trades.accept threw: ${errMsg(e)}`);
    }
    const r = (raw && typeof raw === 'object' ? raw : {}) as { status?: unknown; reason?: unknown; needs_confirmation?: unknown };
    let reason = typeof r.reason === 'string' ? r.reason : undefined;
    let status = KNOWN_STATUSES.has(r.status) ? (r.status as string) : null;
    if (status === null || reason === 'network' || reason === 'bridge_error') unanswered.add(id);
    if (status === 'skipped' && reason === ALREADY_ACCEPTED && unanswered.has(id)) {
      status = 'accepted';
      reason = undefined;
    }

    if (status === 'accepted' || (status === 'skipped' && !TRANSIENT_SKIPS.has(reason))) {
      await markDone(id); // before the report: a failed report must not re-accept
      failures.delete(id);
      unanswered.delete(id);
      const outReason = status === 'accepted' ? (r.needs_confirmation === true ? 'needs_confirmation' : undefined) : reason;
      await report(uid, id, status, outReason);
      if (status === 'accepted') notifyResult(r.needs_confirmation === true ? 'needs_confirmation' : 'accepted', hash);
      else if (reason !== ALREADY_ACCEPTED) notifyResult('not_accepted', hash);
      return true;
    }
    // failed, a transient skip, or a malformed result: try again later.
    const failReason = status === null ? 'bad_result' : reason;
    const t = now();
    const since = prev?.since ?? t;
    const n = (prev?.n ?? 0) + 1;
    let notified = prev?.notified ?? false;
    log.warn(`trade accept failed (attempt ${n}): ${failReason ?? 'unknown'}`);
    if (n >= NOTIFY_AT_FAILURE && !notified && !TRANSIENT_SKIPS.has(failReason)) {
      notified = true;
      notifyResult('not_accepted', hash);
    }
    if (t - since >= GIVE_UP_AFTER_MS) {
      await markDone(id);
      failures.delete(id);
      unanswered.delete(id);
      await report(uid, id, 'failed', failReason);
      return true;
    }
    const nextAt = t + Math.min(RETRY_FIRST_MS * 2 ** (n - 1), RETRY_MAX_MS);
    failures.set(id, { n, since, nextAt, notified });
    return false;
  }

  /** Uids of the orders the backend lists for `ids`, newest first. */
  async function fetchOrderUids(ids: readonly string[]): Promise<string[]> {
    const body = await getJson(net, buildOrdersUrl(URLS.ordersApi, ids));
    const data = (body as { data?: unknown } | null)?.data;
    return Array.isArray(data)
      ? data.map((x) => (x as { uid?: unknown } | null)?.uid).filter(isValidUid)
      : [];
  }

  /** Fills `storedIdOf` for listed orders that are not stored themselves: asks
   *  for each stored id that listed nothing under its own uid. Once per order. */
  async function matchWindowOrders(stored: readonly string[], uids: readonly string[]): Promise<void> {
    const isUnmatched = (uid: string): boolean => !stored.includes(uid) && !storedIdOf.has(uid);
    for (const id of stored) {
      if (!uids.some(isUnmatched)) return;
      if (uids.includes(id)) continue;
      try {
        for (const uid of await fetchOrderUids([id])) storedIdOf.set(uid, id);
      } catch (e) {
        log.warn(`window orders fetch failed: ${errMsg(e)}`);
      }
    }
  }

  async function tickInner(): Promise<void> {
    let orders: SkinOrder[];
    try {
      const raw = sanitizeSkinOrders(await configs.read(SKIN_ORDERS_KEY));
      orders = pruneSkinOrders(raw, now());
      if (orders.length !== raw.length) await applyRemovals(new Set());
    } catch (e) {
      log.warn(`skin_orders read failed: ${errMsg(e)}`);
      return;
    }
    if (orders.length === 0) return;
    const stored = orders.map((o) => o.uid);
    let uids: string[];
    try {
      uids = await fetchOrderUids(stored);
    } catch (e) {
      log.warn(`orders fetch failed: ${errMsg(e)}`);
      return;
    }

    await matchWindowOrders(stored, uids);

    const removed = new Set<string>();
    const decided = new Set<string>();
    for (const uid of uids) {
      if (stopped) return;
      const settled = await handleOrder(uid);
      // One window can hold several orders (a payment tried again): the newest
      // one, listed first, says whether there is anything left to wait for.
      const id = storedIdOf.get(uid) ?? uid;
      if (decided.has(id)) continue;
      decided.add(id);
      if (settled) removed.add(id);
    }
    if (removed.size > 0) await applyRemovals(removed);
  }

  async function tick(): Promise<void> {
    if (running) return;
    running = true;
    try { await tickInner(); }
    catch (e) { log.warn(`trade poll tick failed: ${errMsg(e)}`); }
    finally {
      running = false;
      if (pokePending) { pokePending = false; if (!stopped) void tick(); }
    }
  }

  /** Tick now, or once right after the running tick (never in parallel). */
  function poke(): void {
    if (stopped) return;
    if (running) { pokePending = true; return; }
    void tick();
  }

  /** Steam reported a new incoming offer: poke now and once more 5 s after the
   *  latest event (single timer, re-armed on each event). */
  function onIncomingOffer(): void {
    if (stopped) return;
    poke();
    if (followUp !== null) clearT(followUp);
    followUp = setT(() => { followUp = null; poke(); }, INCOMING_OFFER_FOLLOWUP_MS);
  }

  function start(intervalMs: number = TRADE_POLL_INTERVAL_MS): () => void {
    stopped = false;
    const h = setInterval(() => { void tick(); }, intervalMs);
    void tick();
    return () => {
      stopped = true;
      pokePending = false;
      clearInterval(h);
      if (followUp !== null) { clearT(followUp); followUp = null; }
    };
  }

  return { tick, start, poke, onIncomingOffer };
}
