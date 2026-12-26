import type { HullStructureLayout } from './structuralDamage.ts';
import type { ShipClass, ShipCollisionHull } from './types.ts';
import { DEFAULT_VESSEL_FSM_CONFIG, type VesselFsmConfig } from './vesselFsm.ts';

/**
 * Data-driven naval vessel identity, faction and class registry (pure TypeScript).
 * Separates hull dimensions, manoeuvring kinematics and damage rules from entity logic
 * so future destroyers, corvettes, frigates and escorts require configuration only.
 */

export type VesselFaction = 'neutral' | 'alliedMerchant' | 'royalNavy' | 'kriegsmarine';

export type VesselAffiliation = 'friendly' | 'neutral' | 'hostile';

export type VesselRole = 'merchant' | 'destroyer' | 'corvette' | 'frigate' | 'patrol';

/** Configurable manoeuvring & propulsion characteristics (SI units: m, s, deg). */
export interface VesselNavigationConfig {
  /** Top ahead speed, m/s. */
  readonly maxSpeedMps: number;
  /** Default autonomous patrol cruise speed, m/s. */
  readonly cruiseSpeedMps: number;
  /** Longitudinal acceleration rate, m/s^2. */
  readonly accelerationMps2: number;
  /** Longitudinal deceleration / water-drag braking rate, m/s^2. */
  readonly decelerationMps2: number;
  /** Maximum steady turn rate at or above `fullRudderSpeedMps`, deg/s. */
  readonly maxTurnRateDegPerS: number;
  /** Forward speed at which full rudder authority is available, m/s. */
  readonly fullRudderSpeedMps: number;
  /** Minimum fraction of rudder authority at very low speed (prevents stalls). */
  readonly minTurnFactor: number;
  /** Proportional heading gain for smooth course settling, 1/s. */
  readonly headingGainPerS: number;
  /** Minimum turn rate while a course error remains, deg/s. */
  readonly minTurnRateDegPerS: number;
  /** Distance threshold at which a patrol waypoint counts as reached, m. */
  readonly waypointArrivalRadiusM: number;
  /** Heading error above which patrol navigation trims speed into the turn, deg. */
  readonly turnSlowdownThresholdDeg: number;
  /** Speed multiplier while executing a sharp turn, (0, 1]. */
  readonly turnSpeedFactor: number;
  /** Outward heel angle per deg/s of turn rate (visual/kinematic roll feedback), deg. */
  readonly heelPerTurnRateDeg: number;
  /** Maximum steady outward turn heel, deg. */
  readonly maxHeelDeg: number;
  /** Smoothing time constant for rudder and turn-heel response, s. */
  readonly steeringResponseS: number;
  /** Angular yaw inertia time constant (rate at which yaw velocity follows rudder torque), s. */
  readonly yawInertiaS?: number;
  /** Autopilot yaw-rate lead damping time constant (prevents heading overshoot/oscillation), s. */
  readonly yawDampingS?: number;
  /** Fractional speed drag incurred at full rudder deflection (turn speed bleed), [0, 0.5]. */
  readonly turnDragFactor?: number;
  /** Persistent rudder/yaw bias in [-1, 1] induced by asymmetric flooding, list or rudder damage. */
  readonly helmBias?: number;
}

/** Configurable sensor & lookout capabilities per vessel class (pure TypeScript). */
export interface VesselSensorConfig {
  /** Multiplier on visual spotting range (reflects bridge height, optical directors, surface radar). */
  readonly visualRangeScale: number;
  /** Bridge lookout eye height above waterline for horizon/LOS calculations, m. */
  readonly observerEyeHeightM: number;
  /** Multiplier on active ASDIC sonar range (1 = standard escort dome). */
  readonly asdicRangeScale: number;
  /** Forward active ASDIC sweep half-angle from bow, deg. */
  readonly asdicConeHalfAngleDeg?: number;
  /** Multiplier on passive hydrophone listening range. */
  readonly acousticRangeScale: number;
}

