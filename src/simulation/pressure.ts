import { clamp } from './math.ts';
import type { Vec2 } from './types.ts';

/**
 * Hydrostatic pressure, variable hull resistance, progressive structural damage and
 * catastrophic implosion model (pure TypeScript, deterministic).
 *
 * Physical pressure calculations (`PressurePhysicsConfig`) are strictly separated from
 * gameplay depth thresholds and damage balancing (`PressureHullConfig`).
 */

export type SubmarineClassId = 'typeVIIC';

export type StructuralStressLevel = 'none' | 'warning' | 'dangerous' | 'critical' | 'imploded';

export type SubmarineLossCause =
  'pressureHullFailure' | 'seabedImpact' | 'gunfire' | 'depthCharge' | 'collision';

/** Physical constants for hydrostatic pressure calculations (SI units). */
export interface PressurePhysicsConfig {
  /** Mean atmospheric pressure at sea level, Pa (~101,325 Pa = 1 atm). */
  readonly atmosphericPressurePa: number;
  /** Mean seawater density (North Atlantic), kg/m^3. */
  readonly waterDensityKgM3: number;
  /** Standard gravitational acceleration, m/s^2. */
  readonly gravityMps2: number;
  /** Nominal internal pressure inside the intact pressure hull, Pa. */
  readonly internalHullPressurePa: number;
}

export const DEFAULT_PRESSURE_PHYSICS: PressurePhysicsConfig = Object.freeze({
  atmosphericPressurePa: 101_325,
  waterDensityKgM3: 1025,
  gravityMps2: 9.80665,
  internalHullPressurePa: 101_325,
});

/**
 * Provisional gameplay depth thresholds and structural damage parameters for the Type VIIC.
 * Configurable per submarine class; never hard-coded elsewhere.
 */
export interface PressureHullConfig {
  readonly submarineClass: SubmarineClassId;
  /** Normal operating depth ceiling (0–150 m): zero pressure damage for an intact hull. */
  readonly normalOperatingDepthM: number;
  /** Structural stress and warning onset depth, m. */
  readonly warningDepthM: number;
  /** Dangerous overdepth onset, m. */
  readonly dangerDepthM: number;
  /** Critical structural failure onset, m. */
  readonly criticalDepthM: number;
  /** Extreme collapse risk threshold, m. */
  readonly extremeCollapseDepthM: number;
  /** Baseline nominal collapse depth for an intact hull before vessel tolerance & fatigue, m. */
  readonly nominalCollapseDepthM: number;
  /** Persistent per-vessel seeded manufacturing tolerance (+/- fraction of collapse resistance). */
  readonly manufacturingToleranceFraction: number;
  /** Exponent mapping hull integrity [0..1] to remaining collapse depth tolerance. */
  readonly integrityResistanceExponent: number;
  /** Maximum collapse-depth reduction from sustained overdepth fatigue (fraction). */
  readonly maxFatiguePenaltyFraction: number;
  /** Base nonlinear hull damage rate at full overload (loadRatio = 1), integrity fraction / s. */
  readonly overloadDamageRatePerS: number;
  /** Nonlinearity exponent for excess pressure damage (higher = steeper rise at extreme depth). */
  readonly damageExponent: number;
  /** Rate at which sustained overdepth fatigue builds at loadRatio = 1, 1/s. */
  readonly fatigueBuildRatePerS: number;
  /** Rate at which temporary structural stress rises under overdepth, 1/s. */
  readonly stressRiseRatePerS: number;
  /** Rate at which temporary structural stress decays once returned to safe depth, 1/s. */
  readonly stressDecayRatePerS: number;
  /** Water ingress rate in dangerous / critical pressure states, fraction / s. */
  readonly floodingRatePerS: number;
  /** Bilge pump recovery rate once returned to safe depth, fraction / s. */
  readonly bilgePumpRatePerS: number;
  /** Additional negative buoyancy acceleration at full flooding, m/s^2. */
  readonly floodingSinkAccelMps2: number;
  /** Downward negative buoyancy acceleration of an imploded wreck, m/s^2. */
  readonly implodedSinkAccelMps2: number;
}

