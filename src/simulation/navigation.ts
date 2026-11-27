import type { SubmarineConfig } from './config.ts';
import {
  createDiveDynamics,
  isSubmergedPhase,
  normalizeDepthOrder,
  stepDive,
} from './diving.ts';
import {
  DEG_TO_RAD,
  clamp,
  easedRate,
  moveToward,
  normalizeHeadingDeg,
  shortestHeadingDeltaDeg,
} from './math.ts';
import { stepTorpedoSystems, toggleTorpedoDoorState } from './torpedoes.ts';
import type {
  Command,
  DiveDynamics,
  DiveState,
  SubmarineState,
  TorpedoDoorState,
} from './types.ts';

function sanitizeDoorState(
  state: TorpedoDoorState | undefined,
  progress: number,
): { readonly doorState: TorpedoDoorState; readonly doorProgress: number } {
  if (state === 'OPEN') return { doorState: 'OPEN', doorProgress: 1 };
  if (state === 'OPENING') return { doorState: 'OPENING', doorProgress: clamp(progress, 0, 1) };
  if (state === 'CLOSING') return { doorState: 'CLOSING', doorProgress: clamp(progress, 0, 1) };
  return { doorState: 'CLOSED', doorProgress: 0 };
}

/** Clamps the hard limits of a state (used for initial states and after commands). */
export function sanitizeState(state: SubmarineState, config: SubmarineConfig): SubmarineState {
  const { doorState, doorProgress } = sanitizeDoorState(
    state.torpedoDoorState,
    Number.isFinite(state.torpedoDoorProgress) ? state.torpedoDoorProgress : 0,
  );
  const rawAmmo = Number.isFinite(state.torpedoesRemaining)
    ? state.torpedoesRemaining
    : config.initialTorpedoes;
  const rawCooldown = Number.isFinite(state.torpedoCooldownS) ? state.torpedoCooldownS : 0;
  const depthM = clamp(Number.isFinite(state.depthM) ? state.depthM : 0, 0, config.maxDepthM);

  return {
    positionM: { x: state.positionM.x, z: state.positionM.z },
    headingDeg: normalizeHeadingDeg(state.headingDeg),
    speedMps: clamp(state.speedMps, -config.maxReverseSpeedMps, config.maxSpeedSurfacedMps),
    depthM,
    targetHeadingDeg: normalizeHeadingDeg(state.targetHeadingDeg),
    targetSpeedMps: clamp(
      state.targetSpeedMps,
      -config.maxReverseSpeedMps,
      config.maxSpeedSurfacedMps,
    ),
    targetDepthM: normalizeDepthOrder(state.targetDepthM, config.dive, config.maxDepthM),
    periscopeRaised: Boolean(state.periscopeRaised),
    periscopeExtension: clamp(state.periscopeExtension, 0, 1),
    torpedoDoorState: doorState,
    torpedoDoorProgress: doorProgress,
    torpedoesRemaining: Math.max(0, Math.round(rawAmmo)),
    torpedoCooldownS: Math.max(0, rawCooldown),
    dive: sanitizeDive(state.dive, depthM, config),
  };
}

/** Keeps a supplied dive state (finite, bounded) or derives one at rest for the depth. */
function sanitizeDive(
  dive: DiveDynamics | undefined,
  depthM: number,
  config: SubmarineConfig,
): DiveDynamics {
  const rest = createDiveDynamics(depthM, config.dive);
  if (!dive) return rest;
  const finite = (value: number, fallback: number): number =>
    Number.isFinite(value) ? value : fallback;
  return {
    phase: dive.phase,
    phaseTimeS: Math.max(0, finite(dive.phaseTimeS, 0)),
    emergency: Boolean(dive.emergency),
    verticalSpeedMps: finite(dive.verticalSpeedMps, 0),
    ballast: clamp(finite(dive.ballast, rest.ballast), 0, 1),
    pitchDeg: finite(dive.pitchDeg, 0),
    pitchRateDegPerS: finite(dive.pitchRateDegPerS, 0),
    rollDeg: finite(dive.rollDeg, 0),
    rollRateDegPerS: finite(dive.rollRateDegPerS, 0),
    planeAngle: clamp(finite(dive.planeAngle, 0), -1, 1),
  };
}

