import { describe, test, expect } from 'bun:test';
import { addSkinOrder, pruneSkinOrders, sanitizeSkinOrders, SKIN_ORDER_TTL_MS } from '../src/main/skin-orders-store';

const U = (n: number) => `0000000${n}-aaaa-bbbb`.slice(-17).padStart(17, '0');

describe('skin-orders-store', () => {
  test('add dedups and moves to the end', () => {
    const l = addSkinOrder(addSkinOrder([], 'aaaaaaaa-1', 1), 'aaaaaaaa-1', 2);
    expect(l).toEqual([{ uid: 'aaaaaaaa-1', added_at: 2 }]);
  });
  test('add caps at 20 FIFO', () => {
    let l: ReturnType<typeof addSkinOrder> = [];
    for (let i = 0; i < 25; i++) l = addSkinOrder(l, `aaaaaaa${String(i).padStart(2, '0')}`, i);
    expect(l.length).toBe(20);
    expect(l[0]!.added_at).toBe(5);
  });
  test('invalid uid ignored', () => {
    expect(addSkinOrder([], 'zz', 1)).toEqual([]);
  });
  test('prune drops entries older than 2h', () => {
    const now = 10 * SKIN_ORDER_TTL_MS;
    const l = [{ uid: 'aaaaaaaa-1', added_at: now - SKIN_ORDER_TTL_MS - 1 }, { uid: 'aaaaaaaa-2', added_at: now - 1000 }];
    expect(pruneSkinOrders(l, now)).toEqual([l[1]!]);
  });
  test('sanitize drops garbage', () => {
    expect(sanitizeSkinOrders('x')).toEqual([]);
    expect(sanitizeSkinOrders([null, { uid: 'bad', added_at: 1 }, { uid: 'aaaaaaaa-1', added_at: 'n' }, { uid: 'aaaaaaaa-2', added_at: 5 }]))
      .toEqual([{ uid: 'aaaaaaaa-2', added_at: 5 }]);
  });
});