export const DEFAULT_PRESSURE_HULL_CONFIG: PressureHullConfig = Object.freeze({
  submarineClass: 'typeVIIC',
  normalOperatingDepthM: 150,
  warningDepthM: 150,
  dangerDepthM: 168,
  criticalDepthM: 184,
  extremeCollapseDepthM: 192,
  nominalCollapseDepthM: 194,
  manufacturingToleranceFraction: 0.03,
  integrityResistanceExponent: 0.72,
  maxFatiguePenaltyFraction: 0.14,
  overloadDamageRatePerS: 0.011,
  damageExponent: 2.2,
  fatigueBuildRatePerS: 0.006,
  stressRiseRatePerS: 0.45,
  stressDecayRatePerS: 0.16,
  floodingRatePerS: 0.022,
  bilgePumpRatePerS: 0.015,
  floodingSinkAccelMps2: 0.16,
  implodedSinkAccelMps2: 0.42,
});

/** Single-trigger catastrophic loss event recorded on `SubmarinePressureState`. */
export interface ImplosionEvent {
  readonly timeS: number;
  readonly depthM: number;
  readonly positionM: Vec2;
  readonly pressureDifferentialPa: number;
  readonly cause: SubmarineLossCause;
}

/** Authoritative pressure-hull state exposed on `SubmarineState`. */
export interface SubmarinePressureState {
  readonly submarineClass: SubmarineClassId;
  /** Current absolute external hydrostatic pressure at keel depth, Pa. */
  readonly externalPressurePa: number;
  /** Current pressure differential across the pressure hull (P_ext - P_int), Pa. */
  readonly pressureDifferentialPa: number;
  /** Permanent structural hull integrity in [0, 1] (1 = intact, 0 = collapsed). Never auto-heals. */
  readonly hullIntegrity: number;
  /** Temporary structural stress in [0, 1] (drives creaks, vibration and gauges; decays when safe). */
  readonly structuralStress: number;
  /** Accumulated fatigue from sustained overdepth exposure in [0, 1]. */
  readonly overdepthFatigue: number;
  /** Total seconds spent under excessive hydrostatic pressure during this patrol. */
  readonly overdepthExposureS: number;
  /** Water ingress / flooding level in [0, 1] (adds negative buoyancy & degrades control). */
  readonly flooding: number;
  /** Remaining diving/hydroplane control authority in [0, 1] (degrades under critical stress/flooding). */
  readonly controlAuthority: number;
  /**
   * Persistent seeded per-vessel manufacturing resistance modifier (e.g. 0.94..1.06).
   * Internal to structural resistance; never displayed directly to the player.
   */
  readonly vesselResistanceModifier: number;
  /** Current discrete structural stress state for audiovisual feedback and HUD indicators. */
  readonly stressLevel: StructuralStressLevel;
  /** True once catastrophic pressure-hull failure has occurred (latched forever in this run). */
  readonly imploded: boolean;
  /** Non-null after catastrophic failure; created exactly once. */
  readonly implosion: ImplosionEvent | null;
}

/** Absolute hydrostatic pressure: P = P_atm + rho * g * depth. */
export function computeExternalPressurePa(
  depthM: number,
  physics: PressurePhysicsConfig = DEFAULT_PRESSURE_PHYSICS,
): number {
  return (
    physics.atmosphericPressurePa +
    physics.waterDensityKgM3 * physics.gravityMps2 * Math.max(0, depthM)
  );
}

/** Structural load across the pressure hull: deltaP = max(0, P_ext - P_int). */
export function computePressureDifferentialPa(
  depthM: number,
  physics: PressurePhysicsConfig = DEFAULT_PRESSURE_PHYSICS,
): number {
  return Math.max(0, computeExternalPressurePa(depthM, physics) - physics.internalHullPressurePa);
}

