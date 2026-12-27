import {
  DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
  type SubmarineCombatDamageConfig,
} from './config.ts';
import { clamp } from './math.ts';
import type { SubmarinePressureState } from './pressure.ts';
import type { PropulsionMode } from './propulsion.ts';
import type { Vec2 } from './types.ts';

/**
 * Centralized localized combat damage and 10-subsystem fault model for the player's
 * Type VIIC submarine (pure TypeScript, deterministic).
 *
 * Covers every major naval subsystem with four operational states
 * (`operational` | `damaged` | `critical` | `inoperative`):
 * - `pressureHull` (casco resistente)
 * - `watertightness` (estanqueidad)
 * - `dieselEngines` (motores diésel)
 * - `electricMotors` (motores eléctricos)
 * - `batteries` (baterías)
 * - `rudders` (timones)
 * - `periscopes` (periscopios)
 * - `hydrophones` (hidrófonos)
 * - `torpedoTubes` (tubos lanzatorpedos)
 * - `electricalSystems` (sistemas eléctricos)
 */

export const SUBMARINE_HIT_ZONES = [
  'bow',
  'midships',
  'conningTower',
  'stern',
  'waterline',
] as const;

export type SubmarineHitZone = (typeof SUBMARINE_HIT_ZONES)[number];

/** Distinguishes a direct pressure-hull strike from a superficial external-fitting strike. */
export type SubmarineHitSurfaceKind = 'directHull' | 'external';

export const SUBMARINE_SUBSYSTEM_IDS = [
  'pressureHull',
  'watertightness',
  'dieselEngines',
  'electricMotors',
  'batteries',
  'rudders',
  'periscopes',
  'hydrophones',
  'torpedoTubes',
  'electricalSystems',
] as const;

export type SubmarineSubsystemId = (typeof SUBMARINE_SUBSYSTEM_IDS)[number];

export const SUBSYSTEM_STATUSES = ['operational', 'damaged', 'critical', 'inoperative'] as const;

export type SubsystemStatus = (typeof SUBSYSTEM_STATUSES)[number];

export interface SubsystemState {
  readonly health: number;
  readonly status: SubsystemStatus;
}

export type SubmarineSubsystemMap = Readonly<Record<SubmarineSubsystemId, SubsystemState>>;

/** Persistent 3D impact mark recorded in submarine-local coordinates (+X stbd, +Y up, +Z bow). */
export interface SubmarineHitScar {
  readonly id: number;
  readonly localX: number;
  readonly localY: number;
  readonly localZ: number;
  readonly zone: SubmarineHitZone;
  readonly surfaceKind?: SubmarineHitSurfaceKind;
  readonly severity: number;
  readonly burning: boolean;
  readonly timeS: number;
}

/** Persistent combat damage & 10-subsystem fault state attached to `SubmarineState`. */
export interface SubmarineCombatDamageState {
  /** Authoritative per-subsystem health [0, 1] and operational status. */
  readonly subsystems: SubmarineSubsystemMap;
  /** Legacy/shortcut propulsion health in [0, 1] (min of diesel & electric drive health). */
  readonly engines: number;
  /** Legacy/shortcut steering gear / rudder health in [0, 1]. */
  readonly steering: number;
  /** Legacy/shortcut ballast vents & hydroplane actuator health in [0, 1]. */
  readonly diving: number;
  /** Legacy/shortcut conning tower periscope & optical mast health in [0, 1]. */
  readonly periscope: number;
  /** Active topside fire intensity in [0, 1] (extinguished when submerged). */
  readonly fireIntensity: number;
  /** Persistent damage smoke intensity in [0, 1] while surfaced. */
  readonly smokeIntensity: number;
  /** Ongoing hull-breach water ingress rate, flooding fraction / s. */
  readonly leakRatePerS: number;
  /** Total direct enemy shell hits suffered during this patrol. */
  readonly hitCount: number;
  /** Total damaging depth-charge shock hits suffered during this patrol. */
  readonly depthChargeHitCount: number;
  /** Total close shell near-miss shocks suffered during this patrol. */
  readonly nearMissCount: number;
  /** Cumulative hull integrity removed by combat (gunfire, near-misses, depth charges). */
  readonly totalCombatDamage: number;
  readonly lastHitZone: SubmarineHitZone | null;
  readonly lastHitTimeS: number | null;
  /** Most recently degraded subsystem (for concise crew & HUD notifications). */
  readonly lastDamagedSubsystem: SubmarineSubsystemId | null;
  /** Remaining transient instrument lamp/dial flicker duration after electrical/blast shock, s. */
  readonly instrumentFlickerS?: number;
  /** Persistent 3D hull/tower impact locations for rendering decals, smoke and fires. */
  readonly scars: readonly SubmarineHitScar[];
}

export function classifySubsystemStatus(
  health: number,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): SubsystemStatus {
  const h = clamp(health, 0, 1);
  if (h <= cfg.inoperativeThreshold) return 'inoperative';
  if (h < cfg.criticalThreshold) return 'critical';
  if (h < cfg.damagedThreshold) return 'damaged';
  return 'operational';
}

function makeSubsystem(
  health: number,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): SubsystemState {
  const h = clamp(health, 0, 1);
  return Object.freeze({ health: h, status: classifySubsystemStatus(h, cfg) });
}

export function createIntactSubsystems(
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): SubmarineSubsystemMap {
  return Object.freeze({
    pressureHull: makeSubsystem(1, cfg),
    watertightness: makeSubsystem(1, cfg),
    dieselEngines: makeSubsystem(1, cfg),
    electricMotors: makeSubsystem(1, cfg),
    batteries: makeSubsystem(1, cfg),
    rudders: makeSubsystem(1, cfg),
    periscopes: makeSubsystem(1, cfg),
    hydrophones: makeSubsystem(1, cfg),
    torpedoTubes: makeSubsystem(1, cfg),
    electricalSystems: makeSubsystem(1, cfg),
  });
}

export const INTACT_SUBSYSTEMS: SubmarineSubsystemMap = createIntactSubsystems();

