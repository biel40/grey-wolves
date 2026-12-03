import { describe, expect, it } from 'vitest';
import { getSeabedDepthAt, type BathymetryConfig } from '../../src/simulation/bathymetry.ts';
import { DEFAULT_SUBMARINE_CONFIG as CFG } from '../../src/simulation/config.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import { DEG_TO_RAD } from '../../src/simulation/math.ts';
import { createPressureState } from '../../src/simulation/pressure.ts';
import {
  createSeabedContactState,
  resolveSeabedInteraction,
} from '../../src/simulation/seabedCollision.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { SubmarineState } from '../../src/simulation/types.ts';

const DT = 1 / 30;

function makeSub(depthM: number, bathymetry: BathymetryConfig, speedMps = 0): SubmarineState {
  const pos = { x: 0, z: 0 };
  return {
    positionM: pos,
    headingDeg: 90,
    speedMps,
    depthM,
    targetHeadingDeg: 90,
    targetSpeedMps: speedMps,
    targetDepthM: depthM,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'CLOSED',
    torpedoDoorProgress: 0,
    torpedoesRemaining: 0,
    sternTorpedoesRemaining: 0,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(depthM, CFG.dive),
    pressure: createPressureState({ depthM, vesselSeed: 96 }),
    seabedContact: createSeabedContactState(pos, depthM, bathymetry),
  };
}

describe('seabed physical interaction', () => {
  it('prevents the submarine from penetrating the seabed even when ordering deeper than the floor', () => {
    const bathymetry: BathymetryConfig = {
      preset: 'shallow',
      worldSeed: 194104,
      overrideDepthM: 45,
      reliefScale: 1,
    };
    const sim = new Simulation(makeSub(30, bathymetry, 2), CFG, [], { bathymetry });
    sim.step(DT, [{ type: 'setDepth', depthM: 120, emergency: true }]);

    let groundedTicks = 0;
    for (let i = 0; i < 30 * 120; i++) {
      const snap = sim.step(DT);
      const sub = snap.submarine;
      if (sub.seabedContact?.grounded) groundedTicks++;
      const floorHere = getSeabedDepthAt(sub.positionM.x, sub.positionM.z, bathymetry);
      // Midship keel never penetrates below the ocean floor.
      expect(sub.depthM).toBeLessThanOrEqual(floorHere + 0.05);
      // Bow point (accounting for pitch) also never clips into the terrain.
      const hRad = sub.headingDeg * DEG_TO_RAD;
      const pRad = sub.dive.pitchDeg * DEG_TO_RAD;
      const bowX = sub.positionM.x + Math.sin(hRad) * 28.5 * Math.cos(pRad);
      const bowZ = sub.positionM.z + Math.cos(hRad) * 28.5 * Math.cos(pRad);
      const bowDepth = sub.depthM + 28.5 * Math.sin(pRad) - 0.45 * Math.cos(pRad);
      expect(bowDepth).toBeLessThanOrEqual(getSeabedDepthAt(bowX, bowZ, bathymetry) + 0.15);
    }
    expect(groundedTicks).toBeGreaterThan(100);
  });

  it('allows gentle seabed resting at low contact velocity with zero damage and no bouncing', () => {
    const flatFloor: BathymetryConfig = {
      preset: 'shallow',
      worldSeed: 194104,
      overrideDepthM: 50,
      reliefScale: 0,
    };
    const res = resolveSeabedInteraction(
      {
        positionM: { x: 0, z: 0 },
        headingDeg: 0,
        speedMps: 0.2,
        depthM: 50.1,
        dive: {
          ...createDiveDynamics(50, CFG.dive),
          verticalSpeedMps: 0.2, // below gentleContactMaxSpeedMps (0.45)
          pitchDeg: 0,
          rollDeg: 0,
        },
        wasGrounded: false,
        dtS: DT,
      },
      flatFloor,
      CFG.seabedCollision,
    );

    expect(res.contact.grounded).toBe(true);
    expect(res.hullDamage).toBe(0);
    expect(res.depthM).toBeCloseTo(50, 6);
    // No artificial upward bounce impulse: vertical speed is damped to 0, not negative.
    expect(res.dive.verticalSpeedMps).toBe(0);
  });

  it('applies impact damage on violent seabed collisions and detects bow/stern/bilge contact', () => {
    const flatFloor: BathymetryConfig = {
      preset: 'shallow',
      worldSeed: 194104,
      overrideDepthM: 50,
      reliefScale: 0,
    };
    // Bow-down high-speed slam into the ocean floor.
    const violent = resolveSeabedInteraction(
      {
        positionM: { x: 0, z: 0 },
        headingDeg: 0,
        speedMps: 3.5,
        depthM: 46.5,
        dive: {
          ...createDiveDynamics(46.5, CFG.dive),
          verticalSpeedMps: 1.8, // far above gentle threshold
          pitchDeg: 12, // bow nose-down reaches ~52 m -> hits floor first!
          rollDeg: 0,
        },
        wasGrounded: false,
        dtS: DT,
      },
      flatFloor,
      CFG.seabedCollision,
    );

    expect(violent.contact.grounded).toBe(true);
    expect(violent.contact.zones).toContain('bow');
    expect(violent.hullDamage).toBeGreaterThan(0.05);
    expect(violent.contact.impactIntensity).toBeGreaterThan(0.25);
    expect(violent.dive.verticalSpeedMps).toBe(0);

    // Stern-down contact check.
    const sternHit = resolveSeabedInteraction(
      {
        positionM: { x: 0, z: 0 },
        headingDeg: 0,
        speedMps: 0,
        depthM: 47.0,
        dive: {
          ...createDiveDynamics(47.0, CFG.dive),
          verticalSpeedMps: 0.3,
          pitchDeg: -10, // bow up, stern down into floor
          rollDeg: 0,
        },
        wasGrounded: false,
        dtS: DT,
      },
      flatFloor,
      CFG.seabedCollision,
    );
    expect(sternHit.contact.grounded).toBe(true);
    expect(sternHit.contact.zones).toContain('stern');

    // Soft-terrain contact generates localized sediment cloud intensity.
    expect(violent.contact.sedimentIntensity).toBeGreaterThan(0);
  });

  it('allows a grounded submarine to lift off cleanly using normal ascent/surfacing orders', () => {
    const flatFloor: BathymetryConfig = {
      preset: 'shallow',
      worldSeed: 194104,
      overrideDepthM: 45,
      reliefScale: 0,
    };
    const sim = new Simulation(makeSub(44.8, flatFloor, 2), CFG, [], { bathymetry: flatFloor });
    // First settle on the seabed.
    sim.step(DT, [{ type: 'setDepth', depthM: 60 }]);
    for (let i = 0; i < 30 * 15; i++) sim.step(DT);
    expect(sim.snapshot.submarine.seabedContact?.grounded).toBe(true);

    // Now order ascent to 20 m -> submarine lifts off cleanly using hydroplanes & buoyancy
    // (bottom friction stopped it: it regains way slowly, with its full mass).
    sim.step(DT, [{ type: 'setDepth', depthM: 20 }]);
    for (let i = 0; i < 30 * 90; i++) sim.step(DT);
    expect(sim.snapshot.submarine.seabedContact?.grounded).toBe(false);
    expect(sim.snapshot.submarine.depthM).toBeLessThan(25);
  });
});
