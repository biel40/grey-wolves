import { stepShipArtilleryDamage } from './artilleryImpacts.ts';
import type { BathymetryConfig } from './bathymetry.ts';
import {
  DEFAULT_SHIP_DAMAGE_CONFIG,
  type NavalGroupConfig,
  type ShipDamageConfig,
} from './config.ts';
import {
  applyAvoidance,
  computeAvoidance,
  handlingHorizonS,
  stepAvoidance,
  keepsStation,
  stationKeepingOrders,
  type FormationGuidance,
  type SeaObstacle,
} from './formationSteering.ts';
import { FleetIndex } from './fleetIndex.ts';
import { stepHullMotion } from './hullSinkingDynamics.ts';
import { DEG_TO_RAD, clamp, normalizeHeadingDeg } from './math.ts';
import { intersectShipStructure } from './shipHitGeometry.ts';
import {
  applyStructuralShipHit,
  damagedClassConfig,
  shipSurvivalStateOf,
  stepStructuralShip,
  structureMetricsOf,
} from './shipStructure.ts';
import { createShipStructure, type ShipSurvivalState } from './structuralDamage.ts';
import type { NavalShipState, ShipClass, ShipDamageState, Vec2, WreckRecord } from './types.ts';
import {
  createVesselAiState,
  recordDirectAiTransition,
  resolveDamageAiState,
  sanitizeWaypoints,
  stepVesselAi,
  type VesselAiController,
  type VesselAiState,
  type VesselIntelEvent,
  type VesselWaypoint,
} from './vesselAi.ts';
import {
  affiliationForFaction,
  G_CLASS_DESTROYER_HULL,
  getVesselClassConfig,
  MERCHANT_CARGO_HULL,
  TRIBAL_CLASS_DESTROYER_HULL,
  type VesselFaction,
} from './vesselClasses.ts';
import {
  applyIntelEventToKnowledge,
  EMPTY_VESSEL_KNOWLEDGE,
  type VesselTransitionReason,
} from './vesselEvents.ts';
import {
  ZERO_VESSEL_COOLDOWNS,
  type VesselFsmCallbacks,
  type VesselFsmConfig,
} from './vesselFsm.ts';
import { stepVesselNavigation } from './vesselNavigation.ts';

export { G_CLASS_DESTROYER_HULL, MERCHANT_CARGO_HULL, TRIBAL_CLASS_DESTROYER_HULL };

export interface MerchantShipInit {
  readonly id?: string;
  readonly name?: string;
  readonly positionM: Vec2;
  readonly headingDeg?: number;
  readonly speedMps?: number;
  readonly maxHits?: number;
  /** Seconds the ship stays afloat once mortally damaged (default: ship damage config). */
  readonly founderS?: number;
  /** Gross register tonnage (GRT), default 5,500 GRT for a WWII Atlantic freighter. */
  readonly tonnageGrt?: number;
  /** Optional autonomous patrol waypoints (omitted = static/constant-course merchant). */
  readonly waypoints?: readonly VesselWaypoint[];
  readonly loopPatrol?: boolean;
}

export interface NavalVesselInit {
  readonly id?: string;
  readonly name?: string;
  readonly shipClass: ShipClass;
  readonly faction?: VesselFaction;
  readonly positionM: Vec2;
  readonly headingDeg?: number;
  readonly speedMps?: number;
  readonly maxHits?: number;
  readonly founderS?: number;
  readonly tonnageGrt?: number;
  readonly initialIntegrity?: number;
  readonly initialAiState?: VesselAiState;
  readonly waypoints?: readonly VesselWaypoint[];
  readonly loopPatrol?: boolean;
  /** Enable autonomous AI/navigation controller (default true for warships, false for static merchants). */
  readonly autonomous?: boolean;
  readonly spawnGeneration?: number;
  /** Per-vessel FSM tuning merged over the class defaults (scenario behaviour profile). */
  readonly fsmOverrides?: Partial<VesselFsmConfig>;
}

export interface DestroyerInit {
  readonly id?: string;
  readonly name?: string;
  readonly positionM: Vec2;
  readonly headingDeg?: number;
  readonly speedMps?: number;
  readonly maxHits?: number;
  readonly founderS?: number;
  readonly initialIntegrity?: number;
  readonly initialAiState?: VesselAiState;
  readonly waypoints?: readonly VesselWaypoint[];
  readonly loopPatrol?: boolean;
  readonly spawnGeneration?: number;
  /** Per-vessel FSM tuning merged over the class defaults (scenario behaviour profile). */
  readonly fsmOverrides?: Partial<VesselFsmConfig>;
}

export interface ShipDebugPatch {
  readonly targetSpeedMps?: number;
  readonly targetHeadingDeg?: number;
  readonly integrity?: number;
  readonly aiState?: VesselAiState;
  readonly waypoints?: readonly VesselWaypoint[];
  readonly loop?: boolean;
}

export interface StepShipsOptions {
  readonly timeS?: number;
  readonly bathymetry?: BathymetryConfig;
  readonly eventsByShipId?: ReadonlyMap<string, readonly VesselIntelEvent[]>;
  readonly aiController?: VesselAiController;
  readonly callbacks?: VesselFsmCallbacks;
  /** Per-member station orders from the naval group layer (keyed by ship id). */
  readonly formation?: ReadonlyMap<string, FormationGuidance>;
  /** Enables station keeping and collision avoidance between autonomous vessels. */
  readonly groupConfig?: NavalGroupConfig;
  /** The player's boat while it shows on the surface: merchants steer clear of it. */
  readonly surfacedBoats?: readonly SeaObstacle[];
}

const fleetIndex = new FleetIndex();
const nearby: number[] = [];
const obstacles: SeaObstacle[] = [];

