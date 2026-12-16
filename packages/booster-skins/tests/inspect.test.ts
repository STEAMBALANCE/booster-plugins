// 3D preview: a lot is turned into a cs2inspects viewer URL (inspect link or
// plain parameters).
// The golden URL below was opened on 3d.cs2inspects.com (2026-12-10) and
// rendered AK-47 | Nightwish with pattern 327 and wear 0.069782; the knife
// case rendered ★ Karambit | Doppler (Phase 1) in the Knife slot.

import { describe, expect, test } from 'bun:test';
import {
  defindexOf, inspect3dUrl, inspectHexOf, inspectItemForLot, toInspectItem,
} from '../src/lib/inspect';
import type { SkinLot } from '../src/lib/types';

function lot(extra: Partial<SkinLot> = {}): SkinLot {
  return {
    itemId: '167587436',
    float: '0.069782',
    paintseed: 327,
    paintindex: 1141,
    phase: null,
    stickers: [],
    img: null,
    rarityColor: 'eb4b4b',
    priceRub: 7358,
    ...extra,
  };
}

describe('defindexOf', () => {
  test('maps weapons, knives and gloves to their def index', () => {
    expect(defindexOf('AK-47 | Nightwish (Factory New)')).toBe(7);
    expect(defindexOf('★ Karambit | Doppler (Factory New)')).toBe(507);
    expect(defindexOf('★ Sport Gloves | Vice (Field-Tested)')).toBe(5030);
    expect(defindexOf('★ Karambit')).toBe(507);
    expect(defindexOf('SSG 08 | Dragonfire (Minimal Wear)')).toBe(40);
  });

  test('skips StatTrak™ and Souvenir prefixes', () => {
    expect(defindexOf('StatTrak™ AWP | Asiimov (Field-Tested)')).toBe(9);
    expect(defindexOf('★ StatTrak™ Butterfly Knife | Fade (Factory New)')).toBe(515);
    expect(defindexOf('Souvenir AWP | Dragon Lore (Factory New)')).toBe(9);
  });

  test('unknown items yield null', () => {
    expect(defindexOf('Sticker | Tyloo | London 2018')).toBeNull();
    expect(defindexOf('Dreams & Nightmares Case')).toBeNull();
    expect(defindexOf('constructor | x')).toBeNull();
  });
});

describe('inspectItemForLot', () => {
  test('builds the viewer input from the lot and its name', () => {
    expect(inspectItemForLot(730, 'AK-47 | Nightwish (Factory New)', lot())).toEqual({
      defindex: 7, paintindex: 1141, paintseed: 327, paintwear: 0.069782,
    });
  });

  test('a missing or bad float / seed renders as 0; a missing paint kit gives null', () => {
    const name = 'AWP | Asiimov (Field-Tested)';
    expect(inspectItemForLot(730, name, lot({ float: null, paintseed: null })))
      .toEqual({ defindex: 9, paintindex: 1141, paintseed: 0, paintwear: 0 });
    expect(inspectItemForLot(730, name, lot({ float: 'abc' }))!.paintwear).toBe(0);
    expect(inspectItemForLot(730, name, lot({ float: '1.5' }))!.paintwear).toBe(0);
    expect(inspectItemForLot(730, name, lot({ paintindex: null }))).toBeNull();
  });

  test('paint kit 0 is rejected for a painted skin but fine for a vanilla knife', () => {
    // Real backend lot: MP9 | Starlight Protector with paintindex 0.
    expect(inspectItemForLot(730, 'MP9 | Starlight Protector (Battle-Scarred)', lot({ paintindex: 0 })))
      .toBeNull();
    expect(inspectItemForLot(730, '★ Karambit', lot({ paintindex: 0 }))!.paintindex).toBe(0);
  });

  test('no item for Dota, unknown items or out-of-range paint kits', () => {
    expect(inspectItemForLot(570, 'AK-47 | Nightwish (Factory New)', lot())).toBeNull();
    expect(inspectItemForLot(730, 'Sticker | Tyloo | London 2018', lot())).toBeNull();
    expect(inspectItemForLot(730, 'AK-47 | Nightwish (Factory New)', lot({ paintindex: -1 }))).toBeNull();
  });
});

