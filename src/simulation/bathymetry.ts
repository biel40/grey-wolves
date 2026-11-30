import { clamp } from './math.ts';

/**
 * Deterministic procedural bathymetry (ocean floor heightfield) shared by simulation,
 * seabed collision, terrain rendering and depth instrumentation.
 *
 * Pure TypeScript (no Babylon, DOM or audio). All depths are positive DOWNWARD in metres
 * below mean sea level (0 m), matching `SubmarineState.depthM`.
 */

export type BathymetryPresetId = 'shallow' | 'continentalShelf' | 'deep';

export interface BathymetryPreset {
  readonly id: BathymetryPresetId;
  readonly label: string;
  /** Nominal minimum floor depth, metres. */
  readonly minDepthM: number;
  /** Baseline mean floor depth, metres. */
  readonly baseDepthM: number;
  /** Nominal maximum floor depth, metres. */
  readonly maxDepthM: number;
  /** Large-scale basins, plains and continental slope amplitude, metres. */
  readonly macroAmpM: number;
  /** Rocky ridges and seamount formation amplitude, metres. */
  readonly ridgeAmpM: number;
  /** Medium sediment undulations and outcrops amplitude, metres. */
  readonly detailAmpM: number;
  /** Horizontal wavelengths for each noise band, metres. */
  readonly macroScaleM: number;
  readonly ridgeScaleM: number;
  readonly detailScaleM: number;
}

export const BATHYMETRY_PRESETS: Readonly<Record<BathymetryPresetId, BathymetryPreset>> =
  Object.freeze({
    shallow: Object.freeze({
      id: 'shallow',
      label: 'Shallow coastal waters (30–80 m)',
      minDepthM: 30,
      baseDepthM: 54,
      maxDepthM: 82,
      macroAmpM: 17,
      ridgeAmpM: 9,
      detailAmpM: 2.8,
      macroScaleM: 480,
      ridgeScaleM: 190,
      detailScaleM: 46,
    }),
    continentalShelf: Object.freeze({
      id: 'continentalShelf',
      label: 'Continental shelf (80–200 m)',
      minDepthM: 80,
      baseDepthM: 138,
      maxDepthM: 210,
      macroAmpM: 44,
      ridgeAmpM: 22,
      detailAmpM: 4.5,
      macroScaleM: 860,
      ridgeScaleM: 320,
      detailScaleM: 68,
    }),
    deep: Object.freeze({
      id: 'deep',
      label: 'North Atlantic deep (200–1,000+ m)',
      minDepthM: 200,
      baseDepthM: 340,
      maxDepthM: 1080,
      macroAmpM: 240,
      ridgeAmpM: 95,
      detailAmpM: 9.5,
      macroScaleM: 1550,
      ridgeScaleM: 520,
      detailScaleM: 108,
    }),
  });

export const BATHYMETRY_PRESET_IDS: readonly BathymetryPresetId[] = Object.freeze([
  'shallow',
  'continentalShelf',
  'deep',
]);

export interface BathymetryConfig {
  readonly preset: BathymetryPresetId;
  /** Deterministic world seed for procedural terrain and geological features. */
  readonly worldSeed: number;
  /** Optional additive depth offset in metres (default 0). */
  readonly depthBiasM?: number;
  /**
   * Optional target baseline depth in metres (used by dev scenarios and tests).
   * When set, terrain is centred around this depth while preserving procedural relief.
   */
  readonly overrideDepthM?: number;
  /**
   * Scales procedural terrain amplitude (default 1). Set to 0 only for isolated flat-floor
   * unit tests; playable configurations should keep > 0 so no uniform flat plane exists.
   */
  readonly reliefScale?: number;
}

export const DEFAULT_BATHYMETRY_CONFIG: BathymetryConfig = Object.freeze({
  preset: 'deep',
  worldSeed: 194104,
  depthBiasM: 0,
  reliefScale: 1,
});

/** Sampled seabed height, Y-up surface normal and substrate composition at (worldX, worldZ). */
export interface SeabedSample {
  /** Ocean floor depth below mean sea level, metres (positive downward). */
  readonly depthM: number;
  /** Surface normal in Y-up world space (points upward into the water column, ny > 0). */
  readonly normalX: number;
  readonly normalY: number;
  readonly normalZ: number;
  /** Terrain slope angle from horizontal, radians in [0, pi/2). */
  readonly slopeRad: number;
  /** Exposed rock fraction in [0, 1] (steep ridges and outcrops). */
  readonly rockiness: number;
  /** Soft sand fraction in [0, 1] (shallower plains and banks). */
  readonly sandiness: number;
  /** Fine silt/mud fraction in [0, 1] (deeper basins and depressions). */
  readonly muddiness: number;
  /** Overall sediment softness in [0, 1] (1 = soft mud/sand, 0 = bare rock). */
  readonly softness: number;
}

