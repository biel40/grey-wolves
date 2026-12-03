import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { describe, expect, it } from 'vitest';
import {
  advancePropellerAngle,
  bladeStepFraction,
  DEFAULT_PROPELLER_VISUAL as CFG,
  propellerAheadSpin,
  propellerBlurOpacity,
} from '../../src/rendering/uboat/propellerMotion.ts';
import { buildUboatModel } from '../../src/rendering/uboat/uboatModel.ts';
import { DEFAULT_PROPULSION_CONFIG } from '../../src/simulation/config.ts';
import { maxRpm } from '../../src/simulation/propulsion.ts';

const SPACING = (Math.PI * 2) / CFG.blades;
const DIESEL_MAX_RPM = maxRpm('diesel', DEFAULT_PROPULSION_CONFIG);

/** Sign of the x–z covariance of the top blade: + when +x tangential goes with +z (forward). */
function topBladeHelixSign(name: string): number {
  const part = buildUboatModel().lods[0]!.animated.find((a) => a.name === name)!;
  const xs: number[] = [];
  const zs: number[] = [];
  for (const m of part.meshes) {
    const p = m.data.positions;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i + 1]! > 0.3) {
        xs.push(p[i]!);
        zs.push(p[i + 2]!);
      }
    }
  }
  const mx = xs.reduce((s, v) => s + v, 0) / xs.length;
  const mz = zs.reduce((s, v) => s + v, 0) / zs.length;
  let cov = 0;
  for (let i = 0; i < xs.length; i++) cov += (xs[i]! - mx) * (zs[i]! - mz);
  return Math.sign(cov);
}

describe('propeller spin sense', () => {
  it('turns each screw so its top blade advances along its own helix when going ahead', () => {
    // Babylon: a positive rotation.z moves +Y toward -X.
    const top = Vector3.TransformCoordinates(new Vector3(0, 1, 0), Matrix.RotationZ(0.1));
    expect(top.x).toBeLessThan(0);
    for (const [name, side] of [
      ['propellerStarboard', 'starboard'],
      ['propellerPort', 'port'],
    ] as const) {
      const helix = topBladeHelixSign(name);
      expect(helix).not.toBe(0);
      // Ahead: the top blade moves toward the side where its helix rises forward (+z).
      expect(propellerAheadSpin(side)).toBe(-helix);
    }
    // Outward-turning twin screws: opposite senses.
    expect(propellerAheadSpin('starboard')).toBe(-propellerAheadSpin('port'));
  });

  it('holds still at zero rpm and reverses with astern revolutions', () => {
    expect(advancePropellerAngle(1, 0, 1 / 60, CFG)).toBe(1);
    expect(advancePropellerAngle(1, 120, 0, CFG)).toBe(1);
    expect(advancePropellerAngle(0, 60, 1 / 60, CFG)).toBeGreaterThan(0);
    expect(advancePropellerAngle(0, -60, 1 / 60, CFG)).toBeLessThan(0);
    expect(advancePropellerAngle(0, -60, 1 / 60, CFG)).toBeCloseTo(
      -advancePropellerAngle(0, 60, 1 / 60, CFG),
      12,
    );
  });

  it('spins at the true shaft rate while slow enough to read', () => {
    // 30 rpm at 60 FPS: half a degree per frame of the real 180°/s.
    const step = advancePropellerAngle(0, 30, 1 / 60, CFG);
    expect(step).toBeCloseTo((30 / 60) * Math.PI * 2 * (1 / 60), 12);
  });
});

describe('propeller anti-strobe', () => {
  it.each([30, 60, 120])('never steps half a blade spacing per frame at %i FPS', (fps) => {
    const dtS = 1 / fps;
    for (const rpm of [-DIESEL_MAX_RPM, -200, 100, 300, DIESEL_MAX_RPM]) {
      const step = Math.abs(advancePropellerAngle(0, rpm, dtS, CFG));
      expect(step).toBeLessThan(SPACING / 2);
      expect(step).toBeGreaterThan(0);
    }
  });

  it('keeps the angle bounded over long runs', () => {
    let angle = 0;
    for (let i = 0; i < 100_000; i++)
      angle = advancePropellerAngle(angle, DIESEL_MAX_RPM, 1 / 60, CFG);
    expect(Math.abs(angle)).toBeLessThan(Math.PI * 2);
  });

  it('shows no blur at manoeuvring revolutions and full blur at maximum', () => {
    expect(propellerBlurOpacity(0, 1 / 60, CFG)).toBe(0);
    expect(propellerBlurOpacity(60, 1 / 60, CFG)).toBe(0);
    for (const fps of [30, 60, 120]) {
      expect(propellerBlurOpacity(DIESEL_MAX_RPM, 1 / fps, CFG)).toBeCloseTo(CFG.blurOpacity, 9);
      expect(propellerBlurOpacity(-DIESEL_MAX_RPM, 1 / fps, CFG)).toBeCloseTo(CFG.blurOpacity, 9);
    }
  });

  it('brings the blur in sooner at low frame rates, never later', () => {
    for (const rpm of [120, 200, 280]) {
      expect(propellerBlurOpacity(rpm, 1 / 30, CFG)).toBeGreaterThanOrEqual(
        propellerBlurOpacity(rpm, 1 / 120, CFG),
      );
    }
    expect(bladeStepFraction(DIESEL_MAX_RPM, 1 / 30, CFG)).toBeGreaterThan(CFG.maxStepFraction);
  });
});
