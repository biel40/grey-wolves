import { clamp } from '../../simulation/math.ts';

/**
 * Tunables and pure timeline helpers for naval explosions, smoke, foam and bubbles
 * (no Babylon). Values are provisional and artistic; quality scaling lives in `quality.ts`.
 */
export const NAVAL_FX_CONFIG = Object.freeze({
  /** Concurrent explosions; the oldest is recycled beyond this. */
  maxExplosions: 6,
  /** Ocean foam/ripple patches available to the ocean shader. */
  maxFoamPatches: 10,
  /** Particle pool capacities (allocated once per scene; emission scales with quality). */
  capacity: Object.freeze({
    spray: 1600,
    mist: 520,
    smoke: 900,
    oilSmoke: 520,
    fire: 420,
    bubbles: 900,
    debris: 260,
  }),
  /** Artistic gravity multiplier for thrown water (snappier than real at game scale). */
  waterGravityScale: 1.35,
  /** Wind for smoke and mist drift, m/s (world X/Z). */
  windXMps: 3.4,
  windZMps: -1.6,
  /** Distance LOD: full detail inside `lodNearM`, `lodMinScale` beyond `lodFarM`. */
  lodNearM: 260,
  lodFarM: 2200,
  lodMinScale: 0.25,
  /** Explosion core timings (seconds at scale 1; larger blasts stretch by sqrt(scale)). */
  flashS: 0.32,
  sprayBurstS: 0.55,
  mistS: 1.8,
  smokeS: 9,
  /** Water column apex for a merchant hit, metres, and its base radius. */
  plumeHeightM: 46,
  plumeRadiusM: 5.5,
  /** Explosion slot lifetime (plume, scheduled splashes, audio cues), seconds. */
  explosionLifeS: 16,
  /** Particle counts per explosion at scale 1, high quality. */
  sprayCount: 220,
  mistCount: 110,
  smokeCount: 60,
  fireCount: 46,
  bubbleCount: 160,
  /** Secondary splashes scheduled from thrown water landing back on the sea. */
  maxSplashes: 48,
  splashSprayCount: 7,
  /** Explosion foam: spread radius, persistence and the expanding shock/ripple rings. */
  foamRadiusM: 30,
  foamGrowS: 3.2,
  foamLifeS: 55,
  shockRingSpeedMps: 18,
  shockRingLifeS: 3.5,
  rippleSpeedMps: 7,
  rippleLifeS: 9,
  /** Flash point-light peak intensity and range, metres. */
  flashIntensity: 9,
  flashRangeM: 160,
});

export type NavalFxConfig = typeof NAVAL_FX_CONFIG;

/** Particle emission multiplier for an effect `distanceM` from the camera. */
export function navalLodScale(
  distanceM: number,
  lodDistanceScale = 1,
  cfg: NavalFxConfig = NAVAL_FX_CONFIG,
): number {
  const near = cfg.lodNearM * lodDistanceScale;
  const far = cfg.lodFarM * lodDistanceScale;
  const t = clamp((distanceM - near) / Math.max(1, far - near), 0, 1);
  return 1 - (1 - cfg.lodMinScale) * t;
}

/** Brief explosion flash envelope in [0, 1]: instant attack, fast exponential decay. */
export function flashEnvelope(ageS: number, cfg: NavalFxConfig = NAVAL_FX_CONFIG): number {
  if (ageS < 0 || ageS > cfg.flashS * 3) return 0;
  const attack = clamp(ageS / 0.03, 0, 1);
  return attack * Math.exp(-ageS / (cfg.flashS * 0.35));
}

/**
 * Seconds until something thrown up from `heightM` above the water with vertical speed `vyMps`
 * falls back to the surface under gravity `g` (positive), or 0 if it is already below.
 */
export function ballisticLandingS(vyMps: number, heightM: number, g: number): number {
  if (g <= 0) return 0;
  const disc = vyMps * vyMps + 2 * g * heightM;
  if (disc <= 0) return 0;
  return Math.max(0, (vyMps + Math.sqrt(disc)) / g);
}

/** Seconds for the top of the water column to rise and fall back (scaled plume). */
export function plumeFallS(scale: number, cfg: NavalFxConfig = NAVAL_FX_CONFIG): number {
  const g = 9.81 * cfg.waterGravityScale;
  const v0 = Math.sqrt(2 * g * cfg.plumeHeightM * scale);
  return (2 * v0) / g;
}

/** Mutable foam/ripple patch parameters consumed by the ocean shader. */
export interface FoamPatchShape {
  /** Filled foam radius, metres, and its strength [0, 1]. */
  radiusM: number;
  intensity: number;
  /** Expanding shock ring radius and width, metres. */
  ringM: number;
  ringWidthM: number;
  /** Expanding capillary ripple radius and amplitude [0, 1]. */
  rippleM: number;
  rippleAmp: number;
}

export function createFoamPatchShape(): FoamPatchShape {
  return { radiusM: 0, intensity: 0, ringM: 0, ringWidthM: 1, rippleM: 0, rippleAmp: 0 };
}

/**
 * Explosion foam over time: grows quickly, then thins and fades over `foamLifeS`; the shock
 * ring and ripples run ahead of it. Pure and allocation-free (writes into `out`).
 */
export function explosionFoamAt(
  ageS: number,
  scale: number,
  out: FoamPatchShape,
  cfg: NavalFxConfig = NAVAL_FX_CONFIG,
): FoamPatchShape {
  const s = Math.max(0.1, scale);
  const life = cfg.foamLifeS * Math.sqrt(s);
  if (ageS < 0 || ageS >= life) {
    out.intensity = 0;
    out.rippleAmp = 0;
    return out;
  }
  const grow = 1 - Math.exp(-ageS / (cfg.foamGrowS * 0.45));
  // Foam keeps spreading slowly as it thins out.
  out.radiusM = cfg.foamRadiusM * s * (0.25 + 0.75 * grow + 0.004 * ageS);
  const fadeIn = clamp(ageS / 0.6, 0, 1);
  const fadeOut = Math.pow(1 - ageS / life, 1.6);
  out.intensity = fadeIn * fadeOut;
  const ringT = ageS / cfg.shockRingLifeS;
  out.ringM = cfg.shockRingSpeedMps * Math.sqrt(s) * ageS;
  out.ringWidthM = 1.5 + 2.5 * s + ageS * 1.2;
  if (ringT >= 1) out.ringWidthM = 1;
  const rippleT = ageS / cfg.rippleLifeS;
  out.rippleM = cfg.rippleSpeedMps * Math.sqrt(s) * ageS;
  out.rippleAmp = rippleT < 1 ? (1 - rippleT) * (1 - rippleT) * Math.min(1, s) : 0;
  return out;
}

/** Shock ring strength: a bright band that fades as it expands. */
export function shockRingStrength(ageS: number, cfg: NavalFxConfig = NAVAL_FX_CONFIG): number {
  const t = ageS / cfg.shockRingLifeS;
  return t >= 1 || t < 0 ? 0 : (1 - t) * (1 - t);
}
