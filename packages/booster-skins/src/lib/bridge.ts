// Web→Main bridge for the skins buy flow.
//
// `sb.ui.openExternalWindow` and `sb.steam` are BroadcastChannel/relay based and
// therefore unreachable from a steamcommunity.com page (the relay lives in
// SharedJSContext on steamloopback.host). The Web page consequently never calls
// `sb.ui`; it publishes a request on its own `booster-skins.*` bus topics and the
// Main companion in ../main/install.ts does the privileged work.
//
// Every request is fire-once: one publish, one ack, no retry. A missing ack is a
// timeout that resolves `false` / `null` — the buy flow must never open a second
// payment window on its own, because the user could pay twice.
//
// The two waiters have separate deadlines: `openPayment` keeps the framework's
// 5000 ms `openExternalWindow` budget, `whoami` is bounded at 1500 ms (design
// §6.4) because it is only a fallback for a missing `window.UserConfig`.

import type { BusApi } from '@steambalance/booster-framework/api-types';
import { toInspectItem, type InspectItem } from './inspect';

/** Own-prefix wire topics. No foreign `subscribeTopics` entry is needed. */
export const TOPICS = {
  /** Web → Main: `{ reqId, url }`. */
  paymentOpen: 'booster-skins.payment.open',
  /** Main → Web: `{ reqId, ok, error? }`. */
  paymentResult: 'booster-skins.payment.open.result',
  /** Web → Main: `{}` — always opens the fixed TRADE_PRIVACY_URL. */
  tradeSettings: 'booster-skins.trade-settings.open',
  /** Web → Main: `{ item }` — defindex/paintindex/paintseed/paintwear from
   *  ./inspect.ts; Main re-validates them and opens the 3D viewer. */
  inspect3dOpen: 'booster-skins.inspect3d.open',
  /** Web → Main: `{ reqId }`. */
  whoamiRequest: 'booster-skins.whoami.request',
  /** Main → Web: `{ reqId, steamId }`. */
  whoamiResponse: 'booster-skins.whoami.response',
  /** Web → booster-checkout: `{ uid }` of a placed order, for "My orders".
   *  Checkout lists this topic in its own `subscribeTopics`. */
  orderCreated: 'booster-skins.order.created',
} as const;

export interface SkinsBridge {
  /** Ask the Main companion to open (or reuse) the payment window. */
  openPayment(url: string): Promise<boolean>;
  /** Ask the Main companion to open the fixed Steam trade-settings page. */
  openTradeSettings(): void;
  /** Ask the Main companion to open the 3D viewer for a CS2 item.
   *  Fire-and-forget: a lost request only means no window opens. */
  openInspect3d(item: InspectItem): void;
  /** Report a placed order's uid so booster-checkout lists it in "My orders".
   *  Fire-and-forget; an empty uid is dropped, checkout re-validates the rest. */
  reportOrder(uid: string): void;
  /** Current SteamID64 as seen by the Main context, or null. */
  whoami(): Promise<string | null>;
  /** Drop both subscriptions and settle every pending request. */
  dispose(): void;
}

