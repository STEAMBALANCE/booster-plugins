import type { BusApi } from '@steambalance/booster-framework/api-types';

/** Published by booster-skins (Web context, steamcommunity.com) once the
 *  backend has created a skins order: `{ uid }`. Must stay in
 *  plugin-meta.ts `subscribeTopics`. */
export const SKINS_ORDER_CREATED_TOPIC = 'booster-skins.order.created';

/** Feed skins order uids into the "My orders" history. The payload comes from
 *  another plugin, so only a string uid passes; the sink (persistOrderUid)
 *  re-validates its shape. Returns the unsubscribe. */
export function wireSkinsOrders(bus: BusApi, onOrderUid: (uid: string) => void): () => void {
  return bus.subscribe(SKINS_ORDER_CREATED_TOPIC, (data) => {
    const uid = (data as { uid?: unknown } | null)?.uid;
    if (typeof uid === 'string') onOrderUid(uid);
  });
}
