// Items for the market home's «SteamBooster skins» block: Steam's popular
// search, kept only where SteamBooster has lots — what the search page shows
// with the «only SteamBooster» checkbox on — minus cheap items: one ours
// from under SHOWCASE_MIN_PRICE_RUB is left out (and does not count).
//
// Per game, ONE Steam request brings the first 90 popular rows; the backend
// is then asked about them 30 at a time until 6 are ours. A game that comes
// up short is filled from the other's extra finds in slices already asked
// (never an extra request). CS2 and Dota 2 alternate, CS2 first. A complete
// answer — empty included — is remembered for 10 minutes per payment id, so
// the home does not hit Steam and the backend on every visit. A partial one
// (Steam or the backend failed, e.g. rate-limited) is remembered for one
// minute only: shown again meanwhile, never rescanned on every visit.
import type { AppId, SkinsApi } from './types';
import { aggregateSummary } from '../pages/search';
import { expandGroupNames } from './variants';
import { fetchPopular, rowHref, rowImage, type PopularRow } from './steam-search';

export const SHOWCASE_PER_GAME = 6;
export const SHOWCASE_TOTAL = 12;
/** Items ours from under this price stay out of the showcase. */
export const SHOWCASE_MIN_PRICE_RUB = 10;
/** Steam rows looked at per game (three of Steam's 30-row pages). */
export const SHOWCASE_SCAN_ROWS = 90;
/** Rows per backend question. */
export const SHOWCASE_SLICE = 30;
export const SHOWCASE_TTL_MS = 10 * 60_000;
/** How long a partial (failed) scan is reused before scanning again. */
export const SHOWCASE_RETRY_MS = 60_000;
export const SHOWCASE_KEY = 'sb-skins-home-showcase';

export interface ShowcaseItem extends PopularRow {
  href: string;
  image: string;
  minPriceRub: number;
  count: number;
}

export interface ShowcaseDeps {
  getSummary: SkinsApi['getSummary'];
  paymentId: string;
  /** Games on sale. */
  apps: ReadonlySet<AppId>;
  /** The game's first `count` popular rows; null = Steam failed. */
  fetchRows?: (appid: AppId, count: number) => Promise<PopularRow[] | null>;
  /** Defaults to localStorage; null = nothing remembered. */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  now?: () => number;
}

/** CS2 and Dota 2 in turn, CS2 first; a short list is filled from the
 *  other; at most SHOWCASE_TOTAL. */
export function interleave<T>(cs: readonly T[], dota: readonly T[]): T[] {
  const out: T[] = [];
  for (let i = 0; out.length < SHOWCASE_TOTAL && (i < cs.length || i < dota.length); i += 1) {
    if (i < cs.length) out.push(cs[i]!);
    if (i < dota.length && out.length < SHOWCASE_TOTAL) out.push(dota[i]!);
  }
  return out;
}

/** The two lists cut to 6 each, a shortfall of one taken from the other. */
function fill<T>(cs: readonly T[], dota: readonly T[]): [T[], T[]] {
  const csTake = Math.min(cs.length, SHOWCASE_PER_GAME + Math.max(0, SHOWCASE_PER_GAME - dota.length));
  const dotaTake = Math.min(dota.length, SHOWCASE_PER_GAME + Math.max(0, SHOWCASE_PER_GAME - cs.length));
  return [cs.slice(0, csTake), dota.slice(0, dotaTake)];
}

interface GameScan {
  hits: ShowcaseItem[];
  complete: boolean;
}

async function scanGame(appid: AppId, deps: ShowcaseDeps): Promise<GameScan> {
  const fetchRows = deps.fetchRows ?? ((a: AppId, count: number) => fetchPopular(a, count));
  const hits: ShowcaseItem[] = [];
  const rows = await fetchRows(appid, SHOWCASE_SCAN_ROWS);
  if (rows === null) return { hits, complete: false };
  for (let start = 0; start < rows.length && hits.length < SHOWCASE_PER_GAME; start += SHOWCASE_SLICE) {
    const slice = rows.slice(start, start + SHOWCASE_SLICE);
    const groups = slice.map((row) => expandGroupNames(appid, row.hashName));
    const summary = await deps.getSummary(appid, groups.flat(), deps.paymentId);
    if (summary === null) return { hits, complete: false };
    slice.forEach((row, i) => {
      const entry = aggregateSummary(groups[i]!.map((name) => summary[name] ?? null));
      if (!entry || entry.minPriceRub < SHOWCASE_MIN_PRICE_RUB) return;
      hits.push({ ...row, href: rowHref(row), image: rowImage(row), minPriceRub: entry.minPriceRub, count: entry.count });
    });
  }
  return { hits, complete: true };
}

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function isItem(value: unknown): value is ShowcaseItem {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (v['appid'] === 730 || v['appid'] === 570)
    && typeof v['hashName'] === 'string' && typeof v['marketName'] === 'string'
    && typeof v['type'] === 'string' && typeof v['href'] === 'string'
    && typeof v['image'] === 'string' && typeof v['appName'] === 'string'
    && typeof v['minPriceRub'] === 'number' && typeof v['count'] === 'number'
    // An older build's cache has no Steam numbers: scanned again.
    && (v['steamCount'] === null || typeof v['steamCount'] === 'number')
    && (v['steamPrice'] === null || typeof v['steamPrice'] === 'string')
    // An older build's cache may hold cheap items: scanned again.
    && v['minPriceRub'] >= SHOWCASE_MIN_PRICE_RUB;
}

function readCache(storage: ShowcaseDeps['storage'], paymentId: string, apps: string, now: number): ShowcaseItem[] | null {
  try {
    const raw = storage?.getItem(SHOWCASE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Record<string, unknown>;
    const at = value['at'];
    const items = value['items'];
    const ttl = value['partial'] === true ? SHOWCASE_RETRY_MS : SHOWCASE_TTL_MS;
    if (typeof at !== 'number' || now - at >= ttl || now < at) return null;
    if (value['paymentId'] !== paymentId || value['apps'] !== apps
      || !Array.isArray(items) || !items.every(isItem)) return null;
    return items;
  } catch {
    return null;
  }
}

function writeCache(
  storage: ShowcaseDeps['storage'], paymentId: string, apps: string, items: ShowcaseItem[], at: number, partial: boolean,
): void {
  try {
    storage?.setItem(SHOWCASE_KEY, JSON.stringify({ at, paymentId, apps, items, partial }));
  } catch {
    // Not remembered: the next visit asks again.
  }
}

export async function loadShowcase(deps: ShowcaseDeps): Promise<ShowcaseItem[]> {
  const storage = deps.storage === undefined ? defaultStorage() : deps.storage;
  const now = deps.now ?? Date.now;
  const apps = [...deps.apps].sort().join(',');
  const cached = readCache(storage, deps.paymentId, apps, now());
  if (cached) return cached;

  const scan = (appid: AppId): Promise<GameScan> =>
    deps.apps.has(appid) ? scanGame(appid, deps) : Promise.resolve({ hits: [], complete: true });
  const [cs, dota] = await Promise.all([scan(730), scan(570)]);
  const items = interleave(...fill(cs.hits, dota.hits));
  writeCache(storage, deps.paymentId, apps, items, now(), !(cs.complete && dota.complete));
  return items;
}
