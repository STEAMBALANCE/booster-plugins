// Steam's Community Market is a React SSR app: row hrefs carry only a `G…`
// bucket id while the exact `market_hash_name` lives in the hydrated query
// state. This service exposes the two lookups the pages need:
// - searchNames(): bucketGroupId → market_hash_name (search/catalog rows);
// - itemDescription(): exact name for one item page.
//
// Sources are tried in order:
// 1. Steam's live React Query cache (the QueryClient behind the page). It is
//    the only source that knows rows Steam loaded client-side: infinite
//    scroll, another sort order, filters, SPA navigation. It holds the same
//    `{queryKey, state}` entries the SSR payload dehydrates.
// 2. `window.SSR.renderContext.queryData`, the `#valve-ssr-data` script, then
//    a same-origin fetch of `location.href` (first paint, or when the live
//    client cannot be found).
// Every failure path degrades to an empty map / null — a missing name means
// "render nothing", never "reconstruct it from localized text".

import type { AppId } from './types';
import { groupKey, type SteamTag } from './variants';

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

/** One market_hash_name shown on an item page (a bucket group page lists
 *  several: every exterior and StatTrak™ / Souvenir version). */
export interface ItemVariant {
  marketHashName: string;
  /** Steam's localized `market_name`, used as the card title. */
  localizedName: string;
  /** Steam's localized type line («Винтовка StatTrak™, Тайное»). */
  type: string | null;
  /** Steam tags (Quality, Exterior, …); null when Steam gave none. */
  tags: SteamTag[] | null;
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
  /** Live query entries (Steam's React Query cache). Defaults to the page's
   *  QueryClient when running against the real window; tests inject it.
   *  null = not available, fall back to SSR / fetch. */
  liveQueries?: () => readonly unknown[] | null;
}

