import type { PluginMeta } from '@steambalance/booster-framework/testing';
import { SKINS_URL_PATTERNS } from './url-patterns';
import { FRONT_HOST } from './urls';

// version is a placeholder; overridden at build time by reading
// package.json::version (see build.ts). NO env-var override — release.ts
// also reads package.json::version for skins; one source of truth. If an
// override is ever needed, change BOTH build.ts AND release.ts.
export const pluginMeta: PluginMeta = {
  id: 'booster-skins',
  version: '0.0.0',
  apiVersion: 1,
  contextKinds: ['web', 'main'],
  // Shared with index.ts via ./url-patterns so the bundle's register() patterns
  // and this manifest-sidecar source stay byte-identical (crossValidate subset).
  urlPatterns: SKINS_URL_PATTERNS,
  grantedCapabilities: ['ui', 'steam', 'configs', 'pages', 'net', 'bus'],
  // Tracks FRONT_HOST — a dev-channel build whose URLs moved but whose
  // allowedHosts did not would fail every sb.net call with
  // "net_fetch: host not allowed".
  allowedHosts: [FRONT_HOST],
  // Own booster-skins.* topics are always allowed; the one foreign topic is
  // booster-checkout's answer to booster-skins.our-trades.request.
  subscribeTopics: ['booster-checkout.our-trades.result'],
};
