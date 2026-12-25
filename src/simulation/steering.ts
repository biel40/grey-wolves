import { DEG_TO_RAD, RAD_TO_DEG, clamp, moveToward, shortestHeadingDeltaDeg } from './math.ts';

/**
 * Rudders, yaw and sway (light-sim, first-order Nomoto model). The twin rudders sit in the
 * screws' wash, so their authority comes from the flow past them: the boat's speed plus a
 * little wash while the screws push ahead. No flow, no turn: the boat cannot pivot at rest.
 * At a given rudder the steady turn radius is independent of speed, the yaw response slows
 * as the boat slows, and moving astern reverses (and weakens) the rudders' effect.
 */

/** `heading`: the helmsman steers to the ordered course. `manual`: the rudder is ordered directly. */
export type SteeringMode = 'heading' | 'manual';

export interface SteeringConfig {
  readonly maxRudderDeg: number;
  /** Steering gear slew rate, degrees per second. */
  readonly rudderRateDegPerS: number;
  /**
   * Turning circle at full rudder from way alone (diameter), surfaced and fully submerged, m.
   * Screw wash adds flow past the rudders, so under steady power the circle is tighter (about
   * 0.75× at any steady speed: see docs/milestones/navigation-overhaul.md).
   */
  readonly turningDiameterSurfacedM: number;
  readonly turningDiameterSubmergedM: number;
  /** Yaw response time = this × hull length / flow past the rudders, clamped below. */
  readonly yawResponseLengths: number;
  readonly minYawResponseS: number;
  readonly maxYawResponseS: number;
  /** Flow the screws' wash adds past the rudders at full diesel thrust, m/s. */
  readonly propWashSpeedMps: number;
  /** Steady drift angle at full rudder (the stern skids outward), degrees. */
  readonly fullRudderDriftDeg: number;
  /** Lateral resistance response time, s. */
  readonly swayResponseS: number;
  /** Largest rudder the helmsman uses when steering to an ordered course, degrees. */
  readonly autopilotMaxRudderDeg: number;
  /** Final-approach gain on heading error, 1/s. */
  readonly autopilotHeadingGainPerS: number;
  /** Share of the available yaw deceleration the helmsman plans with (prevents overshoot). */
  readonly autopilotBrakeFraction: number;
  /** Yaw-rate correction gain, 1/s. */
  readonly autopilotRateGainPerS: number;
}

export interface SteeringState {
  readonly mode: SteeringMode;
  /** Rudder order, degrees (+ = starboard): the player's in `manual`, the helmsman's otherwise. */
  readonly rudderOrderDeg: number;
  /** Actual rudder angle, degrees (+ = starboard). */
  readonly rudderAngleDeg: number;
  /** Yaw rate, degrees per second (+ = turning to starboard). */
  readonly yawRateDegPerS: number;
  /** Lateral speed through the water, m/s (+ = to starboard). */
  readonly swayMps: number;
}

export const STEERING_AT_REST: SteeringState = Object.freeze({
  mode: 'heading',
  rudderOrderDeg: 0,
  rudderAngleDeg: 0,
  yawRateDegPerS: 0,
  swayMps: 0,
});

export interface SteeringInput {
  readonly headingDeg: number;
  readonly targetHeadingDeg: number;
  /** Forward speed through the water, m/s (negative astern). */
  readonly speedMps: number;
  /** Ahead thrust as a fraction of full diesel thrust (0 when stopped or astern). */
  readonly aheadThrustFraction: number;
  /** 0 surfaced … 1 fully submerged. */
  readonly submergence: number;
  readonly lengthM: number;
  /** Steering gear dead (hull imploded): the rudder stays where it is. */
  readonly frozen: boolean;
  /** Optional steering gear operational authority in (0, 1] (degraded by combat damage, default 1). */
  readonly steeringAuthority?: number;
  /** Temporary heading-autopilot suppression multiplier in [0.1, 1] during blast recovery (default 1). */
  readonly autopilotScale?: number;
  readonly dtS: number;
}

