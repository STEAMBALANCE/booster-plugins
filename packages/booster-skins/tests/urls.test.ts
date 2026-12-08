import { test, expect } from 'bun:test';
import {
  SERVICES_SKINS_API, MARKET_SUMMARY_API, MARKET_LOTS_API, PAYMENTS_API, TRADE_PRIVACY_URL,
} from '../src/urls';

test('business endpoints resolve to the production front', () => {
  expect(SERVICES_SKINS_API).toBe('https://steambalance.cc/api/services/skins');
  expect(MARKET_SUMMARY_API).toBe('https://steambalance.cc/api/booster/market/summary');
  expect(MARKET_LOTS_API).toBe('https://steambalance.cc/api/booster/market/lots');
  expect(PAYMENTS_API).toBe('https://steambalance.cc/api/payments');
  expect(TRADE_PRIVACY_URL).toBe('https://steamcommunity.com/my/tradeoffers/privacy');
});
