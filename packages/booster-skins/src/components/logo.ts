// The white SteamBooster mark (assets/icons/sb.svg, the same icon as
// booster-checkout's top-up header button). Build-time constant: build.ts
// inlines the file; trusted markup, never derived from page or backend data.
import SB_SKINS_LOGO_SVG_RAW from '../../assets/icons/sb.svg' with { type: 'text' };

declare const __SB_SKINS_LOGO_SVG__: string | undefined;
export const SB_SKINS_LOGO_SVG: string =
  typeof __SB_SKINS_LOGO_SVG__ !== 'undefined' ? __SB_SKINS_LOGO_SVG__ : SB_SKINS_LOGO_SVG_RAW;

// The white two-line «STEAM BOOSTER» wordmark (assets/icons/steambooster-text.svg,
// from the front's booster pages). Inlined the same way.
import SB_SKINS_WORDMARK_SVG_RAW from '../../assets/icons/steambooster-text.svg' with { type: 'text' };

declare const __SB_SKINS_WORDMARK_SVG__: string | undefined;
export const SB_SKINS_WORDMARK_SVG: string =
  typeof __SB_SKINS_WORDMARK_SVG__ !== 'undefined' ? __SB_SKINS_WORDMARK_SVG__ : SB_SKINS_WORDMARK_SVG_RAW;

// SteamBalance swirl (currentColor), the icon inside booster-addfunds' key
// «Купить» button. Duplicated from booster-addfunds/src/lib/icons.ts: plugins
// ship as standalone bundles and cannot import each other's internals.
export const SB_SWIRL_SVG =
  '<svg viewBox="0 0 14 12" width="14" height="12" aria-hidden="true"><path fill="currentColor" d="M0 4.3654C0 1.9544 1.8431 0 4.1166 0L8.1751 0 6.7887 2.3077 4.1166 2.3077C3.0449 2.3077 2.1762 3.2289 2.1762 4.3654 2.1762 5.5018 3.0449 6.4231 4.1166 6.4231L8.0354 6.4231 4.6850 12 2.1048 12 4.0690 8.7305C1.8174 8.7034 0 6.7595 0 4.3654Z M9.8834 5.5769C10.9551 5.5769 11.8238 6.4982 11.8238 7.6346 11.8238 8.7710 10.9551 9.6923 9.8834 9.6923L7.2102 9.6923 5.8238 12 9.8834 12C12.1569 12 14 10.0455 14 7.6346 14 5.2401 12.1820 3.2960 9.9300 3.2695L11.8941 0 9.3139 0 5.9635 5.5769 9.8834 5.5769Z"/></svg>';