/** Signed yaw rate (rad/s) a full rudder holds at the given flow, and the yaw response time. */
function yawAuthority(
  input: SteeringInput,
  cfg: SteeringConfig,
): { readonly fullRate: number; readonly responseS: number; readonly radiusM: number } {
  const flow =
    input.speedMps + cfg.propWashSpeedMps * Math.sqrt(Math.max(0, input.aheadThrustFraction));
  const diameter =
    cfg.turningDiameterSurfacedM +
    (cfg.turningDiameterSubmergedM - cfg.turningDiameterSurfacedM) * input.submergence;
  const responseS = clamp(
    (cfg.yawResponseLengths * input.lengthM) / Math.max(Math.abs(flow), 1e-3),
    cfg.minYawResponseS,
    cfg.maxYawResponseS,
  );
  const radiusM = diameter / 2;
  return { fullRate: flow / radiusM, responseS, radiusM };
}

/** Rudder (fraction of full, signed) the helmsman applies to steer to the ordered course. */
function autopilotRudder(
  input: SteeringInput,
  yawRate: number,
  fullRate: number,
  responseS: number,
  cfg: SteeringConfig,
): number {
  const limit = cfg.autopilotMaxRudderDeg / cfg.maxRudderDeg;
  const error = shortestHeadingDeltaDeg(input.headingDeg, input.targetHeadingDeg) * DEG_TO_RAD;
  const available = Math.abs(fullRate) * limit;
  const brake = (cfg.autopilotBrakeFraction * available) / responseS;
  // Braking curve: ease the swing off early enough to meet the course without overshooting.
  const desired =
    Math.sign(error) *
    Math.min(
      available,
      Math.sqrt(2 * brake * Math.abs(error)),
      cfg.autopilotHeadingGainPerS * Math.abs(error),
    );
  if (Math.abs(fullRate) < 1e-4) {
    // No flow: the rudder is put over and waits for way on the boat.
    return clamp(Math.sign(error) * limit, -limit, limit);
  }
  const rudder = (desired + cfg.autopilotRateGainPerS * responseS * (desired - yawRate)) / fullRate;
  return clamp(rudder, -limit, limit);
}

/** Advances rudder, yaw rate and sway by one fixed step. Pure. */
export function stepSteering(
  prev: SteeringState,
  input: SteeringInput,
  cfg: SteeringConfig,
): SteeringState {
  const { dtS } = input;
  const steerAuth = clamp(input.steeringAuthority ?? 1, 0.25, 1);
  const { fullRate, responseS, radiusM } = yawAuthority(input, cfg);
  const yawRate = prev.yawRateDegPerS * DEG_TO_RAD;

  let rudderOrderDeg = prev.rudderOrderDeg;
  if (!input.frozen && prev.mode === 'heading') {
    const autoScale = clamp(input.autopilotScale ?? 1, 0.1, 1);
    rudderOrderDeg =
      autopilotRudder(input, yawRate, fullRate, responseS, cfg) * cfg.maxRudderDeg * autoScale;
  }
  const rudderAngleDeg = input.frozen
    ? prev.rudderAngleDeg
    : moveToward(prev.rudderAngleDeg, rudderOrderDeg, cfg.rudderRateDegPerS * steerAuth * dtS);

  const steadyRate = fullRate * (rudderAngleDeg / cfg.maxRudderDeg) * steerAuth;
  const nextYaw = yawRate + (steadyRate - yawRate) * (1 - Math.exp(-dtS / responseS));
  // In a turn the hull meets the water at a drift angle: the stern skids outward.
  const steadySway = -Math.tan(cfg.fullRudderDriftDeg * DEG_TO_RAD) * nextYaw * radiusM;
  const swayMps =
    prev.swayMps + (steadySway - prev.swayMps) * (1 - Math.exp(-dtS / cfg.swayResponseS));

  return {
    mode: prev.mode,
    rudderOrderDeg,
    rudderAngleDeg,
    yawRateDegPerS: nextYaw * RAD_TO_DEG,
    swayMps,
  };
}
