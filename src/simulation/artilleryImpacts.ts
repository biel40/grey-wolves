import { DEG_TO_RAD, clamp, normalizeHeadingDeg } from './math.ts';
import { applyStructuralShipHit } from './shipStructure.ts';
import type { NavalShipState, ShipDamageState } from './types.ts';
import { recordDirectAiTransition, resolveDamageAiState } from './vesselAi.ts';
import { getVesselClassConfig } from './vesselClasses.ts';
import {
  applyIntelEventToKnowledge,
  EMPTY_VESSEL_KNOWLEDGE,
  type VesselTransitionReason,
} from './vesselEvents.ts';

/**
 * Artillery impact resolver & localized ship damage system (pure TypeScript, deterministic).
 *
 * Distinct from torpedo damage:
 * - Classifies 3D shell hits into 6 physical ship zones (`waterline`, `machinery`, `deck`,
 *   `superstructure`, `bow`, `stern`).
 * - Each zone produces distinct tactical & visual consequences: waterline breaches drive
 *   progressive flooding, sinkage and list; machinery hits degrade propulsion speed; deck
 *   and superstructure hits ignite fires and smoke with lighter hull integrity loss.
 * - Integrates seamlessly with the existing `damageState` (`intact` -> `damaged` ->
 *   `heavilyDamaged` -> `sunk`) and `SinkingController` / `BreakupController` pipeline.
 */

export const SHIP_DAMAGE_ZONES = [
  'waterline',
  'machinery',
  'deck',
  'superstructure',
  'bow',
  'stern',
] as const;

export type ShipDamageZone = (typeof SHIP_DAMAGE_ZONES)[number];

export type ShipHitStructure = 'hull' | 'superstructure';

/** Persistent localized artillery damage tracked on a surface vessel. */
export interface ShipArtilleryDamageState {
  readonly zoneIntegrity: Readonly<Record<ShipDamageZone, number>>;
  readonly shellHits: number;
  /** Active deck/superstructure/machinery fire intensity in [0, 1]. */
  readonly fireIntensity: number;
  /** Ongoing progressive flooding rate (extra sinkage m/s & hull drain driver). */
  readonly floodingRateMps: number;
  /** Signed flooding bias in [-1, 1] (-1 = port, +1 = starboard) driving gradual list. */
  readonly floodingSide: number;
  /** Propulsion effectiveness multiplier in [0.2, 1] (degraded by machinery hits). */
  readonly propulsionFactor: number;
  readonly lastZone: ShipDamageZone | null;
}

/** Configurable balance table for naval gunfire impacts against surface vessels. */
export interface ArtilleryImpactConfig {
  /** Base hull integrity damage of a nominal 1.0-power (8.8 cm) shell on a merchant. */
  readonly baseMerchantDamage: number;
  /** Base hull integrity damage of a nominal 1.0-power shell on a warship (heavier plating). */
  readonly baseWarshipDamage: number;
  /** Zone multipliers for immediate hull integrity loss. */
  readonly zoneDamageMult: Readonly<Record<ShipDamageZone, number>>;
  /** Zone local integrity loss per nominal shell hit. */
  readonly zoneLocalWear: Readonly<Record<ShipDamageZone, number>>;
  /** Flooding rate added per hit (m/s equivalent) by zone. */
  readonly zoneFloodingAdd: Readonly<Record<ShipDamageZone, number>>;
  /** Fire intensity added per hit by zone. */
  readonly zoneFireAdd: Readonly<Record<ShipDamageZone, number>>;
  /** Propulsion degradation per machinery hit. */
  readonly machinerySpeedPenalty: number;
  /** Minimum propulsion factor for a damaged (not yet disabled/sunk) vessel. */
  readonly minPropulsionFactor: number;
  /** Continuous integrity drain per second at full fire (1.0). */
  readonly fireIntegrityDrainPerS: number;
  /** Continuous integrity drain per second per 0.05 m/s of flooding rate. */
  readonly floodingIntegrityDrainScale: number;
  /** Maximum ongoing flooding rate, m/s. */
  readonly maxFloodingRateMps: number;
  /** Natural fire suppression / decay per second when no fresh hits land. */
  readonly fireDecayPerS: number;
  /** Extra founder time cut when a shell strikes an already-foundering ship. */
  readonly founderingHitCut: number;
}

