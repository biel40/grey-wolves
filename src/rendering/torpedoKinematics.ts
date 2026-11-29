/**
 * Pure, deterministic, allocation-free torpedo emergence kinematics, propeller
 * spin-up curves, and torpedo-type wake profiles (no Babylon/DOM dependencies).
 */

import { clamp, shortestHeadingDeltaDeg } from '../simulation/math.ts';
import type { TorpedoType } from '../simulation/types.ts';
import { smoothstep } from './uboat/typeVIIC.ts';

/** Mutable scratch output for allocation-free per-frame torpedo pose computation. */
export interface TorpedoEmergencePose {
  x: number;
  y: number;
  z: number;
  pitchRad: number;
  headingRad: number;
  radialScale: number;
  /** Signed distance of the torpedo centre ahead of the muzzle face along the bore axis (m). */
  alongMuzzleM: number;
  /** True once the torpedo tail has cleared the muzzle rim and the starting lever has tripped. */
  tailCleared: boolean;
  /** Normalized propeller spin-up factor in [0, 1]. */
  spinFactor: number;
  /** Normalized wake / cavitation intensity in [0, 1]. */
  wakeStrength: number;
}

export interface TorpedoEmergenceParams {
  readonly emergenceDurationS: number;
  readonly recessOffsetM: number;
  /** Torpedo half-length from centre to tail propeller tip (m). */
  readonly tailHalfLengthM: number;
}

export const DEFAULT_TORPEDO_TAIL_HALF_LENGTH_M = 3.7;

/** C2-continuous quintic smoothstep on [0, 1]. */
export function smootherstep01(t: number): number {
  const u = clamp(t, 0, 1);
  return u * u * u * (u * (u * 6 - 15) + 10);
}

/** Bore-matched initial radial scale so seated & emerging warheads never clip tight bow bores. */
export function tubeBoreRadialScale(tubeNum: 1 | 2 | 3 | 4 | 5): number {
  if (tubeNum === 3 || tubeNum === 4) return 0.71;
  if (tubeNum === 5) return 0.92;
  return 0.89;
}

/**
 * Computes the continuous visual pose of a torpedo during and after pneumatic tube emergence.
 *
 * Guarantees:
 * - At `ageS = 0`: torpedo sits strictly on the tube bore axis at `-recessOffsetM`
 *   (exact match to the seated loaded warhead nose — zero pop or double-mesh glitch).
 * - While inside the bore (`alongMuzzleM < tailHalfLengthM`): laterally and vertically locked
 *   to the submarine's moving muzzle rail so hull heave/pitch/turn never causes bore clipping.
 * - Heavy mechanical breakaway acceleration through the muzzle, then C1/C2-smooth convergence
 *   onto `(simX, simY, simZ)` by `emergenceDurationS` with zero velocity jumps or teleportation.
 * - Propeller spin-up & wake ignite naturally as the tail clears the tube mouth (Anlasshebel).
 */
export function computeTorpedoEmergencePose(
  ageS: number,
  tubeNum: 1 | 2 | 3 | 4 | 5,
  simX: number,
  simY: number,
  simZ: number,
  simHeadingRad: number,
  simPitchRad: number,
  muzzleX: number,
  muzzleY: number,
  muzzleZ: number,
  muzzleDirX: number,
  muzzleDirY: number,
  muzzleDirZ: number,
  params: TorpedoEmergenceParams,
  out: TorpedoEmergencePose,
): TorpedoEmergencePose {
  const duration = Math.max(0.2, params.emergenceDurationS);
  const tailLen = params.tailHalfLengthM;

  if (ageS >= duration) {
    out.x = simX;
    out.y = simY;
    out.z = simZ;
    out.pitchRad = simPitchRad;
    out.headingRad = simHeadingRad;
    out.radialScale = 1;
    out.alongMuzzleM =
      (simX - muzzleX) * muzzleDirX +
      (simY - muzzleY) * muzzleDirY +
      (simZ - muzzleZ) * muzzleDirZ;
    out.tailCleared = true;
    out.spinFactor = 1;
    out.wakeStrength = 1;
    return out;
  }

  const u = clamp(ageS / duration, 0, 1);
  const sEase = smootherstep01(u);

  // Decompose simulation displacement from live muzzle into bore-axial and perpendicular components.
  const dx = simX - muzzleX;
  const dy = simY - muzzleY;
  const dz = simZ - muzzleZ;
  const simAlong = dx * muzzleDirX + dy * muzzleDirY + dz * muzzleDirZ;
  const perpX = dx - muzzleDirX * simAlong;
  const perpY = dy - muzzleDirY * simAlong;
  const perpZ = dz - muzzleDirZ * simAlong;

  // Heavy pneumatic breakaway inertia: gentle start inside the flooded tube, brisk ejection
  // out of the muzzle, then silky C2 convergence onto the exact simulation position at u = 1.
  const oneMinusU = 1 - u;
  const breakawayEase = 1 - 0.52 * oneMinusU * oneMinusU * oneMinusU;
  const recessRemaining = (1 - sEase) * params.recessOffsetM;
  const alongM = Math.max(-params.recessOffsetM, simAlong * breakawayEase - recessRemaining);

  // Keep the torpedo strictly centred on the steel bore rails until the tail exits the muzzle.
  const boreClear = smoothstep(tailLen - 0.35, tailLen + 5.2, alongM);
  const perpBlend = Math.max(boreClear, smoothstep(0.55, 1, u));

  out.x = muzzleX + muzzleDirX * alongM + perpX * perpBlend;
  out.y = muzzleY + muzzleDirY * alongM + perpY * perpBlend;
  out.z = muzzleZ + muzzleDirZ * alongM + perpZ * perpBlend;

  const tubePitch = -Math.asin(clamp(muzzleDirY, -0.5, 0.5));
  const tubeYaw = Math.atan2(muzzleDirX, muzzleDirZ);
  const dYawDeg = shortestHeadingDeltaDeg(
    (tubeYaw * 180) / Math.PI,
    (simHeadingRad * 180) / Math.PI,
  );
  out.pitchRad = tubePitch + (simPitchRad - tubePitch) * perpBlend;
  out.headingRad = tubeYaw + ((dYawDeg * Math.PI) / 180) * perpBlend;

  // Smoothly expand from bore-matched scale to full 533 mm radius once clear of the bow hull.
  const baseScale = tubeBoreRadialScale(tubeNum);
  const expandStart = tubeNum === 3 || tubeNum === 4 ? 0.38 : 0.18;
  const expandEnd = tubeNum === 3 || tubeNum === 4 ? 0.82 : 0.58;
  out.radialScale = baseScale + (1 - baseScale) * smoothstep(expandStart, expandEnd, u);

  out.alongMuzzleM = alongM;
  // Anlasshebel (starting lever) trips as the mid-body / tail passes the muzzle catch.
  out.tailCleared = alongM >= tailLen * 0.72;
  out.spinFactor = smoothstep(tailLen * 0.48, tailLen + 1.4, alongM);
  out.wakeStrength = smoothstep(tailLen * 0.78, tailLen + 2.4, alongM);
  return out;
}