export const INTACT_SUBMARINE_DAMAGE: SubmarineCombatDamageState = Object.freeze({
  subsystems: INTACT_SUBSYSTEMS,
  engines: 1,
  steering: 1,
  diving: 1,
  periscope: 1,
  fireIntensity: 0,
  smokeIntensity: 0,
  leakRatePerS: 0,
  hitCount: 0,
  depthChargeHitCount: 0,
  nearMissCount: 0,
  totalCombatDamage: 0,
  lastHitZone: null,
  lastHitTimeS: null,
  lastDamagedSubsystem: null,
  instrumentFlickerS: 0,
  scars: Object.freeze([]),
});

/** Safe accessor returning all 10 subsystems even for partial/legacy damage objects. */
export function getSubmarineSubsystems(
  damage: SubmarineCombatDamageState | undefined,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): SubmarineSubsystemMap {
  if (!damage) return INTACT_SUBSYSTEMS;
  if (damage.subsystems) return damage.subsystems;
  return Object.freeze({
    pressureHull: makeSubsystem(1, cfg),
    watertightness: makeSubsystem(damage.diving, cfg),
    dieselEngines: makeSubsystem(damage.engines, cfg),
    electricMotors: makeSubsystem(damage.engines, cfg),
    batteries: makeSubsystem(1, cfg),
    rudders: makeSubsystem(damage.steering, cfg),
    periscopes: makeSubsystem(damage.periscope, cfg),
    hydrophones: makeSubsystem(1, cfg),
    torpedoTubes: makeSubsystem(1, cfg),
    electricalSystems: makeSubsystem(1, cfg),
  });
}

export function buildDamageState(
  prev: SubmarineCombatDamageState,
  nextHealth: Record<SubmarineSubsystemId, number>,
  divingHealth: number,
  patch: {
    readonly fireIntensity: number;
    readonly smokeIntensity: number;
    readonly leakRatePerS: number;
    readonly hitCount: number;
    readonly depthChargeHitCount: number;
    readonly nearMissCount: number;
    readonly totalCombatDamage: number;
    readonly lastHitZone: SubmarineHitZone | null;
    readonly lastHitTimeS: number | null;
    readonly lastDamagedSubsystem: SubmarineSubsystemId | null;
    readonly instrumentFlickerS?: number;
    readonly scars: readonly SubmarineHitScar[];
  },
  cfg: SubmarineCombatDamageConfig,
): SubmarineCombatDamageState {
  const subsystems: SubmarineSubsystemMap = Object.freeze({
    pressureHull: makeSubsystem(nextHealth.pressureHull, cfg),
    watertightness: makeSubsystem(nextHealth.watertightness, cfg),
    dieselEngines: makeSubsystem(nextHealth.dieselEngines, cfg),
    electricMotors: makeSubsystem(nextHealth.electricMotors, cfg),
    batteries: makeSubsystem(nextHealth.batteries, cfg),
    rudders: makeSubsystem(nextHealth.rudders, cfg),
    periscopes: makeSubsystem(nextHealth.periscopes, cfg),
    hydrophones: makeSubsystem(nextHealth.hydrophones, cfg),
    torpedoTubes: makeSubsystem(nextHealth.torpedoTubes, cfg),
    electricalSystems: makeSubsystem(nextHealth.electricalSystems, cfg),
  });

  const engines = clamp(
    Math.min(subsystems.dieselEngines.health, subsystems.electricMotors.health),
    0,
    1,
  );

  return Object.freeze({
    ...prev,
    subsystems,
    engines,
    steering: subsystems.rudders.health,
    diving: clamp(divingHealth, 0, 1),
    periscope: subsystems.periscopes.health,
    fireIntensity: patch.fireIntensity,
    smokeIntensity: patch.smokeIntensity,
    leakRatePerS: patch.leakRatePerS,
    hitCount: patch.hitCount,
    depthChargeHitCount: patch.depthChargeHitCount,
    nearMissCount: patch.nearMissCount,
    totalCombatDamage: patch.totalCombatDamage,
    lastHitZone: patch.lastHitZone,
    lastHitTimeS: patch.lastHitTimeS,
    lastDamagedSubsystem: patch.lastDamagedSubsystem,
    instrumentFlickerS: Math.max(0, patch.instrumentFlickerS ?? prev.instrumentFlickerS ?? 0),
    scars: patch.scars,
  });
}

export function cloneSubsystemHealth(
  damage: SubmarineCombatDamageState,
  pressure: SubmarinePressureState | undefined,
  cfg: SubmarineCombatDamageConfig,
): Record<SubmarineSubsystemId, number> {
  const subs = getSubmarineSubsystems(damage, cfg);
  return {
    pressureHull:
      pressure !== undefined
        ? Math.min(subs.pressureHull.health, pressure.hullIntegrity)
        : subs.pressureHull.health,
    watertightness: subs.watertightness.health,
    dieselEngines: subs.dieselEngines.health,
    electricMotors: subs.electricMotors.health,
    batteries: subs.batteries.health,
    rudders: subs.rudders.health,
    periscopes: subs.periscopes.health,
    hydrophones: subs.hydrophones.health,
    torpedoTubes: subs.torpedoTubes.health,
    electricalSystems: subs.electricalSystems.health,
  };
}

export interface SubmarineShellHitInput {
  readonly damage: SubmarineCombatDamageState | undefined;
  readonly pressure: SubmarinePressureState | undefined;
  readonly baseHullDamage: number;
  readonly shellPower: number;
  readonly localX: number;
  readonly localY: number;
  readonly localZ: number;
  readonly timeS: number;
  readonly depthM: number;
  readonly positionM: Vec2;
  /** Direct pressure hull vs superficial external casing/fittings strike. */
  readonly surfaceKind?: SubmarineHitSurfaceKind;
  /** Optional override (e.g. exact debug midships hit) to apply exact `baseHullDamage`. */
  readonly exactBaseDamage?: boolean;
}

