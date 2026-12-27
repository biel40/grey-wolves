import { clamp } from '../simulation/math.ts';
import type { InterpolatedPose, MutableVec3 } from './coordinates.ts';
import { BRIDGE_TOP_Y, KEEL_Y, PROPELLERS, smoothstep } from './uboat/typeVIIC.ts';

/**
 * Visual response of the hull and the water to the simulated dive (pure, no Babylon).
 * Every effect is driven by the authoritative simulation pose (depth, vertical speed,
 * ballast rate) and by the local wave height, never by animation timers.
 *
 * "Submergence" below is the depth of the design waterline (model y = 0) under mean sea
 * level: 0 when surfaced at trim, keel depth minus draught otherwise.
 */
export interface DiveVisualConfig {
  /** e-folding depth of wave-induced heave/attitude (dominant swell wavelength / 2π), m. */
  readonly waveDecayDepthM: number;
  /** Wave coupling below which wave sampling is skipped. */
  readonly waveCouplingCutoff: number;
  /** Limits of the wave-induced attitude (calm surface roll target ±1-3°). */
  readonly maxWavePitchDeg: number;
  readonly maxWaveRollDeg: number;
  /** Arm used to read the cross slope; wider than the beam to low-pass short chop. */
  readonly waveRollArmM: number;
  readonly waveHeaveResponsePerS: number;
  readonly waveAttitudeResponsePerS: number;

  /** Submergence over which the surface wake and bow foam die out. */
  readonly wakeFadeStartM: number;
  readonly wakeFadeEndM: number;

  /** Particle emission at full intensity on the `high` profile, particles per second. */
  readonly foamRatePerS: number;
  readonly bubbleRatePerS: number;
  readonly sprayRatePerS: number;
  readonly runoffRatePerS: number;
  /** Ballast rate (1/s) that reads as full venting / blowing. */
  readonly fullVentRatePerS: number;
  /** Vertical speed (m/s) and forward speed (m/s) that read as full hull turbulence. */
  readonly fullTurbulenceVerticalMps: number;
  readonly fullTurbulenceSpeedMps: number;
  /** Casing water: fills while the deck is awash, drains (1/s) once it is clear. */
  readonly casingFillPerS: number;
  readonly casingDrainPerS: number;
  /**
   * Screw cavitation: onset shaft rpm with the screws at the surface; deeper water raises it
   * with the square root of the absolute pressure. Full bubbling at cavitationFullFactor x onset.
   */
  readonly cavitationOnsetRpm: number;
  readonly cavitationFullFactor: number;
  /** Bow spray: emission at full level, plunge speed of the stem into the sea (onset / full,
   * m/s) and how far above the local surface the stem waterline may be for the sea to reach it. */
  readonly bowSprayRatePerS: number;
  readonly sprayPlungeOnsetMps: number;
  readonly sprayPlungeFullMps: number;
  readonly sprayFreeboardM: number;

  /** Camera band around the local surface over which air/underwater atmosphere blends, m. */
  readonly waterlineBlendM: number;
  /** e-folding camera depth for underwater light, m, and the darkest light factor. */
  readonly underwaterLightDepthM: number;
  readonly minUnderwaterLight: number;
  /** Extra underwater fog density per metre of camera depth (capped to keep boat readable). */
  readonly underwaterFogPerM: number;
  /** Maximum extra underwater fog density added at abyssal depths. */
  readonly maxExtraUnderwaterFog: number;
  /** Depth (m) at which colour saturation and sunlight reach deep-abyss minimum. */
  readonly abyssalDepthM: number;
}

export const DEFAULT_DIVE_VISUAL_CONFIG: DiveVisualConfig = Object.freeze({
  waveDecayDepthM: 14,
  waveCouplingCutoff: 0.01,
  maxWavePitchDeg: 2,
  maxWaveRollDeg: 3,
  waveRollArmM: 6,
  waveHeaveResponsePerS: 2.8,
  waveAttitudeResponsePerS: 2.2,

  wakeFadeStartM: 0.4,
  wakeFadeEndM: 5.5,

  foamRatePerS: 260,
  bubbleRatePerS: 220,
  sprayRatePerS: 180,
  runoffRatePerS: 240,
  fullVentRatePerS: 0.04,
  fullTurbulenceVerticalMps: 0.45,
  fullTurbulenceSpeedMps: 8,
  casingFillPerS: 0.5,
  casingDrainPerS: 0.09,
  cavitationOnsetRpm: 190,
  cavitationFullFactor: 1.4,
  bowSprayRatePerS: 160,
  sprayPlungeOnsetMps: 0.55,
  sprayPlungeFullMps: 1.6,
  sprayFreeboardM: 1.2,

  waterlineBlendM: 0.35,
  underwaterLightDepthM: 75,
  minUnderwaterLight: 0.14,
  underwaterFogPerM: 0.000045,
  maxExtraUnderwaterFog: 0.011,
  abyssalDepthM: 220,
});

