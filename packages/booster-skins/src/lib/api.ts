// sb.net client for the skins backend. Every method parses the unknown JSON
// envelope into the types in ./types.ts and degrades to a documented fallback:
// - getPaymentId / getServiceItems → null
// - getSummary → null (transport / non-ok / bad envelope); `{}` and absent
//   names mean the backend answered and has no lots for them. Large name
//   lists are split into several requests (URL length), a few in flight at
//   a time; a rate-limited (429) request is waited out and asked again.
// - getMinPrice → null (no lots, catalog off, any failure); whole rubles
// - getLots → null
// - createOrder never throws; it returns a discriminated CreateOrderOutcome.
//
// POST is never retried: one click is one order and there is no idempotency
// key, so a timed-out create must surface as `transport` to the caller.

import type { NetApi, NetResponse } from '@steambalance/booster-framework/api-types';
import {
  MARKET_LOTS_API, MARKET_MIN_PRICE_API, MARKET_SUMMARY_API, PAYMENTS_API, SERVICES_SKINS_API,
} from '../urls';
import type {
  BusinessErrorCode, CreateOrderOutcome, LotsPage, ServiceItems, SkinLot, SkinSticker,
  SkinsApi, SummaryEntry,
} from './types';

const BUSINESS_ERROR_CODES: ReadonlySet<string> = new Set<BusinessErrorCode>([
  'item_unavailable', 'price_changed', 'trade_url_invalid',
  'cannot_buy', 'temporarily_unavailable', 'game_mismatch',
]);

const JSON_HEADERS = { Accept: 'application/json' } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNullableNumber(value: unknown): number | null {
  return isFiniteNumber(value) ? value : null;
}

/** Only absolute https URLs survive — callers assign these to `img.src`. */
function asHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

function isBusinessErrorCode(value: unknown): value is BusinessErrorCode {
  return typeof value === 'string' && BUSINESS_ERROR_CODES.has(value);
}

function transportMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return typeof error === 'string' && error ? error : 'network error';
}

/** Exactly the form the backend promises; the HEX is the viewer's input. */
export const INSPECT_LINK_RE = /^steam:\/\/run\/730\/\/\+csgo_econ_action_preview%20([0-9A-F]{16,})$/;
/** Far above any real inspect payload; keeps junk out of URLs. */
const MAX_INSPECT_LINK = 4096;

function asInspectLink(value: unknown): string | null {
  return typeof value === 'string' && value.length <= MAX_INSPECT_LINK && INSPECT_LINK_RE.test(value)
    ? value
    : null;
}

function asNonNegativeInt(value: unknown): number | null {
  return isFiniteNumber(value) && Number.isInteger(value) && value >= 0 ? value : null;
}

function asUnit(value: unknown): number | null {
  return isFiniteNumber(value) && value >= 0 && value <= 1 ? value : null;
}

/** Steam caps name tags at 20 characters; anything far longer is not one. */
const MAX_NAMETAG = 64;

/** Seller-controlled text: only ever rendered through textContent. */
function asNametag(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length > 0 && text.length <= MAX_NAMETAG ? text : null;
}

const STICKER_TYPES: ReadonlySet<string> = new Set(['sticker', 'patch', 'keychain']);

function toStickers(raw: unknown): SkinSticker[] {
  if (!Array.isArray(raw)) return [];
  const stickers: SkinSticker[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const type = typeof entry['type'] === 'string' && STICKER_TYPES.has(entry['type'])
      ? entry['type'] as SkinSticker['type']
      : 'sticker';
    const sticker: SkinSticker = {
      type,
      img: asHttpsUrl(entry['img']),
      marketHashName: asNullableString(entry['market_hash_name']),
    };
    // Optional fields: copied only when the backend sent a valid value, so an
    // older backend's lot keeps exactly its old shape.
    const extra: Record<string, number | null> = {
      slot: asNonNegativeInt(entry['slot']),
      wear: asUnit(entry['wear']),
      stickerId: asNonNegativeInt(entry['sticker_id']),
      keychainId: asNonNegativeInt(entry['keychain_id']),
      pattern: asNonNegativeInt(entry['pattern']),
      highlightReel: asNonNegativeInt(entry['highlight_reel']),
      scale: asNullableNumber(entry['scale']),
      rotation: asNullableNumber(entry['rotation']),
      offsetX: asNullableNumber(entry['offset_x']),
      offsetY: asNullableNumber(entry['offset_y']),
      offsetZ: asNullableNumber(entry['offset_z']),
    };
    for (const [key, value] of Object.entries(extra)) {
      if (value !== null) (sticker as unknown as Record<string, unknown>)[key] = value;
    }
    stickers.push(sticker);
  }
  return stickers;
}

