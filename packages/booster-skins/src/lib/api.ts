// sb.net client for the skins backend. Every method parses the unknown JSON
// envelope into the types in ./types.ts and degrades to a documented fallback:
// - getPaymentId / getServiceItem → null
// - getSummary → {} (the page renders no badge)
// - getLots → null
// - createOrder never throws; it returns a discriminated CreateOrderOutcome.
//
// POST is never retried: one click is one order and there is no idempotency
// key, so a timed-out create must surface as `transport` to the caller.

import type { NetApi, NetResponse } from '@steambalance/booster-framework/api-types';
import {
  MARKET_LOTS_API, MARKET_SUMMARY_API, PAYMENTS_API, SERVICES_SKINS_API,
} from '../urls';
import type {
  BusinessErrorCode, CreateOrderOutcome, LotsPage, SkinLot, SkinSticker,
  SkinsApi, SummaryEntry,
} from './types';

const BUSINESS_ERROR_CODES: ReadonlySet<string> = new Set<BusinessErrorCode>([
  'item_unavailable', 'price_changed', 'trade_url_invalid',
  'cannot_buy', 'temporarily_unavailable',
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

function toStickers(raw: unknown): SkinSticker[] {
  if (!Array.isArray(raw)) return [];
  const stickers: SkinSticker[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    stickers.push({
      img: asHttpsUrl(entry['img']),
      marketHashName: asNullableString(entry['market_hash_name']),
    });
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

function successEnvelope(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body) || body['success'] !== true) return null;
  return body;
}

export function createSkinsApi(net: NetApi): SkinsApi {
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

    async getServiceItem(paymentId: string): Promise<number | null> {
      const query = new URLSearchParams({ paymentId }).toString();
      const got = await getJson(net, `${SERVICES_SKINS_API}?${query}`);
      if (!got || !got.response.ok) return null;
      const body = successEnvelope(got.body);
      if (!body || !isRecord(body['data'])) return null;

      const items = body['data']['items'];
      if (!Array.isArray(items) || items.length === 0) return null;
      const first = items[0];
      if (!isRecord(first) || !isFiniteNumber(first['id'])) return null;
      return first['id'];
    },

    async getSummary(appid, names, paymentId): Promise<Record<string, SummaryEntry>> {
      const params = new URLSearchParams();
      params.set('appid', String(appid));
      for (const name of names) params.append('names[]', name);
      params.set('payment_id', paymentId);

      const got = await getJson(net, `${MARKET_SUMMARY_API}?${params.toString()}`);
      if (!got || !got.response.ok) return {};
      const body = successEnvelope(got.body);
      if (!body || !isRecord(body['data'])) return {};

      const summary: Record<string, SummaryEntry> = {};
      for (const [name, entry] of Object.entries(body['data'])) {
        if (!isRecord(entry)) continue;
        const minPriceRub = entry['min_price_rub'];
        const count = entry['count'];
        if (!isFiniteNumber(minPriceRub) || !isFiniteNumber(count)) continue;
        summary[name] = { minPriceRub, count };
      }
      return summary;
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
          : { kind: 'http', status: response.status, message: `HTTP ${response.status}` };
      }

      const envelope = isRecord(parsed.value) ? parsed.value : {};
      const message = isNonEmptyString(envelope['message'])
        ? envelope['message']
        : `HTTP ${response.status}`;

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
