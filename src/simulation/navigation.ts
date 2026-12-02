import { createArtilleryMount } from './artilleryMount.ts';
import type { BathymetryConfig } from './bathymetry.ts';
import type { SubmarineConfig } from './config.ts';
import { createDiveDynamics, isSubmergedPhase, normalizeDepthOrder, stepDive } from './diving.ts';
import {
  DEG_TO_RAD,
  clamp,
  easedRate,
  moveToward,
  normalizeHeadingDeg,
  shortestHeadingDeltaDeg,
} from './math.ts';
import { sanitizePressureState, stepPressure } from './pressure.ts';
import { createSeabedContactState, resolveSeabedInteraction } from './seabedCollision.ts';
import { stepTorpedoSystems, toggleTorpedoDoorState } from './torpedoes.ts';
import type {
  Command,
  DiveDynamics,
  DiveState,
  SubmarineState,
  TorpedoDoorState,
} from './types.ts';
import { stepSubmarineSeaMotion, ZERO_SEA_MOTION } from './waves.ts';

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
export function sanitizeState(
  state: SubmarineState,
  config: SubmarineConfig,
  bathymetry: BathymetryConfig = config.bathymetry,
  vesselSeed = 96,
): SubmarineState {
  const { doorState, doorProgress } = sanitizeDoorState(
    state.torpedoDoorState,
    Number.isFinite(state.torpedoDoorProgress) ? state.torpedoDoorProgress : 0,
  );
  const rawAmmo = Number.isFinite(state.torpedoesRemaining)
    ? state.torpedoesRemaining
    : config.initialTorpedoes;
  const rawSternAmmo = Number.isFinite(state.sternTorpedoesRemaining)
    ? state.sternTorpedoesRemaining
    : config.initialSternTorpedoes;
  const rawCooldown = Number.isFinite(state.torpedoCooldownS) ? state.torpedoCooldownS : 0;
  const positionM = { x: state.positionM.x, z: state.positionM.z };
  const pressure = sanitizePressureState(
    state.pressure,
    Math.max(0, Number.isFinite(state.depthM) ? state.depthM : 0),
    vesselSeed,
    config.pressurePhysics,
    config.pressureHull,
  );
  const maxAllowedDepth = pressure.imploded ? Number.POSITIVE_INFINITY : config.maxDepthM;
  let depthM = clamp(Number.isFinite(state.depthM) ? state.depthM : 0, 0, maxAllowedDepth);
  const initialContact = createSeabedContactState(positionM, depthM, bathymetry);
  // Ensure initial state never starts clipped below the ocean floor.
  if (depthM > initialContact.waterDepthM) {
    depthM = initialContact.waterDepthM;
  }

  return {
    positionM,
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
    sternTorpedoesRemaining: Math.max(0, Math.round(rawSternAmmo)),
    torpedoCooldownS: Math.max(0, rawCooldown),
    dive: sanitizeDive(state.dive, depthM, config),
    pressure: sanitizePressureState(
      pressure,
      depthM,
      vesselSeed,
      config.pressurePhysics,
      config.pressureHull,
    ),
    seabedContact: state.seabedContact ?? createSeabedContactState(positionM, depthM, bathymetry),
    seaMotion: state.seaMotion ?? ZERO_SEA_MOTION,
    deckGun: state.deckGun ?? createArtilleryMount(config.deckGun),
  };
}

const finite = (value: number, fallback: number): number =>
  Number.isFinite(value) ? value : fallback;

