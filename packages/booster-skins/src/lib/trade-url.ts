// The trade URL lives only in the user's Steam session, never in our backend.
// The same-origin privacy page is the one place to read it, so this service
// fetches it once and caches it per SteamID64 — switching accounts must never
// reuse another user's token.
//
// Parsing is deliberately strict (exact partner-then-token order, <= 99 chars)
// to match the backend. Every failure path returns null and leaves the cache
// untouched; the URL and its token are never logged.

import type { ConfigsApi } from '@steambalance/booster-framework/api-types';
import { TRADE_PRIVACY_URL } from '../urls';

const CONFIG_NAME = 'trade_urls';
const INPUT_ID = 'trade_offer_access_url';
const MAX_URL_LENGTH = 99;

/** Exact shape the backend accepts: partner first, then token, no extras. */
export const TRADE_URL_RE =
  /^https:\/\/steamcommunity\.com\/tradeoffer\/new\/\?partner=\d+&token=[\w-]+$/;

export interface TradeUrlService {
  get(steamId: string | null): Promise<string | null>;
  invalidate(steamId: string | null): Promise<void>;
}

export interface TradeUrlDeps {
  configs: Pick<ConfigsApi, 'read' | 'write'>;
  fetchImpl?: typeof fetch;
}

type UrlMap = Record<string, string>;

const INPUT_TAG_RE = /<input\b[^>]*>/gi;
const ID_ATTR_RE = new RegExp(`(?:^|\\s)id\\s*=\\s*["']${INPUT_ID}["']`, 'i');
const VALUE_ATTR_RE = /(?:^|\s)value\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Trim, enforce the length cap, then the exact backend regex. */
function normalizeTradeUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (value.length === 0 || value.length > MAX_URL_LENGTH) return null;
  return TRADE_URL_RE.test(value) ? value : null;
}

function decodeHtmlValue(value: string): string {
  return value.replace(/&amp;/g, '&');
}

function valueFromDom(html: string): string | null {
  if (typeof DOMParser === 'undefined') return null;
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const input = doc.getElementById(INPUT_ID) as { value?: unknown } | null;
    return typeof input?.value === 'string' ? input.value : null;
  } catch {
    return null;
  }
}

/** Regex fallback for environments without DOMParser (tests, plain Bun). */
function valueFromMarkup(html: string): string | null {
  INPUT_TAG_RE.lastIndex = 0;
  let tag: RegExpExecArray | null;
  while ((tag = INPUT_TAG_RE.exec(html)) !== null) {
    const markup = tag[0];
    if (!ID_ATTR_RE.test(markup)) continue;
    const value = VALUE_ATTR_RE.exec(markup);
    if (!value) return null;
    return decodeHtmlValue(value[1] ?? value[2] ?? '');
  }
  return null;
}

/** Extract the trade URL from the privacy page HTML, or null. */
export function parseTradeUrlFromHtml(html: string): string | null {
  if (typeof html !== 'string' || html.length === 0) return null;
  const fromDom = valueFromDom(html);
  if (fromDom !== null) return normalizeTradeUrl(fromDom);
  return normalizeTradeUrl(valueFromMarkup(html));
}

interface CacheRead {
  /** False when the config bridge itself failed; such a read must not be
   *  overwritten, or other accounts' entries would be lost. */
  ok: boolean;
  map: UrlMap;
}

async function readCache(configs: TradeUrlDeps['configs']): Promise<CacheRead> {
  try {
    const raw = await configs.read<unknown>(CONFIG_NAME);
    if (!isRecord(raw)) return { ok: true, map: {} };
    const map: UrlMap = {};
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === 'string') map[key] = value;
    }
    return { ok: true, map };
  } catch {
    return { ok: false, map: {} };
  }
}

/** Caching is best effort: a write failure must not blank the fetched URL. */
async function writeCache(configs: TradeUrlDeps['configs'], map: UrlMap): Promise<void> {
  try {
    await configs.write(CONFIG_NAME, map);
  } catch {
    // Cache miss next time; the privacy page is re-fetched.
  }
}

async function fetchTradeUrl(fetchImpl: typeof fetch | null): Promise<string | null> {
  if (!fetchImpl) return null;
  try {
    const response = await fetchImpl(TRADE_PRIVACY_URL, {
      credentials: 'same-origin',
      redirect: 'follow',
    });
    if (!response || !response.ok) return null;
    return parseTradeUrlFromHtml(await response.text());
  } catch {
    return null;
  }
}

export function createTradeUrlService(deps: TradeUrlDeps): TradeUrlService {
  const configs = deps.configs;
  const fetchImpl = deps.fetchImpl
    ?? (typeof fetch === 'function' ? fetch : null);

  function idOrNull(steamId: string | null): string | null {
    return typeof steamId === 'string' && steamId.length > 0 ? steamId : null;
  }

  async function get(steamId: string | null): Promise<string | null> {
    const id = idOrNull(steamId);
    let cache: CacheRead | null = null;

    if (id !== null) {
      cache = await readCache(configs);
      if (cache.ok) {
        const cached = normalizeTradeUrl(cache.map[id]);
        if (cached !== null) return cached;
      }
    }

    const url = await fetchTradeUrl(fetchImpl);
    if (url !== null && id !== null) {
      // Re-read only if the first read failed, so a fresh entry joins the
      // existing map instead of replacing it.
      const writeBase = cache?.ok ? cache : await readCache(configs);
      if (writeBase.ok) {
        writeBase.map[id] = url;
        await writeCache(configs, writeBase.map);
      }
    }
    return url;
  }

  async function invalidate(steamId: string | null): Promise<void> {
    const id = idOrNull(steamId);
    if (id === null) return;
    const cache = await readCache(configs);
    if (!cache.ok) return;
    delete cache.map[id];
    await writeCache(configs, cache.map);
  }

  return { get, invalidate };
}
