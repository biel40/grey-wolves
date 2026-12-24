import {
  DEG_TO_RAD,
  RAD_TO_DEG,
  clamp,
  normalizeHeadingDeg,
  shortestHeadingDeltaDeg,
} from './math.ts';
import {
  DEFAULT_NAVAL_AI_CONFIG,
  getLightingVisibilityProfile,
  getWeatherProfile,
  type NavalAiSystemConfig,
  type WeatherConditionId,
} from './navalAiConfig.ts';
import {
  assessFactionHostility,
  updateContactRegistry,
  type ContactObservation,
  type NavalContact,
} from './navalContacts.ts';
import type { NavalSmokeStimulus, WorldStimuliState } from './navalStimuli.ts';
import { structureMetricsOf } from './shipStructure.ts';
import {
  EMPTY_TARGETING_STATE,
  evaluateTargeting,
  TARGET_SUBMARINE_ENTITY_ID,
  type VesselTargetingState,
} from './targetingSystem.ts';
import type { NavalShipState, SubmarineState, TorpedoState, Vec2 } from './types.ts';
import { getVesselClassConfig } from './vesselClasses.ts';
import type { VesselIntelEvent } from './vesselEvents.ts';
import {
  EMPTY_VESSEL_PERCEPTION,
  extractTargetCues,
  PERCEPTION_DIFFICULTY_PRESETS,
  resolveAwarenessLevel,
  type PerceptionChannel,
  type VesselPerceptionConfig,
  type VesselPerceptionState,
} from './vesselPerception.ts';

/**
 * Generic, extensible Naval Detection System (`NavalDetectionSystem`, pure TypeScript).
 *
 * Periodically evaluates all world stimuli for each operational autonomous warship:
 * - Visual contacts (distance, hull/obstacle LOS occlusion, submarine submersion & exposed
 *   model part, periscope mast + feather, ambient lighting, weather, air fog, horizon height)
 * - Logical smoke plumes (underway funnels, fires, damaged vessels, post-explosion columns)
 *   producing suspicious contacts ONLY — never automatic hostile identification
 * - Explosions & gunfire flashes (torpedoes, shells, deck gun muzzle flashes, depth charges)
 * - Damaged / foundering vessels in sight
 * - Passive acoustic hydrophone contacts (propulsion noise, dive transients, torpedo launches)
 * - Simulated active ASDIC sonar pings on submerged targets (forward cone, thermal layer,
 *   escort flow noise)
 *
 * Updates each vessel's independent `NavalContact[]` registry and `TargetingSystem`, then emits
 * non-omniscient `VesselIntelEvent`s to drive the vessel FSM without ever exposing raw player
 * coordinates. Evaluations are deterministically staggered across vessels for mobile/web perf.
 */

export type SubmarineExposedPart = 'fullHull' | 'conningTower' | 'periscope' | 'none';

export interface SubmarineVisualProfile {
  readonly exposedPart: SubmarineExposedPart;
  /** Highest visible point above mean sea level, m (0 when completely submerged). */
  readonly exposedHeightM: number;
  /** Normalized visual exposure in [0, 1] (0 when submerged). */
  readonly exposureFactor: number;
  /** Range multiplier corresponding to the exposed model part. */
  readonly rangeScale: number;
}

export interface VisualObstacle {
  readonly id: string;
  readonly positionM: Vec2;
  readonly radiusM: number;
  readonly heightM: number;
}

export interface LineOfSightResult {
  readonly clear: boolean;
  readonly blockedBy: 'none' | 'submerged' | 'horizon' | 'vessel' | 'obstacle';
  readonly blockerId?: string;
}

export interface AsdicPingEvent {
  readonly id: number;
  readonly timeS: number;
  readonly shipId: string;
  /** World XZ position of the transmitting warship's sonar dome, m. */
  readonly positionM: Vec2;
  /** Heading of the warship when transmitting, deg [0, 360). */
  readonly headingDeg: number;
  /** Bearing of the active ping sweep (points toward tracked contact or bow sweep), deg [0, 360). */
  readonly sweepBearingDeg: number;
  /** Effective active ASDIC detection range for this ping, m. */
  readonly rangeM: number;
  /** Interval until the next ping (for cadence inspection), s. */
  readonly cadenceS: number;
  /** True when the ping returned a valid underwater echo off the submarine. */
  readonly hitTarget: boolean;
  /** Returned echo strength in [0, 1] (`0` on empty-water sweeps). */
  readonly echoStrength: number;
  /** Acoustic transmission intensity in (0, 1] (stronger during active hunt). */
  readonly pingIntensity: number;
  /** True when transmitted during an active ASW search/investigation/pursuit state. */
  readonly inActiveHunt: boolean;
}

export interface NavalDetectionInput {
  readonly ships: readonly NavalShipState[];
  readonly submarine: SubmarineState;
  readonly torpedoes: readonly TorpedoState[];
  readonly stimuli: WorldStimuliState;
  readonly timeS: number;
  readonly dtS: number;
  readonly perceptionConfig: VesselPerceptionConfig;
  readonly aiConfig?: NavalAiSystemConfig;
  readonly obstacles?: readonly VisualObstacle[];
  /** Previous monotonic ASDIC ping event id (optional; defaults to 1). */
  readonly nextAsdicPingId?: number;
}

export interface NavalDetectionResult {
  readonly ships: readonly NavalShipState[];
  readonly eventsByShipId: ReadonlyMap<string, readonly VesselIntelEvent[]>;
  readonly asdicPings: readonly AsdicPingEvent[];
  readonly nextAsdicPingId: number;
}

/** Determines which physical part of the Type VIIC is visible above water. */
export function computeSubmarineVisualProfile(
  submarine: SubmarineState,
  aiConfig: NavalAiSystemConfig = DEFAULT_NAVAL_AI_CONFIG,
): SubmarineVisualProfile {
  const v = aiConfig.visual;
  if (submarine.pressure?.imploded) {
    return { exposedPart: 'none', exposedHeightM: 0, exposureFactor: 0, rangeScale: 0 };
  }
  const depth = submarine.depthM;
  const speed = Math.abs(submarine.speedMps);
  const periExt = clamp(submarine.periscopeExtension, 0, 1);

  if (depth <= v.surfacedCutoffDepthM) {
    const wakeBoost = 0.16 * clamp(speed / 8, 0, 1);
    return {
      exposedPart: 'fullHull',
      exposedHeightM: 5.2,
      exposureFactor: clamp(0.84 + wakeBoost, 0, 1),
      rangeScale: 0.84 + wakeBoost,
    };
  }
  if (depth <= v.conningTowerCutoffDepthM) {
    const t = clamp(
      1 -
        (depth - v.surfacedCutoffDepthM) /
          Math.max(0.5, v.conningTowerCutoffDepthM - v.surfacedCutoffDepthM),
      0,
      1,
    );
    return {
      exposedPart: 'conningTower',
      exposedHeightM: 0.6 + 3.6 * t,
      exposureFactor: clamp(0.28 + 0.54 * t, 0, 1),
      rangeScale: v.awashRangeFactor * (0.55 + 0.45 * t),
    };
  }
  if (depth <= v.submergedCutoffDepthM && periExt > v.minPeriscopeExtension) {
    const featherBoost = 0.18 * clamp(speed / 4.0, 0, 1);
    return {
      exposedPart: 'periscope',
      exposedHeightM: 0.35 + 1.45 * periExt,
      exposureFactor: clamp(0.14 + 0.2 * periExt + featherBoost, 0, 0.52),
      rangeScale: v.periscopeRangeFactor * (0.65 + 0.35 * periExt + featherBoost * 0.8),
    };
  }
  return { exposedPart: 'none', exposedHeightM: 0, exposureFactor: 0, rangeScale: 0 };
}

/**
 * Tests 2D/3D line-of-sight occlusion from an observer bridge to a target point at `targetHeightM`.
 * Blocks visual detection through water, beyond the height-limited horizon, through other surface
 * vessel hulls/superstructures, or through scenario obstacles. Allocation-free.
 */
