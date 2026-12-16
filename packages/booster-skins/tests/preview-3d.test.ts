// The «3D» button on the item page's preview image (commodity pages).
import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { PREVIEW_3D_ID, placePreview3d, removePreview3d } from '../src/components/preview-3d';
import { ITEM_PREVIEW } from './fixtures/steam-market';

beforeEach(() => {
  const w = new Window({ url: 'https://steamcommunity.com/market/listings/730/x' });
  (w as unknown as { SyntaxError: typeof SyntaxError }).SyntaxError = SyntaxError;
  Object.assign(globalThis, {
    window: w, document: w.document, HTMLElement: w.HTMLElement,
    HTMLButtonElement: w.HTMLButtonElement, Event: w.Event,
  });
});

describe('placePreview3d', () => {
  test('sits in the box holding the item image and opens the viewer', () => {
    document.body.innerHTML = ITEM_PREVIEW;
    let opened = 0;
    const button = placePreview3d(() => { opened += 1; })!;
    const box = document.querySelector('img[src*="/economy/image/"]')!.parentElement!;
    expect(button.parentElement).toBe(box);
    expect(button.id).toBe(PREVIEW_3D_ID);
    expect(button.hasAttribute('data-sb-3d')).toBe(true);
    button.click();
    expect(opened).toBe(1);
  });

  test('placing again replaces the button; remove drops it', () => {
    document.body.innerHTML = ITEM_PREVIEW;
    placePreview3d(() => {});
    placePreview3d(() => {});
    expect(document.querySelectorAll(`#${PREVIEW_3D_ID}`)).toHaveLength(1);
    removePreview3d();
    expect(document.getElementById(PREVIEW_3D_ID)).toBeNull();
  });

  test('no item image (or only images inside our offers) → nothing placed', () => {
    document.body.innerHTML = `<div id="booster-skins-offers"><div style="--position:relative">
      <img src="https://community.steamstatic.com/economy/image/ours"></div></div>`;
    expect(placePreview3d(() => {})).toBeNull();
    expect(document.getElementById(PREVIEW_3D_ID)).toBeNull();
  });
});
