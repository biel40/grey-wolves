import { describe, expect, it } from 'vitest';
import { shortestHeadingDeltaDeg } from '../../src/simulation/math.ts';
import { createGClassDestroyer, stepShips } from '../../src/simulation/ships.ts';
import {
  applyStructuralShipHit,
  damagedNavigation,
  structureMetricsOf,
  vesselDamageStateOf,
} from '../../src/simulation/shipStructure.ts';
import {
  applyStructuralHit,
  createShipStructure,
  deriveStructuralMetrics,
  VESSEL_DAMAGE_STATES,
} from '../../src/simulation/structuralDamage.ts';
import { DEFAULT_VESSEL_AI_CONTROLLER } from '../../src/simulation/vesselAi.ts';
import {
  G_CLASS_DESTROYER_STRUCTURE,
  getVesselClassConfig,
} from '../../src/simulation/vesselClasses.ts';
import { stepVesselNavigation } from '../../src/simulation/vesselNavigation.ts';
import { damageDestroyerLod } from '../../src/rendering/ships/destroyerDamageGeometry.ts';
import { buildDestroyerModel } from '../../src/rendering/ships/destroyerGeometry.ts';

const DT = 1 / 30;
const DD_CFG = getVesselClassConfig('gClassDestroyer');

describe('destroyer movement inertia & rudder dynamics', () => {
  it('never pivots in place when dead in the water', () => {
    let state = {
      positionM: { x: 0, z: 0 },
      headingDeg: 0,
      speedMps: 0,
      rudderAngle: 0,
      turnHeelDeg: 0,
      yawRateDegPerS: 0,
    };
    const orders = { targetHeadingDeg: 90, targetSpeedMps: 0, steeringEnabled: true };
    for (let i = 0; i < 60; i++) {
      state = stepVesselNavigation(state, orders, DD_CFG.navigation, DT);
    }
    expect(state.headingDeg).toBe(0);
    expect(state.yawRateDegPerS).toBe(0);
  });

  it('builds rudder deflection and yaw rate progressively with zero instant snaps', () => {
    let state = {
      positionM: { x: 0, z: 0 },
      headingDeg: 0,
      speedMps: 10,
      rudderAngle: 0,
      turnHeelDeg: 0,
      yawRateDegPerS: 0,
    };
    const orders = { targetHeadingDeg: 90, targetSpeedMps: 10, steeringEnabled: true };

    // First tick: rudder and yaw rate barely start moving (no instant max turn rate).
    const tick1 = stepVesselNavigation(state, orders, DD_CFG.navigation, DT);
    expect(Math.abs(tick1.rudderAngle)).toBeLessThan(0.1);
    expect(Math.abs(tick1.yawRateDegPerS)).toBeLessThan(0.1);

    // Over 6 seconds: yaw rate climbs smoothly and induces outward heel.
    state = tick1;
    let peakYawRate = 0;
    let peakHeel = 0;
    for (let i = 0; i < 180; i++) {
      state = stepVesselNavigation(state, orders, DD_CFG.navigation, DT);
      peakYawRate = Math.max(peakYawRate, state.yawRateDegPerS);
      peakHeel = Math.max(peakHeel, Math.abs(state.turnHeelDeg));
    }
    expect(peakYawRate).toBeGreaterThan(2.0);
    expect(peakHeel).toBeGreaterThan(1.0);

    // Sudden order reversal: yaw rate decelerates smoothly instead of flipping sign in 1 tick.
    const reversed = stepVesselNavigation(
      state,
      { targetHeadingDeg: 270, targetSpeedMps: 10, steeringEnabled: true },
      DD_CFG.navigation,
      DT,
    );
    expect(Math.sign(reversed.yawRateDegPerS)).toBe(Math.sign(state.yawRateDegPerS));
  });

  it('transitions smoothly from direct closure to broadside orbit in ENGAGING without 85 deg snaps', () => {
    const dd = createGClassDestroyer({
      positionM: { x: 0, z: 0 },
      headingDeg: 0,
      speedMps: 10,
      initialAiState: 'ENGAGING',
    });
    const standoff = DD_CFG.fsm.encounterStandoffM;
    let prevHeading: number | null = null;
    let maxOrderJumpDeg = 0;
    // Sweep distance smoothly across the standoff boundary (standoff * 1.8 down to standoff * 0.7).
    for (let d = standoff * 1.8; d >= standoff * 0.7; d -= 15) {
      const res = DEFAULT_VESSEL_AI_CONTROLLER.step({
        positionM: { x: 0, z: 0 },
        headingDeg: 0,
        speedMps: 10,
        damageState: 'intact',
        integrity: 1,
        ai: {
          ...dd.ai!,
          knowledge: {
            ...dd.ai!.knowledge,
            confidence: 0.95,
            datumPositionM: { x: 0, z: d },
            lastIntelTimeS: 10,
          },
        },
        classConfig: DD_CFG,
        timeS: 10,
        dtS: DT,
      });
      if (prevHeading !== null) {
        const jump = Math.abs(shortestHeadingDeltaDeg(prevHeading, res.orders.targetHeadingDeg));
        if (jump > maxOrderJumpDeg) maxOrderJumpDeg = jump;
      }
      prevHeading = res.orders.targetHeadingDeg;
    }
    expect(maxOrderJumpDeg).toBeLessThan(12);
  });
});

