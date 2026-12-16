import type { PluginContext } from '@steambalance/booster-framework';
import { LL } from '../i18n';
import { VIRAL_EVENT_URL } from '../urls';
import { BUTTON_DOM_ID, ensureSnowStyles, removeSnowStyles } from './snow-styles';
import { watchNativeLook } from './native-look';

export async function installMain(ctx: PluginContext): Promise<() => void> {
  const sb = ctx.sb;
  await sb.lifecycle.ready();
  ensureSnowStyles();
  const handle = sb.ui.addSuperNavButton({
    id: 'button',
    label: LL.viral.supernav.button_label(),
    // 'default' = no framework brand colours; native-look.ts + snow-styles.ts
    // make it read as a plain supernav tab with falling snow.
    variant: 'default',
    placement: 'after-profile',
    onClick: () => { void sb.steam.openUrl(VIRAL_EVENT_URL).catch(() => { ctx.log.warn('[booster-viral] navigate failed'); }); },
  });
  const stopNativeLook = watchNativeLook(BUTTON_DOM_ID);
  return () => {
    stopNativeLook();
    handle.remove();
    removeSnowStyles();
  };
}
