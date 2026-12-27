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
  maxFoamPatches: 14,
  /** Particle pool capacities (allocated once per scene; emission scales with quality). */
  capacity: Object.freeze({
    spray: 4000,
    mist: 1400,
    smoke: 1400,
    oilSmoke: 950,
    fire: 1900,
    embers: 640,
    bubbles: 1650,
    debris: 520,
    funnelSmoke: 900,
  }),
  /** Dynamic lighting & ocean reflection caps (strictly prewarmed; zero mid-battle recompiles). */
  maxDynamicLights: 2,
  maxOceanFireLights: 4,
  fireLightIntensity: 18,
  fireLightRangeM: 95,
  /** Height band above the local wave surface (m) over which fires quench smoothly into steam. */
  fireQuenchBandM: 2.2,
  /** Emission multiplier for burning ships behind the camera frustum (keeps trailing smoke continuous). */
  frustumBehindScale: 0.25,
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
  /** Particle counts per explosion at scale 1, high quality (water mass, vapor, soot & tight hot core). */
  sprayCount: 380,
  mistCount: 210,
  smokeCount: 165,
  fireCount: 165,
  emberCount: 72,
  bubbleCount: 380,
  /** Secondary splashes scheduled from falling water curtains and debris landing on the waves. */
  maxSplashes: 130,
  splashSprayCount: 16,
  /** Explosion foam, surface heave/displacement, shockwave ring and expanding ripple rings. */
  foamRadiusM: 56,
  foamGrowS: 3.5,
  foamLifeS: 68,
  shockRingSpeedMps: 26,
  shockRingLifeS: 4.2,
  rippleSpeedMps: 9.2,
  rippleLifeS: 13.5,
  /** Peak vertical ocean surface displacement of the initial blast dome/swell, metres. */
  surfaceDisplaceM: 4.6,
  /** Flash point-light peak intensity and range, metres. */
  flashIntensity: 52,
  flashRangeM: 340,
});

export type NavalFxConfig = typeof NAVAL_FX_CONFIG;

/** Four progressive destruction visual states driven by the simulation structural damage model. */
export const VISUAL_DESTRUCTION_TIERS = [
  'intact',
  'localized',
  'severe',
  'extensive',
  'catastrophic',
] as const;
export type VisualDestructionTier = (typeof VISUAL_DESTRUCTION_TIERS)[number];

/** Minimal simulation state slice used to classify a vessel's visual destruction tier. */
export interface VisualDestructionInput {
  readonly damageState: 'intact' | 'damaged' | 'heavilyDamaged' | 'sunk';
  readonly hullIntegrity?: number | undefined;
  readonly brokenJoint?: number | undefined;
  readonly openBreaches?: number | undefined;
  readonly maxFire?: number | undefined;
  readonly survivalState?: 'OPERATIONAL' | 'DAMAGED' | 'CRITICAL' | 'DOOMED' | 'SUNK' | undefined;
}

/**
 * Classifies a vessel into one of the four visual destruction stages (plus `intact`),
 * strictly mirroring the simulation damage model without inventing parallel HP logic.
 */
export function visualDestructionTierOf(input: VisualDestructionInput): VisualDestructionTier {
  if (input.brokenJoint !== undefined && input.brokenJoint >= 0) return 'catastrophic';
  const integrity = input.hullIntegrity ?? (input.damageState === 'intact' ? 1 : 0.65);
  const breaches = input.openBreaches ?? 0;
  const fire = input.maxFire ?? 0;
  if (
    input.damageState === 'heavilyDamaged' ||
    input.damageState === 'sunk' ||
    input.survivalState === 'DOOMED' ||
    input.survivalState === 'SUNK' ||
    integrity <= 0.44 ||
    (breaches >= 3 && fire >= 0.45)
  ) {
    return 'extensive';
  }
  if (input.survivalState === 'CRITICAL' || integrity <= 0.72 || breaches >= 2 || fire >= 0.5) {
    return 'severe';
  }
  if (input.damageState === 'damaged' || integrity < 0.98 || breaches >= 1 || fire > 0.05) {
    return 'localized';
  }
  return 'intact';
}

