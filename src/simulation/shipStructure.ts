import { DEFAULT_STRUCTURAL_DAMAGE_CONFIG, type StructuralDamageConfig } from './config.ts';
import { hullPointY, kickHullMotion } from './hullSinkingDynamics.ts';
import { clamp, DEG_TO_RAD } from './math.ts';
import {
  applyStructuralHit,
  debugCollapseJoint,
  debugFloodSection,
  debugIgniteSection,
  deriveStructuralMetrics,
  stepShipStructure,
  weaponLostAt,
  type HullStructureLayout,
  type ShipStructureState,
  type ShipSurvivalState,
  type StructuralHit,
  type StructuralMetrics,
  type VesselDamageState,
} from './structuralDamage.ts';
import type { NavalShipState, ShipDamageState } from './types.ts';
import { recordDirectAiTransition, resolveDamageAiState } from './vesselAi.ts';
import {
  getVesselClassConfig,
  type VesselClassConfig,
  type VesselNavigationConfig,
} from './vesselClasses.ts';
import type { VesselTransitionReason } from './vesselEvents.ts';
import { sampleWaveHeight } from './waves.ts';

/**
 * Bridges the sectional structure (`structuralDamage.ts`) and a ship's gameplay fields:
 * integrity, damage state, list, trim, sinkage, foundering time and the AI damage states.
 * Used by torpedo hits, shell hits and the per-tick ship step.
 */

/** Structural metrics of a ship with a sectional layout (null for global-damage classes). */
export function structureMetricsOf(
  ship: NavalShipState,
  config: StructuralDamageConfig = DEFAULT_STRUCTURAL_DAMAGE_CONFIG,
): StructuralMetrics | null {
  const layout = getVesselClassConfig(ship.shipClass).structure;
  if (!layout || !ship.structure) return null;
  return deriveStructuralMetrics(layout, ship.structure, config);
}

/**
 * Single authoritative survival state resolver for any surface vessel.
 * Derived strictly from simulation damage & flooding state (never visual estimates).
 */
export function shipSurvivalStateOf(
  ship: NavalShipState,
  config: StructuralDamageConfig = DEFAULT_STRUCTURAL_DAMAGE_CONFIG,
): ShipSurvivalState {
  if (ship.damageState === 'sunk' || ship.ai?.state === 'DESTROYED') return 'SUNK';
  if (ship.damageState === 'heavilyDamaged' || ship.ai?.state === 'SINKING') return 'DOOMED';
  if (ship.survivalState) return ship.survivalState;
  const metrics = structureMetricsOf(ship, config);
  if (metrics) return metrics.survivalState;
  if (ship.damageState === 'intact') return 'OPERATIONAL';
  const integrity = ship.integrity ?? clamp(1 - ship.hitCount / Math.max(1, ship.maxHits), 0, 1);
  if (integrity <= config.criticalIntegrity || ship.ai?.state === 'DISABLED') return 'CRITICAL';
  return 'DAMAGED';
}

/** Authoritative 7-state operational damage status for any surface vessel. */
export function vesselDamageStateOf(
  ship: NavalShipState,
  config: StructuralDamageConfig = DEFAULT_STRUCTURAL_DAMAGE_CONFIG,
): VesselDamageState {
  if (ship.damageState === 'sunk' || ship.ai?.state === 'DESTROYED') return 'SUNK';
  if (ship.damageState === 'heavilyDamaged' || ship.ai?.state === 'SINKING') return 'SINKING';
  if (ship.operationalState) return ship.operationalState;
  const metrics = structureMetricsOf(ship, config);
  if (metrics) return metrics.operationalState;
  if (ship.ai?.state === 'DISABLED') return 'DISABLED';
  if (ship.damageState === 'intact') return 'OPERATIONAL';
  const integrity = ship.integrity ?? clamp(1 - ship.hitCount / Math.max(1, ship.maxHits), 0, 1);
  if (integrity <= config.criticalIntegrity) return 'CRITICAL';
  if (integrity <= 0.8) return 'HEAVILY_DAMAGED';
  return 'DAMAGED';
}