export interface SubmarineShellHitOutcome {
  readonly damage: SubmarineCombatDamageState;
  readonly zone: SubmarineHitZone;
  readonly surfaceKind: SubmarineHitSurfaceKind;
  readonly hullDamage: number;
  readonly floodingAdded: number;
  readonly stressAdded: number;
  readonly fireIgnited: boolean;
  readonly faultKind: 'none' | 'engines' | 'steering' | 'diving' | 'periscope';
  readonly affectedSubsystems: readonly SubmarineSubsystemId[];
}

/** Classifies a submarine-local 3D hit point into a functional Type VIIC damage zone. */
export function classifySubmarineHitZone(
  localX: number,
  localY: number,
  localZ: number,
): SubmarineHitZone {
  if (localY >= 1.95 && localZ >= -3.6 && localZ <= 5.7 && Math.abs(localX) <= 1.8) {
    return 'conningTower';
  }
  if (localY <= 0.35) {
    return 'waterline';
  }
  if (localZ > 11) {
    return 'bow';
  }
  if (localZ < -11) {
    return 'stern';
  }
  return 'midships';
}

/** Classifies whether a shell struck superficial external fittings/casing or the main hull. */
export function classifySubmarineHitSurface(
  localX: number,
  localY: number,
  localZ: number,
  zone: SubmarineHitZone,
): SubmarineHitSurfaceKind {
  // Upper conning tower bridge rail / periscope shears or extreme upper casing deck lip.
  if (zone === 'conningTower' && localY >= 3.35) return 'external';
  if (localY >= 1.72 && Math.abs(localX) <= 2.35 && Math.abs(localZ) <= 29) return 'external';
  return 'directHull';
}

function zoneDamageMultiplier(zone: SubmarineHitZone): number {
  switch (zone) {
    case 'waterline':
      return 1.15;
    case 'midships':
      return 1.0;
    case 'stern':
      return 1.0;
    case 'bow':
      return 0.95;
    case 'conningTower':
      return 0.9;
  }
}

