// The badge is inserted into Steam's native market rows. It must stay a single
// compact pill, carry the count on title/aria-label, and inject/remove its
// scoped stylesheet with the badges themselves.

import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import {
  buildSkinsBadge, buildSkinsBadgeSkeleton, ensureSkinsBadgeStyles, removeSkinsBadgeStylesIfUnused,
} from '../src/components/skins-badge';
import { LL } from '../src/i18n';

beforeEach(() => {
  const w = new Window({ url: 'https://steamcommunity.com/market/' });
  Object.assign(globalThis, {
    document: w.document, HTMLElement: w.HTMLElement,
    HTMLButtonElement: w.HTMLButtonElement, Event: w.Event,
  });
});

describe('buildSkinsBadge', () => {
  test('badge renders the logo, the min price and the count title', () => {
    const el = buildSkinsBadge({ priceRub: 6800, count: 3 });
    expect(el.className).toBe('booster-skins-badge');
    expect(el.querySelector('.booster-skins-badge__logo svg')).not.toBeNull();
    expect(el.querySelector('.booster-skins-badge__text')!.textContent).toBe('от 6\u00a0800 ₽');
    expect(el.getAttribute('title')).toContain('3');
    expect(el.getAttribute('aria-label')).toContain('3');
  });

  test('the wordmark is replaced by the logo: no brand name in the text', () => {
    const el = buildSkinsBadge({ priceRub: 87, count: 1 });
    expect(el.textContent).not.toContain('SteamBooster');
    expect(el.textContent!.trim()).toBe('от 87 ₽');
  });

  test('logo is the white SteamBooster mark and hidden from assistive tech', () => {
    const el = buildSkinsBadge({ priceRub: 1, count: 1 });
    const logo = el.querySelector('.booster-skins-badge__logo')!;
    expect(logo.getAttribute('aria-hidden')).toBe('true');
    const svg = logo.querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toBe('0 0 15 12');
    const fills = [...svg.querySelectorAll('path')].map((p) => p.getAttribute('fill'));
    expect(fills.length).toBeGreaterThan(0);
    expect(fills.every((f) => f === 'white')).toBe(true);
  });

  test('badge is a div with logo then text and no data-bearing attributes', () => {
    const el = buildSkinsBadge({ priceRub: 12, count: 1 });
    expect(el.tagName).toBe('DIV');
    expect([...el.children].map((c) => c.className)).toEqual([
      'booster-skins-badge__logo', 'booster-skins-badge__text',
    ]);
    expect(el.id).toBe('');
  });
});

describe('buildSkinsBadgeSkeleton', () => {
  test('a busy pill with the logo, a bar and no digits (never read as a price)', () => {
    const el = buildSkinsBadgeSkeleton();
    expect(el.className).toBe('booster-skins-badge-skeleton');
    expect(el.getAttribute('aria-busy')).toBe('true');
    expect(el.getAttribute('aria-label')).toBe(LL.skins.badge_loading());
    expect(el.querySelector('.booster-skins-badge__logo svg')).not.toBeNull();
    expect(el.querySelector('.booster-skins-badge-skeleton__bar')).not.toBeNull();
    expect(/\d/.test(el.textContent ?? '')).toBe(false);
  });

  test('a skeleton alone keeps the badge styles in place', () => {
    ensureSkinsBadgeStyles();
    const el = buildSkinsBadgeSkeleton();
    document.body.appendChild(el);
    removeSkinsBadgeStylesIfUnused();
    expect(document.getElementById('booster-skins-badge-style')).not.toBeNull();
    el.remove();
    removeSkinsBadgeStylesIfUnused();
    expect(document.getElementById('booster-skins-badge-style')).toBeNull();
  });
});

describe('badge styles', () => {
  test('styles are injected once and removed when unused', () => {
    ensureSkinsBadgeStyles();
    ensureSkinsBadgeStyles();
    expect(document.querySelectorAll('#booster-skins-badge-style')).toHaveLength(1);
    expect(document.getElementById('booster-skins-badge-style')!.textContent)
      .toContain('.booster-skins-badge');
    // Pinned to the right edge of Steam's flex price bar.
    expect(document.getElementById('booster-skins-badge-style')!.textContent)
      .toMatch(/\.booster-skins-badge\s*\{[^}]*margin-left:\s*auto/);
    // Text is white, matching the white logo.
    expect(document.getElementById('booster-skins-badge-style')!.textContent)
      .toMatch(/\.booster-skins-badge\s*\{[^}]*\bcolor:\s*#(fff|ffffff)\b/i);
    // Solid brand green, same as the top-up header button.
    expect(document.getElementById('booster-skins-badge-style')!.textContent)
      .toMatch(/\.booster-skins-badge\s*\{[^}]*background:\s*#34a37b\b/i);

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
