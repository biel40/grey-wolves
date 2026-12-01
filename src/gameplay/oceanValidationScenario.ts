import { DEFAULT_BATHYMETRY_CONFIG, type BathymetryConfig } from '../simulation/bathymetry.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../simulation/config.ts';
import { createDiveDynamics } from '../simulation/diving.ts';
import { clamp } from '../simulation/math.ts';
import { createPressureState } from '../simulation/pressure.ts';
import { createSeabedContactState } from '../simulation/seabedCollision.ts';
import { createMerchantShip } from '../simulation/ships.ts';
import type { Scenario } from './trainingScenario.ts';

export interface OceanValidationScenarioOptions {
  /** Starting Type VIIC keel depth in metres (5..200 m validation range). */
  readonly startingDepthM?: number;
  /** Target seabed depth in metres (defaults to 260 m so 200 m tests stay clear of bottom). */
  readonly seabedDepthM?: number;
}

/**
 * Reproducible dev validation scenario for the ocean & underwater rendering overhaul (`?oceantest`):
 * places a playable Type VII-C submarine alongside a stationary WWII merchant cargo ship
 * (`SS Northwood`) over a 260 m North Atlantic seabed so every depth (5–200 m) and sinking
 * viewpoint can be inspected repeatably in Day/Overcast/Sunset/Night and Low/Medium/High quality.
 */
export function createOceanValidationScenario(
  options: OceanValidationScenarioOptions = {},
): Scenario {
  const cfg = DEFAULT_SUBMARINE_CONFIG;
  const seabedDepthM = Math.max(60, options.seabedDepthM ?? 260);
  const bathymetry: BathymetryConfig = {
    preset: 'deep',
    worldSeed: DEFAULT_BATHYMETRY_CONFIG.worldSeed,
    reliefScale: 0.45,
    overrideDepthM: seabedDepthM,
  };

  const startDepthM = clamp(
    options.startingDepthM ?? 15,
    cfg.dive.surfacedDraughtM,
    Math.min(cfg.maxDepthM, seabedDepthM - 15),
  );
  const submerged = startDepthM > cfg.dive.surfacedDraughtM + cfg.dive.reserveBuoyancyHeightM;
  const subPos = { x: 0, z: 0 };

  const merchant = createMerchantShip({
    id: 'merchant-1',
    name: 'SS Northwood',
    positionM: { x: 115, z: 32 },
    headingDeg: 18,
    speedMps: 0,
  });

  return {
    id: 'dev-ocean-validation',
    title: 'Ocean & Underwater Optics Validation (Dev)',
    summary: `Type VIIC + SS Northwood · Sub depth: ${Math.round(startDepthM)} m · Seabed: ~${Math.round(seabedDepthM)} m.`,
    initialSubmarine: {
      positionM: subPos,
      headingDeg: 90,
      speedMps: 0,
      depthM: startDepthM,
      targetHeadingDeg: 90,
      targetSpeedMps: 0,
      targetDepthM: submerged ? startDepthM : 0,
      periscopeRaised: false,
      periscopeExtension: 0,
      torpedoDoorState: 'CLOSED',
      torpedoDoorProgress: 0,
      torpedoesRemaining: cfg.initialTorpedoes,
      sternTorpedoesRemaining: cfg.initialSternTorpedoes,
      torpedoCooldownS: 0,
      dive: createDiveDynamics(startDepthM, cfg.dive),
      pressure: createPressureState({
        depthM: startDepthM,
        vesselSeed: 96,
        initialHullIntegrity: 1,
        physics: cfg.pressurePhysics,
        hull: cfg.pressureHull,
      }),
      seabedContact: createSeabedContactState(subPos, startDepthM, bathymetry),
    },
    initialShips: [merchant],
    bathymetry,
    vesselSeed: 96,
  };
}
