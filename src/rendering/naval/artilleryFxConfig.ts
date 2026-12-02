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
  flashLifeS: 0.16,
  flashLengthM: 7.5,
  flashWidthM: 2.8,
  flashCoreM: 4.2,
  /** Shared flash light (always enabled so lit materials never recompile mid-battle). */
  lightIntensity: 7,
  lightRangeM: 80,
  /** Smoke puffs per shot at full quality; life range, s; start/end size, m. */
  smokePerShot: 26,
  smokeLifeS: [4.5, 8] as readonly [number, number],
  smokeSizeM: [2.6, 11] as readonly [number, number],
  /** Shell streak (glowing driving band and wake); visibility by day vs night. */
  tracerLengthM: 7,
  tracerWidthM: 0.5,
  tracerDayVisibility: 0.42,
  tracerNightVisibility: 1,
  /** Water column per shell splash: particle count, vertical launch speed range, m/s. */
  columnParticles: 70,
  columnSpeedMps: [10, 19] as readonly [number, number],
  columnSpreadMps: 2.2,
  /** Hull hit on the submarine: sparks, smoke puffs and splash size. */
  hitSparks: 46,
  hitSmoke: 18,
  /** Camera shake at the listener from a hull hit / nearby shell, falls off with distance. */
  hitShock: 0.55,
  nearShock: 0.22,
  shockFalloffM: 70,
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
