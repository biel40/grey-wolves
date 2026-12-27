import {
  DEFAULT_SUBMARINE_CONFIG,
  DEFAULT_TORPEDO_TRAJECTORY_CONFIG,
  type SubmarineConfig,
  type TorpedoTrajectoryConfig,
} from './config.ts';
import { DEG_TO_RAD, clamp, moveToward, normalizeHeadingDeg } from './math.ts';
import { applyShipHit, testSegmentShipCollision } from './ships.ts';
import { areTorpedoTubesOperational, submarineTorpedoTubeScale } from './submarineDamage.ts';
import {
  applyGlobalLaunchCooldown,
  commitBowTubeLaunch,
  createTorpedoArmamentState,
  effectiveMaxTorpedoDepthM,
  effectiveTorpedoLaunchIntervalS,
  findNextReadyBowTube,
  isBowAmmoCompletelyDepleted,
  totalRemainingBowTorpedoes,
  type TorpedoTubeId,
} from './torpedoSystem.ts';
import type {
  ImpactEvent,
  NavalShipState,
  SubmarineState,
  TorpedoDoorState,
  TorpedoPhase,
  TorpedoState,
} from './types.ts';

/** Resolves the active torpedo trajectory config with safe fallback to defaults. */
export function resolveTorpedoTrajectoryConfig(
  config: Partial<Pick<SubmarineConfig, 'torpedoTrajectory'>> = DEFAULT_SUBMARINE_CONFIG,
): TorpedoTrajectoryConfig {
  return config.torpedoTrajectory ?? DEFAULT_TORPEDO_TRAJECTORY_CONFIG;
}

/** World-space position and bore axis of a submarine torpedo tube muzzle. */
export interface SubmarineTubeWorldPose {
  readonly x: number;
  readonly z: number;
  readonly depthM: number;
  readonly headingDeg: number;
  /** Bore pitch angle in radians (+ = nose down, - = nose up; Babylon convention). */
  readonly pitchRad: number;
  readonly dirX: number;
  readonly dirY: number;
  readonly dirZ: number;
}

/**
 * Computes the exact 3D world position and firing axis of the given submarine torpedo tube,
 * respecting position, keel depth, heading, trim pitch, heel roll and surface wave motion
 * using the same intrinsic Y-X-Z Euler convention as the 3D U-boat model.
 */
