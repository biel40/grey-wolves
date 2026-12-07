import { describe, expect, it } from 'vitest';
import { DEFAULT_BATHYMETRY_CONFIG } from '../../src/simulation/bathymetry.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import {
  createDeployedDepthCharge,
  stepDepthCharges,
  type DepthChargeEvent,
  type DepthChargeState,
} from '../../src/simulation/depthCharges.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import { DEFAULT_DEPTH_CHARGE_CONFIG } from '../../src/simulation/navalAiConfig.ts';
import { createPressureState } from '../../src/simulation/pressure.ts';
import type { SubmarineState } from '../../src/simulation/types.ts';

function submergedSub(depthM: number): SubmarineState {
  return {
    positionM: { x: 0, z: 0 },
    headingDeg: 0,
    speedMps: 2,
    depthM,
    targetHeadingDeg: 0,
    targetSpeedMps: 2,
    targetDepthM: depthM,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'CLOSED',
    torpedoDoorProgress: 0,
    torpedoesRemaining: 8,
    sternTorpedoesRemaining: 2,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(depthM, DEFAULT_SUBMARINE_CONFIG.dive),
    pressure: createPressureState({ depthM }),
  };
}

describe('Depth charge independent entity lifecycle & blast damage', () => {
  it('progresses cleanly through DEPLOYED -> SUBMERGED -> ACTIVE -> DETONATED -> REMOVED', () => {
    const sub = submergedSub(32);
    let charges: readonly DepthChargeState[] = [
      createDeployedDepthCharge({
        id: 1,
        shipId: 'dd-1',
        positionM: { x: 4, z: -6 },
        headingDeg: 0,
        shipSpeedMps: 8,
        triggerDepthM: 32,
        launchMode: 'sternRail',
        timeS: 0,
      }),
    ];
    let events: readonly DepthChargeEvent[] = [];
    const seenStates = new Set<string>([charges[0]!.state]);
    let sawWaterEntry = false;
    let sawDetonation = false;
    let totalDamage = 0;
    let nextChargeId = 2;
    let nextEventId = 1;
    let currentSub = sub;

    for (let step = 1; step <= 260; step++) {
      const res = stepDepthCharges({
        racks: [],
        charges,
        events,
        ships: [],
        submarine: currentSub,
        bathymetry: DEFAULT_BATHYMETRY_CONFIG,
        timeS: step * 0.1,
        dtS: 0.1,
        nextChargeId,
        nextEventId,
      });
      charges = res.charges;
      events = res.events;
      nextChargeId = res.nextChargeId;
      nextEventId = res.nextEventId;
      totalDamage += res.submarineDamage;
      if (res.submarineCombatDamage) {
        currentSub = { ...currentSub, damage: res.submarineCombatDamage };
      }
      for (const c of charges) seenStates.add(c.state);
      for (const e of events) {
        if (e.kind === 'waterEntry') sawWaterEntry = true;
        if (e.kind === 'detonation') sawDetonation = true;
      }
      if (charges.length === 0 && sawDetonation) break;
    }

    expect(seenStates.has('DEPLOYED')).toBe(true);
    expect(seenStates.has('SUBMERGED')).toBe(true);
    expect(seenStates.has('ACTIVE')).toBe(true);
    expect(seenStates.has('DETONATED')).toBe(true);
    expect(sawWaterEntry).toBe(true);
    expect(sawDetonation).toBe(true);
    // Clean removal after detonation (zero entity accumulation).
    expect(charges).toHaveLength(0);
    // Close detonation damages hull AND submarine subsystems + flooding.
    expect(totalDamage).toBeGreaterThan(0.05);
    expect(currentSub.damage?.depthChargeHitCount).toBe(1);
    expect(currentSub.damage?.subsystems.watertightness.health).toBeLessThan(1);
    expect(currentSub.damage?.subsystems.electricalSystems.health).toBeLessThan(1);
    expect(currentSub.damage?.leakRatePerS).toBeGreaterThan(0);
  });

  it('arcs K-gun thrower charges laterally outboard before water entry', () => {
    const portCharge = createDeployedDepthCharge({
      id: 10,
      shipId: 'dd-1',
      positionM: { x: 0, z: 0 },
      headingDeg: 0,
      shipSpeedMps: 6,
      triggerDepthM: 30,
      launchMode: 'throwerPort',
      timeS: 0,
    });
    const stbdCharge = createDeployedDepthCharge({
      id: 11,
      shipId: 'dd-1',
      positionM: { x: 0, z: 0 },
      headingDeg: 0,
      shipSpeedMps: 6,
      triggerDepthM: 30,
      launchMode: 'throwerStarboard',
      timeS: 0,
    });

    expect(portCharge.depthM).toBeLessThan(0);
    expect(portCharge.velocityMps.x).toBeLessThan(-5);
    expect(stbdCharge.velocityMps.x).toBeGreaterThan(5);
    expect(portCharge.velocityMps.y).toBeLessThan(0); // launched upward

    let charges: readonly DepthChargeState[] = [portCharge, stbdCharge];
    let events: readonly DepthChargeEvent[] = [];
    for (let i = 1; i <= 30; i++) {
      const res = stepDepthCharges(
        {
          racks: [],
          charges,
          events,
          ships: [],
          submarine: submergedSub(60),
          bathymetry: DEFAULT_BATHYMETRY_CONFIG,
          timeS: i * 0.1,
          dtS: 0.1,
          nextChargeId: 20,
          nextEventId: 1,
        },
        DEFAULT_DEPTH_CHARGE_CONFIG,
      );
      charges = res.charges;
      events = res.events;
    }

    const portAfter = charges.find((c) => c.id === 10)!;
    const stbdAfter = charges.find((c) => c.id === 11)!;
    expect(portAfter.positionM.x).toBeLessThan(-6);
    expect(stbdAfter.positionM.x).toBeGreaterThan(6);
    expect(portAfter.state).not.toBe('DEPLOYED');
    expect(events.filter((e) => e.kind === 'waterEntry')).toHaveLength(2);
  });
});
