import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FREE_ROAM_CONFIG,
  adjustFreeRoamSpeed,
  applyFreeRoamLookDelta,
  createFreeRoamState,
  initFreeRoamFromLook,
  stepFreeRoamMotion,
} from '../../src/rendering/freeRoamCamera.ts';

describe('FreeRoamCamera pure kinematics', () => {
  it('initializes seamlessly from an external eye/target pose with matching Babylon forward vector and zero velocity', () => {
    const state = createFreeRoamState();
    const eye = new Vector3(-40, 18, -60);
    const target = new Vector3(10, 0, 20);
    initFreeRoamFromLook(state, eye.x, eye.y, eye.z, target.x, target.y, target.z);

    expect(state.x).toBe(eye.x);
    expect(state.y).toBe(eye.y);
    expect(state.z).toBe(eye.z);
    expect(state.vx).toBe(0);
    expect(state.vy).toBe(0);
    expect(state.vz).toBe(0);

    // Babylon RotationYawPitchRoll(yaw, pitch, 0) applied to +Z must point straight at target.
    const rot = Matrix.RotationYawPitchRoll(state.yawRad, state.pitchRad, 0);
    const forward = Vector3.TransformNormal(new Vector3(0, 0, 1), rot).normalize();
    const expected = target.subtract(eye).normalize();
    expect(forward.x).toBeCloseTo(expected.x, 5);
    expect(forward.y).toBeCloseTo(expected.y, 5);
    expect(forward.z).toBeCloseTo(expected.z, 5);
  });

  it('moves freely above and below water along camera orientation (WASD) and world vertical (Q/E)', () => {
    const state = createFreeRoamState();
    // Look downward into the sea (+Z, pitched down ~30deg).
    initFreeRoamFromLook(state, 0, 5, 0, 0, -5, 17.32);

    // Move forward (W) for 2 s -> crosses cleanly below y = 0 underwater.
    for (let i = 0; i < 120; i++) {
      stepFreeRoamMotion(
        state,
        { forward: 1, right: 0, up: 0, boost: false, precision: false },
        1 / 60,
      );
    }
    expect(state.z).toBeGreaterThan(25);
    expect(state.y).toBeLessThan(-10);

    // Ascend with E (up = +1) -> climbs cleanly back above water.
    for (let i = 0; i < 120; i++) {
      stepFreeRoamMotion(
        state,
        { forward: 0, right: 0, up: 1, boost: false, precision: false },
        1 / 60,
      );
    }
    expect(state.y).toBeGreaterThan(15);
  });

  it('scales speed with Shift boost, Ctrl precision, and mouse-wheel adjustment', () => {
    const normal = createFreeRoamState();
    const boosted = createFreeRoamState();
    const precise = createFreeRoamState();
    for (const s of [normal, boosted, precise]) {
      initFreeRoamFromLook(s, 0, 10, 0, 0, 10, 50);
    }

    for (let i = 0; i < 60; i++) {
      stepFreeRoamMotion(
        normal,
        { forward: 1, right: 0, up: 0, boost: false, precision: false },
        1 / 60,
      );
      stepFreeRoamMotion(
        boosted,
        { forward: 1, right: 0, up: 0, boost: true, precision: false },
        1 / 60,
      );
      stepFreeRoamMotion(
        precise,
        { forward: 1, right: 0, up: 0, boost: false, precision: true },
        1 / 60,
      );
    }
    expect(boosted.z).toBeCloseTo(normal.z * DEFAULT_FREE_ROAM_CONFIG.boostMultiplier, 2);
    expect(precise.z).toBeCloseTo(normal.z * DEFAULT_FREE_ROAM_CONFIG.precisionMultiplier, 2);

    const beforeSpeed = normal.baseSpeedMps;
    adjustFreeRoamSpeed(normal, -120); // wheel up = faster
    expect(normal.baseSpeedMps).toBeGreaterThan(beforeSpeed);
    for (let i = 0; i < 50; i++) adjustFreeRoamSpeed(normal, -120);
    expect(normal.baseSpeedMps).toBe(DEFAULT_FREE_ROAM_CONFIG.maxSpeedMps);
    for (let i = 0; i < 80; i++) adjustFreeRoamSpeed(normal, 120);
    expect(normal.baseSpeedMps).toBe(DEFAULT_FREE_ROAM_CONFIG.minSpeedMps);
  });

  it('clamps pitch to prevent gimbal flip and smooths look deltas frame-rate independently', () => {
    const state = createFreeRoamState();
    for (let i = 0; i < 40; i++) applyFreeRoamLookDelta(state, 50, 200);
    expect(state.targetPitchRad).toBeLessThanOrEqual(DEFAULT_FREE_ROAM_CONFIG.maxPitchRad);
    expect(state.targetPitchRad).toBeGreaterThan(1.4);

    // Frame-rate independence: 10 steps of 0.05s vs 50 steps of 0.01s converge similarly.
    const coarse = createFreeRoamState();
    const fine = createFreeRoamState();
    applyFreeRoamLookDelta(coarse, 150, -80);
    applyFreeRoamLookDelta(fine, 150, -80);
    for (let i = 0; i < 10; i++) {
      stepFreeRoamMotion(
        coarse,
        { forward: 0, right: 0, up: 0, boost: false, precision: false },
        0.05,
      );
    }
    for (let i = 0; i < 50; i++) {
      stepFreeRoamMotion(
        fine,
        { forward: 0, right: 0, up: 0, boost: false, precision: false },
        0.01,
      );
    }
    expect(coarse.yawRad).toBeCloseTo(fine.yawRad, 5);
    expect(coarse.pitchRad).toBeCloseTo(fine.pitchRad, 5);
  });
});