/** Model heights above the design waterline (m) used to describe what crosses the surface. */
const DECK_EDGE_Y = 1.0;
const DECK_TOP_Y = 1.6;
const DRAUGHT_M = -KEEL_Y;

/** Depth of the design waterline below the surface for a simulated keel depth. */
export function hullSubmergenceM(keelDepthM: number): number {
  return keelDepthM - DRAUGHT_M;
}

/** Share of the surface wave motion felt by the hull: 1 surfaced, decaying with depth. */
export function waveCoupling(submergenceM: number, cfg = DEFAULT_DIVE_VISUAL_CONFIG): number {
  if (submergenceM <= 0) return 1;
  const k = Math.exp(-submergenceM / cfg.waveDecayDepthM);
  return k < cfg.waveCouplingCutoff ? 0 : k;
}

/** Surface wake / bow foam strength: fades out as casing and tower go under. */
export function wakeFactor(submergenceM: number, cfg = DEFAULT_DIVE_VISUAL_CONFIG): number {
  return 1 - smoothstep(cfg.wakeFadeStartM, cfg.wakeFadeEndM, submergenceM);
}

/**
 * How much hull is crossing the waterline: strongest while the casing deck is awash,
 * weaker while only the tower cuts the surface, zero once the bridge is under.
 */
export function waterlineCrossing(submergenceM: number): number {
  const casing =
    smoothstep(DECK_EDGE_Y - 0.9, DECK_EDGE_Y, submergenceM) *
    (1 - smoothstep(DECK_TOP_Y + 0.4, DECK_TOP_Y + 1.6, submergenceM));
  const tower =
    smoothstep(DECK_TOP_Y, DECK_TOP_Y + 1, submergenceM) *
    (1 - smoothstep(BRIDGE_TOP_Y - 0.4, BRIDGE_TOP_Y + 0.6, submergenceM));
  return Math.max(casing, tower * 0.45);
}

/** Effect intensities in [0, 1] for one frame. */
export interface DiveEffectLevels {
  /** Foam and turbulence where the hull cuts the surface. */
  foam: number;
  /** Air bubbles rising from the hull (venting while going under, spilled blow air). */
  bubbles: number;
  /** Air/spray plumes from the casing vents as the tanks flood near the surface. */
  spray: number;
  /** Water streaming off the casing and tower once they clear the surface. */
  runoff: number;
  /** Cavitation bubbles at the screw tips (high rpm, shallow water). */
  cavitation: number;
  /** Spray thrown up where the stem slams into a sea. */
  bowSpray: number;
}

export function createDiveEffectLevels(): DiveEffectLevels {
  return { foam: 0, bubbles: 0, spray: 0, runoff: 0, cavitation: 0, bowSpray: 0 };
}

/** Advances the water held in the free-flooding casing, in [0, 1]. */
export function stepCasingWater(
  level: number,
  submergenceM: number,
  dtS: number,
  cfg = DEFAULT_DIVE_VISUAL_CONFIG,
): number {
  if (dtS <= 0) return level;
  const awash = smoothstep(DECK_EDGE_Y, DECK_TOP_Y + 0.3, submergenceM);
  if (awash > 0) return Math.min(1, level + awash * cfg.casingFillPerS * dtS);
  return level * Math.exp(-cfg.casingDrainPerS * dtS);
}