/**
 * Projects a structure onto the ship: integrity never rises (except a debug repair, which
 * replaces the structure), a lost ship becomes `heavilyDamaged` with an afloat time set by
 * its cause of loss, and the AI is moved to `DISABLED` / `SINKING` when warranted.
 */
export function projectStructure(
  ship: NavalShipState,
  structure: ShipStructureState,
  timeS: number,
  config: StructuralDamageConfig = DEFAULT_STRUCTURAL_DAMAGE_CONFIG,
): NavalShipState {
  const cls = getVesselClassConfig(ship.shipClass);
  const layout = cls.structure;
  if (!layout) return ship;
  const m = deriveStructuralMetrics(layout, structure, config);
  const prevIntegrity = ship.integrity ?? 1;
  const derived = clamp(Math.min(m.buoyancyMargin, 0.25 + 0.75 * m.hullIntegrity), 0.01, 1);
  const integrity = m.mortal ? 0 : Math.min(prevIntegrity, derived);

  let damageState: ShipDamageState = ship.damageState;
  let founderS = ship.founderS;
  let founderingS = ship.founderingS;
  if (damageState !== 'sunk') {
    if (m.mortal) {
      if (damageState !== 'heavilyDamaged') {
        const factor =
          m.lossCause === 'broken'
            ? config.founderFactorBroken
            : m.lossCause === 'capsized'
              ? config.founderFactorCapsize
              : config.founderFactorFlooded;
        founderS = Math.max(5, ship.founderS * factor);
        founderingS = 0;
      }
      damageState = 'heavilyDamaged';
    } else if (structure.hits > 0 || m.floodWeight > 0) {
      damageState = damageState === 'heavilyDamaged' ? damageState : 'damaged';
    }
  }

  const reserve = Math.max(0.05, layout.reserveBuoyancy);
  const damageListDeg = clamp(m.listDeg, -cls.damage.maxDamageListDeg, cls.damage.maxDamageListDeg);
  const damageSinkM = clamp(
    (cls.damage.maxDamageSinkM * m.floodWeight) / reserve,
    0,
    cls.damage.maxDamageSinkM,
  );

  let ai = ship.ai;
  if (ai) {
    const nextState = resolveDamageAiState(
      damageState,
      integrity,
      cls.damage.disabledIntegrityThreshold,
      ai.state,
      m.immobilized,
    );
    if (nextState !== ai.state) {
      const reason: VesselTransitionReason =
        nextState === 'DESTROYED'
          ? 'vesselDestroyed'
          : nextState === 'SINKING'
            ? 'damageSinking'
            : 'damageDisabled';
      ai = recordDirectAiTransition(
        ai,
        nextState,
        timeS,
        reason,
        cls.fsm.maxTransitionHistory,
        'damageImpact',
      );
    }
  }

  const survivalState: ShipSurvivalState =
    damageState === 'sunk' ? 'SUNK' : damageState === 'heavilyDamaged' ? 'DOOMED' : m.survivalState;
  const operationalState: VesselDamageState =
    damageState === 'sunk'
      ? 'SUNK'
      : damageState === 'heavilyDamaged'
        ? 'SINKING'
        : m.operationalState;

  return {
    ...ship,
    structure,
    integrity,
    damageState,
    survivalState,
    operationalState,
    founderS,
    founderingS,
    damageListDeg,
    damageSinkM,
    damageTrimDeg: m.trimDeg,
    ...(ai
      ? {
          ai,
          targetSpeedMps:
            ai.state === 'DISABLED' || ai.state === 'SINKING' || ai.state === 'DESTROYED'
              ? 0
              : (ship.targetSpeedMps ?? ai.targetSpeedMps),
        }
      : {}),
  };
}

