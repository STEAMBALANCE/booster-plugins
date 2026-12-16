import { describe, expect, test } from 'bun:test';
import { formatRub } from '../src/lib/format';

describe('formatRub', () => {
  test('groups thousands with a no-break space and uses a decimal comma, like Steam', () => {
    expect(formatRub(5)).toBe('5');
    expect(formatRub(850)).toBe('850');
    expect(formatRub(2733)).toBe('2 733');
    expect(formatRub(27334)).toBe('27 334');
    expect(formatRub(148387.16)).toBe('148 387,16');
  });
});
