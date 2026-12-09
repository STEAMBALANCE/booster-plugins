// The badge is inserted into Steam's native market rows. It must stay a single
// compact pill, carry the count on title/aria-label, and inject/remove its
// scoped stylesheet with the badges themselves.

import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import {
  buildSkinsBadge, ensureSkinsBadgeStyles, removeSkinsBadgeStylesIfUnused,
} from '../src/components/skins-badge';

beforeEach(() => {
  const w = new Window({ url: 'https://steamcommunity.com/market/' });
  Object.assign(globalThis, {
    document: w.document, HTMLElement: w.HTMLElement,
    HTMLButtonElement: w.HTMLButtonElement, Event: w.Event,
  });
});

describe('buildSkinsBadge', () => {
  test('badge renders brand text and count title', () => {
    const el = buildSkinsBadge({ priceRub: 6800, count: 3 });
    expect(el.className).toBe('booster-skins-badge');
    expect(el.textContent).toContain('SteamBooster');
    expect(el.textContent).toContain('6800');
    expect(el.getAttribute('title')).toContain('3');
    expect(el.getAttribute('aria-label')).toContain('3');
  });

  test('badge is a div with no data-bearing attributes of its own', () => {
    const el = buildSkinsBadge({ priceRub: 12, count: 1 });
    expect(el.tagName).toBe('DIV');
    expect(el.children).toHaveLength(0);
    expect(el.id).toBe('');
  });
});

describe('badge styles', () => {
  test('styles are injected once and removed when unused', () => {
    ensureSkinsBadgeStyles();
    ensureSkinsBadgeStyles();
    expect(document.querySelectorAll('#booster-skins-badge-style')).toHaveLength(1);
    expect(document.getElementById('booster-skins-badge-style')!.textContent)
      .toContain('.booster-skins-badge');

    const badge = buildSkinsBadge({ priceRub: 1, count: 1 });
    document.body.appendChild(badge);
    removeSkinsBadgeStylesIfUnused();
    expect(document.getElementById('booster-skins-badge-style')).not.toBeNull();

    badge.remove();
    removeSkinsBadgeStylesIfUnused();
    expect(document.getElementById('booster-skins-badge-style')).toBeNull();
  });

  test('removing styles is a no-op when nothing was injected', () => {
    expect(() => removeSkinsBadgeStylesIfUnused()).not.toThrow();
    expect(document.getElementById('booster-skins-badge-style')).toBeNull();
  });
});