/** Parse one lot from the backend. Missing `item_id`/`price_rub` → null;
 *  every optional field is validated or coerced and unknown keys are dropped. */
export function toSkinLot(raw: unknown): SkinLot | null {
  if (!isRecord(raw)) return null;

  const rawItemId = raw['item_id'];
  const itemId = isFiniteNumber(rawItemId)
    ? String(rawItemId)
    : isNonEmptyString(rawItemId) ? rawItemId : null;
  const priceRub = raw['price_rub'];
  if (itemId === null || !isFiniteNumber(priceRub)) return null;

  return {
    itemId,
    float: asNullableString(raw['float']),
    paintseed: asNullableNumber(raw['paintseed']),
    paintindex: asNullableNumber(raw['paintindex']),
    phase: asNullableString(raw['phase']),
    stickers: toStickers(raw['stickers']),
    img: asHttpsUrl(raw['img']),
    rarityColor: asNullableString(raw['rarity_color']),
    priceRub,
    inspectLink: asInspectLink(raw['inspect_link']),
    defindex: asNonNegativeInt(raw['defindex']),
    nametag: asNametag(raw['nametag']),
    stattrakKills: asNonNegativeInt(raw['stattrak_kills']),
    tickets: asNonNegativeInt(raw['tickets']),
  };
}

type JsonResult = { ok: true; value: unknown } | { ok: false };

async function readJson(response: NetResponse): Promise<JsonResult> {
  try {
    return { ok: true, value: await response.json() };
  } catch {
    return { ok: false };
  }
}

interface GetResult {
  response: NetResponse;
  body: unknown;
}

async function getJson(net: NetApi, url: string): Promise<GetResult | null> {
  let response: NetResponse;
  try {
    response = await net.fetch(url, { method: 'GET', headers: { ...JSON_HEADERS } });
  } catch {
    return null;
  }
  const parsed = await readJson(response);
  if (!parsed.ok) return null;
  return { response, body: parsed.value };
}

/** Most names per summary request. */
export const SUMMARY_MAX_NAMES = 100;
/** Budget for the encoded `names[]` part of one summary URL. The backend
 *  answers 414 somewhere above ~9 KB; long sticker names reach that well
 *  before SUMMARY_MAX_NAMES. */
export const SUMMARY_MAX_QUERY_CHARS = 5000;

/** Split names into requests within both limits, order preserved. */
export function chunkNames(names: readonly string[]): string[][] {
  const chunks: string[][] = [];
  let current: string[] = [];
  let size = 0;
  for (const name of names) {
    const cost = new URLSearchParams({ 'names[]': name }).toString().length + 1;
    if (current.length > 0
      && (current.length >= SUMMARY_MAX_NAMES || size + cost > SUMMARY_MAX_QUERY_CHARS)) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(name);
    size += cost;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function successEnvelope(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body) || body['success'] !== true) return null;
  return body;
}

/** Summary requests one client keeps in flight. One CS2 row asks for every
 *  version of its group (~15 names), so a page of rows is several requests
 *  and the filter's scan many more, while the backend rate-limits a client
 *  (about 60 requests a minute, 429 beyond): a burst only buys 429s. */
export const SUMMARY_MAX_IN_FLIGHT = 3;
/** How many times a rate-limited (429) summary chunk is asked again before
 *  the summary counts as failed. */
export const SUMMARY_RATE_LIMIT_RETRIES = 4;
/** Pause after a 429 without Retry-After: doubles per retry of a chunk. */
const RATE_LIMIT_BASE_MS = 5000;
const RATE_LIMIT_MAX_MS = 30_000;

const HTTP_TOO_MANY_REQUESTS = 429;

export interface SkinsApiOptions {
  /** Seam for the rate-limit pause. */
  sleep?: (ms: number) => Promise<void>;
  /** Seam: summary requests in flight at once (SUMMARY_MAX_IN_FLIGHT). */
  maxInFlight?: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Retry-After in whole seconds (the only form a JSON API sends), in ms. */
function retryAfterMs(response: NetResponse): number | null {
  for (const [key, value] of Object.entries(response.headers ?? {})) {
    if (key.toLowerCase() !== 'retry-after') continue;
    const seconds = Number(value);
    return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, RATE_LIMIT_MAX_MS * 2) : null;
  }
  return null;
}

/**
 * Paces one client's summary requests: at most `maxInFlight` at a time, and
 * a 429 pauses every summary request of the client (not just the one that
 * hit it) before the chunk is asked again — the limit is the client's, so a
 * sibling request would only collect another 429.
 */
