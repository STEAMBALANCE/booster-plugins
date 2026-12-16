// «от …» badges in Steam's search-box suggestions (the dropdown under
// «Начать новый поиск...»), on every market page that has the search box.
//
// A suggestion is a listing link inside the combobox's listbox
// (`a[href*="/market/listings/<appid>/<slug>"] > [role=option]`). Steam shows
// no price there, so our badge is always shown when we have lots — there is
// nothing to compare it with.
//
// Exact names only, as on the search page (never guessed from the localized
// title):
// - a Dota 2 slug is the URL-encoded hash name itself;
// - a CS2 slug is a bucket group id. Steam's suggestion data carries no
//   English name, so the module asks Steam's own search for the same text
//   (one same-origin request per text and app, ~300 ms) and maps each result's
//   bucket group id to its hash name. A bucket that search does not return
//   gets no badge. Mappings are kept for the page's lifetime.
//   Steam's search shares the account's market rate limit with the user's own
//   browsing, so it is asked only once the text has stayed put for
//   TYPING_PAUSE_MS, and a failed search (likely 429) stops every search for
//   SEARCH_BACKOFF_MS.
// Like a search row, a CS2 suggestion is a whole bucket group, so it asks for
// every version of the group and shows the cheapest (lib/variants.ts).
//
// The dropdown re-renders on every keystroke: a skeleton pill goes up at once
// on each new suggestion, the badge replaces it, and a badge whose anchor now
// links elsewhere is dropped. Answers are cached for 30 s per `appid:name`
// (including "no lots"); a failed summary caches nothing and is asked again
// by a later keystroke, no sooner than FAIL_FLOOR_MS.

import type { PageContext } from '@steambalance/booster-framework/api-types';
import {
  BADGE_CLASS, BADGE_OWN_SELECTOR, buildSkinsBadge,
  buildSkinsBadgeSkeleton, ensureSkinsBadgeStyles, removeSkinsBadgeStylesIfUnused,
} from '../components/skins-badge';
import { canTouch } from '../lib/hydration';
import type { AppId, SkinsApi, SummaryEntry } from '../lib/types';
import { expandGroupNames } from '../lib/variants';
import { aggregateSummary } from './search';

/** bucket group id → exact hash name, from Steam's search for `text`; null
 *  when the search failed. */
export type ResolveBuckets = (appid: AppId, text: string) => Promise<Map<string, string> | null>;

export interface SuggestionDeps {
  api: SkinsApi;
  /** SBP method; a promise resolving to null/empty = unavailable. */
  paymentId: string | Promise<string | null>;
  isAvailable?: (appid: AppId) => boolean;
  /** Seam: Steam's search as bucket → name (default: same-origin fetch). */
  resolveBuckets?: ResolveBuckets;
  /** Seam for tests: replaces the debounced MutationObserver. */
  watchDom?: (cb: () => void) => () => void;
  now?: () => number;
  /** How long the search text must stay put before Steam's search is asked
   *  (default TYPING_PAUSE_MS). */
  typingPauseMs?: number;
}

const LISTBOX_SELECTOR = '[role="listbox"]';
const LINK_SELECTOR = 'a[href*="/market/listings/"]';
const LISTING_RE = /\/market\/listings\/(730|570)\/([^/?#]+)/;
const HREF_ATTR = 'data-sb-skins-href';
const SUGGESTION_CLASS = 'booster-skins-badge--suggestion';
const SEARCH_ACTION = '/market/actions?q=Search&qp=';
/** Steam's search pages through results; one page this size covers the
 *  suggestions (at most 30 of them, the top matches). */
const SEARCH_COUNT = 100;
const DEBOUNCE_MS = 80;
/** Steam's own search is rate limited per account: ask it only once the
 *  user stops typing, and only for the text still in the box. */
const TYPING_PAUSE_MS = 450;
const SUMMARY_TTL_MS = 30_000;
const FAIL_FLOOR_MS = 3000;
/** A failed Steam search (likely 429) stops every search for this long, so we
 *  never push the user's own market browsing over Steam's limit. */
const SEARCH_BACKOFF_MS = 60_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** `/market/actions?q=Search` → bucket group id → exact hash name. */
export function parseSearchBuckets(body: unknown): Map<string, string> | null {
  if (!isRecord(body) || !isRecord(body['data']) || !Array.isArray(body['data']['results'])) return null;
  const map = new Map<string, string>();
  for (const result of body['data']['results']) {
    if (!isRecord(result)) continue;
    const description = isRecord(result['asset_description']) ? result['asset_description'] : null;
    const bucket = description?.['market_bucket_group_id'];
    const name = typeof description?.['market_hash_name'] === 'string' && description['market_hash_name']
      ? description['market_hash_name']
      : result['strHash'];
    if (typeof bucket === 'string' && bucket && typeof name === 'string' && name) map.set(bucket, name);
  }
  return map;
}

const defaultResolveBuckets: ResolveBuckets = async (appid, text) => {
  try {
    const qp = JSON.stringify([{ appid, strQuery: text, count: SEARCH_COUNT }]);
    const response = await fetch(SEARCH_ACTION + encodeURIComponent(qp), { credentials: 'same-origin' });
    if (!response.ok) return null;
    return parseSearchBuckets(await response.json());
  } catch {
    return null;
  }
};

function defaultWatchDom(cb: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const observer = new MutationObserver(() => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      cb();
    }, DEBOUNCE_MS);
  });
  observer.observe(document.body ?? document.documentElement, { childList: true, subtree: true });
  return () => {
    if (timer !== null) clearTimeout(timer);
    observer.disconnect();
  };
}