export function testVisualLineOfSight(
  observer: NavalShipState,
  targetPos: Vec2,
  targetHeightM: number,
  targetEntityId: string | null,
  ships: readonly NavalShipState[],
  aiConfig: NavalAiSystemConfig = DEFAULT_NAVAL_AI_CONFIG,
  obstacles?: readonly VisualObstacle[],
): LineOfSightResult {
  if (targetHeightM <= 0.01) {
    return { clear: false, blockedBy: 'submerged' };
  }

  const v = aiConfig.visual;
  const ox = observer.positionM.x;
  const oz = observer.positionM.z;
  const dx = targetPos.x - ox;
  const dz = targetPos.z - oz;
  const distSq = dx * dx + dz * dz;
  if (distSq <= 1) return { clear: true, blockedBy: 'none' };
  const distM = Math.sqrt(distSq);

  // Height-based horizon reach (tall smoke columns are visible much farther than a periscope).
  const sensorEyeM = getVesselClassConfig(observer.shipClass).sensors?.observerEyeHeightM;
  const eyeHeightM = Math.max(
    4,
    sensorEyeM ?? observer.hull.freeboardM + v.observerEyeHeightM * 0.75,
  );
  const horizonM = v.horizonScaleM * (Math.sqrt(eyeHeightM) + Math.sqrt(targetHeightM));
  if (distM > horizonM) {
    return { clear: false, blockedBy: 'horizon' };
  }

  // Test occlusion against every other afloat vessel's hull & superstructure oriented box.
  for (let i = 0; i < ships.length; i++) {
    const other = ships[i];
    if (!other || other.id === observer.id || other.id === targetEntityId) continue;
    if (other.damageState === 'sunk' || other.ai?.state === 'DESTROYED') continue;

    // Quick bounding-sphere projection along segment [0, 1].
    const bx = other.positionM.x - ox;
    const bz = other.positionM.z - oz;
    const proj = (bx * dx + bz * dz) / distSq;
    if (proj <= 0.02 || proj >= 0.98) continue;

    const closestX = ox + dx * proj;
    const closestZ = oz + dz * proj;
    const perpDist = Math.hypot(other.positionM.x - closestX, other.positionM.z - closestZ);
    const maxRadius = Math.hypot(other.hull.halfLengthM, other.hull.halfBeamM);
    if (perpDist > maxRadius) continue;

    // Precise oriented-hull intersection in the blocking ship's local frame.
    if (!segmentIntersectsOrientedHull(ox, oz, targetPos.x, targetPos.z, other)) continue;

    // Vertical clearance check: tall smoke plumes rising high above a ship can still be seen!
    const sightYAtBlocker = eyeHeightM + (targetHeightM - eyeHeightM) * proj;
    const blockerHeightM =
      Math.max(1, other.hull.freeboardM - other.damageSinkM) + v.vesselSuperstructureHeightM;
    if (sightYAtBlocker < blockerHeightM) {
      return { clear: false, blockedBy: 'vessel', blockerId: other.id };
    }
  }

  // Test occlusion against optional scenario geometry obstacles (islands, rocks, moles).
  if (obstacles) {
    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      if (!obs) continue;
      const bx = obs.positionM.x - ox;
      const bz = obs.positionM.z - oz;
      const proj = (bx * dx + bz * dz) / distSq;
      if (proj <= 0.01 || proj >= 0.99) continue;
      const perp = Math.hypot(
        obs.positionM.x - (ox + dx * proj),
        obs.positionM.z - (oz + dz * proj),
      );
      if (perp > obs.radiusM) continue;
      const sightY = eyeHeightM + (targetHeightM - eyeHeightM) * proj;
      if (sightY < obs.heightM) {
        return { clear: false, blockedBy: 'obstacle', blockerId: obs.id };
      }
    }
  }

  return { clear: true, blockedBy: 'none' };
}

function segmentIntersectsOrientedHull(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  ship: NavalShipState,
): boolean {
  const rad = ship.headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  const dx0 = x0 - ship.positionM.x;
  const dz0 = z0 - ship.positionM.z;
  const dx1 = x1 - ship.positionM.x;
  const dz1 = z1 - ship.positionM.z;

  // Ship-local coordinates: localX across (+starboard), localZ along (+bow).
  const lx0 = dx0 * cosH - dz0 * sinH;
  const lz0 = dx0 * sinH + dz0 * cosH;
  const lx1 = dx1 * cosH - dz1 * sinH;
  const lz1 = dx1 * sinH + dz1 * cosH;

  const rx = lx1 - lx0;
  const rz = lz1 - lz0;
  const hx = ship.hull.halfBeamM;
  const hz = ship.hull.halfLengthM;

  let tMin = 0;
  let tMax = 1;

  if (Math.abs(rx) < 1e-8) {
    if (lx0 < -hx || lx0 > hx) return false;
  } else {
    let tx1 = (-hx - lx0) / rx;
    let tx2 = (hx - lx0) / rx;
    if (tx1 > tx2) {
      const tmp = tx1;
      tx1 = tx2;
      tx2 = tmp;
    }
    tMin = Math.max(tMin, tx1);
    tMax = Math.min(tMax, tx2);
    if (tMin > tMax) return false;
  }

  if (Math.abs(rz) < 1e-8) {
    if (lz0 < -hz || lz0 > hz) return false;
  } else {
    let tz1 = (-hz - lz0) / rz;
    let tz2 = (hz - lz0) / rz;
    if (tz1 > tz2) {
      const tmp = tz1;
      tz1 = tz2;
      tz2 = tmp;
    }
    tMin = Math.max(tMin, tz1);
    tMax = Math.min(tMax, tz2);
    if (tMin > tMax) return false;
  }

  return tMax >= 0 && tMin <= 1;
}