/** Generic data-driven factory for any surface naval vessel registered in `VESSEL_CLASS_REGISTRY`. */
export function createNavalVessel(init: NavalVesselInit): NavalShipState {
  const cls = getVesselClassConfig(init.shipClass);
  const faction = init.faction ?? cls.faction;
  const affiliation = affiliationForFaction(faction);
  const maxHits = Math.max(1, Math.round(init.maxHits ?? cls.damage.maxHits));
  const headingDeg = normalizeHeadingDeg(init.headingDeg ?? 0);
  const waypoints = sanitizeWaypoints(init.waypoints);
  const autonomous = init.autonomous ?? (cls.role !== 'merchant' || waypoints.length > 0);
  const defaultSpeed =
    autonomous && (init.initialAiState ?? (waypoints.length > 0 ? 'PATROL' : 'IDLE')) === 'PATROL'
      ? cls.navigation.cruiseSpeedMps
      : 0;
  const speedMps = clamp(init.speedMps ?? defaultSpeed, 0, cls.navigation.maxSpeedMps);
  const integrity = clamp(init.initialIntegrity ?? 1, 0, 1);
  const founderS = validFounderS(
    init.founderS,
    DEFAULT_SHIP_DAMAGE_CONFIG.founderS[init.shipClass],
  );
  const damageState: ShipDamageState =
    integrity <= 0 ? 'heavilyDamaged' : integrity < 1 ? 'damaged' : 'intact';

  const ai = autonomous
    ? createVesselAiState({
        ...(init.initialAiState ? { initialState: init.initialAiState } : {}),
        headingDeg,
        speedMps,
        waypoints,
        loop: init.loopPatrol ?? true,
        ...(init.fsmOverrides
          ? { fsmConfig: Object.freeze({ ...cls.fsm, ...init.fsmOverrides }) }
          : {}),
      })
    : undefined;

  const resolvedAi = ai
    ? Object.freeze({
        ...ai,
        state: resolveDamageAiState(
          damageState,
          integrity,
          cls.damage.disabledIntegrityThreshold,
          ai.state,
        ),
      })
    : undefined;

  return Object.freeze({
    id: init.id ?? `${cls.role}-1`,
    name: init.name ?? cls.defaultName,
    shipClass: init.shipClass,
    faction,
    affiliation,
    role: cls.role,
    positionM: Object.freeze({ x: init.positionM.x, z: init.positionM.z }),
    headingDeg,
    speedMps,
    hull: cls.hull,
    hitCount: damageState === 'heavilyDamaged' ? maxHits : damageState === 'damaged' ? 1 : 0,
    maxHits,
    integrity,
    damageState,
    survivalState:
      damageState === 'heavilyDamaged'
        ? 'DOOMED'
        : damageState === 'damaged'
          ? 'DAMAGED'
          : 'OPERATIONAL',
    damageListDeg: 0,
    damageSinkM: 0,
    founderS,
    founderingS: 0,
    tonnageGrt: Math.max(0, Math.round(init.tonnageGrt ?? cls.tonnageGrt)),
    targetHeadingDeg: headingDeg,
    targetSpeedMps: speedMps,
    rudderAngle: 0,
    turnHeelDeg: 0,
    ...(resolvedAi ? { ai: resolvedAi } : {}),
    ...(init.spawnGeneration !== undefined ? { spawnGeneration: init.spawnGeneration } : {}),
    ...(cls.structure ? { structure: createShipStructure(cls.structure) } : {}),
  });
}

/** Creates a reusable static (or optionally autonomous) WWII merchant cargo ship entity. */
export function createMerchantShip(init: MerchantShipInit): NavalShipState {
  const cls = getVesselClassConfig('merchantCargo');
  const maxHits = Math.max(1, Math.round(init.maxHits ?? cls.damage.maxHits));
  const headingDeg = normalizeHeadingDeg(init.headingDeg ?? 15);
  const speedMps = Math.max(0, init.speedMps ?? 0);
  const waypoints = sanitizeWaypoints(init.waypoints);
  const ai =
    waypoints.length > 0
      ? createVesselAiState({
          headingDeg,
          speedMps: init.speedMps ?? cls.navigation.cruiseSpeedMps,
          waypoints,
          loop: init.loopPatrol ?? true,
        })
      : undefined;
  return Object.freeze({
    id: init.id ?? 'merchant-1',
    name: init.name ?? cls.defaultName,
    shipClass: 'merchantCargo',
    faction: 'alliedMerchant',
    affiliation: 'hostile',
    role: 'merchant',
    positionM: Object.freeze({ x: init.positionM.x, z: init.positionM.z }),
    headingDeg,
    speedMps,
    hull: MERCHANT_CARGO_HULL,
    hitCount: 0,
    maxHits,
    integrity: 1,
    damageState: 'intact',
    survivalState: 'OPERATIONAL',
    damageListDeg: 0,
    damageSinkM: 0,
    founderS: validFounderS(init.founderS, DEFAULT_SHIP_DAMAGE_CONFIG.founderS.merchantCargo),
    founderingS: 0,
    tonnageGrt: Math.max(0, Math.round(init.tonnageGrt ?? cls.tonnageGrt)),
    ...(ai ? { ai, targetHeadingDeg: headingDeg, targetSpeedMps: ai.targetSpeedMps } : {}),
    ...(cls.structure ? { structure: createShipStructure(cls.structure) } : {}),
  });
}

/** Creates a Royal Navy G-class destroyer entity (e.g. HMS Griffin H31). */
export function createGClassDestroyer(init: DestroyerInit): NavalShipState {
  return createNavalVessel({
    id: init.id ?? 'destroyer-1',
    name: init.name ?? 'HMS Griffin (H31)',
    shipClass: 'gClassDestroyer',
    positionM: init.positionM,
    headingDeg: init.headingDeg ?? 0,
    ...(init.speedMps !== undefined ? { speedMps: init.speedMps } : {}),
    ...(init.maxHits !== undefined ? { maxHits: init.maxHits } : {}),
    ...(init.founderS !== undefined ? { founderS: init.founderS } : {}),
    ...(init.initialIntegrity !== undefined ? { initialIntegrity: init.initialIntegrity } : {}),
    ...(init.initialAiState !== undefined ? { initialAiState: init.initialAiState } : {}),
    ...(init.waypoints !== undefined ? { waypoints: init.waypoints } : {}),
    ...(init.loopPatrol !== undefined ? { loopPatrol: init.loopPatrol } : {}),
    ...(init.spawnGeneration !== undefined ? { spawnGeneration: init.spawnGeneration } : {}),
    ...(init.fsmOverrides !== undefined ? { fsmOverrides: init.fsmOverrides } : {}),
    autonomous: true,
  });
}

/** Creates a Royal Navy Tribal-class destroyer entity (1941 config, e.g. HMS Cossack G03). */
export function createTribalClassDestroyer(init: DestroyerInit): NavalShipState {
  return createNavalVessel({
    id: init.id ?? 'tribal-1',
    name: init.name ?? 'HMS Cossack (G03)',
    shipClass: 'tribalClassDestroyer',
    positionM: init.positionM,
    headingDeg: init.headingDeg ?? 0,
    ...(init.speedMps !== undefined ? { speedMps: init.speedMps } : {}),
    ...(init.maxHits !== undefined ? { maxHits: init.maxHits } : {}),
    ...(init.founderS !== undefined ? { founderS: init.founderS } : {}),
    ...(init.initialIntegrity !== undefined ? { initialIntegrity: init.initialIntegrity } : {}),
    ...(init.initialAiState !== undefined ? { initialAiState: init.initialAiState } : {}),
    ...(init.waypoints !== undefined ? { waypoints: init.waypoints } : {}),
    ...(init.loopPatrol !== undefined ? { loopPatrol: init.loopPatrol } : {}),
    ...(init.spawnGeneration !== undefined ? { spawnGeneration: init.spawnGeneration } : {}),
    ...(init.fsmOverrides !== undefined ? { fsmOverrides: init.fsmOverrides } : {}),
    autonomous: true,
  });
}

