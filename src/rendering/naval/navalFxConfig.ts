import { clamp } from '../../simulation/math.ts';

/**
 * Tunables and pure timeline helpers for naval explosions, water plumes, ocean
 * surface interaction, smoke, foam and bubbles (no Babylon). Values are provisional
 * and artistic; quality scaling lives in `quality.ts`.
 */
export const NAVAL_FX_CONFIG = Object.freeze({
  /** Concurrent explosions; the oldest is recycled beyond this. */
  maxExplosions: 6,
  /** Ocean foam/ripple/displacement patches available to the ocean shader. */
  maxFoamPatches: 10,
  /** Particle pool capacities (allocated once per scene; emission scales with quality). */
  capacity: Object.freeze({
    spray: 3800,
    mist: 1200,
    smoke: 1250,
    oilSmoke: 720,
    fire: 2000,
    bubbles: 1500,
    debris: 520,
    funnelSmoke: 900,
  }),
  /**
   * Funnel exhaust (normal steaming smoke) emitted at each funnel mouth in world space.
   * Particles inherit a share of the ship's velocity (momentum leaving the flue) and then
   * drift with the wind, so the column trails naturally instead of being dragged with the hull.
   */
  funnel: Object.freeze({
    /** Puffs per second per funnel at full exhaust, high quality. */
    rate: 7,
    /** Puff size at the mouth, metres (grows over its life through the size gradient). */
    sizeM: 2.4,
    /** Exhaust exit speed at full and idle exhaust, m/s. */
    riseMps: 4.2,
    idleRiseMps: 1.6,
    /** Share of the ship velocity a puff keeps when it leaves the flue. */
    inheritVelocity: 0.22,
    /** Lifetime range, seconds. */
    lifeS: [5.5, 9.5] as readonly [number, number],
    /** Fraction of the mouth radius puffs are scattered over. */
    mouthSpread: 0.55,
    /** Exhaust of a ship at rest with steam up (fraction of full). */
    idleExhaust: 0.22,
  }),
  /** Artistic gravity multiplier for thrown water (weighty, crisp rise and heavy fall). */
  waterGravityScale: 1.24,
  /** Wind for smoke and mist drift, m/s (world X/Z). */
  windXMps: 3.4,
  windZMps: -1.6,
  /** Distance LOD: full detail inside `lodNearM`, `lodMinScale` beyond `lodFarM`. */
  lodNearM: 380,
  lodFarM: 2600,
  lodMinScale: 0.28,
  /** Phased explosion timings (seconds at scale 1; larger blasts stretch by sqrt(scale)). */
  flashS: 0.85,
  sprayBurstS: 0.98,
  mistS: 3.5,
  /** Delay before heavy blast smoke vents from the breach (overlapping the fireball). */
  smokeDelayS: 0.28,
  smokeS: 12.5,
  /** Water column apex for a merchant hit, metres, and its base radius. */
  plumeHeightM: 60,
  plumeRadiusM: 6.0,
  /** Explosion slot lifetime (plume, falling water, scheduled splashes, audio cues), seconds. */
  explosionLifeS: 17,
  /** Particle counts per explosion at scale 1, high quality (massive water + intense fireball & debris). */
  sprayCount: 360,
  mistCount: 170,
  smokeCount: 120,
  fireCount: 340,
  bubbleCount: 340,
  /** Secondary splashes scheduled from falling water curtains and debris landing on the waves. */
  maxSplashes: 130,
  splashSprayCount: 16,
  /** Explosion foam, surface heave/displacement, shockwave ring and expanding ripple rings. */
  foamRadiusM: 54,
  foamGrowS: 3.7,
  foamLifeS: 68,
  shockRingSpeedMps: 24,
  shockRingLifeS: 4.2,
  rippleSpeedMps: 9.0,
  rippleLifeS: 13.0,
  /** Peak vertical ocean surface displacement of the initial blast dome/swell, metres. */
  surfaceDisplaceM: 4.2,
  /** Flash point-light peak intensity and range, metres. */
  flashIntensity: 42,
  flashRangeM: 320,
});

export type NavalFxConfig = typeof NAVAL_FX_CONFIG;

/** Inspectable individual effect layers (used by the dev sandbox & regression tests). */
export const NAVAL_FX_LAYERS = [
  'plume',
  'spray',
  'mist',
  'smoke',
  'fire',
  'bubbles',
  'debris',
  'ocean',
] as const;
export type NavalFxLayer = (typeof NAVAL_FX_LAYERS)[number];

/** Overlapping phase weights in [0, 1] describing the 5-stage naval torpedo impact sequence. */
export interface ExplosionPhaseWeights {
  /** Phase 1: Initial impact flash & sea surface dome disturbance. */
  readonly flash: number;
  /** Phase 2: Rapid upward water plume & branching jet expansion. */
  readonly plumeRise: number;
  /** Phase 3: Crown apex hang, collapse & heavy falling water curtains. */
  readonly plumeCollapse: number;
  /** Phase 4: Secondary splashes, expanding ripples & surface turbulence. */
  readonly surfaceTurbulence: number;
  /** Phase 5: Residual dark hull smoke & localized breach embers. */
  readonly residualSmoke: number;
}

/**
 * Evaluates the five overlapping visual phases of a naval torpedo explosion at `ageS`.
 * Pure, deterministic and allocation-free.
 */
