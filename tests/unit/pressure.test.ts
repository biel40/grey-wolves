import { describe, expect, it } from 'vitest';
import type { BathymetryConfig } from '../../src/simulation/bathymetry.ts';
import { DEFAULT_SUBMARINE_CONFIG as CFG } from '../../src/simulation/config.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import {
  computeExternalPressurePa,
  computePressureDifferentialPa,
  computeVesselResistanceModifier,
  createPressureState,
  DEFAULT_PRESSURE_HULL_CONFIG,
  DEFAULT_PRESSURE_PHYSICS,
  effectiveCollapseDepthM,
  stepPressure,
  type SubmarinePressureState,
} from '../../src/simulation/pressure.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { SubmarineState } from '../../src/simulation/types.ts';

const DEEP_FLOOR: BathymetryConfig = {
  preset: 'deep',
  worldSeed: 194104,
  overrideDepthM: 500,
  reliefScale: 0,
};

function runPressure(
  initial: SubmarinePressureState,
  depthM: number,
  seconds: number,
  dtS = 1 / 30,
): SubmarinePressureState {
  let state = initial;
  const steps = Math.round(seconds / dtS);
  for (let i = 0; i < steps; i++) {
    state = stepPressure({
      pressure: state,
      depthM,
      positionM: { x: 0, z: 0 },
      timeS: (i + 1) * dtS,
      externalHullDamage: 0,
      dtS,
    });
  }
  return state;
}

