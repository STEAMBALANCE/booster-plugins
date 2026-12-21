// SBP logo in the top-right corner of a market card that shows our price.
import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { addSbpMark, removeSbpMarks } from '../src/components/sbp-mark';
import { SBP_LOGO_DATA_URL } from '../src/components/sbp-logo';

beforeEach(() => {
  const w = new Window({ url: 'https://steamcommunity.com/market/search?appid=730' });
  (w as unknown as { SyntaxError: typeof SyntaxError }).SyntaxError = SyntaxError;
  Object.assign(globalThis, { window: w, document: w.document, HTMLElement: w.HTMLElement });
});

function row(position: string): HTMLElement {
  document.body.innerHTML =
    `<a class="row" href="x"><div class="card" style="position:${position}">`
    + '<div class="header"><span>cat</span><div><span>title</span></div></div><div>img</div></div></a>';
  return document.querySelector<HTMLElement>('.row')!;
}

describe('addSbpMark', () => {
  test('a positioned card gets one data-URL logo and a padded header', () => {
    const r = row('relative');
    addSbpMark(r);
    const imgs = r.querySelectorAll('img.booster-skins-sbp');
    expect(imgs).toHaveLength(1);
    expect(imgs[0]!.parentElement).toBe(r.firstElementChild!);
    expect(imgs[0]!.getAttribute('src')).toBe(SBP_LOGO_DATA_URL);
    expect(SBP_LOGO_DATA_URL.startsWith('data:image/png;base64,')).toBe(true);
    expect(imgs[0]!.getAttribute('aria-hidden')).toBe('true');
    expect(r.querySelector('.header')!.classList.contains('booster-skins-sbp-header')).toBe(true);
    expect(document.getElementById('booster-skins-sbp-style')).not.toBeNull();
  });

  test('twice still one logo', () => {
    const r = row('relative');
    addSbpMark(r);
    addSbpMark(r);
    expect(r.querySelectorAll('.booster-skins-sbp')).toHaveLength(1);
  });

  test('an unpositioned card (list view) gets nothing', () => {
    const r = row('static');
    addSbpMark(r);
    expect(r.querySelector('.booster-skins-sbp')).toBeNull();
    expect(r.querySelector('.booster-skins-sbp-header')).toBeNull();
    expect(document.getElementById('booster-skins-sbp-style')).toBeNull();
  });

  test('removal clears the logo, the header class and the styles', () => {
    const r = row('relative');
    addSbpMark(r);
    removeSbpMarks(document);
    expect(r.querySelector('.booster-skins-sbp')).toBeNull();
    expect(r.querySelector('.booster-skins-sbp-header')).toBeNull();
    expect(document.getElementById('booster-skins-sbp-style')).toBeNull();
  });
});
