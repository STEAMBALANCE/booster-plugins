// Small «3D» button shared by the native listing cards and the standalone
// offers block. It carries no URL itself: the click goes to the caller, which
// forwards the lot to the Main companion (see ../lib/bridge.ts) where the 3D
// viewer window is opened.
import { LL } from '../i18n';

/** Static «rotate around» glyph (our own markup, never data): two arrows
 *  circling a ring. */
const ROTATE_SVG =
  '<svg viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">'
  + '<path d="M21 11A10 10 0 0 0 4 3.86M1 11A10 10 0 0 0 18 18.14"/><circle cx="11" cy="11" r="3"/>'
  + '<path fill="currentColor" stroke="none" d="M1 1v6h6zM21 21v-6h-6z"/></svg>';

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
  icon.innerHTML = ROTATE_SVG;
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