/** Configurable structural integrity and foundering thresholds per vessel class. */
export interface VesselDamageClassConfig {
  /** Nominal torpedo hits required to sink the vessel at full warhead charge. */
  readonly maxHits: number;
  /** Normalized integrity damage caused by one full-charge torpedo hit in (0, 1]. */
  readonly torpedoHitDamage: number;
  /** Multiplier on incoming gunfire shell damage (lower = heavier scantlings / displacement). */
  readonly shellDamageScale?: number;
  /** Integrity at or below which propulsion & steering fail (`DISABLED` state). */
  readonly disabledIntegrityThreshold: number;
  /** Seconds a mortally damaged vessel stays afloat before becoming `sunk`. */
  readonly founderS: number;
  /** Fraction of remaining afloat time removed by each additional hit while sinking. */
  readonly extraHitFounderCut: number;
  /** Peak list angle caused by non-fatal/mortal hull damage, deg. */
  readonly maxDamageListDeg: number;
  /** Peak pre-sinking flooding sinkage, m. */
  readonly maxDamageSinkM: number;
}

/** One deck gun: where it sits on the hull and the sector it can bear on. */
export interface GunMountLayout {
  readonly id: string;
  /** Mount centre in ship-local metres (+X starboard, +Z bow). */
  readonly localX: number;
  readonly localZ: number;
  /** Deck height under the mount above the waterline, m. */
  readonly baseHeightM: number;
  /** Rest bearing relative to the bow, deg (0 = ahead, 180 = astern). */
  readonly facingDeg: number;
  /** Half-width of the training arc either side of `facingDeg` (superstructure blind arcs), deg. */
  readonly arcHalfDeg: number;
  /** Number of parallel barrels in the mount (1 = single shield, 2 = twin turret). */
  readonly barrels?: 1 | 2;
  /** Center-to-center barrel spacing for twin turrets, m. */
  readonly barrelSpacingM?: number;
  /** Per-mount caliber override in mm (e.g. 120 for 4.7-in, 102 for 4-in HA/LA). */
  readonly caliberMm?: number;
  /** Per-mount relative shell power override (1.0 = standard 4.7-in HE). */
  readonly shellPower?: number;
  /** Per-mount reload multiplier (< 1 = faster dual-barrel / quick-firing cadence). */
  readonly reloadScale?: number;
  /** Per-mount barrel length override from trunnion to muzzle, m. */
  readonly barrelLengthM?: number;
}

/** Physical gun layout of a class (shared by simulation muzzle positions and rendering). */
export interface ArtilleryLayout {
  readonly mounts: readonly GunMountLayout[];
  /** Trunnion (barrel pivot) height above the mount deck, m. */
  readonly trunnionHeightM: number;
  /** Default barrel length from trunnion to muzzle, m. */
  readonly barrelLengthM: number;
  /** Optional class-level reload multiplier. */
  readonly reloadScale?: number;
  /** Optional class-level mount training rate multiplier. */
  readonly trainRateScale?: number;
}

/** Stern depth-charge rack layout for anti-submarine escorts. */
export interface DepthChargeLayout {
  /** Stern chute position along hull Z (negative = aft), m. */
  readonly chuteLocalZ: number;
  /** Side K-gun thrower longitudinal position along hull Z, m (defaults to `chuteLocalZ + 8`). */
  readonly throwerLocalZ?: number;
  /** Side K-gun thrower lateral offset from centerline, m (defaults to `halfBeamM * 0.85`). */
  readonly throwerLateralM?: number;
  /** Total depth charges carried by the escort. */
  readonly maxAmmo: number;
}

/** Complete data-driven definition for a surface naval vessel archetype. */
export interface VesselClassConfig {
  readonly id: ShipClass;
  /** Canonical kebab-case class identifier (e.g. `'g-class'`, `'tribal-class'`). */
  readonly classCode: string;
  readonly displayName: string;
  readonly defaultName: string;
  readonly faction: VesselFaction;
  readonly affiliation: VesselAffiliation;
  readonly role: VesselRole;
  /** Standard displacement / GRT used for reporting and telemetry. */
  readonly tonnageGrt: number;
  readonly hull: ShipCollisionHull;
  readonly navigation: VesselNavigationConfig;
  readonly damage: VesselDamageClassConfig;
  /** Configurable FSM transition thresholds, dwell hysteresis, cooldowns & search geometry. */
  readonly fsm: VesselFsmConfig;
  /** Sensor & lookout characteristics (visual optics, bridge height, hydrophone, ASDIC). */
  readonly sensors?: VesselSensorConfig;
  /** Deck guns, when the class carries any (`navalArtillery.ts`). */
  readonly artillery?: ArtilleryLayout;
  /** Stern depth-charge chutes, when the class is an ASW escort (`depthCharges.ts`). */
  readonly depthCharges?: DepthChargeLayout;
  /**
   * Watertight sections, girder joints and components for sectional structural damage
   * (`structuralDamage.ts`). Classes without one keep the global hit-count damage model.
   */
  readonly structure?: HullStructureLayout;
}

