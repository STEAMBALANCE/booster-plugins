// Main-context companion for booster-skins.
//
// It exists because `sb.ui.openExternalWindow` and `sb.steam` are
// BroadcastChannel/relay based and therefore unusable on a steamcommunity.com
// page. The Web page publishes on its own `booster-skins.*` topics (see
// ../lib/bridge.ts) and this module performs the privileged work: open/reuse the
// payment window, open the FIXED trade-settings page, open/reuse the 3D
// inspector window, and answer `whoami`.
//
// No market DOM work and no API calls happen here.

import type {
  OpenExternalWindowHandle, PluginContext,
} from '@steambalance/booster-framework/api-types';
import { LL } from '../i18n';
import { isSafeExternalUrl, TOPICS } from '../lib/bridge';
import { inspect3dUrl, toInspectItem } from '../lib/inspect';
import { TRADE_PRIVACY_URL } from '../urls';

const PAYMENT_WINDOW_ID = 'skins_payment';
const TRADE_SETTINGS_WINDOW_ID = 'skins_trade_settings';
const INSPECT_WINDOW_ID = 'skins_inspect_3d';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function installSkinsMain(ctx: PluginContext): Promise<() => void> {
  await ctx.sb.lifecycle.ready();

  const unsubscribers: Array<() => void> = [];
  let handle: OpenExternalWindowHandle | null = null;
  let inspectHandle: OpenExternalWindowHandle | null = null;
  let inspectOpening = false;
  let pendingInspectUrl: string | null = null;

  function publishPaymentResult(reqId: string, ok: boolean, error?: string): void {
    ctx.sb.bus.publish(
      TOPICS.paymentResult,
      error === undefined ? { reqId, ok } : { reqId, ok, error },
    );
  }

  async function openPayment(reqId: string, url: string): Promise<void> {
    if (!isSafeExternalUrl(url)) {
      publishPaymentResult(reqId, false, 'unsafe-url');
      return;
    }
    try {
      if (handle) {
        // One window per purchase session: the next order replaces the URL
        // instead of stacking a second tab.
        handle.setUrl(url);
      } else {
        const opened = await ctx.sb.ui.openExternalWindow({
          id: PAYMENT_WINDOW_ID,
          url,
          title: LL.skins.payment_window_title(),
          taskbarTitle: LL.skins.payment_window_taskbar(),
        });
        handle = opened;
        opened.on('close', () => {
          if (handle === opened) handle = null;
        });
      }
      publishPaymentResult(reqId, true);
    } catch (error) {
      // The redirect URL carries a payment session — never put it in a log.
      ctx.log.warn('skins: payment window failed', { error: String(error) });
      publishPaymentResult(reqId, false, String(error));
    }
  }

  unsubscribers.push(ctx.sb.bus.subscribe(TOPICS.paymentOpen, (data: unknown) => {
    if (!isRecord(data)) return;
    const reqId = data['reqId'];
    const url = data['url'];
    if (typeof reqId !== 'string' || typeof url !== 'string') return;
    void openPayment(reqId, url);
  }));

  unsubscribers.push(ctx.sb.bus.subscribe(TOPICS.tradeSettings, () => {
    void (async () => {
      try {
        // The URL is a plugin constant: a caller-supplied one is never honoured.
        await ctx.sb.ui.openExternalWindow({
          id: TRADE_SETTINGS_WINDOW_ID,
          url: TRADE_PRIVACY_URL,
          title: LL.skins.trade_settings_title(),
          taskbarTitle: LL.skins.trade_settings_taskbar(),
        });
      } catch (error) {
        ctx.log.warn('skins: trade settings window failed', { error: String(error) });
      }
    })();
  }));

  // 3D viewer: one window, reused — a later click replaces the URL. Only an
  // item that passes inspect.ts' strict parse is honoured, and the URL is
  // always built here from the plugin's own constant.
  async function openInspect3d(url: string): Promise<void> {
    if (inspectHandle) {
      try {
        inspectHandle.setUrl(url);
        return;
      } catch {
        // A stale handle: drop it and open a fresh window below.
        inspectHandle = null;
      }
    }
    if (inspectOpening) {
      // The window is still opening: the latest click wins once it is up.
      pendingInspectUrl = url;
      return;
    }
    inspectOpening = true;
    try {
      const opened = await ctx.sb.ui.openExternalWindow({
        id: INSPECT_WINDOW_ID,
        url,
        title: LL.skins.inspect_window_title(),
        taskbarTitle: LL.skins.inspect_window_taskbar(),
      });
      inspectHandle = opened;
      opened.on('close', () => {
        if (inspectHandle === opened) inspectHandle = null;
      });
      const next = pendingInspectUrl;
      pendingInspectUrl = null;
      if (next !== null && next !== url) opened.setUrl(next);
    } catch (error) {
      pendingInspectUrl = null;
      ctx.log.warn('skins: 3d inspect window failed', { error: String(error) });
    } finally {
      inspectOpening = false;
    }
  }

  unsubscribers.push(ctx.sb.bus.subscribe(TOPICS.inspect3dOpen, (data: unknown) => {
    if (!isRecord(data)) return;
    const item = toInspectItem(data['item']);
    const url = item ? inspect3dUrl(item) : null;
    if (url === null || !isSafeExternalUrl(url)) return;
    void openInspect3d(url).catch((error: unknown) => {
      ctx.log.warn('skins: 3d inspect window failed', { error: String(error) });
    });
  }));

  unsubscribers.push(ctx.sb.bus.subscribe(TOPICS.whoamiRequest, (data: unknown) => {
    if (!isRecord(data)) return;
    const reqId = data['reqId'];
    if (typeof reqId !== 'string') return;
    // Sync getter, not getCurrentUserAsync: that one never resolves without a
    // snapshot and would leave the Web page waiting for its own timeout.
    ctx.sb.bus.publish(TOPICS.whoamiResponse, {
      reqId,
      steamId: ctx.sb.steam.getCurrentUser()?.steamId ?? null,
    });
  }));

  return () => {
    for (const unsubscribe of unsubscribers) unsubscribe();
    unsubscribers.length = 0;
    if (handle) {
      const closing = handle;
      handle = null;
      try {
        closing.close();
      } catch {
        // The window is already gone; teardown must not throw.
      }
    }
    if (inspectHandle) {
      const closing = inspectHandle;
      inspectHandle = null;
      try {
        closing.close();
      } catch {
        // Already closed by the user.
      }
    }
  };
}
