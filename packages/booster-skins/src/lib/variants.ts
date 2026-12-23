// Steam's market groups CS2 items into "bucket groups" (`G…` ids): one search
// row and one item page cover every exterior and every StatTrak™ / Souvenir
// version of a finish («AK-47 | Asiimov» = 13 market_hash_names). Our backend
// is keyed by the exact market_hash_name, so the pages need:
// - the full list of names behind one group (search rows only carry one
//   representative name, which Steam picks arbitrarily — it changes between
//   requests and sort orders);
// - the filters the user picked on an item page (`category_<Category>=<tag>`
//   in the URL), applied to the group's names through their Steam tags.
//
// Everything here works on Steam's English market_hash_name, never on
// localized text.

/** Steam's exterior suffixes, best to worst. */
export const EXTERIORS = [
  'Factory New', 'Minimal Wear', 'Field-Tested', 'Well-Worn', 'Battle-Scarred',
] as const;

const STAR = '★ ';
const STATTRAK = 'StatTrak™ ';
const SOUVENIR = 'Souvenir ';
const EXTERIOR_RE = new RegExp(`\\s\\((${EXTERIORS.join('|')})\\)$`);

export interface HashNameParts {
  /** Knives and gloves carry a leading `★ `. */
  star: boolean;
  /** Steam's `Quality` tag of the version: plain, StatTrak™ or Souvenir. */
  quality: 'normal' | 'strange' | 'tournament';
  /** Name without the star, the quality prefix and the exterior suffix. */
  base: string;
  exterior: string | null;
}

export function parseHashName(name: string): HashNameParts {
  let rest = name.trim();
  const star = rest.startsWith(STAR);
  if (star) rest = rest.slice(STAR.length);
  let quality: HashNameParts['quality'] = 'normal';
  if (rest.startsWith(STATTRAK)) {
    quality = 'strange';
    rest = rest.slice(STATTRAK.length);
  } else if (rest.startsWith(SOUVENIR)) {
    quality = 'tournament';
    rest = rest.slice(SOUVENIR.length);
  }
  const exterior = EXTERIOR_RE.exec(rest)?.[1] ?? null;
  if (exterior) rest = rest.slice(0, rest.length - exterior.length - 3);
  return { star, quality, base: rest, exterior };
}

/** Identity of the bucket group a hash name belongs to: every version and
 *  exterior of one finish share it. */
export function groupKey(name: string): string {
  const parts = parseHashName(name);
  return `${parts.star ? STAR : ''}${parts.base}`;
}

/** Every market_hash_name Steam may file under the same group as `name`,
 *  `name` itself first. Names that do not exist simply get no backend entry.
 *  Items without exteriors or versions (cases, stickers, agents, …) and every
 *  non-CS2 app stay a single name. */
export function expandGroupNames(appid: number, name: string): string[] {
  if (appid !== 730) return [name];
  const parts = parseHashName(name);
  if (!parts.star && parts.quality === 'normal' && parts.exterior === null) return [name];
  // Knives and gloves have no Souvenir version; `★ StatTrak™ …` is the order.
  const prefixes = parts.star ? [STAR, `${STAR}${STATTRAK}`] : ['', STATTRAK, SOUVENIR];
  const exteriors: (string | null)[] = parts.exterior === null ? [null] : [...EXTERIORS];
  const names = [name];
  for (const prefix of prefixes) {
    for (const exterior of exteriors) {
      const candidate = `${prefix}${parts.base}${exterior ? ` (${exterior})` : ''}`;
      if (!names.includes(candidate)) names.push(candidate);
    }
  }
  return names;
}

export interface SteamTag {
  category: string;
  internalName: string;
}

/** Item-page filters from the URL Steam keeps in sync with its filter panel. */
export interface ListingFilters {
  /** `category_<Category>` → accepted tag internal names. */
  categories: ReadonlyMap<string, ReadonlySet<string>>;
  /** `price_max` in rubles: dearer lots are left out. null = no maximum. */
  maxPriceRub: number | null;
  /** False when the URL narrows the list by something we cannot apply to our
   *  lots (float/pattern properties, stickers, text, a maximum price in
   *  another currency): the page must then show no offers rather than offers
   *  Steam's list excludes. */
  supported: boolean;
}

/** Query params that never narrow our lots: ordering, localization and the
 *  minimum price. Steam carries the search page's price filter over to the
 *  item page, and a lot of ours below that minimum is exactly the better
 *  price our search badge promised. */
const NEUTRAL_PARAMS: ReadonlySet<string> = new Set([
  'appid', 'sort', 'dir', 'propertyid', 'l', 'cc', 'snr', 'start', 'count', 'price_min',
]);
const CATEGORY_PREFIX = 'category_';
/** Steam's price filter: kopecks, in the wallet currency (5 = RUB). */
const PRICE_MAX_PARAM = 'price_max';
const PRICE_CURRENCY_PARAM = 'price_currency';
const RUB_CURRENCY = '5';

/** The currency code only matters next to a maximum price. */
function isNeutral(key: string, params: URLSearchParams): boolean {
  return NEUTRAL_PARAMS.has(key) || (key === PRICE_CURRENCY_PARAM && !params.has(PRICE_MAX_PARAM));
}

export function parseListingFilters(search: string): ListingFilters {
  const params = new URLSearchParams(search);
  const categories = new Map<string, Set<string>>();
  let maxPriceRub: number | null = null;
  let supported = true;
  for (const [key, value] of params) {
    if (isNeutral(key, params) || key === PRICE_CURRENCY_PARAM) continue;
    if (key === PRICE_MAX_PARAM) {
      const kopecks = Number(value);
      if (params.get(PRICE_CURRENCY_PARAM) === RUB_CURRENCY && Number.isFinite(kopecks) && kopecks > 0) {
        maxPriceRub = kopecks / 100;
      } else {
        supported = false;
      }
      continue;
    }
    if (key.startsWith(CATEGORY_PREFIX) && key.length > CATEGORY_PREFIX.length && value) {
      const category = key.slice(CATEGORY_PREFIX.length);
      const values = categories.get(category) ?? new Set<string>();
      values.add(value);
      categories.set(category, values);
      continue;
    }
    supported = false;
  }
  return { categories, maxPriceRub, supported };
}

/** Stable text form of the filters: equal for URLs that show the same list. */
export function filtersIdentity(search: string): string {
  const params = new URLSearchParams(search);
  const kept: string[] = [];
  for (const [key, value] of params) {
    if (isNeutral(key, params)) continue;
    kept.push(`${key}=${value}`);
  }
  return kept.sort().join('&');
}

/** A version passes when, for every filtered category, it carries one of the
 *  accepted tags. Unknown tags (null) never pass a filter. */
export function matchesFilters(tags: readonly SteamTag[] | null, filters: ListingFilters): boolean {
  for (const [category, values] of filters.categories) {
    if (!tags) return false;
    if (!tags.some((tag) => tag.category === category && values.has(tag.internalName))) {
      return false;
    }
  }
  return true;
}