describe('hydrostatic pressure physics', () => {
  it('computes P = P_atm + rho * g * depth and pressure differential accurately', () => {
    const p0 = computeExternalPressurePa(0, DEFAULT_PRESSURE_PHYSICS);
    const p100 = computeExternalPressurePa(100, DEFAULT_PRESSURE_PHYSICS);
    expect(p0).toBeCloseTo(DEFAULT_PRESSURE_PHYSICS.atmosphericPressurePa, 5);
    const expectedDelta =
      DEFAULT_PRESSURE_PHYSICS.waterDensityKgM3 * DEFAULT_PRESSURE_PHYSICS.gravityMps2 * 100;
    expect(p100 - p0).toBeCloseTo(expectedDelta, 3);
    expect(computePressureDifferentialPa(100, DEFAULT_PRESSURE_PHYSICS)).toBeCloseTo(
      expectedDelta,
      3,
    );
    expect(computePressureDifferentialPa(0, DEFAULT_PRESSURE_PHYSICS)).toBe(0);
  });

  it('intact submarine operates normally at safe depths (0–150 m) with zero pressure damage', () => {
    const start = createPressureState({ depthM: 150, vesselSeed: 96 });
    const after = runPressure(start, 150, 300); // 5 minutes at 150 m
    expect(after.hullIntegrity).toBe(1);
    expect(after.structuralStress).toBe(0);
    expect(after.stressLevel).toBe('none');
    expect(after.imploded).toBe(false);
  });

  it('starts stressing the hull right past 150 m and brief excursions around 170 m are survivable', () => {
    const at156 = runPressure(createPressureState({ depthM: 156, vesselSeed: 96 }), 156, 5);
    expect(at156.imploded).toBe(false);
    expect(at156.stressLevel).toBe('warning');
    expect(at156.structuralStress).toBeGreaterThan(0.12);

    const start = createPressureState({ depthM: 170, vesselSeed: 96 });
    // 10-second brief excursion at 170 m
    const after = runPressure(start, 170, 10);
    expect(after.imploded).toBe(false);
    expect(after.hullIntegrity).toBeGreaterThan(0.9);
    expect(after.hullIntegrity).toBeLessThan(1);
    expect(['warning', 'dangerous']).toContain(after.stressLevel);
  });

  it('sustained excessive depth progressively damages the hull and implodes at <= 200 m', () => {
    const start = createPressureState({ depthM: 182, vesselSeed: 96 });
    const mid = runPressure(start, 182, 8);
    expect(mid.hullIntegrity).toBeLessThan(start.hullIntegrity);
    expect(['dangerous', 'critical']).toContain(mid.stressLevel);

    const end = runPressure(mid, 182, 90);
    expect(end.imploded).toBe(true);
    expect(end.hullIntegrity).toBe(0);
    expect(end.stressLevel).toBe('imploded');
    expect(end.implosion).not.toBeNull();
    expect(end.implosion?.cause).toBe('pressureHullFailure');

    // No intact vessel survives past 200 m across seeds.
    for (let seed = 1; seed <= 20; seed++) {
      const s = createPressureState({ depthM: 200, vesselSeed: seed });
      const at200 = runPressure(s, 200, 1);
      expect(at200.imploded).toBe(true);
    }
  });

  it('damaged submarines have substantially reduced structural tolerance and collapse earlier', () => {
    const intact = createPressureState({ depthM: 145, vesselSeed: 96, initialHullIntegrity: 1 });
    const damaged = createPressureState({ depthM: 145, vesselSeed: 96, initialHullIntegrity: 0.5 });

    const intactCollapse = effectiveCollapseDepthM(1, 0, intact.vesselResistanceModifier);
    const damagedCollapse = effectiveCollapseDepthM(0.5, 0, damaged.vesselResistanceModifier);
    expect(damagedCollapse).toBeLessThan(intactCollapse - 55);

    // At 145 m, intact hull is completely safe while a 50%-damaged hull collapses immediately.
    const intactAfter = runPressure(intact, 145, 30);
    const damagedAfter = runPressure(damaged, 145, 5);
    expect(intactAfter.imploded).toBe(false);
    expect(damagedAfter.imploded).toBe(true);
  });

  it('ascending back to safe depth stops pressure damage, preserves permanent damage, and relaxes stress', () => {
    const start = createPressureState({ depthM: 170, vesselSeed: 96 });
    const strained = runPressure(start, 170, 18);
    expect(strained.hullIntegrity).toBeLessThan(0.98);
    expect(strained.structuralStress).toBeGreaterThan(0.3);

    // Ascend to 80 m (safe depth) for 60 s.
    const recovered = runPressure(strained, 80, 60);
    // Permanent structural damage does NOT disappear automatically and does NOT worsen.
    expect(recovered.hullIntegrity).toBeCloseTo(strained.hullIntegrity, 9);
    // Temporary structural stress decays back down cleanly.
    expect(recovered.structuralStress).toBeLessThan(0.02);
    expect(recovered.stressLevel).toBe('none');
  });

  it('variable per-vessel resistance differs across seeds and reproduces identically for the same seed', () => {
    const modA1 = computeVesselResistanceModifier(101);
    const modA2 = computeVesselResistanceModifier(101);
    expect(modA1).toBe(modA2);

    const mods = new Set<number>();
    for (let seed = 1; seed <= 25; seed++) {
      const m = computeVesselResistanceModifier(seed);
      expect(m).toBeGreaterThanOrEqual(
        1 - DEFAULT_PRESSURE_HULL_CONFIG.manufacturingToleranceFraction,
      );
      expect(m).toBeLessThanOrEqual(
        1 + DEFAULT_PRESSURE_HULL_CONFIG.manufacturingToleranceFraction,
      );
      mods.add(Math.round(m * 1000));
    }
    expect(mods.size).toBeGreaterThan(8);
  });

  it('triggers catastrophic implosion exactly once and locks out all further commands', () => {
    const startSub: SubmarineState = {
      positionM: { x: 0, z: 0 },
      headingDeg: 90,
      speedMps: 3.2,
      depthM: 200,
      targetHeadingDeg: 90,
      targetSpeedMps: 3.2,
      targetDepthM: 200,
      periscopeRaised: false,
      periscopeExtension: 0,
      torpedoDoorState: 'CLOSED',
      torpedoDoorProgress: 0,
      torpedoesRemaining: 4,
      sternTorpedoesRemaining: 1,
      torpedoCooldownS: 0,
      dive: createDiveDynamics(200, CFG.dive),
      pressure: createPressureState({ depthM: 200, vesselSeed: 96 }),
    };

    const sim = new Simulation(startSub, CFG, [], { bathymetry: DEEP_FLOOR, vesselSeed: 96 });
    const first = sim.step(1 / 30);
    expect(first.submarine.pressure?.imploded).toBe(true);
    const implosionEvent = first.submarine.pressure?.implosion;
    expect(implosionEvent).not.toBeNull();

    // Try issuing helm & torpedo commands across subsequent steps: all ignored, event never re-triggers.
    for (let i = 0; i < 90; i++) {
      const snap = sim.step(1 / 30, [
        { type: 'setDepth', depthM: 0 },
        { type: 'setSpeed', speedMps: 9 },
        { type: 'setHeading', headingDeg: 180 },
        { type: 'toggleTorpedoDoor' },
      ]);
      expect(snap.submarine.pressure?.imploded).toBe(true);
      expect(snap.submarine.pressure?.implosion).toBe(implosionEvent);
    }

    // Propulsion drops to 0 and negative buoyancy sinks the wreck deeper toward the seabed.
    expect(sim.snapshot.submarine.speedMps).toBeLessThan(1.5);
    expect(sim.snapshot.submarine.depthM).toBeGreaterThan(200);
  });

  it('produces consistent pressure damage across 30 Hz, 60 Hz and 120 Hz simulation steps', () => {
    const start = createPressureState({ depthM: 174, vesselSeed: 96 });
    const at30 = runPressure(start, 174, 20, 1 / 30);
    const at60 = runPressure(start, 174, 20, 1 / 60);
    const at120 = runPressure(start, 174, 20, 1 / 120);

    expect(Math.abs(at30.hullIntegrity - at60.hullIntegrity)).toBeLessThan(0.005);
    expect(Math.abs(at60.hullIntegrity - at120.hullIntegrity)).toBeLessThan(0.005);
    expect(Math.abs(at30.structuralStress - at120.structuralStress)).toBeLessThan(0.01);
  });
});
