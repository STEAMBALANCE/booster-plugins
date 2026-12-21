import type { ConfigsApi, SbApi } from '@steambalance/booster-framework/api-types';
import { readOurTrades } from './our-trades';
import { TRADE_ACCEPT_DONE_KEY } from './trade-poller';

// booster-skins (steamcommunity.com) asks which trade offers are ours.
export const OUR_TRADES_REQUEST_TOPIC = 'booster-skins.our-trades.request';
export const OUR_TRADES_RESULT_TOPIC = 'booster-checkout.our-trades.result';
const TRADE_ID_RE = /^\d{1,20}$/;

async function readAcceptDone(configs: ConfigsApi): Promise<string[]> {
  try {
    const raw = await configs.read(TRADE_ACCEPT_DONE_KEY);
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && TRADE_ID_RE.test(x)) : [];
  } catch { return []; }
}

/** Answers with the deduped union of our_trades and trade_accept_done. */
export function installOurTradesResponder(sb: Pick<SbApi, 'bus'>, configs: ConfigsApi): () => void {
  return sb.bus.subscribe(OUR_TRADES_REQUEST_TOPIC, (data) => {
    const d = data as { reqId?: unknown } | null;
    if (!d || typeof d.reqId !== 'string') return;
    const reqId = d.reqId;
    void Promise.all([readOurTrades(configs), readAcceptDone(configs)]).then(([ours, done]) => {
      sb.bus.publish(OUR_TRADES_RESULT_TOPIC, { reqId, ids: [...new Set([...ours, ...done])] });
    });
  });
}