/** Resolves one direct shell hit on the submarine into hull, flooding, fire & 10-subsystem faults. */
export function applySubmarineShellHit(
  input: SubmarineShellHitInput,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): SubmarineShellHitOutcome {
  const prev = input.damage ?? INTACT_SUBMARINE_DAMAGE;
  const pwr = clamp(input.shellPower, 0.25, 2.0);
  const zone = classifySubmarineHitZone(input.localX, input.localY, input.localZ);
  const surfaceKind =
    input.surfaceKind ??
    classifySubmarineHitSurface(input.localX, input.localY, input.localZ, zone);
  const surfaceFactor = surfaceKind === 'external' ? cfg.externalHitHullFactor : 1.0;

  const hullDamage = input.exactBaseDamage
    ? input.baseHullDamage
    : input.baseHullDamage * pwr * zoneDamageMultiplier(zone) * surfaceFactor;

  const h = cloneSubsystemHealth(prev, input.pressure, cfg);
  h.pressureHull = clamp(h.pressureHull - hullDamage, 0, 1);

  let diving = prev.diving;
  let floodingAdded = 0;
  let leakAdd = 0;
  let fireAdd = 0;
  let faultKind: SubmarineShellHitOutcome['faultKind'] = 'none';
  const affected: SubmarineSubsystemId[] = ['pressureHull'];

  const hitSub = (id: SubmarineSubsystemId, amount: number): void => {
    if (amount <= 0) return;
    h[id] = clamp(h[id] - amount, 0, 1);
    if (!affected.includes(id)) affected.push(id);
  };

  if (surfaceKind === 'external' && !input.exactBaseDamage) {
    // Superficial hit on deck casing, tower bridge rails or masts: sparks/fire/optics, minimal breach.
    floodingAdded = cfg.baseFloodingJump * 0.2 * pwr;
    leakAdd = 0;
    fireAdd = cfg.fireAddPerHit * 1.1 * pwr;
    if (zone === 'conningTower') {
      hitSub('periscopes', cfg.periscopeHitPenalty * 1.15 * pwr);
      hitSub('electricalSystems', cfg.electricalHitPenalty * 0.45 * pwr);
      faultKind = 'periscope';
    } else if (zone === 'bow') {
      hitSub('hydrophones', cfg.hydrophoneHitPenalty * 0.45 * pwr);
      hitSub('torpedoTubes', cfg.torpedoTubeHitPenalty * 0.4 * pwr);
      diving = clamp(diving - cfg.divingHitPenalty * 0.35 * pwr, 0, 1);
      faultKind = 'diving';
    } else if (zone === 'stern') {
      hitSub('rudders', cfg.steeringHitPenalty * 0.4 * pwr);
      hitSub('dieselEngines', cfg.engineHitPenalty * 0.35 * pwr);
      faultKind = 'steering';
    } else {
      hitSub('electricalSystems', cfg.electricalHitPenalty * 0.4 * pwr);
      hitSub('periscopes', cfg.periscopeHitPenalty * 0.35 * pwr);
      diving = clamp(diving - cfg.divingHitPenalty * 0.35 * pwr, 0, 1);
      faultKind = 'diving';
    }
  } else {
    switch (zone) {
      case 'waterline':
        floodingAdded = cfg.baseFloodingJump * cfg.waterlineFloodingMult * pwr;
        leakAdd = cfg.breachLeakRatePerS * cfg.waterlineLeakMult * pwr;
        hitSub('watertightness', cfg.divingHitPenalty * 1.15 * pwr);
        hitSub('batteries', cfg.batteryHitPenalty * 0.75 * pwr);
        hitSub('dieselEngines', cfg.engineHitPenalty * 0.45 * pwr);
        hitSub('electricalSystems', cfg.electricalHitPenalty * 0.5 * pwr);
        diving = clamp(diving - cfg.divingHitPenalty * 0.85 * pwr, 0, 1);
        fireAdd = cfg.fireAddPerHit * 0.45 * pwr;
        faultKind = 'diving';
        break;
      case 'midships':
        floodingAdded = cfg.baseFloodingJump * pwr;
        leakAdd = cfg.breachLeakRatePerS * pwr;
        hitSub('watertightness', cfg.divingHitPenalty * 0.75 * pwr);
        hitSub('dieselEngines', cfg.engineHitPenalty * 0.75 * pwr);
        hitSub('batteries', cfg.batteryHitPenalty * 0.85 * pwr);
        hitSub('electricalSystems', cfg.electricalHitPenalty * 0.8 * pwr);
        diving = clamp(diving - cfg.divingHitPenalty * 0.7 * pwr, 0, 1);
        fireAdd = cfg.fireAddPerHit * pwr;
        faultKind = Math.min(h.dieselEngines, h.electricMotors) <= diving ? 'engines' : 'diving';
        break;
      case 'stern':
        floodingAdded = cfg.baseFloodingJump * 0.85 * pwr;
        leakAdd = cfg.breachLeakRatePerS * 0.85 * pwr;
        hitSub('dieselEngines', cfg.engineHitPenalty * 1.15 * pwr);
        hitSub('electricMotors', cfg.electricMotorHitPenalty * 0.95 * pwr);
        hitSub('rudders', cfg.steeringHitPenalty * pwr);
        hitSub('torpedoTubes', cfg.torpedoTubeHitPenalty * 0.45 * pwr);
        hitSub('watertightness', cfg.divingHitPenalty * 0.45 * pwr);
        fireAdd = cfg.fireAddPerHit * 0.85 * pwr;
        faultKind = prev.hitCount % 2 === 0 ? 'engines' : 'steering';
        break;
      case 'bow':
        floodingAdded = cfg.baseFloodingJump * 0.9 * pwr;
        leakAdd = cfg.breachLeakRatePerS * 0.9 * pwr;
        hitSub('watertightness', cfg.divingHitPenalty * 0.9 * pwr);
        hitSub('torpedoTubes', cfg.torpedoTubeHitPenalty * 1.1 * pwr);
        hitSub('hydrophones', cfg.hydrophoneHitPenalty * 0.95 * pwr);
        diving = clamp(diving - cfg.divingHitPenalty * 1.1 * pwr, 0, 1);
        fireAdd = cfg.fireAddPerHit * 0.7 * pwr;
        faultKind = 'diving';
        break;
      case 'conningTower':
        floodingAdded = cfg.baseFloodingJump * 0.3 * pwr;
        leakAdd =
          (input.pressure?.hullIntegrity ?? 1) < 0.65 ? cfg.breachLeakRatePerS * 0.4 * pwr : 0;
        hitSub('periscopes', cfg.periscopeHitPenalty * pwr);
        hitSub('electricalSystems', cfg.electricalHitPenalty * 0.65 * pwr);
        diving = clamp(diving - cfg.divingHitPenalty * 0.45 * pwr, 0, 1);
        fireAdd = cfg.fireAddPerHit * 1.15 * pwr;
        faultKind = 'periscope';
        break;
    }
  }

  const prevFire = prev.fireIntensity;
  const fireIntensity = clamp(prevFire + fireAdd, 0, 1);
  const smokeIntensity = clamp(
    Math.max(prev.smokeIntensity, fireIntensity * 0.95) + 0.25 * pwr,
    0,
    1,
  );
  const leakRatePerS = clamp(prev.leakRatePerS + leakAdd, 0, cfg.maxLeakRatePerS);
  const fireIgnited = fireIntensity > prevFire + 0.08;
  const hitCount = prev.hitCount + 1;

  const scar: SubmarineHitScar = Object.freeze({
    id: hitCount,
    localX: clamp(input.localX, -3.1, 3.1),
    localY: clamp(input.localY, -0.8, 4.85),
    localZ: clamp(input.localZ, -32.5, 32.5),
    zone,
    surfaceKind,
    severity: clamp((surfaceKind === 'external' ? 0.45 : 0.58) + 0.35 * pwr, 0.38, 1),
    burning: fireIntensity >= 0.22 && zone !== 'waterline',
    timeS: input.timeS,
  });

  const nextScars =
    prev.scars.length >= cfg.maxScars
      ? [...prev.scars.slice(prev.scars.length - cfg.maxScars + 1), scar]
      : [...prev.scars, scar];

  const primarySubsystem = affected[1] ?? affected[0] ?? null;

  return {
    damage: buildDamageState(
      prev,
      h,
      diving,
      {
        fireIntensity,
        smokeIntensity,
        leakRatePerS,
        hitCount,
        depthChargeHitCount: prev.depthChargeHitCount ?? 0,
        nearMissCount: prev.nearMissCount ?? 0,
        totalCombatDamage: prev.totalCombatDamage + hullDamage,
        lastHitZone: zone,
        lastHitTimeS: input.timeS,
        lastDamagedSubsystem: primarySubsystem,
        scars: Object.freeze(nextScars),
      },
      cfg,
    ),
    zone,
    surfaceKind,
    hullDamage,
    floodingAdded,
    stressAdded: cfg.hitStressSpike * pwr * (surfaceKind === 'external' ? 0.65 : 1),
    fireIgnited,
    faultKind,
    affectedSubsystems: Object.freeze(affected),
  };
}

export interface SubmarineNearMissInput {
  readonly damage: SubmarineCombatDamageState | undefined;
  readonly pressure: SubmarinePressureState | undefined;
  readonly distanceM: number;
  readonly shellPower: number;
  readonly timeS: number;
}

export interface SubmarineNearMissOutcome {
  readonly triggered: boolean;
  readonly intensity: number;
  readonly damage: SubmarineCombatDamageState;
  readonly hullDamage: number;
  readonly floodingAdded: number;
  readonly stressAdded: number;
  readonly affectedSubsystems: readonly SubmarineSubsystemId[];
}

/**
 * Resolves a close artillery water detonation (near-miss) against the submarine:
 * hydrostatic shock stress, mild watertightness/hydrophone/electrical rattle, zero direct hull scar.
 */
