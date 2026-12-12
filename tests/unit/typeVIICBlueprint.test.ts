// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../src/i18n/index.ts';
import {
  BLUEPRINT_GEOMETRY,
  BOW_TUBE_LAYOUT,
  BULKHEAD_FRAMES,
  DECK_GUN_Z,
  RESERVE_STOWAGE,
  STERN_TUBE_LAYOUT,
  TORPEDO_LENGTH_M,
  TUBE_LENGTH_M,
  TypeVIICBlueprint,
  frameZ,
} from '../../src/ui/typeVIICBlueprint.ts';
import {
  BOW_TORPEDO_DOORS,
  BRIDGE_TOP_Y,
  DECK_GUN_Z as MODEL_DECK_GUN_Z,
  KEEL_Y,
  TOWER,
  TYPE_VIIC_DIMENSIONS,
  deckYAt,
} from '../../src/rendering/uboat/typeVIIC.ts';

type Pt = readonly [number, number];

function inside(poly: readonly Pt[], [z, y]: Pt): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [zi, yi] = poly[i]!;
    const [zj, yj] = poly[j]!;
    if (yi > y !== yj > y && z < ((zj - zi) * (y - yi)) / (yj - yi) + zi) hit = !hit;
  }
  return hit;
}

const hull = [...BLUEPRINT_GEOMETRY.hullDeck, ...BLUEPRINT_GEOMETRY.hullBelow];
const zs = hull.map(([z]) => z);
const ys = hull.map(([, y]) => y);

describe('Type VII C blueprint against the historical references', () => {
  it('keeps the length, draught and midships deck of the 3D model tables', () => {
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(TYPE_VIIC_DIMENSIONS.lengthOverallM, 0);
    expect(Math.min(...ys)).toBeCloseTo(KEEL_Y, 2);
    const midDeck = BLUEPRINT_GEOMETRY.hullDeck.find(([z]) => z === 8.45)![1];
    expect(midDeck).toBeCloseTo(deckYAt(0), 2);
  });

  it('carries the period plans’ casing sheer: bow ~0.7 m up, stern casing lower', () => {
    const deck = BLUEPRINT_GEOMETRY.hullDeck;
    const bow = deck[deck.length - 1]![1] - deckYAt(0);
    const stern = deckYAt(0) - deck[0]![1];
    expect(bow).toBeGreaterThan(0.5);
    expect(bow).toBeLessThan(0.9);
    expect(stern).toBeGreaterThan(0.5);
  });

  it('places tower, deck gun and torpedo muzzles where the 3D model has them', () => {
    const tower = BLUEPRINT_GEOMETRY.tower;
    expect(Math.max(...tower.map(([, y]) => y))).toBeGreaterThanOrEqual(BRIDGE_TOP_Y);
    expect(tower.some(([z, y]) => z === TOWER.topFrontZ && Math.abs(y - BRIDGE_TOP_Y) < 0.01)).toBe(
      true,
    );
    expect(DECK_GUN_Z).toBe(MODEL_DECK_GUN_Z);
    expect(BOW_TUBE_LAYOUT[0].muzzleZ).toBe(BOW_TORPEDO_DOORS.muzzleForwardM);
    expect(BOW_TUBE_LAYOUT[2].muzzleZ).toBe(BOW_TORPEDO_DOORS.lowerMuzzleForwardM);
  });

  it('draws the saddle tanks below the casing and above the keel', () => {
    for (const p of BLUEPRINT_GEOMETRY.saddleTank) {
      expect(inside(hull, p)).toBe(true);
    }
  });

  it('orders the compartments by the manual’s pressure-hull frames, control room under the tower', () => {
    const bulkheads = BULKHEAD_FRAMES.map(frameZ);
    expect(bulkheads.toSorted((a, b) => a - b)).toEqual(bulkheads);
    expect(frameZ(39)).toBeLessThan(TOWER.attackPeriscopeZ);
    expect(frameZ(50.5)).toBeGreaterThan(TOWER.attackPeriscopeZ);
    expect(frameZ(50.5)).toBeLessThan(DECK_GUN_Z);
  });

  it('fits every tube and stowed torpedo inside the hull it belongs to', () => {
    const ph = BLUEPRINT_GEOMETRY.pressureHull;
    // Breech ends inside the pressure hull, muzzles inside the outer hull.
    for (const tube of BOW_TUBE_LAYOUT) {
      expect(inside(ph, [tube.muzzleZ - TUBE_LENGTH_M + 0.1, tube.y])).toBe(true);
      expect(inside(hull, [tube.muzzleZ, tube.y - 0.2])).toBe(true);
    }
    expect(inside(ph, [STERN_TUBE_LAYOUT.muzzleZ + TUBE_LENGTH_M - 0.1, STERN_TUBE_LAYOUT.y])).toBe(
      true,
    );
    // Six in the bow torpedo room, two in the upper-deck containers outside the pressure hull.
    RESERVE_STOWAGE.forEach((slot, i) => {
      const ends: Pt[] = [
        [slot.tailZ, slot.y],
        [slot.tailZ + TORPEDO_LENGTH_M - 0.5, slot.y - 0.15],
      ];
      for (const end of ends) {
        expect(inside(ph, end)).toBe(i < 6);
        expect(inside(hull, end)).toBe(true);
      }
    });
    const roomTails = RESERVE_STOWAGE.slice(0, 6).map((slot) => slot.tailZ);
    expect(Math.min(...roomTails)).toBeGreaterThanOrEqual(frameZ(63));
  });
});

