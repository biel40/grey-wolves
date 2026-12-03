import { describe, expect, it } from 'vitest';
import {
  DEFAULT_UBOAT_WAKE_CONFIG as CFG,
  sternWakeIntensity,
  wakeHalfWidth,
} from '../../src/rendering/wake.ts';

describe('stern wake from the physical state', () => {
  it('is absent with no way and the screws stopped, and full at speed on the surface', () => {
    expect(sternWakeIntensity(0, 0, 1, CFG)).toBe(0);
    expect(sternWakeIntensity(CFG.fullEffectSpeedMps, 0, 1, CFG)).toBe(1);
  });

  it('is churned by the screws before the hull gathers way, and when backing', () => {
    const wash = sternWakeIntensity(0, CFG.washFullRpm, 1, CFG);
    expect(wash).toBeCloseTo(CFG.washShare, 9);
    expect(sternWakeIntensity(0, -CFG.washFullRpm, 1, CFG)).toBeCloseTo(wash, 9);
    expect(sternWakeIntensity(0, 40, 1, CFG)).toBeLessThan(wash);
  });

  it('dies out as the hull goes under', () => {
    expect(sternWakeIntensity(8, 300, 0, CFG)).toBe(0);
    expect(sternWakeIntensity(8, 300, 0.5, CFG)).toBeCloseTo(0.5, 9);
  });

  it('spreads where it was laid as it ages, up to its limit', () => {
    expect(wakeHalfWidth(0, CFG)).toBe(CFG.sternStartHalfW);
    expect(wakeHalfWidth(10, CFG)).toBeGreaterThan(wakeHalfWidth(2, CFG));
    expect(wakeHalfWidth(1e4, CFG)).toBe(CFG.sternStartHalfW + CFG.sternEndHalfW);
  });

  it('ignores screw wash for vessels that report none', () => {
    const noWash = { ...CFG, washFullRpm: 0 };
    expect(sternWakeIntensity(0, 400, 1, noWash)).toBe(0);
  });
});
