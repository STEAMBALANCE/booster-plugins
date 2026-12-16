// Falling-snow overlay for the New Year event supernav button.
//
// The framework's addSuperNavButton owns the base pill (24px, uppercase,
// top:-3px optical nudge); this sheet strips the pill so the button reads
// as a native tab (see native-look.ts) and adds flakes falling top →
// bottom (::after). Pure CSS — each flake layer scrolls exactly one tile
// per loop, so the animation is seamless and costs no JS. Layers have
// different tile heights over the same duration → different speeds
// (parallax).
//
// The DOM id is the framework-prefixed `${pluginId}__${userId}` (see
// booster-framework/src/plugins/ui.ts prefixId) for userId 'button'.

export const BUTTON_DOM_ID = 'booster-viral__button';
export const STYLE_ID = 'booster-viral-snow-v2';
const STYLE_ID_PREFIX = 'booster-viral-snow-';

const B = `#${BUTTON_DOM_ID}[data-booster-supernav-btn]`;

// One flake per tile; tile size sets the speed (px travelled per loop).
// Prime tile sizes keep the layers from lining up into a visible grid.
const FLAKES = [
  { x: '15%', y: '20%', r: 1.1, a: 0.90, tile: 31 },
  { x: '70%', y: '60%', r: 0.9, a: 0.75, tile: 37 },
  { x: '40%', y: '85%', r: 1.4, a: 0.95, tile: 53 },
  { x: '88%', y: '35%', r: 0.8, a: 0.60, tile: 29 },
  { x: '55%', y: '10%', r: 1.2, a: 0.85, tile: 43 },
] as const;

const flakeImages = FLAKES
  .map((f) => `radial-gradient(circle at ${f.x} ${f.y}, rgba(255,255,255,${f.a}) 0 ${f.r}px, rgba(255,255,255,0) ${f.r + 0.6}px)`)
  .join(',\n    ');
const flakeSizes = FLAKES.map((f) => `${f.tile}px ${f.tile}px`).join(', ');
const flakeFrom = FLAKES.map(() => '0 0').join(', ');
// Slight sideways drift: x moves by a whole tile too, so the loop stays seamless.
const flakeTo = FLAKES.map((f, i) => `${i % 2 === 0 ? f.tile : -f.tile}px ${f.tile * 3}px`).join(', ');

export const SNOW_CSS = `
${B}{
  /* Native tab look: no pill, no border. Typography/colour/geometry are
     copied inline from a real sibling tab (native-look.ts); these are the
     fallbacks until/unless that succeeds. */
  background:transparent !important; border:0 !important; border-radius:0 !important;
  box-shadow:none !important; outline:none;
  overflow:hidden !important; isolation:isolate;
  font-size:inherit; font-weight:inherit; color:inherit;
}
${B}:hover{ background:transparent !important; color:#fff !important; }
${B} .booster-supernav-label{ position:relative; z-index:2; }
${B}::after{
  content:""; position:absolute; inset:0; z-index:1; pointer-events:none;
  background-image:
    ${flakeImages};
  background-size:${flakeSizes};
  background-repeat:repeat;
  /* Flakes appear at the top edge and melt away towards the bottom. */
  -webkit-mask-image:linear-gradient(to bottom, rgba(0,0,0,0) 0, #000 22%, #000 62%, rgba(0,0,0,0) 100%);
  mask-image:linear-gradient(to bottom, rgba(0,0,0,0) 0, #000 22%, #000 62%, rgba(0,0,0,0) 100%);
  animation:booster-viral-snowfall 8s linear infinite;
}
@keyframes booster-viral-snowfall{
  from{ background-position:${flakeFrom}; }
  to{ background-position:${flakeTo}; }
}
@media (prefers-reduced-motion: reduce){
  ${B}::after{ animation:none; }
}
`;

/** Inject the sheet once (idempotent by id); sweep stale versions. */
export function ensureSnowStyles(): void {
  let current: Element | null = null;
  document.querySelectorAll(`style[id^="${STYLE_ID_PREFIX}"]`).forEach((el) => {
    if (el.id === STYLE_ID) current = el; else el.remove();
  });
  if (current) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = SNOW_CSS;
  document.head.appendChild(style);
}

export function removeSnowStyles(): void {
  document.querySelectorAll(`style#${STYLE_ID}`).forEach((el) => el.remove());
}
