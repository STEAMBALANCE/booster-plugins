import { ContextKind, Capability, type PluginContext } from '@steambalance/booster-framework';
import { installMain } from './main/install';

declare const sb: { plugins: { register: (m: unknown) => void } };
declare const __SB_PLUGIN_VERSION__: string;

// Kill switch for the New Year event button; flip to false to hide it.
const EVENT_BUTTON_ENABLED = true;

sb.plugins.register({
  id: 'booster-viral',
  version: __SB_PLUGIN_VERSION__,
  apiVersion: 1,
  displayName: 'SteamBalance — Новогодний ивент', // strings-allow-cyrillic
  description: 'Кнопка «Новогодний ивент» со снегом в супернаве Steam.', // strings-allow-cyrillic
  contextKinds: [ContextKind.Main],
  capabilities: [Capability.Ui, Capability.Steam],
  async init(ctx: PluginContext): Promise<() => void> {
    if (ctx.contextKind !== ContextKind.Main || !EVENT_BUTTON_ENABLED) return () => {};
    return installMain(ctx);
  },
});
