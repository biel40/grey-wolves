import { TYPE_VIIC } from './typeVIIC.ts';
import type { ShipClass } from './types.ts';

/**
 * Physical collision data per naval class and the tuning shared by every hull contact.
 * Balance values are provisional; geometry follows the 3D models (same frame: origin at the
 * design waterline amidships, +X starboard, +Y up, +Z bow, metres).
 */

/** Hull region struck by a contact. */
export type CollisionZone = 'bow' | 'midships' | 'stern' | 'keel' | 'tower' | 'superstructure';

/** One cross-section of a hull: deck edge, widest point and keel (half-beams, m). */
export interface HullStation {
  readonly z: number;
  readonly topM: number;
  readonly deckHalfM: number;
  readonly waistM: number;
  readonly waistHalfM: number;
  readonly keelM: number;
  readonly keelHalfM: number;
}

/** A block above the hull (conning tower, bridge) between two cross-sections. */
export interface HullBlock {
  readonly zone: CollisionZone;
  readonly aft: HullStation;
  readonly fore: HullStation;
}

export interface CollisionProfile {
  readonly id: string;
  /** Hull cross-sections from stern to bow; each consecutive pair is one convex volume. */
  readonly stations: readonly HullStation[];
  /** Ends of the midships body: contacts beyond them strike the stern or the bow. */
  readonly sternZ: number;
  readonly bowZ: number;
  readonly blocks: readonly HullBlock[];
  readonly displacementT: number;
  /** Mass including entrained water along each body axis, as a multiple of displacement. */
  readonly surgeMassFactor: number;
  readonly swayMassFactor: number;
  readonly heaveMassFactor: number;
  /** Yaw and pitch radius of gyration (entrained water included), m. */
  readonly yawGyradiusM: number;
  /** Roll radius of gyration, m. */
  readonly rollGyradiusM: number;
  /** Natural roll and pitch frequencies of the recovery after a blow, rad/s. */
  readonly rollRadPerS: number;
  readonly pitchRadPerS: number;
  /** Energy the structure absorbs before the damage is critical, MJ. */
  readonly toughnessMJ: number;
  /** Relative resistance per region (1 = midships plating). */
  readonly zoneStrength: Readonly<Record<CollisionZone, number>>;
}

const station = (
  z: number,
  topM: number,
  deckHalfM: number,
  waistM: number,
  waistHalfM: number,
  keelM: number,
  keelHalfM: number,
): HullStation => Object.freeze({ z, topM, deckHalfM, waistM, waistHalfM, keelM, keelHalfM });

const block = (zone: CollisionZone, aft: HullStation, fore: HullStation): HullBlock =>
  Object.freeze({ zone, aft, fore });

const SURFACE_ZONE_STRENGTH = Object.freeze({
  bow: 1.3,
  midships: 1,
  stern: 0.85,
  keel: 1.15,
  tower: 0.4,
  superstructure: 0.4,
});

export const TYPE_VIIC_COLLISION: CollisionProfile = Object.freeze({
  id: 'typeVIIC',
  stations: Object.freeze([
    station(-33.2, 0.6, 0.35, -1, 0.9, -3.4, 0.3),
    station(-27, 1, 1, -1.3, 1.7, -4.3, 0.5),
    station(-18, 1.2, 1.6, -2, 3, -4.74, 1),
    station(16, 1.3, 1.6, -2, 3.05, -4.74, 1),
    station(26.5, 2, 1.2, -1, 1.8, -4.6, 0.5),
    station(32.6, 2.75, 0.35, 0, 0.5, -2.8, 0.2),
  ]),
  sternZ: -18,
  bowZ: 16,
  blocks: Object.freeze([
    block(
      'tower',
      station(-2.35, 3.4, 1.3, 2, 1.5, 1.1, 1.5),
      station(5.65, 4.9, 1.2, 2, 1.45, 1.1, 1.45),
    ),
  ]),
  displacementT: TYPE_VIIC.displacementSurfacedT,
  surgeMassFactor: 1.08,
  swayMassFactor: 1.8,
  heaveMassFactor: 1.8,
  yawGyradiusM: 20,
  rollGyradiusM: 2.6,
  rollRadPerS: 0.9,
  pitchRadPerS: 0.7,
  toughnessMJ: 14,
  zoneStrength: Object.freeze({
    bow: 1.2,
    midships: 1,
    stern: 0.8,
    keel: 1.1,
    tower: 0.5,
    superstructure: 0.5,
  }),
});