/** Keeps a supplied dive state (finite, bounded) or derives one at rest for the depth. */
function sanitizeDive(
  dive: DiveDynamics | undefined,
  depthM: number,
  config: SubmarineConfig,
): DiveDynamics {
  const rest = createDiveDynamics(depthM, config.dive);
  if (!dive) return rest;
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
  // Catastrophic hull failure disables all boat controls permanently for this run.
  if (state.pressure?.imploded) return state;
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
      return toggleTorpedoDoorState(state, config);
    case 'launchTorpedo':
    case 'launchSternTorpedo':
    case 'setDeckGunManned':
    case 'setDeckGunAim':
    case 'fireDeckGun':
    case 'debugDeckGun':
    case 'pause':
    case 'debugSetVessel':
    case 'debugDamageVessel':
    case 'debugRespawnVessel':
    case 'debugRemoveVessel':
    case 'injectVesselEvent':
    case 'setPerceptionConfig':
    case 'triggerEncounter':
    case 'debugArtillery':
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
 * Integration is semi-implicit Euler: new speed/heading are used to move the boat,
 * followed by physical seabed contact resolution and hydrostatic pressure evaluation.
 */
export function stepSubmarine(
  state: SubmarineState,
  config: SubmarineConfig,
  dtS: number,
  timeS = 0,
  bathymetry: BathymetryConfig = config.bathymetry,
): SubmarineState {
  const prevPressure = sanitizePressureState(
    state.pressure,
    state.depthM,
    96,
    config.pressurePhysics,
    config.pressureHull,
  );
  const imploded = prevPressure.imploded;

  // On implosion, propulsion is lost rapidly and rudder steering stops.
  const rawSpeedMps = imploded
    ? moveToward(state.speedMps, 0, Math.max(config.decelerationMps2 * 3.5, 0.9) * dtS)
    : stepSpeed(state, config, dtS);
  const headingDeg = imploded ? state.headingDeg : stepHeading(state, config, rawSpeedMps, dtS);
  const turnRateDegPerS = shortestHeadingDeltaDeg(state.headingDeg, headingDeg) / dtS;

  const extraSinkAccelMps2 = imploded
    ? config.pressureHull.implodedSinkAccelMps2
    : prevPressure.flooding * config.pressureHull.floodingSinkAccelMps2;

  const vertical = stepDive(
    state.dive,
    state.depthM,
    state.targetDepthM,
    rawSpeedMps,
    turnRateDegPerS,
    config.dive,
    config.maxDepthM,
    dtS,
    {
      controlAuthority: prevPressure.controlAuthority,
      extraSinkAccelMps2,
      imploded,
    },
  );
  const periscopeExtension = imploded
    ? state.periscopeExtension
    : stepPeriscope(state, config, dtS);

  const headingRad = headingDeg * DEG_TO_RAD;
  const distanceM = rawSpeedMps * dtS;
  const positionM = {
    x: state.positionM.x + Math.sin(headingRad) * distanceM,
    z: state.positionM.z + Math.cos(headingRad) * distanceM,
  };

  // Resolve physical submarine-seabed contact (bow, stern, keel, bilge, impact damage, drag).
  const seabed = resolveSeabedInteraction(
    {
      positionM,
      headingDeg,
      speedMps: rawSpeedMps,
      depthM: vertical.depthM,
      dive: vertical.dive,
      wasGrounded: Boolean(state.seabedContact?.grounded),
      dtS,
    },
    bathymetry,
    config.seabedCollision,
  );

  // Step torpedo shutter kinematics, dive-start auto-close & operational depth auto-close.
  const prevPhase = state.dive.phase;
  const nextPhase = seabed.dive.phase;
  const diveInitiated =
    (prevPhase === 'surfaced' || prevPhase === 'surfacing') &&
    nextPhase !== 'surfaced' &&
    nextPhase !== 'surfacing';

  const torpedo = imploded
    ? {
        torpedoDoorState: state.torpedoDoorState,
        torpedoDoorProgress: state.torpedoDoorProgress,
        torpedoCooldownS: state.torpedoCooldownS,
      }
    : stepTorpedoSystems(state, config, dtS, seabed.depthM, diveInitiated);

  // Advance hydrostatic pressure, nonlinear damage, temporary stress and single-trigger implosion.
  const pressure = stepPressure(
    {
      pressure: prevPressure,
      depthM: seabed.depthM,
      positionM,
      timeS,
      externalHullDamage: seabed.hullDamage,
      dtS,
    },
    config.pressurePhysics,
    config.pressureHull,
  );

  // Deterministic surface wave attitude shared by simulation (deck gun muzzle) and rendering.
  const seaMotion = stepSubmarineSeaMotion(
    state.seaMotion ?? ZERO_SEA_MOTION,
    positionM.x,
    positionM.z,
    headingDeg,
    seabed.depthM,
    timeS,
    dtS,
    config.seaWave,
  );

  return {
    positionM,
    headingDeg,
    speedMps: seabed.speedMps,
    depthM: seabed.depthM,
    targetHeadingDeg: state.targetHeadingDeg,
    targetSpeedMps: pressure.imploded ? 0 : state.targetSpeedMps,
    targetDepthM: state.targetDepthM,
    periscopeRaised: state.periscopeRaised,
    periscopeExtension,
    torpedoDoorState: torpedo.torpedoDoorState,
    torpedoDoorProgress: torpedo.torpedoDoorProgress,
    torpedoesRemaining: state.torpedoesRemaining,
    sternTorpedoesRemaining: state.sternTorpedoesRemaining,
    torpedoCooldownS: torpedo.torpedoCooldownS,
    dive: seabed.dive,
    pressure,
    seabedContact: seabed.contact,
    seaMotion,
    ...(state.deckGun ? { deckGun: state.deckGun } : {}),
  };
}

/** Dive phase for HUD/gameplay (the state machine lives in `diving.ts`). */
export function getDiveState(state: SubmarineState): DiveState {
  return state.dive.phase;
}