/** Input properties modulating a torpedo/blast detonation's visual layers. */
export interface ExplosionProfileInput {
  /** Detonation depth below sea level, m (negative = upper-hull strike above waterline). */
  readonly depthM: number;
  /** Target vessel design draught, m (detects magnetic under-keel detonations). */
  readonly draughtM?: number | undefined;
  /** Base explosion scale (vessel class + warhead power). */
  readonly scale: number;
  /** Damage gravity multiplier in [0.4, 1.8] (1 = nominal hit, > 1.25 = critical/catastrophic). */
  readonly severity?: number | undefined;
  /** Fuel-oil / volatile cargo vessel (heavier black smoke & intense fiery breach). */
  readonly oily: boolean;
  /** Submerged wreck detonation (suppresses air column in favour of deep boil & bubbles). */
  readonly deep?: boolean | undefined;
}

/** Derived layer multipliers so no two depths, ship sizes or damage severities look identical. */
export interface ResolvedExplosionProfile {
  readonly plumeHeightScale: number;
  readonly plumeRadiusScale: number;
  readonly vaporRingScale: number;
  readonly flashScale: number;
  readonly fireballScale: number;
  readonly smokeScale: number;
  readonly fragmentScale: number;
  readonly underwaterShockScale: number;
  readonly bubbleScale: number;
  readonly underKeel: boolean;
  readonly aboveWaterline: boolean;
}

/**
 * Computes physically motivated layer ratios for a naval detonation based on detonation depth,
 * hull draught, vessel scale and recorded damage severity. Pure and deterministic.
 */
export function resolveExplosionProfile(input: ExplosionProfileInput): ResolvedExplosionProfile {
  const s = clamp(input.scale, 0.2, 3);
  const sev = clamp(input.severity ?? 1, 0.4, 1.8);
  const draught = Math.max(2.0, input.draughtM ?? 5.5);
  const deep = Boolean(input.deep);
  const aboveWaterline = !deep && input.depthM < 0.25;
  const underKeel = !deep && input.depthM >= draught * 0.88;
  // Normalized submersion depth: 0 = surface/above, 0.5 = mid-hull waterline, 1+ = under-keel.
  const depthRatio = clamp(input.depthM / draught, 0, 1.4);

  if (deep) {
    return {
      plumeHeightScale: 0.24 * s,
      plumeRadiusScale: 1.55 * s,
      vaporRingScale: 0.35 * s,
      flashScale: 0.25 * s,
      fireballScale: 0.08 * s,
      smokeScale: 0.15 * s,
      fragmentScale: 0.25 * s,
      underwaterShockScale: 1.35 * s * Math.sqrt(sev),
      bubbleScale: 2.6 * s,
      underKeel: false,
      aboveWaterline: false,
    };
  }

  // Shallow/above-water hits vent huge violent flash, sparks, shards & dark soot;
  // deeper/under-keel hits displace far heavier water domes, tall columns & underwater shock shells.
  const waterFactor = aboveWaterline ? 0.34 : 0.78 + 0.52 * Math.min(1.15, depthRatio);
  const fireFactor = aboveWaterline
    ? 1.38
    : underKeel
      ? 0.52
      : clamp(1.18 - depthRatio * 0.56, 0.55, 1.25);
  const oilyFireBoost = input.oily ? 1.28 : 1;
  const oilySmokeBoost = input.oily ? 1.32 : 1;
  const sevSqrt = Math.sqrt(sev);

  return {
    plumeHeightScale: s * waterFactor * (0.86 + 0.22 * sevSqrt),
    plumeRadiusScale: s * (aboveWaterline ? 0.62 : 0.92 + 0.42 * depthRatio) * (0.9 + 0.14 * sev),
    vaporRingScale: s * (aboveWaterline ? 0.55 : 0.95 + 0.35 * depthRatio) * sevSqrt,
    flashScale: s * (aboveWaterline ? 1.35 : underKeel ? 0.78 : 1.05) * sevSqrt,
    fireballScale: s * fireFactor * oilyFireBoost * sevSqrt,
    smokeScale: s * (0.85 + 0.25 * sev) * oilySmokeBoost * (underKeel ? 0.8 : 1.05),
    fragmentScale: s * (aboveWaterline ? 1.45 : underKeel ? 0.72 : 1.05) * sev,
    underwaterShockScale: aboveWaterline ? 0 : s * (0.75 + 0.55 * depthRatio) * sevSqrt,
    bubbleScale: (aboveWaterline ? 0.25 : 0.85 + 0.75 * depthRatio) * s * sevSqrt,
    underKeel,
    aboveWaterline,
  };
}

