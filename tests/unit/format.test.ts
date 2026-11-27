import { describe, expect, it } from 'vitest';
import {
  depthDisplayUnits,
  formatDepth,
  formatDiveState,
  formatHeading,
  formatPeriscopeStatus,
  formatSpeed,
  formatSternTorpedoCount,
  formatTorpedoCount,
  formatTorpedoDoorState,
  getPeriscopeStatus,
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
    expect(formatDiveState('submerged', true)).toBe('Periscope depth');
    expect(formatDiveState('submerged')).toBe('Submerged');
    expect(formatDiveState('crashDiving')).toBe('Alarm dive');
    expect(formatDiveState('surfaced')).toBe('Surfaced');
  });

  it('classifies and labels periscope mast states', () => {
    expect(formatPeriscopeStatus(getPeriscopeStatus(false, 0))).toBe('Periscope · down');
    expect(formatPeriscopeStatus(getPeriscopeStatus(true, 0.4))).toBe('Periscope · raising');
    expect(formatPeriscopeStatus(getPeriscopeStatus(true, 1))).toBe('Periscope · up');
    expect(formatPeriscopeStatus(getPeriscopeStatus(false, 0.4))).toBe('Periscope · lowering');
  });

  it('formats torpedo door states and remaining count', () => {
    expect(formatTorpedoDoorState('CLOSED')).toBe('Tube doors · closed');
    expect(formatTorpedoDoorState('OPENING')).toBe('Tube doors · opening');
    expect(formatTorpedoDoorState('OPEN')).toBe('Tube doors · open');
    expect(formatTorpedoDoorState('CLOSING')).toBe('Tube doors · closing');
    expect(formatTorpedoCount(4, 6)).toBe('Torpedoes · 4/6');
    expect(formatSternTorpedoCount(1, 1)).toBe('Stern V · 1/1');
  });
});
