import {
  DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
  type SubmarineCombatDamageConfig,
} from './config.ts';
import { clamp } from './math.ts';
import type { SubmarinePressureState } from './pressure.ts';
import type { Vec2 } from './types.ts';

/**
 * Combat damage and persistent system-fault model for the player's Type VIIC submarine
 * (pure TypeScript, deterministic).
 *
 * Translates direct shell impacts into perceptible, persistent gameplay consequences:
 * - Hull integrity loss (integrated with `SubmarinePressureState`)
 * - Immediate & persistent hull-breach flooding (worsens under diving hydrostatic pressure)
 * - Propulsion (engine) damage -> maximum speed reduction
 * - Steering gear damage -> reduced rudder slew & authority
 * - Diving system damage -> slower ballast flooding/blowing & reduced hydroplane authority
 * - Conning tower / periscope optics damage
 * - Topside fire & persistent dark smoke (extinguished when diving underwater)
 * - Persistent 3D hull/tower scars for visual scorch marks & emitters
 */

export const SUBMARINE_HIT_ZONES = [
  'bow',
  'midships',
  'conningTower',
  'stern',
  'waterline',
] as const;

export type SubmarineHitZone = (typeof SUBMARINE_HIT_ZONES)[number];

/** Persistent 3D impact mark recorded in submarine-local coordinates (+X stbd, +Y up, +Z bow). */
export interface SubmarineHitScar {
  readonly id: number;
  readonly localX: number;
  readonly localY: number;
  readonly localZ: number;
  readonly zone: SubmarineHitZone;
  readonly severity: number;
  readonly burning: boolean;
  readonly timeS: number;
}

/** Persistent combat damage & system fault state attached to `SubmarineState`. */
export interface SubmarineCombatDamageState {
  /** Propulsion machinery health in [0, 1] (degrades max shaft power & speed). */
  readonly engines: number;
  /** Steering gear / rudder health in [0, 1]. */
  readonly steering: number;
  /** Ballast vents & hydroplane actuator health in [0, 1]. */
  readonly diving: number;
  /** Conning tower periscope & optical mast health in [0, 1]. */
  readonly periscope: number;
  /** Active topside fire intensity in [0, 1] (extinguished when submerged). */
  readonly fireIntensity: number;
  /** Persistent damage smoke intensity in [0, 1] while surfaced. */
  readonly smokeIntensity: number;
  /** Ongoing hull-breach water ingress rate, flooding fraction / s. */
  readonly leakRatePerS: number;
  /** Total direct enemy shell hits suffered during this patrol. */
  readonly hitCount: number;
  /** Cumulative hull integrity removed by enemy gunfire. */
  readonly totalCombatDamage: number;
  readonly lastHitZone: SubmarineHitZone | null;
  readonly lastHitTimeS: number | null;
  /** Persistent 3D hull/tower impact locations for rendering decals, smoke and fires. */
  readonly scars: readonly SubmarineHitScar[];
}

export const INTACT_SUBMARINE_DAMAGE: SubmarineCombatDamageState = Object.freeze({
  engines: 1,
  steering: 1,
  diving: 1,
  periscope: 1,
  fireIntensity: 0,
  smokeIntensity: 0,
  leakRatePerS: 0,
  hitCount: 0,
  totalCombatDamage: 0,
  lastHitZone: null,
  lastHitTimeS: null,
  scars: Object.freeze([]),
});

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
  /** Optional override (e.g. exact debug midships hit) to apply exact `baseHullDamage`. */
  readonly exactBaseDamage?: boolean;
}

