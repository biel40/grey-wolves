import {
  ARTILLERY_CLASS_PROFILES,
  resolveArtilleryRecoilM,
  type ArtilleryRecoilProfile,
} from '../../core/navalArtilleryProfiles.ts';
import { clamp } from '../../simulation/math.ts';

/**
 * Naval gunfire presentation tuning (pure; no Babylon). Cosmetic only: gameplay timing,
 * dispersion and damage live in `DEFAULT_NAVAL_ARTILLERY_CONFIG`.
 *
 * Class-specific flash, smoke, lighting, recoil and audio banks live in
 * `ARTILLERY_CLASS_PROFILES` (`src/core/navalArtilleryProfiles.ts`).
 */
export const ARTILLERY_FX_CONFIG = Object.freeze({
  /** Default destroyer 4.7-in barrel recoil travel, kick, hydraulic arrest and run-out, m / s. */
  recoilM: ARTILLERY_CLASS_PROFILES.gClassDestroyer.recoil.recoilM,
  recoilKickS: ARTILLERY_CLASS_PROFILES.gClassDestroyer.recoil.recoilKickS,
  recoilDampS: ARTILLERY_CLASS_PROFILES.gClassDestroyer.recoil.recoilDampS,
  recoilReturnS: ARTILLERY_CLASS_PROFILES.gClassDestroyer.recoil.recoilReturnS,
  /** Default muzzle flash duration (80–150 ms range) and base geometry dimensions, m. */
  flashLifeS: ARTILLERY_CLASS_PROFILES.gClassDestroyer.flash.durationS,
  flashLengthM: ARTILLERY_CLASS_PROFILES.gClassDestroyer.flash.lengthM,
  flashWidthM: ARTILLERY_CLASS_PROFILES.gClassDestroyer.flash.widthM,
  flashCoreM: ARTILLERY_CLASS_PROFILES.gClassDestroyer.flash.coreSizeM,
  flashCollarM: ARTILLERY_CLASS_PROFILES.gClassDestroyer.flash.collarSizeM,
  /** Prewarmed dynamic flash light defaults (night/day scaling lives in per-class profiles). */
  lightIntensity: ARTILLERY_CLASS_PROFILES.gClassDestroyer.light.intensityNight,
  lightRangeM: ARTILLERY_CLASS_PROFILES.gClassDestroyer.light.rangeM,
  /** Smoke puffs per shot at full quality; life range, s; start/end size, m. */
  smokePerShot: ARTILLERY_CLASS_PROFILES.gClassDestroyer.smoke.count,
  smokeLifeS: ARTILLERY_CLASS_PROFILES.gClassDestroyer.smoke.lifeS,
  smokeSizeM: [
    ARTILLERY_CLASS_PROFILES.gClassDestroyer.smoke.startSizeM,
    ARTILLERY_CLASS_PROFILES.gClassDestroyer.smoke.endSizeM,
  ] as readonly [number, number],
  /** Shell streak (glowing driving band and wake); visibility by day vs night. */
  tracerLengthM: 7.5,
  tracerWidthM: 0.55,
  tracerDayVisibility: 0.48,
  tracerNightVisibility: 1,
  /**
   * The player's own shell as the gunner follows it: a small dark body by day, a dull ember by
   * night. It keeps a minimum apparent size so it can be tracked, and leaves a thin pale wake.
   */
  ownShell: Object.freeze({
    pool: 48,
    /** Extra height of the water column of an 8.8 cm shot, so its fall can be spotted afar. */
    columnScale: 1.3,
    sizeM: 0.4,
    /** Smallest apparent size, as a fraction of the distance at 1x magnification. */
    minAngularSize: 0.0052,
    dayColor: [0.09, 0.09, 0.09] as const,
    nightColor: [0.8, 0.52, 0.28] as const,
    dayAlpha: 0.9,
    nightAlpha: 0.75,
    wakeCapacity: 260,
    wakeSpacingM: 11,
    wakeMaxPerFrame: 6,
    wakeLifeS: [0.7, 1.15] as readonly [number, number],
    wakeAlpha: 0.2,
  }),
  /** Flak rounds: every one is a glowing tracer that stays readable from right behind the gun. */
  flakTracer: Object.freeze({
    caliberMm: 20,
    sizeM: 0.09,
    minAngularSize: 0.0075,
    dayColor: [1, 0.42, 0.08] as const,
    nightColor: [1, 0.76, 0.36] as const,
    alpha: 1,
    streakWidth: 0.3,
    streakLength: 1.3,
    splashScale: 0.2,
  }),
  /**
   * Smoke puffs that live less than this come from light guns: they are drawn at a fraction of
   * the size and opacity, and thin out much closer to the gunner's eye.
   */
  lightSmoke: Object.freeze({
    maxLifeS: 1.5,
    scale: 0.13,
    alpha: 0.4,
    clearM: [1.6, 4] as readonly [number, number],
  }),
  /**
   * Gun smoke this close to the gunner's eye thins out (clear at the first distance, full at the
   * second, m): a puff on the lens would hide the fall of every shot.
   */
  gunnerSmokeClearM: [10, 60] as readonly [number, number],
  /** Water column per shell splash: particle count, vertical launch speed range (m/s) & organic size variation. */
  columnParticles: 78,
  columnSpeedMps: [10, 21] as readonly [number, number],
  columnSpreadMps: 2.4,
  columnScaleRange: [0.76, 1.38] as readonly [number, number],
  /** Hull hit on the submarine: sparks, smoke puffs and explosion scale. */
  hitSparks: 64,
  hitSmoke: 26,
  /** Camera shake at the listener from a hull hit / nearby shell, falls off with distance. */
  hitShock: 0.72,
  nearShock: 0.3,
  shockFalloffM: 85,
  /** Pool budgets (pre-allocated once at scene creation). */
  maxFlashes: 10,
  maxLights: 2,
  maxTracers: 64,
  maxSounds: 32,
  smokeCapacity: 600,
  hotGasCapacity: 180,
  sparkCapacity: 320,
});

