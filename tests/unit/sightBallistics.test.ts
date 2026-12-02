// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROJECTILE_CONFIG,
  flatFireSuperelevationDeg,
} from '../../src/simulation/artilleryProjectiles.ts';
import { DEFAULT_DECK_GUN_CONFIG } from '../../src/simulation/artilleryMount.ts';
import { sightRangeMarks } from '../../src/ui/deckGunHud.ts';

const V = DEFAULT_DECK_GUN_CONFIG.muzzleVelocityMps;
const K = DEFAULT_DECK_GUN_CONFIG.dragCoeffPerM;

describe('flatFireSuperelevationDeg (deck-gun sight calibration)', () => {
  it('matches the vacuum closed form when drag is zero', () => {
    const g = DEFAULT_PROJECTILE_CONFIG.gravityMps2;
    for (const range of [500, 2000, 6000]) {
      const expected = ((Math.asin((g * range) / (V * V)) / 2) * 180) / Math.PI;
      expect(flatFireSuperelevationDeg(range, V, 0)).toBeCloseTo(expected, 2);
    }
  });

  it('grows with range and needs more elevation with drag than in vacuum', () => {
    const ranges = [500, 1000, 1500, 2000, 3000, 4000];
    const angles = ranges.map((r) => flatFireSuperelevationDeg(r, V, K));
    for (let i = 1; i < angles.length; i++) expect(angles[i]!).toBeGreaterThan(angles[i - 1]!);
    expect(angles[3]!).toBeGreaterThan(flatFireSuperelevationDeg(2000, V, 0));
    expect(angles[0]!).toBeGreaterThan(0);
  });

  it('is deterministic, zero at zero range and NaN beyond maximum range', () => {
    expect(flatFireSuperelevationDeg(1500, V, K)).toBe(flatFireSuperelevationDeg(1500, V, K));
    expect(flatFireSuperelevationDeg(0, V, K)).toBe(0);
    expect(flatFireSuperelevationDeg(1e7, V, K)).toBeNaN();
  });
});

describe('sightRangeMarks', () => {
  it('labels stadia in hectometres, ordered, and drops marks beyond maximum range', () => {
    const marks = sightRangeMarks(DEFAULT_DECK_GUN_CONFIG);
    expect(marks.map((m) => m.label)).toEqual(['5', '10', '15', '20', '25', '30', '40']);
    for (let i = 1; i < marks.length; i++) expect(marks[i]!.deg).toBeGreaterThan(marks[i - 1]!.deg);
    const weak = sightRangeMarks({ ...DEFAULT_DECK_GUN_CONFIG, muzzleVelocityMps: 150 });
    expect(weak.length).toBeLessThan(marks.length);
  });
});
