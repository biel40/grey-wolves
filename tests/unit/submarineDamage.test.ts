import { describe, expect, it } from 'vitest';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { applyHelmCommand, stepSubmarine } from '../../src/simulation/navigation.ts';
import { createPressureState, stepPressure } from '../../src/simulation/pressure.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import {
  INTACT_SUBMARINE_DAMAGE,
  SUBMARINE_SUBSYSTEM_IDS,
  applyDirectSubsystemDamage,
  applySubmarineDepthChargeBlast,
  applySubmarineNearMiss,
  applySubmarineShellHit,
  areTorpedoTubesOperational,
  classifySubsystemStatus,
  getSubmarineSubsystems,
  isPeriscopeOperational,
  stepSubmarineCombatDamage,
  submarineBilgePumpScale,
  submarineHydrophoneEfficiency,
  submarinePressureSafetyScale,
  submarinePropulsionScale,
  submarineSteeringAuthority,
  submarineTorpedoTubeScale,
} from '../../src/simulation/submarineDamage.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import { canLaunchTorpedo, toggleTorpedoDoorState } from '../../src/simulation/torpedoes.ts';
import type { SubmarineState } from '../../src/simulation/types.ts';

function createInitialState(overrides: Partial<SubmarineState> = {}): SubmarineState {
  const depthM = overrides.depthM ?? DEFAULT_SUBMARINE_CONFIG.dive.surfacedDraughtM;
  return {
    positionM: { x: 0, z: 0 },
    headingDeg: 0,
    speedMps: 0,
    depthM,
    targetHeadingDeg: 0,
    targetSpeedMps: 0,
    targetDepthM: depthM > 5 ? depthM : 0,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'CLOSED',
    torpedoDoorProgress: 0,
    torpedoesRemaining: DEFAULT_SUBMARINE_CONFIG.initialTorpedoes,
    sternTorpedoesRemaining: DEFAULT_SUBMARINE_CONFIG.initialSternTorpedoes,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(depthM, DEFAULT_SUBMARINE_CONFIG.dive),
    ...overrides,
  };
}

