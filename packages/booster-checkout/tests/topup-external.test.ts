import { describe, test, expect } from 'bun:test';
import {
  installExternalTopup,
  parseExternalAmount,
  EXTERNAL_TOPUP_TOPIC,
  EXTERNAL_TOPUP_RESULT_TOPIC,
} from '../src/main/topup-external';

function makeBus() {
  const subs = new Map<string, Set<(d: unknown) => void>>();
  const published: Array<{ topic: string; data: unknown }> = [];
  return {
    published,
    publish: (topic: string, data: unknown) => {
      published.push({ topic, data });
      subs.get(topic)?.forEach((cb) => cb(data));
    },
    subscribe: (topic: string, cb: (d: unknown) => void) => {
      let s = subs.get(topic); if (!s) { s = new Set(); subs.set(topic, s); }
      s.add(cb); return () => { s!.delete(cb); };
    },
  };
}

const results = (bus: ReturnType<typeof makeBus>) =>
  bus.published.filter((p) => p.topic === EXTERNAL_TOPUP_RESULT_TOPIC).map((p) => p.data);

describe('parseExternalAmount', () => {
  test('absent → null (no prefill)', () => {
    expect(parseExternalAmount(undefined)).toBeNull();
    expect(parseExternalAmount(null)).toBeNull();
  });
  test('positive number → floored', () => {
    expect(parseExternalAmount(500)).toBe(500);
    expect(parseExternalAmount(499.9)).toBe(499);
  });
  test('invalid → undefined', () => {
    for (const v of [0, -5, 0.5, NaN, Infinity, '500', {}, true]) {
      expect(parseExternalAmount(v)).toBeUndefined();
    }
  });
});

describe('installExternalTopup', () => {
  test('valid amount → open(amount) + ok reply', () => {
    const bus = makeBus(); const opened: Array<number | null> = [];
    installExternalTopup({ bus } as any, (a) => opened.push(a));
    bus.publish(EXTERNAL_TOPUP_TOPIC, { reqId: 'r1', amount: 750 });
    expect(opened).toEqual([750]);
    expect(results(bus)).toEqual([{ reqId: 'r1', ok: true }]);
  });

  test('no amount → open(null) + ok reply', () => {
    const bus = makeBus(); const opened: Array<number | null> = [];
    installExternalTopup({ bus } as any, (a) => opened.push(a));
    bus.publish(EXTERNAL_TOPUP_TOPIC, { reqId: 'r2' });
    expect(opened).toEqual([null]);
    expect(results(bus)).toEqual([{ reqId: 'r2', ok: true }]);
  });

  test('bad amount → bad-args, popup not opened', () => {
    const bus = makeBus(); const opened: Array<number | null> = [];
    installExternalTopup({ bus } as any, (a) => opened.push(a));
    bus.publish(EXTERNAL_TOPUP_TOPIC, { reqId: 'r3', amount: -1 });
    expect(opened).toEqual([]);
    expect(results(bus)).toEqual([{ reqId: 'r3', ok: false, error: 'bad-args' }]);
  });

  test('missing reqId → ignored', () => {
    const bus = makeBus(); const opened: Array<number | null> = [];
    installExternalTopup({ bus } as any, (a) => opened.push(a));
    bus.publish(EXTERNAL_TOPUP_TOPIC, { amount: 100 });
    expect(opened).toEqual([]);
    expect(results(bus)).toEqual([]);
  });

  test('unsubscribe stops handling', () => {
    const bus = makeBus(); const opened: Array<number | null> = [];
    const off = installExternalTopup({ bus } as any, (a) => opened.push(a));
    off();
    bus.publish(EXTERNAL_TOPUP_TOPIC, { reqId: 'r4', amount: 100 });
    expect(opened).toEqual([]);
  });
});
