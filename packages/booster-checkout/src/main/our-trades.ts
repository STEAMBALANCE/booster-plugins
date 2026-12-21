import type { ConfigsApi, LogApi } from '@steambalance/booster-framework/api-types';

export const OUR_TRADES_KEY = 'our_trades';
const OUR_TRADES_MAX = 100;
const TRADE_ID_RE = /^\d{1,20}$/;

function sanitize(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const x of raw) {
    if (typeof x === 'string' && TRADE_ID_RE.test(x) && !out.includes(x)) out.push(x);
  }
  return out.slice(-OUR_TRADES_MAX);
}

/** tradeofferids of the user's own SalesPanel orders; absent/garbage → []. */
export async function readOurTrades(configs: ConfigsApi): Promise<string[]> {
  try { return sanitize(await configs.read(OUR_TRADES_KEY)); } catch { return []; }
}

/** Adds an id (no duplicates, last 100 kept). Never throws. */
export async function rememberOurTrade(configs: ConfigsApi, id: string, log?: LogApi): Promise<void> {
  if (!TRADE_ID_RE.test(id)) return;
  try {
    const cur = sanitize(await configs.read(OUR_TRADES_KEY));
    if (cur.includes(id)) return;
    await configs.write(OUR_TRADES_KEY, [...cur, id].slice(-OUR_TRADES_MAX));
  } catch (e) {
    const msg = `our_trades write failed: ${e instanceof Error ? e.message : String(e)}`;
    if (log) log.warn(msg); else console.warn(`[booster-checkout] ${msg}`);
  }
}
