import { describe, expect, it } from 'vitest';
import { screwWashVelocity, softDisc } from '../../src/rendering/diveVisuals.ts';
import { wakeFoamV } from '../../src/rendering/wake.ts';

describe('water motion around the hull', () => {
  it('turns the upper blade wash outwards and reverses the axial jet astern', () => {
    const v = { x: 0, y: 0, z: 0 };
    screwWashVelocity(1, 1, 0, 1, v);
    expect(v.x).toBeGreaterThan(0);
    expect(v.z).toBeLessThan(0);
    const speed = Math.abs(v.z);
    screwWashVelocity(-1, 0.3, 0, 1, v);
    expect(v.x).toBeLessThan(0);
    expect(Math.abs(v.z)).toBeLessThan(speed);
    screwWashVelocity(1, -1, 0, 1, v);
    expect(v.x).toBeLessThan(0);
    expect(v.z).toBeCloseTo(speed);
  });
  it('fades spray to zero including the corners', () => {
    expect(softDisc(0, 0)).toBeGreaterThan(softDisc(0.5, 0));
    expect(softDisc(1, 0)).toBe(0);
    expect(softDisc(1, 1)).toBe(0);
  });
  it('shears foam across the wake continuously as a section ages', () => {
    const left = wakeFoamV(0, 1, 3);
    const right = wakeFoamV(1, 1, 3);
    expect(left).not.toBe(right);
    expect(wakeFoamV(0, 1.00001, 3.00001)).toBeCloseTo(left, 3);
    expect(wakeFoamV(0, 2, 4) - wakeFoamV(1, 2, 4)).not.toBeCloseTo(left - right, 3);
  });
});
