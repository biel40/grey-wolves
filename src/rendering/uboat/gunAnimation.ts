import { smoothstep } from './typeVIIC.ts';

/** Travel of the moving gun parts (m, rad) and case ejection timing. Cosmetic only. */
export const GUN_ANIMATION = Object.freeze({
  breechTravelM: 0.21,
  deckCaseEjectS: 0.5,
  boltTravelM: 0.17,
  magazineSideM: 0.24,
  magazineDropM: 0.8,
  magazineTiltRad: 0.5,
});

/**
 * Breech opening in [0, 1]. It opens as the barrel runs out, `ageS` after the shot, and closes on
 * the fresh round late in the reload.
 */
export function deckGunBreechOpen(ageS: number, reloadProgress: number): number {
  if (!Number.isFinite(ageS)) return 0;
  return smoothstep(0.35, 0.5, ageS) * (1 - smoothstep(0.86, 0.95, reloadProgress));
}

/** Magazine displacement in [0, 1]: the empty one drops away and a full one is seated. */
export function flakMagazineOut(changeProgress: number): number {
  return smoothstep(0.06, 0.3, changeProgress) - smoothstep(0.52, 0.8, changeProgress);
}

/** Cocking stroke in [0, 1] that chambers the first round of a fresh magazine. */
export function flakBoltTravel(changeProgress: number): number {
  return smoothstep(0.82, 0.91, changeProgress) - smoothstep(0.93, 0.98, changeProgress);
}
