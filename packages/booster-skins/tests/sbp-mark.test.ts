// strings-allow-cyrillic: file — the «СБП» wordmark is asserted verbatim.
// SBP ribbon on the image of a market card that shows our price.
import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { addSbpMark, removeSbpMark, removeSbpMarks } from '../src/components/sbp-mark';
import { SBP_LOGO_DATA_URL } from '../src/components/sbp-logo';

beforeEach(() => {
  const w = new Window({ url: 'https://steamcommunity.com/market/search?appid=730' });
  (w as unknown as { SyntaxError: typeof SyntaxError }).SyntaxError = SyntaxError;
  Object.assign(globalThis, { window: w, document: w.document, HTMLElement: w.HTMLElement });
});

const IMAGE = '<div class="image"><div class="center"><div style="--bg-image:url(x)"></div></div></div>';

function row(position: string, image = IMAGE): HTMLElement {
  document.body.innerHTML =
    `<a class="row" href="x"><div class="card" style="position:${position}">`
    + `<div class="header"><span>cat</span><div><span>title</span></div></div>${image}`
    + '<div class="footer"><img src="app.jpg"></div></div></a>';
  return document.querySelector<HTMLElement>('.row')!;
}

describe('addSbpMark', () => {
  test('a positioned card gets one ribbon in its image box', () => {
    const r = row('relative');
    addSbpMark(r);
    const marks = r.querySelectorAll('.booster-skins-sbp');
    expect(marks).toHaveLength(1);
    expect(marks[0]!.parentElement!.className).toBe('image');
    expect(marks[0]!.textContent).toBe('СБП');
    expect(marks[0]!.getAttribute('aria-hidden')).toBe('true');
    const css = document.getElementById('booster-skins-sbp-style')!.textContent!;
    expect(css).toContain(SBP_LOGO_DATA_URL);
    expect(SBP_LOGO_DATA_URL.startsWith('data:image/png;base64,')).toBe(true);
  });

  // Card readers (home-showcase.ts) take the first <img> as the game icon and
  // count the card's <span>s: the ribbon must add neither.
  test('the ribbon brings no img and no span into the card', () => {
    const r = row('relative');
    addSbpMark(r);
    expect(r.querySelector('img')!.getAttribute('src')).toBe('app.jpg');
    expect(r.querySelectorAll('span')).toHaveLength(2);
  });

  test('twice still one ribbon', () => {
    const r = row('relative');
    addSbpMark(r);
    addSbpMark(r);
    expect(r.querySelectorAll('.booster-skins-sbp')).toHaveLength(1);
  });

  test('an unpositioned card (list view) gets nothing', () => {
    const r = row('static');
    addSbpMark(r);
    expect(r.querySelector('.booster-skins-sbp')).toBeNull();
    expect(document.getElementById('booster-skins-sbp-style')).toBeNull();
  });

  test('a card without a recognisable image box gets nothing', () => {
    const r = row('relative', '<div style="--bg-image:url(x)"></div>');
    addSbpMark(r);
    expect(r.querySelector('.booster-skins-sbp')).toBeNull();
    expect(document.getElementById('booster-skins-sbp-style')).toBeNull();
  });

  test('removal clears the ribbon and the styles', () => {
    const r = row('relative');
    addSbpMark(r);
    removeSbpMarks(document);
    expect(r.querySelector('.booster-skins-sbp')).toBeNull();
    expect(document.getElementById('booster-skins-sbp-style')).toBeNull();
    addSbpMark(r);
    removeSbpMark(r);
    expect(r.querySelector('.booster-skins-sbp')).toBeNull();
    expect(document.getElementById('booster-skins-sbp-style')).toBeNull();
  });
});