export function computeSubmarineTubeWorldPose(
  submarine: SubmarineState,
  config: SubmarineConfig,
  tubeIndex: 1 | 2 | 3 | 4 | 5,
): SubmarineTubeWorldPose {
  const isStern = tubeIndex === 5;
  const bowSlot = tubeIndex - 1;
  const isLowerBow = !isStern && bowSlot >= 2;
  const sideSign = isStern ? 0 : bowSlot % 2 === 0 ? 1 : -1;

  const lx = sideSign * (isLowerBow ? config.lowerTorpedoTubeLateralM : config.torpedoTubeLateralM);
  const depthOffset = isStern
    ? config.sternTorpedoTubeDepthOffsetM
    : isLowerBow
      ? config.lowerTorpedoTubeDepthOffsetM
      : config.torpedoTubeDepthOffsetM;
  const ly = -depthOffset;
  const lz = isStern
    ? config.sternTorpedoTubeForwardM
    : isLowerBow
      ? config.lowerTorpedoTubeForwardM
      : config.torpedoTubeForwardM;

  const subHeadingRad = submarine.headingDeg * DEG_TO_RAD;
  const subPitchRad =
    (submarine.dive?.pitchDeg ?? 0) * DEG_TO_RAD + (submarine.seaMotion?.pitchRad ?? 0);
  // Simulation dive.rollDeg: + = starboard down; Babylon/world rollRad: + = starboard up.
  const subRollRad =
    -(submarine.dive?.rollDeg ?? 0) * DEG_TO_RAD + (submarine.seaMotion?.rollRad ?? 0);
  const heaveM = submarine.seaMotion?.heaveM ?? 0;

  const sinH = Math.sin(subHeadingRad);
  const cosH = Math.cos(subHeadingRad);
  const sinP = Math.sin(subPitchRad);
  const cosP = Math.cos(subPitchRad);
  const sinR = Math.sin(subRollRad);
  const cosR = Math.cos(subRollRad);

  // Intrinsic Y-X-Z rotation: Roll(Z) -> Pitch(X) -> Yaw(Y).
  const x1 = lx * cosR - ly * sinR;
  const y1 = lx * sinR + ly * cosR;
  const z1 = lz;

  const x2 = x1;
  const y2 = y1 * cosP - z1 * sinP;
  const z2 = y1 * sinP + z1 * cosP;

  const worldDx = x2 * cosH + z2 * sinH;
  const worldDy = y2;
  const worldDz = -x2 * sinH + z2 * cosH;

  const effectiveKeelDepthM = Math.max(config.dive.surfacedDraughtM, submarine.depthM);
  const depthM = effectiveKeelDepthM - config.dive.surfacedDraughtM - heaveM - worldDy;

  // Local firing bore axis: (0, 0, +1) for bow tubes, (0, 0, -1) for stern Tube V.
  const localDirZ = isStern ? -1 : 1;
  const dirX = localDirZ * cosP * sinH;
  const dirY = -localDirZ * sinP;
  const dirZ = localDirZ * cosP * cosH;
  const headingDeg = isStern
    ? normalizeHeadingDeg(submarine.headingDeg + 180)
    : normalizeHeadingDeg(submarine.headingDeg);
  // +pitchRad = nose down (dirY < 0), -pitchRad = nose up (dirY > 0).
  const pitchRad = clamp(-Math.asin(clamp(dirY, -0.95, 0.95)), -0.55, 0.55);

  return {
    x: submarine.positionM.x + worldDx,
    z: submarine.positionM.z + worldDz,
    depthM,
    headingDeg,
    pitchRad,
    dirX,
    dirY,
    dirZ,
  };
}

/**
 * Single authoritative check for the submarine's torpedo operational depth restriction.
 * Uses actual simulated keel depth (never ordered/target depth).
 */
export function isTorpedoDepthExceeded(
  depthM: number,
  config: Pick<SubmarineConfig, 'maxTorpedoOperationalDepth'> &
    Partial<Pick<SubmarineConfig, 'torpedoArmament'>> = DEFAULT_SUBMARINE_CONFIG,
): boolean {
  return depthM >= effectiveMaxTorpedoDepthM(config);
}

/**
 * Initiates opening or closing the outer torpedo shutters.
 * Opening is rejected at or below `maxTorpedoOperationalDepth`.
 * Requests during OPENING or CLOSING are ignored to prevent overlapping or
 * contradictory animations.
 */
export function toggleTorpedoDoorState(
  state: SubmarineState,
  config: Pick<SubmarineConfig, 'maxTorpedoOperationalDepth'> = DEFAULT_SUBMARINE_CONFIG,
): SubmarineState {
  if (state.torpedoDoorState === 'CLOSED') {
    if (isTorpedoDepthExceeded(state.depthM, config)) return state;
    if (!areTorpedoTubesOperational(state.damage)) return state;
    return { ...state, torpedoDoorState: 'OPENING' };
  }
  if (state.torpedoDoorState === 'OPEN') {
    return { ...state, torpedoDoorState: 'CLOSING' };
  }
  return state;
}

/**
 * Advances the torpedo shutter animation and launch cooldown by one step.
 * If `forceClose` is true (e.g. a dive was just initiated) or the actual simulated depth reaches
 * or exceeds `maxTorpedoOperationalDepth` while doors are OPEN or OPENING, automatically initiates
 * CLOSING from the current progress.
 * Doors are never automatically reopened when ascending back above the threshold.
 */