export interface MutableSeabedSample {
  depthM: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  slopeRad: number;
  rockiness: number;
  sandiness: number;
  muddiness: number;
  softness: number;
}

export function createSeabedSample(): MutableSeabedSample {
  return {
    depthM: 340,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    slopeRad: 0,
    rockiness: 0,
    sandiness: 0.3,
    muddiness: 0.7,
    softness: 1,
  };
}

export function isBathymetryPresetId(value: string): value is BathymetryPresetId {
  return value === 'shallow' || value === 'continentalShelf' || value === 'deep';
}

// ---------------------------------------------------------------------------
// Deterministic C2-continuous 2D value noise (zero allocations)
// ---------------------------------------------------------------------------

function hash2D(ix: number, iz: number, seed: number): number {
  let h =
    (Math.imul(ix | 0, 374761393) +
      Math.imul(iz | 0, 668265263) +
      Math.imul(seed | 0, 1442695041)) |
    0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Smooth C2 value noise in [-1, 1]. */
function valueNoise2D(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fade(fx);
  const v = fade(fz);

  const a = hash2D(ix, iz, seed);
  const b = hash2D(ix + 1, iz, seed);
  const c = hash2D(ix, iz + 1, seed);
  const d = hash2D(ix + 1, iz + 1, seed);

  const x0 = a + (b - a) * u;
  const x1 = c + (d - c) * u;
  return (x0 + (x1 - x0) * v) * 2 - 1;
}

/** 3-octave fractional Brownian motion in roughly [-1, 1]. */
function fbm3(x: number, z: number, seed: number): number {
  const n0 = valueNoise2D(x, z, seed);
  const n1 = valueNoise2D(x * 2.03 + 17.3, z * 2.03 - 11.7, seed + 101);
  const n2 = valueNoise2D(x * 4.07 - 31.1, z * 4.07 + 23.9, seed + 211);
  return n0 * 0.57 + n1 * 0.29 + n2 * 0.14;
}

/** 2-octave ridged noise in [0, 1] producing natural underwater ridges and rock formations. */
function ridged2(x: number, z: number, seed: number): number {
  const r0 = 1 - Math.abs(valueNoise2D(x, z, seed));
  const r1 = 1 - Math.abs(valueNoise2D(x * 2.13 - 9.4, z * 2.13 + 14.2, seed + 307));
  const s0 = r0 * r0;
  const s1 = r1 * r1;
  return s0 * 0.72 + s1 * 0.28;
}

/** Smoothly bounds `value` inside `[min, max]` without creating flat clamped plateaus. */
function softBound(value: number, min: number, max: number): number {
  const mid = (min + max) * 0.5;
  const half = Math.max(1, (max - min) * 0.5);
  const norm = (value - mid) / half;
  // tanh compresses extremes gently while staying nearly linear across the middle range.
  return mid + half * Math.tanh(norm * 0.85);
}

function rawReliefM(
  worldX: number,
  worldZ: number,
  preset: BathymetryPreset,
  seed: number,
): { readonly deltaM: number; readonly ridgeFactor: number; readonly sedimentNoise: number } {
  // Subtle continental slope gradient for the deep Atlantic preset (deeper to the west/south).
  const slopeM =
    preset.id === 'deep'
      ? Math.tanh((-worldX * 0.45 - worldZ * 0.35 + 320) / 3600) * 190
      : preset.id === 'continentalShelf'
        ? Math.tanh((-worldX * 0.3 + worldZ * 0.25) / 2400) * 26
        : 0;

  const macro = fbm3(worldX / preset.macroScaleM, worldZ / preset.macroScaleM, seed);
  // Plains modulation: flattens broad abyssal plains while leaving canyons and rises dramatic.
  const plainMask = 0.55 + 0.45 * Math.abs(macro);

  const ridgeRaw = ridged2(worldX / preset.ridgeScaleM, worldZ / preset.ridgeScaleM, seed + 503);
  // Ridges rise upward (reduce depth); depressions carve downward.
  const ridgeUp = Math.max(0, ridgeRaw - 0.52) * 2.08;
  const depression = Math.max(0, 0.32 - ridgeRaw) * 1.9;
  const ridgeM = (-ridgeUp * 0.9 + depression * 0.65) * preset.ridgeAmpM;

  const detail = fbm3(worldX / preset.detailScaleM, worldZ / preset.detailScaleM, seed + 887);
  const detailM = detail * preset.detailAmpM;

  const deltaM = slopeM + macro * preset.macroAmpM * plainMask + ridgeM + detailM;
  return {
    deltaM,
    ridgeFactor: clamp(ridgeUp, 0, 1),
    sedimentNoise: detail * 0.5 + 0.5,
  };
}

/**
 * Shared authoritative ocean floor depth at `(worldX, worldZ)` in metres (positive downward).
 * Used identically by seabed terrain chunks, submarine collision, navigation and depth gauges.
 */
export function getSeabedDepthAt(
  worldX: number,
  worldZ: number,
  config: BathymetryConfig = DEFAULT_BATHYMETRY_CONFIG,
): number {
  const preset = BATHYMETRY_PRESETS[config.preset];
  const seed = config.worldSeed | 0;
  const reliefScale = config.reliefScale ?? 1;
  const bias = config.depthBiasM ?? 0;

  if (config.overrideDepthM !== undefined && Number.isFinite(config.overrideDepthM)) {
    const target = Math.max(12, config.overrideDepthM);
    if (reliefScale <= 0) return target;
    // Scale relief proportionally around the requested test depth so terrain stays believable.
    const localAmp = Math.min(preset.macroAmpM, target * 0.22);
    const ratio = preset.macroAmpM > 0 ? localAmp / preset.macroAmpM : 0;
    const { deltaM } = rawReliefM(worldX, worldZ, preset, seed);
    return Math.max(10, target + deltaM * ratio * reliefScale + bias);
  }

  const { deltaM } = rawReliefM(worldX, worldZ, preset, seed);
  const raw = preset.baseDepthM + deltaM * reliefScale + bias;
  return softBound(raw, preset.minDepthM, preset.maxDepthM);
}

const NORMAL_EPS_M = 2.0;

/**
 * Samples full seabed height, surface normal (Y-up) and sediment/rock composition into `out`.
 * Allocation-free for terrain mesh generation and collision checks.
 */
export function sampleSeabedAtToRef(
  worldX: number,
  worldZ: number,
  config: BathymetryConfig,
  out: MutableSeabedSample,
): MutableSeabedSample {
  const preset = BATHYMETRY_PRESETS[config.preset];
  const seed = config.worldSeed | 0;
  const depthM = getSeabedDepthAt(worldX, worldZ, config);

  const dXp = getSeabedDepthAt(worldX + NORMAL_EPS_M, worldZ, config);
  const dXm = getSeabedDepthAt(worldX - NORMAL_EPS_M, worldZ, config);
  const dZp = getSeabedDepthAt(worldX, worldZ + NORMAL_EPS_M, config);
  const dZm = getSeabedDepthAt(worldX, worldZ - NORMAL_EPS_M, config);

  const dDepthDx = (dXp - dXm) / (2 * NORMAL_EPS_M);
  const dDepthDz = (dZp - dZm) / (2 * NORMAL_EPS_M);

  // World Y = -depth, so Y-up surface normal is normalize(dDepth/dx, 1, dDepth/dz).
  const invLen = 1 / Math.hypot(dDepthDx, 1, dDepthDz);
  const nx = dDepthDx * invLen;
  const ny = invLen;
  const nz = dDepthDz * invLen;
  const slopeRad = Math.acos(clamp(ny, 0, 1));

  const { ridgeFactor, sedimentNoise } = rawReliefM(worldX, worldZ, preset, seed);
  // Steep slopes (> ~18 deg) and high ridges expose bedrock; flat basins collect mud/sand.
  const slopeRock = clamp((slopeRad - 0.18) / 0.34, 0, 1);
  const rockiness = clamp(
    Math.max(slopeRock, ridgeFactor * 0.78 + (sedimentNoise - 0.65) * 0.5),
    0,
    1,
  );
  const softRemain = 1 - rockiness;
  // Shallow areas lean toward sand; deep basins lean toward dark fine silt/mud.
  const depthMudBias = clamp((depthM - 45) / 170, 0, 1);
  const mudShare = clamp(depthMudBias * 0.78 + (1 - sedimentNoise) * 0.32, 0, 1);
  const muddiness = softRemain * mudShare;
  const sandiness = softRemain * (1 - mudShare);

  out.depthM = depthM;
  out.normalX = nx;
  out.normalY = ny;
  out.normalZ = nz;
  out.slopeRad = slopeRad;
  out.rockiness = rockiness;
  out.sandiness = sandiness;
  out.muddiness = muddiness;
  out.softness = softRemain;
  return out;
}

/** Convenience allocating version of `sampleSeabedAtToRef`. */
export function sampleSeabedAt(
  worldX: number,
  worldZ: number,
  config: BathymetryConfig = DEFAULT_BATHYMETRY_CONFIG,
): SeabedSample {
  const sample = createSeabedSample();
  return sampleSeabedAtToRef(worldX, worldZ, config, sample);
}
