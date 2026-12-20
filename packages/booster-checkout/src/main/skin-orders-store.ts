import { isValidUid, MAX_ORDER_UIDS } from './order-uids';

// Skins orders the poller watches for a seller trade offer. Pure functions;
// the poller / install.ts wrap them in configs read/write.
export const SKIN_ORDERS_KEY = 'skin_orders';
export const SKIN_ORDER_TTL_MS = 2 * 60 * 60 * 1000;

export interface SkinOrder { uid: string; added_at: number }

export function addSkinOrder(list: readonly SkinOrder[], uid: string, nowMs: number): SkinOrder[] {
  if (!isValidUid(uid)) return [...list];
  const next = [...list.filter((o) => o.uid !== uid), { uid, added_at: nowMs }];
  return next.length > MAX_ORDER_UIDS ? next.slice(next.length - MAX_ORDER_UIDS) : next;
}

export function pruneSkinOrders(list: readonly SkinOrder[], nowMs: number): SkinOrder[] {
  return list.filter((o) => nowMs - o.added_at <= SKIN_ORDER_TTL_MS);
}

export function sanitizeSkinOrders(raw: unknown): SkinOrder[] {
  if (!Array.isArray(raw)) return [];
  const out: SkinOrder[] = [];
  for (const o of raw) {
    const r = o as { uid?: unknown; added_at?: unknown } | null;
    if (r && isValidUid(r.uid) && typeof r.added_at === 'number' && Number.isFinite(r.added_at)) {
      out.push({ uid: r.uid, added_at: r.added_at });
    }
  }
  return out.slice(-MAX_ORDER_UIDS);
}