export function stepTorpedoSystems(
  state: SubmarineState,
  config: SubmarineConfig,
  dtS: number,
  currentDepthM = state.depthM,
  forceClose = false,
): {
  readonly torpedoDoorState: TorpedoDoorState;
  readonly torpedoDoorProgress: number;
  readonly torpedoCooldownS: number;
} {
  let doorState = state.torpedoDoorState;
  let progress = state.torpedoDoorProgress;
  const openRate =
    config.torpedoDoorOpenDurationS > 0
      ? 1 / config.torpedoDoorOpenDurationS
      : config.torpedoDoorRatePerS;
  const closeRate =
    config.torpedoDoorCloseDurationS > 0
      ? 1 / config.torpedoDoorCloseDurationS
      : config.torpedoDoorRatePerS;

  const tubeScale = submarineTorpedoTubeScale(state.damage);
  const effectiveOpenRate = openRate * (tubeScale > 0 ? tubeScale : 0);
  const effectiveCloseRate = closeRate * Math.max(0.25, tubeScale);

  if (
    (forceClose || isTorpedoDepthExceeded(currentDepthM, config)) &&
    (doorState === 'OPEN' || doorState === 'OPENING')
  ) {
    doorState = 'CLOSING';
  }

  if (doorState === 'OPENING') {
    if (effectiveOpenRate > 0) {
      progress = clamp(moveToward(progress, 1, effectiveOpenRate * dtS), 0, 1);
      if (progress >= 1) {
        progress = 1;
        doorState = 'OPEN';
      }
    }
  } else if (doorState === 'CLOSING') {
    progress = clamp(moveToward(progress, 0, effectiveCloseRate * dtS), 0, 1);
    if (progress <= 0) {
      progress = 0;
      doorState = 'CLOSED';
    }
  } else if (doorState === 'OPEN') {
    progress = 1;
  } else {
    progress = 0;
  }

  const cooldownScale = Math.max(0.35, tubeScale);
  const rawCooldown = state.torpedoCooldownS - dtS * cooldownScale;
  const torpedoCooldownS = rawCooldown <= 1e-9 ? 0 : rawCooldown;
  return { torpedoDoorState: doorState, torpedoDoorProgress: progress, torpedoCooldownS };
}

export type TorpedoLaunchBlockReason =
  'depthBlocked' | 'tubesDisabled' | 'doorsNotOpen' | 'cooldown' | 'noTubeReady' | 'ammoDepleted';

export type TorpedoLaunchCheck =
  | { readonly allowed: true; readonly tubeId: TorpedoTubeId }
  | { readonly allowed: false; readonly reason: TorpedoLaunchBlockReason };

/**
 * Single authoritative launch eligibility evaluator for bow and stern torpedo banks.
 * Checks depth limit, damage state, outer doors, global interval, and individual tube readiness.
 */
export function evaluateTorpedoLaunch(
  state: SubmarineState,
  config: Pick<SubmarineConfig, 'maxTorpedoOperationalDepth'> &
    Partial<Pick<SubmarineConfig, 'torpedoArmament'>> = DEFAULT_SUBMARINE_CONFIG,
  tube: 'bow' | 'stern' = 'bow',
): TorpedoLaunchCheck {
  if (isTorpedoDepthExceeded(state.depthM, config)) {
    return { allowed: false, reason: 'depthBlocked' };
  }
  if (!areTorpedoTubesOperational(state.damage)) {
    return { allowed: false, reason: 'tubesDisabled' };
  }
  if (tube === 'bow' && state.torpedoSystem) {
    const allDisabled = state.torpedoSystem.bowTubes.every((slot) => slot.state === 'DISABLED');
    if (allDisabled) return { allowed: false, reason: 'tubesDisabled' };
  }
  if (state.torpedoDoorState !== 'OPEN') {
    return { allowed: false, reason: 'doorsNotOpen' };
  }
  const cooldownS = state.torpedoSystem
    ? state.torpedoSystem.launchCooldownS
    : state.torpedoCooldownS;
  if (cooldownS > 1e-9) {
    return { allowed: false, reason: 'cooldown' };
  }
  if (tube === 'stern') {
    if (state.sternTorpedoesRemaining <= 0) {
      return { allowed: false, reason: 'ammoDepleted' };
    }
    return { allowed: true, tubeId: 5 };
  }
  if (state.torpedoSystem) {
    const readyTube = findNextReadyBowTube(state.torpedoSystem);
    if (!readyTube) {
      return {
        allowed: false,
        reason: isBowAmmoCompletelyDepleted(state.torpedoSystem) ? 'ammoDepleted' : 'noTubeReady',
      };
    }
    return { allowed: true, tubeId: readyTube.id };
  }
  if (state.torpedoesRemaining <= 0) {
    return { allowed: false, reason: 'ammoDepleted' };
  }
  return { allowed: true, tubeId: 1 };
}