const MERCHANT_COLLISION: CollisionProfile = Object.freeze({
  id: 'merchantCargo',
  stations: Object.freeze([
    station(-59, 7.1, 2.6, 2, 2.4, -2, 0.5),
    station(-51, 7, 6.2, 0, 5.6, -6.6, 1.6),
    station(-41, 5, 8.4, -1, 8.4, -7.2, 5),
    station(-13, 4.8, 8.4, -5, 8.4, -7.2, 7),
    station(13, 4.8, 8.4, -5, 8.4, -7.2, 7),
    station(41, 5.6, 8.4, -1, 8, -7.2, 5),
    station(52, 7.3, 5, 0, 3.6, -7.2, 1),
    station(59, 7.6, 0.5, 1, 0.4, -5, 0.2),
  ]),
  sternZ: -39,
  bowZ: 39,
  blocks: Object.freeze([
    block(
      'superstructure',
      station(-12.85, 10.7, 5, 7, 7.9, 4.6, 7.9),
      station(13.9, 12.1, 5.4, 7, 7.9, 4.6, 7.9),
    ),
  ]),
  displacementT: 11_000,
  surgeMassFactor: 1.05,
  swayMassFactor: 1.75,
  heaveMassFactor: 1.9,
  yawGyradiusM: 36,
  rollGyradiusM: 7,
  rollRadPerS: 0.6,
  pitchRadPerS: 0.85,
  toughnessMJ: 120,
  zoneStrength: SURFACE_ZONE_STRENGTH,
});

const G_CLASS_COLLISION: CollisionProfile = Object.freeze({
  id: 'gClassDestroyer',
  stations: Object.freeze([
    station(-49.25, 2.6, 3, -0.4, 2.4, -1.6, 0.5),
    station(-34, 2.6, 4.5, -1.2, 4.5, -3.6, 1.5),
    station(-14, 2.7, 5.05, -1.6, 5.05, -3.8, 2.5),
    station(15, 2.8, 5.05, -1.6, 5.05, -3.8, 2.5),
    station(34, 5, 3.7, -0.5, 3, -3.7, 0.9),
    station(49.2, 5.5, 0.4, 0, 0.3, -2.5, 0.15),
  ]),
  sternZ: -31,
  bowZ: 31,
  blocks: Object.freeze([
    block(
      'superstructure',
      station(-6, 9, 1.4, 4, 2.2, 2.6, 2.4),
      station(24.6, 10.3, 2.6, 6, 3.2, 2.8, 3.2),
    ),
  ]),
  displacementT: 1_880,
  surgeMassFactor: 1.05,
  swayMassFactor: 1.8,
  heaveMassFactor: 1.9,
  yawGyradiusM: 30,
  rollGyradiusM: 4.2,
  rollRadPerS: 0.75,
  pitchRadPerS: 1,
  toughnessMJ: 55,
  zoneStrength: SURFACE_ZONE_STRENGTH,
});

const TRIBAL_CLASS_COLLISION: CollisionProfile = Object.freeze({
  id: 'tribalClassDestroyer',
  stations: Object.freeze([
    station(-57.45, 2.7, 3.3, -0.4, 2.7, -1.7, 0.5),
    station(-39.5, 2.7, 5, -1.2, 5, -3.8, 1.6),
    station(-16, 2.8, 5.56, -1.7, 5.56, -3.96, 2.8),
    station(16.5, 2.9, 5.56, -1.7, 5.56, -3.96, 2.8),
    station(40, 5.4, 4, -0.5, 3.3, -3.9, 1),
    station(57.4, 6.2, 0.4, 0, 0.3, -2.6, 0.15),
  ]),
  sternZ: -36,
  bowZ: 36,
  blocks: Object.freeze([
    block(
      'superstructure',
      station(-8, 9, 1.5, 4, 2.4, 2.7, 2.6),
      station(29.5, 10.9, 2.9, 6, 3.4, 2.9, 3.4),
    ),
  ]),
  displacementT: 2_520,
  surgeMassFactor: 1.05,
  swayMassFactor: 1.8,
  heaveMassFactor: 1.9,
  yawGyradiusM: 35,
  rollGyradiusM: 4.6,
  rollRadPerS: 0.72,
  pitchRadPerS: 0.95,
  toughnessMJ: 68,
  zoneStrength: SURFACE_ZONE_STRENGTH,
});

/** A new ship class does not compile until it has a collision profile. */
export const SHIP_COLLISION_PROFILES: Readonly<Record<ShipClass, CollisionProfile>> = Object.freeze(
  {
    merchantCargo: MERCHANT_COLLISION,
    gClassDestroyer: G_CLASS_COLLISION,
    tribalClassDestroyer: TRIBAL_CLASS_COLLISION,
  },
);