export function applySubmarineNearMiss(
  input: SubmarineNearMissInput,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): SubmarineNearMissOutcome {
  const prev = input.damage ?? INTACT_SUBMARINE_DAMAGE;
  if (input.distanceM > cfg.nearMissRadiusM) {
    return {
      triggered: false,
      intensity: 0,
      damage: prev,
      hullDamage: 0,
      floodingAdded: 0,
      stressAdded: 0,
      affectedSubsystems: Object.freeze([]),
    };
  }
  const pwr = clamp(input.shellPower, 0.25, 2.0);
  const prox = clamp(1 - input.distanceM / Math.max(1, cfg.nearMissRadiusM), 0, 1);
  const intensity = clamp(prox * prox * pwr, 0.05, 1);
  const hullDamage = intensity > 0.28 ? cfg.nearMissMaxHullDamage * intensity : 0;
  const stressAdded = cfg.nearMissMaxStress * intensity;
  const floodingAdded = intensity > 0.55 ? cfg.baseFloodingJump * 0.25 * intensity : 0;

  const h = cloneSubsystemHealth(prev, input.pressure, cfg);
  const affected: SubmarineSubsystemId[] = [];
  if (hullDamage > 0) {
    h.pressureHull = clamp(h.pressureHull - hullDamage, 0, 1);
    affected.push('pressureHull');
  }
  if (intensity > 0.35) {
    h.watertightness = clamp(h.watertightness - 0.08 * intensity, 0, 1);
    h.hydrophones = clamp(h.hydrophones - 0.1 * intensity, 0, 1);
    h.electricalSystems = clamp(h.electricalSystems - 0.07 * intensity, 0, 1);
    affected.push('watertightness', 'hydrophones', 'electricalSystems');
  }

  const leakAdd = intensity > 0.65 ? cfg.breachLeakRatePerS * 0.25 * intensity : 0;

  return {
    triggered: true,
    intensity,
    damage: buildDamageState(
      prev,
      h,
      prev.diving,
      {
        fireIntensity: prev.fireIntensity,
        smokeIntensity: prev.smokeIntensity,
        leakRatePerS: clamp(prev.leakRatePerS + leakAdd, 0, cfg.maxLeakRatePerS),
        hitCount: prev.hitCount,
        depthChargeHitCount: prev.depthChargeHitCount ?? 0,
        nearMissCount: (prev.nearMissCount ?? 0) + 1,
        totalCombatDamage: prev.totalCombatDamage + hullDamage,
        lastHitZone: prev.lastHitZone,
        lastHitTimeS: input.timeS,
        lastDamagedSubsystem: affected[0] ?? prev.lastDamagedSubsystem,
        scars: prev.scars,
      },
      cfg,
    ),
    hullDamage,
    floodingAdded,
    stressAdded,
    affectedSubsystems: Object.freeze(affected),
  };
}

export interface SubmarineDepthChargeBlastInput {
  readonly damage: SubmarineCombatDamageState | undefined;
  readonly pressure: SubmarinePressureState | undefined;
  /** Normalized shock intensity in (0, 1] from 3D blast distance falloff. */
  readonly shockFactor: number;
  /** Hull integrity damage calculated by the depth-charge blast radius curve. */
  readonly hullDamage: number;
  /** Submarine-local lateral coordinate (+X starboard) of the blast origin, m. */
  readonly localX?: number;
  /** Submarine-local vertical coordinate (+Y shallower/above) of the blast origin, m. */
  readonly localY?: number;
  /** Submarine-local longitudinal coordinate (+Z bow, -Z stern) of the blast direction, m. */
  readonly localZ: number;
  readonly timeS: number;
}

export interface SubmarineDepthChargeBlastOutcome {
  readonly damage: SubmarineCombatDamageState;
  readonly hullDamage: number;
  readonly floodingAdded: number;
  readonly stressAdded: number;
  readonly affectedSubsystems: readonly SubmarineSubsystemId[];
}

/**
 * Resolves an underwater depth-charge shockwave on the submarine with tiered, localized severity:
 * - Minor shock (`f < 0.24`): brief electrical/instrument flicker & mild hydrophone jar ONLY
 *   (never breaks every system indiscriminately).
 * - Moderate shock (`0.24 <= f < 0.52`): localized to the nearest hull zone (bow/midships/stern/above)
 *   plus mild watertightness/electrical concussion.
 * - Severe close blast (`f >= 0.52`): pressure-hull compression, progressive seam flooding,
 *   stability loss, electrical/battery faults and zone-focused propulsion/steering/diving damage.
 */
