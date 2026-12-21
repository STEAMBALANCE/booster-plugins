import type { ConfigsApi, SbApi } from '@steambalance/booster-framework/api-types';

// «Автопринятие трейда» setting store + bus handler. The framework delegate
// (_sec.tradeAutoAccept, used by window.SteamBooster.get/setTradeAutoAccept)
// publishes a request on the own-prefix topic below and waits for the result.
export const TRADE_AUTO_ACCEPT_KEY = 'trade_auto_accept';
export const TRADE_AUTO_ACCEPT_TOPIC = 'booster-checkout.trade-auto-accept.request';
export const TRADE_AUTO_ACCEPT_RESULT_TOPIC = 'booster-checkout.trade-auto-accept.result';

/** Absent / malformed config = disabled. Read on every poller tick (not cached). */
export async function readTradeAutoAccept(configs: ConfigsApi): Promise<boolean> {
  try {
    const raw = await configs.read(TRADE_AUTO_ACCEPT_KEY);
    return !!raw && typeof raw === 'object' && (raw as { enabled?: unknown }).enabled === true;
  } catch {
    return false;
  }
}

/** Re-read the stored value (the native tray writes it behind the plugin) and hand it to `apply`. */
export async function refreshTradeAutoAccept(
  configs: ConfigsApi,
  apply: (enabled: boolean) => void,
): Promise<void> {
  apply(await readTradeAutoAccept(configs));
}

export async function writeTradeAutoAccept(
  configs: ConfigsApi,
  enabled: boolean,
  now: () => Date,
): Promise<void> {
  await configs.write(TRADE_AUTO_ACCEPT_KEY, { enabled, changed_at: now().toISOString() });
}

/** Answer delegate get/set requests. `onChange` fires after a successful set. */
export function installTradeAutoAccept(
  sb: Pick<SbApi, 'bus'>,
  configs: ConfigsApi,
  onChange: (enabled: boolean) => void,
): () => void {
  return sb.bus.subscribe(TRADE_AUTO_ACCEPT_TOPIC, (data) => {
    const d = data as { reqId?: unknown; op?: unknown; enabled?: unknown } | null;
    if (!d || typeof d.reqId !== 'string') return;
    const reqId = d.reqId;
    const reply = (r: Record<string, unknown>) =>
      sb.bus.publish(TRADE_AUTO_ACCEPT_RESULT_TOPIC, { reqId, ...r });

    if (d.op === 'get') {
      void readTradeAutoAccept(configs).then((enabled) => reply({ ok: true, enabled }));
    } else if (d.op === 'set' && typeof d.enabled === 'boolean') {
      const enabled = d.enabled;
      writeTradeAutoAccept(configs, enabled, () => new Date()).then(
        () => {
          reply({ ok: true, enabled });
          try { onChange(enabled); } catch { /* UI sync must not fail the request */ }
        },
        () => reply({ ok: false, error: 'failed' }),
      );
    } else {
      reply({ ok: false, error: 'bad-args' });
    }
  });
}
