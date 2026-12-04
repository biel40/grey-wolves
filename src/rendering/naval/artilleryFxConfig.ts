/**
 * Naval gunfire presentation tuning (pure; no Babylon). Cosmetic only: gameplay timing,
 * dispersion and damage live in `DEFAULT_NAVAL_ARTILLERY_CONFIG`.
 */
export const ARTILLERY_FX_CONFIG = Object.freeze({
  /** Barrel recoil travel, kick time and run-out (return) time. */
  recoilM: 0.55,
  recoilKickS: 0.06,
  recoilReturnS: 0.75,
  /** Muzzle flash: life, flame jet length/width and core billboard size, m. */
  flashLifeS: 0.18,
  flashLengthM: 8.4,
  flashWidthM: 3.1,
  flashCoreM: 4.6,
  /** Shared flash light (always enabled so lit materials never recompile mid-battle). */
  lightIntensity: 8.5,
  lightRangeM: 95,
  /** Smoke puffs per shot at full quality; life range, s; start/end size, m. */
  smokePerShot: 30,
  smokeLifeS: [4.5, 8.5] as readonly [number, number],
  smokeSizeM: [2.6, 11.5] as readonly [number, number],
  /** Shell streak (glowing driving band and wake); visibility by day vs night. */
  tracerLengthM: 7.5,
  tracerWidthM: 0.55,
  tracerDayVisibility: 0.48,
  tracerNightVisibility: 1,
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
  /** Pool sizes. */
  maxFlashes: 6,
  maxTracers: 32,
  maxSounds: 32,
});

export type ArtilleryFxConfig = typeof ARTILLERY_FX_CONFIG;

export interface RecoilProfile {
  readonly recoilM: number;
  readonly recoilKickS: number;
  readonly recoilReturnS: number;
}

/** 8.8 cm SK C/35 hydraulic recoil stroke (~42 cm kick + smooth run-out into battery). */
export const DECK_GUN_RECOIL_PROFILE: RecoilProfile = Object.freeze({
  recoilM: 0.42,
  recoilKickS: 0.055,
  recoilReturnS: 0.68,
});

/** Barrel recoil offset (m, positive = back into the mount) `ageS` after a shot. */
export function recoilOffsetM(ageS: number, cfg: RecoilProfile = ARTILLERY_FX_CONFIG): number {
  if (!(ageS >= 0)) return 0;
  if (ageS < cfg.recoilKickS) return (cfg.recoilM * ageS) / cfg.recoilKickS;
  const t = (ageS - cfg.recoilKickS) / cfg.recoilReturnS;
  if (t >= 1) return 0;
  // Hydraulic run-out: quick at first, easing home.
  return cfg.recoilM * (1 - t) * (1 - t);
}

/** Muzzle flash brightness in [0, 1] `ageS` after a shot (instant peak, fast decay). */
export function muzzleFlashEnvelope(
  ageS: number,
  cfg: ArtilleryFxConfig = ARTILLERY_FX_CONFIG,
): number {
  if (!(ageS >= 0) || ageS >= cfg.flashLifeS) return 0;
  const t = ageS / cfg.flashLifeS;
  return (1 - t) * (1 - t);
}
