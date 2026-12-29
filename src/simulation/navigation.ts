import { createArtilleryMount } from './artilleryMount.ts';
import type { BathymetryConfig } from './bathymetry.ts';
import { sanitizeBlastDynamics, stepBlastHydrodynamics } from './blastHydrodynamics.ts';
import type { DiveConfig, SubmarineConfig } from './config.ts';
import { cancelConvoyAutopilot, IDLE_CONVOY_AUTOPILOT } from './convoyAutopilot.ts';
import { createDiveDynamics, isSubmergedPhase, normalizeDepthOrder, stepDive } from './diving.ts';
import { DEG_TO_RAD, clamp, moveToward, normalizeHeadingDeg } from './math.ts';
import { sanitizePressureState, stepPressure } from './pressure.ts';
import {
  ENGINE_ORDER_IDS,
  createPropulsionState,
  estimatedTargetSpeedMps,
  hullModel,
  orderSpeedMps,
  stepPropulsion,
  type EngineOrderId,
  type PropulsionMode,
  type PropulsionState,
} from './propulsion.ts';
import { createSeabedContactState, resolveSeabedInteraction } from './seabedCollision.ts';
import { disengageRoute, EMPTY_ROUTE, engageRoute, sanitizeRoute, stepRoute } from './route.ts';
import { STEERING_AT_REST, stepSteering, type SteeringState } from './steering.ts';
import {
  INTACT_SUBMARINE_DAMAGE,
  isPeriscopeOperational,
  stepSubmarineCombatDamage,
  submarineBallastRateScale,
  submarineBilgePumpScale,
  submarineDivingControlScale,
  submarinePeriscopeRateScale,
  submarinePressureSafetyScale,
  submarinePropulsionScale,
  submarineSteeringAuthority,
} from './submarineDamage.ts';
import { stepTorpedoSystems, toggleTorpedoDoorState } from './torpedoes.ts';
import { sanitizeTorpedoArmamentState, totalRemainingBowTorpedoes } from './torpedoSystem.ts';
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
  const torpedoSystem = sanitizeTorpedoArmamentState(
    state.torpedoSystem,
    Math.max(0, Math.round(rawAmmo)),
    Math.max(0, rawCooldown),
    config,
    state.damage,
  );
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

  const speedMps = clamp(state.speedMps, -config.maxReverseSpeedMps, config.maxSpeedSurfacedMps);
  const dive = sanitizeDive(state.dive, depthM, config);
  const propulsion = sanitizePropulsion(
    state.propulsion,
    speedMps,
    clamp(state.targetSpeedMps, -config.maxReverseSpeedMps, config.maxSpeedSurfacedMps),
    dive.phase,
    depthM,
    config,
  );

  return {
    positionM,
    headingDeg: normalizeHeadingDeg(state.headingDeg),
    speedMps,
    depthM,
    targetHeadingDeg: normalizeHeadingDeg(state.targetHeadingDeg),
    targetSpeedMps: targetSpeedFor(propulsion, dive.phase, config),
    targetDepthM: normalizeDepthOrder(state.targetDepthM, config.dive, config.maxDepthM),
    periscopeRaised: Boolean(state.periscopeRaised),
    periscopeExtension: clamp(state.periscopeExtension, 0, 1),
    torpedoDoorState: doorState,
    torpedoDoorProgress: doorProgress,
    torpedoesRemaining: totalRemainingBowTorpedoes(torpedoSystem),
    sternTorpedoesRemaining: Math.max(0, Math.round(rawSternAmmo)),
    torpedoCooldownS: torpedoSystem.launchCooldownS,
    torpedoSystem,
    dive,
    pressure: sanitizePressureState(
      pressure,
      depthM,
      vesselSeed,
      config.pressurePhysics,
      config.pressureHull,
    ),
    seabedContact: state.seabedContact ?? createSeabedContactState(positionM, depthM, bathymetry),
    seaMotion: { ...ZERO_SEA_MOTION, ...state.seaMotion },
    flak: state.flak ?? createArtilleryMount(config.flak),
    deckGun: state.deckGun ?? createArtilleryMount(config.deckGun),
    propulsion,
    steering: sanitizeSteering(state.steering, config),
    route: state.route
      ? sanitizeRoute(
          state.route.waypoints,
          state.route.activeIndex,
          state.route.engaged,
          config.route,
        )
      : EMPTY_ROUTE,
    convoyAutopilot: state.convoyAutopilot ?? IDLE_CONVOY_AUTOPILOT,
    ...(state.damage ? { damage: state.damage } : {}),
    ...(state.blastDynamics ? { blastDynamics: sanitizeBlastDynamics(state.blastDynamics) } : {}),
  };
}