/** Converts a depth threshold (m) to its corresponding pressure differential (Pa). */
export function depthToPressureDifferentialPa(
  depthM: number,
  physics: PressurePhysicsConfig = DEFAULT_PRESSURE_PHYSICS,
): number {
  return computePressureDifferentialPa(depthM, physics);
}

/** Deterministic per-vessel resistance modifier in [1 - tol, 1 + tol] from an integer seed. */
export function computeVesselResistanceModifier(
  vesselSeed: number,
  cfg: PressureHullConfig = DEFAULT_PRESSURE_HULL_CONFIG,
): number {
  // SplitMix32-style deterministic hash -> [0, 1).
  let h = (Math.imul(vesselSeed | 0, 0x9e3779b1) ^ 0x85ebca6b) | 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  const u = (h >>> 0) / 4294967296;
  // Triangle-shaped distribution centred on 1.0 so extreme outliers are rarer than typical hulls.
  const centered = (u * 2 - 1) * (0.5 + 0.5 * Math.abs(u * 2 - 1));
  return 1 + centered * cfg.manufacturingToleranceFraction;
}

/**
 * Effective structural collapse depth (m) for the vessel's current hull integrity,
 * accumulated overdepth fatigue, and persistent manufacturing modifier.
 * Kept internal to simulation physics (never shown to the player).
 */
export function effectiveCollapseDepthM(
  hullIntegrity: number,
  overdepthFatigue: number,
  vesselResistanceModifier: number,
  cfg: PressureHullConfig = DEFAULT_PRESSURE_HULL_CONFIG,
): number {
  const integrityFactor = Math.pow(clamp(hullIntegrity, 0.04, 1), cfg.integrityResistanceExponent);
  const fatigueFactor = 1 - clamp(overdepthFatigue, 0, 1) * cfg.maxFatiguePenaltyFraction;
  return Math.max(
    18,
    cfg.nominalCollapseDepthM * vesselResistanceModifier * integrityFactor * fatigueFactor,
  );
}

/**
 * Effective safe operating depth (m) below which hydrostatic pressure causes no structural
 * damage. Intact vessels always have at least `normalOperatingDepthM` (150 m) safe range;
 * previously damaged vessels lose operating depth margin proportionally.
 */
export function effectiveSafeDepthM(
  hullIntegrity: number,
  overdepthFatigue: number,
  vesselResistanceModifier: number,
  cfg: PressureHullConfig = DEFAULT_PRESSURE_HULL_CONFIG,
): number {
  const integrityFactor = Math.pow(clamp(hullIntegrity, 0.04, 1), cfg.integrityResistanceExponent);
  const fatigueFactor = 1 - clamp(overdepthFatigue, 0, 1) * cfg.maxFatiguePenaltyFraction * 0.65;
  const collapseM = effectiveCollapseDepthM(
    hullIntegrity,
    overdepthFatigue,
    vesselResistanceModifier,
    cfg,
  );
  const rawSafe = cfg.normalOperatingDepthM * (0.3 + 0.7 * integrityFactor) * fatigueFactor;
  // Intact hull is guaranteed safe up to `normalOperatingDepthM` (no arbitrary deaths in normal range).
  const safe =
    hullIntegrity >= 0.999 && overdepthFatigue <= 0.001
      ? cfg.normalOperatingDepthM
      : Math.min(cfg.normalOperatingDepthM, rawSafe);
  return Math.min(safe, collapseM * 0.82);
}

export interface CreatePressureStateOptions {
  readonly depthM: number;
  readonly vesselSeed?: number;
  readonly initialHullIntegrity?: number;
  readonly physics?: PressurePhysicsConfig;
  readonly hull?: PressureHullConfig;
}

