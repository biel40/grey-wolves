import type { SubmarineConfig } from './config.ts';
import {
  DEG_TO_RAD,
  clamp,
  easedRate,
  moveToward,
  normalizeHeadingDeg,
  shortestHeadingDeltaDeg,
} from './math.ts';
import type { Command, DiveState, SubmarineState } from './types.ts';

/** Clamps the hard limits of a state (used for initial states and after commands). */
export function sanitizeState(state: SubmarineState, config: SubmarineConfig): SubmarineState {
  return {
    positionM: { x: state.positionM.x, z: state.positionM.z },
    headingDeg: normalizeHeadingDeg(state.headingDeg),
    speedMps: clamp(state.speedMps, -config.maxReverseSpeedMps, config.maxSpeedSurfacedMps),
    depthM: clamp(state.depthM, 0, config.maxDepthM),
    targetHeadingDeg: normalizeHeadingDeg(state.targetHeadingDeg),
    targetSpeedMps: clamp(
      state.targetSpeedMps,
      -config.maxReverseSpeedMps,
      config.maxSpeedSurfacedMps,
    ),
    targetDepthM: clamp(state.targetDepthM, 0, config.maxDepthM),
  };
}

/**
 * Applies a helm order to the state. Orders are clamped to configured limits.
 * Non-finite values are ignored. `pause` is handled by the Simulation, not here.
 */
export function applyHelmCommand(
  state: SubmarineState,
  command: Command,
  config: SubmarineConfig,
): SubmarineState {
  switch (command.type) {
    case 'setHeading':
      if (!Number.isFinite(command.headingDeg)) return state;
      return { ...state, targetHeadingDeg: normalizeHeadingDeg(command.headingDeg) };
    case 'setSpeed':
      if (!Number.isFinite(command.speedMps)) return state;
      return {
        ...state,
        targetSpeedMps: clamp(
          command.speedMps,
          -config.maxReverseSpeedMps,
          config.maxSpeedSurfacedMps,
        ),
      };
    case 'setDepth':
      if (!Number.isFinite(command.depthM)) return state;
      return { ...state, targetDepthM: clamp(command.depthM, 0, config.maxDepthM) };
    case 'pause':
      return state;
  }
}

export function isSubmerged(depthM: number, config: SubmarineConfig): boolean {
  return depthM > config.surfacedDepthM;
}

/** Speed limit that applies right now: electric motors only while submerged. */
export function currentMaxForwardSpeedMps(depthM: number, config: SubmarineConfig): number {
  return isSubmerged(depthM, config) ? config.maxSpeedSubmergedMps : config.maxSpeedSurfacedMps;
}

function stepSpeed(state: SubmarineState, config: SubmarineConfig, dtS: number): number {
  const effectiveTarget = clamp(
    state.targetSpeedMps,
    -config.maxReverseSpeedMps,
    currentMaxForwardSpeedMps(state.depthM, config),
  );
  const current = state.speedMps;
  // Speeding up (magnitude grows in the same direction) uses acceleration;
  // slowing down or reversing uses the higher deceleration rate.
  const growing =
    Math.abs(effectiveTarget) > Math.abs(current) &&
    (current === 0 || Math.sign(effectiveTarget) === Math.sign(current));
  const rate = growing ? config.accelerationMps2 : config.decelerationMps2;
  const next = moveToward(current, effectiveTarget, rate * dtS);
  return clamp(next, -config.maxReverseSpeedMps, config.maxSpeedSurfacedMps);
}

function stepHeading(
  state: SubmarineState,
  config: SubmarineConfig,
  speedMps: number,
  dtS: number,
): number {
  const error = shortestHeadingDeltaDeg(state.headingDeg, state.targetHeadingDeg);
  if (error === 0) return state.headingDeg;
  const rudderFactor = clamp(
    Math.abs(speedMps) / config.fullRudderSpeedMps,
    config.minTurnFactor,
    1,
  );
  const maxRate = config.maxTurnRateDegPerS * rudderFactor;
  const minRate = Math.min(config.minTurnRateDegPerS, maxRate);
  const rate = easedRate(error, config.headingGainPerS, minRate, maxRate);
  const turn = clamp(rate * dtS, -Math.abs(error), Math.abs(error));
  // Land exactly on the target once reached to avoid endless micro-corrections.
  return Math.abs(turn) >= Math.abs(error)
    ? state.targetHeadingDeg
    : normalizeHeadingDeg(state.headingDeg + turn);
}

function stepDepth(state: SubmarineState, config: SubmarineConfig, dtS: number): number {
  const error = state.targetDepthM - state.depthM;
  if (error === 0) return state.depthM;
  const maxRate = error > 0 ? config.diveRateMps : config.surfaceRateMps;
  const rate = easedRate(error, config.depthGainPerS, config.minDepthRateMps, maxRate);
  const next = moveToward(state.depthM, state.targetDepthM, Math.abs(rate) * dtS);
  return clamp(next, 0, config.maxDepthM);
}

/**
 * Advances the boat by one fixed step. Pure: same input -> same output.
 * Integration is semi-implicit Euler: new speed/heading are used to move the boat.
 */
export function stepSubmarine(
  state: SubmarineState,
  config: SubmarineConfig,
  dtS: number,
): SubmarineState {
  const speedMps = stepSpeed(state, config, dtS);
  const headingDeg = stepHeading(state, config, speedMps, dtS);
  const depthM = stepDepth(state, config, dtS);
  const headingRad = headingDeg * DEG_TO_RAD;
  const distanceM = speedMps * dtS;
  return {
    positionM: {
      x: state.positionM.x + Math.sin(headingRad) * distanceM,
      z: state.positionM.z + Math.cos(headingRad) * distanceM,
    },
    headingDeg,
    speedMps,
    depthM,
    targetHeadingDeg: state.targetHeadingDeg,
    targetSpeedMps: state.targetSpeedMps,
    targetDepthM: state.targetDepthM,
  };
}

/** Classifies the diving status for HUD/gameplay purposes. */
export function getDiveState(state: SubmarineState, config: SubmarineConfig): DiveState {
  const verticalError = state.targetDepthM - state.depthM;
  const moving = Math.abs(verticalError) > 0.25;
  if (moving && verticalError > 0) return 'diving';
  if (moving && verticalError < 0) return 'surfacing';
  if (!isSubmerged(state.depthM, config)) return 'surfaced';
  if (state.depthM >= config.periscopeDepthMinM && state.depthM <= config.periscopeDepthMaxM) {
    return 'periscope';
  }
  return 'submerged';
}
