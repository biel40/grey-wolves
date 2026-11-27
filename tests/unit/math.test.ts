import { describe, expect, it } from 'vitest';
import {
  clamp,
  easedRate,
  moveToward,
  normalizeHeadingDeg,
  shortestHeadingDeltaDeg,
} from '../../src/simulation/math.ts';

describe('normalizeHeadingDeg', () => {
  it.each([
    [0, 0],
    [359.5, 359.5],
    [360, 0],
    [720, 0],
    [-90, 270],
    [-360, 0],
    [-0, 0],
    [450, 90],
    [-725, 355],
  ])('normalizes %d to %d', (input, expected) => {
    const result = normalizeHeadingDeg(input);
    expect(result).toBeCloseTo(expected, 10);
    expect(Object.is(result, -0)).toBe(false);
  });

  it('always lands in [0, 360)', () => {
    for (let h = -2000; h <= 2000; h += 0.37) {
      const n = normalizeHeadingDeg(h);
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThan(360);
    }
    expect(normalizeHeadingDeg(-1e-14)).toBeLessThan(360);
  });
});

describe('shortestHeadingDeltaDeg', () => {
  it.each([
    [10, 20, 10],
    [20, 10, -10],
    [350, 10, 20],
    [10, 350, -20],
    [0, 180, 180],
    [180, 0, 180],
    [90, 270, 180],
    [0, 0, 0],
  ])('from %d to %d is %d', (from, to, expected) => {
    expect(shortestHeadingDeltaDeg(from, to)).toBeCloseTo(expected, 10);
  });
});

describe('clamp / moveToward / easedRate', () => {
  it('clamps', () => {
    expect(clamp(5, 0, 3)).toBe(3);
    expect(clamp(-1, 0, 3)).toBe(0);
    expect(clamp(2, 0, 3)).toBe(2);
  });

  it('moves toward a target without overshooting', () => {
    expect(moveToward(0, 10, 3)).toBe(3);
    expect(moveToward(9, 10, 3)).toBe(10);
    expect(moveToward(10, 0, 4)).toBe(6);
    expect(moveToward(1, 0, 4)).toBe(0);
  });

  it('eases with bounded rates', () => {
    expect(easedRate(0, 1, 0.1, 5)).toBe(0);
    expect(easedRate(100, 1, 0.1, 5)).toBe(5);
    expect(easedRate(-100, 1, 0.1, 5)).toBe(-5);
    expect(easedRate(0.01, 1, 0.1, 5)).toBe(0.1);
    expect(easedRate(2, 1, 0.1, 5)).toBe(2);
  });
});