/**
 * G-class main armament: four single QF 4.7-inch Mk IX guns (A and superfiring B forward,
 * superfiring X and Y aft). Arcs are simplified blind sectors around the superstructure.
 */
export const G_CLASS_DESTROYER_ARTILLERY: ArtilleryLayout = Object.freeze({
  trunnionHeightM: 1.18,
  barrelLengthM: 5.35,
  mounts: Object.freeze([
    Object.freeze({
      id: 'A',
      localX: 0,
      localZ: 35.6,
      baseHeightM: 4.89,
      facingDeg: 0,
      arcHalfDeg: 145,
    }),
    Object.freeze({
      id: 'B',
      localX: 0,
      localZ: 27.2,
      baseHeightM: 6.56,
      facingDeg: 0,
      arcHalfDeg: 150,
    }),
    Object.freeze({
      id: 'X',
      localX: 0,
      localZ: -28.6,
      baseHeightM: 4.98,
      facingDeg: 180,
      arcHalfDeg: 150,
    }),
    Object.freeze({
      id: 'Y',
      localX: 0,
      localZ: -38.8,
      baseHeightM: 2.42,
      facingDeg: 180,
      arcHalfDeg: 145,
    }),
  ]),
});

export const G_CLASS_DESTROYER_DEPTH_CHARGES: DepthChargeLayout = Object.freeze({
  chuteLocalZ: -46.5,
  throwerLocalZ: -43.2,
  throwerLateralM: 3.1,
  maxAmmo: 24,
});

export const G_CLASS_DESTROYER_SENSORS: VesselSensorConfig = Object.freeze({
  visualRangeScale: 1.0,
  observerEyeHeightM: 14.5,
  asdicRangeScale: 1.0,
  asdicConeHalfAngleDeg: 78,
  acousticRangeScale: 1.0,
});

/**
 * Tribal-class 1941 main armament (HMS Cossack G03 refit):
 * - A, B (superfiring) and Y: Twin QF 4.7-inch (120 mm) Mk XII on CP Mk XIX mountings.
 * - X (superfiring aft, 1940-41 AA refit): Twin QF 4-inch (102 mm) Mk XVI HA/LA mounting.
 */
export const TRIBAL_CLASS_DESTROYER_ARTILLERY: ArtilleryLayout = Object.freeze({
  trunnionHeightM: 1.32,
  barrelLengthM: 5.38,
  reloadScale: 0.92,
  trainRateScale: 0.94,
  mounts: Object.freeze([
    Object.freeze({
      id: 'A',
      localX: 0,
      localZ: 42.2,
      baseHeightM: 5.45,
      facingDeg: 0,
      arcHalfDeg: 145,
      barrels: 2,
      barrelSpacingM: 0.72,
      caliberMm: 120,
      shellPower: 1.05,
      reloadScale: 0.95,
      barrelLengthM: 5.38,
    }),
    Object.freeze({
      id: 'B',
      localX: 0,
      localZ: 32.6,
      baseHeightM: 7.15,
      facingDeg: 0,
      arcHalfDeg: 150,
      barrels: 2,
      barrelSpacingM: 0.72,
      caliberMm: 120,
      shellPower: 1.05,
      reloadScale: 0.95,
      barrelLengthM: 5.38,
    }),
    Object.freeze({
      id: 'X',
      localX: 0,
      localZ: -32.4,
      baseHeightM: 5.25,
      facingDeg: 180,
      arcHalfDeg: 150,
      barrels: 2,
      barrelSpacingM: 0.56,
      caliberMm: 102,
      shellPower: 0.82,
      reloadScale: 0.82,
      barrelLengthM: 4.55,
    }),
    Object.freeze({
      id: 'Y',
      localX: 0,
      localZ: -44.2,
      baseHeightM: 2.55,
      facingDeg: 180,
      arcHalfDeg: 145,
      barrels: 2,
      barrelSpacingM: 0.72,
      caliberMm: 120,
      shellPower: 1.05,
      reloadScale: 0.95,
      barrelLengthM: 5.38,
    }),
  ]),
});

