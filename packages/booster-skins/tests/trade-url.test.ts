// The trade URL is the one piece of user state the buy flow needs and the
// backend never returns. Parsing stays conservative: only the exact
// partner/token shape is accepted, the value is cached per SteamID64, and the
// URL/token must never reach a log.

import type { ConfigsApi } from '@steambalance/booster-framework/api-types';
import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import {
  createTradeUrlService, parseTradeUrlFromHtml, TRADE_URL_RE,
} from '../src/lib/trade-url';
import { TRADE_PRIVACY_URL } from '../src/urls';

const steamId = '76561198000000001';
const tradeUrl = 'https://steamcommunity.com/tradeoffer/new/?partner=123456789&token=AbCdEf-1';

/** The privacy page markup: the value is HTML-escaped, as Steam serves it. */
const html = `<html><body><input type="text" id="trade_offer_access_url" value="https://steamcommunity.com/tradeoffer/new/?partner=123456789&amp;token=AbCdEf-1"></body></html>`;

function page(value: string): string {
  return `<input type="text" id="trade_offer_access_url" value="${value}">`;
}

function loginPage(): string {
  return '<html><body><div class="login">Sign in</div></body></html>';
}

interface FakeFetchOptions {
  html?: string;
  ok?: boolean;
  status?: number;
  throws?: boolean;
}

function fakeFetch(options: FakeFetchOptions = {}) {
  let calls = 0;
  const seen: { url: string; init?: RequestInit }[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    calls += 1;
    seen.push({ url, init });
    if (options.throws) throw new Error('offline');
    return {
      ok: options.ok ?? true,
      status: options.status ?? 200,
      text: async () => options.html ?? '',
    };
  }) as unknown as typeof fetch;
  return { impl, calls: () => calls, seen };
}

function fakeConfigs(initial?: Record<string, string>) {
  const data = new Map<string, unknown>();
  if (initial) data.set('trade_urls', initial);
  const writes: unknown[] = [];
  const readNames: string[] = [];
  const configs = {
    async read<T>(name: string): Promise<T | null> {
      readNames.push(name);
      return data.has(name) ? data.get(name) as T : null;
    },
    async write<T>(name: string, value: T): Promise<void> {
      writes.push(value);
      data.set(name, value);
    },
  };
  return {
    configs: configs as Pick<ConfigsApi, 'read' | 'write'>,
    data,
    writes,
    readNames,
  };
}

describe('parseTradeUrlFromHtml', () => {
  test('parses the privacy input and decodes &amp;', () => {
    expect(parseTradeUrlFromHtml(html)).toBe(tradeUrl);
  });

  test('uses DOMParser when the environment provides one', () => {
    const win = new Window();
    const target = globalThis as { DOMParser?: unknown };
    const previous = target.DOMParser;
    target.DOMParser = win.DOMParser;
    try {
      expect(parseTradeUrlFromHtml(html)).toBe(tradeUrl);
      expect(parseTradeUrlFromHtml(loginPage())).toBeNull();
    } finally {
      target.DOMParser = previous;
    }
  });

  test('accepts reordered attributes and single quotes in the fallback', () => {
    const markup = `<input value='https://steamcommunity.com/tradeoffer/new/?partner=42&amp;token=Tok_1' id='trade_offer_access_url'>`;
    expect(parseTradeUrlFromHtml(markup)).toBe(
      'https://steamcommunity.com/tradeoffer/new/?partner=42&token=Tok_1',
    );
  });

  test('trims surrounding whitespace before validating', () => {
    expect(parseTradeUrlFromHtml(page(` ${tradeUrl} `))).toBe(tradeUrl);
  });

  test('rejects wrong token/order, http, extra params, and overlong urls', () => {
    expect(parseTradeUrlFromHtml(
      page('https://steamcommunity.com/tradeoffer/new/?token=x&partner=1'),
    )).toBeNull();
    expect(parseTradeUrlFromHtml(
      page('https://steamcommunity.com/tradeoffer/new/?partner=1&token=a%20b'),
    )).toBeNull();
    expect(parseTradeUrlFromHtml(
      page('http://steamcommunity.com/tradeoffer/new/?partner=1&token=a'),
    )).toBeNull();
    expect(parseTradeUrlFromHtml(
      page('https://steamcommunity.com/tradeoffer/new/?partner=1&token=a&extra=1'),
    )).toBeNull();
    expect(parseTradeUrlFromHtml(
      page('https://steamcommunity.com/tradeoffer/new/?partner=1'),
    )).toBeNull();
    expect(parseTradeUrlFromHtml(
      page('https://example.com/tradeoffer/new/?partner=1&token=a'),
    )).toBeNull();
    // Valid shape but past the 99-char limit the backend enforces.
    expect(parseTradeUrlFromHtml(
      page(`https://steamcommunity.com/tradeoffer/new/?partner=1&token=${'a'.repeat(60)}`),
    )).toBeNull();
  });

  test('returns null for a login page, an empty field, or missing markup', () => {
    expect(parseTradeUrlFromHtml(loginPage())).toBeNull();
    expect(parseTradeUrlFromHtml(page(''))).toBeNull();
    expect(parseTradeUrlFromHtml('')).toBeNull();
  });
});

describe('TRADE_URL_RE', () => {
  test('matches only the exact partner-then-token shape', () => {
    expect(TRADE_URL_RE.test(tradeUrl)).toBe(true);
    expect(TRADE_URL_RE.test(tradeUrl.replace('&token=', '&token=x&token='))).toBe(false);
    expect(TRADE_URL_RE.test(tradeUrl.replace('https:', 'http:'))).toBe(false);
  });
});