/**
 * True only when the submarine is above `maxTorpedoOperationalDepth`, exterior torpedo doors
 * are fully OPEN, at least one bow tube is READY, and the global launch interval has elapsed.
 */
export function canLaunchTorpedo(
  state: SubmarineState,
  config: Pick<SubmarineConfig, 'maxTorpedoOperationalDepth'> &
    Partial<Pick<SubmarineConfig, 'torpedoArmament'>> = DEFAULT_SUBMARINE_CONFIG,
): boolean {
  return evaluateTorpedoLaunch(state, config, 'bow').allowed;
}

/**
 * True only when the submarine is above `maxTorpedoOperationalDepth`, exterior torpedo doors
 * are fully OPEN, stern Tube V ammo remains, and launch cooldown has elapsed.
 */
export function canLaunchSternTorpedo(
  state: SubmarineState,
  config: Pick<SubmarineConfig, 'maxTorpedoOperationalDepth'> &
    Partial<Pick<SubmarineConfig, 'torpedoArmament'>> = DEFAULT_SUBMARINE_CONFIG,
): boolean {
  return evaluateTorpedoLaunch(state, config, 'stern').allowed;
}

/**
 * Computes world launch coordinates from the submarine's model-aligned bow or stern tube
 * attachment point and creates a new underwater torpedo entity, atomically updating the
 * authoritative tube state and finite ammunition inventory.
 */