function deterministicUnitOffset(seed: number, salt: number): number {
  let h = (seed ^ Math.imul(salt, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h / 0xffffffff) * 2 - 1;
}

function hashId(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function synthesizeUncertainPosition(
  truePos: Vec2,
  uncertaintyRadiusM: number,
  seed: number,
  shipHash: number,
  salt: number,
): Vec2 {
  const offAngle = deterministicUnitOffset(seed ^ shipHash, salt * 7 + 1) * Math.PI;
  const offMag =
    (0.14 + 0.72 * Math.abs(deterministicUnitOffset(seed ^ shipHash, salt * 7 + 3))) *
    uncertaintyRadiusM;
  return Object.freeze({
    x: truePos.x + Math.sin(offAngle) * offMag,
    z: truePos.z + Math.cos(offAngle) * offMag,
  });
}

function resolveEffectiveEnvironment(
  config: VesselPerceptionConfig,
  aiCfg: NavalAiSystemConfig,
): {
  readonly visibility: number;
  readonly fogRangeScale: number;
  readonly acousticMult: number;
  readonly sonarMult: number;
} {
  const lightingProfile = config.lightingPreset
    ? getLightingVisibilityProfile(config.lightingPreset)
    : null;
  const weatherId: WeatherConditionId =
    config.weather ?? lightingProfile?.defaultWeather ?? 'overcast';
  const weather = getWeatherProfile(weatherId);
  const baseVis = clamp(config.visibilityFactor, 0.25, 1.1);
  // Respect explicit `visibilityFactor` directly while factoring explicit weather overrides.
  const weatherScale = config.weather !== undefined ? weather.visibilityMultiplier : 1;
  const visibility = clamp(baseVis * weatherScale, 0.2, 1.15);
  const fogDensityAir = Math.max(
    0,
    (config.fogDensityAir ?? lightingProfile?.fogDensityAir ?? 0.00055) +
      (config.weather !== undefined ? weather.extraFogDensity : 0),
  );
  // Excess air fog above clear-day baseline (0.00038) shrinks effective visual range smoothly.
  const excessFog = Math.max(0, fogDensityAir - 0.00038);
  const fogRangeScale = clamp(1 / (1 + excessFog * aiCfg.visual.fogAttenuationScale), 0.42, 1);
  return {
    visibility,
    fogRangeScale,
    acousticMult: weather.acousticMultiplier,
    sonarMult: weather.sonarMultiplier,
  };
}

function smokeRangeForKind(
  kind: NavalSmokeStimulus['sourceKind'],
  aiCfg: NavalAiSystemConfig,
): number {
  switch (kind) {
    case 'funnel':
      return aiCfg.smoke.funnelRangeM;
    case 'fire':
      return aiCfg.smoke.fireRangeM;
    case 'damage':
      return aiCfg.smoke.damageRangeM;
    case 'explosion':
      return aiCfg.smoke.explosionRangeM;
  }
}

function isOperationalSensorShip(ship: NavalShipState): boolean {
  const aiState = ship.ai?.state;
  return (
    ship.affiliation === 'hostile' &&
    ship.role !== 'merchant' &&
    ship.ai !== undefined &&
    ship.damageState !== 'sunk' &&
    ship.damageState !== 'heavilyDamaged' &&
    ship.operationalState !== 'CRITICAL' &&
    aiState !== 'DISABLED' &&
    aiState !== 'SINKING' &&
    aiState !== 'DESTROYED'
  );
}

/**
 * Evaluates the full Naval Detection, Contact Registry and Target Acquisition pipeline across
 * all operational warships. Staggers heavy scans deterministically across vessels.
 */
export function stepNavalDetection(input: NavalDetectionInput): NavalDetectionResult {
  const {
    ships,
    submarine,
    torpedoes,
    stimuli,
    timeS,
    dtS,
    perceptionConfig: config,
    obstacles,
  } = input;
  const aiCfg = input.aiConfig ?? DEFAULT_NAVAL_AI_CONFIG;

  let nextAsdicPingId = input.nextAsdicPingId ?? 1;
  if (!config.enabled || ships.length === 0) {
    return { ships, eventsByShipId: new Map(), asdicPings: Object.freeze([]), nextAsdicPingId };
  }

  const diff = PERCEPTION_DIFFICULTY_PRESETS[config.difficulty];
  const env = resolveEffectiveEnvironment(config, aiCfg);
  const subCues = extractTargetCues(submarine);
  const subVis = computeSubmarineVisualProfile(submarine, aiCfg);
  const eventsByShipId = new Map<string, VesselIntelEvent[]>();
  const asdicPings: AsdicPingEvent[] = [];
  const routineIntervalS = Math.max(0.05, config.evalIntervalS ?? aiCfg.scheduling.evalIntervalS);
  const staggerSlots = Math.max(1, aiCfg.scheduling.staggerSlots);

  let anyShipUpdated = false;
  const nextShips: NavalShipState[] = [];
  // Reusable observation buffer cleared per vessel (avoids repeated short-lived allocations).
  const obsBuffer: ContactObservation[] = [];

  for (let i = 0; i < ships.length; i++) {
    const ship = ships[i];
    if (!ship) continue;

    if (!isOperationalSensorShip(ship)) {
      const hasStale =
        (ship.perception !== undefined && ship.perception.awareness > 0) ||
        (ship.contacts !== undefined && ship.contacts.length > 0) ||
        ship.targeting?.selectedTarget !== null;
      if (hasStale && ship.ai !== undefined) {
        nextShips.push({
          ...ship,
          perception: EMPTY_VESSEL_PERCEPTION,
          contacts: Object.freeze([]),
          targeting: EMPTY_TARGETING_STATE,
        });
        anyShipUpdated = true;
      } else {
        nextShips.push(ship);
      }
      continue;
    }

    const aiState = ship.ai?.state ?? 'PATROL';
    const inActiveHunt =
      aiState === 'SUSPICIOUS' ||
      aiState === 'INVESTIGATING' ||
      aiState === 'ENGAGING' ||
      aiState === 'SEARCHING' ||
      aiState === 'REEVALUATING';
    // Search more often until acquisition. A confirmed track keeps its normal refresh cadence.
    const searching =
      aiState === 'INVESTIGATING' || aiState === 'SEARCHING' || aiState === 'REEVALUATING';
    const evalIntervalS = searching
      ? Math.max(0.05, routineIntervalS * aiCfg.scheduling.alertIntervalScale)
      : routineIntervalS;
    const prev = ship.perception ?? EMPTY_VESSEL_PERCEPTION;
    const lastEval = prev.lastEvalTimeS ?? Number.NEGATIVE_INFINITY;
    const slotOffset = ((i % staggerSlots) / staggerSlots) * evalIntervalS;
    const isFirstEval = !Number.isFinite(lastEval);

    // Staggered evaluation gate: skip non-due ticks for smooth multi-vessel performance.
    if (!isFirstEval && timeS - lastEval < evalIntervalS - 1e-6) {
      nextShips.push(ship);
      continue;
    }
    if (isFirstEval && i > 0 && timeS < slotOffset - 1e-6) {
      nextShips.push(ship);
      continue;
    }

    const evalDtS = isFirstEval ? dtS : Math.min(1, Math.max(dtS, timeS - lastEval));
    const shipHash = hashId(ship.id);
    const observerFaction = ship.faction ?? 'royalNavy';
    const classSensors = getVesselClassConfig(ship.shipClass).sensors;
    const visualClassScale = classSensors?.visualRangeScale ?? 1;
    const acousticClassScale = classSensors?.acousticRangeScale ?? 1;
    const asdicClassScale = classSensors?.asdicRangeScale ?? 1;
    const asdicConeDeg = classSensors?.asdicConeHalfAngleDeg ?? aiCfg.sonar.coneHalfAngleDeg;

    const bucket = Math.floor(timeS / Math.max(0.5, config.estimateRefreshS));
    obsBuffer.length = 0;

    // -------------------------------------------------------------------------
    // 1. SUBMARINE VISUAL, ACOUSTIC, TORPEDO & SIMULATED ASDIC SONAR DETECTION
    // -------------------------------------------------------------------------
    const subDx = subCues.positionM.x - ship.positionM.x;
    const subDz = subCues.positionM.z - ship.positionM.z;
    const subDistM = Math.hypot(subDx, subDz);
    const subBearingDeg = normalizeHeadingDeg(Math.atan2(subDx, subDz) * RAD_TO_DEG);
    const subRelAbs = Math.abs(shortestHeadingDeltaDeg(ship.headingDeg, subBearingDeg));
    const arcFactor = 0.78 + 0.22 * Math.cos(subRelAbs * DEG_TO_RAD * 0.5);

    // 1a. Visual detection with LOS occlusion, visible part, lighting, weather & fog.
    const los = testVisualLineOfSight(
      ship,
      subCues.positionM,
      subVis.exposedHeightM,
      TARGET_SUBMARINE_ENTITY_ID,
      ships,
      aiCfg,
      obstacles,
    );
    const baseVisRange = Math.max(config.baseVisualRangeM, aiCfg.visual.baseHullRangeM);
    const effectiveVisualRangeM =
      subVis.exposureFactor > 0
        ? baseVisRange *
          visualClassScale *
          diff.rangeScale *
          env.visibility *
          env.fogRangeScale *
          subVis.rangeScale
        : 0;
    const visualSignal =
      los.clear && effectiveVisualRangeM > 1 && subDistM < effectiveVisualRangeM
        ? clamp(
            Math.pow(1 - subDistM / effectiveVisualRangeM, 1.15) *
              arcFactor *
              (0.4 + 0.6 * subVis.exposureFactor),
            0,
            1,
          )
        : 0;

    // 1b. Passive acoustic hydrophone detection (escort self-noise & weather sea-state).
    const escortSelfNoise = 1 - 0.34 * clamp(ship.speedMps / 16, 0, 1);
    const effectiveAcousticRangeM =
      config.baseAcousticRangeM *
      acousticClassScale *
      diff.rangeScale *
      escortSelfNoise *
      env.acousticMult *
      (0.14 + 0.86 * subCues.acousticEmission);
    const acousticSignal =
      !submarine.pressure?.imploded &&
      effectiveAcousticRangeM > 1 &&
      subDistM < effectiveAcousticRangeM
        ? clamp(
            Math.pow(1 - subDistM / effectiveAcousticRangeM, 1.45) *
              (0.3 + 0.7 * subCues.acousticEmission),
            0,
            1,
          )
        : 0;

    // 1c. Simulated Active Sonar (ASDIC) ping evaluation on submerged submarine.
    // Strictly ping-gated: fixes & echoes only refresh on discrete ping transmissions, never
    // reading live player coordinates between pings.
    const sonarCfg = aiCfg.sonar;
    let sonarSignal = 0;
    let sonarActive = false;
    let lastSonarPingS = prev.lastSonarPingS ?? -Infinity;

    // Once a ping returns an echo, the ASDIC operator tightens sweep cadence even before FSM escalates.
    const holdingEcho = prev.sonarSignal > config.minSignalFloor;
    const baseSonarIntervalS =
      inActiveHunt || holdingEcho ? sonarCfg.activePingIntervalS : sonarCfg.patrolPingIntervalS;
    const pingStepBucket = Math.floor(Math.max(0, lastSonarPingS) / 2);
    const cadenceJitter =
      1 +
      deterministicUnitOffset((config.seed + 503) ^ shipHash, pingStepBucket * 13 + 5) *
        clamp(sonarCfg.pingCadenceJitterFraction ?? 0.14, 0, 0.25);
    const sonarIntervalS = Math.max(1.4, baseSonarIntervalS * cadenceJitter);
    const speedFlowFactor =
      ship.speedMps > sonarCfg.maxQuietSpeedMps
        ? clamp(1 - (ship.speedMps - sonarCfg.maxQuietSpeedMps) / 10, 0.35, 1)
        : 1;
    // Heavy structural hull/bow flooding degrades the bow-mounted ASDIC dome performance.
    const structMetrics = structureMetricsOf(ship);
    const hullSensorFactor = structMetrics
      ? clamp(0.45 + 0.55 * structMetrics.hullIntegrity, 0.45, 1)
      : clamp(0.55 + 0.45 * (ship.integrity ?? 1), 0.55, 1);
    const belowThermal = submarine.depthM > sonarCfg.thermalLayerDepthM;
    const thermalFactor = belowThermal ? sonarCfg.thermalLayerAttenuation : 1;
    const quietDeepStealth = belowThermal && Math.abs(submarine.speedMps) <= 1.25;
    const effectiveSonarRangeM =
      sonarCfg.enabled && (inActiveHunt || holdingEcho || !quietDeepStealth)
        ? sonarCfg.baseRangeM *
          asdicClassScale *
          diff.rangeScale *
          env.sonarMult *
          speedFlowFactor *
          hullSensorFactor *
          thermalFactor *
          (inActiveHunt || holdingEcho ? 1.0 : 0.62)
        : 0;

    // Recent depth-charge detonations churn water with aerated bubbles, masking ASDIC returns.
    let asdicMask = 1;
    for (let e = 0; e < stimuli.explosions.length; e++) {
      const exp = stimuli.explosions[e];
      if (!exp || exp.kind !== 'depthCharge') continue;
      const ageS = timeS - exp.createdAtS;
      if (ageS < 0 || ageS > 12) continue;
      const dSub = Math.hypot(
        exp.positionM.x - subCues.positionM.x,
        exp.positionM.z - subCues.positionM.z,
      );
      if (dSub <= 160) {
        const strength = (1 - ageS / 12) * (1 - dSub / 160);
        asdicMask = Math.min(asdicMask, clamp(1 - strength * 0.68, 0.32, 1));
      }
    }

    const surfaceVisualOnly =
      visualSignal > config.minSignalFloor && submarine.depthM < sonarCfg.minTargetDepthM;
    const diveSpotPing =
      prev.visualSignal > config.minSignalFloor &&
      submarine.depthM >= sonarCfg.minTargetDepthM &&
      inActiveHunt &&
      timeS - lastSonarPingS >= 1.2;
    const pingDue =
      sonarCfg.enabled &&
      !surfaceVisualOnly &&
      (diveSpotPing || timeS - lastSonarPingS >= sonarIntervalS);
    let pingHitEcho = 0;

    if (pingDue) {
      if (
        !submarine.pressure?.imploded &&
        submarine.depthM >= sonarCfg.minTargetDepthM &&
        effectiveSonarRangeM > sonarCfg.minRangeM
      ) {
        const inCone = subRelAbs <= asdicConeDeg;
        const inRange = subDistM >= sonarCfg.minRangeM && subDistM <= effectiveSonarRangeM;
        if (inCone && inRange) {
          // Aspect factor: beam-on submarine gives a crisper ASDIC echo than bow/stern-on.
          const subAspectRad =
            Math.abs(shortestHeadingDeltaDeg(submarine.headingDeg, subBearingDeg)) * DEG_TO_RAD;
          const aspectFactor = 0.72 + 0.28 * Math.abs(Math.sin(subAspectRad));
          const rawSonar =
            Math.pow(1 - subDistM / effectiveSonarRangeM, 1.15) *
            aspectFactor *
            (quietDeepStealth ? 0.55 : 1.0);
          const maskedSonar = clamp(rawSonar * asdicMask, 0, 1);
          if (maskedSonar > config.minSignalFloor) {
            sonarSignal = maskedSonar;
            pingHitEcho = maskedSonar;
            sonarActive = true;
          }
        }
      }
    } else if (holdingEcho && timeS - lastSonarPingS < sonarIntervalS * 1.15) {
      // Between discrete pings: gently decay displayed sonar return without peeking at player coords.
      sonarSignal = prev.sonarSignal * Math.exp(-evalDtS * 0.14);
      if (sonarSignal <= config.minSignalFloor) sonarSignal = 0;
    }

    if (pingDue) {
      lastSonarPingS = timeS;
      // Emit spatial ASDIC ping event whenever the destroyer sweeps within audible range.
      const audibleRangeM = sonarCfg.maxPingAudibleRangeM ?? 2600;
      if (subDistM <= audibleRangeM || inActiveHunt) {
        const datumForSweep = ship.targeting?.selectedTarget?.aimPositionM ?? prev.estimatedDatumM;
        const sweepOffsetDeg =
          deterministicUnitOffset((config.seed + 617) ^ shipHash, pingStepBucket * 11 + 3) *
          (inActiveHunt ? 28 : 55);
        const sweepBearingDeg = datumForSweep
          ? normalizeHeadingDeg(
              Math.atan2(datumForSweep.x - ship.positionM.x, datumForSweep.z - ship.positionM.z) *
                RAD_TO_DEG,
            )
          : normalizeHeadingDeg(ship.headingDeg + sweepOffsetDeg);
        const pingIntensity = clamp(
          (inActiveHunt ? 0.82 : 0.52) +
            (pingHitEcho > config.minSignalFloor ? 0.18 : 0) +
            deterministicUnitOffset((config.seed + 719) ^ shipHash, pingStepBucket * 7 + 1) * 0.08,
          0.35,
          1,
        );
        asdicPings.push(
          Object.freeze({
            id: nextAsdicPingId++,
            timeS,
            shipId: ship.id,
            positionM: Object.freeze({ x: ship.positionM.x, z: ship.positionM.z }),
            headingDeg: ship.headingDeg,
            sweepBearingDeg,
            rangeM: Math.max(
              sonarCfg.minRangeM,
              effectiveSonarRangeM || sonarCfg.baseRangeM * 0.62,
            ),
            cadenceS: sonarIntervalS,
            hitTarget: pingHitEcho > config.minSignalFloor,
            echoStrength: pingHitEcho,
            pingIntensity,
            inActiveHunt,
          }),
        );
      }
    }

    // 1d. Fresh nearby torpedo launch transient.
    let launchSignal = 0;
    let torpedoAlertCue: {
      readonly bearingDeg: number;
      readonly rangeM: number;
      readonly pos: Vec2;
    } | null = null;
    const torpedoRangeM = config.torpedoAlertRangeM * diff.rangeScale;
    for (let t = 0; t < torpedoes.length; t++) {
      const torp = torpedoes[t];
      if (!torp || torp.ageS > 2.5) continue;
      const tdx = torp.positionM.x - ship.positionM.x;
      const tdz = torp.positionM.z - ship.positionM.z;
      const tDist = Math.hypot(tdx, tdz);
      if (tDist <= torpedoRangeM) {
        const tSignal = clamp(1 - tDist / torpedoRangeM, 0.25, 0.9);
        launchSignal = tSignal;
        torpedoAlertCue = {
          bearingDeg: normalizeHeadingDeg(Math.atan2(tdx, tdz) * RAD_TO_DEG),
          rangeM: tDist,
          pos: torp.positionM,
        };
        break;
      }
    }

    // 1e. Register submarine observations into Contact Registry (bounded uncertain fixes!).
    const activeVisual = visualSignal > config.minSignalFloor;
    const activeAcoustic = acousticSignal > config.minSignalFloor;
    if (activeVisual) {
      const opticalFloorM =
        subVis.exposedPart === 'fullHull'
          ? Math.min(
              config.minUncertaintyM,
              clamp(4.5 + subDistM * 0.016, 4.5, config.minUncertaintyM),
            )
          : config.minUncertaintyM;
      const visUnc = clamp(
        (opticalFloorM + (1 - visualSignal) * (config.baseUncertaintyM * 0.58 + subDistM * 0.072)) *
          diff.uncertaintyScale,
        opticalFloorM,
        config.maxUncertaintyM,
      );
      const visPos = synthesizeUncertainPosition(
        subCues.positionM,
        visUnc,
        config.seed,
        shipHash,
        bucket,
      );
      const isPeriscope = subVis.exposedPart === 'periscope';
      obsBuffer.push({
        correlationKey: TARGET_SUBMARINE_ENTITY_ID,
        identifiedEntityId: TARGET_SUBMARINE_ENTITY_ID,
        entityKind: 'submarine',
        observedFaction: 'kriegsmarine',
        stimulusKind: isPeriscope ? 'periscope' : 'visual',
        estimatedPositionM: visPos,
        estimatedDepthM: isPeriscope ? submarine.depthM : 0,
        uncertaintyRadiusM: visUnc,
        confidenceGain:
          config.baseGainPerS *
          diff.gainRateScale *
          (0.35 + 1.55 * visualSignal) *
          evalDtS *
          (searching && subVis.exposedPart === 'fullHull' ? aiCfg.visual.hullGainScale : 1),
        confidenceCeiling: clamp(
          isPeriscope ? 0.36 + visualSignal * 0.85 : 0.44 + visualSignal * 0.95,
          0.36,
          1,
        ),
        visualLock: !isPeriscope || visualSignal >= 0.22,
        submergedTrack: false,
        impliesHostile: true,
      });
    }

    if (sonarActive && pingDue) {
      const effSonarSignal = pingHitEcho;
      const maskUncMult = 1 + (1 - asdicMask) * 0.85;
      const sonarUnc = clamp(
        (sonarCfg.baseUncertaintyM + (1 - effSonarSignal) * 90) *
          diff.uncertaintyScale *
          maskUncMult,
        28,
        config.maxUncertaintyM,
      );
      // Distinct per-ping datum jitter: contact position ONLY refreshes when a ping returns an echo.
      const pingSalt = Math.floor(timeS * 2) + nextAsdicPingId;
      const sonarPos = synthesizeUncertainPosition(
        subCues.positionM,
        sonarUnc,
        config.seed + 71,
        shipHash,
        pingSalt,
      );
      const depthJitter =
        deterministicUnitOffset((config.seed + 113) ^ shipHash, pingSalt * 5 + 1) *
        sonarCfg.depthEstimateErrorM *
        maskUncMult;
      const prevSubContact = (ship.contacts ?? []).find(
        (c) => c.contactId === TARGET_SUBMARINE_ENTITY_ID,
      );
      const consecBonus =
        1 +
        Math.min(4, prevSubContact?.consecutiveHits ?? 0) * (sonarCfg.consecutivePingBoost ?? 0.14);
      // Discrete ping integration interval: one solid ping builds ~0.26..0.44 confidence,
      // converging to a full hostile lock over 2-3 consecutive echoes.
      const pingWindowS = clamp(sonarIntervalS * 0.72, 1.35, 2.8);
      obsBuffer.push({
        correlationKey: TARGET_SUBMARINE_ENTITY_ID,
        identifiedEntityId: TARGET_SUBMARINE_ENTITY_ID,
        entityKind: 'submarine',
        observedFaction: 'kriegsmarine',
        stimulusKind: 'sonar',
        estimatedPositionM: sonarPos,
        estimatedDepthM: Math.max(sonarCfg.minTargetDepthM, submarine.depthM + depthJitter),
        uncertaintyRadiusM: sonarUnc,
        confidenceGain:
          config.baseGainPerS *
          diff.gainRateScale *
          (0.38 + 1.15 * effSonarSignal) *
          consecBonus *
          pingWindowS,
        confidenceCeiling: clamp(0.45 + effSonarSignal * 0.88, 0.45, 0.96),
        visualLock: false,
        submergedTrack: true,
        impliesHostile: true,
      });
    }

    if (activeAcoustic) {
      const acUnc = clamp(
        (config.baseUncertaintyM * 0.85 + subDistM * config.rangeUncertaintyRatio) *
          diff.uncertaintyScale,
        45,
        config.maxUncertaintyM,
      );
      const acPos = synthesizeUncertainPosition(
        subCues.positionM,
        acUnc,
        config.seed + 37,
        shipHash,
        bucket,
      );
      obsBuffer.push({
        correlationKey: TARGET_SUBMARINE_ENTITY_ID,
        identifiedEntityId: acousticSignal > 0.35 ? TARGET_SUBMARINE_ENTITY_ID : null,
        entityKind: 'submarine',
        observedFaction: acousticSignal > 0.35 ? 'kriegsmarine' : undefined,
        stimulusKind: 'acoustic',
        estimatedPositionM: acPos,
        estimatedDepthM:
          submarine.depthM > aiCfg.visual.surfacedCutoffDepthM ? Math.max(15, submarine.depthM) : 0,
        uncertaintyRadiusM: acUnc,
        confidenceGain:
          config.baseGainPerS * diff.gainRateScale * (0.28 + 1.45 * acousticSignal) * evalDtS,
        confidenceCeiling: clamp(0.32 + acousticSignal * 0.88, 0.32, 0.92),
        visualLock: false,
        submergedTrack:
          submarine.depthM > aiCfg.visual.surfacedCutoffDepthM && acousticSignal >= 0.48,
        impliesHostile: acousticSignal >= 0.4,
      });
    }

    // -------------------------------------------------------------------------
    // 2. LOGICAL SMOKE PLUMES (always suspicious only, NEVER auto-IDs submarine)
    // -------------------------------------------------------------------------
    let bestSmokeSignal = 0;
    let bestSmokeDatum: Vec2 | null = null;
    for (let p = 0; p < stimuli.smokePlumes.length; p++) {
      const plume = stimuli.smokePlumes[p];
      if (!plume || plume.sourceEntityId === ship.id) continue;
      const pdx = plume.positionM.x - ship.positionM.x;
      const pdz = plume.positionM.z - ship.positionM.z;
      const pDist = Math.hypot(pdx, pdz);
      const maxRange =
        smokeRangeForKind(plume.sourceKind, aiCfg) *
        diff.rangeScale *
        env.visibility *
        env.fogRangeScale *
        (0.5 + 0.5 * plume.intensity);
      if (pDist >= maxRange) continue;

      // Ignore normal intact allied funnel smoke once close enough to identify the allied ship visually.
      if (
        plume.sourceKind === 'funnel' &&
        plume.sourceEntityId &&
        plume.sourceEntityId !== TARGET_SUBMARINE_ENTITY_ID
      ) {
        const srcShip = findShipById(ships, plume.sourceEntityId);
        if (
          srcShip &&
          srcShip.damageState === 'intact' &&
          assessFactionHostility(observerFaction, srcShip.faction) === 'allied' &&
          pDist < baseVisRange * env.visibility * env.fogRangeScale * 0.9
        ) {
          continue;
        }
      }

      const plumeLos = testVisualLineOfSight(
        ship,
        plume.positionM,
        plume.heightM,
        plume.sourceEntityId,
        ships,
        aiCfg,
        obstacles,
      );
      if (!plumeLos.clear) continue;

      const sSig = clamp(Math.pow(1 - pDist / maxRange, 1.1) * plume.intensity, 0, 1);
      if (sSig <= config.minSignalFloor) continue;

      const unc = clamp((95 + pDist * 0.09) * diff.uncertaintyScale, 75, config.maxUncertaintyM);
      const estPos = synthesizeUncertainPosition(
        plume.positionM,
        unc,
        config.seed + 211,
        shipHash,
        bucket + p,
      );
      // Crucial rule: smoke creates a suspicious contact ONLY; identifiedEntityId is ALWAYS null!
      obsBuffer.push({
        correlationKey: `smoke:${plume.id}`,
        identifiedEntityId: null,
        entityKind: 'unknown',
        stimulusKind: 'smoke',
        estimatedPositionM: estPos,
        estimatedDepthM: 0,
        uncertaintyRadiusM: unc,
        confidenceGain: config.baseGainPerS * diff.gainRateScale * (0.45 + 1.1 * sSig) * evalDtS,
        confidenceCeiling: Math.min(aiCfg.smoke.maxConfidenceFromSmoke, 0.28 + sSig * 0.35),
        visualLock: false,
        submergedTrack: false,
        impliesHostile: false,
      });
      if (sSig > bestSmokeSignal) {
        bestSmokeSignal = sSig;
        bestSmokeDatum = estPos;
      }
    }

    // -------------------------------------------------------------------------
    // 3. EXPLOSIONS & GUNFIRE FLASHES
    // -------------------------------------------------------------------------
    let bestIncidentSignal = 0;
    let bestIncidentDatum: Vec2 | null = null;
    for (let e = 0; e < stimuli.explosions.length; e++) {
      const exp = stimuli.explosions[e];
      if (!exp || exp.sourceEntityId === ship.id) continue;
      // Ignore our own depth charges or allied warship gunfire flashes.
      if (exp.kind === 'depthCharge') continue;
      const edx = exp.positionM.x - ship.positionM.x;
      const edz = exp.positionM.z - ship.positionM.z;
      const eDist = Math.hypot(edx, edz);
      const visR = exp.visualRangeM * diff.rangeScale * env.visibility * env.fogRangeScale;
      const acR = exp.acousticRangeM * diff.rangeScale * env.acousticMult;
      const eVis = eDist < visR ? clamp(Math.pow(1 - eDist / visR, 1.1) * exp.intensity, 0, 1) : 0;
      const eAc = eDist < acR ? clamp(Math.pow(1 - eDist / acR, 1.2) * exp.intensity, 0, 1) : 0;
      const eSig = Math.max(eVis, eAc);
      if (eSig <= config.minSignalFloor) continue;

      // Ignore friendly destroyer gun flashes (don't investigate friendly escorts firing).
      if (
        exp.kind === 'gunfire' &&
        exp.sourceEntityId &&
        exp.sourceEntityId !== TARGET_SUBMARINE_ENTITY_ID
      ) {
        const shooter = findShipById(ships, exp.sourceEntityId);
        if (shooter && assessFactionHostility(observerFaction, shooter.faction) === 'allied') {
          continue;
        }
      }

      const unc = clamp((105 + eDist * 0.08) * diff.uncertaintyScale, 80, config.maxUncertaintyM);
      const estPos = synthesizeUncertainPosition(
        exp.positionM,
        unc,
        config.seed + 307,
        shipHash,
        bucket + e,
      );
      const isSubGunfire =
        exp.kind === 'gunfire' && exp.sourceEntityId === TARGET_SUBMARINE_ENTITY_ID;
      obsBuffer.push({
        correlationKey: isSubGunfire ? TARGET_SUBMARINE_ENTITY_ID : `incident:${exp.id}`,
        identifiedEntityId: isSubGunfire && eVis > 0.25 ? TARGET_SUBMARINE_ENTITY_ID : null,
        entityKind: isSubGunfire ? 'submarine' : 'unknown',
        observedFaction: isSubGunfire && eVis > 0.25 ? 'kriegsmarine' : undefined,
        stimulusKind: 'explosion',
        estimatedPositionM: estPos,
        estimatedDepthM: 0,
        uncertaintyRadiusM: unc,
        // Explosions are salient sudden events -> strong immediate investigation jump (still below instant fire!).
        confidenceGain: Math.max(0.28 * eSig, config.baseGainPerS * 2.2 * eSig * evalDtS),
        confidenceCeiling: isSubGunfire ? 0.84 : 0.66,
        visualLock: isSubGunfire && eVis > 0.35 && los.clear,
        submergedTrack: false,
        impliesHostile: isSubGunfire,
      });
      if (eSig > bestIncidentSignal) {
        bestIncidentSignal = eSig;
        bestIncidentDatum = estPos;
      }
    }

    // -------------------------------------------------------------------------
    // 4. OTHER SURFACE VESSELS (identify allies/neutrals + react to damaged/sinking ships)
    // -------------------------------------------------------------------------
    for (let j = 0; j < ships.length; j++) {
      const other = ships[j];
      if (!other || other.id === ship.id || other.damageState === 'sunk') continue;
      const odx = other.positionM.x - ship.positionM.x;
      const odz = other.positionM.z - ship.positionM.z;
      const oDist = Math.hypot(odx, odz);
      const vesselVisRange =
        aiCfg.explosions.damagedVesselVisualRangeM *
        diff.rangeScale *
        env.visibility *
        env.fogRangeScale;
      if (oDist >= vesselVisRange) continue;

      const oHeight = other.hull.freeboardM + aiCfg.visual.vesselSuperstructureHeightM;
      const oLos = testVisualLineOfSight(
        ship,
        other.positionM,
        oHeight,
        other.id,
        ships,
        aiCfg,
        obstacles,
      );
      if (!oLos.clear) continue;

      const oSig = clamp(Math.pow(1 - oDist / vesselVisRange, 1.15), 0, 1);
      if (oSig <= config.minSignalFloor) continue;

      const hostility = assessFactionHostility(observerFaction, other.faction);
      const isDistressed =
        other.damageState === 'damaged' ||
        other.damageState === 'heavilyDamaged' ||
        (other.artilleryDamage?.fireIntensity ?? 0) > 0.1;

      // Register the surface ship itself (identified with true faction so allied ships are NEVER attacked!).
      obsBuffer.push({
        correlationKey: `ship:${other.id}`,
        identifiedEntityId: other.id,
        entityKind: 'surfaceShip',
        observedFaction: other.faction,
        stimulusKind: 'visual',
        estimatedPositionM: other.positionM,
        estimatedDepthM: 0,
        uncertaintyRadiusM: 35,
        confidenceGain: 0.45 * oSig * evalDtS + 0.18,
        confidenceCeiling: 0.92,
        visualLock: true,
        submergedTrack: false,
        impliesHostile: hostility === 'hostile',
      });

      // If an allied vessel is damaged/burning/sinking, raise a separate unidentified attack-area
      // investigation stimulus near it (never blaming or targeting the allied ship itself!).
      if (isDistressed && hostility === 'allied') {
        const unc = clamp(115 * diff.uncertaintyScale, 75, config.maxUncertaintyM);
        const estPos = synthesizeUncertainPosition(
          other.positionM,
          unc,
          config.seed + 409,
          shipHash,
          bucket + j,
        );
        obsBuffer.push({
          correlationKey: `distress:${other.id}`,
          identifiedEntityId: null,
          entityKind: 'unknown',
          stimulusKind: 'damagedVessel',
          estimatedPositionM: estPos,
          estimatedDepthM: 0,
          uncertaintyRadiusM: unc,
          confidenceGain: Math.max(0.24 * oSig, config.baseGainPerS * 1.8 * oSig * evalDtS),
          confidenceCeiling: 0.64,
          visualLock: false,
          submergedTrack: false,
          impliesHostile: false,
        });
        if (oSig > bestIncidentSignal) {
          bestIncidentSignal = oSig;
          bestIncidentDatum = estPos;
        }
      }
    }

    // -------------------------------------------------------------------------
    // 5. UPDATE INDEPENDENT CONTACT REGISTRY & TARGETING SYSTEM
    // -------------------------------------------------------------------------
    const nextContacts = updateContactRegistry(
      ship.contacts ?? [],
      obsBuffer,
      observerFaction,
      timeS,
      evalDtS,
      aiCfg.contacts,
    );

    const nextTargeting: VesselTargetingState = evaluateTargeting({
      observer: ship,
      contacts: nextContacts,
      previous: ship.targeting,
      ships,
      submarine,
      timeS,
      config: aiCfg.targeting,
    });

    // -------------------------------------------------------------------------
    // 6. UPDATE COMPATIBLE AWARENESS TELEMETRY & EMIT NON-OMNISCIENT FSM INTEL
    // -------------------------------------------------------------------------
    const activeChannel: PerceptionChannel =
      activeVisual && (activeAcoustic || sonarActive)
        ? 'combined'
        : activeVisual
          ? 'visual'
          : activeAcoustic || sonarActive
            ? 'acoustic'
            : 'none';

    const subPeakSignal = clamp(
      Math.max(visualSignal, acousticSignal, sonarSignal) +
        0.18 * Math.min(visualSignal, Math.max(acousticSignal, sonarSignal)),
      0,
      1,
    );
    const envPeakSignal = Math.max(bestSmokeSignal * 0.65, bestIncidentSignal * 0.85, launchSignal);
    const peakSignal = Math.max(subPeakSignal, envPeakSignal);

    let awareness = prev.awareness;
    let holdRemainingS = prev.holdRemainingS;

    if (peakSignal > config.minSignalFloor) {
      // Weak smoke/incident-only cues cap awareness below confirmed tracking unless submarine is sensed.
      const subCeiling =
        subPeakSignal > config.minSignalFloor ? clamp(0.32 + subPeakSignal * 0.95, 0.32, 1) : 0;
      const envCeiling =
        Math.max(launchSignal, bestIncidentSignal) > config.minSignalFloor
          ? clamp(0.45 + Math.max(launchSignal, bestIncidentSignal) * 0.25, 0.45, 0.66)
          : bestSmokeSignal > config.minSignalFloor
            ? clamp(0.28 + bestSmokeSignal * 0.24, 0.28, 0.5)
            : 0;
      const signalCeiling = Math.max(subCeiling, envCeiling);
      const gain = config.baseGainPerS * diff.gainRateScale * (0.28 + 1.55 * peakSignal) * evalDtS;
      if (awareness < signalCeiling) {
        awareness = Math.min(signalCeiling, awareness + gain);
      } else {
        awareness = Math.max(signalCeiling, awareness - config.baseDecayPerS * 0.45 * evalDtS);
      }
      holdRemainingS = config.signalHoldGraceS;
    } else {
      holdRemainingS = Math.max(0, holdRemainingS - evalDtS);
      if (holdRemainingS <= 0) {
        awareness = Math.max(0, awareness - config.baseDecayPerS * diff.decayRateScale * evalDtS);
      }
    }

    const level = resolveAwarenessLevel(awareness, prev.level, config);

    // Pick the primary tactical contact (selected hostile target, else strongest active non-allied contact).
    const primaryContact = pickPrimaryContact(nextContacts, nextTargeting);
    const certainty = clamp(
      primaryContact?.active
        ? primaryContact.confidence * (0.45 + 0.55 * peakSignal)
        : prev.certainty * Math.exp(-evalDtS * 0.15),
      0,
      1,
    );

    let estimatedDatumM = prev.estimatedDatumM;
    let estimatedBearingDeg = prev.estimatedBearingDeg;
    let estimatedRangeM = prev.estimatedRangeM;
    let uncertaintyRadiusM = prev.uncertaintyRadiusM;

    if (primaryContact && primaryContact.active && awareness >= config.suspiciousDown) {
      estimatedDatumM = primaryContact.estimatedPositionM;
      uncertaintyRadiusM = primaryContact.uncertaintyRadiusM;
      estimatedBearingDeg = normalizeHeadingDeg(
        Math.atan2(estimatedDatumM.x - ship.positionM.x, estimatedDatumM.z - ship.positionM.z) *
          RAD_TO_DEG,
      );
      estimatedRangeM = Math.hypot(
        estimatedDatumM.x - ship.positionM.x,
        estimatedDatumM.z - ship.positionM.z,
      );
    } else if (bestIncidentDatum && bestIncidentSignal > config.minSignalFloor) {
      estimatedDatumM = bestIncidentDatum;
      uncertaintyRadiusM = 120 * diff.uncertaintyScale;
      estimatedBearingDeg = normalizeHeadingDeg(
        Math.atan2(bestIncidentDatum.x - ship.positionM.x, bestIncidentDatum.z - ship.positionM.z) *
          RAD_TO_DEG,
      );
      estimatedRangeM = Math.hypot(
        bestIncidentDatum.x - ship.positionM.x,
        bestIncidentDatum.z - ship.positionM.z,
      );
    } else if (bestSmokeDatum && bestSmokeSignal > config.minSignalFloor) {
      estimatedDatumM = bestSmokeDatum;
      uncertaintyRadiusM = 140 * diff.uncertaintyScale;
      estimatedBearingDeg = normalizeHeadingDeg(
        Math.atan2(bestSmokeDatum.x - ship.positionM.x, bestSmokeDatum.z - ship.positionM.z) *
          RAD_TO_DEG,
      );
      estimatedRangeM = Math.hypot(
        bestSmokeDatum.x - ship.positionM.x,
        bestSmokeDatum.z - ship.positionM.z,
      );
    } else if (
      awareness <= config.clearThreshold &&
      (!primaryContact || primaryContact.status === 'lost')
    ) {
      estimatedDatumM = null;
      estimatedBearingDeg = null;
      estimatedRangeM = null;
      uncertaintyRadiusM = 0;
    } else if (estimatedDatumM !== null) {
      // Freeze last datum on signal loss and expand uncertainty ring smoothly.
      uncertaintyRadiusM = Math.min(
        config.maxUncertaintyM,
        uncertaintyRadiusM + config.uncertaintyGrowthPerS * evalDtS,
      );
    }

    // Emit non-omniscient VesselIntelEvents into the FSM.
    let lastEmitTimeS = prev.lastEmitTimeS;
    let alertEmitted = prev.alertEmitted;
    let contactLostEmitted = prev.contactLostEmitted;
    const emitted: VesselIntelEvent[] = [];
    const canEmit = timeS - lastEmitTimeS >= config.intelEmitIntervalS;

    const sel = nextTargeting.selectedTarget;
    if (!sel && torpedoAlertCue && awareness >= diff.alertEmitThreshold && canEmit) {
      emitted.push({
        kind: 'torpedoAlert',
        bearingDeg: torpedoAlertCue.bearingDeg,
        estimatedRangeM: torpedoAlertCue.rangeM,
        positionM: synthesizeUncertainPosition(
          torpedoAlertCue.pos,
          config.baseUncertaintyM,
          config.seed,
          shipHash,
          bucket,
        ),
        confidence: clamp(awareness, 0.42, 0.68),
        source: 'detection:torpedo',
      });
      lastEmitTimeS = timeS;
      alertEmitted = true;
      contactLostEmitted = false;
    } else if (sel !== null && (canEmit || prev.level !== 'TRACKING' || aiState !== 'ENGAGING')) {
      const eventKind = sel.hasVisualLock
        ? 'visualSighting'
        : sel.hasSubmergedTrack
          ? 'sonarContact'
          : 'acousticContact';
      emitted.push({
        kind: eventKind,
        positionM: sel.aimPositionM,
        ...(estimatedBearingDeg !== null ? { bearingDeg: estimatedBearingDeg } : {}),
        estimatedRangeM: sel.rangeM,
        confidence: clamp(Math.max(0.78, sel.confidence), 0.78, 0.98),
        source: `targeting:${sel.stimulusKind}`,
      });
      lastEmitTimeS = timeS;
      alertEmitted = true;
      contactLostEmitted = false;
    } else if (primaryContact && primaryContact.active) {
      const isSmokeOnly = primaryContact.stimulusKind === 'smoke';
      const isExplosionOrDistress =
        primaryContact.stimulusKind === 'explosion' ||
        primaryContact.stimulusKind === 'damagedVessel';
      if (isExplosionOrDistress && (canEmit || !alertEmitted)) {
        emitted.push({
          kind: primaryContact.stimulusKind === 'explosion' ? 'explosionCue' : 'damagedVesselCue',
          positionM: primaryContact.estimatedPositionM,
          ...(estimatedBearingDeg !== null ? { bearingDeg: estimatedBearingDeg } : {}),
          ...(estimatedRangeM !== null ? { estimatedRangeM } : {}),
          confidence: clamp(Math.max(0.5, primaryContact.confidence), 0.45, 0.68),
          source: `detection:${primaryContact.stimulusKind}`,
        });
        lastEmitTimeS = timeS;
        alertEmitted = true;
        contactLostEmitted = false;
      } else if (
        isSmokeOnly &&
        primaryContact.confidence >= aiCfg.contacts.clueThreshold &&
        (canEmit || !alertEmitted)
      ) {
        emitted.push({
          kind: 'smokeSighting',
          positionM: primaryContact.estimatedPositionM,
          ...(estimatedBearingDeg !== null ? { bearingDeg: estimatedBearingDeg } : {}),
          ...(estimatedRangeM !== null ? { estimatedRangeM } : {}),
          // Smoke stays in suspicious/investigating confidence band — never confirmed hostile!
          confidence: clamp(primaryContact.confidence, 0.24, aiCfg.smoke.maxConfidenceFromSmoke),
          source: 'detection:smoke',
        });
        lastEmitTimeS = timeS;
        alertEmitted = true;
        contactLostEmitted = false;
      } else if (
        primaryContact.confidence >= diff.alertEmitThreshold &&
        (canEmit || !alertEmitted || prev.level === 'UNAWARE' || prev.level === 'SUSPICIOUS')
      ) {
        emitted.push({
          kind:
            primaryContact.stimulusKind === 'visual' || primaryContact.stimulusKind === 'periscope'
              ? 'visualSighting'
              : primaryContact.stimulusKind === 'sonar'
                ? 'sonarContact'
                : 'acousticContact',
          positionM: primaryContact.estimatedPositionM,
          ...(estimatedBearingDeg !== null ? { bearingDeg: estimatedBearingDeg } : {}),
          ...(estimatedRangeM !== null ? { estimatedRangeM } : {}),
          confidence: clamp(primaryContact.confidence, 0.42, 0.68),
          source: `detection:${primaryContact.stimulusKind}`,
        });
        lastEmitTimeS = timeS;
        alertEmitted = true;
        contactLostEmitted = false;
      } else if (
        primaryContact.confidence >= aiCfg.contacts.clueThreshold &&
        awareness >= config.suspiciousUp &&
        (canEmit || prev.level === 'UNAWARE')
      ) {
        emitted.push({
          kind: activeVisual ? 'visualSighting' : 'acousticContact',
          positionM: primaryContact.estimatedPositionM,
          ...(estimatedBearingDeg !== null ? { bearingDeg: estimatedBearingDeg } : {}),
          ...(estimatedRangeM !== null ? { estimatedRangeM } : {}),
          confidence: clamp(primaryContact.confidence, 0.22, 0.34),
          source: 'detection:clue',
        });
        lastEmitTimeS = timeS;
        contactLostEmitted = false;
      }
    } else if (
      sel === null &&
      activeChannel === 'none' &&
      bestSmokeSignal <= config.minSignalFloor &&
      !torpedoAlertCue &&
      bestIncidentSignal <= config.minSignalFloor
    ) {
      if (
        alertEmitted &&
        !contactLostEmitted &&
        (awareness <= config.trackLossThreshold ||
          nextTargeting.invalidReason === 'contactLost' ||
          nextTargeting.invalidReason === 'targetDestroyed')
      ) {
        emitted.push({
          kind: nextTargeting.invalidReason === 'targetDestroyed' ? 'allClear' : 'contactLost',
          source: 'detection:loss',
        });
        contactLostEmitted = true;
        if (nextTargeting.invalidReason === 'targetDestroyed') {
          alertEmitted = false;
        }
        lastEmitTimeS = timeS;
      }
      if (alertEmitted && awareness <= config.clearThreshold) {
        emitted.push({
          kind: 'allClear',
          source: 'detection:clear',
        });
        alertEmitted = false;
        contactLostEmitted = false;
        lastEmitTimeS = timeS;
      }
    }

    if (emitted.length > 0) {
      eventsByShipId.set(ship.id, emitted);
    }

    const nextPerception: VesselPerceptionState = Object.freeze({
      awareness,
      level,
      visualSignal,
      acousticSignal,
      sonarSignal,
      activeChannel,
      certainty,
      effectiveVisualRangeM,
      effectiveAcousticRangeM,
      effectiveSonarRangeM,
      estimatedDatumM,
      estimatedBearingDeg,
      estimatedRangeM,
      uncertaintyRadiusM,
      holdRemainingS,
      lastEmitTimeS,
      alertEmitted,
      contactLostEmitted,
      lastEvalTimeS: timeS,
      lastSonarPingS,
      visualLosBlockedBy: los.blockedBy,
    });

    nextShips.push({
      ...ship,
      perception: nextPerception,
      contacts: nextContacts,
      targeting: nextTargeting,
    });
    anyShipUpdated = true;
  }

  return {
    ships: anyShipUpdated ? nextShips : ships,
    eventsByShipId,
    asdicPings: Object.freeze(asdicPings),
    nextAsdicPingId,
  };
}

function findShipById(ships: readonly NavalShipState[], id: string): NavalShipState | undefined {
  for (let i = 0; i < ships.length; i++) {
    const s = ships[i];
    if (s && s.id === id) return s;
  }
  return undefined;
}

function pickPrimaryContact(
  contacts: readonly NavalContact[],
  targeting: VesselTargetingState,
): NavalContact | null {
  if (targeting.selectedTarget) {
    for (let i = 0; i < contacts.length; i++) {
      const c = contacts[i];
      if (c && c.contactId === targeting.selectedTarget.contactId) return c;
    }
  }
  let best: NavalContact | null = null;
  for (let i = 0; i < contacts.length; i++) {
    const c = contacts[i];
    if (!c || c.hostility === 'allied' || c.hostility === 'neutral') continue;
    if (
      !best ||
      (c.active && !best.active) ||
      (c.active === best.active && c.confidence > best.confidence)
    ) {
      best = c;
    }
  }
  return best;
}
