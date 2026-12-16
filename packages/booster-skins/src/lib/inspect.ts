// 3D preview for CS2 lots in the cs2inspects viewer (`/view/`, WebGPU).
//
// Two inputs, best first:
// 1. The lot's Steam inspect link (`inspect_link`). The viewer takes its HEX
//    payload as `?inspectlink=<HEX>` and decodes the whole item itself —
//    stickers, patches and charms in their exact positions (several stickers
//    may share one slot), name tag, StatTrak™.
// 2. Without a link (older backend): the weapon (`defindex` from the lot, else
//    from market_hash_name), paint kit, seed and float as plain parameters
//    (`?defindex=&paintindex=&paintseed=&paintwear=`) — the bare skin.

import { SKIN_INSPECT_3D_URL } from '../urls';
import type { AppId, SkinLot } from './types';

/** CS2 item definition index per English weapon / knife / glove name. */
const DEFINDEX: Readonly<Record<string, number>> = {
  'Desert Eagle': 1, 'Dual Berettas': 2, 'Five-SeveN': 3, 'Glock-18': 4,
  'AK-47': 7, 'AUG': 8, 'AWP': 9, 'FAMAS': 10, 'G3SG1': 11, 'Galil AR': 13,
  'M249': 14, 'M4A4': 16, 'MAC-10': 17, 'P90': 19, 'MP5-SD': 23, 'UMP-45': 24,
  'XM1014': 25, 'PP-Bizon': 26, 'MAG-7': 27, 'Negev': 28, 'Sawed-Off': 29,
  'Tec-9': 30, 'Zeus x27': 31, 'P2000': 32, 'MP7': 33, 'MP9': 34, 'Nova': 35,
  'P250': 36, 'SCAR-20': 38, 'SG 553': 39, 'SSG 08': 40, 'M4A1-S': 60,
  'USP-S': 61, 'CZ75-Auto': 63, 'R8 Revolver': 64,
  'Bayonet': 500, 'Classic Knife': 503, 'Flip Knife': 505, 'Gut Knife': 506,
  'Karambit': 507, 'M9 Bayonet': 508, 'Huntsman Knife': 509,
  'Falchion Knife': 512, 'Bowie Knife': 514, 'Butterfly Knife': 515,
  'Shadow Daggers': 516, 'Paracord Knife': 517, 'Survival Knife': 518,
  'Ursus Knife': 519, 'Navaja Knife': 520, 'Nomad Knife': 521,
  'Stiletto Knife': 522, 'Talon Knife': 523, 'Skeleton Knife': 525,
  'Kukri Knife': 526,
  'Broken Fang Gloves': 4725, 'Bloodhound Gloves': 5027, 'Sport Gloves': 5030,
  'Driver Gloves': 5031, 'Hand Wraps': 5032, 'Moto Gloves': 5033,
  'Specialist Gloves': 5034, 'Hydra Gloves': 5035,
};


/** Upper bound for paint kit / seed values accepted from the bus. */
const MAX_INDEX = 100_000;
/** Inspect payloads are a few hundred hex chars; anything longer is junk. */
const MAX_INSPECT_HEX = 4096;
const INSPECT_HEX_RE = /^[0-9A-F]{16,}$/;
const INSPECT_LINK_PREFIX = 'steam://run/730//+csgo_econ_action_preview%20';

export interface InspectItem {
  defindex: number;
  paintindex: number;
  paintseed: number;
  /** Wear in [0, 1]. */
  paintwear: number;
  /** HEX payload of the lot's inspect link; when present the viewer is opened
   *  from it alone. */
  inspectHex?: string;
}

/** `★ StatTrak™ Karambit | Doppler (Factory New)` → 507. */
export function defindexOf(marketHashName: string): number | null {
  const rest = marketHashName.trim()
    .replace(/^★\s*/, '')
    .replace(/^(StatTrak™|Souvenir)\s+/, '');
  const pipe = rest.indexOf(' | ');
  const weapon = (pipe >= 0 ? rest.slice(0, pipe) : rest).trim();
  return Object.hasOwn(DEFINDEX, weapon) ? DEFINDEX[weapon]! : null;
}

