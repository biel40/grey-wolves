import {
  DEFAULT_BATHYMETRY_CONFIG,
  type BathymetryConfig,
  type BathymetryPresetId,
} from '../simulation/bathymetry.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../simulation/config.ts';
import { createDiveDynamics } from '../simulation/diving.ts';
import { clamp } from '../simulation/math.ts';
import { createPressureState } from '../simulation/pressure.ts';
import { createSeabedContactState } from '../simulation/seabedCollision.ts';
import { TRAINING_SCENARIO, type Scenario } from './trainingScenario.ts';

export interface DepthTestScenarioOptions {
  /** Bathymetry environment preset (default: 'continentalShelf'). */
  readonly seabedPreset?: BathymetryPresetId;
  /** Optional target seabed depth in metres (preserves natural relief unless reliefScale === 0). */
  readonly seabedDepthM?: number;
  /** World seed for procedural bathymetry (default: 194104). */
  readonly worldSeed?: number;
  /** Procedural terrain relief scale (default: 1; set 0 only for flat-floor unit tests). */
  readonly reliefScale?: number;
  /** Initial pressure hull integrity in [0.1, 1] (default: 1). */
  readonly initialHullIntegrity?: number;
  /** Starting submarine keel depth in metres (default: surfaced draught). */
  readonly startingDepthM?: number;
  /** Starting forward speed in m/s (default: 2 m/s when submerged, 0 surfaced). */
  readonly startingSpeedMps?: number;
  /** Deterministic vessel resistance seed (default: 96). */
  readonly vesselSeed?: number;
}

/**
 * Development-only configurable depth, seabed & hydrostatic pressure testing scenario.
 * Supports custom seabed depth/preset, initial hull integrity and starting submarine depth.
 */
export function createDepthTestScenario(options: DepthTestScenarioOptions = {}): Scenario {
  const cfg = DEFAULT_SUBMARINE_CONFIG;
  const bathymetry: BathymetryConfig = {
    preset: options.seabedPreset ?? 'continentalShelf',
    worldSeed: options.worldSeed ?? DEFAULT_BATHYMETRY_CONFIG.worldSeed,
    reliefScale: options.reliefScale ?? 1,
    ...(options.seabedDepthM !== undefined && Number.isFinite(options.seabedDepthM)
      ? { overrideDepthM: Math.max(15, options.seabedDepthM) }
      : {}),
  };

  const vesselSeed = options.vesselSeed ?? 96;
  const startDepthM = clamp(
    options.startingDepthM ?? cfg.dive.surfacedDraughtM,
    cfg.dive.surfacedDraughtM,
    cfg.maxDepthM,
  );
  const submerged = startDepthM > cfg.dive.surfacedDraughtM + cfg.dive.reserveBuoyancyHeightM;
  const startSpeedMps = options.startingSpeedMps ?? (submerged ? 2.0 : 0);
  const hullIntegrity = clamp(options.initialHullIntegrity ?? 1, 0.1, 1);
  const pos = { x: 0, z: 0 };

  return {
    id: 'dev-depth-test',
    title: 'Depth & Pressure Test Range (Dev)',
    summary: `Seabed: ${bathymetry.overrideDepthM ? `~${Math.round(bathymetry.overrideDepthM)} m` : bathymetry.preset} · Starting depth: ${Math.round(startDepthM)} m · Initial hull: ${Math.round(hullIntegrity * 100)}%.`,
    initialSubmarine: {
      positionM: pos,
      headingDeg: 90,
      speedMps: startSpeedMps,
      depthM: startDepthM,
      targetHeadingDeg: 90,
      targetSpeedMps: startSpeedMps,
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
        vesselSeed,
        initialHullIntegrity: hullIntegrity,
        physics: cfg.pressurePhysics,
        hull: cfg.pressureHull,
      }),
      seabedContact: createSeabedContactState(pos, startDepthM, bathymetry),
    },
    initialShips: TRAINING_SCENARIO.initialShips,
    bathymetry,
    vesselSeed,
  };
}