describe('7-state operational damage machine & physical consequences', () => {
  it('exposes the complete 7-state operational damage enum', () => {
    expect(VESSEL_DAMAGE_STATES).toEqual([
      'OPERATIONAL',
      'DAMAGED',
      'HEAVILY_DAMAGED',
      'CRITICAL',
      'DISABLED',
      'SINKING',
      'SUNK',
    ]);
  });

  it('penalizes speed, steering and helm bias even on a non-machinery forward torpedo hit', () => {
    let dd = createGClassDestroyer({
      positionM: { x: 0, z: 0 },
      headingDeg: 0,
      speedMps: 14,
    });
    expect(vesselDamageStateOf(dd)).toBe('OPERATIONAL');

    // Torpedo strike in the forward compartment (starboard side, outside machinery rooms).
    dd =
      applyStructuralShipHit(dd, {
        kind: 'torpedo',
        localX: 4.9,
        localZ: 24,
        depthM: 2.0,
        power: 1.0,
        timeS: 5,
      }) ?? dd;

    // Advance 20 seconds so flooding builds up naturally.
    let ships: readonly (typeof dd)[] = [dd];
    for (let i = 0; i < 600; i++) {
      ships = stepShips(ships, DT, { timeS: 5 + i * DT });
    }
    const damaged = ships[0]!;
    const metrics = structureMetricsOf(damaged)!;
    const opState = vesselDamageStateOf(damaged);

    expect(['HEAVILY_DAMAGED', 'CRITICAL', 'DISABLED', 'SINKING']).toContain(opState);
    expect(metrics.propulsion).toBeLessThan(0.92);
    expect(Math.abs(metrics.listDeg)).toBeGreaterThan(2);
    expect(Math.abs(metrics.helmBias)).toBeGreaterThan(0.02);

    const nav = damagedNavigation(DD_CFG.navigation, metrics);
    expect(nav.maxSpeedMps).toBeLessThan(DD_CFG.navigation.maxSpeedMps);
    expect(nav.helmBias).toBe(metrics.helmBias);
  });

  it('makes fire depend on hit location/depth rather than igniting every underwater torpedo hit', () => {
    const intact = createShipStructure(G_CLASS_DESTROYER_STRUCTURE);
    // Deep underwater torpedo hit in the cold bow section (no fuel/boilers).
    const coldBowHit = applyStructuralHit(G_CLASS_DESTROYER_STRUCTURE, intact, {
      kind: 'torpedo',
      localX: 4.5,
      localZ: 42,
      depthM: 3.6,
      power: 0.9,
      timeS: 1,
    });
    const bowMetrics = deriveStructuralMetrics(G_CLASS_DESTROYER_STRUCTURE, coldBowHit);
    expect(bowMetrics.maxFire).toBe(0);

    // Torpedo hit in the boiler rooms (fuel = true) ignites a strong fire.
    const boilerHit = applyStructuralHit(G_CLASS_DESTROYER_STRUCTURE, intact, {
      kind: 'torpedo',
      localX: 5.0,
      localZ: 6,
      depthM: 3.0,
      power: 1.0,
      timeS: 1,
    });
    const boilerMetrics = deriveStructuralMetrics(G_CLASS_DESTROYER_STRUCTURE, boilerHit);
    expect(boilerMetrics.maxFire).toBeGreaterThan(0.4);
  });

  it('sinks a mortally damaged destroyer autonomously without further hits', () => {
    let dd = createGClassDestroyer({
      positionM: { x: 0, z: 0 },
      headingDeg: 0,
      speedMps: 10,
    });
    // Single devastating under-keel midships torpedo hit.
    dd =
      applyStructuralShipHit(dd, {
        kind: 'torpedo',
        localX: 0.3,
        localZ: 0,
        depthM: 4.5,
        power: 1.35,
        timeS: 1,
      }) ?? dd;

    expect(vesselDamageStateOf(dd)).toBe('SINKING');
    let ships: readonly (typeof dd)[] = [dd];
    for (let i = 0; i < 30 * 140; i++) {
      ships = stepShips(ships, DT, { timeS: 1 + i * DT });
      if (ships[0]!.damageState === 'sunk') break;
    }
    expect(ships[0]!.damageState).toBe('sunk');
    expect(vesselDamageStateOf(ships[0]!)).toBe('SUNK');
    expect(ships[0]!.speedMps).toBe(0);
  });
});

describe('3D destroyer breach geometry', () => {
  it('cuts both hull side and collapsed deck edge with torn steel geometry on a single torpedo hit', () => {
    const model = buildDestroyerModel();
    const intactLod0 = model.lods[0]!;
    const intactDeck = intactLod0.meshes.find((m) => m.material === 'deck')!;
    const damaged = damageDestroyerLod(intactLod0, [
      {
        site: { kind: 'torpedo', localX: 4.9, localY: 0.4, localZ: 24, power: 1.0 },
        severity: 1,
      },
    ]);
    const damagedDeck = damaged.meshes.find((m) => m.material === 'deck')!;
    const tornSteel = damaged.meshes.find((m) => m.material === 'damage');
    expect(damagedDeck.data).not.toBe(intactDeck.data);
    expect(tornSteel).toBeDefined();
    expect(tornSteel!.data.indices.length).toBeGreaterThan(120);
  });
});
