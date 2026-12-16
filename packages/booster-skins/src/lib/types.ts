// Wire-level types for the skins backend. Shapes are Appendix A of
// docs/superpowers/specs/2026-12-09-skins-plugin-design.md; the API client in
// ./api.ts is the only place that turns unknown JSON into these values.

export type AppId = 730 | 570;

/** Service item id (`itemId` of an order) per game. A game without an item is
 *  switched off in the admin: nothing is sold for it. */
export type ServiceItems = Partial<Record<AppId, number>>;

export interface SummaryEntry {
  minPriceRub: number;
  count: number;
}

/** `sticker`, an agent `patch`, or a `keychain` (charm, highlight charm,
 *  sticker slab). */
export type SkinStickerType = 'sticker' | 'patch' | 'keychain';

/** One applied sticker / patch / charm, in SalesPanel order. Every field past
 *  `type` may be missing (older backend) or null ("not set" / "could not be
 *  matched"): the card then draws from `img` + `marketHashName` alone. */
export interface SkinSticker {
  type: SkinStickerType;
  img: string | null;
  marketHashName: string | null;
  slot?: number | null;
  /** 0..1; null = not scratched. */
  wear?: number | null;
  stickerId?: number | null;
  keychainId?: number | null;
  /** Charm pattern (seed). */
  pattern?: number | null;
  highlightReel?: number | null;
  scale?: number | null;
  rotation?: number | null;
  offsetX?: number | null;
  offsetY?: number | null;
  offsetZ?: number | null;
}

/** Which version of a bucket group a lot is (set by the item page: the
 *  backend answers per exact name and does not repeat it on the lot). */
export interface LotVariant {
  marketHashName: string;
  /** Steam's localized name / type line for the card; null = unknown. */
  localizedName: string | null;
  type: string | null;
}

export interface SkinLot {
  itemId: string;
  variant?: LotVariant;
  float: string | null;
  paintseed: number | null;
  paintindex: number | null;
  phase: string | null;
  stickers: SkinSticker[];
  img: string | null;
  rarityColor: string | null;
  priceRub: number;
  /** «Inspect in game» link, only in the exact form
   *  `steam://run/730//+csgo_econ_action_preview%20<HEX>`; null for Dota 2,
   *  cases, capsules (and older backends, where the field is missing). */
  inspectLink?: string | null;
  /** Model id from the inspect link. */
  defindex?: number | null;
  /** Seller-set name tag: plain text only. */
  nametag?: string | null;
  /** StatTrak™ counter; null = not a StatTrak™ item. */
  stattrakKills?: number | null;
  /** New Year event tickets granted for buying this lot; null/0 = none (or an
   *  older backend without the field). */
  tickets?: number | null;
}

export interface LotsPage {
  items: SkinLot[];
  page: number;
  hasMore: boolean;
}

export type BusinessErrorCode =
  | 'item_unavailable'
  | 'price_changed'
  | 'trade_url_invalid'
  | 'cannot_buy'
  | 'temporarily_unavailable'
  /** `itemId` belongs to another game than the lot (stale item cache). */
  | 'game_mismatch';

export type CreateOrderOutcome =
  | { kind: 'ok'; redirectUrl: string; uid: string }
  | { kind: 'business'; code: BusinessErrorCode; message: string | null; priceRub?: number }
  | { kind: 'http'; status: number; message: string | null }
  | { kind: 'transport'; message: string };

export interface SkinsApi {
  getPaymentId(): Promise<string | null>;
  /** Active service items per game; null = the request failed or no game is on sale. */
  getServiceItems(paymentId: string): Promise<ServiceItems | null>;
  /** null = the request failed; a name missing from the record has no lots. */
  getSummary(
    appid: AppId,
    names: readonly string[],
    paymentId: string,
    signal?: AbortSignal,
  ): Promise<Record<string, SummaryEntry> | null>;
  /** The game's cheapest lot in whole rubles (the same pricing as
   *  getSummary for this payment id); null = no lots, or the request failed. */
  getMinPrice(appid: AppId, paymentId: string): Promise<number | null>;
  getLots(
    appid: AppId,
    name: string,
    page: number,
    paymentId: string,
  ): Promise<LotsPage | null>;
  createOrder(input: {
    itemId: number;
    paymentId: string;
    tradeUrl: string;
    lotId: string;
    priceRub: number;
  }): Promise<CreateOrderOutcome>;
}