export const TRIBAL_CLASS_DESTROYER_DEPTH_CHARGES: DepthChargeLayout = Object.freeze({
  chuteLocalZ: -54.2,
  throwerLocalZ: -49.0,
  throwerLateralM: 3.35,
  maxAmmo: 30,
});

export const TRIBAL_CLASS_DESTROYER_SENSORS: VesselSensorConfig = Object.freeze({
  visualRangeScale: 1.05,
  observerEyeHeightM: 15.8,
  asdicRangeScale: 1.04,
  asdicConeHalfAngleDeg: 80,
  acousticRangeScale: 1.0,
});

/**
 * Tribal-class fleet destroyer watertight subdivision (114.9 m LOA, stern -> bow):
 * steering flat & ASW quarterdeck (Y turret), aft magazines & X HA/LA shelter deck,
 * geared turbine engine room & No. 3 boiler room under the slim aft funnel,
 * No. 1-2 main boiler rooms under the massive fore funnel, forward bridge & B magazine,
 * forepeak & A magazine. Larger scantlings than G-class (+8-10% structural strength).
 */
export const TRIBAL_CLASS_DESTROYER_STRUCTURE: HullStructureLayout = Object.freeze({
  sections: Object.freeze([
    Object.freeze({
      id: 'stern',
      zMinM: -57.45,
      zMaxM: -41.5,
      buoyancyShare: 0.09,
      strength: 1.02,
      components: Object.freeze([
        Object.freeze({ id: 'steeringGear', role: 'steering', weight: 1 } as const),
        Object.freeze({ id: 'shafts', role: 'propulsion', weight: 0.4, chain: 'drive' } as const),
        Object.freeze({ id: 'depthChargeRacks', role: 'asw', weight: 1 } as const),
        Object.freeze({ id: 'gunY', role: 'gunnery', weight: 0.25 } as const),
      ]),
    }),
    Object.freeze({
      id: 'aft',
      zMinM: -41.5,
      zMaxM: -20.0,
      buoyancyShare: 0.2,
      strength: 1.08,
      components: Object.freeze([
        Object.freeze({ id: 'gunX', role: 'gunnery', weight: 0.25 } as const),
        Object.freeze({ id: 'torpedoTubesAft', role: 'torpedo', weight: 1.0 } as const),
      ]),
    }),
    Object.freeze({
      id: 'engineRoom',
      zMinM: -20.0,
      zMaxM: -1.5,
      buoyancyShare: 0.24,
      strength: 1.04,
      components: Object.freeze([
        Object.freeze({
          id: 'turbines',
          role: 'propulsion',
          weight: 0.6,
          chain: 'drive',
          fuel: true,
        } as const),
        Object.freeze({
          id: 'boilerRoom3',
          role: 'propulsion',
          weight: 0.33,
          chain: 'steam',
          fuel: true,
        } as const),
      ]),
    }),
    Object.freeze({
      id: 'boilerRooms',
      zMinM: -1.5,
      zMaxM: 16.5,
      buoyancyShare: 0.24,
      strength: 1.04,
      components: Object.freeze([
        Object.freeze({
          id: 'boilerRooms12',
          role: 'propulsion',
          weight: 0.67,
          chain: 'steam',
          fuel: true,
        } as const),
      ]),
    }),
    Object.freeze({
      id: 'forward',
      zMinM: 16.5,
      zMaxM: 36.5,
      buoyancyShare: 0.16,
      strength: 1.12,
      components: Object.freeze([
        Object.freeze({ id: 'bridge', role: 'command', weight: 1 } as const),
        Object.freeze({ id: 'gunB', role: 'gunnery', weight: 0.25 } as const),
      ]),
    }),
    Object.freeze({
      id: 'bow',
      zMinM: 36.5,
      zMaxM: 57.45,
      buoyancyShare: 0.07,
      strength: 1.18,
      components: Object.freeze([
        Object.freeze({ id: 'gunA', role: 'gunnery', weight: 0.25 } as const),
      ]),
    }),
  ]),
  jointStrength: Object.freeze([1.22, 1.08, 0.98, 1.08, 1.22]),
  topside: Object.freeze([
    Object.freeze({ z: -26.5, y: 15.4 }),
    Object.freeze({ z: -7.1, y: 13.5 }),
    Object.freeze({ z: 8.15, y: 15.8 }),
    Object.freeze({ z: 16.0, y: 23.8 }),
    Object.freeze({ z: 24.5, y: 13.4 }),
  ]),
  floodCapacityScale: 1.68,
  reserveBuoyancy: 0.63,
  draughtM: 3.96,
  halfLengthM: 57.45,
});

