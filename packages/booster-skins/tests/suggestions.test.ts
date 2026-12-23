// «от …» badges in Steam's search-box suggestions dropdown.
import { beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { PageContext } from '@steambalance/booster-framework/api-types';
import type { AppId, SkinsApi, SummaryEntry } from '../src/lib/types';
import { startSuggestionBadges, parseSearchBuckets } from '../src/pages/suggestions';
import { expandGroupNames } from '../src/lib/variants';
import { removeSkinsBadgeStylesIfUnused } from '../src/components/skins-badge';

async function mountSuggestionBadges(...args: Parameters<typeof startSuggestionBadges>) {
  const mount = startSuggestionBadges(...args);
  await mount.ready;
  return mount.cleanup;
}

const USP = 'USP-S | 27 (Field-Tested)';
const PUDGE = "Pudge's Bare Arm";

const option = (href: string, title: string): string =>
  `<a href="${href}"><div role="option"><img alt=""><div><span>${title}</span><span>Counter-Strike 2</span></div></div></a>`;

const DROPDOWN = (text = 'usp', links = [
  option('https://steamcommunity.com/market/search?appid=859700', 'Some game'),
  option('https://steamcommunity.com/market/listings/730/G1', 'USP-S | 27'),
  option('https://steamcommunity.com/market/listings/730/G9', 'USP-S | Unknown'),
  option(`https://steamcommunity.com/market/listings/570/${encodeURIComponent(PUDGE)}`, 'Pudge'),
].join('')): string => `
  <input role="combobox" aria-controls="«R1»" value="${text}">
  <div role="listbox" id="«R1»">${links}</div>`;

function installDom(html: string): void {
  const w = new Window({ url: 'https://steamcommunity.com/market/search?appid=730' });
  (w as unknown as { SyntaxError: typeof SyntaxError }).SyntaxError = SyntaxError;
  Object.assign(globalThis, {
    window: w, document: w.document, MutationObserver: w.MutationObserver,
    HTMLElement: w.HTMLElement, HTMLInputElement: w.HTMLInputElement, Event: w.Event,
  });
  document.body.innerHTML = html;
}

function makePage(): { page: PageContext; abort(): void } {
  const ac = new AbortController();
  return { page: { url: new URL('https://steamcommunity.com/market/'), signal: ac.signal } as PageContext, abort: () => ac.abort() };
}

function makeWatcher(): { watch: (cb: () => void) => () => void; trigger(): void } {
  let cb: (() => void) | null = null;
  return { watch(next) { cb = next; return () => { cb = null; }; }, trigger() { cb?.(); } };
}

interface Call { appid: AppId; names: string[] }

function makeApi(answer: (appid: AppId, names: readonly string[]) => Record<string, SummaryEntry> | null) {
  const calls: Call[] = [];
  const api = {
    getSummary: async (appid: AppId, names: readonly string[]) => {
      calls.push({ appid, names: [...names] });
      return answer(appid, names);
    },
  } as unknown as SkinsApi;
  return { api, calls };
}

function makeResolver(map: Record<string, string> | null) {
  const calls: { appid: AppId; text: string }[] = [];
  return {
    calls,
    resolve: async (appid: AppId, text: string) => {
      calls.push({ appid, text });
      return map ? new Map(Object.entries(map)) : null;
    },
  };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
const linkTo = (slug: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[role="listbox"] a[href$="/${slug}"]`)!;
const badgeIn = (el: Element): HTMLElement | null => el.querySelector('.booster-skins-badge');
/** Anything of ours in a suggestion, whatever its kind. */
const ownIn = (el: Element): HTMLElement | null => el.querySelector('[class*="booster-skins"]');

beforeEach(() => installDom(DROPDOWN()));

describe('mountSuggestionBadges', () => {
  test('disabled games get neither bucket requests nor prices', async () => {
    const resolver = makeResolver({ G1: USP });
    const { api, calls } = makeApi(() => ({ [PUDGE]: { minPriceRub: 15, count: 1 } }));
    const dispose = await mountSuggestionBadges(makePage().page, {
      api, paymentId: 'sbp', isAvailable: (id) => id === 570,
      resolveBuckets: resolver.resolve, watchDom: () => () => {},
    });
    expect(resolver.calls).toHaveLength(0);
    expect(calls.map((c) => c.appid)).toEqual([570]);
    expect(ownIn(linkTo('G1'))).toBeNull();
    dispose();
  });

  test('a badge in each suggestion we have lots for, from exact names only', async () => {
    const resolver = makeResolver({ G1: USP });
    const { api, calls } = makeApi((appid) => (appid === 730
      ? { [USP]: { minPriceRub: 120, count: 2 } }
      : { [PUDGE]: { minPriceRub: 15, count: 1 } }));
    const dispose = await mountSuggestionBadges(makePage().page, {
      api, paymentId: 'pk-sbp', resolveBuckets: resolver.resolve, watchDom: () => () => {},
    });
    // CS2 buckets come from Steam's search for the same text; Dota 2 slugs are the name.
    expect(resolver.calls).toEqual([{ appid: 730, text: 'usp' }]);
    expect(calls.find((c) => c.appid === 730)!.names).toEqual(expandGroupNames(730, USP));
    expect(calls.find((c) => c.appid === 570)!.names).toEqual(expandGroupNames(570, PUDGE));

    const usp = badgeIn(linkTo('G1'))!;
    expect(usp.textContent).toContain('120');
    // In the option row (a flex row): a click still follows Steam's link.
    expect(usp.parentElement!.getAttribute('role')).toBe('option');
    expect(badgeIn(linkTo(encodeURIComponent(PUDGE)))!.textContent).toContain('15');
    // A bucket Steam's search did not return: no badge, no pill left behind.
    expect(badgeIn(linkTo('G9'))).toBeNull();
    expect(ownIn(linkTo('G9'))).toBeNull();
    // A game suggestion is not an item.
    expect(document.querySelector('a[href*="appid=859700"] .booster-skins-badge')).toBeNull();
    dispose();
    expect(document.querySelector('.booster-skins-badge')).toBeNull();
  });

  test('nothing while the price is fetched, then the badge', async () => {
    let release!: (v: Record<string, SummaryEntry>) => void;
    const api = {
      getSummary: (appid: AppId) => (appid === 730
        ? new Promise<Record<string, SummaryEntry>>((r) => { release = r; })
        : Promise.resolve({})),
    } as unknown as SkinsApi;
    const mounting = mountSuggestionBadges(makePage().page, {
      api, paymentId: 'pk-sbp', resolveBuckets: makeResolver({ G1: USP }).resolve, watchDom: () => () => {},
    });
    while (typeof release !== 'function') await tick();
    expect(ownIn(linkTo('G1'))).toBeNull();
    // The search page's own pass drops the shared style while nothing uses it.
    removeSkinsBadgeStylesIfUnused();
    release({ [USP]: { minPriceRub: 120, count: 2 } });
    const dispose = await mounting;
    expect(badgeIn(linkTo('G1'))).not.toBeNull();
    expect(document.querySelector('style')?.textContent).toContain('.booster-skins-badge');
    // Dota 2: no lots → nothing.
    expect(ownIn(linkTo(encodeURIComponent(PUDGE)))).toBeNull();
    dispose();
  });

  test('re-renders reuse answers; a new text searches only for its new buckets', async () => {
    const resolver = makeResolver({ G1: USP });
    const { api, calls } = makeApi(() => ({ [USP]: { minPriceRub: 120, count: 2 } }));
    const watcher = makeWatcher();
    const dispose = await mountSuggestionBadges(makePage().page, {
      api, paymentId: 'pk-sbp', resolveBuckets: resolver.resolve, watchDom: watcher.watch,
    });
    const before = calls.length;
    // React re-rendered the same suggestions.
    document.body.innerHTML = DROPDOWN();
    watcher.trigger();
    for (let i = 0; i < 5; i += 1) await tick();
    expect(badgeIn(linkTo('G1'))).not.toBeNull();
    expect(calls).toHaveLength(before);
    expect(resolver.calls).toHaveLength(1);

    // One more letter: the known bucket needs no search.
    document.body.innerHTML = DROPDOWN('usp-', option('https://steamcommunity.com/market/listings/730/G1', 'USP-S | 27'));
    watcher.trigger();
    for (let i = 0; i < 5; i += 1) await tick();
    expect(resolver.calls).toHaveLength(1);
    expect(badgeIn(linkTo('G1'))).not.toBeNull();
    dispose();
  });

  test('a suggestion React reused for another item loses the old badge', async () => {
    const watcher = makeWatcher();
    const { api } = makeApi(() => ({ [USP]: { minPriceRub: 120, count: 2 } }));
    const dispose = await mountSuggestionBadges(makePage().page, {
      api, paymentId: 'pk-sbp', resolveBuckets: makeResolver({ G1: USP }).resolve, watchDom: watcher.watch,
    });
    const link = linkTo('G1');
    expect(badgeIn(link)).not.toBeNull();
    link.setAttribute('href', 'https://steamcommunity.com/market/listings/730/G9');
    watcher.trigger();
    for (let i = 0; i < 5; i += 1) await tick();
    expect(badgeIn(link)).toBeNull();
    dispose();
  });

  test('a failed search or summary leaves no pill and is not retried at once', async () => {
    const resolver = makeResolver(null);
    const { api, calls } = makeApi(() => null);
    const watcher = makeWatcher();
    const dispose = await mountSuggestionBadges(makePage().page, {
      api, paymentId: 'pk-sbp', resolveBuckets: resolver.resolve, watchDom: watcher.watch, now: () => 1000,
    });
    expect(document.querySelector('.booster-skins-badge')).toBeNull();
    expect(resolver.calls).toHaveLength(1);
    const summaryCalls = calls.length;
    watcher.trigger();
    for (let i = 0; i < 5; i += 1) await tick();
    expect(resolver.calls).toHaveLength(1);
    expect(calls).toHaveLength(summaryCalls);
    dispose();
  });

  test('typing: one Steam search, for the text the user paused on', async () => {
    const resolver = makeResolver({ G1: USP });
    const { api } = makeApi(() => ({ [USP]: { minPriceRub: 120, count: 2 } }));
    const watcher = makeWatcher();
    installDom(DROPDOWN('u'));
    const mounting = mountSuggestionBadges(makePage().page, {
      api, paymentId: 'pk-sbp', resolveBuckets: resolver.resolve, watchDom: watcher.watch, typingPauseMs: 40,
    });
    // Each keystroke re-renders the dropdown well inside the pause.
    for (const text of ['us', 'usp']) {
      await tick();
      document.body.innerHTML = DROPDOWN(text);
      watcher.trigger();
    }
    const dispose = await mounting;
    for (let i = 0; i < 40 && badgeIn(linkTo('G1')) === null; i += 1) await tick();
    expect(resolver.calls).toEqual([{ appid: 730, text: 'usp' }]);
    expect(badgeIn(linkTo('G1'))).not.toBeNull();
    dispose();
  });

  test('a failed Steam search pauses every search for a while, not just that text', async () => {
    let clock = 1_000;
    let fail = true;
    const calls: string[] = [];
    const resolve = async (_appid: AppId, text: string) => {
      calls.push(text);
      return fail ? null : new Map([['G1', USP]]);
    };
    const { api } = makeApi(() => ({ [USP]: { minPriceRub: 120, count: 2 } }));
    const watcher = makeWatcher();
    const dispose = await mountSuggestionBadges(makePage().page, {
      api, paymentId: 'pk-sbp', resolveBuckets: resolve, watchDom: watcher.watch, now: () => clock, typingPauseMs: 0,
    });
    expect(calls).toEqual(['usp']);

    // Steam answered 429: a new text a few seconds later asks nothing.
    clock += 5_000;
    fail = false;
    document.body.innerHTML = DROPDOWN('usp-s');
    watcher.trigger();
    for (let i = 0; i < 5; i += 1) await tick();
    expect(calls).toEqual(['usp']);
    expect(document.querySelector('.booster-skins-badge')).toBeNull();

    // Once the pause is over, searching resumes.
    clock += 60_000;
    watcher.trigger();
    for (let i = 0; i < 40 && badgeIn(linkTo('G1')) === null; i += 1) await tick();
    expect(calls).toEqual(['usp', 'usp-s']);
    expect(badgeIn(linkTo('G1'))).not.toBeNull();
    dispose();
  });

  test('unavailable: no request, and the loading pills are taken back', async () => {
    const resolver = makeResolver({ G1: USP });
    const { api, calls } = makeApi(() => ({}));
    const dispose = await mountSuggestionBadges(makePage().page, {
      api, paymentId: Promise.resolve(null), resolveBuckets: resolver.resolve, watchDom: () => () => {},
    });
    expect(resolver.calls).toHaveLength(0);
    expect(calls).toHaveLength(0);
    expect(document.querySelector('.booster-skins-badge')).toBeNull();
    dispose();
  });
});

describe('parseSearchBuckets', () => {
  test('maps bucket group ids to exact names and skips the rest', () => {
    const map = parseSearchBuckets({
      data: {
        results: [
          { strHash: 'USP-S | 27 (Field-Tested)', asset_description: { market_bucket_group_id: 'G1' } },
          { strHash: 'x', asset_description: { market_bucket_group_id: 'G2', market_hash_name: 'Exact' } },
          { strHash: 'Dota item', asset_description: { market_bucket_group_id: '' } },
          null,
        ],
      },
    });
    expect([...map!]).toEqual([['G1', 'USP-S | 27 (Field-Tested)'], ['G2', 'Exact']]);
    expect(parseSearchBuckets({ success: false })).toBeNull();
  });
});