/** Configurable artistic parameters governing depth-charge underwater blasts and water columns. */
export interface DepthChargePlumeConfig {
  /** Maximum column apex height for shallow detonations (~14–22 m), m. */
  readonly shallowApexM: number;
  /** Base column radius for shallow detonations, m. */
  readonly shallowRadiusM: number;
  /** Depth beyond which a full tall column transitions into a heavy surface boil dome, m. */
  readonly columnTransitionDepthM: number;
  /** Depth beyond which surface boils taper into subtle surface heave/foam ripples, m. */
  readonly surfaceBoilMaxDepthM: number;
  /** Depth beyond which no surface disturbance breaches at all, m. */
  readonly surfaceCutoffDepthM: number;
  /** Apparent upward hydro-shock / gas-bubble travel speed to the ocean surface, m/s. */
  readonly surfaceRiseSpeedMps: number;
  /** Minimum and maximum lateral branching water jets on shallow/medium plumes. */
  readonly minJets: number;
  readonly maxJets: number;
  /** Maximum surface ocean foam/ripple patch scale for shallow blasts. */
  readonly maxFoamScale: number;
  /** Underwater Fresnel shock shell base radius, m. */
  readonly shockShellRadiusM: number;
  /** Underwater brief localized cool flash intensity. */
  readonly underwaterFlashIntensity: number;
}

export const DEFAULT_DEPTH_CHARGE_PLUME_CONFIG: DepthChargePlumeConfig = Object.freeze({
  shallowApexM: 34,
  shallowRadiusM: 4.4,
  columnTransitionDepthM: 58,
  surfaceBoilMaxDepthM: 105,
  surfaceCutoffDepthM: 140,
  surfaceRiseSpeedMps: 36,
  minJets: 2,
  maxJets: 5,
  maxFoamScale: 0.96,
  shockShellRadiusM: 19.5,
  underwaterFlashIntensity: 19,
});

export interface DepthChargeExplosionProfile {
  /** Delay from underwater detonation until surface eruption/boil starts, s. */
  readonly surfaceDelayS: number;
  /** Main ascending water column apex height, m (0 when too deep for a vertical column). */
  readonly columnApexM: number;
  /** Main ascending water column base radius, m. */
  readonly columnRadiusM: number;
  /** Churning aerated surface boil dome height, m (0 beyond surface cutoff). */
  readonly domeApexM: number;
  /** Churning aerated surface boil dome radius, m. */
  readonly domeRadiusM: number;
  /** Number of irregular lateral branching water jets (0..maxJets). */
  readonly jetCount: number;
  /** Expanding radial surface shock-vapor skirt scale in [0, 1.3]. */
  readonly vaporSkirtScale: number;
  /** Translucent falling outer water curtain & mist scale in [0, 1.3]. */
  readonly curtainScale: number;
  /** Ocean shader circular wave/foam disturbance scale in [0, 1.3]. */
  readonly oceanFoamScale: number;
  /** Ballistic water droplet burst multiplier in [0, 1.4]. */
  readonly dropletScale: number;
  /** Fine wind-drifted spray mist / pulverization halo multiplier in [0, 1.3]. */
  readonly mistScale: number;
  /** Number of staggered secondary gravity-fall splashes around the base. */
  readonly secondarySplashCount: number;
  /** Underwater expanding gas cloud / cavitation / bubble scale in [0.6, 1.8]. */
  readonly underwaterGasScale: number;
  /** Underwater Fresnel pressure-wave distortion shell max radius, m. */
  readonly shockShellRadiusM: number;
  /** Brief localized underwater cool illumination intensity (0 fireballs). */
  readonly underwaterFlashIntensity: number;
  /** Seeded subtle column lean X/Z so no two depth charges share the same silhouette. */
  readonly coreLeanX: number;
  readonly coreLeanZ: number;
}