/**
 * Applies a helm or boat-system order to the state. Orders are clamped to configured limits.
 * Non-finite values are ignored. `pause` and `launchTorpedo` are handled by Simulation.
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
    case 'setDepth': {
      if (!Number.isFinite(command.depthM)) return state;
      const targetDepthM = normalizeDepthOrder(command.depthM, config.dive, config.maxDepthM);
      // An alarm order latches until the boat settles; any surface order cancels it.
      const emergency = targetDepthM > 0 && (Boolean(command.emergency) || state.dive.emergency);
      if (targetDepthM === state.targetDepthM && emergency === state.dive.emergency) return state;
      return { ...state, targetDepthM, dive: { ...state.dive, emergency } };
    }
    case 'setPeriscope':
      return { ...state, periscopeRaised: Boolean(command.raised) };
    case 'toggleTorpedoDoor':
      return toggleTorpedoDoorState(state);
    case 'launchTorpedo':
    case 'pause':
      return state;
  }
}

/** Speed limit that applies right now: diesels only while surfaced, electric otherwise. */
export function currentMaxForwardSpeedMps(phase: DiveState, config: SubmarineConfig): number {
  return isSubmergedPhase(phase) ? config.maxSpeedSubmergedMps : config.maxSpeedSurfacedMps;
}

/** True inside the configured periscope keel-depth band while not surfaced. */
export function isAtPeriscopeDepth(state: SubmarineState, config: SubmarineConfig): boolean {
  return (
    isSubmergedPhase(state.dive.phase) &&
    state.depthM >= config.periscopeDepthMinM &&
    state.depthM <= config.periscopeDepthMaxM
  );
}

function stepSpeed(state: SubmarineState, config: SubmarineConfig, dtS: number): number {
  const effectiveTarget = clamp(
    state.targetSpeedMps,
    -config.maxReverseSpeedMps,
    currentMaxForwardSpeedMps(state.dive.phase, config),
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

>>>>
function stepPeriscope(state: SubmarineState, config: SubmarineConfig, dtS: number): number {
  const target = state.periscopeRaised ? 1 : 0;
  if (state.periscopeExtension === target) return target;
  return clamp(
    moveToward(state.periscopeExtension, target, config.periscopeExtendRatePerS * dtS),
    0,
    1,
  );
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
  const turnRateDegPerS = shortestHeadingDeltaDeg(state.headingDeg, headingDeg) / dtS;
  const vertical = stepDive(
    state.dive,
    state.depthM,
    state.targetDepthM,
    speedMps,
    turnRateDegPerS,
    config.dive,
    config.maxDepthM,
    dtS,
  );
  const periscopeExtension = stepPeriscope(state, config, dtS);
  const torpedo = stepTorpedoSystems(state, config, dtS);
  const headingRad = headingDeg * DEG_TO_RAD;
  const distanceM = speedMps * dtS;
  return {
    positionM: {
      x: state.positionM.x + Math.sin(headingRad) * distanceM,
      z: state.positionM.z + Math.cos(headingRad) * distanceM,
    },
    headingDeg,
    speedMps,
    depthM: vertical.depthM,
    targetHeadingDeg: state.targetHeadingDeg,
    targetSpeedMps: state.targetSpeedMps,
    targetDepthM: state.targetDepthM,
    periscopeRaised: state.periscopeRaised,
    periscopeExtension,
    torpedoDoorState: torpedo.torpedoDoorState,
    torpedoDoorProgress: torpedo.torpedoDoorProgress,
    torpedoesRemaining: state.torpedoesRemaining,
    torpedoCooldownS: torpedo.torpedoCooldownS,
    dive: vertical.dive,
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