export const DEFAULT_ARTILLERY_IMPACT_CONFIG: ArtilleryImpactConfig = Object.freeze({
  baseMerchantDamage: 0.085,
  baseWarshipDamage: 0.052,
  zoneDamageMult: Object.freeze({
    waterline: 1.18,
    machinery: 1.12,
    deck: 0.85,
    superstructure: 0.52,
    bow: 0.78,
    stern: 0.82,
  }),
  zoneLocalWear: Object.freeze({
    waterline: 0.34,
    machinery: 0.32,
    deck: 0.28,
    superstructure: 0.35,
    bow: 0.26,
    stern: 0.28,
  }),
  zoneFloodingAdd: Object.freeze({
    waterline: 0.022,
    machinery: 0.009,
    deck: 0.002,
    superstructure: 0,
    bow: 0.011,
    stern: 0.012,
  }),
  zoneFireAdd: Object.freeze({
    waterline: 0.06,
    machinery: 0.24,
    deck: 0.3,
    superstructure: 0.28,
    bow: 0.12,
    stern: 0.14,
  }),
  machinerySpeedPenalty: 0.22,
  minPropulsionFactor: 0.22,
  fireIntegrityDrainPerS: 0.0042,
  floodingIntegrityDrainScale: 0.45,
  maxFloodingRateMps: 0.11,
  fireDecayPerS: 0.0035,
  founderingHitCut: 0.08,
});

export interface ShipShellImpactOutcome {
  readonly ship: NavalShipState;
  readonly zone: ShipDamageZone;
  readonly integrityLoss: number;
  readonly fireIgnited: boolean;
  readonly floodingAdded: boolean;
}

export function createInitialShipArtilleryDamage(): ShipArtilleryDamageState {
  return Object.freeze({
    zoneIntegrity: Object.freeze({
      waterline: 1,
      machinery: 1,
      deck: 1,
      superstructure: 1,
      bow: 1,
      stern: 1,
    }),
    shellHits: 0,
    fireIntensity: 0,
    floodingRateMps: 0,
    floodingSide: 0,
    propulsionFactor: 1,
    lastZone: null,
  });
}

/** Classifies a ship-local 3D shell hit into a functional damage zone. */
export function classifyShipDamageZone(
  ship: NavalShipState,
  localY: number,
  localZ: number,
  structure: ShipHitStructure,
): ShipDamageZone {
  if (structure === 'superstructure' || localY > ship.hull.freeboardM * 0.94) {
    return 'superstructure';
  }
  const halfLen = Math.max(1, ship.hull.halfLengthM);
  const absZNorm = Math.abs(localZ) / halfLen;
  if (localY <= ship.hull.freeboardM * 0.44) {
    return 'waterline';
  }
  if (absZNorm <= 0.28) {
    return 'machinery';
  }
  if (localZ > halfLen * 0.48) {
    return 'bow';
  }
  if (localZ < -halfLen * 0.48) {
    return 'stern';
  }
  return 'deck';
}

/**
 * Resolves a ballistic shell impact against a surface vessel.
 * Produces zone-differentiated hull wear, flooding, fires, list and machinery degradation.
 */