export function createLaunchedTorpedo(
  id: number,
  submarine: SubmarineState,
  config: SubmarineConfig,
  tube: 'bow' | 'stern' = 'bow',
  ownerId?: string,
): { readonly submarine: SubmarineState; readonly torpedo: TorpedoState } {
  const isStern = tube === 'stern';
  const currentSystem =
    submarine.torpedoSystem ??
    createTorpedoArmamentState(config, submarine.torpedoesRemaining, submarine.damage);
  let nextSystem = currentSystem;
  let tubeIndex: 1 | 2 | 3 | 4 | 5 = 5;

  if (isStern) {
    nextSystem = applyGlobalLaunchCooldown(currentSystem, config);
    tubeIndex = 5;
  } else {
    const committed = commitBowTubeLaunch(currentSystem, config);
    if (committed) {
      nextSystem = committed.system;
      tubeIndex = committed.tubeId;
    } else {
      // Defensive fallback if called directly without checking `canLaunchTorpedo`.
      const firedBowCount = Math.max(0, config.initialTorpedoes - submarine.torpedoesRemaining);
      tubeIndex = ((firedBowCount % 4) + 1) as 1 | 2 | 3 | 4;
    }
  }

  const bowSlot = tubeIndex - 1;
  const tubeSide: TorpedoState['tubeSide'] = isStern
    ? 'stern'
    : bowSlot % 2 === 0
      ? 'starboard'
      : 'port';

  const traj = resolveTorpedoTrajectoryConfig(config);
  const muzzle = computeSubmarineTubeWorldPose(submarine, config, tubeIndex);
  const spawnDepthM = Math.max(traj.minSafeDepthM, muzzle.depthM);
  const targetDepthM = Math.max(traj.minSafeDepthM, config.torpedoRunDepthM);
  // If a shallow surfaced tube momentarily points upward at the water surface, prevent an air launch.
  const initialPitchRad =
    spawnDepthM <= traj.minSafeDepthM + 0.08 && muzzle.pitchRad < 0 ? 0 : muzzle.pitchRad;
  const initialSpeedMps = isStern
    ? clamp(
        config.torpedoEjectSpeedMps - Math.max(0, submarine.speedMps) * 0.25,
        3,
        config.torpedoCruiseSpeedMps,
      )
    : clamp(
        Math.max(0, submarine.speedMps) + config.torpedoEjectSpeedMps,
        config.torpedoEjectSpeedMps,
        config.torpedoCruiseSpeedMps,
      );

  const torpedo: TorpedoState = {
    id,
    ...(ownerId ? { ownerId } : {}),
    positionM: { x: muzzle.x, z: muzzle.z },
    depthM: spawnDepthM,
    targetDepthM,
    headingDeg: muzzle.headingDeg,
    speedMps: initialSpeedMps,
    ageS: 0,
    maxLifetimeS: config.torpedoMaxLifetimeS,
    distanceTravelledM: 0,
    maxRangeM: config.torpedoMaxRangeM,
    tubeSide,
    tubeIndex,
    // Historical U 96 load mix: G7a steam torpedoes in bow tubes, G7e electric in stern Tube V.
    torpedoType: isStern ? 'G7e' : 'G7a',
    powerFraction: 0,
    phase: 'EJECTING',
    pitchRad: initialPitchRad,
    verticalSpeedMps: initialSpeedMps * Math.sin(initialPitchRad),
    ejectDistanceM: 0,
    launchPitchRad: initialPitchRad,
    launchPlatformSpeedMps: isStern ? -submarine.speedMps : submarine.speedMps,
  };

  const launchCooldownS = isStern
    ? effectiveTorpedoLaunchIntervalS(config)
    : nextSystem.launchCooldownS;
  const nextSubmarine: SubmarineState = {
    ...submarine,
    torpedoesRemaining: isStern
      ? submarine.torpedoesRemaining
      : totalRemainingBowTorpedoes(nextSystem),
    sternTorpedoesRemaining: isStern
      ? Math.max(0, submarine.sternTorpedoesRemaining - 1)
      : submarine.sternTorpedoesRemaining,
    torpedoCooldownS: launchCooldownS,
    torpedoSystem: nextSystem,
  };

  return { submarine: nextSubmarine, torpedo };
}

export interface TorpedoStepResult {
  readonly torpedoes: readonly TorpedoState[];
  readonly ships: readonly NavalShipState[];
  readonly impacts: readonly ImpactEvent[];
  readonly nextImpactId: number;
  /** Torpedoes that transitioned to `IMPACTED` or `EXPIRED` during this step. */
  readonly terminated?: readonly TorpedoState[];
}

/**
 * Advances active torpedoes through their hydrodynamic 5-state lifecycle
 * (`EJECTING` -> `ADJUSTING_DEPTH` -> `CRUISING` -> `IMPACTED` / `EXPIRED`),
 * checks 3D swept collisions against surface ships at the torpedo's true depth,
 * applies damage states, records impact events, and prunes terminated entities.
 */
