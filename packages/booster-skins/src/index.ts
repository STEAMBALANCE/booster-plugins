import { ContextKind, Capability, type PluginContext } from '@steambalance/booster-framework';
import { installSkinsMain, installSkinsWeb } from './install';
import { SKINS_URL_PATTERNS } from './url-patterns';

declare const sb: { plugins: { register: (m: unknown) => void } };
declare const __SB_PLUGIN_VERSION__: string;

sb.plugins.register({
  id: 'booster-skins',
  version: __SB_PLUGIN_VERSION__,
  apiVersion: 1,
  displayName: 'SteamBalance — Skins',
  contextKinds: [ContextKind.Web, ContextKind.Main],
  urlPatterns: SKINS_URL_PATTERNS,
  capabilities: [
    Capability.Ui, Capability.Steam, Capability.Configs,
    Capability.Pages, Capability.Net, Capability.Bus,
  ],
  async init(ctx: PluginContext): Promise<() => void> {
    if (ctx.contextKind === ContextKind.Main) return await installSkinsMain(ctx);
    return await installSkinsWeb(ctx);
  },
});