function decodeSlug(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return '';
  }
}

/** The text the listbox's combobox holds (what the suggestions are for). */
function comboboxText(listbox: Element): string {
  const id = listbox.id;
  for (const input of document.querySelectorAll<HTMLInputElement>('input[aria-controls]')) {
    if (id && input.getAttribute('aria-controls') === id) return input.value.trim();
  }
  const active = document.activeElement;
  return active instanceof HTMLInputElement ? active.value.trim() : '';
}

interface Suggestion {
  link: HTMLElement;
  /** Where the pill goes: the option row (a flex row) or the link itself. */
  host: HTMLElement;
  appid: AppId;
  slug: string;
  text: string;
}

interface Cached {
  at: number;
  entry: SummaryEntry | null;
}

export function startSuggestionBadges(
  page: PageContext,
  deps: SuggestionDeps,
): { ready: Promise<void>; cleanup: () => void } {
  const { api } = deps;
  const now = deps.now ?? Date.now;
  const resolveBuckets = deps.resolveBuckets ?? defaultResolveBuckets;
  const typingPauseMs = deps.typingPauseMs ?? TYPING_PAUSE_MS;
  const paymentReady: Promise<string | null> = Promise.resolve(deps.paymentId)
    .then((id) => id || null, () => null);

  /** bucket id → hash name, per app, for the page's lifetime. */
  const bucketNames = new Map<AppId, Map<string, string>>();
  /** `appid:text` already searched (successfully). */
  const searched = new Set<string>();
  const summaries = new Map<string, Cached>();
  /** `appid:name` → when its summary last failed. */
  const failedAt = new Map<string, number>();
  /** No Steam search before this (after a failed one). */
  let searchPausedUntil = 0;
  let disposed = false;
  let chain: Promise<void> = Promise.resolve();
  /** A pass is queued and not started yet: later mutations ride on it. */
  let queued = false;

  const key = (appid: AppId, value: string): string => `${appid}:${value}`;
  const recentlyFailed = (k: string): boolean => {
    const at = failedAt.get(k);
    return at !== undefined && now() - at < FAIL_FLOOR_MS;
  };

  function freshSummary(appid: AppId, name: string): Cached | null {
    const cached = summaries.get(key(appid, name));
    return cached && now() - cached.at < SUMMARY_TTL_MS ? cached : null;
  }

  function collect(): Suggestion[] {
    const found: Suggestion[] = [];
    for (const listbox of document.querySelectorAll(LISTBOX_SELECTOR)) {
      const text = comboboxText(listbox);
      for (const link of listbox.querySelectorAll<HTMLElement>(LINK_SELECTOR)) {
        const match = LISTING_RE.exec(link.getAttribute('href') ?? '');
        if (!match || !canTouch(link)) continue;
        const host = link.querySelector<HTMLElement>('[role="option"]') ?? link;
        found.push({ link, host, appid: match[1] === '730' ? 730 : 570, slug: match[2]!, text });
      }
    }
    return found;
  }

  function nameOf(s: Suggestion): string | null {
    if (s.appid === 570) return decodeSlug(s.slug) || null;
    return bucketNames.get(s.appid)?.get(s.slug) ?? null;
  }

  /** The row's group summary: undefined while some name is unanswered. */
  function groupSummary(appid: AppId, name: string): SummaryEntry | null | undefined {
    const entries: (SummaryEntry | null)[] = [];
    for (const n of expandGroupNames(appid, name)) {
      const cached = freshSummary(appid, n);
      if (!cached) return undefined;
      entries.push(cached.entry);
    }
    return aggregateSummary(entries);
  }

  /** A badge or pill for another item (React reused the anchor) goes. */
  function pruneStale(): void {
    for (const listbox of document.querySelectorAll(LISTBOX_SELECTOR)) {
      for (const own of listbox.querySelectorAll<HTMLElement>(BADGE_OWN_SELECTOR)) {
        const link = own.closest(LINK_SELECTOR);
        if (link && own.getAttribute(HREF_ATTR) === link.getAttribute('href')) continue;
        own.remove();
      }
    }
  }

  function ownOf(s: Suggestion): HTMLElement | null {
    return s.link.querySelector<HTMLElement>(BADGE_OWN_SELECTOR);
  }

  function place(s: Suggestion, el: HTMLElement): void {
    el.classList.add(SUGGESTION_CLASS);
    el.setAttribute(HREF_ATTR, s.link.getAttribute('href') ?? '');
    const existing = ownOf(s);
    if (existing) existing.replaceWith(el);
    else s.host.appendChild(el);
  }

  /** Synchronous: pills on every suggestion still to be answered, badges on
   *  every answered one, nothing on settled ones without lots. Returns what
   *  still needs a request. */
  function render(suggestions: readonly Suggestion[]): {
    texts: Map<string, { appid: AppId; text: string }>;
    names: Map<AppId, Set<string>>;
  } {
    const texts = new Map<string, { appid: AppId; text: string }>();
    const names = new Map<AppId, Set<string>>();
    for (const s of suggestions) {
      const own = ownOf(s);
      if (deps.isAvailable?.(s.appid) === false) {
        own?.remove();
        continue;
      }
      const name = nameOf(s);
      if (name === null) {
        const textKey = key(s.appid, s.text);
        const canSearch = s.text !== '' && !searched.has(textKey) && now() >= searchPausedUntil;
        if (canSearch) {
          texts.set(textKey, { appid: s.appid, text: s.text });
          if (!own) place(s, buildSkinsBadgeSkeleton());
        } else {
          own?.remove();
        }
        continue;
      }
      const summary = groupSummary(s.appid, name);
      if (summary === undefined) {
        const missing = expandGroupNames(s.appid, name)
          .filter((n) => !freshSummary(s.appid, n) && !recentlyFailed(key(s.appid, n)));
        if (missing.length === 0) {
          own?.remove();
          continue;
        }
        const group = names.get(s.appid) ?? new Set<string>();
        for (const n of missing) group.add(n);
        names.set(s.appid, group);
        if (!own) place(s, buildSkinsBadgeSkeleton());
        continue;
      }
      if (summary === null) {
        own?.remove();
        continue;
      }
      if (own?.classList.contains(BADGE_CLASS)) continue;
      place(s, buildSkinsBadge({ priceRub: summary.minPriceRub, count: summary.count }));
    }
    return { texts, names };
  }

  async function pass(): Promise<void> {
    if (disposed || page.signal.aborted) return;
    try {
      pruneStale();
      let suggestions = collect();
      if (suggestions.length === 0) return;
      ensureSkinsBadgeStyles();
      const first = render(suggestions);
      if (first.texts.size === 0 && first.names.size === 0) return;

      const paymentId = await paymentReady;
      if (!paymentId) {
        dispose();
        return;
      }
      if (disposed) return;

      // Availability may have settled since the optimistic first render.
      for (const [textKey, { appid }] of first.texts) {
        if (deps.isAvailable?.(appid) === false) first.texts.delete(textKey);
      }

      // Search only for a text the user has stopped on: a keystroke inside the
      // pause drops the older text (the pass that keystroke queued asks for
      // the newer one).
      if (first.texts.size > 0 && typingPauseMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, typingPauseMs));
        if (disposed) return;
        const current = new Set(collect().map((s) => key(s.appid, s.text)));
        for (const textKey of [...first.texts.keys()]) {
          if (!current.has(textKey)) first.texts.delete(textKey);
        }
      }

      // Map the new texts' buckets first: their names join this pass.
      await Promise.all([...first.texts].map(async ([textKey, { appid, text }]) => {
        if (now() < searchPausedUntil) return;
        const map = await resolveBuckets(appid, text);
        if (map === null) {
          searchPausedUntil = now() + SEARCH_BACKOFF_MS;
          return;
        }
        searched.add(textKey);
        const known = bucketNames.get(appid) ?? new Map<string, string>();
        for (const [bucket, name] of map) known.set(bucket, name);
        bucketNames.set(appid, known);
      }));
      if (disposed) return;
      suggestions = collect();
      const { names } = render(suggestions);

      await Promise.all([...names].map(async ([appid, group]) => {
        const list = [...group];
        const at = now();
        let summary: Record<string, SummaryEntry> | null;
        try {
          summary = await api.getSummary(appid, list, paymentId, page.signal);
        } catch {
          summary = null;
        }
        for (const name of list) {
          if (summary === null) failedAt.set(key(appid, name), now());
          else summaries.set(key(appid, name), { at, entry: summary[name] ?? null });
        }
      }));
      if (disposed) return;
      pruneStale();
      render(collect());
    } catch {
      // Steam's dropdown changed shape: no badges, never a broken page.
    } finally {
      if (!disposed) removeSkinsBadgeStylesIfUnused();
    }
  }

  function enqueue(): void {
    if (queued) return;
    queued = true;
    chain = chain.then(() => {
      queued = false;
      return pass();
    }, () => undefined);
  }

  const stopWatching = (deps.watchDom ?? defaultWatchDom)(enqueue);

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    stopWatching();
    for (const listbox of document.querySelectorAll(LISTBOX_SELECTOR)) {
      for (const own of listbox.querySelectorAll(BADGE_OWN_SELECTOR)) own.remove();
    }
    removeSkinsBadgeStylesIfUnused();
  }

  page.signal.addEventListener('abort', dispose, { once: true });
  enqueue();
  return { ready: chain, cleanup: dispose };
}