function validFounderS(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

export function sanitizeShip(ship: NavalShipState): NavalShipState {
  const cls = getVesselClassConfig(ship.shipClass);
  const maxHits = Math.max(1, Math.round(ship.maxHits));
  const hitCount = clamp(Math.round(ship.hitCount), 0, maxHits);
  const founderS = validFounderS(
    ship.founderS,
    DEFAULT_SHIP_DAMAGE_CONFIG.founderS[ship.shipClass],
  );
  const sunk = ship.damageState === 'sunk';
  const defaultIntegrity = sunk ? 0 : clamp(1 - hitCount / maxHits, 0, 1);
  const integrity =
    ship.integrity !== undefined && Number.isFinite(ship.integrity)
      ? sunk
        ? 0
        : clamp(ship.integrity, 0, 1)
      : defaultIntegrity;
  const classified: ShipDamageState =
    integrity <= 0
      ? 'heavilyDamaged'
      : ship.integrity !== undefined && integrity < 1
        ? 'damaged'
        : classifyDamageState(hitCount, maxHits);
  const founderingS =
    classified === 'heavilyDamaged' || sunk
      ? sunk
        ? founderS
        : clamp(Number.isFinite(ship.founderingS) ? ship.founderingS : 0, 0, founderS)
      : 0;
  const damageState: ShipDamageState =
    sunk || (!cls.structure && founderingS >= founderS) ? 'sunk' : classified;
  const headingDeg = normalizeHeadingDeg(Number.isFinite(ship.headingDeg) ? ship.headingDeg : 0);
  const speedMps =
    damageState === 'sunk' ? 0 : Number.isFinite(ship.speedMps) ? Math.max(0, ship.speedMps) : 0;

  const faction = ship.faction ?? cls.faction;
  const affiliation = ship.affiliation ?? affiliationForFaction(faction);
  const role = ship.role ?? cls.role;

  let ai = ship.ai;
  if (ai) {
    const waypoints = sanitizeWaypoints(ai.patrol?.waypoints);
    const patrol =
      waypoints.length > 0
        ? {
            waypoints,
            loop: ai.patrol?.loop ?? true,
            currentIndex: clamp(Math.floor(ai.patrol?.currentIndex ?? 0), 0, waypoints.length - 1),
          }
        : undefined;
    const state = resolveDamageAiState(
      damageState,
      integrity,
      cls.damage.disabledIntegrityThreshold,
      ai.state,
    );
    ai = {
      state,
      stateTimeS: Number.isFinite(ai.stateTimeS) ? Math.max(0, ai.stateTimeS) : 0,
      ...(patrol ? { patrol } : {}),
      targetHeadingDeg: normalizeHeadingDeg(
        Number.isFinite(ai.targetHeadingDeg) ? ai.targetHeadingDeg : headingDeg,
      ),
      targetSpeedMps: Number.isFinite(ai.targetSpeedMps)
        ? clamp(ai.targetSpeedMps, 0, cls.navigation.maxSpeedMps)
        : speedMps,
      knowledge: ai.knowledge ?? EMPTY_VESSEL_KNOWLEDGE,
      cooldowns: ai.cooldowns ?? ZERO_VESSEL_COOLDOWNS,
      ...(ai.search ? { search: ai.search } : {}),
      transitionHistory: ai.transitionHistory ?? [],
      nextTransitionId:
        Number.isFinite(ai.nextTransitionId) && ai.nextTransitionId >= 1
          ? Math.floor(ai.nextTransitionId)
          : 1,
      lastLifecycleEvents: ai.lastLifecycleEvents ?? [],
      ...(ai.fsmConfig ? { fsmConfig: ai.fsmConfig } : {}),
    };
  }

  const sanitizedStructure = cls.structure
    ? ship.structure &&
      ship.structure.sections.length === cls.structure.sections.length &&
      ship.structure.joints.length === cls.structure.jointStrength.length
      ? ship.structure
      : createShipStructure(cls.structure)
    : undefined;
  const sanitizedSurvival: ShipSurvivalState =
    damageState === 'sunk'
      ? 'SUNK'
      : damageState === 'heavilyDamaged'
        ? 'DOOMED'
        : ship.survivalState && ship.survivalState !== 'SUNK' && ship.survivalState !== 'DOOMED'
          ? ship.survivalState
          : damageState === 'intact'
            ? 'OPERATIONAL'
            : 'DAMAGED';

  return {
    id: ship.id,
    name: ship.name,
    shipClass: ship.shipClass,
    ...(ship.variant ? { variant: ship.variant } : {}),
    ...(ship.convoyType ? { convoyType: ship.convoyType } : {}),
    faction,
    affiliation,
    role,
    positionM: {
      x: Number.isFinite(ship.positionM.x) ? ship.positionM.x : 0,
      z: Number.isFinite(ship.positionM.z) ? ship.positionM.z : 0,
    },
    headingDeg,
    speedMps,
    hull: ship.hull,
    hitCount,
    maxHits,
    integrity,
    damageState,
    survivalState: sanitizedSurvival,
    damageListDeg: Number.isFinite(ship.damageListDeg) ? ship.damageListDeg : 0,
    damageSinkM: Number.isFinite(ship.damageSinkM) ? Math.max(0, ship.damageSinkM) : 0,
    founderS,
    founderingS,
    tonnageGrt:
      ship.tonnageGrt !== undefined && Number.isFinite(ship.tonnageGrt)
        ? Math.max(0, Math.round(ship.tonnageGrt))
        : cls.tonnageGrt,
    ...(ship.targetHeadingDeg !== undefined && Number.isFinite(ship.targetHeadingDeg)
      ? { targetHeadingDeg: normalizeHeadingDeg(ship.targetHeadingDeg) }
      : ai
        ? { targetHeadingDeg: ai.targetHeadingDeg }
        : {}),
    ...(ship.targetSpeedMps !== undefined && Number.isFinite(ship.targetSpeedMps)
      ? { targetSpeedMps: clamp(ship.targetSpeedMps, 0, cls.navigation.maxSpeedMps) }
      : ai
        ? { targetSpeedMps: ai.targetSpeedMps }
        : {}),
    ...(ship.rudderAngle !== undefined && Number.isFinite(ship.rudderAngle)
      ? { rudderAngle: clamp(ship.rudderAngle, -1, 1) }
      : ai
        ? { rudderAngle: 0 }
        : {}),
    ...(ship.turnHeelDeg !== undefined && Number.isFinite(ship.turnHeelDeg)
      ? {
          turnHeelDeg: clamp(
            ship.turnHeelDeg,
            -cls.navigation.maxHeelDeg,
            cls.navigation.maxHeelDeg,
          ),
        }
      : ai
        ? { turnHeelDeg: 0 }
        : {}),
    ...(ai ? { ai } : {}),
    ...(ship.perception ? { perception: ship.perception } : {}),
    ...(ship.contacts ? { contacts: ship.contacts } : {}),
    ...(ship.targeting ? { targeting: ship.targeting } : {}),
    ...(ship.spawnGeneration !== undefined ? { spawnGeneration: ship.spawnGeneration } : {}),
    ...(ship.groupId !== undefined ? { groupId: ship.groupId } : {}),
    ...(ship.artilleryDamage ? { artilleryDamage: ship.artilleryDamage } : {}),
    ...(sanitizedStructure ? { structure: sanitizedStructure } : {}),
    ...(ship.damageTrimDeg !== undefined && Number.isFinite(ship.damageTrimDeg)
      ? { damageTrimDeg: ship.damageTrimDeg }
      : {}),
    ...(cls.structure && ship.hullMotion ? { hullMotion: ship.hullMotion } : {}),
    ...(sunk && ship.wreckAgeS !== undefined && Number.isFinite(ship.wreckAgeS)
      ? { wreckAgeS: Math.max(0, ship.wreckAgeS) }
      : {}),
  };
}

export function classifyDamageState(hitCount: number, maxHits: number): ShipDamageState {
  if (hitCount <= 0) return 'intact';
  if (hitCount >= maxHits) return 'heavilyDamaged';
  return 'damaged';
}

/**
 * Applies a torpedo hit to a naval entity, updating its integrity, damage state, AI state,
 * transition history, list and sinkage. A hit on a foundering ship cuts its remaining afloat
 * time; a sunk ship is unaffected.
 */
export function applyShipHit(
  ship: NavalShipState,
  localImpactX: number,
  config: ShipDamageConfig = DEFAULT_SHIP_DAMAGE_CONFIG,
  powerFraction = 1,
  timeS = 0,
  localImpactZ = 0,
  depthM = 3,
  localImpactY?: number,
): NavalShipState {
  if (ship.damageState === 'sunk') return ship;
  const cls = getVesselClassConfig(ship.shipClass);
  const cut =
    ship.shipClass === 'merchantCargo' ? config.extraHitFounderCut : cls.damage.extraHitFounderCut;
  const power = clamp(Number.isFinite(powerFraction) ? powerFraction : 1, 0.2, 1.5);

  // Sectional classes: the hit is resolved by the structure at its exact position and depth.
  const structural = applyStructuralShipHit(ship, {
    kind: 'torpedo',
    localX: localImpactX,
    localZ: localImpactZ,
    ...(localImpactY !== undefined ? { localY: localImpactY } : {}),
    depthM,
    power,
    timeS,
  });

  if (ship.damageState === 'heavilyDamaged') {
    const base = structural ?? ship;
    const remaining = Math.max(0, ship.founderS - ship.founderingS);
    const nextAi = ship.ai
      ? recordDirectAiTransition(
          ship.ai,
          'SINKING',
          timeS,
          'damageSinking',
          cls.fsm.maxTransitionHistory,
          'damageImpact',
        )
      : undefined;
    return {
      ...base,
      hitCount: ship.hitCount + 1,
      integrity: 0,
      damageState: 'heavilyDamaged',
      survivalState: 'DOOMED',
      founderS: ship.founderS,
      founderingS: ship.founderingS + remaining * clamp(cut, 0, 1),
      ...(nextAi ? { ai: nextAi, targetSpeedMps: 0 } : {}),
    };
  }

  const hitCount = ship.hitCount + 1;
  const sideSign = localImpactX >= 0 ? 1 : -1;
  let integrity: number;
  let damageState: ShipDamageState;
  let damageListDeg: number;
  let damageSinkM: number;
  let base: NavalShipState = ship;
  let immobilized = false;
  if (structural) {
    // The projection already moved the AI to DISABLED / SINKING where warranted.
    base = structural;
    integrity = structural.integrity ?? 0;
    damageState = structural.damageState;
    damageListDeg = structural.damageListDeg;
    damageSinkM = structural.damageSinkM;
    immobilized = structureMetricsOf(structural)?.immobilized ?? false;
  } else {
    const currentIntegrity =
      ship.integrity !== undefined ? ship.integrity : clamp(1 - ship.hitCount / ship.maxHits, 0, 1);
    const hitDamage =
      ship.shipClass === 'merchantCargo' ? 1 / ship.maxHits : cls.damage.torpedoHitDamage * power;
    integrity = hitCount >= ship.maxHits ? 0 : clamp(currentIntegrity - hitDamage, 0, 1);
    damageState = integrity <= 0 ? 'heavilyDamaged' : classifyDamageState(hitCount, ship.maxHits);
    const severity = clamp(Math.max(hitCount / ship.maxHits, 1 - integrity), 0, 1.5);
    damageListDeg = sideSign * clamp(5.5 + severity * 7.5, 0, cls.damage.maxDamageListDeg);
    damageSinkM = clamp(0.9 + severity * 1.6, 0, cls.damage.maxDamageSinkM);
  }

  let nextAi = base.ai;
  if (nextAi) {
    const nextState = resolveDamageAiState(
      damageState,
      integrity,
      cls.damage.disabledIntegrityThreshold,
      nextAi.state,
      immobilized,
    );
    if (nextState !== nextAi.state) {
      const reason: VesselTransitionReason =
        nextState === 'DESTROYED'
          ? 'vesselDestroyed'
          : nextState === 'SINKING'
            ? 'damageSinking'
            : 'damageDisabled';
      nextAi = recordDirectAiTransition(
        nextAi,
        nextState,
        timeS,
        reason,
        cls.fsm.maxTransitionHistory,
        'damageImpact',
      );
    } else if (nextState !== 'DISABLED' && nextState !== 'SINKING' && nextState !== 'DESTROYED') {
      // Non-disabling impact alerts the crew toward the struck side (zero omniscient player lookup).
      const struckBearingDeg = normalizeHeadingDeg(ship.headingDeg + (sideSign > 0 ? 90 : -90));
      const nextKnowledge = applyIntelEventToKnowledge(
        nextAi.knowledge ?? EMPTY_VESSEL_KNOWLEDGE,
        {
          kind: 'damageImpact',
          bearingDeg: struckBearingDeg,
          estimatedRangeM: cls.fsm.defaultBearingRangeM,
          source: 'hullDamage',
        },
        ship.positionM,
        timeS,
        cls.fsm.defaultBearingRangeM,
      );
      nextAi = { ...nextAi, knowledge: nextKnowledge };
      if (
        nextAi.state === 'IDLE' ||
        nextAi.state === 'PATROL' ||
        nextAi.state === 'SUSPICIOUS' ||
        nextAi.state === 'RETURNING_TO_PATROL'
      ) {
        nextAi = recordDirectAiTransition(
          nextAi,
          'INVESTIGATING',
          timeS,
          'intelAlert',
          cls.fsm.maxTransitionHistory,
          'damageImpact',
        );
      }
    }
  }

  const survivalState: ShipSurvivalState =
    damageState === 'sunk'
      ? 'SUNK'
      : damageState === 'heavilyDamaged'
        ? 'DOOMED'
        : (structural?.survivalState ??
          (integrity <= 0.62 || immobilized
            ? 'CRITICAL'
            : damageState === 'damaged'
              ? 'DAMAGED'
              : 'OPERATIONAL'));

  return {
    ...base,
    hitCount,
    integrity,
    damageState,
    survivalState,
    damageListDeg,
    damageSinkM,
    ...(nextAi ? { ai: nextAi, targetSpeedMps: nextAi.targetSpeedMps } : {}),
  };
}

/**
 * Applies development-only debug mutations (speed, heading, integrity, AI state, waypoints)
 * while keeping damage state, foundering and AI FSM invariants consistent.
 */
export function applyShipDebugPatch(
  ship: NavalShipState,
  patch: ShipDebugPatch,
  timeS = 0,
): NavalShipState {
  const cls = getVesselClassConfig(ship.shipClass);
  let integrity =
    patch.integrity !== undefined && Number.isFinite(patch.integrity)
      ? clamp(patch.integrity, 0, 1)
      : (ship.integrity ?? clamp(1 - ship.hitCount / ship.maxHits, 0, 1));
  let damageState = ship.damageState;
  let founderingS = ship.founderingS;
  let hitCount = ship.hitCount;
  let damageListDeg = ship.damageListDeg;
  let damageSinkM = ship.damageSinkM;
  let speedMps = ship.speedMps;

  // Apply explicit AI state override first when it implies a lifecycle state.
  let requestedAiState = patch.aiState;
  if (requestedAiState === 'DESTROYED') {
    integrity = 0;
    damageState = 'sunk';
    founderingS = ship.founderS;
    hitCount = Math.max(hitCount, ship.maxHits);
    speedMps = 0;
    if (damageListDeg === 0) damageListDeg = 12;
    if (damageSinkM === 0) damageSinkM = 2.0;
  } else if (requestedAiState === 'SINKING') {
    integrity = 0;
    damageState = 'heavilyDamaged';
    if (founderingS >= ship.founderS) founderingS = 0;
    hitCount = Math.max(hitCount, ship.maxHits);
    if (damageListDeg === 0) damageListDeg = 11;
    if (damageSinkM === 0) damageSinkM = 1.9;
  } else if (requestedAiState === 'DISABLED') {
    const cap =
      cls.damage.disabledIntegrityThreshold > 0
        ? Math.max(0.05, cls.damage.disabledIntegrityThreshold * 0.7)
        : 0.25;
    integrity = Math.min(integrity, cap);
    damageState = 'damaged';
    founderingS = 0;
    hitCount = Math.max(1, Math.min(ship.maxHits - 1, hitCount));
    if (damageListDeg === 0) damageListDeg = 7.5;
    if (damageSinkM === 0) damageSinkM = 1.1;
  } else if (requestedAiState !== undefined) {
    // Operational state override repairs hull integrity above disabled threshold when needed.
    const minOperational = Math.max(0.5, cls.damage.disabledIntegrityThreshold + 0.25);
    if (
      patch.integrity === undefined &&
      (damageState === 'heavilyDamaged' ||
        damageState === 'sunk' ||
        integrity <= cls.damage.disabledIntegrityThreshold)
    ) {
      integrity = Math.max(integrity, minOperational);
    }
    if (integrity > 0 && (damageState === 'heavilyDamaged' || damageState === 'sunk')) {
      damageState = integrity >= 0.999 ? 'intact' : 'damaged';
      founderingS = 0;
      hitCount = integrity >= 0.999 ? 0 : 1;
    }
  }

  // Reconcile explicit integrity slider changes with damage state and AI state.
  if (patch.integrity !== undefined && Number.isFinite(patch.integrity)) {
    if (integrity <= 0) {
      if (damageState !== 'sunk') {
        damageState = 'heavilyDamaged';
        hitCount = Math.max(hitCount, ship.maxHits);
        if (damageListDeg === 0) damageListDeg = 11;
        if (damageSinkM === 0) damageSinkM = 1.9;
      }
      requestedAiState = damageState === 'sunk' ? 'DESTROYED' : 'SINKING';
    } else if (integrity < 0.999) {
      damageState = 'damaged';
      founderingS = 0;
      hitCount = Math.max(1, Math.min(ship.maxHits - 1, Math.ceil((1 - integrity) * ship.maxHits)));
      const side = damageListDeg < 0 ? -1 : 1;
      damageListDeg = side * clamp(4 + (1 - integrity) * 10, 0, cls.damage.maxDamageListDeg);
      damageSinkM = clamp(0.4 + (1 - integrity) * 1.8, 0, cls.damage.maxDamageSinkM);
      if (
        cls.damage.disabledIntegrityThreshold > 0 &&
        integrity <= cls.damage.disabledIntegrityThreshold
      ) {
        requestedAiState = 'DISABLED';
      } else if (
        ship.ai &&
        (ship.ai.state === 'DISABLED' ||
          ship.ai.state === 'SINKING' ||
          ship.ai.state === 'DESTROYED')
      ) {
        requestedAiState =
          ship.ai.patrol && ship.ai.patrol.waypoints.length > 0 ? 'PATROL' : 'IDLE';
      }
    } else {
      damageState = 'intact';
      founderingS = 0;
      hitCount = 0;
      damageListDeg = 0;
      damageSinkM = 0;
      if (
        ship.ai &&
        (ship.ai.state === 'DISABLED' ||
          ship.ai.state === 'SINKING' ||
          ship.ai.state === 'DESTROYED')
      ) {
        requestedAiState =
          ship.ai.patrol && ship.ai.patrol.waypoints.length > 0 ? 'PATROL' : 'IDLE';
      }
    }
  }

  const baseAi =
    ship.ai ??
    createVesselAiState({
      headingDeg: ship.headingDeg,
      speedMps: ship.speedMps,
    });

  let patrol = baseAi.patrol;
  if (patch.waypoints !== undefined) {
    const clean = sanitizeWaypoints(patch.waypoints);
    patrol =
      clean.length > 0
        ? {
            waypoints: clean,
            loop: patch.loop ?? patrol?.loop ?? true,
            currentIndex: 0,
          }
        : undefined;
  } else if (patch.loop !== undefined && patrol) {
    patrol = { ...patrol, loop: patch.loop };
  }

  let nextAiState: VesselAiState = requestedAiState ?? baseAi.state;
  if (
    (nextAiState === 'PATROL' || nextAiState === 'RETURNING_TO_PATROL') &&
    (!patrol || patrol.waypoints.length === 0)
  ) {
    nextAiState = 'IDLE';
  }
  nextAiState = resolveDamageAiState(
    damageState,
    integrity,
    cls.damage.disabledIntegrityThreshold,
    nextAiState,
  );

  const targetHeadingDeg =
    patch.targetHeadingDeg !== undefined && Number.isFinite(patch.targetHeadingDeg)
      ? normalizeHeadingDeg(patch.targetHeadingDeg)
      : baseAi.targetHeadingDeg;
  const targetSpeedMps =
    patch.targetSpeedMps !== undefined && Number.isFinite(patch.targetSpeedMps)
      ? clamp(patch.targetSpeedMps, 0, cls.navigation.maxSpeedMps)
      : nextAiState === 'IDLE' && patch.aiState === 'IDLE' && patch.targetSpeedMps === undefined
        ? 0
        : baseAi.targetSpeedMps;

  if (
    patch.targetSpeedMps !== undefined &&
    Number.isFinite(patch.targetSpeedMps) &&
    patrol &&
    nextAiState === 'PATROL'
  ) {
    const clampedSpeed = clamp(patch.targetSpeedMps, 0, cls.navigation.maxSpeedMps);
    patrol = {
      ...patrol,
      waypoints: patrol.waypoints.map((wp) =>
        Object.freeze({ x: wp.x, z: wp.z, speedMps: clampedSpeed }),
      ),
    };
  }

  let updatedAi =
    nextAiState !== baseAi.state
      ? recordDirectAiTransition(
          baseAi,
          nextAiState,
          timeS,
          'debugOverride',
          cls.fsm.maxTransitionHistory,
        )
      : baseAi;

  const stopped =
    nextAiState === 'DISABLED' || nextAiState === 'SINKING' || nextAiState === 'DESTROYED';
  updatedAi = {
    ...updatedAi,
    ...(patrol ? { patrol } : { patrol: undefined }),
    targetHeadingDeg,
    targetSpeedMps: stopped ? 0 : targetSpeedMps,
  };

  const repaired = cls.structure !== undefined && damageState === 'intact' && integrity >= 0.999;
  const debugSurvival: ShipSurvivalState =
    damageState === 'sunk'
      ? 'SUNK'
      : damageState === 'heavilyDamaged'
        ? 'DOOMED'
        : damageState === 'intact'
          ? 'OPERATIONAL'
          : nextAiState === 'DISABLED' || integrity <= 0.5
            ? 'CRITICAL'
            : 'DAMAGED';
  return {
    ...ship,
    integrity,
    damageState,
    survivalState: debugSurvival,
    founderingS,
    hitCount,
    damageListDeg,
    damageSinkM,
    speedMps,
    targetHeadingDeg: updatedAi.targetHeadingDeg,
    targetSpeedMps: updatedAi.targetSpeedMps,
    ai: updatedAi,
    ...(repaired && cls.structure
      ? {
          structure: createShipStructure(cls.structure),
          damageTrimDeg: 0,
          hullMotion: undefined,
          operationalState: 'OPERATIONAL' as const,
          survivalState: 'OPERATIONAL' as const,
          yawRateDegPerS: 0,
        }
      : {}),
  };
}

/**
 * Advances surface ships: AI vessels evaluate their non-omniscient FSM and smooth surface
 * navigation; non-AI ships keep constant course/speed (zero allocation when stationary and intact);
 * mortally damaged ships founder and become `sunk` (`DESTROYED`, stopped, no longer targetable).
 */
export function stepShips(
  ships: readonly NavalShipState[],
  dtS: number,
  options?: StepShipsOptions,
): readonly NavalShipState[] {
  let anyChange = false;
  for (let i = 0; i < ships.length; i++) {
    const ship = ships[i];
    if (
      ship &&
      (ship.ai !== undefined ||
        ship.speedMps !== 0 ||
        ship.damageState === 'heavilyDamaged' ||
        ship.damageState === 'sunk' ||
        (ship.structure !== undefined &&
          (ship.structure.hits > 0 || ship.damageState !== 'intact')) ||
        ship.hullMotion !== undefined ||
        (ship.artilleryDamage !== undefined &&
          (ship.artilleryDamage.floodingRateMps > 0 ||
            ship.artilleryDamage.fireIntensity > 0 ||
            ship.artilleryDamage.propulsionFactor < 0.999)))
    ) {
      anyChange = true;
      break;
    }
  }
  if (!anyChange) return ships;

  const timeS = options?.timeS ?? 0;
  const eventsByShipId = options?.eventsByShipId;
  const aiController = options?.aiController;
  const callbacks = options?.callbacks;
  const formation = options?.formation;
  const groupConfig = options?.groupConfig;
  const surfacedBoats = options?.surfacedBoats ?? [];
  let topSpeedMps = 0;
  if (groupConfig) {
    fleetIndex.begin(ships.length);
    for (let i = 0; i < ships.length; i++) {
      const s = ships[i]!;
      fleetIndex.set(i, s.positionM.x, s.positionM.z, s.hull.halfLengthM);
      if (s.speedMps > topSpeedMps) topSpeedMps = s.speedMps;
    }
    fleetIndex.sort();
  }

  return ships.map((ship) => {
    let next = ship;
    const isSunk = ship.damageState === 'sunk' || ship.ai?.state === 'DESTROYED';

    // Sunk vessels stop executing AI, formation steering, avoidance and surface navigation.
    if (!isSunk && ship.ai !== undefined) {
      const metrics = structureMetricsOf(ship);
      const artProp = ship.artilleryDamage?.propulsionFactor ?? 1;
      const cls = damagedClassConfig(getVesselClassConfig(ship.shipClass), metrics, artProp);
      const integrity =
        ship.integrity !== undefined
          ? ship.integrity
          : clamp(1 - ship.hitCount / ship.maxHits, 0, 1);
      const crippledPursuit =
        Boolean(metrics?.withdrawing) ||
        (metrics !== null && (metrics.propulsion < 0.35 || metrics.steering < 0.28)) ||
        artProp < 0.38 ||
        metrics?.operationalState === 'CRITICAL' ||
        ship.operationalState === 'CRITICAL';
      const events = eventsByShipId?.get(ship.id);
      const guidance = formation?.get(ship.id);
      const aiStep = stepVesselAi(
        {
          positionM: ship.positionM,
          headingDeg: ship.headingDeg,
          speedMps: ship.speedMps,
          damageState: ship.damageState,
          integrity,
          ...(metrics?.immobilized ? { immobilized: true } : {}),
          ...(crippledPursuit ? { withdrawing: true } : {}),
          ...(metrics?.operationalState
            ? { operationalState: metrics.operationalState }
            : ship.operationalState
              ? { operationalState: ship.operationalState }
              : {}),
          ai: ship.ai,
          convoyAlert: guidance?.alerted === true && guidance.role === 'escort',
          classConfig: cls,
          timeS,
          dtS,
          ...(ship.targeting ? { targeting: ship.targeting } : {}),
          ...(events ? { events } : {}),
          ...(callbacks ? { callbacks } : {}),
        },
        aiController,
      );
      // Group members keep station while their own FSM allows it; everyone avoids collisions.
      let orders = aiStep.orders;
      if (
        guidance &&
        groupConfig &&
        keepsStation(guidance.role, aiStep.ai.state, guidance.holdScreen)
      ) {
        const damagedFactor = ship.damageState === 'damaged' ? groupConfig.damagedSpeedFactor : 1;
        orders = stationKeepingOrders(
          ship.positionM,
          guidance,
          cls.navigation,
          groupConfig.steering,
          (guidance.alerted || groupConfig.leaveStragglers) &&
            guidance.role === 'merchant' &&
            ship.damageState === 'damaged'
            ? Math.min(guidance.speedMps, cls.navigation.maxSpeedMps) * damagedFactor
            : cls.navigation.maxSpeedMps * damagedFactor,
          aiStep.ai.state === 'RETURNING_TO_PATROL',
        );
      }
      let avoidance = ship.avoidance;
      if (groupConfig) {
        const cfg = groupConfig.avoidance;
        const horizonS = handlingHorizonS(cls.navigation, cfg);
        const count = fleetIndex.query(
          ship.positionM.x,
          ship.positionM.z,
          ship.hull.halfLengthM * 4 + (ship.speedMps + topSpeedMps) * horizonS,
          nearby,
        );
        obstacles.length = 0;
        for (let i = 0; i < count; i++) obstacles.push(ships[nearby[i]!]!);
        if (guidance?.role !== 'escort' && ship.role === 'merchant') {
          for (const boat of surfacedBoats) {
            const rangeM = Math.hypot(
              boat.positionM.x - ship.positionM.x,
              boat.positionM.z - ship.positionM.z,
            );
            if (rangeM <= cfg.boatSightingM) obstacles.push(boat);
          }
        }
        const risk = computeAvoidance(
          ship,
          obstacles,
          cfg,
          horizonS,
          avoidance,
          orders.targetHeadingDeg,
        );
        avoidance = stepAvoidance(avoidance, risk, dtS, cfg);
        if (avoidance) orders = applyAvoidance(orders, avoidance);
      }
      const kin = stepVesselNavigation(
        {
          positionM: ship.positionM,
          headingDeg: ship.headingDeg,
          speedMps: ship.speedMps,
          rudderAngle: ship.rudderAngle ?? 0,
          turnHeelDeg: ship.turnHeelDeg ?? 0,
          yawRateDegPerS: ship.yawRateDegPerS ?? 0,
        },
        orders,
        cls.navigation,
        dtS,
      );
      next = {
        ...ship,
        positionM: kin.positionM,
        headingDeg: kin.headingDeg,
        speedMps: kin.speedMps,
        rudderAngle: kin.rudderAngle,
        turnHeelDeg: kin.turnHeelDeg,
        yawRateDegPerS: kin.yawRateDegPerS,
        ...(avoidance || ship.avoidance ? { avoidance } : {}),
        targetHeadingDeg: orders.targetHeadingDeg,
        targetSpeedMps: orders.targetSpeedMps,
        ai:
          orders === aiStep.orders
            ? aiStep.ai
            : {
                ...aiStep.ai,
                targetHeadingDeg: orders.targetHeadingDeg,
                targetSpeedMps: orders.targetSpeedMps,
              },
      };
    } else if (!isSunk && ship.speedMps !== 0) {
      const cls = getVesselClassConfig(ship.shipClass);
      const metrics = structureMetricsOf(ship);
      let speedMps = ship.speedMps;
      if (ship.damageState === 'heavilyDamaged' || metrics?.immobilized) {
        speedMps = Math.max(0, speedMps - cls.navigation.decelerationMps2 * dtS);
      } else if (metrics && metrics.propulsion < 0.999) {
        const cap = cls.navigation.maxSpeedMps * metrics.propulsion;
        if (speedMps > cap) {
          speedMps = Math.max(cap, speedMps - cls.navigation.decelerationMps2 * dtS);
        }
      }
      const rad = ship.headingDeg * DEG_TO_RAD;
      const dist = speedMps * dtS;
      next = {
        ...ship,
        speedMps,
        positionM: {
          x: ship.positionM.x + Math.sin(rad) * dist,
          z: ship.positionM.z + Math.cos(rad) * dist,
        },
      };
    }

    if (next.artilleryDamage && next.damageState !== 'sunk') {
      next = stepShipArtilleryDamage(next, dtS, timeS);
    }
    if (next.structure && !next.hullMotion?.allResting) {
      next = stepStructuralShip(next, dtS, timeS);
    }
    if (next.structure) {
      const hullMotion = stepHullMotion(next, dtS, options?.bathymetry);
      if (hullMotion !== next.hullMotion) next = { ...next, hullMotion };
    }

    if (next.damageState === 'heavilyDamaged') {
      const founderingS = Math.min(next.founderS, next.founderingS + dtS);
      const sunk = next.hullMotion
        ? next.hullMotion.allSubmerged || next.hullMotion.allResting
        : founderingS >= next.founderS;
      if (sunk) {
        const cls = getVesselClassConfig(next.shipClass);
        const destroyedAi = next.ai
          ? recordDirectAiTransition(
              next.ai,
              'DESTROYED',
              timeS,
              'vesselDestroyed',
              cls.fsm.maxTransitionHistory,
            )
          : undefined;
        if (destroyedAi && callbacks) {
          for (const ev of destroyedAi.lastLifecycleEvents) {
            if (ev.phase === 'exit') callbacks.onExit?.(ev);
            else callbacks.onEnter?.(ev);
          }
          const lastTr = destroyedAi.transitionHistory[destroyedAi.transitionHistory.length - 1];
          if (lastTr) callbacks.onTransition?.(lastTr);
        }
        next = {
          ...next,
          founderingS: next.founderS,
          damageState: 'sunk',
          survivalState: 'SUNK',
          operationalState: 'SUNK',
          integrity: 0,
          speedMps: 0,
          rudderAngle: 0,
          turnHeelDeg: 0,
          yawRateDegPerS: 0,
          ...(destroyedAi ? { ai: destroyedAi, targetSpeedMps: 0 } : {}),
        };
      } else {
        const survivalState = shipSurvivalStateOf(next);
        next =
          founderingS !== next.founderingS || survivalState !== next.survivalState
            ? { ...next, founderingS, survivalState }
            : next;
      }
    } else if (ship.damageState === 'sunk' && (!next.hullMotion || next.hullMotion.allResting)) {
      next = { ...next, wreckAgeS: (ship.wreckAgeS ?? 0) + dtS };
    }
    return next;
  });
}

/**
 * Splits off wrecks that have been sunk for at least `retentionS` (their sinking presentation
 * is over). Returns the input arrays unchanged when nothing is due.
 */
export function removeExpiredWrecks(
  ships: readonly NavalShipState[],
  wrecks: readonly WreckRecord[],
  timeS: number,
  retentionS: number,
): { readonly ships: readonly NavalShipState[]; readonly wrecks: readonly WreckRecord[] } {
  const due = (s: NavalShipState): boolean =>
    s.damageState === 'sunk' &&
    (!s.hullMotion || s.hullMotion.allResting) &&
    (s.wreckAgeS ?? 0) >= retentionS;
  if (!ships.some(due)) return { ships, wrecks };
  const kept: NavalShipState[] = [];
  const removed: WreckRecord[] = [...wrecks];
  for (const ship of ships) {
    if (!due(ship)) {
      kept.push(ship);
      continue;
    }
    removed.push(
      Object.freeze({
        id: ship.id,
        name: ship.name,
        shipClass: ship.shipClass,
        tonnageGrt: ship.tonnageGrt ?? 0,
        hitCount: ship.hitCount,
        removedAtS: timeS,
      }),
    );
  }
  return { ships: kept, wrecks: removed };
}

/** Sinking tally over afloat, sunk and already removed vessels (HUD and Game Over reports). */
export function tallySinkings(
  ships: readonly NavalShipState[],
  wrecks: readonly WreckRecord[] = [],
): { readonly sunk: number; readonly tonnageGrt: number; readonly hits: number } {
  let sunk = wrecks.length;
  let tonnageGrt = 0;
  let hits = 0;
  for (const w of wrecks) {
    tonnageGrt += w.tonnageGrt;
    hits += w.hitCount;
  }
  for (const s of ships) {
    hits += s.hitCount;
    if (s.damageState === 'sunk') {
      sunk++;
      tonnageGrt += s.tonnageGrt ?? 0;
    }
  }
  return { sunk, tonnageGrt, hits };
}

export interface ShipHitResult {
  /** Fraction along the segment [0, 1] where contact occurred. */
  readonly t: number;
  readonly worldX: number;
  readonly worldZ: number;
  readonly localX: number;
  readonly localZ: number;
  readonly localY?: number;
  /** Exact interpolated impact depth along the swept 3D segment, metres below waterline. */
  readonly depthM?: number;
}

/**
 * Swept 3D segment vs oriented hull box test (prevents tunneling at any tick size and
 * captures exact contact depth along curved torpedo ascent/descent paths).
 * Depth check tests the underwater hull from waterline down to keel + torpedo radius.
 */
export function testSegmentShipCollision(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  depth0M: number,
  radiusM: number,
  ship: NavalShipState,
  depth1M: number = depth0M,
): ShipHitResult | null {
  // A sunk / destroyed ship has gone down: torpedoes run over the wreck with no floating collision box.
  if (ship.damageState === 'sunk' || ship.ai?.state === 'DESTROYED') return null;
  if (ship.hullMotion) {
    const contact = intersectShipStructure(x0, -depth0M, z0, x1, -depth1M, z1, ship, radiusM);
    if (!contact) return null;
    const hitDepthM = depth0M + (depth1M - depth0M) * contact.hit.t;
    return {
      ...contact.hit,
      worldX: x0 + (x1 - x0) * contact.hit.t,
      worldZ: z0 + (z1 - z0) * contact.hit.t,
      depthM: hitDepthM,
    };
  }
  const maxHullDepth = ship.hull.draughtM + ship.damageSinkM + radiusM + 0.6;
  const minHullDepth = -ship.hull.freeboardM + ship.damageSinkM - radiusM;

  // Transform segment endpoints into the ship's local XZ frame (+Z bow, +X starboard).
  const rad = ship.headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  // Forward = (sinH, cosH), Right = (cosH, -sinH).
  const dx0 = x0 - ship.positionM.x;
  const dz0 = z0 - ship.positionM.z;
  const dx1 = x1 - ship.positionM.x;
  const dz1 = z1 - ship.positionM.z;

  const lx0 = dx0 * cosH - dz0 * sinH;
  const lz0 = dx0 * sinH + dz0 * cosH;
  const lx1 = dx1 * cosH - dz1 * sinH;
  const lz1 = dx1 * sinH + dz1 * cosH;

  const hx = ship.hull.halfBeamM + radiusM;
  const hz = ship.hull.halfLengthM + radiusM;

  // 3D slab intersection in local X, depth (vertical) and local Z.
  const dLx = lx1 - lx0;
  const dLz = lz1 - lz0;
  const dDepth = depth1M - depth0M;
  let tMin = 0;
  let tMax = 1;

  if (Math.abs(dDepth) < 1e-9) {
    if (depth0M > maxHullDepth || depth0M < minHullDepth) return null;
  } else {
    const inv = 1 / dDepth;
    let t1 = (minHullDepth - depth0M) * inv;
    let t2 = (maxHullDepth - depth0M) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }

  if (Math.abs(dLx) < 1e-9) {
    if (lx0 < -hx || lx0 > hx) return null;
  } else {
    const inv = 1 / dLx;
    let t1 = (-hx - lx0) * inv;
    let t2 = (hx - lx0) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }

  if (Math.abs(dLz) < 1e-9) {
    if (lz0 < -hz || lz0 > hz) return null;
  } else {
    const inv = 1 / dLz;
    let t1 = (-hz - lz0) * inv;
    let t2 = (hz - lz0) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }

  const t = clamp(tMin, 0, 1);
  const localX = lx0 + dLx * t;
  const localZ = lz0 + dLz * t;
  const hitDepthM = depth0M + dDepth * t;
  return {
    t,
    worldX: x0 + (x1 - x0) * t,
    worldZ: z0 + (z1 - z0) * t,
    localX,
    localZ,
    localY: -hitDepthM + ship.damageSinkM,
    depthM: hitDepthM,
  };
}