export function resolveShipShellImpact(
  ship: NavalShipState,
  localX: number,
  localY: number,
  localZ: number,
  structure: ShipHitStructure,
  shellPower: number,
  timeS: number,
  config: ArtilleryImpactConfig = DEFAULT_ARTILLERY_IMPACT_CONFIG,
): ShipShellImpactOutcome {
  const zone = classifyShipDamageZone(ship, localY, localZ, structure);
  if (ship.damageState === 'sunk') {
    return { ship, zone, integrityLoss: 0, fireIgnited: false, floodingAdded: false };
  }

  const cls = getVesselClassConfig(ship.shipClass);
  const power = clamp(Number.isFinite(shellPower) ? shellPower : 1, 0.2, 3);
  const prevDmg = ship.artilleryDamage ?? createInitialShipArtilleryDamage();

  // Already foundering: shells hasten sinking slightly without resetting phase.
  if (ship.damageState === 'heavilyDamaged') {
    const remaining = Math.max(0, ship.founderS - ship.founderingS);
    const nextArtilleryDamage: ShipArtilleryDamageState = Object.freeze({
      ...prevDmg,
      shellHits: prevDmg.shellHits + 1,
      fireIntensity: clamp(prevDmg.fireIntensity + config.zoneFireAdd[zone] * power * 0.5, 0, 1),
      lastZone: zone,
    });
    const foundering: NavalShipState = {
      ...ship,
      founderingS: ship.founderingS + remaining * clamp(config.founderingHitCut * power, 0, 0.4),
      artilleryDamage: nextArtilleryDamage,
    };
    const structural = applyStructuralShipHit(foundering, {
      kind: 'shell',
      localX,
      localZ,
      depthM: -localY,
      power,
      timeS,
    });
    return {
      ship: structural
        ? { ...structural, founderS: ship.founderS, founderingS: foundering.founderingS }
        : foundering,
      zone,
      integrityLoss: 0,
      fireIgnited: config.zoneFireAdd[zone] > 0.15,
      floodingAdded: false,
    };
  }

  const baseDamage =
    ship.role === 'merchant' ? config.baseMerchantDamage : config.baseWarshipDamage;
  const integrityLoss =
    baseDamage * config.zoneDamageMult[zone] * power * (cls.damage.shellDamageScale ?? 1);
  const prevIntegrity =
    ship.integrity !== undefined ? ship.integrity : clamp(1 - ship.hitCount / ship.maxHits, 0, 1);
  const integrity = clamp(prevIntegrity - integrityLoss, 0, 1);

  const prevZoneHp = prevDmg.zoneIntegrity[zone];
  const nextZoneHp = clamp(prevZoneHp - config.zoneLocalWear[zone] * power, 0, 1);
  const zoneIntegrity = Object.freeze({
    ...prevDmg.zoneIntegrity,
    [zone]: nextZoneHp,
  });

  const floodAdd = config.zoneFloodingAdd[zone] * power;
  const fireAdd = config.zoneFireAdd[zone] * power;
  const floodingRateMps = clamp(prevDmg.floodingRateMps + floodAdd, 0, config.maxFloodingRateMps);
  const sideSign = localX >= 0 ? 1 : -1;
  const floodingSide =
    floodAdd > 0
      ? clamp(prevDmg.floodingSide * 0.72 + sideSign * clamp(floodAdd * 18, 0.15, 0.55), -1, 1)
      : prevDmg.floodingSide;
  const fireIntensity = clamp(prevDmg.fireIntensity + fireAdd, 0, 1);
  const propulsionFactor =
    zone === 'machinery'
      ? clamp(
          prevDmg.propulsionFactor - config.machinerySpeedPenalty * power,
          config.minPropulsionFactor,
          1,
        )
      : zone === 'stern'
        ? clamp(prevDmg.propulsionFactor - 0.08 * power, config.minPropulsionFactor, 1)
        : prevDmg.propulsionFactor;

  const artilleryDamage: ShipArtilleryDamageState = Object.freeze({
    zoneIntegrity,
    shellHits: prevDmg.shellHits + 1,
    fireIntensity,
    floodingRateMps,
    floodingSide,
    propulsionFactor,
    lastZone: zone,
  });

  const damageState: ShipDamageState =
    integrity <= 0 ? 'heavilyDamaged' : integrity < 0.999 ? 'damaged' : ship.damageState;

  // Immediate modest list/sinkage response (smaller than a torpedo hit, builds progressively).
  const listDelta =
    zone === 'waterline'
      ? sideSign * 1.45 * power
      : zone === 'machinery'
        ? sideSign * 0.7 * power
        : sideSign * 0.25 * power;
  const damageListDeg = clamp(
    ship.damageListDeg + listDelta,
    -cls.damage.maxDamageListDeg,
    cls.damage.maxDamageListDeg,
  );
  const sinkDelta =
    zone === 'waterline' ? 0.24 * power : zone === 'machinery' ? 0.1 * power : 0.03 * power;
  const damageSinkM = clamp(ship.damageSinkM + sinkDelta, 0, cls.damage.maxDamageSinkM);

  // Update AI state & non-omniscient bearing alert if ship has an AI controller.
  let nextAi = ship.ai;
  if (nextAi) {
    const nextState = resolveDamageAiState(
      damageState,
      integrity,
      cls.damage.disabledIntegrityThreshold,
      nextAi.state,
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
      const struckBearingDeg = normalizeHeadingDeg(ship.headingDeg + (sideSign > 0 ? 90 : -90));
      const nextKnowledge = applyIntelEventToKnowledge(
        nextAi.knowledge ?? EMPTY_VESSEL_KNOWLEDGE,
        {
          kind: 'damageImpact',
          bearingDeg: struckBearingDeg,
          estimatedRangeM: cls.fsm.defaultBearingRangeM,
          source: 'shellHit',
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

  const zoned: NavalShipState = {
    ...ship,
    integrity,
    damageState,
    damageListDeg,
    damageSinkM,
    artilleryDamage,
    ...(nextAi ? { ai: nextAi, targetSpeedMps: nextAi.targetSpeedMps } : {}),
  };
  // Sectional classes also take the shell on their structure (topside holes, fires, components).
  const structural = applyStructuralShipHit(zoned, {
    kind: 'shell',
    localX,
    localZ,
    depthM: -localY,
    power,
    timeS,
  });
  return {
    ship: structural ?? zoned,
    zone,
    integrityLoss,
    fireIgnited: fireAdd > 0.15,
    floodingAdded: floodAdd > 0.005,
  };
}

/**
 * Advances ongoing progressive flooding, fire wear and propulsion caps from artillery damage.
 * Allocation-free early return when the ship has no active flooding or fire.
 */
export function stepShipArtilleryDamage(
  ship: NavalShipState,
  dtS: number,
  timeS: number,
  config: ArtilleryImpactConfig = DEFAULT_ARTILLERY_IMPACT_CONFIG,
): NavalShipState {
  const dmg = ship.artilleryDamage;
  if (!dmg || ship.damageState === 'sunk') return ship;
  if (dmg.floodingRateMps <= 0 && dmg.fireIntensity <= 0 && dmg.propulsionFactor >= 0.999) {
    return ship;
  }

  const cls = getVesselClassConfig(ship.shipClass);
  const dt = Math.max(0, dtS);

  let integrity =
    ship.integrity !== undefined ? ship.integrity : clamp(1 - ship.hitCount / ship.maxHits, 0, 1);
  let damageState = ship.damageState;
  let damageSinkM = ship.damageSinkM;
  let damageListDeg = ship.damageListDeg;

  // Ongoing flooding sinks the hull deeper, increases list and steadily drains reserve buoyancy.
  if (dmg.floodingRateMps > 0 && damageState !== 'heavilyDamaged') {
    damageSinkM = clamp(damageSinkM + dmg.floodingRateMps * dt, 0, cls.damage.maxDamageSinkM);
    const listTarget =
      dmg.floodingSide *
      cls.damage.maxDamageListDeg *
      clamp(damageSinkM / Math.max(0.5, cls.damage.maxDamageSinkM), 0.15, 1);
    damageListDeg += (listTarget - damageListDeg) * (1 - Math.exp(-dt * 0.35));
    integrity = clamp(
      integrity - dmg.floodingRateMps * config.floodingIntegrityDrainScale * dt,
      0,
      1,
    );
  }

  // Ongoing fires slowly degrade structural integrity and gradually subside if not fed.
  let fireIntensity = dmg.fireIntensity;
  if (fireIntensity > 0) {
    if (damageState !== 'heavilyDamaged') {
      integrity = clamp(integrity - fireIntensity * config.fireIntegrityDrainPerS * dt, 0, 1);
    }
    fireIntensity = Math.max(0, fireIntensity - config.fireDecayPerS * dt);
  }

  if (integrity <= 0 && damageState !== 'heavilyDamaged') {
    damageState = 'heavilyDamaged';
  }
  const survivalState =
    damageState === 'heavilyDamaged'
      ? 'DOOMED'
      : ship.survivalState === 'DOOMED' || ship.survivalState === 'SUNK'
        ? ship.survivalState
        : integrity <= 0.62 || fireIntensity >= 0.52
          ? 'CRITICAL'
          : (ship.survivalState ?? (damageState === 'damaged' ? 'DAMAGED' : 'OPERATIONAL'));

  // Propulsion penalty caps speed for wounded ships with machinery damage.
  const maxAllowedSpeed = cls.navigation.maxSpeedMps * dmg.propulsionFactor;
  const speedMps =
    damageState === 'heavilyDamaged'
      ? Math.max(0, ship.speedMps - 0.4 * dt)
      : Math.min(ship.speedMps, maxAllowedSpeed);

  let nextAi = ship.ai;
  if (nextAi && damageState === 'heavilyDamaged' && nextAi.state !== 'SINKING') {
    nextAi = recordDirectAiTransition(
      nextAi,
      'SINKING',
      timeS,
      'damageSinking',
      cls.fsm.maxTransitionHistory,
      'damageImpact',
    );
  }

  const nextDmg: ShipArtilleryDamageState =
    fireIntensity === dmg.fireIntensity ? dmg : Object.freeze({ ...dmg, fireIntensity });

  return {
    ...ship,
    integrity,
    damageState,
    survivalState,
    damageSinkM,
    damageListDeg,
    speedMps,
    artilleryDamage: nextDmg,
    ...(nextAi
      ? { ai: nextAi, targetSpeedMps: Math.min(nextAi.targetSpeedMps, maxAllowedSpeed) }
      : {}),
  };
}

/** Helper to transform a ship-local point into world XZ coordinates. */
export function shipLocalToWorldXZ(
  ship: NavalShipState,
  localX: number,
  localZ: number,
): { readonly x: number; readonly z: number } {
  const rad = ship.headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  return {
    x: ship.positionM.x + localX * cosH + localZ * sinH,
    z: ship.positionM.z - localX * sinH + localZ * cosH,
  };
}