describe('createTradeUrlService', () => {
  test('caches per steam id and does not fetch twice', async () => {
    const cfg = fakeConfigs();
    const fetchImpl = fakeFetch({ html });
    const svc = createTradeUrlService({ configs: cfg.configs, fetchImpl: fetchImpl.impl });

    expect(await svc.get(steamId)).toBe(tradeUrl);
    expect(await svc.get(steamId)).toBe(tradeUrl);

    expect(fetchImpl.calls()).toBe(1);
    expect(cfg.data.get('trade_urls')).toEqual({ [steamId]: tradeUrl });
    expect(fetchImpl.seen[0]?.url).toBe(TRADE_PRIVACY_URL);
    expect(fetchImpl.seen[0]?.init?.credentials).toBe('same-origin');
    expect(fetchImpl.seen[0]?.init?.redirect).toBe('follow');
  });

  test('keeps one cache entry per steam id', async () => {
    const cfg = fakeConfigs({ '111': tradeUrl });
    const other = 'https://steamcommunity.com/tradeoffer/new/?partner=9&token=Other-2';
    const fetchImpl = fakeFetch({ html: page(other.replace('&', '&amp;')) });
    const svc = createTradeUrlService({ configs: cfg.configs, fetchImpl: fetchImpl.impl });

    expect(await svc.get('111')).toBe(tradeUrl);
    expect(fetchImpl.calls()).toBe(0);

    expect(await svc.get('222')).toBe(other);
    expect(cfg.data.get('trade_urls')).toEqual({ '111': tradeUrl, '222': other });
  });

  test('invalidate forces the next get to fetch again', async () => {
    const cfg = fakeConfigs();
    const fetchImpl = fakeFetch({ html });
    const svc = createTradeUrlService({ configs: cfg.configs, fetchImpl: fetchImpl.impl });

    expect(await svc.get(steamId)).toBe(tradeUrl);
    await svc.invalidate(steamId);
    expect(cfg.data.get('trade_urls')).toEqual({});
    expect(await svc.get(steamId)).toBe(tradeUrl);
    expect(fetchImpl.calls()).toBe(2);
  });

  test('invalidate only drops the given steam id', async () => {
    const other = 'https://steamcommunity.com/tradeoffer/new/?partner=9&token=Other-2';
    const cfg = fakeConfigs({ '111': tradeUrl, '222': other });
    const svc = createTradeUrlService({
      configs: cfg.configs,
      fetchImpl: fakeFetch({ html }).impl,
    });

    await svc.invalidate('111');
    expect(cfg.data.get('trade_urls')).toEqual({ '222': other });
  });

  test('login page / missing field returns null and is not cached', async () => {
    const cfg = fakeConfigs();
    const fetchImpl = fakeFetch({ html: loginPage() });
    const svc = createTradeUrlService({ configs: cfg.configs, fetchImpl: fetchImpl.impl });

    expect(await svc.get(steamId)).toBeNull();
    expect(cfg.writes).toEqual([]);

    // Nothing was cached, so the next click retries the fetch.
    expect(await svc.get(steamId)).toBeNull();
    expect(fetchImpl.calls()).toBe(2);
  });

  test('a valid URL without a steam id is returned but not cached', async () => {
    const cfg = fakeConfigs();
    const fetchImpl = fakeFetch({ html });
    const svc = createTradeUrlService({ configs: cfg.configs, fetchImpl: fetchImpl.impl });

    expect(await svc.get(null)).toBe(tradeUrl);
    expect(fetchImpl.calls()).toBe(1);
    expect(cfg.writes).toEqual([]);
    expect(cfg.readNames).toEqual([]);
  });

  test('invalidate without a steam id is a no-op', async () => {
    const cfg = fakeConfigs({ '111': tradeUrl });
    const svc = createTradeUrlService({
      configs: cfg.configs,
      fetchImpl: fakeFetch({ html }).impl,
    });

    await svc.invalidate(null);
    expect(cfg.writes).toEqual([]);
    expect(cfg.data.get('trade_urls')).toEqual({ '111': tradeUrl });
  });

  test('fetch failure, non-ok response, and invalid token all yield null', async () => {
    const failures = [
      fakeFetch({ throws: true }),
      fakeFetch({ ok: false, status: 500, html }),
      fakeFetch({ html: page('https://steamcommunity.com/tradeoffer/new/?partner=1&token=a%20b') }),
    ];

    for (const fetchImpl of failures) {
      const cfg = fakeConfigs();
      const svc = createTradeUrlService({ configs: cfg.configs, fetchImpl: fetchImpl.impl });
      expect(await svc.get(steamId)).toBeNull();
      expect(cfg.writes).toEqual([]);
    }
  });

  test('a cached but invalid value is ignored and refetched', async () => {
    const cfg = fakeConfigs({ [steamId]: 'http://steamcommunity.com/tradeoffer/new/?partner=1&token=a' });
    const fetchImpl = fakeFetch({ html });
    const svc = createTradeUrlService({ configs: cfg.configs, fetchImpl: fetchImpl.impl });

    expect(await svc.get(steamId)).toBe(tradeUrl);
    expect(fetchImpl.calls()).toBe(1);
    expect(cfg.data.get('trade_urls')).toEqual({ [steamId]: tradeUrl });
  });

  test('a rejected config write still returns the fetched url', async () => {
    const cfg = fakeConfigs();
    const failing: Pick<ConfigsApi, 'read' | 'write'> = {
      read: cfg.configs.read,
      write: async () => {
        throw new Error('disk full');
      },
    };
    const svc = createTradeUrlService({
      configs: failing,
      fetchImpl: fakeFetch({ html }).impl,
    });

    expect(await svc.get(steamId)).toBe(tradeUrl);
  });
});
