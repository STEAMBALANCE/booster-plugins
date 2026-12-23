import { describe, expect, test } from 'bun:test';
import {
  expandGroupNames, filtersIdentity, groupKey, matchesFilters, parseHashName,
  parseListingFilters,
} from '../src/lib/variants';

describe('parseHashName', () => {
  test('splits star, quality, base and exterior', () => {
    expect(parseHashName('★ StatTrak™ Karambit | Doppler (Factory New)')).toEqual({
      star: true, quality: 'strange', base: 'Karambit | Doppler', exterior: 'Factory New',
    });
    expect(parseHashName('Souvenir AK-47 | Asiimov (Minimal Wear)')).toEqual({
      star: false, quality: 'tournament', base: 'AK-47 | Asiimov', exterior: 'Minimal Wear',
    });
    expect(parseHashName('Sticker | Fnatic (Holo) | Paris 2023')).toEqual({
      star: false, quality: 'normal', base: 'Sticker | Fnatic (Holo) | Paris 2023', exterior: null,
    });
  });

  test('every version of one finish shares the group key', () => {
    expect(groupKey('StatTrak™ AK-47 | Asiimov (Field-Tested)')).toBe('AK-47 | Asiimov');
    expect(groupKey('AK-47 | Asiimov (Battle-Scarred)')).toBe('AK-47 | Asiimov');
    expect(groupKey('★ StatTrak™ Karambit | Doppler (Factory New)')).toBe('★ Karambit | Doppler');
  });
});

describe('expandGroupNames', () => {
  test('a weapon skin expands to every quality and exterior, itself first', () => {
    const names = expandGroupNames(730, 'AK-47 | Asiimov (Minimal Wear)');
    expect(names[0]).toBe('AK-47 | Asiimov (Minimal Wear)');
    expect(names).toHaveLength(15);
    expect(names).toContain('StatTrak™ AK-47 | Asiimov (Factory New)');
    expect(names).toContain('Souvenir AK-47 | Asiimov (Battle-Scarred)');
    expect(new Set(names).size).toBe(names.length);
  });

  test('knives get StatTrak but no Souvenir; vanilla knives no exterior', () => {
    const knife = expandGroupNames(730, '★ Karambit | Doppler (Factory New)');
    expect(knife).toHaveLength(10);
    expect(knife).toContain('★ StatTrak™ Karambit | Doppler (Minimal Wear)');
    expect(knife.some((name) => name.includes('Souvenir'))).toBe(false);
    expect(expandGroupNames(730, '★ Karambit')).toEqual(['★ Karambit', '★ StatTrak™ Karambit']);
  });

  test('items without versions and other apps stay one name', () => {
    expect(expandGroupNames(730, 'Dreams & Nightmares Case')).toEqual(['Dreams & Nightmares Case']);
    expect(expandGroupNames(570, 'Dragonclaw Hook')).toEqual(['Dragonclaw Hook']);
  });
});

describe('listing filters', () => {
  const tags = [
    { category: 'Quality', internalName: 'strange' },
    { category: 'Exterior', internalName: 'WearCategory0' },
  ];

  test('category params filter by tag; neutral params are ignored', () => {
    const filters = parseListingFilters('?category_Quality=strange&appid=730&sort=0&dir=1');
    expect(filters.supported).toBe(true);
    expect(matchesFilters(tags, filters)).toBe(true);
    expect(matchesFilters([{ category: 'Quality', internalName: 'normal' }], filters)).toBe(false);
    expect(matchesFilters(null, filters)).toBe(false);
  });

  test('several values of one category are alternatives', () => {
    const filters = parseListingFilters('?category_Exterior=WearCategory1&category_Exterior=WearCategory0');
    expect(matchesFilters(tags, filters)).toBe(true);
  });

  test('no filters let every version through', () => {
    const filters = parseListingFilters('');
    expect(filters.supported).toBe(true);
    expect(matchesFilters(null, filters)).toBe(true);
  });

  test('filters we cannot apply to lots are reported as unsupported', () => {
    expect(parseListingFilters('?assetproperty=CAEQAQ').supported).toBe(false);
  });

  test('a minimum price never hides our cheaper lots; a ruble maximum is a bound', () => {
    const min = parseListingFilters('?price_min=3000&price_currency=5');
    expect(min.supported).toBe(true);
    expect(min.maxPriceRub).toBeNull();
    expect(parseListingFilters('?price_min=100&price_currency=1').supported).toBe(true);

    const both = parseListingFilters('?price_min=3000&price_max=10050&price_currency=5');
    expect(both.supported).toBe(true);
    expect(both.maxPriceRub).toBe(100.5);
  });

  test('a maximum we cannot read in rubles is unsupported', () => {
    expect(parseListingFilters('?price_max=100&price_currency=1').supported).toBe(false);
    expect(parseListingFilters('?price_max=100').supported).toBe(false);
    expect(parseListingFilters('?price_max=abc&price_currency=5').supported).toBe(false);
  });

  test('identity ignores the minimum price and keeps the maximum', () => {
    expect(filtersIdentity('?price_min=3000&price_currency=5')).toBe(filtersIdentity(''));
    expect(filtersIdentity('?price_max=3000&price_currency=5')).not.toBe(filtersIdentity(''));
    expect(filtersIdentity('?price_max=3000&price_currency=5'))
      .not.toBe(filtersIdentity('?price_max=3000&price_currency=1'));
  });

  test('identity ignores ordering and neutral params', () => {
    expect(filtersIdentity('?category_Quality=strange&appid=730&sort=1'))
      .toBe(filtersIdentity('?sort=0&category_Quality=strange'));
    expect(filtersIdentity('?category_Quality=strange'))
      .not.toBe(filtersIdentity('?category_Quality=normal'));
  });
});