export interface SkinsBridgeOptions {
  /** Ack deadline for `openPayment` only. Default 5000 ms — the framework itself
   *  budgets 5000 ms for the `openExternalWindow` relay reply, so a shorter
   *  deadline here would report "window failed" while the window may still open. */
  timeoutMs?: number;
  /** Deadline for `whoami()`. Default 1500 ms (design §6.4). Deliberately
   *  independent of `timeoutMs`: the Main reply is synchronous, so this only
   *  bounds the wait when no companion is listening. */
  whoamiTimeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_WHOAMI_TIMEOUT_MS = 1500;
const MAX_URL_LENGTH = 2048;
/** Printable ASCII only — mirrors the framework's own openExternalWindow gate. */
const NON_ASCII_RE = /[^\x20-\x7E]/;

type Timer = ReturnType<typeof setTimeout>;

type Pending =
  | { kind: 'payment'; resolve: (ok: boolean) => void; timer: Timer }
  | { kind: 'whoami'; resolve: (steamId: string | null) => void; timer: Timer };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Same rules the framework enforces on `openExternalWindow` / `setUrl`
 * (https only, no userinfo, no explicit port, printable ASCII, ≤2048), so a URL
 * this accepts can never be rejected — or worse, half-applied — on the Main side.
 */
export function isSafeExternalUrl(url: string): boolean {
  if (typeof url !== 'string' || url.length === 0) return false;
  if (url.length > MAX_URL_LENGTH) return false;
  if (!/^https:\/\//.test(url)) return false;
  if (NON_ASCII_RE.test(url)) return false;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port) return false;
  return true;
}

export function createSkinsBridge(bus: BusApi, opts?: SkinsBridgeOptions): SkinsBridge {
  const paymentTimeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const whoamiTimeoutMs = opts?.whoamiTimeoutMs ?? DEFAULT_WHOAMI_TIMEOUT_MS;
  const pending = new Map<string, Pending>();
  let seq = 0;

  function nextReqId(): string {
    seq += 1;
    const random = Math.random().toString(36).slice(2, 10);
    return `${Date.now().toString(36)}-${seq.toString(36)}-${random}`;
  }

  function settlePayment(reqId: string, ok: boolean): void {
    const entry = pending.get(reqId);
    if (!entry || entry.kind !== 'payment') return;
    pending.delete(reqId);
    clearTimeout(entry.timer);
    entry.resolve(ok);
  }

  function settleWhoami(reqId: string, steamId: unknown): void {
    const entry = pending.get(reqId);
    if (!entry || entry.kind !== 'whoami') return;
    pending.delete(reqId);
    clearTimeout(entry.timer);
    entry.resolve(typeof steamId === 'string' && steamId.length > 0 ? steamId : null);
  }

  function onPaymentResult(data: unknown): void {
    if (!isRecord(data)) return;
    const reqId = data['reqId'];
    if (typeof reqId !== 'string') return;
    // Only an explicit `ok: true` counts as an opened window.
    settlePayment(reqId, data['ok'] === true);
  }

  function onWhoamiResponse(data: unknown): void {
    if (!isRecord(data)) return;
    const reqId = data['reqId'];
    if (typeof reqId !== 'string') return;
    settleWhoami(reqId, data['steamId']);
  }

  const unsubscribers = [
    bus.subscribe(TOPICS.paymentResult, onPaymentResult),
    bus.subscribe(TOPICS.whoamiResponse, onWhoamiResponse),
  ];

  return {
    openPayment(url: string): Promise<boolean> {
      if (!isSafeExternalUrl(url)) return Promise.resolve(false);

      const reqId = nextReqId();
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => { settlePayment(reqId, false); }, paymentTimeoutMs);
        pending.set(reqId, { kind: 'payment', resolve, timer });
        try {
          bus.publish(TOPICS.paymentOpen, { reqId, url });
        } catch {
          // publish throws synchronously on an invalid topic / oversized payload:
          // settle as a failure instead of waiting out the timeout.
          settlePayment(reqId, false);
        }
      });
    },

    openTradeSettings(): void {
      bus.publish(TOPICS.tradeSettings, {});
    },

    openInspect3d(item: InspectItem): void {
      const valid = toInspectItem(item);
      if (!valid) return;
      bus.publish(TOPICS.inspect3dOpen, { item: valid });
    },

    reportOrder(uid: string): void {
      if (typeof uid !== 'string' || uid.length === 0) return;
      try {
        bus.publish(TOPICS.orderCreated, { uid });
      } catch {
        // A lost record only hides the order from "My orders"; it must never
        // keep the payment window from opening.
      }
    },

    whoami(): Promise<string | null> {
      const reqId = nextReqId();
      return new Promise<string | null>((resolve) => {
        const timer = setTimeout(() => { settleWhoami(reqId, null); }, whoamiTimeoutMs);
        pending.set(reqId, { kind: 'whoami', resolve, timer });
        try {
          bus.publish(TOPICS.whoamiRequest, { reqId });
        } catch {
          settleWhoami(reqId, null);
        }
      });
    },

    dispose(): void {
      for (const unsubscribe of unsubscribers) unsubscribe();
      for (const [reqId, entry] of [...pending]) {
        if (entry.kind === 'payment') settlePayment(reqId, false);
        else settleWhoami(reqId, null);
      }
    },
  };
}
