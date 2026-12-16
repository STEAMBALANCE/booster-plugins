import { test, expect } from 'bun:test';
import { LL } from '../src/i18n';

test('skins strings are generated from strings/ru.json', () => {
  expect(LL.skins.buy()).toBe('Купить');
  expect(LL.skins.badge_text({ price: '6 800' })).toBe('от 6 800 ₽');
  expect(LL.skins.price_changed({ old: '6 800', new: '7 020' })).toContain('7 020');
  expect(LL.general.product_display_name()).toBe('SteamBooster');
});