/**
 * H/I-class fleet destroyer watertight subdivision (stern -> bow): steering flat & depth-charge
 * store, aft magazines & X gun, engine room with No. 3 boiler room, No. 1-2 boiler rooms under
 * the fore funnel, bridge & B magazine, forepeak & A gun. The two machinery joints are the weak
 * points of the girder (long open spaces), as on the real ships.
 */
export const G_CLASS_DESTROYER_STRUCTURE: HullStructureLayout = Object.freeze({
  sections: Object.freeze([
    Object.freeze({
      id: 'stern',
      zMinM: -49.25,
      zMaxM: -36.5,
      buoyancyShare: 0.09,
      strength: 0.95,
      components: Object.freeze([
        Object.freeze({ id: 'steeringGear', role: 'steering', weight: 1 } as const),
        Object.freeze({ id: 'shafts', role: 'propulsion', weight: 0.4, chain: 'drive' } as const),
        Object.freeze({ id: 'depthChargeRacks', role: 'asw', weight: 1 } as const),
        Object.freeze({ id: 'gunY', role: 'gunnery', weight: 0.25 } as const),
      ]),
    }),
    Object.freeze({
      id: 'aft',
      zMinM: -36.5,
      zMaxM: -17,
      buoyancyShare: 0.2,
      strength: 1,
      components: Object.freeze([
        Object.freeze({ id: 'gunX', role: 'gunnery', weight: 0.25 } as const),
        Object.freeze({ id: 'torpedoTubesAft', role: 'torpedo', weight: 0.5 } as const),
      ]),
    }),
    Object.freeze({
      id: 'engineRoom',
      zMinM: -17,
      zMaxM: -1,
      buoyancyShare: 0.24,
      strength: 0.95,
      components: Object.freeze([
        Object.freeze({
          id: 'turbines',
          role: 'propulsion',
          weight: 0.6,
          chain: 'drive',
          fuel: true,
        } as const),
        Object.freeze({
          id: 'boilerRoom3',
          role: 'propulsion',
          weight: 0.33,
          chain: 'steam',
          fuel: true,
        } as const),
      ]),
    }),
    Object.freeze({
      id: 'boilerRooms',
      zMinM: -1,
      zMaxM: 14.5,
      buoyancyShare: 0.24,
      strength: 0.95,
      components: Object.freeze([
        Object.freeze({
          id: 'boilerRooms12',
          role: 'propulsion',
          weight: 0.67,
          chain: 'steam',
          fuel: true,
        } as const),
        Object.freeze({ id: 'torpedoTubesFwd', role: 'torpedo', weight: 0.5 } as const),
      ]),
    }),
    Object.freeze({
      id: 'forward',
      zMinM: 14.5,
      zMaxM: 31,
      buoyancyShare: 0.16,
      strength: 1.05,
      components: Object.freeze([
        Object.freeze({ id: 'bridge', role: 'command', weight: 1 } as const),
        Object.freeze({ id: 'gunB', role: 'gunnery', weight: 0.25 } as const),
      ]),
    }),
    Object.freeze({
      id: 'bow',
      zMinM: 31,
      zMaxM: 49.25,
      buoyancyShare: 0.07,
      strength: 1.1,
      components: Object.freeze([
        Object.freeze({ id: 'gunA', role: 'gunnery', weight: 0.25 } as const),
      ]),
    }),
  ]),
  jointStrength: Object.freeze([1.15, 1, 0.92, 1, 1.15]),
  topside: Object.freeze([
    Object.freeze({ z: -26.4, y: 19.2 }),
    Object.freeze({ z: -9.5, y: 14.3 }),
    Object.freeze({ z: 7.5, y: 15.6 }),
    Object.freeze({ z: 14.2, y: 22.8 }),
    Object.freeze({ z: 23, y: 12.15 }),
  ]),
  floodCapacityScale: 1.6,
  reserveBuoyancy: 0.6,
  draughtM: 3.8,
  halfLengthM: 49.25,
});

