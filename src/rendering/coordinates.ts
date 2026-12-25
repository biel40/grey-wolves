import { DEG_TO_RAD, clamp, shortestHeadingDeltaDeg } from '../simulation/math.ts';
import type { SubmarineState } from '../simulation/types.ts';

/**
 * Simulation -> world mapping.
 * Sim: x/z metres on the sea plane, depth positive down, heading 0deg = +Z, 90deg = +X.
 * Babylon (left-handed, Y up): rotation.y = +theta turns +Z toward +X, so the
 * heading maps directly to rotation.y in radians and depth maps to -Y.
 */
export interface MutableVec3 {
  x: number;
  y: number;
  z: number;
}

export interface InterpolatedPose {
  x: number;
  z: number;
  /** Keel depth (m, positive down), as in the simulation. */
  depthM: number;
  headingRad: number;
  /** Forward speed in m/s (wake, bow spray, wetness; never the propellers). */
  speedMps: number;
  /** Vertical speed in m/s, positive when diving (from the simulation). */
  verticalSpeedMps: number;
  /** Simulated trim, radians, Babylon convention (+rx = bow down). */
  pitchRad: number;
  /** Simulated heel, radians, Babylon convention (+rz = starboard up). */
  rollRad: number;
  /** Main ballast flood level in [0, 1]. */
  ballast: number;
  /** Ballast change rate, 1/s (positive = flooding / venting, negative = blowing). */
  ballastRatePerS: number;
  /** Simulated shaft revolutions (both screws), signed: negative astern. */
  shaftRpm: number;
  /** Simulated rudder angle, radians (+ = starboard rudder). */
  rudderAngleRad: number;
  /** Simulated bow / stern plane deflection in [-1, 1] (positive = to dive). */
  bowPlaneAngle: number;
  sternPlaneAngle: number;
  /** Signed depth order delta in metres (positive = diving deeper). */
  depthDeltaM: number;
  /** Interpolated periscope extension in [0, 1] (0 = retracted, 1 = raised). */
  periscopeExtension: number;
  /** Interpolated torpedo shutter opening in [0, 1] (0 = closed, 1 = open). */
  torpedoDoorProgress: number;
  /** Shared simulation surface wave heave (m, + up). */
  seaHeaveM: number;
  /** Shared simulation surface wave pitch (rad, + bow down). */
  seaPitchRad: number;
  /** Shared simulation surface wave roll (rad, + starboard up). */
  seaRollRad: number;
  /** True when submarine snapshots carried authoritative simulation `seaMotion`. */
  hasSimSeaMotion: boolean;
  /** Decaying hydrodynamic blast structural vibration in [0, 1]. */
  blastVibration: number;
}

export function createPose(): InterpolatedPose {
  return {
    x: 0,
    z: 0,
    depthM: 0,
    headingRad: 0,
    speedMps: 0,
    verticalSpeedMps: 0,
    pitchRad: 0,
    rollRad: 0,
    ballast: 0,
    ballastRatePerS: 0,
    shaftRpm: 0,
    rudderAngleRad: 0,
    bowPlaneAngle: 0,
    sternPlaneAngle: 0,
    depthDeltaM: 0,
    periscopeExtension: 0,
    torpedoDoorProgress: 0,
    seaHeaveM: 0,
    seaPitchRad: 0,
    seaRollRad: 0,
    hasSimSeaMotion: false,
    blastVibration: 0,
  };
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/**
 * Interpolates between two consecutive simulation states into `out` (no allocation).
 * Heading interpolation follows the shortest arc so 359deg -> 1deg does not spin.
 */
export function interpolatePose(
  previous: SubmarineState,
  current: SubmarineState,
  alpha: number,
  fixedDtS: number,
  out: InterpolatedPose,
): InterpolatedPose {
  out.x = lerp(previous.positionM.x, current.positionM.x, alpha);
  out.z = lerp(previous.positionM.z, current.positionM.z, alpha);
  out.depthM = lerp(previous.depthM, current.depthM, alpha);
  const headingDeg =
    previous.headingDeg + shortestHeadingDeltaDeg(previous.headingDeg, current.headingDeg) * alpha;
  out.headingRad = headingDeg * DEG_TO_RAD;
  out.speedMps = lerp(previous.speedMps, current.speedMps, alpha);
  const a = previous.dive;
  const b = current.dive;
  const blastA = previous.blastDynamics;
  const blastB = current.blastDynamics;
  const blastPitchDeg = lerp(blastA?.pitchDeg ?? 0, blastB?.pitchDeg ?? 0, alpha);
  const blastRollDeg = lerp(blastA?.rollDeg ?? 0, blastB?.rollDeg ?? 0, alpha);
  out.verticalSpeedMps = lerp(a.verticalSpeedMps, b.verticalSpeedMps, alpha);
  out.pitchRad = clamp(lerp(a.pitchDeg, b.pitchDeg, alpha) + blastPitchDeg, -24, 24) * DEG_TO_RAD;
  out.rollRad = -clamp(lerp(a.rollDeg, b.rollDeg, alpha) + blastRollDeg, -26, 26) * DEG_TO_RAD; // sim: + = starboard down
  out.blastVibration = clamp(
    lerp(blastA?.structuralVibration ?? 0, blastB?.structuralVibration ?? 0, alpha),
    0,
    1,
  );
  out.ballast = lerp(a.ballast, b.ballast, alpha);
  out.ballastRatePerS = clamp((b.ballast - a.ballast) / fixedDtS, -1, 1);
  out.shaftRpm = lerp(previous.propulsion?.rpm ?? 0, current.propulsion?.rpm ?? 0, alpha);
  out.rudderAngleRad =
    lerp(previous.steering?.rudderAngleDeg ?? 0, current.steering?.rudderAngleDeg ?? 0, alpha) *
    DEG_TO_RAD;
  out.bowPlaneAngle = lerp(a.bowPlaneAngle, b.bowPlaneAngle, alpha);
  out.sternPlaneAngle = lerp(a.sternPlaneAngle, b.sternPlaneAngle, alpha);
  out.depthDeltaM = current.targetDepthM - out.depthM;
  out.periscopeExtension = lerp(previous.periscopeExtension, current.periscopeExtension, alpha);
  out.torpedoDoorProgress = lerp(previous.torpedoDoorProgress, current.torpedoDoorProgress, alpha);
  const seaPrev = previous.seaMotion;
  const seaCurr = current.seaMotion;
  if (seaPrev && seaCurr) {
    out.seaHeaveM = lerp(seaPrev.heaveM, seaCurr.heaveM, alpha);
    out.seaPitchRad = lerp(seaPrev.pitchRad, seaCurr.pitchRad, alpha);
    out.seaRollRad = lerp(seaPrev.rollRad, seaCurr.rollRad, alpha);
    out.hasSimSeaMotion = true;
  } else {
    out.seaHeaveM = 0;
    out.seaPitchRad = 0;
    out.seaRollRad = 0;
    out.hasSimSeaMotion = false;
  }
  return out;
}

/** Visual altitude (Y) for a given simulation depth (keel depth for the boat, axis for torpedoes). */
export function depthToWorldY(depthM: number): number {
  return -depthM;
}