export function createPressureState(options: CreatePressureStateOptions): SubmarinePressureState {
  const physics = options.physics ?? DEFAULT_PRESSURE_PHYSICS;
  const hull = options.hull ?? DEFAULT_PRESSURE_HULL_CONFIG;
  const vesselSeed = options.vesselSeed ?? 96;
  const hullIntegrity = clamp(options.initialHullIntegrity ?? 1, 0.05, 1);
  const mod = computeVesselResistanceModifier(vesselSeed, hull);
  const extPa = computeExternalPressurePa(options.depthM, physics);
  const diffPa = computePressureDifferentialPa(options.depthM, physics);
  return {
    submarineClass: hull.submarineClass,
    externalPressurePa: extPa,
    pressureDifferentialPa: diffPa,
    hullIntegrity,
    structuralStress: 0,
    overdepthFatigue: 0,
    overdepthExposureS: 0,
    flooding: 0,
    controlAuthority: 1,
    vesselResistanceModifier: mod,
    stressLevel: 'none',
    imploded: false,
    implosion: null,
  };
}

export function sanitizePressureState(
  state: SubmarinePressureState | undefined,
  depthM: number,
  vesselSeed: number,
  physics: PressurePhysicsConfig = DEFAULT_PRESSURE_PHYSICS,
  hull: PressureHullConfig = DEFAULT_PRESSURE_HULL_CONFIG,
): SubmarinePressureState {
  if (!state) return createPressureState({ depthM, vesselSeed, physics, hull });
  const extPa = computeExternalPressurePa(depthM, physics);
  const diffPa = computePressureDifferentialPa(depthM, physics);
  const mod =
    Number.isFinite(state.vesselResistanceModifier) && state.vesselResistanceModifier > 0.5
      ? state.vesselResistanceModifier
      : computeVesselResistanceModifier(vesselSeed, hull);
  const imploded = Boolean(state.imploded);
  return {
    submarineClass: state.submarineClass ?? hull.submarineClass,
    externalPressurePa: extPa,
    pressureDifferentialPa: diffPa,
    hullIntegrity: imploded
      ? 0
      : clamp(Number.isFinite(state.hullIntegrity) ? state.hullIntegrity : 1, 0, 1),
    structuralStress: imploded
      ? 1
      : clamp(Number.isFinite(state.structuralStress) ? state.structuralStress : 0, 0, 1),
    overdepthFatigue: clamp(
      Number.isFinite(state.overdepthFatigue) ? state.overdepthFatigue : 0,
      0,
      1,
    ),
    overdepthExposureS: Math.max(
      0,
      Number.isFinite(state.overdepthExposureS) ? state.overdepthExposureS : 0,
    ),
    flooding: imploded ? 1 : clamp(Number.isFinite(state.flooding) ? state.flooding : 0, 0, 1),
    controlAuthority: imploded
      ? 0
      : clamp(Number.isFinite(state.controlAuthority) ? state.controlAuthority : 1, 0, 1),
    vesselResistanceModifier: mod,
    stressLevel: imploded ? 'imploded' : state.stressLevel,
    imploded,
    implosion: imploded ? state.implosion : null,
  };
}

export interface StepPressureInput {
  readonly pressure: SubmarinePressureState;
  readonly depthM: number;
  readonly positionM: Vec2;
  readonly timeS: number;
  /** External structural damage incurred on this tick (e.g. seabed collision impact), [0, 1]. */
  readonly externalHullDamage: number;
  /** Ongoing hull-breach water ingress rate from combat damage, flooding fraction / s. */
  readonly externalFloodRatePerS?: number;
  /** Optional safety-margin multiplier in (0, 1] from watertightness/structural subsystem damage. */
  readonly safetyMarginScale?: number;
  /** Optional bilge pump effectiveness multiplier in (0, 1] from electrical/watertightness damage. */
  readonly bilgePumpScale?: number;
  /** Cause recorded if external damage or combat flooding sinks the submarine this tick. */
  readonly externalDamageCause?: SubmarineLossCause;
  readonly dtS: number;
}

