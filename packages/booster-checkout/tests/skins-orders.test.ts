import { test, expect } from 'bun:test';
import type { BusApi } from '@steambalance/booster-framework/api-types';
import { SKINS_ORDER_CREATED_TOPIC, wireSkinsOrders } from '../src/main/skins-orders';
import { pluginMeta } from '../src/plugin-meta';

// booster-skins reports placed skins orders on its own bus topic; checkout
// must pick them up so they show in "My orders".

function makeBus() {
  const subs = new Map<string, Set<(data: unknown) => void>>();
  const bus: BusApi = {
    publish(topic, data) { for (const cb of subs.get(topic) ?? []) cb(data); },
    subscribe(topic, cb) {
      const set = subs.get(topic) ?? new Set();
      subs.set(topic, set);
      set.add(cb);
      return () => { set.delete(cb); };
    },
  };
  return { bus, count: (t: string) => subs.get(t)?.size ?? 0 };
}

test('the skins topic is in the subscribeTopics allow-list', () => {
  expect(pluginMeta.subscribeTopics).toContain(SKINS_ORDER_CREATED_TOPIC);
  expect(SKINS_ORDER_CREATED_TOPIC).toBe('booster-skins.order.created');
});

test('forwards a string uid and ignores malformed payloads', () => {
  const { bus } = makeBus();
  const got: string[] = [];
  wireSkinsOrders(bus, (uid) => got.push(uid));

  bus.publish(SKINS_ORDER_CREATED_TOPIC, { uid: 'a69f19ff-360f-4375-8294-62b70f995654' });
  bus.publish(SKINS_ORDER_CREATED_TOPIC, { uid: 42 });
  bus.publish(SKINS_ORDER_CREATED_TOPIC, null);
  bus.publish(SKINS_ORDER_CREATED_TOPIC, 'x');

  expect(got).toEqual(['a69f19ff-360f-4375-8294-62b70f995654']);
});

test('the returned cleanup unsubscribes', () => {
  const { bus, count } = makeBus();
  const off = wireSkinsOrders(bus, () => {});
  expect(count(SKINS_ORDER_CREATED_TOPIC)).toBe(1);
  off();
  expect(count(SKINS_ORDER_CREATED_TOPIC)).toBe(0);
});