/** Resolves a hit through the structure and projects it (null if the class has no layout). */
export function applyStructuralShipHit(
  ship: NavalShipState,
  hit: StructuralHit,
  config: StructuralDamageConfig = DEFAULT_STRUCTURAL_DAMAGE_CONFIG,
): NavalShipState | null {
  const layout = getVesselClassConfig(ship.shipClass).structure;
  if (!layout || !ship.structure) return null;
  const structure = applyStructuralHit(layout, ship.structure, hit, config);
  const projected = projectStructure(ship, structure, hit.timeS, config);
  return hit.kind === 'torpedo'
    ? { ...projected, hullMotion: kickHullMotion(projected, hit) }
    : projected;
}

/** Advances flooding, fire and fatigue of a ship's structure (unchanged when nothing moves). */
export function stepStructuralShip(
  ship: NavalShipState,
  dtS: number,
  timeS: number,
  config: StructuralDamageConfig = DEFAULT_STRUCTURAL_DAMAGE_CONFIG,
): NavalShipState {
  const layout = getVesselClassConfig(ship.shipClass).structure;
  if (!layout || !ship.structure || ship.hullMotion?.allResting) return ship;
  if (ship.damageState === 'sunk' && !ship.hullMotion) return ship;
  let current = ship.structure;
  // Foundering without a structural cause (scripted or debug loss): the hull floods throughout,
  // so the sinking still follows the sections.
  if (
    (ship.damageState === 'heavilyDamaged' || ship.damageState === 'sunk') &&
    current.lossCause === 'none'
  ) {
    const reserveFraction = layout.reserveBuoyancy / Math.max(0.1, layout.floodCapacityScale);
    const rate = reserveFraction / Math.max(5, ship.founderS * 0.72);
    current = scuttleStructure(current, rate);
  }
  const downflooding = deckFloodRates(ship, layout, current, timeS, config);
  const structure = stepShipStructure(layout, current, dtS, timeS, config, downflooding);
  return structure === ship.structure ? ship : projectStructure(ship, structure, timeS, config);
}

/** Terminal damage leaves deck openings unsealed. They take water as each body settles. */
function deckFloodRates(
  ship: NavalShipState,
  layout: HullStructureLayout,
  structure: ShipStructureState,
  timeS: number,
  config: StructuralDamageConfig,
): readonly number[] | undefined {
  const motion = ship.hullMotion;
  if (!motion || (ship.damageState !== 'heavilyDamaged' && ship.damageState !== 'sunk')) return;
  const sinHeading = Math.sin(ship.headingDeg * DEG_TO_RAD);
  const cosHeading = Math.cos(ship.headingDeg * DEG_TO_RAD);
  let rates: number[] | undefined;
  for (let i = 0; i < layout.sections.length; i++) {
    if (structure.sections[i]!.flooding >= 1) continue;
    const body = motion.fore && i > motion.brokenJoint ? motion.fore : motion.aft;
    const span = layout.sections[i]!;
    const x = body.rollRad < 0 ? -ship.hull.halfBeamM : ship.hull.halfBeamM;
    const z = body.pitchRad < 0 ? span.zMinM : span.zMaxM;
    const along = z + body.zShift;
    const waveY = sampleWaveHeight(
      ship.positionM.x + x * cosHeading + along * sinHeading,
      ship.positionM.z - x * sinHeading + along * cosHeading,
      timeS,
    );
    const depth = waveY - hullPointY(body, x, ship.hull.freeboardM, z);
    if (depth <= 0) continue;
    rates ??= [];
    rates[i] = config.deckFloodRatePerS * clamp(depth / config.deckFloodDepthM, 0, 1);
  }
  return rates;
}

function scuttleStructure(structure: ShipStructureState, rate: number): ShipStructureState {
  let changed = false;
  const sections = structure.sections.map((s) => {
    if (s.flooding >= 1 || s.floodRate >= rate) return s;
    changed = true;
    return Object.freeze({ ...s, floodRate: rate });
  });
  return changed ? Object.freeze({ ...structure, sections: Object.freeze(sections) }) : structure;
}

