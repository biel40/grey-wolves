import { DEG_TO_RAD, shortestHeadingDeltaDeg } from '../simulation/math.ts';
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
  depthM: number;
  headingRad: number;
  /** Forward speed in m/s (used for propellers, wake and bow spray). */
  speedMps: number;
  /** Vertical speed in m/s, positive when diving (used for pitch and planes). */
  verticalSpeedMps: number;
  /** Signed heading order delta in degrees (positive = turning starboard). */
  turnDeltaDeg: number;
  /** Signed depth order delta in metres (positive = diving deeper). */
  depthDeltaM: number;
  /** Interpolated periscope extension in [0, 1] (0 = retracted, 1 = raised). */
  periscopeExtension: number;
  /** Interpolated outer bow torpedo door opening in [0, 1] (0 = closed, 1 = open). */
  torpedoDoorProgress: number;
}

export function createPose(): InterpolatedPose {
  return {
    x: 0,
    z: 0,
    depthM: 0,
    headingRad: 0,
    speedMps: 0,
    verticalSpeedMps: 0,
    turnDeltaDeg: 0,
    depthDeltaM: 0,
    periscopeExtension: 0,
    torpedoDoorProgress: 0,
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
  out.verticalSpeedMps = (current.depthM - previous.depthM) / fixedDtS;
  out.turnDeltaDeg = shortestHeadingDeltaDeg(headingDeg, current.targetHeadingDeg);
  out.depthDeltaM = current.targetDepthM - out.depthM;
  out.periscopeExtension = lerp(previous.periscopeExtension, current.periscopeExtension, alpha);
  out.torpedoDoorProgress = lerp(previous.torpedoDoorProgress, current.torpedoDoorProgress, alpha);
  return out;
}

/** Visual altitude (Y) for a given simulation depth. */
export function depthToWorldY(depthM: number): number {
  return -depthM;
}
