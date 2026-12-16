import { describe, it, expect, beforeEach } from 'bun:test';
import { Window } from 'happy-dom';
import { createTestPluginContext, Capability } from '@steambalance/booster-framework/testing';
import { installMain } from '../src/main/install';
import { STYLE_ID, SNOW_CSS, BUTTON_DOM_ID } from '../src/main/snow-styles';
import { LL } from '../src/i18n';
import { VIRAL_EVENT_URL } from '../src/urls';

interface Captured {
  opts?: any;
  removed: number;
}

beforeEach(() => {
  const w = new Window({ url: 'https://steamloopback.host/' });
  Object.assign(globalThis, { document: w.document });
});

// Replace mockUi.addSuperNavButton with a capturing spy returning a handle spy.
function wireUi(ctx: any): Captured {
  const cap: Captured = { removed: 0 };
  const handle = {
    remove: () => { cap.removed++; },
    setLabel: () => {},
    setEnabled: () => {},
    setLoading: () => {},
    flashError: () => {},
    getRect: () => ({} as any),
  };
  ctx.sb.ui.addSuperNavButton = (opts: any) => { cap.opts = opts; return handle; };
  return cap;
}

function wireSteam(ctx: any): { opened: string[] } {
  const opened: string[] = [];
  ctx.sb.steam.openUrl = async (u: string) => { opened.push(u); };
  return { opened };
}

function newCtx(): any {
  const { ctx } = createTestPluginContext({ granted: [Capability.Ui, Capability.Steam] });
  return ctx;
}

const styleTags = (): Element[] => Array.from(document.querySelectorAll(`style#${STYLE_ID}`));

describe('installMain', () => {
  it('adds the event button right after the profile tab without the framework brand pill', async () => {
    const ctx = newCtx();
    wireSteam(ctx);
    const cap = wireUi(ctx);

    await installMain(ctx);

    expect(cap.opts.id).toBe('button');
    expect(cap.opts.label).toBe(LL.viral.supernav.button_label());
    expect(cap.opts.label.length).toBeGreaterThan(0);
    expect(cap.opts.variant).toBe('default');
    expect(cap.opts.placement).toBe('after-profile');
  });

  it('click opens the viral event page', async () => {
    const ctx = newCtx();
    const steam = wireSteam(ctx);
    const cap = wireUi(ctx);

    await installMain(ctx);
    await cap.opts.onClick({ rect: {} });

    expect(steam.opened).toEqual([VIRAL_EVENT_URL]);
  });

  it('injects the snow stylesheet exactly once across re-installs', async () => {
    const a = newCtx(); wireSteam(a); wireUi(a);
    const b = newCtx(); wireSteam(b); wireUi(b);

    await installMain(a);
    await installMain(b);

    expect(styleTags().length).toBe(1);
    expect(styleTags()[0]!.textContent).toBe(SNOW_CSS);
  });

  it('teardown removes both the button and the stylesheet', async () => {
    const ctx = newCtx();
    wireSteam(ctx);
    const cap = wireUi(ctx);

    const teardown = await installMain(ctx);
    teardown();

    expect(cap.removed).toBe(1);
    expect(styleTags().length).toBe(0);
  });
});

describe('SNOW_CSS', () => {
  it('targets the framework-prefixed button id', () => {
    expect(BUTTON_DOM_ID).toBe('booster-viral__button');
    expect(SNOW_CSS).toContain(`#${BUTTON_DOM_ID}`);
  });

  it('strips the pill: no background, border or shadow', () => {
    expect(SNOW_CSS).toContain('background:transparent !important');
    expect(SNOW_CSS).toContain('border:0 !important');
    expect(SNOW_CSS).toContain('box-shadow:none !important');
  });

  it('animates the snowfall and honours reduced motion', () => {
    expect(SNOW_CSS).toMatch(/@keyframes\s+booster-viral-snowfall/);
    expect(SNOW_CSS).toContain('prefers-reduced-motion');
  });
});