/**
 * Advances hydrostatic pressure loading, nonlinear progressive structural damage, temporary
 * stress relaxation, flooding and single-trigger implosion by `dtS`.
 * Pure and frame-rate independent (analytical exponential decay + dtS-scaled integration).
 */
export function stepPressure(
  input: StepPressureInput,
  physics: PressurePhysicsConfig = DEFAULT_PRESSURE_PHYSICS,
  cfg: PressureHullConfig = DEFAULT_PRESSURE_HULL_CONFIG,
): SubmarinePressureState {
  const { pressure: prev, depthM, positionM, timeS, externalHullDamage, dtS } = input;
  const externalPressurePa = computeExternalPressurePa(depthM, physics);
  const pressureDifferentialPa = computePressureDifferentialPa(depthM, physics);

  // Once imploded, never re-trigger; keep updating ambient pressure readings as the wreck sinks.
  if (prev.imploded) {
    return {
      ...prev,
      externalPressurePa,
      pressureDifferentialPa,
      hullIntegrity: 0,
      structuralStress: 1,
      flooding: 1,
      controlAuthority: 0,
      stressLevel: 'imploded',
    };
  }

  // Apply any external mechanical hull damage (e.g. violent seabed impact or active fire) before pressure check.
  let hullIntegrity = clamp(prev.hullIntegrity - Math.max(0, externalHullDamage), 0, 1);
  if (hullIntegrity <= 0) {
    return createImplodedState(
      prev,
      externalPressurePa,
      pressureDifferentialPa,
      timeS,
      depthM,
      positionM,
      input.externalDamageCause ?? 'seabedImpact',
    );
  }

  const marginScale = clamp(input.safetyMarginScale ?? 1, 0.55, 1);
  const safeDepth =
    effectiveSafeDepthM(hullIntegrity, prev.overdepthFatigue, prev.vesselResistanceModifier, cfg) *
    marginScale;
  const collapseDepth =
    effectiveCollapseDepthM(
      hullIntegrity,
      prev.overdepthFatigue,
      prev.vesselResistanceModifier,
      cfg,
    ) *
    (0.5 + 0.5 * marginScale);

  const safeDiffPa = depthToPressureDifferentialPa(safeDepth, physics);
  const collapseDiffPa = depthToPressureDifferentialPa(collapseDepth, physics);
  const spanPa = Math.max(1000, collapseDiffPa - safeDiffPa);

  // Normalized overload ratio based strictly on pressure differential across the pressure hull:
  // 0 at/above safe operating depth, 1 at effective collapse pressure.
  const rawLoadRatio = (pressureDifferentialPa - safeDiffPa) / spanPa;
  const overloadRatio = Math.max(0, rawLoadRatio);

  let overdepthFatigue = prev.overdepthFatigue;
  let overdepthExposureS = prev.overdepthExposureS;
  let structuralStress = prev.structuralStress;
  let flooding = prev.flooding;

  if (overloadRatio > 0) {
    overdepthExposureS += dtS;
    // Fatigue builds nonlinearly with pressure load, making sustained excursions progressively riskier.
    const fatigueDelta =
      cfg.fatigueBuildRatePerS * Math.pow(Math.min(1.5, overloadRatio), 1.65) * dtS;
    overdepthFatigue = clamp(overdepthFatigue + fatigueDelta, 0, 1);

    // Nonlinear progressive hull damage: brief dips into 180-200 m are survivable when intact,
    // while deeper or sustained exposure accelerates rapidly.
    const exposureBoost = 1 + Math.min(1.2, overdepthFatigue * 1.4);
    const damageDelta =
      cfg.overloadDamageRatePerS *
      Math.pow(overloadRatio, cfg.damageExponent) *
      exposureBoost *
      dtS;
    hullIntegrity = clamp(hullIntegrity - damageDelta, 0, 1);

    // Temporary structural stress climbs toward current load severity (analytic exponential approach).
    const targetStress = clamp(0.18 + overloadRatio * 0.88, 0, 1);
    const riseRate = cfg.stressRiseRatePerS * (0.75 + overloadRatio * 1.8);
    const blend = 1 - Math.exp(-riseRate * dtS);
    structuralStress = clamp(structuralStress + (targetStress - structuralStress) * blend, 0, 1);

    // Water ingress begins once structural load enters the dangerous/critical regime.
    if (overloadRatio >= 0.36) {
      const ingressFactor = clamp((overloadRatio - 0.36) / 0.64, 0, 1.5);
      const damageBoost = 1 + (1 - hullIntegrity) * 1.5;
      flooding = clamp(
        flooding + cfg.floodingRatePerS * ingressFactor * ingressFactor * damageBoost * dtS,
        0,
        1,
      );
    }
  } else {
    // Back in safe depth: excessive pressure damage stops immediately; permanent hull damage
    // remains, while temporary structural stress gradually decays and bilge pumps reduce flooding.
    structuralStress = structuralStress * Math.exp(-cfg.stressDecayRatePerS * dtS);
    if (structuralStress < 0.002) structuralStress = 0;
    if (flooding > 0) {
      const pumpScale = clamp(input.bilgePumpScale ?? 1, 0.2, 1);
      flooding = Math.max(0, flooding - cfg.bilgePumpRatePerS * pumpScale * dtS);
    }
  }

  // Ongoing combat hull-breach water ingress competes against bilge pumps (worse under pressure).
  const extFloodRate = Math.max(0, input.externalFloodRatePerS ?? 0);
  if (extFloodRate > 0) {
    flooding = clamp(flooding + extFloodRate * dtS, 0, 1);
    // Uncontrolled flooding to 100% from combat breaches sinks the boat.
    if (flooding >= 0.995 && hullIntegrity < 0.85) {
      return createImplodedState(
        {
          ...prev,
          overdepthFatigue,
          overdepthExposureS,
        },
        externalPressurePa,
        pressureDifferentialPa,
        timeS,
        depthM,
        positionM,
        input.externalDamageCause ?? 'gunfire',
      );
    }
  }

  // Check catastrophic pressure-hull collapse (triggered at most once).
  if (hullIntegrity <= 0 || pressureDifferentialPa >= collapseDiffPa) {
    return createImplodedState(
      {
        ...prev,
        overdepthFatigue,
        overdepthExposureS,
      },
      externalPressurePa,
      pressureDifferentialPa,
      timeS,
      depthM,
      positionM,
      'pressureHullFailure',
    );
  }

  // Classify stress level for escalating warnings & feedback.
  let stressLevel: StructuralStressLevel = 'none';
  if (
    overloadRatio >= 0.65 ||
    structuralStress >= 0.72 ||
    (overloadRatio > 0 && depthM >= cfg.criticalDepthM)
  ) {
    stressLevel = 'critical';
  } else if (
    overloadRatio >= 0.34 ||
    structuralStress >= 0.42 ||
    (overloadRatio > 0 && depthM >= cfg.dangerDepthM)
  ) {
    stressLevel = 'dangerous';
  } else if (overloadRatio > 0.015 || structuralStress >= 0.12) {
    stressLevel = 'warning';
  }

  // Diving/hydroplane authority degrades under heavy flooding or critical structural distortion.
  const criticalPenalty =
    stressLevel === 'critical' ? 0.24 : stressLevel === 'dangerous' ? 0.08 : 0;
  const hullLossPenalty = hullIntegrity < 0.35 ? (0.35 - hullIntegrity) * 0.65 : 0;
  const controlAuthority = clamp(1 - flooding * 0.48 - criticalPenalty - hullLossPenalty, 0.16, 1);

  return {
    submarineClass: prev.submarineClass,
    externalPressurePa,
    pressureDifferentialPa,
    hullIntegrity,
    structuralStress,
    overdepthFatigue,
    overdepthExposureS,
    flooding,
    controlAuthority,
    vesselResistanceModifier: prev.vesselResistanceModifier,
    stressLevel,
    imploded: false,
    implosion: null,
  };
}