export function stepTorpedoes(
  torpedoes: readonly TorpedoState[],
  ships: readonly NavalShipState[],
  previousImpacts: readonly ImpactEvent[],
  timeS: number,
  dtS: number,
  config: SubmarineConfig,
  nextImpactId: number,
): TorpedoStepResult {
  // Retain recent impact events within the configured retention period.
  const retainedImpacts: ImpactEvent[] = [];
  for (let i = 0; i < previousImpacts.length; i++) {
    const ev = previousImpacts[i];
    if (ev && timeS - ev.timeS <= config.impactRetentionS) {
      retainedImpacts.push(ev);
    }
  }

  if (torpedoes.length === 0) {
    return {
      torpedoes,
      ships,
      impacts:
        retainedImpacts.length === previousImpacts.length ? previousImpacts : retainedImpacts,
      nextImpactId,
    };
  }

  const traj = resolveTorpedoTrajectoryConfig(config);
  const maxSubstepS = Math.max(1 / 240, Math.min(0.05, traj.maxSubstepS));
  const subSteps = Math.max(1, Math.ceil(dtS / maxSubstepS));
  const subDt = dtS / subSteps;

  const minSafeDepthM = Math.max(0.4, traj.minSafeDepthM);
  const surfaceBufferM = Math.max(0.1, traj.surfaceSafetyBufferM);
  const maxAscentPitchRad = clamp(traj.maxAscentPitchDeg, 2, 35) * DEG_TO_RAD;
  const maxDivePitchRad = clamp(traj.maxDivePitchDeg, 2, 35) * DEG_TO_RAD;
  const maxSinAscent = Math.sin(maxAscentPitchRad);
  const maxSinDive = Math.sin(maxDivePitchRad);
  const maxPitchRateRadPerS = Math.max(0.05, traj.maxPitchRateDegPerS * DEG_TO_RAD);
  const pitchSettleRad = Math.max(0.002, traj.pitchSettleToleranceDeg * DEG_TO_RAD);
  const pitchExpBlend = 1 - Math.exp(-Math.max(0.1, traj.pitchResponsePerS) * subDt);
  const maxDepthRate = Math.max(0.1, config.torpedoDepthRateMps);
  const cruiseCorrectionPitchRad = 2.0 * DEG_TO_RAD;

  let currentShips = ships;
  let impactId = nextImpactId;
  const surviving: TorpedoState[] = [];
  let terminated: TorpedoState[] | null = null;

  for (let i = 0; i < torpedoes.length; i++) {
    const torp = torpedoes[i];
    if (!torp) continue;
    if (torp.phase === 'IMPACTED' || torp.phase === 'EXPIRED') {
      terminated ??= [];
      terminated.push(torp);
      continue;
    }

    const rad = torp.headingDeg * DEG_TO_RAD;
    const sinH = Math.sin(rad);
    const cosH = Math.cos(rad);
    const safeTargetDepthM = Math.max(minSafeDepthM, torp.targetDepthM);

    let x = torp.positionM.x;
    let z = torp.positionM.z;
    let depthM = Math.max(minSafeDepthM, torp.depthM);
    let speedMps = torp.speedMps;
    let ageS = torp.ageS;
    let distanceTravelledM = torp.distanceTravelledM;
    let ejectDistanceM =
      torp.ejectDistanceM ?? (ageS >= traj.ejectionDurationS ? traj.ejectionClearanceM : 0);
    const launchPlatformSpeedMps = torp.launchPlatformSpeedMps ?? 0;
    let pitchRad = torp.pitchRad ?? 0;
    let phase: TorpedoPhase =
      torp.phase ?? (ageS >= traj.ejectionDurationS ? 'ADJUSTING_DEPTH' : 'EJECTING');
    let powerFraction =
      torp.powerFraction ??
      (config.torpedoPowerRampS > 0 ? clamp(ageS / config.torpedoPowerRampS, 0, 1) : 1);
    let verticalSpeedMps = speedMps * Math.sin(pitchRad);

    let hitTerminated = false;
    let expiredTerminated = false;

    for (let step = 0; step < subSteps; step++) {
      ageS += subDt;
      if (ageS > torp.maxLifetimeS) {
        phase = 'EXPIRED';
        expiredTerminated = true;
        break;
      }

      // Propulsion & warhead arming ramp progressively to 100% power over `torpedoPowerRampS`.
      powerFraction =
        config.torpedoPowerRampS > 0 ? clamp(ageS / config.torpedoPowerRampS, 0, 1) : 1;
      const effectiveAccel = config.torpedoAccelerationMps2 * (0.45 + 0.55 * powerFraction);
      speedMps = moveToward(speedMps, config.torpedoCruiseSpeedMps, effectiveAccel * subDt);

      const prevPitchRad = pitchRad;

      // 1. Evaluate phase transitions & hydrodynamic pitch guidance.
      if (phase === 'EJECTING') {
        // Keep the torpedo travelling cleanly along its 3D bore axis while exiting the tube,
        // applying only the surface-proximity guard if a surfaced bow-up launch nears the surface.
        if (depthM < minSafeDepthM + surfaceBufferM && pitchRad < 0) {
          const guard = clamp((depthM - minSafeDepthM) / surfaceBufferM, 0, 1);
          const safePitch = pitchRad * guard;
          const maxStep = maxPitchRateRadPerS * subDt;
          pitchRad += clamp((safePitch - pitchRad) * pitchExpBlend, -maxStep, maxStep);
        }
        if (ejectDistanceM >= traj.ejectionClearanceM || ageS >= traj.ejectionDurationS) {
          const depthErr = Math.abs(safeTargetDepthM - depthM);
          const vVert = Math.abs(speedMps * Math.sin(pitchRad));
          phase =
            depthErr <= traj.depthSettleToleranceM &&
            Math.abs(pitchRad) <= pitchSettleRad &&
            vVert <= traj.verticalSpeedSettleMps
              ? 'CRUISING'
              : 'ADJUSTING_DEPTH';
        }
      }

      if (phase === 'ADJUSTING_DEPTH') {
        const depthError = safeTargetDepthM - depthM;
        const desiredVerticalSpeed = clamp(
          depthError * traj.depthGainPerS,
          -maxDepthRate,
          maxDepthRate,
        );
        const safeSpeed = Math.max(speedMps, 2.5);
        let desiredPitchRad = Math.asin(
          clamp(desiredVerticalSpeed / safeSpeed, -maxSinAscent, maxSinDive),
        );

        // Surface-proximity safety guard: smoothly suppress upward pitch near the waterline.
        if (depthM < minSafeDepthM + surfaceBufferM && desiredPitchRad < 0) {
          const guard = clamp((depthM - minSafeDepthM) / surfaceBufferM, 0, 1);
          desiredPitchRad *= guard;
        }

        const maxStep = maxPitchRateRadPerS * subDt;
        pitchRad += clamp((desiredPitchRad - pitchRad) * pitchExpBlend, -maxStep, maxStep);

        const nextVert = speedMps * Math.sin(pitchRad);
        if (
          Math.abs(depthError) <= traj.depthSettleToleranceM &&
          Math.abs(pitchRad) <= pitchSettleRad &&
          Math.abs(nextVert) <= traj.verticalSpeedSettleMps
        ) {
          phase = 'CRUISING';
        }
      } else if (phase === 'CRUISING') {
        const depthError = safeTargetDepthM - depthM;
        if (Math.abs(depthError) > traj.depthSettleToleranceM * 1.6) {
          phase = 'ADJUSTING_DEPTH';
        } else {
          const safeSpeed = Math.max(speedMps, 2.5);
          const tinyPitch = clamp(
            (depthError * traj.depthGainPerS) / safeSpeed,
            -cruiseCorrectionPitchRad,
            cruiseCorrectionPitchRad,
          );
          const maxStep = maxPitchRateRadPerS * subDt;
          pitchRad += clamp((tinyPitch - pitchRad) * pitchExpBlend, -maxStep, maxStep);
          if (Math.abs(depthError) < 1e-3 && Math.abs(pitchRad) < 1e-4) {
            pitchRad = 0;
            depthM = safeTargetDepthM;
          }
        }
      }

      // 2. Integrate 3D velocity vector (orientation is strictly tangent to trajectory).
      const midPitch = 0.5 * (prevPitchRad + pitchRad);
      const stepDist3D = speedMps * subDt;
      const horizDist = stepDist3D * Math.cos(midPitch);
      const deltaDepth = stepDist3D * Math.sin(midPitch);
      const nextX = x + sinH * horizDist;
      const nextZ = z + cosH * horizDist;
      let nextDepthM = depthM + deltaDepth;

      // Hard non-breach water surface guard.
      if (nextDepthM < minSafeDepthM) {
        nextDepthM = minSafeDepthM;
        if (pitchRad < 0) pitchRad = 0;
      }

      // 3. Swept 3D segment collision against all ships along this substep.
      let bestShipIndex = -1;
      let bestHit: ReturnType<typeof testSegmentShipCollision> = null;
      for (let s = 0; s < currentShips.length; s++) {
        const ship = currentShips[s];
        if (!ship) continue;
        const hit = testSegmentShipCollision(
          x,
          z,
          nextX,
          nextZ,
          depthM,
          config.torpedoRadiusM,
          ship,
          nextDepthM,
        );
        if (hit && (bestHit === null || hit.t < bestHit.t)) {
          bestHit = hit;
          bestShipIndex = s;
        }
      }

      if (bestHit !== null && bestShipIndex >= 0) {
        const hitDepthM = bestHit.depthM ?? depthM + (nextDepthM - depthM) * bestHit.t;
        const struck = currentShips[bestShipIndex];
        if (struck) {
          const impactPower =
            config.torpedoMinPowerFraction + (1 - config.torpedoMinPowerFraction) * powerFraction;
          const updatedShip = applyShipHit(
            struck,
            bestHit.localX,
            undefined,
            impactPower,
            timeS,
            bestHit.localZ,
            hitDepthM,
            bestHit.localY,
          );
          if (currentShips === ships) currentShips = [...ships];
          (currentShips as NavalShipState[])[bestShipIndex] = updatedShip;
          retainedImpacts.push({
            id: impactId++,
            timeS,
            torpedoId: torp.id,
            ...(torp.ownerId ? { ownerId: torp.ownerId } : {}),
            targetId: struck.id,
            positionM: { x: bestHit.worldX, z: bestHit.worldZ },
            depthM: hitDepthM,
            localX: bestHit.localX,
            localZ: bestHit.localZ,
            powerFraction: impactPower,
          });
        }
        x = bestHit.worldX;
        z = bestHit.worldZ;
        depthM = hitDepthM;
        verticalSpeedMps = speedMps * Math.sin(pitchRad);
        phase = 'IMPACTED';
        hitTerminated = true;
        break;
      }

      x = nextX;
      z = nextZ;
      depthM = nextDepthM;
      verticalSpeedMps = speedMps * Math.sin(pitchRad);
      distanceTravelledM += stepDist3D;
      if (phase === 'EJECTING') {
        const relClearanceSpeed = Math.max(1.5, speedMps - launchPlatformSpeedMps);
        ejectDistanceM += relClearanceSpeed * subDt;
      }

      if (distanceTravelledM >= torp.maxRangeM) {
        phase = 'EXPIRED';
        expiredTerminated = true;
        break;
      }
    }

    const updatedTorp: TorpedoState = {
      ...torp,
      positionM: { x, z },
      depthM,
      speedMps,
      ageS,
      distanceTravelledM,
      powerFraction,
      phase,
      pitchRad,
      verticalSpeedMps,
      ejectDistanceM,
    };

    if (hitTerminated || expiredTerminated) {
      terminated ??= [];
      terminated.push(updatedTorp);
      continue;
    }

    surviving.push(updatedTorp);
  }

  return {
    torpedoes: surviving,
    ships: currentShips,
    impacts: retainedImpacts,
    nextImpactId: impactId,
    ...(terminated ? { terminated } : {}),
  };
}