export function applySubmarineDepthChargeBlast(
  input: SubmarineDepthChargeBlastInput,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): SubmarineDepthChargeBlastOutcome {
  const prev = input.damage ?? INTACT_SUBMARINE_DAMAGE;
  const f = clamp(input.shockFactor, 0, 1);
  if (f <= 0 && input.hullDamage <= 0) {
    return {
      damage: prev,
      hullDamage: 0,
      floodingAdded: 0,
      stressAdded: 0,
      affectedSubsystems: Object.freeze([]),
    };
  }

  const h = cloneSubsystemHealth(prev, input.pressure, cfg);
  const affected: SubmarineSubsystemId[] = [];
  const hitSub = (id: SubmarineSubsystemId, amount: number): void => {
    if (amount <= 0.002) return;
    h[id] = clamp(h[id] - amount, 0, 1);
    if (!affected.includes(id)) affected.push(id);
  };

  if (input.hullDamage > 0) {
    hitSub('pressureHull', input.hullDamage);
  }

  let zone: SubmarineHitZone = 'midships';
  if (input.localZ > 8) zone = 'bow';
  else if (input.localZ < -8) zone = 'stern';
  else if ((input.localY ?? 0) > 4) zone = 'conningTower';

  let diving = prev.diving;
  let floodingAdded = 0;
  let leakAdd = 0;

  if (f < 0.24) {
    // Minor distant concussion: gentle electrical flicker & hydrophone rattle only.
    if (f >= 0.14) {
      hitSub('electricalSystems', cfg.electricalHitPenalty * 0.24 * f);
      hitSub('hydrophones', cfg.hydrophoneHitPenalty * 0.22 * f);
    }
  } else if (f < 0.52) {
    // Moderate proximity: localized zone faults + mild watertightness & electrical shock.
    const tier = (f - 0.2) / 0.35;
    hitSub('watertightness', cfg.divingHitPenalty * 0.45 * f * tier);
    hitSub('electricalSystems', cfg.electricalHitPenalty * 0.55 * f);
    if (zone === 'bow') {
      hitSub('hydrophones', cfg.hydrophoneHitPenalty * 0.65 * f);
      hitSub('torpedoTubes', cfg.torpedoTubeHitPenalty * 0.48 * f * tier);
    } else if (zone === 'stern') {
      hitSub('rudders', cfg.steeringHitPenalty * 0.62 * f * tier);
      hitSub('electricMotors', cfg.electricMotorHitPenalty * 0.52 * f * tier);
    } else if (zone === 'conningTower') {
      hitSub('periscopes', cfg.periscopeHitPenalty * 0.58 * f * tier);
      hitSub('hydrophones', cfg.hydrophoneHitPenalty * 0.42 * f);
    } else {
      hitSub('batteries', cfg.batteryHitPenalty * 0.48 * f * tier);
      hitSub('electricMotors', cfg.electricMotorHitPenalty * 0.28 * f * tier);
      diving = clamp(prev.diving - cfg.divingHitPenalty * 0.38 * f * tier, 0, 1);
    }
    if (f >= 0.34) {
      floodingAdded = cfg.baseFloodingJump * 0.42 * f * tier;
      leakAdd = cfg.breachLeakRatePerS * 0.45 * f * tier;
    }
  } else {
    // Heavy close detonation: serious structural, watertightness, electrical & zone machinery faults.
    hitSub('watertightness', cfg.divingHitPenalty * (0.45 + 0.9 * f) * f);
    hitSub('electricalSystems', cfg.electricalHitPenalty * (0.35 + 0.75 * f) * f);
    hitSub('batteries', cfg.batteryHitPenalty * (0.3 + 0.8 * f) * f);
    hitSub('hydrophones', cfg.hydrophoneHitPenalty * (0.35 + 0.65 * f) * f);

    if (zone === 'bow') {
      hitSub('torpedoTubes', cfg.torpedoTubeHitPenalty * 0.95 * f);
      hitSub('hydrophones', cfg.hydrophoneHitPenalty * 0.45 * f);
    } else if (zone === 'stern') {
      hitSub('electricMotors', cfg.electricMotorHitPenalty * 1.15 * f);
      hitSub('rudders', cfg.steeringHitPenalty * 1.05 * f);
      hitSub('dieselEngines', cfg.engineHitPenalty * 0.55 * f);
    } else if (zone === 'conningTower') {
      hitSub('periscopes', cfg.periscopeHitPenalty * 0.92 * f);
      hitSub('electricalSystems', cfg.electricalHitPenalty * 0.35 * f);
    } else {
      hitSub('electricMotors', cfg.electricMotorHitPenalty * 0.7 * f);
      hitSub('dieselEngines', cfg.engineHitPenalty * 0.5 * f);
      hitSub('periscopes', cfg.periscopeHitPenalty * 0.45 * f);
    }

    diving = clamp(prev.diving - cfg.divingHitPenalty * 0.9 * f, 0, 1);
    floodingAdded = cfg.baseFloodingJump * (0.55 + 1.35 * f) * f;
    leakAdd = cfg.breachLeakRatePerS * (0.65 + 1.45 * f) * f;
  }

  const stressAdded = clamp(cfg.hitStressSpike * (0.35 + 1.65 * f) * Math.max(0.25, f), 0.04, 0.55);
  const flickerAdd = f >= 0.14 ? clamp(0.85 + f * 3.1, 0.85, 4.2) : 0;

  return {
    damage: buildDamageState(
      prev,
      h,
      diving,
      {
        fireIntensity: prev.fireIntensity,
        smokeIntensity: prev.smokeIntensity,
        leakRatePerS: clamp(prev.leakRatePerS + leakAdd, 0, cfg.maxLeakRatePerS),
        hitCount: prev.hitCount,
        depthChargeHitCount:
          (prev.depthChargeHitCount ?? 0) + (f >= 0.24 || input.hullDamage > 0 ? 1 : 0),
        nearMissCount: prev.nearMissCount ?? 0,
        totalCombatDamage: prev.totalCombatDamage + input.hullDamage,
        lastHitZone: zone,
        lastHitTimeS: input.timeS,
        lastDamagedSubsystem: affected[1] ?? affected[0] ?? prev.lastDamagedSubsystem,
        instrumentFlickerS: Math.max(prev.instrumentFlickerS ?? 0, flickerAdd),
        scars: prev.scars,
      },
      cfg,
    ),
    hullDamage: input.hullDamage,
    floodingAdded,
    stressAdded,
    affectedSubsystems: Object.freeze(affected),
  };
}

/**
 * Directly adjusts a specific subsystem's health (dev sandbox testing & deterministic tests).
 * Positive `damageDelta` reduces health; negative restores it.
 */
export function applyDirectSubsystemDamage(
  prev: SubmarineCombatDamageState | undefined,
  subsystem: SubmarineSubsystemId,
  damageDelta: number,
  timeS: number,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): SubmarineCombatDamageState {
  const base = prev ?? INTACT_SUBMARINE_DAMAGE;
  const h = cloneSubsystemHealth(base, undefined, cfg);
  h[subsystem] = clamp(h[subsystem] - damageDelta, 0, 1);
  const diving =
    subsystem === 'watertightness' ? clamp(base.diving - damageDelta, 0, 1) : base.diving;
  const leakRatePerS =
    subsystem === 'watertightness' && damageDelta > 0
      ? clamp(base.leakRatePerS + cfg.breachLeakRatePerS * damageDelta * 2, 0, cfg.maxLeakRatePerS)
      : base.leakRatePerS;
  return buildDamageState(
    base,
    h,
    diving,
    {
      fireIntensity: base.fireIntensity,
      smokeIntensity: base.smokeIntensity,
      leakRatePerS,
      hitCount: base.hitCount,
      depthChargeHitCount: base.depthChargeHitCount ?? 0,
      nearMissCount: base.nearMissCount ?? 0,
      totalCombatDamage: base.totalCombatDamage,
      lastHitZone: base.lastHitZone,
      lastHitTimeS: timeS,
      lastDamagedSubsystem: damageDelta > 0 ? subsystem : base.lastDamagedSubsystem,
      scars: base.scars,
    },
    cfg,
  );
}