/**
 * Applies discrete external structural damage (e.g. a shell hit) outside the per-tick pressure
 * step. Integrity never heals; reaching zero latches the loss with `cause`. Lower integrity also
 * lowers the effective safe and collapse depths in later `stepPressure` calls.
 */
export function applyExternalHullDamage(
  prev: SubmarinePressureState,
  damage: number,
  cause: SubmarineLossCause,
  timeS: number,
  depthM: number,
  positionM: Vec2,
  extra?: { readonly floodingAdded?: number; readonly stressAdded?: number },
): SubmarinePressureState {
  const floodAdd = Math.max(0, extra?.floodingAdded ?? 0);
  const stressAdd = Math.max(0, extra?.stressAdded ?? 0);
  if (prev.imploded || (!(damage > 0) && floodAdd <= 0 && stressAdd <= 0)) return prev;
  const hullIntegrity = clamp(prev.hullIntegrity - Math.max(0, damage), 0, 1);
  const flooding = clamp(prev.flooding + floodAdd, 0, 1);
  const structuralStress = clamp(prev.structuralStress + stressAdd, 0, 1);
  if (hullIntegrity <= 0 || (flooding >= 0.995 && (extra?.floodingAdded ?? 0) > 0)) {
    return createImplodedState(
      prev,
      prev.externalPressurePa,
      prev.pressureDifferentialPa,
      timeS,
      depthM,
      positionM,
      cause,
    );
  }
  let stressLevel = prev.stressLevel;
  if (hullIntegrity <= 0.3 || flooding >= 0.65 || structuralStress >= 0.72) {
    stressLevel = 'critical';
  } else if (
    (hullIntegrity <= 0.55 || flooding >= 0.35 || structuralStress >= 0.42) &&
    stressLevel !== 'critical'
  ) {
    stressLevel = 'dangerous';
  } else if (
    (hullIntegrity < 0.85 || flooding > 0.08 || structuralStress >= 0.14) &&
    stressLevel === 'none'
  ) {
    stressLevel = 'warning';
  }
  const criticalPenalty =
    stressLevel === 'critical' ? 0.24 : stressLevel === 'dangerous' ? 0.08 : 0;
  const hullLossPenalty = hullIntegrity < 0.35 ? (0.35 - hullIntegrity) * 0.65 : 0;
  const controlAuthority = clamp(1 - flooding * 0.48 - criticalPenalty - hullLossPenalty, 0.16, 1);
  return {
    ...prev,
    hullIntegrity,
    flooding,
    structuralStress,
    stressLevel,
    controlAuthority,
  };
}

function createImplodedState(
  prev: SubmarinePressureState,
  externalPressurePa: number,
  pressureDifferentialPa: number,
  timeS: number,
  depthM: number,
  positionM: Vec2,
  cause: SubmarineLossCause,
): SubmarinePressureState {
  return {
    submarineClass: prev.submarineClass,
    externalPressurePa,
    pressureDifferentialPa,
    hullIntegrity: 0,
    structuralStress: 1,
    overdepthFatigue: prev.overdepthFatigue,
    overdepthExposureS: prev.overdepthExposureS,
    flooding: 1,
    controlAuthority: 0,
    vesselResistanceModifier: prev.vesselResistanceModifier,
    stressLevel: 'imploded',
    imploded: true,
    implosion: {
      timeS,
      depthM,
      positionM: { x: positionM.x, z: positionM.z },
      pressureDifferentialPa,
      cause,
    },
  };
}