const finite = (value: number, fallback: number): number =>
  Number.isFinite(value) ? value : fallback;

/** 0 surfaced at trim … 1 once the reserve-buoyancy volume (casing) is under water. */
export function hullSubmergence(depthM: number, dive: DiveConfig): number {
  return clamp((depthM - dive.surfacedDraughtM) / dive.reserveBuoyancyHeightM, 0, 1);
}

/** Diesels drive the shafts only while surfaced (same rule as the speed limit). */
export function propulsionMode(phase: DiveState): PropulsionMode {
  return isSubmergedPhase(phase) ? 'electric' : 'diesel';
}

/** Speed the current order settles at in the drive the phase allows, m/s. */
function targetSpeedFor(
  propulsion: PropulsionState,
  phase: DiveState,
  config: SubmarineConfig,
): number {
  return estimatedTargetSpeedMps(
    propulsion.engineOrder,
    propulsion.orderedSpeedMps,
    propulsionMode(phase),
    currentMaxForwardSpeedMps(phase, config),
    config.maxReverseSpeedMps,
    config.propulsion,
  );
}

/** The state's propulsion, or shafts cruising steadily at its speed toward its speed order. */
function propulsionOf(state: SubmarineState, config: SubmarineConfig): PropulsionState {
  return (
    state.propulsion ??
    createPropulsionState(
      state.speedMps,
      state.targetSpeedMps,
      propulsionMode(state.dive.phase),
      hullSubmergence(state.depthM, config.dive),
      config.propulsion,
    )
  );
}

function isEngineOrder(order: unknown): order is EngineOrderId {
  return (ENGINE_ORDER_IDS as readonly unknown[]).includes(order);
}

function sanitizePropulsion(
  propulsion: PropulsionState | undefined,
  speedMps: number,
  targetSpeedMps: number,
  phase: DiveState,
  depthM: number,
  config: SubmarineConfig,
): PropulsionState {
  const rest = createPropulsionState(
    speedMps,
    targetSpeedMps,
    propulsionMode(phase),
    hullSubmergence(depthM, config.dive),
    config.propulsion,
  );
  if (!propulsion) return rest;
  const rpmLimit = config.propulsion.dieselMaxRpm;
  return {
    ...rest,
    engineOrder: isEngineOrder(propulsion.engineOrder) ? propulsion.engineOrder : null,
    orderedSpeedMps: clamp(
      finite(propulsion.orderedSpeedMps, targetSpeedMps),
      -config.maxReverseSpeedMps,
      config.maxSpeedSurfacedMps,
    ),
    rpm: clamp(finite(propulsion.rpm, rest.rpm), -rpmLimit, rpmLimit),
    reversalHoldS: Math.max(0, finite(propulsion.reversalHoldS, 0)),
  };
}

function sanitizeSteering(
  steering: SteeringState | undefined,
  config: SubmarineConfig,
): SteeringState {
  if (!steering) return STEERING_AT_REST;
  const max = config.steering.maxRudderDeg;
  return {
    mode: steering.mode === 'manual' ? 'manual' : 'heading',
    rudderOrderDeg: clamp(finite(steering.rudderOrderDeg, 0), -max, max),
    rudderAngleDeg: clamp(finite(steering.rudderAngleDeg, 0), -max, max),
    yawRateDegPerS: finite(steering.yawRateDegPerS, 0),
    swayMps: finite(steering.swayMps, 0),
  };
}

