import type { Side } from './typeVIIC.ts';

/**
 * Propeller presentation from the simulated shaft revolutions (never from the boat's speed).
 *
 * Spin sense follows the blade geometry (`propeller()` in `fittingsGeometry.ts`): the starboard
 * screw is right-handed and the port screw left-handed, both outward turning. Seen from astern
 * the starboard screw turns clockwise when going ahead, so its top blade moves to +X; in
 * Babylon a positive `rotation.z` moves +Y toward -X, hence a negative rate.
 *
 * A three-bladed screw looks identical every 120°. Once a frame advances the blades by a large
 * share of that spacing the eye loses the direction (wagon-wheel effect): the displayed step is
 * capped below that limit, so the screw never seems to stop or run backwards, and a localized
 * blur disc fades in over the last part of the range.
 */
export interface PropellerVisualConfig {
  readonly blades: number;
  /** Largest displayed step per frame, as a fraction of the blade spacing (< 0.5). */
  readonly maxStepFraction: number;
  /** Per-frame step (fraction of spacing) where the blur disc starts / is fully shown. */
  readonly blurStartFraction: number;
  readonly blurFullFraction: number;
  /** Blade-passing frequency where the blur starts / is full whatever the frame rate, Hz. */
  readonly blurStartBladeHz: number;
  readonly blurFullBladeHz: number;
  /** Blur disc opacity at full blur. */
  readonly blurOpacity: number;
}

export const DEFAULT_PROPELLER_VISUAL: PropellerVisualConfig = Object.freeze({
  blades: 3,
  maxStepFraction: 0.4,
  blurStartFraction: 0.18,
  blurFullFraction: 0.38,
  blurStartBladeHz: 8,
  blurFullBladeHz: 20,
  blurOpacity: 0.32,
});

/** Sign of `rotation.z` rate that turns a screw for ahead thrust. */
export function propellerAheadSpin(side: Side): 1 | -1 {
  return side === 'starboard' ? -1 : 1;
}

const TWO_PI = Math.PI * 2;
const RPM_TO_RAD_PER_S = TWO_PI / 60;

/** Real angular step of the shafts this frame as a share of the blade spacing (unsigned). */
export function bladeStepFraction(rpm: number, dtS: number, cfg: PropellerVisualConfig): number {
  return (Math.abs(rpm) * RPM_TO_RAD_PER_S * dtS * cfg.blades) / TWO_PI;
}

/**
 * Advances the displayed shaft angle (positive = ahead sense) by one frame. The step keeps the
 * sign of the revolutions and is capped below the blade-pass aliasing limit.
 */
export function advancePropellerAngle(
  angleRad: number,
  rpm: number,
  dtS: number,
  cfg: PropellerVisualConfig,
): number {
  if (!(dtS > 0) || rpm === 0) return angleRad;
  const cap = (cfg.maxStepFraction * TWO_PI) / cfg.blades;
  const step = Math.min(Math.abs(rpm) * RPM_TO_RAD_PER_S * dtS, cap);
  return (angleRad + Math.sign(rpm) * step) % TWO_PI;
}

const ramp = (value: number, start: number, full: number): number => {
  const t = (value - start) / (full - start);
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
};

/**
 * Blur disc opacity, in [0, blurOpacity]: driven by the blade-passing frequency (fast screws
 * read as a blur at any frame rate) and by the per-frame step (low frame rates need it sooner).
 */
export function propellerBlurOpacity(rpm: number, dtS: number, cfg: PropellerVisualConfig): number {
  const bladeHz = (Math.abs(rpm) / 60) * cfg.blades;
  const byFrequency = ramp(bladeHz, cfg.blurStartBladeHz, cfg.blurFullBladeHz);
  const byFrame =
    dtS > 0
      ? ramp(bladeStepFraction(rpm, dtS, cfg), cfg.blurStartFraction, cfg.blurFullFraction)
      : 0;
  return Math.max(byFrequency, byFrame) * cfg.blurOpacity;
}