export interface StepSubmarineDamageResult {
  readonly damage: SubmarineCombatDamageState;
  /** Additional hull integrity lost this tick from active topside fire. */
  readonly fireHullDamage: number;
  /** Effective water ingress rate this tick (flooding fraction / s), scaled by external depth pressure. */
  readonly effectiveLeakRatePerS: number;
}

/**
 * Advances ongoing combat damage effects (topside fires extinguish on dive, smoke settles,
 * hydrostatic pressure and degraded watertightness amplify breach leaks).
 */
export function stepSubmarineCombatDamage(
  prev: SubmarineCombatDamageState | undefined,
  depthM: number,
  dtS: number,
  timeS = 0,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): StepSubmarineDamageResult {
  const prevFlicker = prev?.instrumentFlickerS ?? 0;
  if (
    !prev ||
    (prev.fireIntensity <= 0 &&
      prev.smokeIntensity <= 0 &&
      prev.leakRatePerS <= 0 &&
      prevFlicker <= 0)
  ) {
    return {
      damage: prev ?? INTACT_SUBMARINE_DAMAGE,
      fireHullDamage: 0,
      effectiveLeakRatePerS: 0,
    };
  }

  const submerged = depthM > 6.5;
  let fireIntensity = prev.fireIntensity;
  let smokeIntensity = prev.smokeIntensity;
  let fireHullDamage = 0;
  let scars = prev.scars;

  if (submerged) {
    // Diving underwater rapidly quenches topside fires & suppresses surface smoke.
    fireIntensity = Math.max(0, fireIntensity - dtS * 0.9);
    smokeIntensity = Math.max(0, smokeIntensity - dtS * 0.65);
    if (fireIntensity <= 0.01 && prev.scars.some((s) => s.burning)) {
      scars = Object.freeze(
        prev.scars.map((s) => (s.burning ? Object.freeze({ ...s, burning: false }) : s)),
      );
    }
  } else {
    if (fireIntensity > 0) {
      const fireWarmupMet = prev.lastHitTimeS === null || timeS - prev.lastHitTimeS >= 2.0;
      if (fireWarmupMet) {
        fireHullDamage = cfg.fireHullDrainPerS * fireIntensity * dtS;
      }
      fireIntensity = Math.max(0, fireIntensity - cfg.fireDecaySurfacedPerS * dtS);
    }
    const targetSmoke = Math.max(
      fireIntensity * 0.95,
      prev.hitCount > 0 ? Math.min(0.45, (1 - prev.engines) * 0.55) : 0,
    );
    if (smokeIntensity > targetSmoke) {
      smokeIntensity = Math.max(targetSmoke, smokeIntensity - dtS * 0.025);
    } else {
      smokeIntensity = targetSmoke;
    }
  }

  const subs = getSubmarineSubsystems(prev, cfg);
  const leakRatePerS =
    cfg.leakContainmentPerS > 0 && prev.leakRatePerS > 0
      ? Math.max(0, prev.leakRatePerS - cfg.leakContainmentPerS * dtS)
      : prev.leakRatePerS;
  const pressureScale = 1 + Math.max(0, depthM - 4.74) / Math.max(20, cfg.leakPressureDepthM);
  const watertightAmp = 1 + (1 - subs.watertightness.health) * 0.75;
  const effectiveLeakRatePerS = leakRatePerS * pressureScale * watertightAmp;

  const instrumentFlickerS = prevFlicker > 0 ? Math.max(0, prevFlicker - dtS) : 0;

  if (
    fireIntensity === prev.fireIntensity &&
    smokeIntensity === prev.smokeIntensity &&
    leakRatePerS === prev.leakRatePerS &&
    instrumentFlickerS === prevFlicker &&
    scars === prev.scars
  ) {
    return { damage: prev, fireHullDamage, effectiveLeakRatePerS };
  }

  return {
    damage: Object.freeze({
      ...prev,
      fireIntensity,
      smokeIntensity,
      leakRatePerS,
      instrumentFlickerS,
      scars,
    }),
    fireHullDamage,
    effectiveLeakRatePerS,
  };
}

/** Legacy propulsion multiplier (uses min engine health). */
export function submarineEnginePowerScale(
  damage: SubmarineCombatDamageState | undefined,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): number {
  if (!damage || damage.engines >= 0.999) return 1;
  return clamp(
    cfg.minEnginePowerFloor + (1 - cfg.minEnginePowerFloor) * damage.engines,
    cfg.minEnginePowerFloor,
    1,
  );
}

/**
 * Mode-aware propulsion power multiplier in [0, 1]:
 * - Surfaced (`diesel`): driven by `dieselEngines` (0 when `inoperative`).
 * - Submerged (`electric`): driven by `electricMotors`, `batteries` & `electricalSystems`
 *   (0 when `electricMotors` or `batteries` is `inoperative`).
 */