function indexIn(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : null;
}

function wearIn(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : null;
}

function hexIn(value: unknown): string | null {
  return typeof value === 'string' && value.length <= MAX_INSPECT_HEX && INSPECT_HEX_RE.test(value)
    ? value
    : null;
}

/** HEX payload of an inspect link in the backend's exact form, else null. */
export function inspectHexOf(link: string | null | undefined): string | null {
  if (!link || !link.startsWith(INSPECT_LINK_PREFIX)) return null;
  return hexIn(link.slice(INSPECT_LINK_PREFIX.length));
}

/** 3D-viewer input for a CS2 lot, or null when there is nothing to show
 *  (Dota, an unknown item, a lot with neither an inspect link nor a usable
 *  paint kit). A missing seed or float renders as 0. */
export function inspectItemForLot(
  appid: AppId,
  marketHashName: string,
  lot: SkinLot,
): InspectItem | null {
  if (appid !== 730) return null;
  const defindex = indexIn(lot.defindex, 1, 65_535) ?? defindexOf(marketHashName);
  const seed = indexIn(lot.paintseed, 0, MAX_INDEX) ?? 0;
  const wear = lot.float == null || lot.float.trim() === '' ? null : wearIn(Number(lot.float));
  const inspectHex = inspectHexOf(lot.inspectLink);
  if (inspectHex) {
    // The link describes the item completely; the plain fields are only a
    // best-effort fallback in the bus payload.
    return {
      defindex: defindex ?? 1,
      paintindex: indexIn(lot.paintindex, 0, MAX_INDEX) ?? 0,
      paintseed: seed,
      paintwear: wear ?? 0,
      inspectHex,
    };
  }
  // A painted skin ("Weapon | Finish") with paint kit 0 is a backend data
  // error: the viewer would show the vanilla weapon. Only vanilla items
  // (e.g. "★ Karambit") legitimately have 0.
  const painted = marketHashName.includes(' | ');
  const paintindex = indexIn(lot.paintindex, painted ? 1 : 0, MAX_INDEX);
  if (defindex === null || paintindex === null) return null;
  return { defindex, paintindex, paintseed: seed, paintwear: wear ?? 0 };
}

/** Strict parse of a bus payload back into an InspectItem (Main side). */
export function toInspectItem(raw: unknown): InspectItem | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const defindex = indexIn(r['defindex'], 1, 65_535);
  const paintindex = indexIn(r['paintindex'], 0, MAX_INDEX);
  const paintseed = indexIn(r['paintseed'], 0, MAX_INDEX);
  const paintwear = wearIn(r['paintwear']);
  if (defindex === null || paintindex === null || paintseed === null || paintwear === null) {
    return null;
  }
  const item: InspectItem = { defindex, paintindex, paintseed, paintwear };
  // A present but malformed payload rejects the whole message: it was not
  // built by inspectItemForLot.
  if (r['inspectHex'] !== undefined) {
    const inspectHex = hexIn(r['inspectHex']);
    if (inspectHex === null) return null;
    item.inspectHex = inspectHex;
  }
  return item;
}

/** cs2inspects 3D viewer URL for an item. */
export function inspect3dUrl(item: InspectItem): string {
  if (item.inspectHex) {
    return `${SKIN_INSPECT_3D_URL}?${new URLSearchParams({ inspectlink: item.inspectHex }).toString()}`;
  }
  const query = new URLSearchParams({
    defindex: String(item.defindex),
    paintindex: String(item.paintindex),
    paintseed: String(item.paintseed),
    paintwear: String(item.paintwear),
  });
  return `${SKIN_INSPECT_3D_URL}?${query.toString()}`;
}