export function explosionPhaseWeights(
  ageS: number,
  scale = 1,
  cfg: NavalFxConfig = NAVAL_FX_CONFIG,
): ExplosionPhaseWeights {
  if (ageS < 0) {
    return { flash: 0, plumeRise: 0, plumeCollapse: 0, surfaceTurbulence: 0, residualSmoke: 0 };
  }
  const s = Math.max(0.2, scale);
  const stretch = Math.sqrt(s);
  const fall = plumeFallS(s, cfg);
  const tPeak = fall * 0.5;

  const flash = flashEnvelope(ageS, cfg);
  // Phase 2 peaks quickly as the column shoots upward, overlapping into apex hang.
  const riseIn = clamp(ageS / (0.14 * stretch), 0, 1);
  const riseOut = 1 - clamp((ageS - tPeak * 0.65) / (tPeak * 0.75), 0, 1);
  const plumeRise = riseIn * riseOut;

  // Phase 3 ramps as the crown stalls and sheds heavy falling curtains back onto the sea.
  const colIn = clamp((ageS - tPeak * 0.55) / (tPeak * 0.55), 0, 1);
  const colOut = 1 - clamp((ageS - fall * 1.05) / (fall * 0.85), 0, 1);
  const plumeCollapse = colIn * colOut;

  // Phase 4 grows from initial shockwave through falling-water splashdowns and lingering churn.
  const turbIn = clamp(ageS / (0.5 * stretch), 0, 1);
  const turbOut = Math.pow(1 - clamp(ageS / (cfg.rippleLifeS * stretch), 0, 1), 1.4);
  const surfaceTurbulence = turbIn * turbOut;

  // Phase 5 vents dark blast smoke after the initial water dome clears the hull breach.
  const smokeAge = ageS - cfg.smokeDelayS * stretch;
  const smokeIn = clamp(smokeAge / (0.9 * stretch), 0, 1);
  const smokeOut =
    1 - clamp((smokeAge - cfg.smokeS * stretch * 0.3) / (cfg.smokeS * stretch), 0, 1);
  const residualSmoke = smokeAge > 0 ? smokeIn * smokeOut : 0;

  return { flash, plumeRise, plumeCollapse, surfaceTurbulence, residualSmoke };
}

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
  const attack = clamp(ageS / 0.028, 0, 1);
  return attack * Math.exp(-ageS / (cfg.flashS * 0.34));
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

/** Mutable foam/ripple/displacement patch parameters consumed by the ocean vertex & fragment shaders. */
export interface FoamPatchShape {
  /** Filled foam radius, metres, and its strength [0, 1]. */
  radiusM: number;
  intensity: number;
  /** Expanding shock ring radius and width, metres. */
  ringM: number;
  ringWidthM: number;
  /** Expanding capillary/swell ripple radius and amplitude [0, 1]. */
  rippleM: number;
  rippleAmp: number;
  /** Temporary localized surface displacement amplitude, metres (upward dome + crater rim). */
  displaceM: number;
}

export function createFoamPatchShape(): FoamPatchShape {
  return {
    radiusM: 0,
    intensity: 0,
    ringM: 0,
    ringWidthM: 1,
    rippleM: 0,
    rippleAmp: 0,
    displaceM: 0,
  };
}

/**
 * Explosion ocean-surface disturbance over time: initial upward surface dome & crater surge,
 * expanding shockwave ring, travelling swell ripples, and irregular foam that lingers over
 * `foamLifeS`. Pure and allocation-free (writes into `out`).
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
    out.displaceM = 0;
    return out;
  }
  const grow = 1 - Math.exp(-ageS / (cfg.foamGrowS * 0.45));
  // Foam spreads outward across the impact zone and thins naturally over time.
  out.radiusM = cfg.foamRadiusM * s * (0.24 + 0.76 * grow + 0.004 * ageS);
  const fadeIn = clamp(ageS / 0.45, 0, 1);
  const fadeOut = Math.pow(1 - ageS / life, 1.55);
  out.intensity = fadeIn * fadeOut;

  const ringT = ageS / cfg.shockRingLifeS;
  out.ringM = cfg.shockRingSpeedMps * Math.sqrt(s) * ageS;
  out.ringWidthM = 1.6 + 2.6 * s + ageS * 1.25;
  if (ringT >= 1) out.ringWidthM = 1;

  const rippleT = ageS / cfg.rippleLifeS;
  out.rippleM = cfg.rippleSpeedMps * Math.sqrt(s) * ageS;
  out.rippleAmp = rippleT < 1 ? (1 - rippleT) * (1 - rippleT) * Math.min(1.15, s) : 0;

  // Vertical water displacement: fast dome surge on impact, decaying smoothly as the swell radiates.
  const dispLife = cfg.rippleLifeS * 0.9 * Math.sqrt(s);
  if (ageS < dispLife) {
    const attack = clamp(ageS / 0.14, 0, 1);
    const decay = Math.exp(-ageS / (2.2 * Math.sqrt(s)));
    out.displaceM = cfg.surfaceDisplaceM * Math.min(1.5, Math.sqrt(s)) * attack * decay;
  } else {
    out.displaceM = 0;
  }
  return out;
}

/** Shock ring strength: a bright band that fades as it expands. */
export function shockRingStrength(ageS: number, cfg: NavalFxConfig = NAVAL_FX_CONFIG): number {
  const t = ageS / cfg.shockRingLifeS;
  return t >= 1 || t < 0 ? 0 : (1 - t) * (1 - t);
}