function createSummaryLimiter(net: NetApi, options: SkinsApiOptions) {
  const sleep = options.sleep ?? defaultSleep;
  const maxInFlight = Math.max(1, options.maxInFlight ?? SUMMARY_MAX_IN_FLIGHT);
  let active = 0;
  const queue: (() => void)[] = [];
  let pause: Promise<void> | null = null;

  async function acquire(): Promise<void> {
    if (active < maxInFlight) {
      active += 1;
      return;
    }
    // The releasing request hands its slot over: `active` stays as is.
    await new Promise<void>((resolve) => queue.push(resolve));
  }

  function release(): void {
    const next = queue.shift();
    if (next) next();
    else active -= 1;
  }

  /** One pause at a time: concurrent 429s join the pause already running. */
  function pauseFor(ms: number): Promise<void> {
    pause ??= sleep(ms).finally(() => { pause = null; });
    return pause;
  }

  /** The chunk's JSON body; null = transport failure, non-JSON, or a limit
   *  that did not lift within SUMMARY_RATE_LIMIT_RETRIES pauses. */
  return async function fetchSummary(url: string, signal?: AbortSignal): Promise<GetResult | null> {
    for (let attempt = 0; ; attempt += 1) {
      // Keep the shared cooldown for active pages, but never retry or
      // start a queued chunk for a page that has already gone away.
      if (signal?.aborted) return null;
      while (pause) await pause;
      if (signal?.aborted) return null;
      await acquire();
      let response: NetResponse;
      let limited: Promise<void> | null = null;
      try {
        // A 429 may have come in while this request was queued.
        while (pause) await pause;
        if (signal?.aborted) return null;
        try {
          response = await net.fetch(url, { method: 'GET', headers: { ...JSON_HEADERS } });
        } catch {
          return null;
        }
        if (response.status === HTTP_TOO_MANY_REQUESTS && attempt < SUMMARY_RATE_LIMIT_RETRIES) {
          // Set before the slot is released, so no queued request slips out.
          limited = pauseFor(retryAfterMs(response)
            ?? Math.min(RATE_LIMIT_BASE_MS * 2 ** attempt, RATE_LIMIT_MAX_MS));
        }
      } finally {
        release();
      }
      if (limited) {
        await limited;
        continue;
      }
      if (response.status === HTTP_TOO_MANY_REQUESTS) return null;
      const parsed = await readJson(response);
      return parsed.ok ? { response, body: parsed.value } : null;
    }
  };
}

