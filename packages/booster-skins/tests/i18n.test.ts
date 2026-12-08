import { test, expect } from 'bun:test';
import { LL } from '../src/i18n';

test('skins strings are generated from strings/ru.json', () => {
  expect(LL.skins.buy()).toBe('Купить');
  expect(LL.skins.badge_text({ price: 6800 })).toContain('6');
  expect(LL.skins.price_changed({ old: 6800, new: 7020 })).toContain('7020');
  expect(LL.general.product_display_name()).toBe('SteamBooster');
});
