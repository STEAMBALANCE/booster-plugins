// Steam's Community Market is a React SSR app: row hrefs carry only a `G…`
// bucket id while the exact `market_hash_name` lives in the hydrated query
// state. This service exposes the two lookups the pages need:
// - searchNames(): bucketGroupId → market_hash_name (search/catalog rows);
// - itemDescription(): exact name for one item page.
//
// Sources are tried in order: `window.SSR.renderContext.queryData`, the
// `#valve-ssr-data` script, then a same-origin fetch of `location.href`.
// Every failure path degrades to an empty map / null — a missing name means
// "render nothing", never "reconstruct it from localized text".

import type { AppId } from './types';

const CACHE_TTL_MS = 30_000;
const SSR_SCRIPT_ID = 'valve-ssr-data';
const SSR_SCRIPT_RE =
  /<script\b[^>]*\bid=["']valve-ssr-data["'][^>]*>([\s\S]*?)<\/script>/i;
const BUCKET_ID_RE = /^G[A-Za-z0-9]+$/;

export interface ItemDescription {
  marketHashName: string;
  bucketGroupId: string | null;
  localizedName: string;
}

/** One hydrated query. Only these two fields are ever read. */
export interface SsrQueryEntry {
  readonly queryKey: readonly unknown[];
  readonly state: unknown;
}

export interface QueryState {
  readonly queries: readonly SsrQueryEntry[];
}

export interface SsrDocument {
  getElementById(id: string): { textContent?: string | null } | null;
}

export interface SsrLocation {
  href?: string;
  pathname?: string;
}

export interface SsrRenderContext {
  queryData?: unknown;
}

/** Structural subset of `window` the service touches; keeps tests DOM-free. */
export interface SsrWindow {
  SSR?: { renderContext?: SsrRenderContext | null } | null;
  document?: SsrDocument | null;
  location?: SsrLocation | null;
}

export interface SsrMapDeps {
  win?: SsrWindow;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** URL of the hard-loaded document the local SSR belongs to. Defaults to
   *  the navigation entry name, else `location.href` at service creation. */
  documentHref?: () => string;
}

export interface SsrMapService {
  ensureLoaded(): Promise<void>;
  searchNames(): Map<string, string>;
  itemDescription(appid: AppId, pathname?: string): ItemDescription | null;
  /** Drop the cache and make the next `ensureLoaded()` fetch the page HTML
   *  instead of trusting `window.SSR` / `#valve-ssr-data` (SPA URL changes). */
  refresh(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function stringOrNull(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  return typeof value === 'number' ? String(value) : null;
}

/** Steam appids are numbers (occasionally numeric strings); nothing else counts. */
function numericString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' && /^\d+$/.test(value) ? value : null;
}

/** `market_item_search` carries its appid at a different queryKey position
 *  than `market/description`; scan for a number or `{appid}` object. */
function queryAppId(queryKey: readonly unknown[]): string | null {
  for (const value of queryKey) {
    const direct = numericString(value);
    if (direct) return direct;
    if (isRecord(value)) {
      const nested = numericString(value['appid']);
      if (nested) return nested;
    }
  }
  return null;
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/** Normalize the parsed/no-need-to-parse queryData into `{queries}`. */
function toQueryState(value: unknown): QueryState | null {
  let root = value;
  if (typeof root === 'string') {
    const parsed = parseJson(root);
    if (!parsed.ok) return null;
    root = parsed.value;
  }
  if (!isRecord(root) || !Array.isArray(root['queries'])) return null;

  const queries: SsrQueryEntry[] = [];
  for (const entry of root['queries']) {
    if (!isRecord(entry)) continue;
    const queryKey = entry['queryKey'];
    if (!Array.isArray(queryKey)) continue;
    queries.push({ queryKey, state: entry['state'] });
  }
  return { queries };
}

/** `parseQueryData` is exported for tests: malformed input is null, never a throw. */
export function parseQueryData(json: string): QueryState | null {
  return toQueryState(json);
}

/** The `#valve-ssr-data` payload is `{renderContext: {queryData}}`; accept
 *  a bare state too so a future shape change does not blank every page. */
function stateFromSsrRoot(root: unknown): QueryState | null {
  if (typeof root === 'string') return toQueryState(root);
  if (!isRecord(root)) return null;
  if (Array.isArray(root['queries'])) return toQueryState(root);
  const context = root['renderContext'];
  if (!isRecord(context)) return null;
  return toQueryState(context['queryData']);
}

function pageResults(state: unknown): Record<string, unknown>[] {
  if (!isRecord(state)) return [];
  const data = state['data'];
  if (!isRecord(data)) return [];
  const pages = data['pages'];
  if (!Array.isArray(pages)) return [];

  const results: Record<string, unknown>[] = [];
  for (const page of pages) {
    if (!isRecord(page) || !Array.isArray(page['results'])) continue;
    for (const result of page['results']) {
      if (isRecord(result)) results.push(result);
    }
  }
  return results;
}

/** Flatten `market_search` rows into row-slug key → exact hash name.
 *
 *  The key is what the row's `/market/listings/<appid>/<slug>` link carries:
 *  CS2 rows link by `market_bucket_group_id` (`G…`), while Dota 2 items have
 *  an empty bucket id and link by their URL-encoded hash name — so an
 *  unbucketed result is keyed by its exact hash name (callers decode the slug
 *  before looking it up). The name itself always comes from Steam's data. */
export function extractSearchMap(data: QueryState): Map<string, string> {
  const names = new Map<string, string>();
  for (const query of data.queries) {
    if (query.queryKey[0] !== 'market_search') continue;
    for (const result of pageResults(query.state)) {
      const description = result['asset_description'];
      if (!isRecord(description)) continue;
      const bucket = nonEmptyString(description['market_bucket_group_id']);
      const name = nonEmptyString(result['strHash'])
        ?? nonEmptyString(description['market_hash_name']);
      if (!name) continue;
      const key = bucket ?? name;
      if (names.has(key)) continue;
      names.set(key, name);
    }
  }
  return names;
}

interface Candidate {
  marketHashName: string;
  bucketGroupId: string | null;
  localizedName: string;
  /** Query-level appid; null when the query does not carry one. */
  appid: string | null;
}

interface ListingParts {
  appid: string;
  segment: string;
}

/** Pull `/market/listings/<appid>/<segment>` out of a pathname. */
function listingParts(pathname: string): ListingParts | null {
  const segments = pathname.split('/').filter((part) => part.length > 0);
  const market = segments.indexOf('market');
  if (market === -1 || segments[market + 1] !== 'listings') return null;
  const appid = segments[market + 2];
  const segment = segments[market + 3];
  if (!appid || !segment) return null;
  return { appid, segment };
}

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function chooseCandidate(
  candidates: readonly Candidate[],
  bucketFromPath: string | null,
  pathname: string,
): Candidate | null {
  if (candidates.length === 0) return null;
  // A path that names a bucket/item must match one; never guess another item.
  const pathNamesItem = bucketFromPath !== null || listingParts(pathname) !== null;
  if (bucketFromPath) {
    const byBucket = candidates.find((candidate) => candidate.bucketGroupId === bucketFromPath);
    if (byBucket) return byBucket;
  }
  const decodedPath = decode(pathname) ?? pathname;
  const byName = candidates.find((candidate) =>
    decodedPath.includes(candidate.marketHashName)
    || decodedPath.includes(candidate.localizedName));
  if (byName) return byName;
  return pathNamesItem ? null : (candidates[0] ?? null);
}

function candidateFromDescription(data: Record<string, unknown>, appid: string | null): Candidate | null {
  const marketHashName = nonEmptyString(data['market_hash_name']);
  if (!marketHashName) return null;
  return {
    marketHashName,
    bucketGroupId: nonEmptyString(data['market_bucket_group_id']),
    localizedName: nonEmptyString(data['name'])
      ?? nonEmptyString(data['market_name'])
      ?? marketHashName,
    appid,
  };
}

function listingCandidates(data: QueryState): Candidate[] {
  const candidates: Candidate[] = [];
  for (const query of data.queries) {
    if (query.queryKey[0] !== 'market_item_search') continue;
    const appid = queryAppId(query.queryKey);
    for (const result of pageResults(query.state)) {
      const raw = isRecord(result['description'])
        ? result['description']
        : isRecord(result['asset_description']) ? result['asset_description'] : null;
      if (!raw) continue;
      // Listing rows expose `market_name`/`name` but the hash stays authoritative.
      const hash = nonEmptyString(raw['market_hash_name']);
      if (!hash) continue;
      candidates.push({
        marketHashName: hash,
        bucketGroupId: nonEmptyString(raw['market_bucket_group_id']),
        localizedName: nonEmptyString(raw['market_name'])
          ?? nonEmptyString(raw['name'])
          ?? hash,
        appid,
      });
    }
  }
  return candidates;
}

/** Non-`G…` listing slugs are already the exact name; `G…` stays unresolved. */
function pathFallback(appid: AppId, pathname: string): ItemDescription | null {
  const parts = listingParts(pathname);
  if (!parts || parts.appid !== String(appid)) return null;
  if (BUCKET_ID_RE.test(parts.segment)) return null;
  const name = decode(parts.segment);
  if (!name) return null;
  return { marketHashName: name, bucketGroupId: null, localizedName: name };
}

/** Resolve one item page. Descriptions win over listings, and a pathname
 *  bucket/name hint disambiguates when Steam hydrated several descriptions. */
export function extractItemDescription(
  data: QueryState,
  appid: AppId,
  pathname = '',
): ItemDescription | null {
  const parts = listingParts(pathname);
  const bucketFromPath = parts && BUCKET_ID_RE.test(parts.segment) ? parts.segment : null;

  const descriptions: Candidate[] = [];
  for (const query of data.queries) {
    if (query.queryKey[0] !== 'market' || query.queryKey[1] !== 'description') continue;
    const state = query.state;
    if (!isRecord(state) || !isRecord(state['data'])) continue;
    const candidate = candidateFromDescription(state['data'], stringOrNull(query.queryKey[2]));
    if (candidate) descriptions.push(candidate);
  }

  const forAppid = descriptions.filter((candidate) =>
    candidate.appid === null || candidate.appid === String(appid));
  const listings = listingCandidates(data).filter((candidate) =>
    candidate.appid === null || candidate.appid === String(appid));
  const chosen = chooseCandidate(forAppid, bucketFromPath, pathname)
    ?? chooseCandidate(listings, bucketFromPath, pathname);

  if (chosen) {
    return {
      marketHashName: chosen.marketHashName,
      bucketGroupId: chosen.bucketGroupId ?? bucketFromPath,
      localizedName: chosen.localizedName,
    };
  }
  return pathFallback(appid, pathname);
}

interface CacheEntry {
  key: string;
  at: number;
  state: QueryState | null;
  names: Map<string, string>;
}

/** origin + pathname + search; the hash never changes the server document. */
function sameDocument(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    const left = new URL(a);
    const right = new URL(b);
    return left.origin === right.origin
      && left.pathname === right.pathname
      && left.search === right.search;
  } catch {
    return false;
  }
}

function usable(state: QueryState | null): QueryState | null {
  return state && state.queries.length > 0 ? state : null;
}

export function createSsrMapService(deps: SsrMapDeps = {}): SsrMapService {
  const now = deps.now ?? Date.now;
  const explicitWin = deps.win;
  const win = explicitWin
    ?? (typeof window !== 'undefined' ? (window as unknown as SsrWindow) : null);
  const doc = explicitWin
    ? (explicitWin.document ?? null)
    : (typeof document !== 'undefined' ? document : null);
  const explicitFetch = deps.fetchImpl !== undefined;
  const fetchImpl = deps.fetchImpl
    ?? (typeof fetch === 'function' ? fetch : undefined);

  let cache: CacheEntry | null = null;
  let inflight: { key: string; gen: number; promise: Promise<void> } | null = null;
  /** Set by `refresh()`: the next load ignores local SSR state and fetches. */
  let preferFetch = false;
  /** Bumped by `refresh()` so an older in-flight load cannot repopulate the cache. */
  let generation = 0;

  function currentLocation(): SsrLocation | null {
    if (win) return win.location ?? null;
    return typeof location !== 'undefined' ? location : null;
  }

  function currentHref(): string {
    return currentLocation()?.href ?? '';
  }

  function navigationEntryName(): string | null {
    try {
      if (typeof performance === 'undefined') return null;
      const entry = performance.getEntriesByType?.('navigation')?.[0];
      return entry && entry.name ? entry.name : null;
    } catch {
      return null;
    }
  }

  // Local SSR (window.SSR / #valve-ssr-data) describes only this document.
  const hardLoadedHref = (explicitWin ? null : navigationEntryName()) ?? currentHref();
  const documentHref = deps.documentHref ?? ((): string => hardLoadedHref);

  function currentPathname(): string {
    return currentLocation()?.pathname ?? '';
  }

  function readFromSsr(): QueryState | null {
    const queryData = win?.SSR?.renderContext?.queryData;
    if (queryData === undefined || queryData === null) return null;
    return toQueryState(queryData);
  }

  function readFromDocument(): QueryState | null {
    if (!doc) return null;
    let text: string | null;
    try {
      text = doc.getElementById(SSR_SCRIPT_ID)?.textContent ?? null;
    } catch {
      return null;
    }
    if (!text) return null;
    const parsed = parseJson(text);
    return parsed.ok ? stateFromSsrRoot(parsed.value) : null;
  }

  async function readFromFetch(href: string): Promise<QueryState | null> {
    if (!fetchImpl) return null;
    let html: string;
    try {
      const response = await fetchImpl(href, { credentials: 'same-origin' });
      if (!response || response.ok === false) return null;
      html = await response.text();
    } catch {
      return null;
    }
    const content = SSR_SCRIPT_RE.exec(html)?.[1];
    if (!content) return null;
    const parsed = parseJson(content);
    return parsed.ok ? stateFromSsrRoot(parsed.value) : null;
  }

  async function load(key: string, gen: number): Promise<void> {
    const forced = preferFetch;
    preferFetch = false;
    let state: QueryState | null = null;
    try {
      const canFetch = fetchImpl !== undefined && (explicitFetch || key !== '');
      if (forced && canFetch) {
        // A refresh after client-side navigation must not reuse the previous
        // page's SSR state; the server response for the current href is the
        // only trustworthy source.
        state = usable(await readFromFetch(key));
      } else {
        const local = sameDocument(key, documentHref());
        state = local ? (usable(readFromSsr()) ?? usable(readFromDocument())) : null;
        // Only hit the network when the caller explicitly injected fetch or a
        // real URL exists; `bun test` has neither and must stay offline.
        if (!state && canFetch) {
          state = usable(await readFromFetch(key));
        }
      }
    } catch {
      state = null;
    }
    if (gen !== generation) return;
    cache = {
      key,
      at: now(),
      state,
      names: state ? extractSearchMap(state) : new Map<string, string>(),
    };
  }

  async function ensureLoaded(): Promise<void> {
    const key = currentHref();
    if (cache && cache.key === key && now() - cache.at < CACHE_TTL_MS) return;
    const pending = inflight;
    if (pending && pending.gen === generation && pending.key === key) return pending.promise;

    const task = load(key, generation);
    inflight = { key, gen: generation, promise: task };
    try {
      await task;
    } finally {
      if (inflight && inflight.promise === task) inflight = null;
    }
  }

  function searchNames(): Map<string, string> {
    return cache?.names ?? new Map<string, string>();
  }

  function itemDescription(appid: AppId, pathname?: string): ItemDescription | null {
    const state = cache?.state ?? { queries: [] };
    try {
      return extractItemDescription(state, appid, pathname ?? currentPathname());
    } catch {
      return null;
    }
  }

  function refresh(): void {
    generation += 1;
    cache = null;
    preferFetch = true;
  }

  return { ensureLoaded, searchNames, itemDescription, refresh };
}
