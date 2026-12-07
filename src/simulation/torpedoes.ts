import { DEFAULT_SUBMARINE_CONFIG, type SubmarineConfig } from './config.ts';
import { DEG_TO_RAD, clamp, moveToward, normalizeHeadingDeg } from './math.ts';
import { applyShipHit, testSegmentShipCollision } from './ships.ts';
import { areTorpedoTubesOperational, submarineTorpedoTubeScale } from './submarineDamage.ts';
import type {
  ImpactEvent,
  NavalShipState,
  SubmarineState,
  TorpedoDoorState,
  TorpedoState,
} from './types.ts';

/**
 * Single authoritative check for the submarine's torpedo operational depth restriction.
 * Uses actual simulated keel depth (never ordered/target depth).
 */
export function isTorpedoDepthExceeded(
  depthM: number,
  config: Pick<SubmarineConfig, 'maxTorpedoOperationalDepth'> = DEFAULT_SUBMARINE_CONFIG,
): boolean {
  return depthM >= config.maxTorpedoOperationalDepth;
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
  const torpedoCooldownS = Math.max(0, state.torpedoCooldownS - dtS * cooldownScale);
  return { torpedoDoorState: doorState, torpedoDoorProgress: progress, torpedoCooldownS };
}

/**
 * True only when the submarine is above `maxTorpedoOperationalDepth`, exterior torpedo doors
 * are fully OPEN, bow ammo remains, and launch cooldown has elapsed.
 */
export function canLaunchTorpedo(
  state: SubmarineState,
  config: Pick<SubmarineConfig, 'maxTorpedoOperationalDepth'> = DEFAULT_SUBMARINE_CONFIG,
): boolean {
  return (
    !isTorpedoDepthExceeded(state.depthM, config) &&
    areTorpedoTubesOperational(state.damage) &&
    state.torpedoDoorState === 'OPEN' &&
    state.torpedoesRemaining > 0 &&
    state.torpedoCooldownS <= 0
  );
}

/**
 * True only when the submarine is above `maxTorpedoOperationalDepth`, exterior torpedo doors
 * are fully OPEN, stern Tube V ammo remains, and launch cooldown has elapsed.
 */
export function canLaunchSternTorpedo(
  state: SubmarineState,
  config: Pick<SubmarineConfig, 'maxTorpedoOperationalDepth'> = DEFAULT_SUBMARINE_CONFIG,
): boolean {
  return (
    !isTorpedoDepthExceeded(state.depthM, config) &&
    areTorpedoTubesOperational(state.damage) &&
    state.torpedoDoorState === 'OPEN' &&
    state.sternTorpedoesRemaining > 0 &&
    state.torpedoCooldownS <= 0
  );
}

/**
 * Computes world launch coordinates from the submarine's model-aligned bow or stern tube
 * attachment point and creates a new underwater torpedo entity.
 */
export function createLaunchedTorpedo(
  id: number,
  submarine: SubmarineState,
  config: SubmarineConfig,
  tube: 'bow' | 'stern' = 'bow',
): { readonly submarine: SubmarineState; readonly torpedo: TorpedoState } {
  const isStern = tube === 'stern';
  // Cycle through all four Type VIIC bow tubes: I (upper stbd), II (upper port), III (lower stbd), IV (lower port).
  const firedBowCount = Math.max(0, config.initialTorpedoes - submarine.torpedoesRemaining);
  const bowSlot = firedBowCount % 4;
  const isLowerBow = !isStern && bowSlot >= 2;
  const tubeIndex: 1 | 2 | 3 | 4 | 5 = isStern ? 5 : ((bowSlot + 1) as 1 | 2 | 3 | 4);
  const tubeSide: TorpedoState['tubeSide'] = isStern
    ? 'stern'
    : bowSlot % 2 === 0
      ? 'starboard'
      : 'port';
  const sideSign = tubeSide === 'starboard' ? 1 : tubeSide === 'port' ? -1 : 0;
  const subHeadingRad = submarine.headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(subHeadingRad);
  const cosH = Math.cos(subHeadingRad);
  // Forward = (sinH, cosH), Starboard = (cosH, -sinH).
  const lateral =
    sideSign * (isLowerBow ? config.lowerTorpedoTubeLateralM : config.torpedoTubeLateralM);
  const forward = isStern
    ? config.sternTorpedoTubeForwardM
    : isLowerBow
      ? config.lowerTorpedoTubeForwardM
      : config.torpedoTubeForwardM;
  const depthOffset = isStern
    ? config.sternTorpedoTubeDepthOffsetM
    : isLowerBow
      ? config.lowerTorpedoTubeDepthOffsetM
      : config.torpedoTubeDepthOffsetM;
  const spawnX = submarine.positionM.x + sinH * forward + cosH * lateral;
  const spawnZ = submarine.positionM.z + cosH * forward - sinH * lateral;
  const spawnDepthM = Math.max(
    depthOffset,
    // Tube offset is measured from the design waterline; submarine depth is keel depth.
    submarine.depthM - config.dive.surfacedDraughtM + depthOffset,
  );
  const headingDeg = isStern
    ? normalizeHeadingDeg(submarine.headingDeg + 180)
    : submarine.headingDeg;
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
    positionM: { x: spawnX, z: spawnZ },
    depthM: spawnDepthM,
    targetDepthM: config.torpedoRunDepthM,
    headingDeg,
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
  };

  const nextSubmarine: SubmarineState = {
    ...submarine,
    torpedoesRemaining: isStern
      ? submarine.torpedoesRemaining
      : Math.max(0, submarine.torpedoesRemaining - 1),
    sternTorpedoesRemaining: isStern
      ? Math.max(0, submarine.sternTorpedoesRemaining - 1)
      : submarine.sternTorpedoesRemaining,
    torpedoCooldownS: config.torpedoLaunchCooldownS,
  };

  return { submarine: nextSubmarine, torpedo };
}