export function createSkinsApi(net: NetApi, options: SkinsApiOptions = {}): SkinsApi {
  const fetchSummary = createSummaryLimiter(net, options);
  return {
    async getPaymentId(): Promise<string | null> {
      const got = await getJson(net, PAYMENTS_API);
      if (!got || !got.response.ok) return null;
      const body = successEnvelope(got.body);
      if (!body || !Array.isArray(body['data'])) return null;

      for (const entry of body['data']) {
        if (!isRecord(entry)) continue;
        // `type` is the boosted key; `value` is the unboosted fallback.
        const candidate = isNonEmptyString(entry['type'])
          ? entry['type']
          : isNonEmptyString(entry['value']) ? entry['value'] : null;
        if (candidate === null) continue;
        // Card must never reach a skins order.
        if (candidate.endsWith('-card')) continue;
        if (candidate.endsWith('-sbp')) return candidate;
      }
      return null;
    },

    async getServiceItems(paymentId: string): Promise<ServiceItems | null> {
      const query = new URLSearchParams({ paymentId }).toString();
      const got = await getJson(net, `${SERVICES_SKINS_API}?${query}`);
      if (!got || !got.response.ok) return null;
      const body = successEnvelope(got.body);
      if (!body || !isRecord(body['data'])) return null;

      const items = body['data']['items'];
      if (!Array.isArray(items)) return null;
      // One item per game; the backend sorts by position, so the first wins.
      // An inactive item means the game is switched off.
      const result: ServiceItems = {};
      for (const item of items) {
        if (!isRecord(item) || !isFiniteNumber(item['id']) || item['is_active'] !== true) continue;
        const appid = item['appid'];
        if ((appid === 730 || appid === 570) && result[appid] === undefined) result[appid] = item['id'];
      }
      return Object.keys(result).length > 0 ? result : null;
    },

    async getSummary(appid, names, paymentId, signal): Promise<Record<string, SummaryEntry> | null> {
      const unique = [...new Set(names)];
      if (unique.length === 0) return {};
      const parts = await Promise.all(chunkNames(unique).map(async (chunk) => {
        const params = new URLSearchParams();
        params.set('appid', String(appid));
        for (const name of chunk) params.append('names[]', name);
        params.set('payment_id', paymentId);

        const got = await fetchSummary(`${MARKET_SUMMARY_API}?${params.toString()}`, signal);
        if (!got || !got.response.ok) return null;
        const body = successEnvelope(got.body);
        if (!body || !isRecord(body['data'])) return null;
        return body['data'];
      }));

      const summary: Record<string, SummaryEntry> = {};
      for (const data of parts) {
        // One failed chunk fails the call: the caller cannot tell its names
        // apart from names that genuinely have no lots.
        if (data === null) return null;
        for (const [name, entry] of Object.entries(data)) {
          if (!isRecord(entry)) continue;
          const minPriceRub = entry['min_price_rub'];
          const count = entry['count'];
          if (!isFiniteNumber(minPriceRub) || !isFiniteNumber(count)) continue;
          summary[name] = { minPriceRub, count };
        }
      }
      return summary;
    },

    async getMinPrice(appid, paymentId): Promise<number | null> {
      // payment_id is required: the backend's default method may not exist.
      const params = new URLSearchParams({ appid: String(appid), payment_id: paymentId });
      const got = await getJson(net, `${MARKET_MIN_PRICE_API}?${params.toString()}`);
      if (!got || !got.response.ok) return null;
      const body = successEnvelope(got.body);
      if (!body || !isRecord(body['data'])) return null;
      const min = body['data']['min_price_rub'];
      return isFiniteNumber(min) && min > 0 ? min : null;
    },

    async getLots(appid, name, page, paymentId): Promise<LotsPage | null> {
      const params = new URLSearchParams({
        appid: String(appid),
        name,
        page: String(page),
        payment_id: paymentId,
      });

      const got = await getJson(net, `${MARKET_LOTS_API}?${params.toString()}`);
      if (!got || !got.response.ok) return null;
      const body = successEnvelope(got.body);
      if (!body || !isRecord(body['data'])) return null;

      const data = body['data'];
      if (!Array.isArray(data['items'])) return null;

      const items: SkinLot[] = [];
      for (const raw of data['items']) {
        const lot = toSkinLot(raw);
        if (lot) items.push(lot);
      }
      return {
        items,
        page: isFiniteNumber(data['page']) ? data['page'] : page,
        hasMore: data['has_more'] === true,
      };
    },

    async createOrder(input): Promise<CreateOrderOutcome> {
      const payload = JSON.stringify({
        itemId: input.itemId,
        paymentId: input.paymentId,
        account: input.tradeUrl,
        lot_id: input.lotId,
        price_rub: input.priceRub,
      });

      let response: NetResponse;
      try {
        response = await net.fetch(SERVICES_SKINS_API, {
          method: 'POST',
          headers: { ...JSON_HEADERS, 'Content-Type': 'application/json' },
          body: payload,
        });
      } catch (error) {
        return { kind: 'transport', message: transportMessage(error) };
      }

      const parsed = await readJson(response);
      if (!parsed.ok) {
        // No retry: a 2xx with an unreadable body has an unknown order state.
        return response.ok
          ? { kind: 'transport', message: 'invalid response' }
          : { kind: 'http', status: response.status, message: null };
      }

      const envelope = isRecord(parsed.value) ? parsed.value : {};
      const message = isNonEmptyString(envelope['message'])
        ? envelope['message']
        : null;

      if (!response.ok) {
        return { kind: 'http', status: response.status, message };
      }

      if (envelope['success'] !== true) {
        if (isBusinessErrorCode(envelope['error'])) {
          const business: Extract<CreateOrderOutcome, { kind: 'business' }> = {
            kind: 'business', code: envelope['error'], message,
          };
          // `data.price_rub` is populated only for price_changed.
          const data = isRecord(envelope['data']) ? envelope['data'] : {};
          if (business.code === 'price_changed' && isFiniteNumber(data['price_rub'])) {
            business.priceRub = data['price_rub'];
          }
          return business;
        }
        // Unknown 200 failure: surface it like any other HTTP refusal.
        return { kind: 'http', status: response.status, message };
      }

      // Success lives at the top level on current prod; the nested `data`
      // shape is accepted as a fallback.
      const data = isRecord(envelope['data']) ? envelope['data'] : {};
      const redirectUrl = isNonEmptyString(envelope['redirectUrl'])
        ? envelope['redirectUrl']
        : isNonEmptyString(data['redirectUrl']) ? data['redirectUrl'] : null;
      if (redirectUrl === null) {
        return { kind: 'transport', message: 'missing redirect url' };
      }
      const uid = isNonEmptyString(envelope['uid'])
        ? envelope['uid']
        : isNonEmptyString(data['uid']) ? data['uid'] : '';

      return { kind: 'ok', redirectUrl, uid };
    },
  };
}