describe('TypeVIICBlueprint indicators', () => {
  afterEach(() => setLocale('es'));

  const ready = { state: 'ready', progress: 0, seconds: 0, tip: 'Tubo I' } as const;

  it('keeps the historical drawing and the live indicators in separate layers', () => {
    const bp = new TypeVIICBlueprint();
    const art = bp.element.querySelector('.bp-art')!;
    const ind = bp.element.querySelector('.bp-ind')!;
    expect(ind.querySelectorAll('.bp-tube')).toHaveLength(5);
    expect(ind.querySelectorAll('.bp-reserve-slot')).toHaveLength(8);
    expect(art.querySelector('[data-state], [data-loaded], .bp-tube, .bp-plate')).toBeNull();
    expect([...ind.querySelectorAll('.bp-plate text')].map((n) => n.textContent)).toEqual([
      'I',
      '',
      'II',
      '',
      'III',
      '',
      'IV',
      '',
      'V',
      '',
    ]);
  });

  it('shows tube states, reload progress and the countdown', () => {
    const bp = new TypeVIICBlueprint();
    const tube = bp.element.querySelector<SVGGElement>('[data-tube="2"]')!;
    const load = tube.querySelector<SVGPathElement>('.bp-load')!;
    bp.setTube(1, { state: 'reloading', progress: 0.25, seconds: 27, tip: 'Tubo II' });
    expect(tube.dataset['state']).toBe('reloading');
    expect(tube.querySelector('.bp-plate-timer')!.textContent).toBe('27s');
    expect(tube.querySelector('title')!.textContent).toBe('Tubo II');
    expect(load.style.transform).toBe('translateX(-56.6px)');
    bp.setTube(1, ready);
    expect(tube.dataset['state']).toBe('ready');
    expect(load.style.transform).toBe('none');
    expect(tube.querySelector('.bp-plate-timer')!.textContent).toBe('');
  });

  it('runs the stern torpedo out aft', () => {
    const bp = new TypeVIICBlueprint();
    bp.setTube(4, { ...ready, state: 'firing' });
    const load = bp.element.querySelector<SVGPathElement>('[data-tube="5"] .bp-load')!;
    expect(load.style.transform).toBe('translateX(-40px)');
  });

  it('rewrites the DOM only when a tube changes', () => {
    const bp = new TypeVIICBlueprint();
    const tube = bp.element.querySelector<SVGGElement>('[data-tube="1"]')!;
    bp.setTube(0, ready);
    tube.dataset['state'] = 'sentinel';
    bp.setTube(0, ready);
    expect(tube.dataset['state']).toBe('sentinel');
  });

  it('empties reserve stowage in crew order and reports door state', () => {
    const bp = new TypeVIICBlueprint();
    bp.setReserve(3, 'Reserva de proa: 3');
    const loaded = [...bp.element.querySelectorAll<SVGPathElement>('.bp-reserve-slot')].map(
      (slot) => slot.dataset['loaded'],
    );
    // Above-floor torpedoes go first, the upper-deck containers last.
    expect(loaded).toEqual(['false', 'false', 'false', 'false', 'false', 'true', 'true', 'true']);
    bp.setDoors('locked');
    expect(bp.element.dataset['doors']).toBe('locked');
  });

  it('labels the drawing in the active language', () => {
    setLocale('en');
    const bp = new TypeVIICBlueprint();
    const texts = [...bp.element.querySelectorAll('.bp-art text')].map((n) => n.textContent);
    expect(texts).toContain('Type VII C');
    expect(texts).toContain('Forward torpedo room');
    setLocale('ca');
    const ca = new TypeVIICBlueprint();
    expect([...ca.element.querySelectorAll('.bp-art text')].map((n) => n.textContent)).toContain(
      'Cambra de torpedes de proa',
    );
  });
});