/** Dev sandbox: floods or ignites a section, or fails a girder joint, then projects the ship. */
export function applyStructureDebug(
  ship: NavalShipState,
  action: 'flood' | 'fire' | 'collapse',
  index: number,
  amount: number,
  timeS: number,
): NavalShipState {
  const layout = getVesselClassConfig(ship.shipClass).structure;
  if (!layout || !ship.structure || ship.damageState === 'sunk') return ship;
  const s = ship.structure;
  const side = ship.damageListDeg < 0 ? -1 : 1;
  const next =
    action === 'flood'
      ? debugFloodSection(s, index, clamp(amount, 0, 1), side)
      : action === 'fire'
        ? debugIgniteSection(s, index, clamp(amount, 0, 1))
        : debugCollapseJoint(layout, s, index, timeS);
  if (next === s) return ship;
  return projectStructure({ ...ship, hitCount: Math.max(1, ship.hitCount) }, next, timeS);
}

/** True when the structure knocked out the weapon sited at `localZ` (false for other classes). */
export function structuralWeaponLost(
  ship: NavalShipState,
  localZ: number,
  role: 'gunnery' | 'asw' | 'torpedo',
): boolean {
  const layout = getVesselClassConfig(ship.shipClass).structure;
  if (!layout || !ship.structure || ship.structure.hits === 0) return false;
  return weaponLostAt(layout, ship.structure, localZ, role);
}

/** Navigation limits of a damaged ship: speed, acceleration, turn rate, inertia & helm bias. */
export function damagedNavigation(
  nav: VesselNavigationConfig,
  metrics: StructuralMetrics,
): VesselNavigationConfig {
  if (
    metrics.propulsion >= 0.999 &&
    metrics.steering >= 0.999 &&
    Math.abs(metrics.helmBias) < 0.005 &&
    metrics.floodWeight < 0.01
  ) {
    return nav;
  }
  const prop = clamp(metrics.propulsion, 0, 1);
  const maxSpeedMps = nav.maxSpeedMps * prop;
  const steer = clamp(metrics.steering, 0.06, 1);
  const waterlogged = clamp(1 - metrics.buoyancyMargin, 0, 1);
  return {
    ...nav,
    maxSpeedMps,
    cruiseSpeedMps: Math.min(nav.cruiseSpeedMps, maxSpeedMps),
    accelerationMps2: nav.accelerationMps2 * clamp(0.35 + 0.65 * prop, 0.2, 1),
    maxTurnRateDegPerS: nav.maxTurnRateDegPerS * steer,
    minTurnRateDegPerS: nav.minTurnRateDegPerS * steer,
    steeringResponseS: nav.steeringResponseS * (1 + 0.65 * waterlogged),
    yawInertiaS: (nav.yawInertiaS ?? 4.6) * (1 + 0.55 * waterlogged),
    helmBias: metrics.helmBias,
  };
}

/** Class config whose navigation reflects structural and surface-artillery propulsion damage. */
export function damagedClassConfig(
  cls: VesselClassConfig,
  metrics: StructuralMetrics | null,
  artilleryPropulsionFactor = 1,
): VesselClassConfig {
  const artProp = clamp(artilleryPropulsionFactor, 0.1, 1);
  let nav = metrics ? damagedNavigation(cls.navigation, metrics) : cls.navigation;
  if (artProp < 0.999) {
    const maxSpeedMps = nav.maxSpeedMps * artProp;
    nav = {
      ...nav,
      maxSpeedMps,
      cruiseSpeedMps: Math.min(nav.cruiseSpeedMps, maxSpeedMps),
      accelerationMps2: nav.accelerationMps2 * clamp(0.35 + 0.65 * artProp, 0.2, 1),
    };
  }
  return nav === cls.navigation ? cls : { ...cls, navigation: nav };
}
