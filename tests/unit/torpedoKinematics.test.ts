import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TORPEDO_TAIL_HALF_LENGTH_M,
  TORPEDO_WAKE_PROFILES,
  computeTorpedoEmergencePose,
  torpedoPropellerAngularSpeedRadPerS,
  tubeBoreRadialScale,
  type TorpedoEmergencePose,
} from '../../src/rendering/torpedoKinematics.ts';

function blankPose(): TorpedoEmergencePose {
  return {
    x: 0,
    y: 0,
    z: 0,
    pitchRad: 0,
    headingRad: 0,
    radialScale: 1,
    alongMuzzleM: 0,
    tailCleared: false,
    spinFactor: 0,
    wakeStrength: 0,
  };
}

describe('torpedo emergence kinematics, propeller animation & wake profiles', () => {
  const params = {
    emergenceDurationS: 1.45,
    recessOffsetM: 3.73,
    tailHalfLengthM: DEFAULT_TORPEDO_TAIL_HALF_LENGTH_M,
  };

  it('starts strictly seated inside the tube bore and converges seamlessly to the simulation pose', () => {
    const out = blankPose();

    // At ageS = 0, warhead matches the seated bore position (-recessOffsetM) with zero lateral offset.
    computeTorpedoEmergencePose(
      0,
      1,
      0.31,
      -1.35,
      29.55,
      0,
      0.04,
      0.31,
      -1.35,
      29.55,
      0,
      0,
      1,
      params,
      out,
    );
    expect(out.alongMuzzleM).toBeCloseTo(-params.recessOffsetM, 6);
    expect(out.x).toBeCloseTo(0.31, 6);
    expect(out.y).toBeCloseTo(-1.35, 6);
    expect(out.z).toBeCloseTo(29.55 - params.recessOffsetM, 6);
    expect(out.radialScale).toBeCloseTo(tubeBoreRadialScale(1), 6);
    expect(out.spinFactor).toBe(0);
    expect(out.wakeStrength).toBe(0);
    expect(out.tailCleared).toBe(false);

    // Strictly monotonic forward progression with no jumps across 60 Hz frames.
    let prevZ = out.z;
    let maxStepJumpM = 0;
    const dt = 1 / 60;
    for (let step = 1; step <= 110; step++) {
      const t = step * dt;
      // Simulated torpedo accelerating from 6 -> 18 m/s at 10 m/s^2.
      const accelT = Math.min(t, 1.2);
      const cruiseT = Math.max(0, t - 1.2);
      const simDist = 6 * accelT + 0.5 * 10 * accelT * accelT + 18 * cruiseT;
      const simY = -1.35 - Math.min(1.85, t * 1.4);
      computeTorpedoEmergencePose(
        t,
        1,
        0.31,
        simY,
        29.55 + simDist,
        0,
        0.06,
        0.31,
        -1.35,
        29.55,
        0,
        0,
        1,
        params,
        out,
      );
      expect(out.z).toBeGreaterThan(prevZ);
      maxStepJumpM = Math.max(maxStepJumpM, out.z - prevZ);
      prevZ = out.z;
    }
    // No teleportation spike (at 60 Hz, max step stays smooth and bounded).
    expect(maxStepJumpM).toBeLessThan(0.5);

    // At t >= emergenceDurationS, matches exact simulation coordinates and full 533 mm radius.
    computeTorpedoEmergencePose(
      params.emergenceDurationS,
      1,
      0.45,
      -3.2,
      48.45,
      0.02,
      0.05,
      0.31,
      -1.35,
      29.55,
      0,
      0,
      1,
      params,
      out,
    );
    expect(out.x).toBeCloseTo(0.45, 6);
    expect(out.y).toBeCloseTo(-3.2, 6);
    expect(out.z).toBeCloseTo(48.45, 6);
    expect(out.headingRad).toBeCloseTo(0.02, 6);
    expect(out.pitchRad).toBeCloseTo(0.05, 6);
    expect(out.radialScale).toBe(1);
    expect(out.tailCleared).toBe(true);
    expect(out.spinFactor).toBe(1);
    expect(out.wakeStrength).toBe(1);
  });

  it('handles full-speed forward bow launches and stern Tube V launches smoothly', () => {
    const out = blankPose();
    const dt = 1 / 60;

    // Full-speed (9.1 m/s) bow launch from lower Tube III (tight bore radial expansion).
    let prevBowZ = -Infinity;
    for (let step = 0; step <= 95; step++) {
      const t = step * dt;
      const subZ = 9.1 * t;
      const v0 = 15.1;
      const accelT = Math.min(t, (18 - v0) / 10);
      const cruiseT = Math.max(0, t - accelT);
      const simZ = 28.92 + v0 * accelT + 0.5 * 10 * accelT * accelT + 18 * cruiseT;
      computeTorpedoEmergencePose(
        t,
        3,
        0.23,
        -2.7,
        simZ,
        0,
        0,
        0.23,
        -2.7,
        28.92 + subZ,
        0,
        0,
        1,
        params,
        out,
      );
      expect(out.z).toBeGreaterThan(prevBowZ);
      prevBowZ = out.z;
    }

    // Stern Tube V launch firing astern (-Z) while boat steams ahead (+Z):
    // strictly monotonic astern along the tube bore, then strictly astern in world space once free.
    let prevAlong = -Infinity;
    const postClearWorldZ: number[] = [];
    for (let step = 0; step <= 95; step++) {
      const t = step * dt;
      const subZ = 6 * t;
      const simZ = -31.85 - (4.5 * t + 0.5 * 10 * Math.min(t, 1.35) ** 2);
      computeTorpedoEmergencePose(
        t,
        5,
        0,
        -1.77,
        simZ,
        Math.PI,
        0,
        0,
        -1.77,
        -31.85 + subZ,
        0,
        0,
        -1,
        params,
        out,
      );
      expect(out.alongMuzzleM).toBeGreaterThan(prevAlong);
      prevAlong = out.alongMuzzleM;
      if (out.tailCleared) postClearWorldZ.push(out.z);
    }
    expect(postClearWorldZ.length).toBeGreaterThan(20);
    for (let i = 1; i < postClearWorldZ.length; i++) {
      expect(postClearWorldZ[i]).toBeLessThan(postClearWorldZ[i - 1]!);
    }
  });

  it('keeps 4-blade propeller rotation fast and strictly below 60 Hz Nyquist aliasing', () => {
    expect(torpedoPropellerAngularSpeedRadPerS(18, 0)).toBe(0);
    const cruiseOmega = torpedoPropellerAngularSpeedRadPerS(18, 1);
    // 4-blade symmetry repeats every pi/2 rad; stay safely below pi/4 rad/frame at 60 Hz.
    const radPerFrame60 = cruiseOmega / 60;
    expect(radPerFrame60).toBeGreaterThan(0.25);
    expect(radPerFrame60).toBeLessThan(Math.PI / 4);
  });

  it('differentiates G7a wet-heater steam wakes from quieter G7e electric wakes', () => {
    const g7a = TORPEDO_WAKE_PROFILES.G7a;
    const g7e = TORPEDO_WAKE_PROFILES.G7e;
    expect(g7a.uwOpacity).toBeGreaterThan(g7e.uwOpacity * 1.5);
    expect(g7a.surfOpacity).toBeGreaterThan(g7e.surfOpacity * 2);
    expect(g7a.propBubbleMultiplier).toBeGreaterThan(g7e.propBubbleMultiplier * 1.5);
    expect(g7a.trailPersistence).toBeGreaterThan(g7e.trailPersistence);
  });
});
