import { DEG_TO_RAD, clamp, normalizeHeadingDeg, shortestHeadingDeltaDeg } from './math.ts';
import type { VesselNavigationOrders } from './vesselAi.ts';
import type { VesselNavigationConfig } from './vesselClasses.ts';
import type { Vec2 } from './types.ts';

/**
 * Pure, frame-rate independent autonomous navigation kinematics for surface naval vessels.
 * Progressive thrust/drag longitudinal inertia, rudder-driven angular momentum (yaw inertia
 * with lead damping so ships never snap or pivot at rest), turn speed bleed, asymmetric
 * damage helm pull and realistic outward turn heel — driven exclusively by the fixed clock.
 */

export interface VesselKinematicsInput {
  readonly positionM: Vec2;
  readonly headingDeg: number;
  readonly speedMps: number;
  readonly rudderAngle: number;
  readonly turnHeelDeg: number;
  /** Current angular turn rate (deg/s, positive = starboard). Optional for legacy callers. */
  readonly yawRateDegPerS?: number;
}

export interface VesselKinematicsOutput {
  readonly positionM: Vec2;
  readonly headingDeg: number;
  readonly speedMps: number;
  readonly rudderAngle: number;
  readonly turnHeelDeg: number;
  readonly yawRateDegPerS: number;
}

export function stepVesselNavigation(
  state: VesselKinematicsInput,
  orders: VesselNavigationOrders,
  config: VesselNavigationConfig,
  dtS: number,
): VesselKinematicsOutput {
  const dt = Math.max(0, dtS);
  const prevYawRate = state.yawRateDegPerS ?? 0;
  const helmBias = clamp(config.helmBias ?? 0, -0.85, 0.85);

  // 1. Progressive rudder deflection (PD helm with yaw-rate damping prevents overshoot/jitter).
  let desiredRudder = 0;
  if (orders.steeringEnabled) {
    const headingError = shortestHeadingDeltaDeg(state.headingDeg, orders.targetHeadingDeg);
    const yawDampingS = config.yawDampingS ?? 3.2;
    const predictedError = headingError - prevYawRate * yawDampingS;
    if (Math.abs(headingError) > 0.04 || Math.abs(prevYawRate) > 0.02) {
      const denom = Math.max(0.5, config.maxTurnRateDegPerS);
      desiredRudder = clamp((predictedError * config.headingGainPerS) / denom, -1, 1);
    }
  }

  const steerResponseS = Math.max(0.15, config.steeringResponseS);
  const rudderBlend = dt > 0 ? 1 - Math.exp(-dt / steerResponseS) : 1;
  const rudderAngle = state.rudderAngle + (desiredRudder - state.rudderAngle) * rudderBlend;

  // 2. Longitudinal thrust & hydrodynamic drag with inertia and turn speed bleed.
  const turnDrag = 1 - Math.abs(rudderAngle) * clamp(config.turnDragFactor ?? 0.16, 0, 0.5);
  const orderedSpeed = orders.steeringEnabled
    ? clamp(orders.targetSpeedMps, 0, config.maxSpeedMps) * turnDrag
    : 0;
  const speedDiff = orderedSpeed - state.speedMps;
  let speedMps = state.speedMps;
  if (dt > 0 && Math.abs(speedDiff) > 1e-5) {
    const maxSpd = Math.max(1, config.maxSpeedMps);
    const speedFrac = clamp(state.speedMps / maxSpd, 0, 1.2);
    if (speedDiff > 0) {
      // Progressive engine thrust: stronger low-speed surge, tapering against water resistance.
      const resistanceMargin = clamp(1 - 0.25 * speedFrac * speedFrac, 0.65, 1);
      const maxAccel = config.accelerationMps2 * resistanceMargin;
      speedMps = state.speedMps + Math.min(speedDiff, maxAccel * dt);
    } else {
      // Hydrodynamic coasting drag: smooth momentum bleed proportional to speed.
      const dragFactor = 0.55 + 0.45 * clamp(speedFrac, 0, 1);
      const decelStep = config.decelerationMps2 * dragFactor * dt;
      speedMps = Math.max(orderedSpeed, state.speedMps - decelStep);
    }
  }
  speedMps = Math.max(0, speedMps);

  // 3. Rudder-driven angular dynamics with true yaw inertia (never pivots at rest).
  const avgSpeed = (state.speedMps + speedMps) * 0.5;
  const speedRatio = clamp(avgSpeed / Math.max(0.5, config.fullRudderSpeedMps), 0, 1);
  // Water flow over the rudder drops cleanly to zero when dead in the water.
  const flowGate = clamp(avgSpeed / 0.8, 0, 1);
  const speedAuthority =
    avgSpeed > 0.05
      ? flowGate * (config.minTurnFactor + (1 - config.minTurnFactor) * speedRatio)
      : 0;

  // Asymmetric flooding / list / jammed rudder induces steady helm pull while steaming.
  const effectiveRudder = orders.steeringEnabled
    ? clamp(rudderAngle + helmBias * 0.65, -1.15, 1.15)
    : 0;
  const targetYawRate = effectiveRudder * config.maxTurnRateDegPerS * speedAuthority;

  const yawInertiaS = Math.max(0.25, config.yawInertiaS ?? 4.6);
  const yawBlend = dt > 0 ? 1 - Math.exp(-dt / yawInertiaS) : 1;
  let yawRateDegPerS = prevYawRate + (targetYawRate - prevYawRate) * yawBlend;
  if (Math.abs(yawRateDegPerS) < 1e-4 && Math.abs(targetYawRate) < 1e-4) yawRateDegPerS = 0;

  const midYawRate = (prevYawRate + yawRateDegPerS) * 0.5;
  const headingDeg = normalizeHeadingDeg(state.headingDeg + midYawRate * dt);

  // 4. Smooth outward turn heel driven by actual yaw momentum and speed.
  const speedScale = clamp(avgSpeed / Math.max(1, config.cruiseSpeedMps), 0, 1.6);
  const targetHeelDeg = clamp(
    -yawRateDegPerS * config.heelPerTurnRateDeg * speedScale,
    -config.maxHeelDeg,
    config.maxHeelDeg,
  );
  const heelBlend = dt > 0 ? 1 - Math.exp(-dt / (steerResponseS * 1.35)) : 1;
  const turnHeelDeg = state.turnHeelDeg + (targetHeelDeg - state.turnHeelDeg) * heelBlend;

  // 5. Integrate horizontal position using midpoint heading for accurate curved arcs.
  const midHeadingRad =
    (state.headingDeg + shortestHeadingDeltaDeg(state.headingDeg, headingDeg) * 0.5) * DEG_TO_RAD;
  const dist = avgSpeed * dt;
  const positionM: Vec2 =
    dist !== 0
      ? {
          x: state.positionM.x + Math.sin(midHeadingRad) * dist,
          z: state.positionM.z + Math.cos(midHeadingRad) * dist,
        }
      : state.positionM;

  return {
    positionM,
    headingDeg,
    speedMps,
    rudderAngle,
    turnHeelDeg,
    yawRateDegPerS,
  };
}