/** Computes effect intensities from the simulated pose (allocation-free). */
export function computeDiveEffectLevels(
  pose: InterpolatedPose,
  casingWater: number,
  out: DiveEffectLevels,
  cfg = DEFAULT_DIVE_VISUAL_CONFIG,
): DiveEffectLevels {
  const h = hullSubmergenceM(pose.depthM);
  const venting = clamp(pose.ballastRatePerS / cfg.fullVentRatePerS, 0, 1);
  const blowing = clamp(-pose.ballastRatePerS / cfg.fullVentRatePerS, 0, 1);
  const vertical = clamp(Math.abs(pose.verticalSpeedMps) / cfg.fullTurbulenceVerticalMps, 0, 1);
  const forward = clamp(Math.abs(pose.speedMps) / cfg.fullTurbulenceSpeedMps, 0, 1);
  const crossing = waterlineCrossing(h);

  out.foam =
    crossing * clamp(vertical * 0.8 + venting * 0.6 + blowing * 0.4 + forward * 0.35, 0, 1);
  // Vents below water release air as bubbles; blown air spills from the flood ports.
  const ventsUnder = smoothstep(DECK_EDGE_Y - 0.2, DECK_TOP_Y + 0.6, h);
  const deep = smoothstep(0.5, 2.5, h);
  // No air source, no bubbles: depth changes alone never release any.
  out.bubbles = clamp(venting * ventsUnder + blowing * deep * 0.8, 0, 1);
  // Vent plumes only while the vent outlets are near or above the surface.
  out.spray = venting * (1 - smoothstep(DECK_EDGE_Y - 0.4, DECK_TOP_Y + 0.4, h));
  // Runoff: held casing water pours out once the deck is clear, faster while rising.
  const clear = 1 - smoothstep(DECK_EDGE_Y - 0.6, DECK_TOP_Y, h);
  const rising = clamp(-pose.verticalSpeedMps / cfg.fullTurbulenceVerticalMps, 0, 1);
  out.runoff = clamp(casingWater * clear * (0.45 + 0.55 * rising), 0, 1);
  // Residual trickles read as noise: below 1 % an effect is off.
  out.foam = quiet(out.foam);
  out.bubbles = quiet(out.bubbles);
  out.spray = quiet(out.spray);
  out.runoff = quiet(out.runoff);
  out.cavitation = quiet(cavitationLevel(pose.shaftRpm, h, cfg));
  return out;
}

const ATMOSPHERE_HEAD_M = 10.3;

/** Cavitation at the screws for the shaft rpm and design-waterline submergence (pure). */
export function cavitationLevel(
  shaftRpm: number,
  submergenceM: number,
  cfg = DEFAULT_DIVE_VISUAL_CONFIG,
): number {
  const screwDepthM = Math.max(0, submergenceM - PROPELLERS.y);
  const onset = cfg.cavitationOnsetRpm * Math.sqrt(1 + screwDepthM / ATMOSPHERE_HEAD_M);
  return smoothstep(onset, onset * cfg.cavitationFullFactor, Math.abs(shaftRpm));
}

/**
 * Bow spray from the stem slamming into a sea (pure): needs the stem plunging relative to the
 * water faster than the onset, with the sea up to the stem, and grows with way on.
 * @param freeboardM stem waterline height above the local surface (negative = buried).
 * @param plungeMps downward speed of the stem relative to the water surface.
 */
export function bowSprayLevel(
  freeboardM: number,
  plungeMps: number,
  speedMps: number,
  surfaceFactor: number,
  cfg = DEFAULT_DIVE_VISUAL_CONFIG,
): number {
  const slam = smoothstep(cfg.sprayPlungeOnsetMps, cfg.sprayPlungeFullMps, plungeMps);
  const reach = 1 - smoothstep(cfg.sprayFreeboardM * 0.25, cfg.sprayFreeboardM, freeboardM);
  const way = 0.4 + 0.6 * clamp(Math.abs(speedMps) / cfg.fullTurbulenceSpeedMps, 0, 1);
  return quiet(clamp(slam * reach * way * surfaceFactor, 0, 1));
}

const quiet = (level: number): number => (level < 0.01 ? 0 : level);

/** Atmosphere state for a camera at `cameraDepthM` below the local surface (negative = above). */
export interface UnderwaterBlend {
  /** 0 = air, 1 = water. */
  water: number;
  /** Light factor in [minUnderwaterLight, 1] applied underwater. */
  light: number;
  /** Normalized deep-water oppression/desaturation factor in [0, 1] (0 = shallow, 1 = abyss). */
  deep?: number;
}

export function computeUnderwaterBlend(
  cameraDepthM: number,
  out: UnderwaterBlend,
  cfg = DEFAULT_DIVE_VISUAL_CONFIG,
): UnderwaterBlend {
  out.water = smoothstep(-cfg.waterlineBlendM, cfg.waterlineBlendM, cameraDepthM);
  const depth = Math.max(0, cameraDepthM);
  out.light =
    cfg.minUnderwaterLight +
    (1 - cfg.minUnderwaterLight) * Math.exp(-depth / cfg.underwaterLightDepthM);
  out.deep = clamp(depth / cfg.abyssalDepthM, 0, 1);
  return out;
}

/** Signed screw load, with a tangential component from the outward-turning blades. */
export function screwWashVelocity(
  side: number,
  load: number,
  cos: number,
  sin: number,
  out: MutableVec3,
): void {
  const swirl = side * load * 0.62;
  out.x = sin * swirl;
  out.y = -cos * swirl;
  out.z = -load * 3.4;
}

export function softDisc(u: number, v: number): number {
  const falloff = Math.max(0, 1 - Math.hypot(u, v));
  return falloff * falloff * 1.6;
}