/** Sets a new engine or speed order and the speed it is expected to settle at. */
function withPropulsionOrder(
  state: SubmarineState,
  engineOrder: EngineOrderId | null,
  orderedSpeedMps: number,
  config: SubmarineConfig,
): SubmarineState {
  const propulsion = { ...propulsionOf(state, config), engineOrder, orderedSpeedMps };
  return {
    ...state,
    propulsion,
    targetSpeedMps: targetSpeedFor(propulsion, state.dive.phase, config),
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
    bowPlaneAngle: clamp(finite(dive.bowPlaneAngle, 0), -1, 1),
    sternPlaneAngle: clamp(finite(dive.sternPlaneAngle, 0), -1, 1),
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
      return {
        ...state,
        targetHeadingDeg: normalizeHeadingDeg(command.headingDeg),
        steering: { ...(state.steering ?? STEERING_AT_REST), mode: 'heading' },
        // A course from the captain overrides both route and convoy autopilots.
        route: disengageRoute(state.route ?? EMPTY_ROUTE),
        convoyAutopilot: cancelConvoyAutopilot(state.convoyAutopilot ?? IDLE_CONVOY_AUTOPILOT),
      };
    case 'setRudder': {
      if (!Number.isFinite(command.rudderDeg)) return state;
      const max = config.steering.maxRudderDeg;
      return {
        ...state,
        // Under direct rudder the ordered course follows the boat (no stale course to return to).
        targetHeadingDeg: state.headingDeg,
        steering: {
          ...(state.steering ?? STEERING_AT_REST),
          mode: 'manual',
          rudderOrderDeg: clamp(command.rudderDeg, -max, max),
        },
        route: disengageRoute(state.route ?? EMPTY_ROUTE),
        convoyAutopilot: cancelConvoyAutopilot(state.convoyAutopilot ?? IDLE_CONVOY_AUTOPILOT),
      };
    }
    case 'setRoute': {
      const prev = state.route ?? EMPTY_ROUTE;
      return {
        ...state,
        route: sanitizeRoute(
          command.waypoints,
          command.activeIndex ?? prev.activeIndex,
          prev.engaged,
          config.route,
        ),
      };
    }
    case 'followRoute': {
      const prev = state.route ?? EMPTY_ROUTE;
      if (!command.following) {
        // Cancelled: hold the present course.
        return prev.engaged
          ? { ...state, targetHeadingDeg: state.headingDeg, route: disengageRoute(prev) }
          : state;
      }
      const route = engageRoute(prev);
      if (!route.engaged) return state;
      return {
        ...state,
        route,
        convoyAutopilot: cancelConvoyAutopilot(state.convoyAutopilot ?? IDLE_CONVOY_AUTOPILOT),
        steering: { ...(state.steering ?? STEERING_AT_REST), mode: 'heading' },
      };
    }
    case 'cancelConvoyAutopilot': {
      const prev = state.convoyAutopilot ?? IDLE_CONVOY_AUTOPILOT;
      if (prev.status !== 'active') return state;
      return {
        ...state,
        targetHeadingDeg: state.headingDeg,
        convoyAutopilot: cancelConvoyAutopilot(prev),
      };
    }
    case 'setSpeed':
      if (!Number.isFinite(command.speedMps)) return state;
      return withPropulsionOrder(
        state,
        null,
        clamp(command.speedMps, -config.maxReverseSpeedMps, config.maxSpeedSurfacedMps),
        config,
      );
    case 'setEngineOrder': {
      if (!isEngineOrder(command.order)) return state;
      const mode = propulsionMode(state.dive.phase);
      const speedMps = orderSpeedMps(command.order, mode, config.propulsion);
      return withPropulsionOrder(state, command.order, speedMps, config);
    }
    case 'setDepth': {
      if (!Number.isFinite(command.depthM)) return state;
      const targetDepthM = normalizeDepthOrder(command.depthM, config.dive, config.maxDepthM);
      // An alarm order latches until the boat settles; any surface order cancels it.
      const emergency = targetDepthM > 0 && (Boolean(command.emergency) || state.dive.emergency);
      if (targetDepthM === state.targetDepthM && emergency === state.dive.emergency) return state;
      return { ...state, targetDepthM, dive: { ...state.dive, emergency } };
    }
    case 'setPeriscope': {
      const raised = Boolean(command.raised);
      if (raised && !isPeriscopeOperational(state.damage)) return state;
      return { ...state, periscopeRaised: raised };
    }
    case 'toggleTorpedoDoor':
      return toggleTorpedoDoorState(state, config);
    case 'launchTorpedo':
    case 'launchSternTorpedo':
    case 'reportConvoyContact':
    case 'engageConvoyAutopilot':
    case 'setFlakManned':
    case 'setFlakAim':
    case 'fireFlak':
    case 'setDeckGunManned':
    case 'setDeckGunAim':
    case 'fireDeckGun':
    case 'debugDeckGun':
    case 'pause':
    case 'debugSetVessel':
    case 'debugDamageVessel':
    case 'debugStructureVessel':
    case 'debugRespawnVessel':
    case 'debugRemoveVessel':
    case 'injectVesselEvent':
    case 'setPerceptionConfig':
    case 'debugSpawnSmoke':
    case 'triggerEncounter':
    case 'debugArtillery':
    case 'debugSubmarineDamage':
    case 'debugDepthCharge':
    case 'debugAsdicPing':
    case 'debugForceContactLost':
    case 'debugSpawnEscort':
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

  // Step transient underwater blast hydrodynamic displacement, oscillations & autopilot suppression.
  const blastStep = stepBlastHydrodynamics({
    state: state.blastDynamics,
    headingDeg: state.headingDeg,
    dtS,
    flooding: prevPressure.flooding,
    hullIntegrity: prevPressure.hullIntegrity,
    imploded,
  });

  // The convoy autopilot or waypoint route pilot orders a course like the captain would
  // (the helmsman still steers it with rudders, inertia and turning circle).
  const convoyAutoHeading =
    state.convoyAutopilot?.status === 'active' ? state.convoyAutopilot.orderedHeadingDeg : null;
  const routed =
    convoyAutoHeading !== null
      ? { route: state.route ?? EMPTY_ROUTE, headingDeg: null }
      : stepRoute(state.route ?? EMPTY_ROUTE, state.positionM, config.route);
  const orderedHeadingDeg = convoyAutoHeading ?? routed.headingDeg ?? state.targetHeadingDeg;

  // Shafts and surge, then rudders and yaw (on implosion the shafts stop and steering dies).
  const submergence = hullSubmergence(state.depthM, config.dive);
  const prevSteering = state.steering ?? STEERING_AT_REST;
  const prevPropulsion = propulsionOf(state, config);
  const combatDamage = state.damage;
  const activeMode = propulsionMode(state.dive.phase);
  const enginePowerScale = submarinePropulsionScale(combatDamage, activeMode);
  const steerAuthority = submarineSteeringAuthority(combatDamage);
  const ballastRateScale = submarineBallastRateScale(combatDamage);
  const divingControlScale = submarineDivingControlScale(combatDamage);
  const surge = stepPropulsion(
    prevPropulsion,
    {
      speedMps: state.speedMps,
      targetSpeedMps: imploded ? 0 : targetSpeedFor(prevPropulsion, state.dive.phase, config),
      mode: activeMode,
      submergence,
      yawRateRadPerS: prevSteering.yawRateDegPerS * DEG_TO_RAD,
      imploded,
      powerScale: enginePowerScale,
      dtS,
    },
    config.propulsion,
  );
  const rawSpeedMps = surge.speedMps;
  const steering = stepSteering(
    prevSteering,
    {
      headingDeg: state.headingDeg,
      targetHeadingDeg: orderedHeadingDeg,
      speedMps: rawSpeedMps,
      aheadThrustFraction:
        Math.max(0, surge.propulsion.thrustN) / hullModel(config.propulsion).maxThrustN,
      submergence,
      lengthM: config.propulsion.boat.lengthOverallM,
      frozen: imploded,
      steeringAuthority: steerAuthority,
      autopilotScale: blastStep.headingAutopilotScale,
      dtS,
    },
    config.steering,
  );
  const turnRateDegPerS = steering.yawRateDegPerS;
  const headingDeg = normalizeHeadingDeg(
    state.headingDeg + turnRateDegPerS * dtS + blastStep.headingDeltaDeg,
  );

  const extraSinkAccelMps2 = imploded
    ? config.pressureHull.implodedSinkAccelMps2
    : prevPressure.flooding * config.pressureHull.floodingSinkAccelMps2;

  // Progressive loss of hydrostatic stability under severe flooding or critical hull integrity
  // (zero when dry/intact so baseline trim and depth holding remain unchanged).
  let damageListDeg = 0;
  let damageTrimDeg = 0;
  let stabilityDampingScale = 1;
  if (!imploded && (prevPressure.flooding > 0.12 || prevPressure.hullIntegrity < 0.45)) {
    const floodExcess = clamp((prevPressure.flooding - 0.12) / 0.88, 0, 1);
    const hullExcess = clamp((0.45 - prevPressure.hullIntegrity) / 0.45, 0, 1);
    const instability = clamp(floodExcess * 0.72 + hullExcess * 0.45, 0, 1);
    const lastScar = combatDamage?.scars[combatDamage.scars.length - 1];
    const listSign = lastScar && Math.abs(lastScar.localX) > 0.1 ? Math.sign(lastScar.localX) : 1;
    damageListDeg = listSign * instability * 9.5;
    damageTrimDeg = instability * 6.5;
    stabilityDampingScale = 1 - instability * 0.35;
  }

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
      controlAuthority: prevPressure.controlAuthority * divingControlScale,
      ballastRateScale,
      extraSinkAccelMps2,
      damageListDeg,
      damageTrimDeg,
      stabilityDampingScale,
      depthHoldScale: blastStep.depthHoldScale,
      imploded,
    },
  );
  const periscopeOperational = isPeriscopeOperational(combatDamage);
  const effectivePeriscopeRaised = periscopeOperational ? state.periscopeRaised : false;
  const periscopeRateScale = periscopeOperational
    ? submarinePeriscopeRateScale(combatDamage)
    : 0.55;
  const periscopeExtension = imploded
    ? state.periscopeExtension
    : stepPeriscope(
        effectivePeriscopeRaised === state.periscopeRaised
          ? state
          : { ...state, periscopeRaised: effectivePeriscopeRaised },
        config,
        dtS * periscopeRateScale,
      );

  // Surge along the heading plus sway to starboard (+X at heading 0) plus transient blast drift.
  const headingRad = headingDeg * DEG_TO_RAD;
  const sin = Math.sin(headingRad);
  const cos = Math.cos(headingRad);
  const positionM = {
    x:
      state.positionM.x +
      (sin * rawSpeedMps + cos * steering.swayMps) * dtS +
      blastStep.worldDeltaX,
    z:
      state.positionM.z +
      (cos * rawSpeedMps - sin * steering.swayMps) * dtS +
      blastStep.worldDeltaZ,
  };
  // Integrate transient blast vertical drift cleanly without lifting above sea level.
  const displacedDepthM =
    blastStep.depthDeltaM !== 0
      ? Math.max(
          vertical.dive.phase === 'surfaced' ? config.dive.surfacedDraughtM * 0.65 : 0,
          vertical.depthM + blastStep.depthDeltaM,
        )
      : vertical.depthM;

  // Resolve physical submarine-seabed contact (bow, stern, keel, bilge, impact damage, drag).
  const seabed = resolveSeabedInteraction(
    {
      positionM,
      headingDeg,
      speedMps: rawSpeedMps,
      depthM: displacedDepthM,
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

  // Advance combat fires, surface smoke, and pressure-scaled hull-breach flooding.
  const damageStep = stepSubmarineCombatDamage(combatDamage, seabed.depthM, dtS, timeS);
  const nextDamage =
    combatDamage !== undefined || damageStep.damage !== INTACT_SUBMARINE_DAMAGE
      ? damageStep.damage
      : undefined;

  // Advance hydrostatic pressure, nonlinear damage, temporary stress and single-trigger implosion.
  const pressure = stepPressure(
    {
      pressure: prevPressure,
      depthM: seabed.depthM,
      positionM,
      timeS,
      externalHullDamage: seabed.hullDamage + damageStep.fireHullDamage,
      externalFloodRatePerS: damageStep.effectiveLeakRatePerS,
      safetyMarginScale: submarinePressureSafetyScale(nextDamage),
      bilgePumpScale: submarineBilgePumpScale(nextDamage),
      externalDamageCause: seabed.hullDamage > 0 ? 'seabedImpact' : 'gunfire',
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
    // Under direct rudder the ordered course follows the boat.
    targetHeadingDeg: steering.mode === 'manual' ? headingDeg : orderedHeadingDeg,
    targetSpeedMps: pressure.imploded
      ? 0
      : targetSpeedFor(surge.propulsion, seabed.dive.phase, config),
    targetDepthM: state.targetDepthM,
    periscopeRaised: effectivePeriscopeRaised,
    periscopeExtension,
    torpedoDoorState: torpedo.torpedoDoorState,
    torpedoDoorProgress: torpedo.torpedoDoorProgress,
    torpedoesRemaining: state.torpedoesRemaining,
    sternTorpedoesRemaining: state.sternTorpedoesRemaining,
    torpedoCooldownS: torpedo.torpedoCooldownS,
    ...(state.torpedoSystem ? { torpedoSystem: state.torpedoSystem } : {}),
    dive: seabed.dive,
    pressure,
    seabedContact: seabed.contact,
    seaMotion,
    ...(state.flak ? { flak: state.flak } : {}),
    ...(state.deckGun ? { deckGun: state.deckGun } : {}),
    propulsion: surge.propulsion,
    steering,
    route: routed.route,
    ...(state.convoyAutopilot ? { convoyAutopilot: state.convoyAutopilot } : {}),
    ...(nextDamage ? { damage: nextDamage } : {}),
    ...(state.blastDynamics !== undefined || blastStep.state.phase !== 'idle'
      ? { blastDynamics: blastStep.state }
      : {}),
  };
}

/** Dive phase for HUD/gameplay (the state machine lives in `diving.ts`). */
export function getDiveState(state: SubmarineState): DiveState {
  return state.dive.phase;
}
