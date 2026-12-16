import type { SbApi } from '@steambalance/booster-framework/api-types';

// External «open top-up popup» request: steambalance.cc → window.SteamBooster.openTopup
// → native host.openTopup → framework _sec.topupOpen delegate → this topic.
// Own-prefix topics (framework publishes on checkout's behalf, like
// booster-checkout.keys.external-purchase).
export const EXTERNAL_TOPUP_TOPIC = 'booster-checkout.topup.external-open';
export const EXTERNAL_TOPUP_RESULT_TOPIC = 'booster-checkout.topup.external-open-result';

/** Parse the requested prefill amount. `null` = open without prefill;
 *  `undefined` = invalid (reply bad-args). Floors like topup-requested does. */
export function parseExternalAmount(raw: unknown): number | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  const amount = Math.floor(raw);
  return amount > 0 ? amount : undefined;
}

/** Subscribe to external top-up requests. `open` either shows the popup now or
 *  buffers until it is ready (install.ts owns that gate); either way the request
 *  is accepted, so the reply is ok:true. Returns unsubscribe. */
export function installExternalTopup(
  sb: Pick<SbApi, 'bus'>,
  open: (amount: number | null) => void,
): () => void {
  return sb.bus.subscribe(EXTERNAL_TOPUP_TOPIC, (data) => {
    const d = data as { reqId?: unknown; amount?: unknown } | null;
    if (!d || typeof d.reqId !== 'string') return;
    const reqId = d.reqId;
    const amount = parseExternalAmount(d.amount);
    if (amount === undefined) {
      sb.bus.publish(EXTERNAL_TOPUP_RESULT_TOPIC, { reqId, ok: false, error: 'bad-args' });
      return;
    }
    open(amount);
    sb.bus.publish(EXTERNAL_TOPUP_RESULT_TOPIC, { reqId, ok: true });
  });
}
