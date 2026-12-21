// Which of the user's trade offers are SteamBalance orders: asks
// booster-checkout (Main) over the bus. An old checkout does not answer, which
// is simply a timeout → empty set (nothing gets marked).
import type { BusApi } from '@steambalance/booster-framework/api-types';

export const OUR_TRADES_REQUEST_TOPIC = 'booster-skins.our-trades.request';
/** Foreign topic: listed in plugin-meta `subscribeTopics`. */
export const OUR_TRADES_RESULT_TOPIC = 'booster-checkout.our-trades.result';

const TRADE_ID_RE = /^\d{1,20}$/;
const DEFAULT_TIMEOUT_MS = 5000;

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
