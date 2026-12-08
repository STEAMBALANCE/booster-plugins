// Single source of truth for the plugin's eligibility urlPatterns. Imported by
// BOTH index.ts (sb.plugins.register bundle metadata) and plugin-meta.ts
// (manifest sidecar). crossValidate requires bundle.urlPatterns ⊆
// manifest.urlPatterns by STRING equality — one shared constant makes drift
// impossible.
//
// WHOLE-SITE match: the plugin is eligible on ANY steamcommunity.com page.
// The framework checks eligibility ONCE at bootstrap against location.href
// (bootstrap.ts::filterEligiblePlugins), so a narrow gate would skip the plugin
// entirely on a session that entered at a listing/search/home page. Per-feature
// scoping (badge → search/catalog, offers block → /market/listings/…) is done
// INSIDE the plugin via sb.pages.
//
// The anchored `$` + optional `/…` also rejects the
// `steamcommunity.com.evil.com` suffix attack.
export const SKINS_URL_PATTERNS: string[] = [
  '^https://steamcommunity\\.com(/.*)?$',
];