export function submarinePropulsionScale(
  damage: SubmarineCombatDamageState | undefined,
  mode: PropulsionMode,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): number {
  if (!damage) return 1;
  const subs = getSubmarineSubsystems(damage, cfg);
  if (mode === 'diesel') {
    const d = subs.dieselEngines;
    if (d.status === 'inoperative') return 0;
    if (d.health >= 0.999) return 1;
    return clamp(cfg.minEnginePowerFloor + (1 - cfg.minEnginePowerFloor) * d.health, 0, 1);
  }
  const em = subs.electricMotors;
  const bat = subs.batteries;
  const elec = subs.electricalSystems;
  if (em.status === 'inoperative' || bat.status === 'inoperative') return 0;
  const emScale =
    em.health >= 0.999 ? 1 : cfg.minEnginePowerFloor + (1 - cfg.minEnginePowerFloor) * em.health;
  const batScale = bat.health >= 0.999 ? 1 : 0.35 + 0.65 * bat.health;
  const elecScale = elec.status === 'inoperative' ? 0.25 : 0.55 + 0.45 * elec.health;
  return clamp(emScale * batScale * elecScale, 0, 1);
}

/** Steering authority multiplier in [inoperativeSteeringFloor, 1] from rudder & electrical health. */
export function submarineSteeringAuthority(
  damage: SubmarineCombatDamageState | undefined,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): number {
  if (!damage) return 1;
  const subs = getSubmarineSubsystems(damage, cfg);
  const rud = subs.rudders;
  const elec = subs.electricalSystems;
  if (rud.status === 'inoperative') return cfg.inoperativeSteeringFloor;
  if (rud.health >= 0.999 && elec.health >= 0.999) return 1;
  const rudScale = cfg.minSteeringAuthorityFloor + (1 - cfg.minSteeringAuthorityFloor) * rud.health;
  const elecScale = elec.status === 'inoperative' ? 0.65 : 0.8 + 0.2 * elec.health;
  return clamp(rudScale * elecScale, cfg.inoperativeSteeringFloor, 1);
}

/** Ballast flooding/blowing speed factor in [minBallastRateFloor, 1] from diving & watertightness health. */
export function submarineBallastRateScale(
  damage: SubmarineCombatDamageState | undefined,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): number {
  if (!damage) return 1;
  const subs = getSubmarineSubsystems(damage, cfg);
  const combined = Math.min(damage.diving, subs.watertightness.health);
  if (combined >= 0.999) return 1;
  return clamp(
    cfg.minBallastRateFloor + (1 - cfg.minBallastRateFloor) * combined,
    cfg.minBallastRateFloor,
    1,
  );
}

/** Hydroplane control authority multiplier in [0.32, 1] from diving & electrical health. */
export function submarineDivingControlScale(
  damage: SubmarineCombatDamageState | undefined,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): number {
  if (!damage) return 1;
  const subs = getSubmarineSubsystems(damage, cfg);
  const base = clamp(0.45 + 0.55 * damage.diving, 0.45, 1);
  const elec =
    subs.electricalSystems.status === 'inoperative'
      ? 0.72
      : 0.85 + 0.15 * subs.electricalSystems.health;
  return clamp(base * elec, 0.32, 1);
}

/** Bilge pump effectiveness multiplier in [0.2, 1] (degraded by electrical & watertightness faults). */
export function submarineBilgePumpScale(
  damage: SubmarineCombatDamageState | undefined,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): number {
  if (!damage) return 1;
  const subs = getSubmarineSubsystems(damage, cfg);
  const elec =
    subs.electricalSystems.status === 'inoperative'
      ? 0.2
      : 0.35 + 0.65 * subs.electricalSystems.health;
  const wt = 0.5 + 0.5 * subs.watertightness.health;
  return clamp(elec * wt, 0.2, 1);
}

/** True when periscopes can still be raised and used optically. */
export function isPeriscopeOperational(
  damage: SubmarineCombatDamageState | undefined,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): boolean {
  if (!damage) return true;
  return getSubmarineSubsystems(damage, cfg).periscopes.status !== 'inoperative';
}

/** Periscope mast slew rate multiplier in [0, 1]. */
export function submarinePeriscopeRateScale(
  damage: SubmarineCombatDamageState | undefined,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): number {
  if (!damage) return 1;
  const p = getSubmarineSubsystems(damage, cfg).periscopes;
  if (p.status === 'inoperative') return 0;
  return clamp(0.35 + 0.65 * p.health, 0.35, 1);
}

/** True when torpedo tubes are still capable of opening shutters and firing. */
export function areTorpedoTubesOperational(
  damage: SubmarineCombatDamageState | undefined,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): boolean {
  if (!damage) return true;
  return getSubmarineSubsystems(damage, cfg).torpedoTubes.status !== 'inoperative';
}

/** Torpedo shutter & reload speed multiplier in [0, 1]. */
export function submarineTorpedoTubeScale(
  damage: SubmarineCombatDamageState | undefined,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): number {
  if (!damage) return 1;
  const tubes = getSubmarineSubsystems(damage, cfg).torpedoTubes;
  if (tubes.status === 'inoperative') return 0;
  return clamp(0.4 + 0.6 * tubes.health, 0.4, 1);
}

/** Hydrophone listening efficiency in [0, 1] (0 when inoperative). */
export function submarineHydrophoneEfficiency(
  damage: SubmarineCombatDamageState | undefined,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): number {
  if (!damage) return 1;
  const hyd = getSubmarineSubsystems(damage, cfg).hydrophones;
  if (hyd.status === 'inoperative') return 0;
  const elec = getSubmarineSubsystems(damage, cfg).electricalSystems;
  const elecScale = elec.status === 'inoperative' ? 0.3 : 0.65 + 0.35 * elec.health;
  return clamp(hyd.health * elecScale, 0, 1);
}

/**
 * Configurable hydrostatic safety margin scale in [0.55, 1] driven by watertightness damage.
 * Preserves full 150 m–194 m operating limits when intact and shrinks safety margins when damaged.
 */
export function submarinePressureSafetyScale(
  damage: SubmarineCombatDamageState | undefined,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): number {
  if (!damage) return 1;
  const subs = getSubmarineSubsystems(damage, cfg);
  const wtLoss = 1 - subs.watertightness.health;
  if (wtLoss <= 0.001) return 1;
  return clamp(1 - wtLoss * cfg.pressureSafetyMarginImpact, 0.55, 1);
}