/** Visual wake differentiation between WWII G7a (wet-heater steam) and G7e (electric) torpedoes. */
export interface TorpedoWakeProfile {
  readonly label: TorpedoType;
  /** Underwater bubble trail base half-width near tail (m) and far tail expansion (m). */
  readonly uwStartHalfWidthM: number;
  readonly uwEndHalfWidthM: number;
  /** Maximum underwater trail opacity multiplier. */
  readonly uwOpacity: number;
  /** Rate at which underwater bubble trail rises toward the surface (m/s). */
  readonly uwRiseRateMps: number;
  /** Surface wake half-width start / end (m) and opacity multiplier. */
  readonly surfStartHalfWidthM: number;
  readonly surfEndHalfWidthM: number;
  readonly surfOpacity: number;
  /** Propeller cavitation bubble emission multiplier relative to `propBubbleRate`. */
  readonly propBubbleMultiplier: number;
  /** Visible trail length fraction (0..1 of node ring buffer). */
  readonly trailPersistence: number;
}

export const TORPEDO_WAKE_PROFILES: Readonly<Record<TorpedoType, TorpedoWakeProfile>> =
  Object.freeze({
    // G7a wet-heater (steam/compressed-air): persistent, buoyant, clearly aerated bubble ribbon.
    G7a: Object.freeze({
      label: 'G7a',
      uwStartHalfWidthM: 0.22,
      uwEndHalfWidthM: 1.42,
      uwOpacity: 0.76,
      uwRiseRateMps: 0.34,
      surfStartHalfWidthM: 0.52,
      surfEndHalfWidthM: 2.35,
      surfOpacity: 0.64,
      propBubbleMultiplier: 1.0,
      trailPersistence: 1.0,
    }),
    // G7e electric: near-wakeless; faint short screw-cavitation slipstream & minimal surface trace.
    G7e: Object.freeze({
      label: 'G7e',
      uwStartHalfWidthM: 0.16,
      uwEndHalfWidthM: 0.68,
      uwOpacity: 0.34,
      uwRiseRateMps: 0.14,
      surfStartHalfWidthM: 0.32,
      surfEndHalfWidthM: 1.05,
      surfOpacity: 0.18,
      propBubbleMultiplier: 0.42,
      trailPersistence: 0.52,
    }),
  });

/**
 * Computes anti-aliased visual angular velocity (rad/s) for a 4-blade torpedo propeller so it
 * always reads as smooth forward high-RPM rotation at 60 FPS without wagon-wheel reversal.
 */
export function torpedoPropellerAngularSpeedRadPerS(speedMps: number, spinFactor: number): number {
  const s = clamp(spinFactor, 0, 1);
  if (s <= 0.001) return 0;
  const speedFrac = clamp(speedMps / 18, 0.25, 1.15);
  // 24–29 rad/s -> ~23–28 deg/frame at 60 Hz (well below the 45 deg Nyquist limit of a 4-blade screw).
  return (8 + 19 * speedFrac) * s;
}
