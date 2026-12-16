// Steam's market search in its default «popular» order — the same query
// action the React search page calls when it loads the next page
// (`/market/actions?q=Search&qp=[…]`, header `x-valve-request-type:
// queryAction`; captured 2026-12-15). It honours `count` (90 rows in one
// answer, checked live), so one request per game covers what three pages of
// 30 would: Steam rate-limits this action per user, and every request counts.
// The server-rendered `/market/search` page ignores `start`, so it cannot page.
//
// Every failure — network, non-2xx, a login redirect, a body of another
// shape, `eResult != 1` — is null, never a throw: the caller just has fewer
// rows.
import type { AppId } from './types';
import { COMMUNITY_ORIGIN, ECON_IMAGE_BASE, MARKET_ACTIONS_PATH } from '../urls';

/** One search result row (a bucket group for CS2, one item for Dota 2). */
export interface PopularRow {
  appid: AppId;
  /** Steam's market_hash_name of the row (one version of the group). */
  hashName: string;
  /** `G…` bucket id the row links by; null for Dota 2 (links by name). */
  bucketGroupId: string | null;
  /** Localized market name. */
  marketName: string;
  /** Localized type line (weapon class, rarity). */
  type: string;
  /** Rarity colour, hex without `#`; null when Steam gave none. */
  nameColor: string | null;
  iconUrl: string;
  appName: string;
  appIcon: string | null;
  /** Steam's listings count (`cSellOrders`), what its card prints as
   *  «В продаже: N шт.»; null when missing. */
  steamCount: number | null;
  /** Steam's cheapest listing, formatted in the user's currency
   *  (`strMinSellSubtotal`, e.g. «68,22 ₽») — its card's «От …»; null when missing. */
  steamPrice: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Rows of one query-action answer; null when it is not a successful search. */
export function parseSearchAction(body: unknown, appid: AppId): PopularRow[] | null {
  if (!isRecord(body) || !isRecord(body['data'])) return null;
  const data = body['data'];
  if (data['eResult'] !== 1 || !Array.isArray(data['results'])) return null;
  const rows: PopularRow[] = [];
  for (const result of data['results']) {
    if (!isRecord(result) || !isRecord(result['asset_description'])) continue;
    const description = result['asset_description'];
    if (Number(description['appid']) !== appid) continue;
    const hashName = text(result['strHash']) ?? text(description['market_hash_name']);
    const iconUrl = text(description['icon_url']);
    if (!hashName || !iconUrl) continue;
    const app = isRecord(result['app']) ? result['app'] : {};
    const color = text(description['name_color']);
    const sellOrders = result['cSellOrders'];
    rows.push({
      appid,
      hashName,
      bucketGroupId: text(description['market_bucket_group_id']),
      marketName: text(description['market_name']) ?? text(description['name']) ?? hashName,
      type: text(description['type']) ?? '',
      nameColor: color && /^[0-9a-f]{6}$/i.test(color) ? color : null,
      iconUrl,
      appName: text(app['strName']) ?? '',
      appIcon: text(app['strIcon']),
      steamCount: Number.isSafeInteger(sellOrders) && (sellOrders as number) >= 0 ? sellOrders as number : null,
      steamPrice: text(result['strMinSellSubtotal']),
    });
  }
  return rows;
}

/** The game's first `count` rows in popular order. */
export async function fetchPopular(
  appid: AppId,
  count: number,
  fetchImpl: typeof fetch = fetch,
): Promise<PopularRow[] | null> {
  try {
    const url = new URL(MARKET_ACTIONS_PATH, COMMUNITY_ORIGIN);
    url.searchParams.set('q', 'Search');
    url.searchParams.set('qp', JSON.stringify([{ appid, filters: {}, accessoryFilters: {}, start: 0, count }]));
    const response = await fetchImpl(url.href, {
      headers: { 'x-valve-request-type': 'queryAction' },
      redirect: 'manual',
    });
    if (response.type === 'opaqueredirect' || !response.ok) return null;
    return parseSearchAction(JSON.parse(await response.text()), appid);
  } catch {
    return null;
  }
}

/** The row's item page on Steam. */
export function rowHref(row: PopularRow): string {
  const slug = row.bucketGroupId ?? encodeURIComponent(row.hashName);
  return `${COMMUNITY_ORIGIN}/market/listings/${row.appid}/${slug}`;
}

/** The row's item image. */
export function rowImage(row: PopularRow): string {
  return `${ECON_IMAGE_BASE}${row.iconUrl}`;
}
