import { describe, expect, it } from 'vitest';
import {
  depthDisplayUnits,
  formatDepth,
  formatDiveState,
  formatHeading,
  formatSpeed,
  headingDisplayUnits,
  speedDisplayUnits,
} from '../../src/ui/format.ts';
import { knotsToMps, mpsToKnots, MPS_PER_KNOT } from '../../src/ui/units.ts';

describe('units', () => {
  it('converts knots both ways', () => {
    expect(MPS_PER_KNOT).toBeCloseTo(0.514444, 6);
    expect(mpsToKnots(knotsToMps(17.5))).toBeCloseTo(17.5, 12);
  });
});

describe('HUD formatting', () => {
  it('formats heading with three digits and wraps 359.6 to 000', () => {
    expect(formatHeading(headingDisplayUnits(5.2))).toBe('005°');
    expect(formatHeading(headingDisplayUnits(359.6))).toBe('000°');
    expect(formatHeading(headingDisplayUnits(270))).toBe('270°');
  });

  it('formats speed in knots with one decimal and no negative zero', () => {
    expect(formatSpeed(speedDisplayUnits(knotsToMps(12)))).toBe('12.0 kn');
    expect(formatSpeed(speedDisplayUnits(knotsToMps(7.56)))).toBe('7.6 kn');
    expect(formatSpeed(speedDisplayUnits(-0.001))).toBe('0.0 kn');
    expect(formatSpeed(speedDisplayUnits(knotsToMps(-3.9)))).toBe('−3.9 kn');
  });

  it('formats depth in whole metres', () => {
    expect(formatDepth(depthDisplayUnits(12.4))).toBe('12 m');
    expect(formatDepth(depthDisplayUnits(0.2))).toBe('0 m');
  });

  it('labels dive states with words, not colours', () => {
    expect(formatDiveState('periscope')).toBe('Periscope depth');
    expect(formatDiveState('surfaced')).toBe('Surfaced');
  });
});