describe('Submarine 10-subsystem combat damage model', () => {
  it('initializes all 10 subsystems in operational state', () => {
    expect(SUBMARINE_SUBSYSTEM_IDS).toHaveLength(10);
    const subs = getSubmarineSubsystems(INTACT_SUBMARINE_DAMAGE);
    for (const id of SUBMARINE_SUBSYSTEM_IDS) {
      expect(subs[id].health).toBe(1);
      expect(subs[id].status).toBe('operational');
    }
  });

  it('classifies operational, damaged, critical and inoperative states', () => {
    expect(classifySubsystemStatus(1)).toBe('operational');
    expect(classifySubsystemStatus(0.6)).toBe('damaged');
    expect(classifySubsystemStatus(0.25)).toBe('critical');
    expect(classifySubsystemStatus(0.05)).toBe('inoperative');
  });

  it('differentiates direct hull hits vs superficial external hits', () => {
    const pressure = createPressureState({ depthM: 4.74 });
    const direct = applySubmarineShellHit({
      damage: INTACT_SUBMARINE_DAMAGE,
      pressure,
      baseHullDamage: 0.14,
      shellPower: 1.0,
      localX: 2.2,
      localY: 0.9,
      localZ: 0,
      surfaceKind: 'directHull',
      timeS: 10,
      depthM: 4.74,
      positionM: { x: 0, z: 0 },
    });
    const external = applySubmarineShellHit({
      damage: INTACT_SUBMARINE_DAMAGE,
      pressure,
      baseHullDamage: 0.14,
      shellPower: 1.0,
      localX: 0.3,
      localY: 3.6,
      localZ: 1.0,
      surfaceKind: 'external',
      timeS: 10,
      depthM: 4.74,
      positionM: { x: 0, z: 0 },
    });

    expect(direct.surfaceKind).toBe('directHull');
    expect(external.surfaceKind).toBe('external');
    expect(direct.hullDamage).toBeGreaterThan(external.hullDamage);
    expect(direct.damage.leakRatePerS).toBeGreaterThan(external.damage.leakRatePerS);
    expect(external.damage.subsystems.periscopes.health).toBeLessThan(1);
  });

  it('localizes bow, midships, stern, waterline and conning tower faults', () => {
    const pressure = createPressureState({ depthM: 4.74 });
    const bow = applySubmarineShellHit({
      damage: INTACT_SUBMARINE_DAMAGE,
      pressure,
      baseHullDamage: 0.14,
      shellPower: 1.0,
      localX: 1.8,
      localY: 0.8,
      localZ: 18,
      surfaceKind: 'directHull',
      timeS: 5,
      depthM: 4.74,
      positionM: { x: 0, z: 0 },
    });
    expect(bow.zone).toBe('bow');
    expect(bow.damage.subsystems.torpedoTubes.health).toBeLessThan(1);
    expect(bow.damage.subsystems.hydrophones.health).toBeLessThan(1);

    const stern = applySubmarineShellHit({
      damage: INTACT_SUBMARINE_DAMAGE,
      pressure,
      baseHullDamage: 0.14,
      shellPower: 1.0,
      localX: 1.8,
      localY: 0.8,
      localZ: -18,
      surfaceKind: 'directHull',
      timeS: 6,
      depthM: 4.74,
      positionM: { x: 0, z: 0 },
    });
    expect(stern.zone).toBe('stern');
    expect(stern.damage.subsystems.dieselEngines.health).toBeLessThan(1);
    expect(stern.damage.subsystems.electricMotors.health).toBeLessThan(1);
    expect(stern.damage.subsystems.rudders.health).toBeLessThan(1);
  });

  it('applies shock stress and mild faults on close water near-misses without hull scars', () => {
    const pressure = createPressureState({ depthM: 4.74 });
    const close = applySubmarineNearMiss({
      damage: INTACT_SUBMARINE_DAMAGE,
      pressure,
      distanceM: 8,
      shellPower: 1.0,
      timeS: 12,
    });
    expect(close.triggered).toBe(true);
    expect(close.stressAdded).toBeGreaterThan(0);
    expect(close.damage.nearMissCount).toBe(1);
    expect(close.damage.scars).toHaveLength(0);
    expect(close.damage.subsystems.hydrophones.health).toBeLessThan(1);

    const far = applySubmarineNearMiss({
      damage: INTACT_SUBMARINE_DAMAGE,
      pressure,
      distanceM: 55,
      shellPower: 1.0,
      timeS: 13,
    });
    expect(far.triggered).toBe(false);
    expect(far.stressAdded).toBe(0);
  });

  it('inflicts realistic underwater depth-charge concussion faults across subsystems', () => {
    const pressure = createPressureState({ depthM: 45 });
    const sternBlast = applySubmarineDepthChargeBlast({
      damage: INTACT_SUBMARINE_DAMAGE,
      pressure,
      shockFactor: 0.85,
      hullDamage: 0.18,
      localZ: -14,
      timeS: 20,
    });
    expect(sternBlast.damage.depthChargeHitCount).toBe(1);
    expect(sternBlast.floodingAdded).toBeGreaterThan(0);
    expect(sternBlast.damage.leakRatePerS).toBeGreaterThan(0);
    expect(sternBlast.damage.subsystems.watertightness.health).toBeLessThan(1);
    expect(sternBlast.damage.subsystems.batteries.health).toBeLessThan(1);
    expect(sternBlast.damage.subsystems.electricMotors.health).toBeLessThan(1);
    expect(sternBlast.damage.subsystems.rudders.health).toBeLessThan(1);
    expect(sternBlast.damage.subsystems.electricalSystems.health).toBeLessThan(1);
  });

  it('affects surfaced diesel vs submerged electric propulsion independently', () => {
    const dieselDead = applyDirectSubsystemDamage(
      INTACT_SUBMARINE_DAMAGE,
      'dieselEngines',
      0.95,
      1,
    );
    expect(submarinePropulsionScale(dieselDead, 'diesel')).toBe(0);
    expect(submarinePropulsionScale(dieselDead, 'electric')).toBe(1);

    const electricDead = applyDirectSubsystemDamage(
      INTACT_SUBMARINE_DAMAGE,
      'electricMotors',
      0.95,
      1,
    );
    expect(submarinePropulsionScale(electricDead, 'electric')).toBe(0);
    expect(submarinePropulsionScale(electricDead, 'diesel')).toBe(1);

    const batteryDead = applyDirectSubsystemDamage(INTACT_SUBMARINE_DAMAGE, 'batteries', 0.95, 1);
    expect(submarinePropulsionScale(batteryDead, 'electric')).toBe(0);
  });

  it('disables torpedo tubes, periscope and reduces rudder & hydrophone authority when inoperative', () => {
    const deadTubes = applyDirectSubsystemDamage(INTACT_SUBMARINE_DAMAGE, 'torpedoTubes', 0.95, 1);
    expect(areTorpedoTubesOperational(deadTubes)).toBe(false);
    expect(submarineTorpedoTubeScale(deadTubes)).toBe(0);

    const baseSub = createInitialState({
      depthM: 12,
      torpedoDoorState: 'CLOSED',
      damage: deadTubes,
    });
    expect(toggleTorpedoDoorState(baseSub, DEFAULT_SUBMARINE_CONFIG).torpedoDoorState).toBe(
      'CLOSED',
    );
    expect(
      canLaunchTorpedo({ ...baseSub, torpedoDoorState: 'OPEN' }, DEFAULT_SUBMARINE_CONFIG),
    ).toBe(false);

    const deadScope = applyDirectSubsystemDamage(INTACT_SUBMARINE_DAMAGE, 'periscopes', 0.95, 1);
    expect(isPeriscopeOperational(deadScope)).toBe(false);
    const scopeRes = applyHelmCommand(
      createInitialState({ periscopeRaised: false, damage: deadScope }),
      { type: 'setPeriscope', raised: true },
      DEFAULT_SUBMARINE_CONFIG,
    );
    expect(scopeRes.periscopeRaised).toBe(false);

    const deadRudder = applyDirectSubsystemDamage(INTACT_SUBMARINE_DAMAGE, 'rudders', 0.95, 1);
    expect(submarineSteeringAuthority(deadRudder)).toBeLessThan(0.2);

    const deadHydro = applyDirectSubsystemDamage(INTACT_SUBMARINE_DAMAGE, 'hydrophones', 0.95, 1);
    expect(submarineHydrophoneEfficiency(deadHydro)).toBe(0);
  });

  it('reduces pressure safety margin and bilge pump rate when watertightness/electricals are damaged', () => {
    const wtDamaged = applyDirectSubsystemDamage(INTACT_SUBMARINE_DAMAGE, 'watertightness', 0.7, 1);
    const safetyScale = submarinePressureSafetyScale(wtDamaged);
    expect(safetyScale).toBeLessThan(0.9);

    // Intact boat at 140 m takes zero pressure damage (safe operating depth is 150 m).
    const intactP = createPressureState({ depthM: 140 });
    const intactAfter = stepPressure({
      pressure: intactP,
      depthM: 140,
      positionM: { x: 0, z: 0 },
      timeS: 1,
      externalHullDamage: 0,
      safetyMarginScale: 1,
      dtS: 1,
    });
    expect(intactAfter.hullIntegrity).toBe(1);

    // Same 140 m depth with severe watertightness loss shrinks safe margin and induces stress/damage.
    const damagedAfter = stepPressure({
      pressure: intactP,
      depthM: 140,
      positionM: { x: 0, z: 0 },
      timeS: 1,
      externalHullDamage: 0,
      safetyMarginScale: safetyScale,
      dtS: 1,
    });
    expect(damagedAfter.structuralStress).toBeGreaterThan(0);

    const elecDead = applyDirectSubsystemDamage(
      INTACT_SUBMARINE_DAMAGE,
      'electricalSystems',
      0.95,
      1,
    );
    expect(submarineBilgePumpScale(elecDead)).toBeLessThan(0.3);
  });

  it('cuts surfaced shaft power and coasts down when diesel engines are inoperative', () => {
    const deadDiesel = applyDirectSubsystemDamage(
      INTACT_SUBMARINE_DAMAGE,
      'dieselEngines',
      0.95,
      0,
    );
    let sub = createInitialState({ speedMps: 5, targetSpeedMps: 8, damage: deadDiesel });
    for (let i = 0; i < 60; i++) {
      sub = stepSubmarine(sub, DEFAULT_SUBMARINE_CONFIG, 0.25, i * 0.25);
    }
    expect(sub.speedMps).toBeLessThan(4.6);
    expect(Math.abs(sub.propulsion?.rpm ?? 0)).toBe(0);
    expect(sub.propulsion?.thrustN ?? 1).toBe(0);
  });

  it('amplifies leak ingress rate when watertightness is compromised', () => {
    const base = applySubmarineShellHit({
      damage: INTACT_SUBMARINE_DAMAGE,
      pressure: createPressureState({ depthM: 4.74 }),
      baseHullDamage: 0.12,
      shellPower: 1.0,
      localX: 2.0,
      localY: 0.2,
      localZ: 0,
      surfaceKind: 'directHull',
      timeS: 1,
      depthM: 4.74,
      positionM: { x: 0, z: 0 },
    }).damage;
    const shallow = stepSubmarineCombatDamage(base, 5, 1, 5);
    const deep = stepSubmarineCombatDamage(base, 80, 1, 5);
    expect(deep.effectiveLeakRatePerS).toBeGreaterThan(shallow.effectiveLeakRatePerS);
  });

  it('runs cleanly inside Simulation without regressions', () => {
    const sim = new Simulation(createInitialState(), DEFAULT_SUBMARINE_CONFIG);
    const snap = sim.step(0.1);
    expect(snap.submarine.pressure?.hullIntegrity).toBe(1);
  });
});