export type ArtilleryFxConfig = typeof ARTILLERY_FX_CONFIG;

export interface RecoilProfile {
  readonly recoilM: number;
  readonly recoilKickS: number;
  readonly recoilDampS?: number;
  readonly recoilReturnS: number;
}

/** 8.8 cm SK C/35 hydraulic recoil stroke (~42 cm kick + cushioned arrest + smooth run-out). */
export const DECK_GUN_RECOIL_PROFILE: RecoilProfile = ARTILLERY_CLASS_PROFILES.uboatDeckGun.recoil;

/** Barrel recoil offset (m, positive = back into the mount) `ageS` after a shot. */
export function recoilOffsetM(ageS: number, cfg: RecoilProfile = ARTILLERY_FX_CONFIG): number {
  const full: ArtilleryRecoilProfile = {
    recoilM: cfg.recoilM,
    recoilKickS: cfg.recoilKickS,
    recoilDampS: cfg.recoilDampS ?? 0,
    recoilReturnS: cfg.recoilReturnS,
  };
  return resolveArtilleryRecoilM(ageS, full);
}

/** Muzzle flash brightness in [0, 1] `ageS` after a shot (instant peak, brisk organic decay). */
export function muzzleFlashEnvelope(
  ageS: number,
  cfg: Pick<ArtilleryFxConfig, 'flashLifeS'> = ARTILLERY_FX_CONFIG,
): number {
  if (!(ageS >= 0) || ageS >= cfg.flashLifeS) return 0;
  const t = ageS / cfg.flashLifeS;
  return (1 - t) * (1 - t);
}

/** Incandescent muzzle-throat core envelope: blinding peak at t=0, collapses in ~48% of flash life. */
export function muzzleCoreEnvelope(ageS: number, durationS: number): number {
  if (!(ageS >= 0) || !(durationS > 0)) return 0;
  const t = ageS / (durationS * 0.52);
  if (t >= 1) return 0;
  return Math.pow(1 - t, 1.85);
}

/** Irregular directional flame plume envelope: explosive emergence, crisp organic collapse. */
export function muzzlePlumeEnvelope(ageS: number, durationS: number): number {
  if (!(ageS >= 0) || !(durationS > 0) || ageS >= durationS) return 0;
  const t = ageS / durationS;
  const rise = clamp(t / 0.12, 0, 1);
  const decay = Math.pow(1 - t, 1.45);
  return rise * decay;
}

/** Perpendicular lateral blast collar envelope: ultra-brief muzzle shock expansion (~58% of life). */
export function muzzleCollarEnvelope(ageS: number, durationS: number): number {
  if (!(ageS >= 0) || !(durationS > 0)) return 0;
  const t = ageS / (durationS * 0.58);
  if (t >= 1) return 0;
  return Math.pow(1 - t, 1.65);
}

/** Dynamic PointLight / ocean reflection envelope: bright instantaneous spike + crisp warm tail. */
export function muzzleLightEnvelope(ageS: number, durationS: number): number {
  const lightLifeS = durationS * 1.18;
  if (!(ageS >= 0) || !(lightLifeS > 0) || ageS >= lightLifeS) return 0;
  const t = ageS / lightLifeS;
  return Math.pow(1 - t, 2.25);
}
