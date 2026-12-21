import { describe, test, expect } from 'bun:test';
import { OUR_TRADES_KEY, readOurTrades, rememberOurTrade } from '../src/main/our-trades';

function mk(initial?: unknown, failWrite = false) {
  const store: Record<string, unknown> = {};
  if (initial !== undefined) store[OUR_TRADES_KEY] = initial;
  const warns: string[] = [];
  const configs = {
    read: async (k: string) => store[k],
    write: async (k: string, v: unknown) => { if (failWrite) throw new Error('w'); store[k] = v; },
  } as any;
  const log = { trace() {}, debug() {}, info() {}, warn: (m: string) => { warns.push(m); }, error() {} } as any;
  return { store, warns, configs, log };
}

describe('our trades', () => {
  test('key', () => { expect(OUR_TRADES_KEY).toBe('our_trades'); });
  test('read: absent/garbage -> []', async () => {
    expect(await readOurTrades(mk().configs)).toEqual([]);
    expect(await readOurTrades(mk('x').configs)).toEqual([]);
    expect(await readOurTrades(mk([1, '12a', '', '5']).configs)).toEqual(['5']);
  });
  test('read: throwing configs -> []', async () => {
    const c = { read: async () => { throw new Error('r'); } } as any;
    expect(await readOurTrades(c)).toEqual([]);
  });
  test('remember: no duplicates', async () => {
    const t = mk(['1']);
    await rememberOurTrade(t.configs, '2', t.log);
    await rememberOurTrade(t.configs, '1', t.log);
    expect(t.store[OUR_TRADES_KEY]).toEqual(['1', '2']);
  });
  test('remember: 101st evicts oldest', async () => {
    const t = mk(Array.from({ length: 100 }, (_, i) => String(i + 1)));
    await rememberOurTrade(t.configs, '101', t.log);
    const v = t.store[OUR_TRADES_KEY] as string[];
    expect(v.length).toBe(100);
    expect(v[0]).toBe('2');
    expect(v[99]).toBe('101');
  });
  test('remember: garbage id ignored', async () => {
    const t = mk(['1']);
    for (const id of ['12a', '', '1'.repeat(21)]) await rememberOurTrade(t.configs, id, t.log);
    expect(t.store[OUR_TRADES_KEY]).toEqual(['1']);
  });
  test('remember: write failure is swallowed with a warn', async () => {
    const t = mk(undefined, true);
    await rememberOurTrade(t.configs, '7', t.log);
    expect(t.warns.length).toBe(1);
  });
});
