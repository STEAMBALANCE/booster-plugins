import { describe, it, expect, beforeEach } from 'bun:test';
import { Window } from 'happy-dom';
import { applyNativeLook, pickReferenceTab, textHolder, watchNativeLook } from '../src/main/native-look';

let win: Window;

beforeEach(() => {
  win = new Window({ url: 'https://steamloopback.host/' });
  Object.assign(globalThis, { document: win.document, getComputedStyle: win.getComputedStyle.bind(win) });
  document.head.innerHTML = `<style>
    /* Mirrors the real client: tab box is muted, the inner text div is brighter. */
    .tab{ display:block; font-size:18px; font-weight:500; color:rgb(172, 178, 184); text-transform:uppercase;
          letter-spacing:1px; padding-left:10px; padding-right:10px; }
    .txt{ color:rgb(220, 222, 223); }
    .tab.active .txt{ color:rgb(26, 159, 255); }
    .nick{ font-weight:700; }
  </style>`;
  document.body.innerHTML = `<div id="row">
    <div class="tab active"><div class="txt">Store</div></div><div class="tab"><div class="txt">Library</div></div>
    <div class="tab"><div class="txt">Community</div></div><div class="tab nick"><div class="txt">GODGIVEN</div></div>
    <div id="booster-viral__button" data-booster-supernav-btn><span class="booster-supernav-label">Event</span></div>
  </div>`;
});

const btn = (): HTMLElement => document.getElementById('booster-viral__button') as HTMLElement;

describe('pickReferenceTab', () => {
  it('picks an inactive plain tab (the most common class), not active/profile/ourselves', () => {
    const ref = pickReferenceTab(btn());
    expect(ref?.textContent).toBe('Library');
    expect(textHolder(ref!).className).toBe('txt');
  });

  it('returns null when the button has no tab-like siblings', () => {
    document.body.innerHTML = '<div><div id="booster-viral__button"></div></div>';
    expect(pickReferenceTab(btn())).toBeNull();
  });
});

describe('applyNativeLook', () => {
  it('copies box props from the tab and text colour from its inner text holder', () => {
    expect(applyNativeLook(btn())).toBe(true);
    const s = btn().style;
    expect(s.fontSize).toBe('18px');
    expect(s.fontWeight).toBe('500');
    expect(s.color).toBe('rgb(220, 222, 223)');
    expect(s.letterSpacing).toBe('1px');
    expect(s.paddingLeft).toBe('10px');
    expect(s.top).toBe('0px');
    expect(s.display).toBe('block');
    // Copied height is only meaningful with the tab's own box model.
    expect(s.boxSizing).toBe(getComputedStyle(pickReferenceTab(btn())!).boxSizing);
  });

  it('does nothing without a reference tab', () => {
    document.body.innerHTML = '<div><div id="booster-viral__button"></div></div>';
    expect(applyNativeLook(btn())).toBe(false);
    expect(btn().style.fontSize).toBe('');
  });
});

describe('watchNativeLook', () => {
  it('styles the button once it is in the DOM and stops on dispose', async () => {
    const el = btn();
    el.remove();
    const stop = watchNativeLook('booster-viral__button', 10);
    await new Promise((r) => setTimeout(r, 30));
    expect(el.style.fontSize).toBe('');           // not mounted yet
    document.getElementById('row')!.appendChild(el);
    await new Promise((r) => setTimeout(r, 40));
    expect(el.style.fontSize).toBe('18px');
    stop();
  });
});