/** Standard WWII ~5,500 GRT Atlantic merchant freighter collision envelope. */
export const MERCHANT_CARGO_HULL: ShipCollisionHull = Object.freeze({
  halfBeamM: 8.4,
  halfLengthM: 59.0,
  draughtM: 7.2,
  freeboardM: 4.8,
  superstructureHeightM: 11.5,
});

/**
 * WWII ~5,500 GRT Atlantic cargo freighter watertight subdivision (stern -> bow):
 * stern/steering flat, aft cargo holds #3-4, engine room, boiler room/bunkers under the
 * midships superstructure, forward cargo holds #1-2, forepeak.
 * Joint 1 (-11.5 m) and joint 3 (+13.5 m) match the modular hull fracture seams.
 */
export const MERCHANT_CARGO_STRUCTURE: HullStructureLayout = Object.freeze({
  sections: Object.freeze([
    Object.freeze({
      id: 'stern',
      zMinM: -59,
      zMaxM: -39,
      buoyancyShare: 0.08,
      strength: 0.92,
      components: Object.freeze([
        Object.freeze({ id: 'steeringGear', role: 'steering', weight: 1 } as const),
        Object.freeze({ id: 'shaft', role: 'propulsion', weight: 0.35, chain: 'drive' } as const),
      ]),
    }),
    Object.freeze({
      id: 'holdAft',
      zMinM: -39,
      zMaxM: -11.5,
      buoyancyShare: 0.21,
      strength: 0.88,
      components: Object.freeze([]),
    }),
    Object.freeze({
      id: 'engineRoom',
      zMinM: -11.5,
      zMaxM: 1.2,
      buoyancyShare: 0.21,
      strength: 1,
      components: Object.freeze([
        Object.freeze({
          id: 'mainEngine',
          role: 'propulsion',
          weight: 0.65,
          chain: 'drive',
          fuel: true,
        } as const),
      ]),
    }),
    Object.freeze({
      id: 'boilerRoom',
      zMinM: 1.2,
      zMaxM: 13.5,
      buoyancyShare: 0.21,
      strength: 1,
      components: Object.freeze([
        Object.freeze({
          id: 'boilers',
          role: 'propulsion',
          weight: 1,
          chain: 'steam',
          fuel: true,
        } as const),
        Object.freeze({ id: 'bridge', role: 'command', weight: 1 } as const),
      ]),
    }),
    Object.freeze({
      id: 'holdFwd',
      zMinM: 13.5,
      zMaxM: 39,
      buoyancyShare: 0.21,
      strength: 0.88,
      components: Object.freeze([]),
    }),
    Object.freeze({
      id: 'bow',
      zMinM: 39,
      zMaxM: 59,
      buoyancyShare: 0.08,
      strength: 0.95,
      components: Object.freeze([]),
    }),
  ]),
  jointStrength: Object.freeze([1.08, 0.95, 0.92, 0.95, 1.08]),
  topside: Object.freeze([
    Object.freeze({ z: -26, y: 24.5 }),
    Object.freeze({ z: -1, y: 21.5 }),
    Object.freeze({ z: 8, y: 15.8 }),
    Object.freeze({ z: 27.2, y: 25.0 }),
  ]),
  floodCapacityScale: 1.55,
  reserveBuoyancy: 0.56,
  draughtM: 7.2,
  halfLengthM: 59,
});

