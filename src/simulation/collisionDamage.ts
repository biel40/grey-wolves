import type { CollisionDamageConfig, CollisionProfile, CollisionZone } from './collisionConfig.ts';
import {
  DEFAULT_STRUCTURAL_DAMAGE_CONFIG,
  DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
  type StructuralDamageConfig,
} from './config.ts';
import { clamp } from './math.ts';
import { applyExternalHullDamage, type SubmarinePressureState } from './pressure.ts';
import { projectStructure } from './shipStructure.ts';
import {
  deriveStructuralMetrics,
  openBrokenEnds,
  sectionIndexAt,
  type HullStructureLayout,
  type ShipStructureState,
  type StructuralOutcome,
} from './structuralDamage.ts';
import {
  INTACT_SUBMARINE_DAMAGE,
  SUBMARINE_SUBSYSTEM_IDS,
  buildDamageState,
  cloneSubsystemHealth,
  type SubmarineCombatDamageState,
  type SubmarineHitZone,
  type SubmarineSubsystemId,
} from './submarineDamage.ts';
import type { NavalShipState, SubmarineState } from './types.ts';
import { getVesselClassConfig } from './vesselClasses.ts';

/**
 * Damage of hull-to-hull contacts. The absorbed energy becomes a load on the struck region and
 * goes through the existing models: ship sections and girder, boat pressure hull and
 * subsystems. A collision starts no fire, leaves no blast scar and does not count as a hit.
 */

export const COLLISION_SEVERITIES = ['light', 'moderate', 'severe', 'critical'] as const;
export type CollisionSeverity = (typeof COLLISION_SEVERITIES)[number];

/** What one hull suffers in a contact, in its own coordinates. */
export interface CollisionSide {
  readonly id: string;
  readonly zone: CollisionZone;
  readonly localX: number;
  readonly localY: number;
  readonly localZ: number;
  /** Absorbed energy over what the struck structure can take (1 = critical). */
  readonly load: number;
  readonly severity: CollisionSeverity;
}

export function collisionSeverity(load: number, cfg: CollisionDamageConfig): CollisionSeverity {
  if (load >= cfg.criticalLoad) return 'critical';
  if (load >= cfg.severeLoad) return 'severe';
  if (load >= cfg.moderateLoad) return 'moderate';
  return 'light';
}

export function worstSeverity(a: CollisionSeverity, b: CollisionSeverity): CollisionSeverity {
  return COLLISION_SEVERITIES.indexOf(a) >= COLLISION_SEVERITIES.indexOf(b) ? a : b;
}

/** Load on hull `self`: the weaker structure of the two absorbs most of the energy. */
export function impactLoad(
  energyMJ: number,
  self: CollisionProfile,
  selfZone: CollisionZone,
  other: CollisionProfile,
  otherZone: CollisionZone,
): number {
  const own = self.toughnessMJ * self.zoneStrength[selfZone];
  const theirs = other.toughnessMJ * other.zoneStrength[otherZone];
  return (energyMJ * theirs) / ((own + theirs) * own);
}

/** Section damage, flooding and lost machinery of a surface ship. Light contacts leave no mark. */
export function applyShipCollision(
  ship: NavalShipState,
  side: CollisionSide,
  timeS: number,
  cfg: CollisionDamageConfig,
): NavalShipState {
  if (side.severity === 'light' || ship.damageState === 'sunk') return ship;
  const layout = getVesselClassConfig(ship.shipClass).structure;
  if (!layout || !ship.structure) return ship;
  return projectStructure(ship, crushSection(layout, ship.structure, side, timeS, cfg), timeS);
}

/**
 * Crushed plating and equipment in the struck section, a leak from a severe load below the
 * waterline and girder damage beyond a critical one.
 */
function crushSection(
  layout: HullStructureLayout,
  state: ShipStructureState,
  side: CollisionSide,
  timeS: number,
  cfg: CollisionDamageConfig,
  config: StructuralDamageConfig = DEFAULT_STRUCTURAL_DAMAGE_CONFIG,
): ShipStructureState {
  const struck = sectionIndexAt(layout, side.localZ);
  const load = clamp(side.load, 0, 3);
  const holed = load >= cfg.severeLoad && side.localY < cfg.holedBelowM;
  const inflow = holed ? cfg.floodRatePerS * load : 0;
  const sec = state.sections[struck]!;
  const damage =
    (cfg.sectionDamage * Math.pow(load, cfg.damageExponent)) /
    Math.max(0.2, layout.sections[struck]!.strength);
  const integrity = clamp(sec.integrity - damage, 0, 1);
  const crushed = Object.freeze({
    ...sec,
    integrity,
    floodRate: clamp(sec.floodRate + inflow, 0, config.maxFloodRatePerS),
    floodSide: holed
      ? clamp(sec.floodSide * 0.6 + (side.localX >= 0 ? 1 : -1), -1, 1)
      : sec.floodSide,
    breaches: sec.breaches + (holed ? 1 : 0),
    visualDamage: Math.max(sec.visualDamage, 1 - integrity),
    components: Object.freeze(
      sec.components.map((h) => clamp(h - damage * config.componentVulnerability, 0, 1)),
    ),
  });

  const strain = cfg.girderDamage * Math.max(0, load - cfg.criticalLoad);
  const joints = state.joints.map((strength, j) =>
    strain > 0 && state.brokenJoint < 0 && (j === struck || j === struck - 1)
      ? Math.max(0, strength - strain / Math.max(0.2, layout.jointStrength[j] ?? 1))
      : strength,
  );
  const broken = state.brokenJoint < 0 ? joints.findIndex((strength) => strength <= 0) : -1;
  const base: ShipStructureState = {
    ...state,
    sections: Object.freeze(state.sections.map((s, i) => (i === struck ? crushed : s))),
    joints: Object.freeze(joints),
    ...(broken >= 0 ? { brokenJoint: broken, brokenAtS: timeS } : {}),
    hits: state.hits + 1,
    lastHitSection: struck,
  };
  const next = broken >= 0 ? openBrokenEnds(base, config) : base;
  const after = deriveStructuralMetrics(layout, next, config);
  const outcomes: StructuralOutcome[] = ['localized'];
  if (holed) outcomes.push('progressiveFlooding');
  if (broken >= 0) outcomes.push('structuralCollapse', 'sectionSeparation');
  if (after.mortal) outcomes.push('sinking');
  return Object.freeze({
    ...next,
    outcomes: Object.freeze(outcomes),
    lossCause: after.lossCause,
  });
}