export interface SsrMapService {
  ensureLoaded(): Promise<void>;
  searchNames(): Map<string, string>;
  itemDescription(appid: AppId, pathname?: string): ItemDescription | null;
  /** Every version the item page at `pathname` lists, with its Steam tags.
   *  Empty when the page's data is not known (yet). */
  itemVariants(appid: AppId, pathname?: string): ItemVariant[];
  /** True when the last load came from Steam's live query cache: a missing
   *  item then may still arrive (Steam is loading it), unlike a fetched page. */
  isLive(): boolean;
  /** Drop the cache and make the next `ensureLoaded()` fetch the page HTML
   *  instead of trusting `window.SSR` / `#valve-ssr-data` (SPA URL changes). */
  refresh(): void;
  /** Synchronous part of `ensureLoaded()`: re-read Steam's live query cache
   *  into the map right now. False (cache untouched) when there is no live
   *  cache; the async load is then still needed. */
  syncLive(): boolean;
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
  // A listing path names exactly one item: compare the whole segment, so
  // «AK-47 | X (Field-Tested)» never matches «StatTrak™ AK-47 | X (…)» (the
  // live cache holds every description the session has seen).
  const parts = listingParts(pathname);
  const segment = parts ? (decode(parts.segment) ?? parts.segment) : null;
  const decodedPath = decode(pathname) ?? pathname;
  const byName = candidates.find((candidate) => (segment !== null
    ? segment === candidate.marketHashName || segment === candidate.localizedName
    : decodedPath.includes(candidate.marketHashName)
      || decodedPath.includes(candidate.localizedName)));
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

function toTags(raw: unknown): SteamTag[] | null {
  if (!Array.isArray(raw)) return null;
  const tags: SteamTag[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const category = nonEmptyString(entry['category']);
    const internalName = nonEmptyString(entry['internal_name']);
    if (category && internalName) tags.push({ category, internalName });
  }
  return tags;
}

interface VariantCandidate {
  variant: ItemVariant;
  bucketGroupId: string | null;
}

function variantFrom(raw: Record<string, unknown>): VariantCandidate | null {
  const marketHashName = nonEmptyString(raw['market_hash_name']);
  if (!marketHashName) return null;
  return {
    variant: {
      marketHashName,
      localizedName: nonEmptyString(raw['market_name']) ?? nonEmptyString(raw['name']) ?? marketHashName,
      type: nonEmptyString(raw['type']),
      tags: toTags(raw['tags']),
    },
    bucketGroupId: nonEmptyString(raw['market_bucket_group_id']),
  };
}

/** Every version the item page at `pathname` lists.
 *
 *  A `G…` path is a bucket group page: its versions are the `market/description`
 *  entries carrying that bucket id. The SSR payload omits the bucket id on
 *  descriptions, so a description without one joins when its group key matches
 *  a name Steam itself filed under the bucket (a listing or search row). Listing
 *  descriptions fill in when no description entry exists yet.
 *  Any other path is one exact item (see extractItemDescription). */
export function extractItemVariants(
  data: QueryState,
  appid: AppId,
  pathname = '',
): ItemVariant[] {
  const parts = listingParts(pathname);
  if (!parts || parts.appid !== String(appid)) return [];
  const bucket = BUCKET_ID_RE.test(parts.segment) ? parts.segment : null;

  const descriptions: VariantCandidate[] = [];
  const anchors: VariantCandidate[] = [];
  for (const query of data.queries) {
    const key = query.queryKey;
    if (key[0] === 'market' && key[1] === 'description') {
      const queryAppid = stringOrNull(key[2]);
      if (queryAppid !== null && queryAppid !== String(appid)) continue;
      const state = query.state;
      if (!isRecord(state) || !isRecord(state['data'])) continue;
      const candidate = variantFrom(state['data']);
      if (candidate) descriptions.push(candidate);
      continue;
    }
    if (key[0] === 'market_item_search' || key[0] === 'market_search') {
      const queryAppid = queryAppId(key);
      if (queryAppid !== null && queryAppid !== String(appid)) continue;
      for (const result of pageResults(query.state)) {
        const raw = isRecord(result['description'])
          ? result['description']
          : isRecord(result['asset_description']) ? result['asset_description'] : null;
        if (!raw) continue;
        const candidate = variantFrom(raw);
        if (candidate) anchors.push(candidate);
      }
    }
  }

  const unique = (list: VariantCandidate[]): ItemVariant[] => {
    const seen = new Map<string, ItemVariant>();
    for (const { variant } of list) {
      if (!seen.has(variant.marketHashName)) seen.set(variant.marketHashName, variant);
    }
    return [...seen.values()];
  };

  if (!bucket) {
    const one = extractItemDescription(data, appid, pathname);
    if (!one) return [];
    const known = [...descriptions, ...anchors]
      .find((candidate) => candidate.variant.marketHashName === one.marketHashName);
    return [known?.variant ?? {
      marketHashName: one.marketHashName, localizedName: one.localizedName, type: null, tags: null,
    }];
  }

  const groups = new Set<string>();
  for (const candidate of [...descriptions, ...anchors]) {
    if (candidate.bucketGroupId === bucket) groups.add(groupKey(candidate.variant.marketHashName));
  }
  if (groups.size === 0) return [];
  const inGroup = (candidate: VariantCandidate): boolean => (candidate.bucketGroupId !== null
    ? candidate.bucketGroupId === bucket
    : groups.has(groupKey(candidate.variant.marketHashName)));

  const fromDescriptions = unique(descriptions.filter(inGroup));
  if (fromDescriptions.length > 0) return fromDescriptions;
  return unique(anchors.filter((candidate) => candidate.bucketGroupId === bucket));
}

/** Structural subset of a TanStack QueryClient. */
interface QueryClientLike {
  getQueryCache(): { getAll(): readonly unknown[] };
}

function isQueryClient(value: unknown): value is QueryClientLike {
  return typeof value === 'object' && value !== null
    && typeof (value as { getQueryCache?: unknown }).getQueryCache === 'function';
}

const FIBER_PREFIX = '__reactFiber$';
const MAX_FIBER_DEPTH = 5000;
/** Elements React renders inside the market app, most specific first. */
const REACT_PROBES = [
  'a[href*="/market/listings/"]', '[style*="--bg-image"]', '[data-accent-color]',
];
const MAX_PROBE_ELEMENTS = 300;

function fiberOf(el: Element): unknown {
  for (const key of Object.keys(el)) {
    if (key.startsWith(FIBER_PREFIX)) return (el as unknown as Record<string, unknown>)[key];
  }
  return null;
}

/** Walk up React's fiber tree from `el` to the QueryClientProvider. */
function clientFromElement(el: Element): QueryClientLike | null {
  let fiber = fiberOf(el);
  for (let depth = 0; depth < MAX_FIBER_DEPTH && isRecord(fiber); depth += 1) {
    const props = fiber['memoizedProps'];
    if (isRecord(props) && isQueryClient(props['client'])) return props['client'];
    fiber = fiber['return'];
  }
  return null;
}

/** The page's live query entries, or null when the QueryClient is not
 *  reachable (no React app, another React build, a DOM-less test). */
export function createLiveQueryReader(doc: Document): () => readonly unknown[] | null {
  let client: QueryClientLike | null = null;

  function find(): QueryClientLike | null {
    for (const selector of REACT_PROBES) {
      const el = doc.querySelector(selector);
      const found = el ? clientFromElement(el) : null;
      if (found) return found;
    }
    // Generic fallback: the first React-rendered element in the body.
    const all = doc.body?.querySelectorAll('*') ?? [];
    for (let i = 0; i < all.length && i < MAX_PROBE_ELEMENTS; i += 1) {
      const el = all[i]!;
      if (fiberOf(el) === null) continue;
      return clientFromElement(el);
    }
    return null;
  }

  return () => {
    try {
      client ??= find();
      if (!client) return null;
      const all = client.getQueryCache().getAll();
      return Array.isArray(all) ? all : null;
    } catch {
      client = null;
      return null;
    }
  };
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

  // Only the real page has a live QueryClient; an injected window (tests)
  // must inject the reader too.
  const liveQueries = deps.liveQueries
    ?? (!explicitWin && typeof document !== 'undefined' ? createLiveQueryReader(document) : null);
  let live = false;

  let cache: CacheEntry | null = null;
  let inflight: { key: string; gen: number; promise: Promise<void> } | null = null;
  /** Set by `refresh()`: the next load ignores local SSR state and fetches. */
  let preferFetch = false;
  /** Bumped by `refresh()` so an older in-flight load cannot repopulate the cache. */
  let generation = 0;

  /** Versions seen so far per bucket group page (`<appid>/<G…>`), by name.
   *  Steam's live cache evicts a description nobody renders after five
   *  minutes, so a page left open would lose most of its versions — and our
   *  lots with them. A group's versions never change, so they only add up. */
  const knownVariants = new Map<string, Map<string, ItemVariant>>();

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

  function readLive(): QueryState | null {
    if (!liveQueries) return null;
    let entries: readonly unknown[] | null;
    try {
      entries = liveQueries();
    } catch {
      return null;
    }
    return entries ? usable(toQueryState({ queries: entries })) : null;
  }

  function syncLive(): boolean {
    const fromLive = readLive();
    if (!fromLive) return false;
    live = true;
    preferFetch = false;
    cache = { key: currentHref(), at: now(), state: fromLive, names: extractSearchMap(fromLive) };
    return true;
  }

  async function ensureLoaded(): Promise<void> {
    const key = currentHref();
    // The live cache is always current and costs no request: read it on every
    // call, ahead of the TTL cache (rows arrive between two passes).
    if (syncLive()) return;
    live = false;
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

  function itemVariants(appid: AppId, pathname?: string): ItemVariant[] {
    const state = cache?.state ?? { queries: [] };
    const path = pathname ?? currentPathname();
    let current: ItemVariant[];
    try {
      current = extractItemVariants(state, appid, path);
    } catch {
      current = [];
    }
    const segment = listingParts(path)?.segment;
    if (!segment || !BUCKET_ID_RE.test(segment)) return current;
    const key = `${appid}/${segment}`;
    const known = knownVariants.get(key) ?? new Map<string, ItemVariant>();
    for (const variant of current) {
      // A listing row may know less about a version than its description did.
      if (variant.tags || !known.has(variant.marketHashName)) known.set(variant.marketHashName, variant);
    }
    if (known.size > 0) knownVariants.set(key, known);
    return [...known.values()];
  }

  function refresh(): void {
    generation += 1;
    cache = null;
    preferFetch = true;
  }

  return {
    ensureLoaded, searchNames, itemDescription, itemVariants, refresh, syncLive,
    isLive: () => live,
  };
}
