import { test, expect } from 'bun:test';
import { SKINS_URL_PATTERNS } from '../src/url-patterns';

const hit = (u: string) => SKINS_URL_PATTERNS.some((p) => new RegExp(p).test(u));

test('matches the whole community site and rejects suffix attacks', () => {
  expect(hit('https://steamcommunity.com/market/search?appid=730')).toBe(true);
  expect(hit('https://steamcommunity.com/market/listings/730/AK-47')).toBe(true);
  expect(hit('https://steamcommunity.com/')).toBe(true);
  expect(hit('https://steamcommunity.com.evil.com/market/')).toBe(false);
  expect(hit('https://store.steampowered.com/market/')).toBe(false);
});