/**
 * Historical Royal Navy G-class fleet destroyer hull envelope (1935 design, e.g. HMS Griffin H31):
 * 98.5 m LOA (323 ft), 10.1 m beam (33 ft), 3.8 m deep draught (12.5 ft).
 */
export const G_CLASS_DESTROYER_HULL: ShipCollisionHull = Object.freeze({
  halfBeamM: 5.05,
  halfLengthM: 49.25,
  draughtM: 3.8,
  freeboardM: 3.6,
  superstructureHeightM: 9.5,
});

/**
 * Historical Royal Navy Tribal-class fleet destroyer hull envelope (1936 design, 1941 HMS Cossack G03):
 * 114.9 m LOA (377 ft), 11.13 m beam (36 ft 6 in), 3.96 m deep draught (13 ft).
 */
export const TRIBAL_CLASS_DESTROYER_HULL: ShipCollisionHull = Object.freeze({
  halfBeamM: 5.565,
  halfLengthM: 57.45,
  draughtM: 3.96,
  freeboardM: 3.9,
  superstructureHeightM: 10.6,
});

export const TRIBAL_CLASS_DESTROYER_FSM: VesselFsmConfig = Object.freeze<VesselFsmConfig>({
  ...DEFAULT_VESSEL_FSM_CONFIG,
  encounterStandoffM: 490,
  preferredOrbitSign: -1,
});