export interface TorpedoStepResult {
  readonly torpedoes: readonly TorpedoState[];
  readonly ships: readonly NavalShipState[];
  readonly impacts: readonly ImpactEvent[];
  readonly nextImpactId: number;
}

/**
 * Advances active torpedoes, checks swept collisions against surface ships,
 * applies damage states, records impact events, and prunes expired entities.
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

  let currentShips = ships;
  let impactId = nextImpactId;
  const surviving: TorpedoState[] = [];

  for (let i = 0; i < torpedoes.length; i++) {
    const torp = torpedoes[i];
    if (!torp) continue;

    const ageS = torp.ageS + dtS;
    if (ageS > torp.maxLifetimeS) continue;

    // Propulsion & warhead arming ramp progressively to 100% power over `torpedoPowerRampS`.
    const powerFraction =
      config.torpedoPowerRampS > 0 ? clamp(ageS / config.torpedoPowerRampS, 0, 1) : 1;
    const effectiveAccel = config.torpedoAccelerationMps2 * (0.45 + 0.55 * powerFraction);
    const speedMps = moveToward(torp.speedMps, config.torpedoCruiseSpeedMps, effectiveAccel * dtS);
    const depthM = moveToward(torp.depthM, torp.targetDepthM, config.torpedoDepthRateMps * dtS);
    const rad = torp.headingDeg * DEG_TO_RAD;
    const stepDist = speedMps * dtS;
    const nextX = torp.positionM.x + Math.sin(rad) * stepDist;
    const nextZ = torp.positionM.z + Math.cos(rad) * stepDist;

    // Test against all ships; choose earliest impact along the step segment.
    let bestShipIndex = -1;
    let bestHit: ReturnType<typeof testSegmentShipCollision> = null;
    for (let s = 0; s < currentShips.length; s++) {
      const ship = currentShips[s];
      if (!ship) continue;
      const hit = testSegmentShipCollision(
        torp.positionM.x,
        torp.positionM.z,
        nextX,
        nextZ,
        depthM,
        config.torpedoRadiusM,
        ship,
      );
      if (hit && (bestHit === null || hit.t < bestHit.t)) {
        bestHit = hit;
        bestShipIndex = s;
      }
    }

    if (bestHit !== null && bestShipIndex >= 0) {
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
          depthM,
          bestHit.localY,
        );
        if (currentShips === ships) currentShips = [...ships];
        (currentShips as NavalShipState[])[bestShipIndex] = updatedShip;
        retainedImpacts.push({
          id: impactId++,
          timeS,
          torpedoId: torp.id,
          targetId: struck.id,
          positionM: { x: bestHit.worldX, z: bestHit.worldZ },
          depthM,
          localX: bestHit.localX,
          localZ: bestHit.localZ,
          powerFraction: impactPower,
        });
      }
      continue;
    }

    const distanceTravelledM = torp.distanceTravelledM + stepDist;
    if (distanceTravelledM >= torp.maxRangeM) continue;

    surviving.push({
      ...torp,
      positionM: { x: nextX, z: nextZ },
      depthM,
      speedMps,
      ageS,
      distanceTravelledM,
      powerFraction,
    });
  }

  return {
    torpedoes: surviving,
    ships: currentShips,
    impacts: retainedImpacts,
    nextImpactId: impactId,
  };
}