/**
 * Resolves depth-dependent, artistically varied underwater explosion & water-column parameters
 * for a depth-charge detonation. Shallow charges erupt into towering asymmetric multi-branch
 * columns; medium charges raise broader heavier domes/columns after a hydro delay; deep charges
 * create intense underwater gas/bubble/cavitation clouds with subdued delayed surface boils.
 */
export function resolveDepthChargeExplosionProfile(
  depthM: number,
  scale = 1,
  seed = 17,
  cfg: DepthChargePlumeConfig = DEFAULT_DEPTH_CHARGE_PLUME_CONFIG,
): DepthChargeExplosionProfile {
  const d = Math.max(4, Number.isFinite(depthM) ? depthM : 25);
  const s = clamp(Number.isFinite(scale) ? scale : 1, 0.4, 2.0);
  const sqrtS = Math.sqrt(s);

  // Deterministic pseudo-random variations per seed so consecutive blasts never look identical.
  const h1 = Math.abs(Math.sin(seed * 12.9898 + 4.1414) * 43758.5453) % 1;
  const h2 = Math.abs(Math.sin(seed * 78.233 + 1.713) * 28461.1234) % 1;
  const h3 = Math.abs(Math.sin(seed * 39.425 + 7.319) * 19384.7721) % 1;
  const heightVar = 0.86 + h1 * 0.28;
  const widthVar = 0.88 + h2 * 0.24;

  const surfaceDelayS = clamp(d / Math.max(10, cfg.surfaceRiseSpeedMps), 0.1, 4.2);

  // Smooth depth falloff factors (no abrupt cliffs):
  // - columnFactor: strong at 10..28 m, tapers smoothly to 0 by columnTransitionDepthM (~58 m).
  const colT = clamp(1 - (d - 14) / Math.max(10, cfg.columnTransitionDepthM - 14), 0, 1);
  const columnFactor = colT * colT * (3 - 2 * colT);

  // - boilFactor: persists deeper as a broad foaming surface boil / heave up to surfaceBoilMaxDepthM.
  const boilT = clamp(1 - (d - 16) / Math.max(15, cfg.surfaceBoilMaxDepthM - 16), 0, 1);
  const boilFactor = boilT * boilT * (3 - 2 * boilT);

  // - surfaceRippleFactor: faint circular wave/foam disturbance visible up to surfaceCutoffDepthM.
  const ripT = clamp(1 - (d - 18) / Math.max(15, cfg.surfaceCutoffDepthM - 18), 0, 1);
  const surfaceRippleFactor = ripT * ripT * (3 - 2 * ripT);

  const columnApexM = columnFactor > 0.04 ? cfg.shallowApexM * columnFactor * sqrtS * heightVar : 0;
  const columnRadiusM =
    columnFactor > 0.04
      ? cfg.shallowRadiusM * (0.85 + 0.52 * (1 - columnFactor)) * sqrtS * widthVar
      : 0;

  const domeApexM = boilFactor > 0.03 ? (5.5 + 8.5 * boilFactor) * sqrtS * (0.9 + h2 * 0.2) : 0;
  const domeRadiusM =
    boilFactor > 0.03 ? (5.2 + 4.8 * (1 - columnFactor * 0.5)) * sqrtS * widthVar : 0;

  const rawJets =
    columnFactor > 0.14
      ? Math.round(cfg.minJets + (cfg.maxJets - cfg.minJets) * columnFactor * (0.65 + 0.35 * h3))
      : boilFactor > 0.35
        ? 1
        : 0;
  const jetCount = clamp(rawJets, 0, cfg.maxJets);

  const vaporSkirtScale = columnFactor > 0.2 ? clamp(columnFactor * 1.08 * sqrtS, 0, 1.3) : 0;
  const curtainScale = columnFactor > 0.08 ? clamp(columnFactor * 1.15 * sqrtS, 0, 1.3) : 0;
  const oceanFoamScale =
    surfaceRippleFactor > 0.03
      ? clamp(
          cfg.maxFoamScale *
            (0.28 + 0.72 * Math.max(boilFactor, surfaceRippleFactor * 0.7)) *
            sqrtS,
          0,
          1.3,
        )
      : 0;
  const dropletScale = boilFactor > 0.08 ? clamp((0.25 + 0.95 * columnFactor) * s, 0, 1.45) : 0;
  const mistScale = columnFactor > 0.1 ? clamp(columnFactor * 1.05 * sqrtS, 0, 1.3) : 0;
  const secondarySplashCount = columnFactor > 0.35 ? 4 : boilFactor > 0.25 ? 2 : 0;

  // Deeper hydrostatic pressure compresses the initial flash slightly while intensifying dark cavitation & rising bubbles.
  const depthFactor = clamp((d - 12) / 90, 0, 1);
  const underwaterGasScale = clamp((0.88 + 0.42 * depthFactor) * s, 0.55, 1.85);
  const shockShellRadiusM = cfg.shockShellRadiusM * (1 - 0.18 * depthFactor) * sqrtS;
  const underwaterFlashIntensity = cfg.underwaterFlashIntensity * (1 - 0.28 * depthFactor) * s;

  const leanAngle = h3 * Math.PI * 2;
  const leanMag = 0.05 + h1 * 0.07;

  return {
    surfaceDelayS,
    columnApexM,
    columnRadiusM,
    domeApexM,
    domeRadiusM,
    jetCount,
    vaporSkirtScale,
    curtainScale,
    oceanFoamScale,
    dropletScale,
    mistScale,
    secondarySplashCount,
    underwaterGasScale,
    shockShellRadiusM,
    underwaterFlashIntensity,
    coreLeanX: Math.cos(leanAngle) * leanMag,
    coreLeanZ: Math.sin(leanAngle) * leanMag,
  };
}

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