export const VESSEL_CLASS_REGISTRY: Readonly<Record<ShipClass, VesselClassConfig>> = Object.freeze({
  merchantCargo: Object.freeze<VesselClassConfig>({
    id: 'merchantCargo',
    classCode: 'merchant-cargo',
    displayName: 'Merchant Cargo Freighter',
    defaultName: 'SS Northwood',
    faction: 'alliedMerchant',
    affiliation: 'hostile',
    role: 'merchant',
    tonnageGrt: 5500,
    hull: MERCHANT_CARGO_HULL,
    navigation: Object.freeze({
      maxSpeedMps: 6.2, // ~12 kn
      cruiseSpeedMps: 4.6, // ~9 kn
      accelerationMps2: 0.08,
      decelerationMps2: 0.14,
      maxTurnRateDegPerS: 1.8,
      fullRudderSpeedMps: 4.0,
      minTurnFactor: 0.15,
      headingGainPerS: 0.4,
      minTurnRateDegPerS: 0.15,
      waypointArrivalRadiusM: 60,
      turnSlowdownThresholdDeg: 45,
      turnSpeedFactor: 0.78,
      heelPerTurnRateDeg: 0.6,
      maxHeelDeg: 2.5,
      steeringResponseS: 3.6,
      yawInertiaS: 7.5,
      yawDampingS: 5.0,
      turnDragFactor: 0.14,
    }),
    damage: Object.freeze({
      maxHits: 2,
      torpedoHitDamage: 0.5,
      disabledIntegrityThreshold: 0,
      founderS: 130,
      extraHitFounderCut: 0.3,
      maxDamageListDeg: 16,
      maxDamageSinkM: 3.2,
    }),
    fsm: Object.freeze<VesselFsmConfig>({
      ...DEFAULT_VESSEL_FSM_CONFIG,
      alertSpeedFactor: 1.05,
      encounterSpeedFactor: 1.15,
      searchDurationS: 25,
      searchLegLengthM: 140,
      searchMaxLegs: 4,
    }),
    structure: MERCHANT_CARGO_STRUCTURE,
  }),
  gClassDestroyer: Object.freeze<VesselClassConfig>({
    id: 'gClassDestroyer',
    classCode: 'g-class',
    displayName: 'Royal Navy G-Class Destroyer',
    defaultName: 'HMS Griffin (H31)',
    faction: 'royalNavy',
    affiliation: 'hostile',
    role: 'destroyer',
    tonnageGrt: 1350,
    hull: G_CLASS_DESTROYER_HULL,
    navigation: Object.freeze({
      maxSpeedMps: 18.26, // 35.5 kn historical full speed
      cruiseSpeedMps: 7.72, // 15 kn patrol cruise
      accelerationMps2: 0.42,
      decelerationMps2: 0.58,
      maxTurnRateDegPerS: 5.2,
      fullRudderSpeedMps: 6.0,
      minTurnFactor: 0.12,
      headingGainPerS: 0.58,
      minTurnRateDegPerS: 0.22,
      waypointArrivalRadiusM: 48,
      turnSlowdownThresholdDeg: 40,
      turnSpeedFactor: 0.78,
      heelPerTurnRateDeg: 1.45,
      maxHeelDeg: 7.5,
      steeringResponseS: 1.15,
      yawInertiaS: 1.35,
      yawDampingS: 0.85,
      turnDragFactor: 0.12,
    }),
    damage: Object.freeze({
      maxHits: 2,
      torpedoHitDamage: 0.68, // 1st full hit drops to ~32% -> DISABLED; 2nd -> 0% SINKING
      shellDamageScale: 1.0,
      disabledIntegrityThreshold: 0.35,
      founderS: 68,
      extraHitFounderCut: 0.35,
      maxDamageListDeg: 18,
      maxDamageSinkM: 2.4,
    }),
    fsm: DEFAULT_VESSEL_FSM_CONFIG,
    sensors: G_CLASS_DESTROYER_SENSORS,
    artillery: G_CLASS_DESTROYER_ARTILLERY,
    depthCharges: G_CLASS_DESTROYER_DEPTH_CHARGES,
    structure: G_CLASS_DESTROYER_STRUCTURE,
  }),
  tribalClassDestroyer: Object.freeze<VesselClassConfig>({
    id: 'tribalClassDestroyer',
    classCode: 'tribal-class',
    displayName: 'Royal Navy Tribal-Class Destroyer',
    defaultName: 'HMS Cossack (G03)',
    faction: 'royalNavy',
    affiliation: 'hostile',
    role: 'destroyer',
    tonnageGrt: 1870,
    hull: TRIBAL_CLASS_DESTROYER_HULL,
    navigation: Object.freeze({
      maxSpeedMps: 18.65, // 36.25 kn historical full speed (44,000 shp)
      cruiseSpeedMps: 7.72, // 15 kn patrol cruise
      accelerationMps2: 0.39,
      decelerationMps2: 0.54,
      maxTurnRateDegPerS: 4.7, // slightly wider turning circle than smaller G-class
      fullRudderSpeedMps: 6.4,
      minTurnFactor: 0.12,
      headingGainPerS: 0.54,
      minTurnRateDegPerS: 0.2,
      waypointArrivalRadiusM: 52,
      turnSlowdownThresholdDeg: 40,
      turnSpeedFactor: 0.76,
      heelPerTurnRateDeg: 1.35,
      maxHeelDeg: 7.0,
      steeringResponseS: 1.3,
      yawInertiaS: 1.55,
      yawDampingS: 0.92,
      turnDragFactor: 0.13,
    }),
    damage: Object.freeze({
      maxHits: 2,
      torpedoHitDamage: 0.62, // heavier ~1,870 t hull resists slightly more than G-class
      shellDamageScale: 0.88,
      disabledIntegrityThreshold: 0.32,
      founderS: 78,
      extraHitFounderCut: 0.32,
      maxDamageListDeg: 17,
      maxDamageSinkM: 2.6,
    }),
    fsm: TRIBAL_CLASS_DESTROYER_FSM,
    sensors: TRIBAL_CLASS_DESTROYER_SENSORS,
    artillery: TRIBAL_CLASS_DESTROYER_ARTILLERY,
    depthCharges: TRIBAL_CLASS_DESTROYER_DEPTH_CHARGES,
    structure: TRIBAL_CLASS_DESTROYER_STRUCTURE,
  }),
});

export function getVesselClassConfig(shipClass: ShipClass): VesselClassConfig {
  return VESSEL_CLASS_REGISTRY[shipClass];
}

export function affiliationForFaction(faction: VesselFaction): VesselAffiliation {
  switch (faction) {
    case 'kriegsmarine':
      return 'friendly';
    case 'neutral':
      return 'neutral';
    case 'alliedMerchant':
    case 'royalNavy':
      return 'hostile';
  }
}