export interface CollisionPhysicsConfig {
  /** Largest relative hull movement between two swept contact tests, m. */
  readonly maxSweepStepM: number;
  readonly maxSweepSteps: number;
  /** Plating that crushes while a blow is absorbed: bounds the visible overlap, m. */
  readonly crushDepthM: number;
  /** Time over which the crush zone brings the hulls to rest, s. */
  readonly crushTimeS: number;
  /** Seconds after a blow during which plating still yields; then contact is rigid. */
  readonly crushPhaseS: number;
  /** Overlap left uncorrected (keeps resting contacts stable), m. */
  readonly slopM: number;
  /** Speed at which overlapping hulls are eased apart, and its gain with the overlap. */
  readonly separationSpeedMps: number;
  readonly separationGainPerS: number;
  /** Steel on steel under water: tangential impulse limit relative to the normal one. */
  readonly friction: number;
  /** Largest roll and pitch rate one contact tick may add, deg/s. */
  readonly maxTiltKickDegPerS: number;
  readonly maxTiltDeg: number;
  readonly tiltDampingRatio: number;
  /** Decay time of the drift a blow leaves on a surface ship, along and across the hull, s. */
  readonly driftSurgeTauS: number;
  readonly driftSwayTauS: number;
  readonly driftYawTauS: number;
  /** Cargo load range: ship tonnage relative to its class scales the displacement. */
  readonly loadFactorRange: readonly [number, number];
}

export interface CollisionDamageConfig {
  /** Load (absorbed energy / toughness) at which each severity starts. */
  readonly moderateLoad: number;
  readonly severeLoad: number;
  readonly criticalLoad: number;
  /** Closing speed below which hulls only touch, m/s. */
  readonly minImpactSpeedMps: number;
  /** A pair already touching strikes again only above this speed and after the cooldown. */
  readonly repeatImpactSpeedMps: number;
  readonly repeatImpactCooldownS: number;
  /** Hulls apart for this long start a new contact, s. */
  readonly contactMemoryS: number;
  /** Sliding speed above which a contact scrapes, and the interval between its reports, s. */
  readonly scrapeSpeedMps: number;
  readonly scrapeIntervalS: number;
  /** Load per metre slid, and the most one unbroken contact can add. */
  readonly scrapeLoadPerM: number;
  readonly scrapeMaxLoad: number;
  /** Surface ship damage: section integrity lost at load 1 and its exponent. */
  readonly sectionDamage: number;
  readonly damageExponent: number;
  /** Inflow opened by a severe blow below the waterline, per unit of load, 1/s. */
  readonly floodRatePerS: number;
  /** Blows above this height over the waterline open no leak, m. */
  readonly holedBelowM: number;
  /** Girder strength lost per unit of load beyond critical. */
  readonly girderDamage: number;
  /** Submarine: pressure-hull integrity, flooding and leak at load 1. */
  readonly submarineHullDamage: number;
  /** Temporary structural stress at load 1 (creaks and gauges). */
  readonly submarineStress: number;
  readonly submarineFlooding: number;
  readonly submarineLeakRatePerS: number;
  /** Subsystem health lost at load 1 in the struck region. */
  readonly submarineSubsystemDamage: number;
}

export interface CollisionWarningConfig {
  readonly horizonS: number;
  readonly sampleS: number;
  readonly intervalS: number;
}

export interface NavalCollisionConfig {
  readonly physics: CollisionPhysicsConfig;
  readonly damage: CollisionDamageConfig;
  readonly warning: CollisionWarningConfig;
  readonly eventRetentionS: number;
}

export const DEFAULT_NAVAL_COLLISION_CONFIG: NavalCollisionConfig = Object.freeze({
  physics: Object.freeze({
    maxSweepStepM: 0.75,
    maxSweepSteps: 64,
    crushDepthM: 0.8,
    crushTimeS: 0.2,
    crushPhaseS: 0.8,
    slopM: 0.05,
    separationSpeedMps: 0.05,
    separationGainPerS: 0.6,
    friction: 0.22,
    maxTiltKickDegPerS: 2.5,
    maxTiltDeg: 9,
    tiltDampingRatio: 0.22,
    driftSurgeTauS: 28,
    driftSwayTauS: 9,
    driftYawTauS: 8,
    loadFactorRange: Object.freeze([0.55, 1.6] as const),
  }),
  damage: Object.freeze({
    moderateLoad: 0.02,
    severeLoad: 0.2,
    criticalLoad: 1,
    minImpactSpeedMps: 0.12,
    repeatImpactSpeedMps: 0.6,
    repeatImpactCooldownS: 2,
    contactMemoryS: 1.5,
    scrapeSpeedMps: 0.35,
    scrapeIntervalS: 1,
    scrapeLoadPerM: 0.0002,
    scrapeMaxLoad: 0.03,
    sectionDamage: 0.6,
    damageExponent: 0.8,
    floodRatePerS: 0.012,
    holedBelowM: 1.2,
    girderDamage: 0.35,
    submarineHullDamage: 0.6,
    submarineStress: 0.5,
    submarineFlooding: 0.12,
    submarineLeakRatePerS: 0.012,
    submarineSubsystemDamage: 0.75,
  }),
  warning: Object.freeze({ horizonS: 12, sampleS: 1.5, intervalS: 0.33 }),
  eventRetentionS: 4,
});