export interface SubmarineShellHitOutcome {
  readonly damage: SubmarineCombatDamageState;
  readonly zone: SubmarineHitZone;
  readonly hullDamage: number;
  readonly floodingAdded: number;
  readonly stressAdded: number;
  readonly fireIgnited: boolean;
  readonly faultKind: 'none' | 'engines' | 'steering' | 'diving' | 'periscope';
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

/** Resolves one direct shell hit on the submarine into hull, flooding, fire & system faults. */
export function applySubmarineShellHit(
  input: SubmarineShellHitInput,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): SubmarineShellHitOutcome {
  const prev = input.damage ?? INTACT_SUBMARINE_DAMAGE;
  const pwr = clamp(input.shellPower, 0.25, 2.0);
  const zone = classifySubmarineHitZone(input.localX, input.localY, input.localZ);
  const hullDamage = input.exactBaseDamage
    ? input.baseHullDamage
    : input.baseHullDamage * pwr * zoneDamageMultiplier(zone);

  let engines = prev.engines;
  let steering = prev.steering;
  let diving = prev.diving;
  let periscope = prev.periscope;
  let floodingAdded = 0;
  let leakAdd = 0;
  let fireAdd = 0;
  let faultKind: SubmarineShellHitOutcome['faultKind'] = 'none';

  switch (zone) {
    case 'waterline':
      floodingAdded = cfg.baseFloodingJump * cfg.waterlineFloodingMult * pwr;
      leakAdd = cfg.breachLeakRatePerS * cfg.waterlineLeakMult * pwr;
      diving = clamp(diving - cfg.divingHitPenalty * 0.85 * pwr, 0, 1);
      engines = clamp(engines - cfg.engineHitPenalty * 0.45 * pwr, 0, 1);
      fireAdd = cfg.fireAddPerHit * 0.45 * pwr;
      faultKind = 'diving';
      break;
    case 'midships':
      floodingAdded = cfg.baseFloodingJump * pwr;
      leakAdd = cfg.breachLeakRatePerS * pwr;
      engines = clamp(engines - cfg.engineHitPenalty * 0.75 * pwr, 0, 1);
      diving = clamp(diving - cfg.divingHitPenalty * 0.7 * pwr, 0, 1);
      fireAdd = cfg.fireAddPerHit * pwr;
      faultKind = engines <= diving ? 'engines' : 'diving';
      break;
    case 'stern':
      floodingAdded = cfg.baseFloodingJump * 0.85 * pwr;
      leakAdd = cfg.breachLeakRatePerS * 0.85 * pwr;
      engines = clamp(engines - cfg.engineHitPenalty * 1.15 * pwr, 0, 1);
      steering = clamp(steering - cfg.steeringHitPenalty * pwr, 0, 1);
      fireAdd = cfg.fireAddPerHit * 0.85 * pwr;
      faultKind = prev.hitCount % 2 === 0 ? 'engines' : 'steering';
      break;
    case 'bow':
      floodingAdded = cfg.baseFloodingJump * 0.9 * pwr;
      leakAdd = cfg.breachLeakRatePerS * 0.9 * pwr;
      diving = clamp(diving - cfg.divingHitPenalty * 1.1 * pwr, 0, 1);
      fireAdd = cfg.fireAddPerHit * 0.7 * pwr;
      faultKind = 'diving';
      break;
    case 'conningTower':
      floodingAdded = cfg.baseFloodingJump * 0.3 * pwr;
      leakAdd =
        (input.pressure?.hullIntegrity ?? 1) < 0.65 ? cfg.breachLeakRatePerS * 0.4 * pwr : 0;
      periscope = clamp(periscope - cfg.periscopeHitPenalty * pwr, 0, 1);
      diving = clamp(diving - cfg.divingHitPenalty * 0.45 * pwr, 0, 1);
      fireAdd = cfg.fireAddPerHit * 1.15 * pwr;
      faultKind = 'periscope';
      break;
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
    severity: clamp(0.55 + 0.35 * pwr, 0.4, 1),
    burning: fireIntensity >= 0.22 && zone !== 'waterline',
    timeS: input.timeS,
  });

  const nextScars =
    prev.scars.length >= cfg.maxScars
      ? [...prev.scars.slice(prev.scars.length - cfg.maxScars + 1), scar]
      : [...prev.scars, scar];

  return {
    damage: Object.freeze({
      engines,
      steering,
      diving,
      periscope,
      fireIntensity,
      smokeIntensity,
      leakRatePerS,
      hitCount,
      totalCombatDamage: prev.totalCombatDamage + hullDamage,
      lastHitZone: zone,
      lastHitTimeS: input.timeS,
      scars: Object.freeze(nextScars),
    }),
    zone,
    hullDamage,
    floodingAdded,
    stressAdded: cfg.hitStressSpike * pwr,
    fireIgnited,
    faultKind,
  };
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
 * hydrostatic pressure amplifies breach leaks, crew slowly contains minor leaks).
 */
export function stepSubmarineCombatDamage(
  prev: SubmarineCombatDamageState | undefined,
  depthM: number,
  dtS: number,
  timeS = 0,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): StepSubmarineDamageResult {
  if (!prev || (prev.fireIntensity <= 0 && prev.smokeIntensity <= 0 && prev.leakRatePerS <= 0)) {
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

  // Hull-breach leaks persist until repaired; hydrostatic pressure amplifies water ingress when diving.
  const leakRatePerS =
    cfg.leakContainmentPerS > 0 && prev.leakRatePerS > 0
      ? Math.max(0, prev.leakRatePerS - cfg.leakContainmentPerS * dtS)
      : prev.leakRatePerS;
  const pressureScale = 1 + Math.max(0, depthM - 4.74) / Math.max(20, cfg.leakPressureDepthM);
  const effectiveLeakRatePerS = leakRatePerS * pressureScale;

  if (
    fireIntensity === prev.fireIntensity &&
    smokeIntensity === prev.smokeIntensity &&
    leakRatePerS === prev.leakRatePerS &&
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
      scars,
    }),
    fireHullDamage,
    effectiveLeakRatePerS,
  };
}

/** Propulsion power multiplier in [minEnginePowerFloor, 1] from engine health. */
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

/** Steering authority multiplier in [minSteeringAuthorityFloor, 1] from steering gear health. */
export function submarineSteeringAuthority(
  damage: SubmarineCombatDamageState | undefined,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): number {
  if (!damage || damage.steering >= 0.999) return 1;
  return clamp(
    cfg.minSteeringAuthorityFloor + (1 - cfg.minSteeringAuthorityFloor) * damage.steering,
    cfg.minSteeringAuthorityFloor,
    1,
  );
}

/** Ballast flooding/blowing speed factor in [minBallastRateFloor, 1] from diving system health. */
export function submarineBallastRateScale(
  damage: SubmarineCombatDamageState | undefined,
  cfg: SubmarineCombatDamageConfig = DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
): number {
  if (!damage || damage.diving >= 0.999) return 1;
  return clamp(
    cfg.minBallastRateFloor + (1 - cfg.minBallastRateFloor) * damage.diving,
    cfg.minBallastRateFloor,
    1,
  );
}

/** Hydroplane control authority multiplier in [0.45, 1] from diving system health. */
export function submarineDivingControlScale(
  damage: SubmarineCombatDamageState | undefined,
): number {
  if (!damage || damage.diving >= 0.999) return 1;
  return clamp(0.45 + 0.55 * damage.diving, 0.45, 1);
}
