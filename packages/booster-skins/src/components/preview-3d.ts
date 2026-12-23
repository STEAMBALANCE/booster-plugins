// «3D» button on the item page's preview image (commodity pages: stickers,
// patches). The preview is the box around the page's item image (an
// `/economy/image/` <img>); Steam makes it `position: relative`, and the
// button floats in its bottom-right corner. The node is ours: React never
// sees it, so a hero re-render simply drops it and the item page puts it back.
import { buildInspect3dButton } from './inspect-3d-button';
import { NATIVE_ROOT_ID } from './skins-native';

export const PREVIEW_3D_ID = 'booster-skins-preview-3d';
const STYLE_ID = 'booster-skins-preview-3d-style';

const PREVIEW_3D_CSS = `
#${PREVIEW_3D_ID} {
  position: absolute; right: 10px; bottom: 10px; z-index: 2;
  display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 12px;
  border: 0; border-radius: 2px; background: #393b41; color: #fff;
  font: 700 13px/1 Arial, Helvetica, sans-serif;
  white-space: nowrap; cursor: pointer;
}
#${PREVIEW_3D_ID}:hover { background: #34a37b; }
#${PREVIEW_3D_ID} svg { display: block; width: 16px; height: 16px; }
`;

function findPreviewBox(): HTMLElement | null {
  const image = [...document.querySelectorAll<HTMLImageElement>('img[src*="/economy/image/"]')]
    .find((img) => img.closest(`#${NATIVE_ROOT_ID}`) === null);
  return image?.parentElement ?? null;
}

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = PREVIEW_3D_CSS;
  document.head.appendChild(style);
}

/** Puts (or replaces) the button on the preview; `null` without a preview. */
export function placePreview3d(onOpen: () => void): HTMLButtonElement | null {
  removePreview3d();
  const box = findPreviewBox();
  if (!box) return null;
  ensureStyles();
  const button = buildInspect3dButton(onOpen);
  button.id = PREVIEW_3D_ID;
  box.appendChild(button);
  return button;
}

export function removePreview3d(): void {
  document.getElementById(PREVIEW_3D_ID)?.remove();
}

export function removePreview3dStyles(): void {
  document.getElementById(STYLE_ID)?.remove();
}
