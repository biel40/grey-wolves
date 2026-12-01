import {
  DEG_TO_RAD,
  clamp,
  easedRate,
  moveToward,
  normalizeHeadingDeg,
  shortestHeadingDeltaDeg,
} from './math.ts';
import type { VesselNavigationOrders } from './vesselAi.ts';
import type { VesselNavigationConfig } from './vesselClasses.ts';
import type { Vec2 } from './types.ts';

/**
 * Pure, frame-rate independent autonomous navigation kinematics for surface naval vessels.
 * Smooth acceleration/deceleration, speed-coupled gradual heading changes, rudder angle and
 * realistic outward turn heel — driven exclusively by the fixed simulation clock.
 */

export interface VesselKinematicsInput {
  readonly positionM: Vec2;
  readonly headingDeg: number;
  readonly speedMps: number;
  readonly rudderAngle: number;
  readonly turnHeelDeg: number;
}

export interface VesselKinematicsOutput {
  readonly positionM: Vec2;
  readonly headingDeg: number;
  readonly speedMps: number;
  readonly rudderAngle: number;
  readonly turnHeelDeg: number;
}

export function stepVesselNavigation(
  state: VesselKinematicsInput,
  orders: VesselNavigationOrders,
  config: VesselNavigationConfig,
  dtS: number,
): VesselKinematicsOutput {
  const targetSpeed = orders.steeringEnabled
    ? clamp(orders.targetSpeedMps, 0, config.maxSpeedMps)
    : 0;
  const speedRate =
    targetSpeed > state.speedMps ? config.accelerationMps2 : config.decelerationMps2;
  const speedMps = moveToward(state.speedMps, targetSpeed, speedRate * dtS);

  let headingDeg = state.headingDeg;
  let turnRateDegPerS = 0;
  let desiredRudder = 0;

  if (orders.steeringEnabled) {
    const headingError = shortestHeadingDeltaDeg(state.headingDeg, orders.targetHeadingDeg);
    const speedAuthority =
      config.minTurnFactor +
      (1 - config.minTurnFactor) * clamp(Math.abs(speedMps) / config.fullRudderSpeedMps, 0, 1);
    const maxTurnRate = config.maxTurnRateDegPerS * speedAuthority;
    const minTurnRate = Math.min(config.minTurnRateDegPerS, maxTurnRate);

    if (Math.abs(headingError) > 1e-4) {
      turnRateDegPerS = easedRate(headingError, config.headingGainPerS, minTurnRate, maxTurnRate);
      const stepDeg = turnRateDegPerS * dtS;
      headingDeg =
        Math.abs(stepDeg) >= Math.abs(headingError)
          ? normalizeHeadingDeg(orders.targetHeadingDeg)
          : normalizeHeadingDeg(state.headingDeg + stepDeg);
      desiredRudder = clamp(turnRateDegPerS / Math.max(0.1, config.maxTurnRateDegPerS), -1, 1);
    }
  }

  // Smooth rudder deflection and outward turn heel (surface warships heel away from a turn).
  const steerBlend =
    config.steeringResponseS > 0 ? 1 - Math.exp(-dtS / config.steeringResponseS) : 1;
  const rudderAngle = state.rudderAngle + (desiredRudder - state.rudderAngle) * steerBlend;

  // Starboard turn (+turnRate) heels port (-heelDeg); speed scales centrifugal roll moment.
  const speedScale = clamp(speedMps / Math.max(1, config.cruiseSpeedMps), 0, 1.5);
  const targetHeelDeg = clamp(
    -turnRateDegPerS * config.heelPerTurnRateDeg * speedScale,
    -config.maxHeelDeg,
    config.maxHeelDeg,
  );
  const turnHeelDeg = state.turnHeelDeg + (targetHeelDeg - state.turnHeelDeg) * steerBlend;

  // Integrate horizontal position using midpoint heading for accuracy during turns.
  const midHeadingRad =
    (state.headingDeg + shortestHeadingDeltaDeg(state.headingDeg, headingDeg) * 0.5) * DEG_TO_RAD;
  const dist = (state.speedMps + speedMps) * 0.5 * dtS;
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
  };
}
