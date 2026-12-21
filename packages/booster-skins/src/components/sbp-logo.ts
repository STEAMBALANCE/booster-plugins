// SBP (Система быстрых платежей) mark, assets/icons/sbp.png as a data URL.
// Build-time constant: build.ts base64-inlines the file so the shipped bundle
// stays self-contained (Steam pages allow data: images). Without the define
// (bun test, unbundled dev) a 1x1 transparent PNG stands in.
declare const __SB_SKINS_SBP_PNG__: string | undefined;

const PLACEHOLDER_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

export const SBP_LOGO_DATA_URL: string =
  `data:image/png;base64,${typeof __SB_SKINS_SBP_PNG__ !== 'undefined' ? __SB_SKINS_SBP_PNG__ : PLACEHOLDER_PNG}`;