describe('toInspectItem', () => {
  const ok = { defindex: 7, paintindex: 1141, paintseed: 327, paintwear: 0.069782 };

  test('accepts a well-formed item and drops unknown keys', () => {
    expect(toInspectItem({ ...ok, url: 'https://evil.example/' })).toEqual(ok);
  });

  test('rejects anything malformed', () => {
    for (const bad of [
      null, 'x', 42, [ok],
      { ...ok, defindex: 0 }, { ...ok, defindex: 1.5 }, { ...ok, defindex: '7' },
      { ...ok, paintindex: -1 }, { ...ok, paintseed: 100_001 },
      { ...ok, paintwear: -0.1 }, { ...ok, paintwear: 1.01 }, { ...ok, paintwear: Number.NaN },
    ]) {
      expect(toInspectItem(bad)).toBeNull();
    }
  });
});

describe('inspect3dUrl', () => {
  test('builds the cs2inspects viewer url', () => {
    expect(inspect3dUrl({ defindex: 7, paintindex: 1141, paintseed: 327, paintwear: 0.069782 }))
      .toBe('https://3d.cs2inspects.com/view/?defindex=7&paintindex=1141&paintseed=327&paintwear=0.069782');
    expect(inspect3dUrl({ defindex: 507, paintindex: 418, paintseed: 9, paintwear: 0.0353 }))
      .toBe('https://3d.cs2inspects.com/view/?defindex=507&paintindex=418&paintseed=9&paintwear=0.0353');
  });
});


describe('inspect link in 3D', () => {
  const HEX = '00180720A106280838A3D9E1C3044097' + 'AB'.repeat(30);
  const LINK = 'steam://run/730//+csgo_econ_action_preview%20' + HEX;

  test('inspectHexOf takes the payload of a well-formed link only', () => {
    expect(inspectHexOf(LINK)).toBe(HEX);
    expect(inspectHexOf(null)).toBeNull();
    expect(inspectHexOf(undefined)).toBeNull();
    expect(inspectHexOf(LINK.toLowerCase())).toBeNull();
    expect(inspectHexOf(LINK + '%20')).toBeNull();
    expect(inspectHexOf('steam://run/730//+csgo_econ_action_preview%20ABCD')).toBeNull();
  });

  test('a lot with a link opens the viewer from the link alone', () => {
    const item = inspectItemForLot(730, 'AK-47 | Asiimov (Field-Tested)', lot({ inspectLink: LINK }))!;
    expect(item.inspectHex).toBe(HEX);
    expect(inspect3dUrl(item)).toBe(`https://3d.cs2inspects.com/view/?inspectlink=${HEX}`);
  });

  test('a link makes 3D available even without a paint kit or a known weapon', () => {
    const item = inspectItemForLot(730, 'Charm | Baby Karat T', lot({ inspectLink: LINK, paintindex: null }));
    expect(item?.inspectHex).toBe(HEX);
    expect(inspectItemForLot(570, 'AK-47 | Asiimov (Field-Tested)', lot({ inspectLink: LINK }))).toBeNull();
  });

  test('without a link the defindex from the lot wins over the name', () => {
    const item = inspectItemForLot(730, 'Some | Renamed Item (Field-Tested)', lot({ defindex: 60 }))!;
    expect(item).toEqual({ defindex: 60, paintindex: 1141, paintseed: 327, paintwear: 0.069782 });
    expect(inspect3dUrl(item)).not.toContain('inspectlink');
    expect(inspectItemForLot(730, 'AK-47 | Nightwish (Factory New)', lot({ defindex: null }))!.defindex).toBe(7);
  });

  test('the bus parse keeps a valid payload and rejects a malformed one', () => {
    const base = { defindex: 7, paintindex: 801, paintseed: 1, paintwear: 0.3 };
    expect(toInspectItem({ ...base, inspectHex: HEX })).toEqual({ ...base, inspectHex: HEX });
    for (const bad of [HEX.toLowerCase(), 'ABC', LINK, 42, 'A'.repeat(4097)]) {
      expect(toInspectItem({ ...base, inspectHex: bad })).toBeNull();
    }
  });
});
