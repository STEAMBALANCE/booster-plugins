// Which of the user's trade offers are SteamBalance orders: asks
// booster-checkout (Main) over the bus. An old checkout does not answer, which
// is simply a timeout → empty set (nothing gets marked).
import type { BusApi } from '@steambalance/booster-framework/api-types';

export const OUR_TRADES_REQUEST_TOPIC = 'booster-skins.our-trades.request';
/** Foreign topic: listed in plugin-meta `subscribeTopics`. */
export const OUR_TRADES_RESULT_TOPIC = 'booster-checkout.our-trades.result';

const TRADE_ID_RE = /^\d{1,20}$/;
const DEFAULT_TIMEOUT_MS = 5000;

/** When a page asks (ms after it opens). More than once: the bus keeps nothing,
 *  so an ask is lost while checkout is still starting, and checkout may learn
 *  a new offer's id only after the user has opened it. */
const ASK_AT_MS: readonly number[] = [0, 1000, 3000, 10_000, 30_000, 60_000];

/** Calls `onIds` with every non-empty answer; returns the stop function. */
export function watchOurTrades(
  bus: BusApi,
  onIds: (ids: ReadonlySet<string>) => void,
  opts: { signal: AbortSignal; timeoutMs?: number; askAtMs?: readonly number[] },
): () => void {
  const { signal } = opts;
  let stopped = false;
  const ask = (): void => {
    void requestOurTrades(bus, opts.timeoutMs, signal).then((ids) => {
      if (!stopped && !signal.aborted && ids.size > 0) onIds(ids);
    });
  };
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const stop = (): void => {
    stopped = true;
    for (const timer of timers) clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  };
  if (signal.aborted) return stop;
  signal.addEventListener('abort', stop, { once: true });
  for (const at of opts.askAtMs ?? ASK_AT_MS) {
    if (at === 0) ask();
    else timers.push(setTimeout(ask, at));
  }
  return stop;
}

export function requestOurTrades(
  bus: BusApi,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<Set<string>> {
  if (signal?.aborted) return Promise.resolve(new Set());
  const reqId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return new Promise<Set<string>>((resolve) => {
    let unsubscribe: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let done = false;
    const onAbort = (): void => { finish(new Set()); };
    const finish = (ids: Set<string>): void => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      unsubscribe?.();
      resolve(ids);
    };
    try {
      signal?.addEventListener('abort', onAbort, { once: true });
      unsubscribe = bus.subscribe(OUR_TRADES_RESULT_TOPIC, (data) => {
        if (typeof data !== 'object' || data === null) return;
        const msg = data as Record<string, unknown>;
        if (msg['reqId'] !== reqId) return;
        const ids = new Set<string>();
        if (Array.isArray(msg['ids'])) {
          for (const id of msg['ids']) if (typeof id === 'string' && TRADE_ID_RE.test(id)) ids.add(id);
        }
        finish(ids);
      });
      timer = setTimeout(() => { finish(new Set()); }, timeoutMs);
      bus.publish(OUR_TRADES_REQUEST_TOPIC, { reqId });
    } catch {
      finish(new Set());
    }
  });
}