/** Share of the blow the pressure hull takes and the systems exposed in each struck region. */
const BOAT_REGIONS: Readonly<
  Record<
    CollisionZone,
    {
      readonly hull: number;
      readonly planes: number;
      readonly hit: SubmarineHitZone;
      readonly systems: Readonly<Partial<Record<SubmarineSubsystemId, number>>>;
    }
  >
> = Object.freeze({
  bow: { hull: 0.8, planes: 0.6, hit: 'bow', systems: { torpedoTubes: 1, hydrophones: 0.8 } },
  midships: {
    hull: 1.1,
    planes: 0.2,
    hit: 'midships',
    systems: { watertightness: 0.7, batteries: 0.4, electricalSystems: 0.4 },
  },
  // Rudders and screws: a bent shaft stops both drives alike.
  stern: {
    hull: 0.75,
    planes: 0.6,
    hit: 'stern',
    systems: { rudders: 1.1, dieselEngines: 0.6, electricMotors: 0.6 },
  },
  keel: {
    hull: 1,
    planes: 0.3,
    hit: 'waterline',
    systems: { watertightness: 0.6, batteries: 0.6, hydrophones: 0.4 },
  },
  tower: {
    hull: 0.4,
    planes: 0,
    hit: 'conningTower',
    systems: { periscopes: 1.3, electricalSystems: 0.3 },
  },
  superstructure: { hull: 0.4, planes: 0, hit: 'midships', systems: { periscopes: 0.6 } },
});

/** Pressure hull, flooding and subsystem damage of the boat, by struck region. */
export function applyBoatCollision(
  submarine: SubmarineState,
  side: CollisionSide,
  timeS: number,
  cfg: CollisionDamageConfig,
): SubmarineState {
  const pressure = submarine.pressure;
  if (!pressure || pressure.imploded || !(side.load > 0)) return submarine;
  const load = clamp(side.load, 0, 3);
  const force = Math.pow(load, cfg.damageExponent);
  const region = BOAT_REGIONS[side.zone];
  const leaking = load >= cfg.severeLoad && region.hull >= 0.7;
  const damage =
    side.severity === 'light'
      ? submarine.damage
      : damageSystems(submarine.damage, pressure, side.zone, load, force, leaking, timeS, cfg);
  return {
    ...submarine,
    ...(damage ? { damage } : {}),
    pressure: applyExternalHullDamage(
      pressure,
      cfg.submarineHullDamage * force * region.hull,
      'collision',
      timeS,
      submarine.depthM,
      submarine.positionM,
      {
        floodingAdded: leaking ? cfg.submarineFlooding * load : 0,
        stressAdded: clamp(cfg.submarineStress * force, 0, 0.6),
      },
    ),
  };
}

function damageSystems(
  damage: SubmarineCombatDamageState | undefined,
  pressure: SubmarinePressureState,
  zone: CollisionZone,
  load: number,
  force: number,
  leaking: boolean,
  timeS: number,
  cfg: CollisionDamageConfig,
): SubmarineCombatDamageState {
  const prev = damage ?? INTACT_SUBMARINE_DAMAGE;
  const region = BOAT_REGIONS[zone];
  const health = cloneSubsystemHealth(prev, pressure, DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG);
  const wear = cfg.submarineSubsystemDamage * force;
  health.pressureHull = clamp(
    health.pressureHull - cfg.submarineHullDamage * force * region.hull,
    0,
    1,
  );
  let worst: SubmarineSubsystemId = 'pressureHull';
  let worstLoss = 0;
  for (const id of SUBMARINE_SUBSYSTEM_IDS) {
    const loss = wear * (region.systems[id] ?? 0);
    health[id] = clamp(health[id] - loss, 0, 1);
    if (loss > worstLoss) {
      worstLoss = loss;
      worst = id;
    }
  }
  return buildDamageState(
    prev,
    health,
    prev.diving - wear * region.planes,
    {
      fireIntensity: prev.fireIntensity,
      smokeIntensity: prev.smokeIntensity,
      leakRatePerS: prev.leakRatePerS + (leaking ? cfg.submarineLeakRatePerS * load : 0),
      hitCount: prev.hitCount,
      depthChargeHitCount: prev.depthChargeHitCount,
      nearMissCount: prev.nearMissCount,
      totalCombatDamage: prev.totalCombatDamage,
      lastHitZone: region.hit,
      lastHitTimeS: timeS,
      lastDamagedSubsystem: worst,
      instrumentFlickerS: Math.max(prev.instrumentFlickerS ?? 0, clamp(load * 2, 0, 1.5)),
      scars: prev.scars,
    },
    DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
  );
}
