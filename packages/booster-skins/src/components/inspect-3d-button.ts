// Small «3D» button shared by the native listing cards and the standalone
// offers block. It carries no URL itself: the click goes to the caller, which
// forwards the lot to the Main companion (see ../lib/bridge.ts) where the 3D
// viewer window is opened.
import { LL } from '../i18n';

/** Static cube glyph (our own markup, never data). */
const CUBE_SVG =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" '
  + 'stroke-linejoin="round" aria-hidden="true"><path d="M8 1.5 14 4.75v6.5L8 14.5 2 11.25v-6.5z"/>'
  + '<path d="M2 4.75 8 8l6-3.25M8 8v6.5"/></svg>';

export function buildInspect3dButton(
  onOpen: () => void,
  extraClass?: string,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = extraClass ? `booster-skins-3d ${extraClass}` : 'booster-skins-3d';
  button.setAttribute('data-sb-3d', '1');
  const title = LL.skins.inspect_3d_title();
  button.title = title;
  button.setAttribute('aria-label', title);
  const icon = document.createElement('span');
  icon.innerHTML = CUBE_SVG;
  const label = document.createElement('span');
  label.textContent = LL.skins.inspect_3d();
  button.append(icon, label);
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    onOpen();
  });
  return button;
}
