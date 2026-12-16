// Wire-level types for the skins backend. Shapes are Appendix A of
// docs/superpowers/specs/2026-12-09-skins-plugin-design.md; the API client in
// ./api.ts is the only place that turns unknown JSON into these values.

export type AppId = 730 | 570;

export interface SummaryEntry {
  minPriceRub: number;
  count: number;
}

export interface SkinSticker {
  img: string | null;
  marketHashName: string | null;
}

export interface SkinLot {
  itemId: string;
  float: string | null;
  paintseed: number | null;
  paintindex: number | null;
  phase: string | null;
  stickers: SkinSticker[];
  img: string | null;
  rarityColor: string | null;
  priceRub: number;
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
  | 'temporarily_unavailable';

export type CreateOrderOutcome =
  | { kind: 'ok'; redirectUrl: string; uid: string }
  | { kind: 'business'; code: BusinessErrorCode; message: string | null; priceRub?: number }
  | { kind: 'http'; status: number; message: string | null }
  | { kind: 'transport'; message: string };

export interface SkinsApi {
  getPaymentId(): Promise<string | null>;
  getServiceItem(paymentId: string): Promise<number | null>;
  getSummary(
    appid: AppId,
    names: readonly string[],
    paymentId: string,
  ): Promise<Record<string, SummaryEntry>>;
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
