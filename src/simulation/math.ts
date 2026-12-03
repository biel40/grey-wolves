/** Small, allocation-free numeric helpers shared by the simulation. Pure functions only. */

export const DEG_TO_RAD = Math.PI / 180;
export const RAD_TO_DEG = 180 / Math.PI;
export const MPS_PER_KNOT = 1852 / 3600;
export const WATTS_PER_HP = 745.7;

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** Normalizes any finite heading to the half-open range [0, 360). */
export function normalizeHeadingDeg(headingDeg: number): number {
  const wrapped = headingDeg % 360;
  const positive = wrapped < 0 ? wrapped + 360 : wrapped;
  // `-0 % 360` and values like 359.9999999999 + epsilon can land exactly on 360.
  return positive >= 360 || Object.is(positive, -0) ? 0 : positive;
}

/**
 * Signed shortest rotation from `fromDeg` to `toDeg`, in degrees, in the range (-180, 180].
 * Positive means turning to starboard (clockwise, increasing heading).
 */
export function shortestHeadingDeltaDeg(fromDeg: number, toDeg: number): number {
  let delta = (toDeg - fromDeg) % 360;
  if (delta <= -180) delta += 360;
  else if (delta > 180) delta -= 360;
  return delta;
}

/** Moves `current` toward `target` by at most `maxDelta` (>= 0) without overshooting. */
export function moveToward(current: number, target: number, maxDelta: number): number {
  const delta = target - current;
  if (Math.abs(delta) <= maxDelta) return target;
  return current + Math.sign(delta) * maxDelta;
}

/**
 * Rate for a smooth "proportional with limits" approach: fast when far from the
 * target, easing near it, but never slower than `minRate` so the target is reached
 * in finite time. Returns a signed rate in units per second.
 */
export function easedRate(
  error: number,
  gainPerS: number,
  minRate: number,
  maxRate: number,
): number {
  if (error === 0) return 0;
  const magnitude = clamp(Math.abs(error) * gainPerS, minRate, maxRate);
  return Math.sign(error) * magnitude;
}