/**
 * Particle emission multiplier for an effect `distanceM` from the camera.
 * `opticMagnification` (> 1 in periscope / binoculars) preserves angular detail at combat range.
 */
export function navalLodScale(
  distanceM: number,
  lodDistanceScale = 1,
  cfg: Readonly<Record<'lodNearM' | 'lodFarM' | 'lodMinScale', number>> = NAVAL_FX_CONFIG,
  opticMagnification = 1,
): number {
  const effectiveDist = distanceM / Math.max(1, opticMagnification);
  const near = cfg.lodNearM * lodDistanceScale;
  const far = cfg.lodFarM * lodDistanceScale;
  const t = clamp((effectiveDist - near) / Math.max(1, far - near), 0, 1);
  return 1 - (1 - cfg.lodMinScale) * t;
}

/**
 * Brief explosion flash envelope in [0, 1]: instantaneous blinding detonation spike followed
 * by a rapid incandescent drop and brief warm breach afterglow (no slow arcade fade).
 */
export function flashEnvelope(ageS: number, cfg: NavalFxConfig = NAVAL_FX_CONFIG): number {
  if (ageS < 0 || ageS > cfg.flashS * 3) return 0;
  const attack = clamp(ageS / 0.018, 0, 1);
  const coreSpike = Math.exp(-ageS / (cfg.flashS * 0.16));
  const afterglow = Math.exp(-ageS / (cfg.flashS * 0.44)) * 0.34;
  return clamp(attack * (coreSpike * 0.82 + afterglow), 0, 1);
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
