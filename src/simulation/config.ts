import {
  DEFAULT_DECK_GUN_CONFIG,
  DEFAULT_FLAK_CONFIG,
  type ArtilleryMountConfig,
} from './artilleryMount.ts';
import { AIR } from './aviationConfig.ts';
import { DEFAULT_BATHYMETRY_CONFIG, type BathymetryConfig } from './bathymetry.ts';
import type { ConvoyAutopilotConfig } from './convoyAutopilot.ts';
import type { ConvoyContactConfig } from './convoyContacts.ts';
import {
  DEFAULT_PRESSURE_HULL_CONFIG,
  DEFAULT_PRESSURE_PHYSICS,
  type PressureHullConfig,
  type PressurePhysicsConfig,
} from './pressure.ts';
import { MPS_PER_KNOT } from './math.ts';
import type { PropulsionConfig } from './propulsion.ts';
import type { RouteConfig } from './route.ts';
import type { SteeringConfig } from './steering.ts';
import { TYPE_VIIC } from './typeVIIC.ts';
import { DEFAULT_SEABED_COLLISION_CONFIG, type SeabedCollisionConfig } from './seabedCollision.ts';
import type { ShipClass } from './types.ts';
import { DEFAULT_SUBMARINE_WAVE_CONFIG, type SubmarineWaveConfig } from './waves.ts';

/**
 * Provisional balance parameters (brief: "Los parametros de balance son provisionales y
 * deben ser configurables"). Values are loosely inspired by a mid-war ocean-going U-boat
 * but tuned for an accessible prototype, not for historical accuracy.
 */
export interface SubmarineConfig {
  /** Largest speed order while surfaced (diesel): the documented top speed. */
  readonly maxSpeedSurfacedMps: number;
  /** Largest speed order while submerged (electric): the documented top speed. */
  readonly maxSpeedSubmergedMps: number;
  /** Largest astern speed order, as a positive magnitude. */
  readonly maxReverseSpeedMps: number;
  /** Engine orders, shafts and longitudinal hull model (see `propulsion.ts`). */
  readonly propulsion: PropulsionConfig;
  /** Rudders, yaw, sway and the helmsman steering to a course (see `steering.ts`). */
  readonly steering: SteeringConfig;
  /** Waypoint route pilot (see `route.ts`). */
  readonly route: RouteConfig;
  /** Convoy contact tracking & automatic convoy navigation pilot (see `convoyAutopilot.ts`). */
  readonly convoyAutopilot: ConvoyAutopilotConfig;

  /** Hard orderable keel-depth ceiling on the depth gauge (covers overdepth / collapse testing). */
  readonly maxDepthM: number;
  /** The dive model's own parameters (see `DiveConfig`). */
  readonly dive: DiveConfig;
  /** Physical hydrostatic pressure constants (separate from gameplay damage balancing). */
  readonly pressurePhysics: PressurePhysicsConfig;
  /** Type VIIC structural pressure thresholds, variable resistance and damage balance. */
  readonly pressureHull: PressureHullConfig;
  /** Seabed contact, impact damage and bottom friction parameters. */
  readonly seabedCollision: SeabedCollisionConfig;
  /** Default procedural ocean-floor bathymetry configuration. */
  readonly bathymetry: BathymetryConfig;

  /**
   * Keel-depth band in which a future periscope station is usable. Checked against the
   * model: the raised attack periscope head sits ~14.5 m above the keel and the bridge
   * top 9.6 m, so 11-14 m keeps the head out and the tower under.
   */
  readonly periscopeDepthMinM: number;
  readonly periscopeDepthMaxM: number;
  /** Rate at which the periscope mast raises or retracts (fraction of full travel per second). */
  readonly periscopeExtendRatePerS: number;

  /** Shared open/close rate of the torpedo shutters (fraction of travel per second, legacy fallback). */
  readonly torpedoDoorRatePerS: number;
  /** Configurable outer torpedo door opening duration, seconds (~2–3 s gameplay tuning). */
  readonly torpedoDoorOpenDurationS: number;
  /** Configurable outer torpedo door closing duration, seconds. */
  readonly torpedoDoorCloseDurationS: number;
  /**
   * Maximum keel depth (metres) at which external torpedo tube doors may be opened and
   * torpedoes launched. At depths >= this threshold, doors auto-close and launches are blocked.
   */
  readonly maxTorpedoOperationalDepth: number;
  /** Initial total bow torpedoes (loaded in tubes + forward reserve racks). */
  readonly initialTorpedoes: number;
  /** Initial number of stern (Tube V) test torpedoes loaded for the sandbox. */
  readonly initialSternTorpedoes: number;
  /** Minimum delay between consecutive torpedo launches, seconds. */
  readonly torpedoLaunchCooldownS: number;
  /** Centralized Type VII-C torpedo tube, finite ammunition and sequential reload tuning. */
  readonly torpedoArmament: TorpedoArmamentConfig;
  /** Target cruise speed of a test torpedo underwater, m/s (~35 kn). */
  readonly torpedoCruiseSpeedMps: number;
  /** Initial ejection boost added to forward submarine speed on launch, m/s. */
  readonly torpedoEjectSpeedMps: number;
  /** Torpedo longitudinal acceleration toward cruise speed, m/s^2. */
  readonly torpedoAccelerationMps2: number;
  /** Seconds after launch for a torpedo motor & warhead arming to reach 100% power. */
  readonly torpedoPowerRampS: number;
  /** Minimum impact power fraction if a torpedo hits immediately before reaching 100% charge. */
  readonly torpedoMinPowerFraction: number;
  /** Preset shallow running depth for test torpedoes, metres below waterline. */
  readonly torpedoRunDepthM: number;
  /** Maximum vertical depth-keeping climb/dive rate for a torpedo, m/s. */
  readonly torpedoDepthRateMps: number;
  /** Configurable hydrodynamic ejection, curved depth-transition and pitch tuning. */
  readonly torpedoTrajectory: TorpedoTrajectoryConfig;
  /** Maximum travel distance before a test torpedo expires, metres. */
  readonly torpedoMaxRangeM: number;
  /** Maximum lifetime before a test torpedo expires, seconds. */
  readonly torpedoMaxLifetimeS: number;
  /** Collision radius of a 533 mm torpedo, metres. */
  readonly torpedoRadiusM: number;
  /** Model-aligned bow torpedo tube muzzle offset in boat-local metres (+X stbd, +Z fore, +depth down). */
  readonly torpedoTubeLateralM: number;
  readonly torpedoTubeForwardM: number;
  readonly torpedoTubeDepthOffsetM: number;
  /** Model-aligned lower bow torpedo tubes (Tubes III/IV) muzzle offsets. */
  readonly lowerTorpedoTubeLateralM: number;
  readonly lowerTorpedoTubeForwardM: number;
  readonly lowerTorpedoTubeDepthOffsetM: number;
  /** Model-aligned stern torpedo tube (Tube V) muzzle offset in boat-local metres (+Z fore, +depth down). */
  readonly sternTorpedoTubeForwardM: number;
  readonly sternTorpedoTubeDepthOffsetM: number;
  /** Seconds to retain impact events in snapshots so rendering reliably consumes them. */
  readonly impactRetentionS: number;
  /** Shared surface wave buoyancy parameters for deterministic sea motion. */
  readonly seaWave: SubmarineWaveConfig;
  /** 8.8 cm SK C/35 deck gun mount configuration (ballistics, reload, limits, arcs). */
  readonly deckGun: ArtilleryMountConfig;
  readonly flak: ArtilleryMountConfig;
}

/**
 * Simplified buoyancy + planesman dive model (all values provisional gameplay tuning).
 *
 * - Main ballast `ballast` in [0, 1] floods/blows at finite rates. While the reserve
 *   buoyancy volume (sinkage 0..`reserveBuoyancyHeightM` below surfaced trim) is not yet
 *   under water, the boat settles where flooded weight equals the immersed reserve.
 * - Once fully submerged and flooded the boat is neutral; the hydroplanes (authority grows
 *   with forward speed, plus a small trim-pump share at rest) drive depth changes.
 * - The planesman follows a braking curve `v = min(vMax, sqrt(2 a_brake |e|), kp |e|)`
 *   tracked by a velocity loop, so the boat decelerates before the ordered depth.
 */
export interface DiveConfig {
  /** Keel depth of the boat surfaced at trim (Type VIIC draught, m). */
  readonly surfacedDraughtM: number;
  /** Sinkage below surfaced trim at which the reserve buoyancy volume is fully immersed. */
  readonly reserveBuoyancyHeightM: number;
  /** Net vertical acceleration of a fully blown vs. fully flooded reserve (incl. added mass). */
  readonly buoyancyAccelMps2: number;
  /** Heave damping while the hull is in the surface zone (wave radiation), 1/s. */
  readonly surfaceHeaveDampingPerS: number;
  /** Linear vertical hull drag, 1/s. */
  readonly linearDragPerS: number;
  /** Quadratic vertical hull drag, 1/m. */
  readonly quadraticDragPerM: number;

  /** Diesels declutched, hatches shut, crew at diving stations before vents open (normal dive). */
  readonly diveSetupS: number;
  /** Main ballast flood rate, fraction per second (normal / alarm dive). */
  readonly floodRatePerS: number;
  readonly crashFloodRatePerS: number;
  /** Compressed-air blow rate, fraction per second. */
  readonly blowRatePerS: number;
  /** Keel depth from which main ballast is blown when surfacing (planes bring the boat up to it). */
  readonly blowStartDepthM: number;

  /** Hydroplane vertical authority at or above `fullPlaneSpeedMps` (normal / alarm dive), m/s². */
  readonly planeAccelMps2: number;
  readonly crashPlaneAccelMps2: number;
  /** Trim-pump authority available at zero speed, m/s². */
  readonly trimAccelMps2: number;
  /** Forward speed at which the hydroplanes reach full authority. */
  readonly fullPlaneSpeedMps: number;
  /** Fraction of hydroplane authority while the casing is still above water. */
  readonly surfacePlaneFactor: number;
  /** Plane actuator slew, fraction of full deflection per second (bow / stern planes). */
  readonly bowPlaneSlewPerS: number;
  readonly sternPlaneSlewPerS: number;
  /** Stern planes check the trim swing: order reduced by this × pitch rate (deg/s). */
  readonly sternPlanePitchDampingPerDegPerS: number;

  /** Vertical speed limits, m/s (dive / alarm dive / rise). */
  readonly maxDiveRateMps: number;
  readonly maxCrashDiveRateMps: number;
  readonly maxRiseRateMps: number;
  /** Fraction of those limits available at zero forward speed (trim pumps only). */
  readonly restRateFactor: number;
  /** Deceleration the planesman plans with when approaching the ordered depth, m/s². */
  readonly brakingAccelMps2: number;
  /** Position-loop gain near the ordered depth, 1/s (sets the final approach). */
  readonly depthGainPerS: number;
  /** Velocity-loop gain, 1/s. */
  readonly verticalSpeedGainPerS: number;
  /** Depth band and residual vertical speed that count as "holding depth". */
  readonly depthToleranceM: number;
  readonly settledVerticalSpeedMps: number;
  /** Extra margin added to the braking distance before the phase reads "leveling off". */
  readonly levelOffMarginM: number;

  /** Shallowest submerged order (periscope depth): orders between 0 and this snap up to it. */
  readonly minSubmergedDepthM: number;
  /** Default ordered keel depth for an alarm dive when no deeper order exists. */
  readonly crashDiveDepthM: number;

  /** Trim angle = gain * atan(vertical / max(forward, minPitchSpeedMps)), clamped per phase. */
  readonly pitchCouplingGain: number;
  readonly minPitchSpeedMps: number;
  /** Extra bow-down trim per unit of hydroplane order (planes lead the hull), degrees. */
  readonly planePitchDeg: number;
  /** Bow-down trim added while alarm diving (forward tanks flooded first, planes hard to dive). */
  readonly crashTrimDeg: number;
  readonly maxDivePitchDeg: number;
  readonly maxCrashPitchDeg: number;
  readonly maxRisePitchDeg: number;
  /** Natural frequency of the (critically damped) trim response, rad/s. */
  readonly pitchResponseRadPerS: number;

  /** Heel per deg/s of turn rate (outward surfaced, inward when deep), degrees. */
  readonly heelPerTurnRateDeg: number;
  readonly maxHeelDeg: number;
  readonly rollResponseRadPerS: number;
}

export const DEFAULT_DIVE_CONFIG: DiveConfig = Object.freeze({
  surfacedDraughtM: 4.74,
  reserveBuoyancyHeightM: 5,
  buoyancyAccelMps2: 0.35,
  surfaceHeaveDampingPerS: 0.5,
  linearDragPerS: 0.03,
  quadraticDragPerM: 0.15,

  diveSetupS: 14,
  floodRatePerS: 1 / 25,
  crashFloodRatePerS: 1 / 10,
  blowRatePerS: 1 / 40,
  blowStartDepthM: 14,

  planeAccelMps2: 0.1,
  crashPlaneAccelMps2: 0.16,
  trimAccelMps2: 0.015,
  fullPlaneSpeedMps: 2.5,
  surfacePlaneFactor: 0.25,
  bowPlaneSlewPerS: 0.4,
  sternPlaneSlewPerS: 0.35,
  sternPlanePitchDampingPerDegPerS: 0.3,

  maxDiveRateMps: 0.75,
  maxCrashDiveRateMps: 1.3,
  maxRiseRateMps: 0.6,
  restRateFactor: 0.3,
  brakingAccelMps2: 0.03,
  depthGainPerS: 0.25,
  verticalSpeedGainPerS: 1,
  depthToleranceM: 0.3,
  settledVerticalSpeedMps: 0.05,
  levelOffMarginM: 1,

  minSubmergedDepthM: 13,
  crashDiveDepthM: 20,

  pitchCouplingGain: 0.5,
  minPitchSpeedMps: 2.5,
  planePitchDeg: 1.5,
  crashTrimDeg: 6,
  maxDivePitchDeg: 7,
  maxCrashPitchDeg: 12,
  maxRisePitchDeg: 6,
  pitchResponseRadPerS: 0.5,

  heelPerTurnRateDeg: 0.8,
  maxHeelDeg: 3,
  rollResponseRadPerS: 0.8,
});

/**
 * Type VIIC propulsion. Masses, installed power and top speeds come from `TYPE_VIIC`
 * (documented); everything below is gameplay tuning. Order speeds follow Silent Hunter III's
 * idea of regimes, not linear fractions, and differ between diesel and electric drive.
 */
export const DEFAULT_PROPULSION_CONFIG: PropulsionConfig = Object.freeze({
  boat: TYPE_VIIC,
  dieselMaxRpm: 470,
  propulsiveEfficiency: 0.5,
  asternThrustFactor: 0.65,
  reversalDwellS: 2,
  diesel: Object.freeze({
    spinUpRpmPerS: 22,
    spinDownRpmPerS: 35,
    orderSpeedKn: Object.freeze({
      backEmergency: -3.8,
      backStandard: -3.2,
      backOneThird: -2.5,
      backSlow: -1.5,
      allStop: 0,
      aheadSlow: 5,
      aheadOneThird: 8,
      aheadStandard: 11,
      aheadFull: 14.5,
      aheadFlank: TYPE_VIIC.maxSpeedSurfacedKn,
    }),
  }),
  electric: Object.freeze({
    spinUpRpmPerS: 30,
    spinDownRpmPerS: 45,
    orderSpeedKn: Object.freeze({
      backEmergency: -3.5,
      backStandard: -2.5,
      backOneThird: -1.8,
      backSlow: -1,
      allStop: 0,
      aheadSlow: 2,
      aheadOneThird: 3.5,
      aheadStandard: 5,
      aheadFull: 6.5,
      aheadFlank: TYPE_VIIC.maxSpeedSubmergedKn,
    }),
  }),
  linearDragNPerMps: 6000,
  asternDragFactor: 1.3,
  addedMassFraction: 0.1,
  turnDragFactor: 0.17,
  restSpeedMps: 0.05,
  implodedBrakeMps2: 0.9,
});

/** Waypoints count as reached within 200 m: more than the largest turning radius (180 m). */
export const DEFAULT_ROUTE_CONFIG: RouteConfig = Object.freeze({
  arrivalRadiusM: 200,
  maxWaypoints: 32,
});

/** Non-omniscient player convoy contact detection, dead-reckoning & uncertainty defaults. */
export const DEFAULT_CONVOY_CONTACT_CONFIG: ConvoyContactConfig = Object.freeze({
  visualSightingRangeM: 4500,
  periscopeSightingFactor: 0.85,
  minVisibilityFactor: 0.55,
  minPeriscopeExtension: 0.7,
  visualBaseUncertaintyM: 180,
  radioBaseUncertaintyM: 500,
  lostBaseUncertaintyM: 250,
  uncertaintyGrowthMps: 2.0,
  maxUncertaintyRadiusM: 4500,
  maxDeadReckonAgeS: 1800,
  contactRetentionAfterLostS: 3600,
});

/** Automatic convoy navigation defaults (safe standoff, throttled intercept recalculation). */
export const DEFAULT_CONVOY_AUTOPILOT_CONFIG: ConvoyAutopilotConfig = Object.freeze({
  contacts: DEFAULT_CONVOY_CONTACT_CONFIG,
  arrivalDistanceM: 1200,
  vesselSafetyClearanceM: 550,
  estimatedArrivalDistanceM: 450,
  standoffOffsetM: 1050,
  recalculateIntervalS: 3.0,
  minRepathShiftM: 75,
  maxInterceptLeadS: 600,
  minClosingSpeedMps: 0.5,
});

/** Type VIIC steering (gameplay tuning: the sources give no turning data). */
export const DEFAULT_STEERING_CONFIG: SteeringConfig = Object.freeze({
  maxRudderDeg: 35,
  rudderRateDegPerS: 5,
  turningDiameterSurfacedM: 320,
  turningDiameterSubmergedM: 360,
  yawResponseLengths: 1,
  minYawResponseS: 4,
  maxYawResponseS: 30,
  propWashSpeedMps: 2,
  fullRudderDriftDeg: 6,
  swayResponseS: 5,
  autopilotMaxRudderDeg: 30,
  autopilotHeadingGainPerS: 0.12,
  autopilotBrakeFraction: 0.35,
  autopilotRateGainPerS: 0.5,
});

/** Centralized balance parameters for finite torpedo inventory, tubes and automatic reload. */
export interface TorpedoArmamentConfig {
  /** Number of independent forward torpedo tubes (Type VII-C: 4 bow tubes I–IV). */
  readonly bowTubeCount: number;
  /** Bow torpedoes loaded into tubes at patrol start (capped by `bowTubeCount`). */
  readonly initialLoadedBow: number;
  /** Additional bow torpedoes stored in forward reserve racks at patrol start. */
  readonly initialBowReserve: number;
  /** Global minimum interval between consecutive torpedo launches, seconds. */
  readonly minLaunchIntervalS: number;
  /** Duration a firing tube remains in `FIRING` state while the torpedo clears the bore, seconds. */
  readonly firingDurationS: number;
  /** Simulation time to reload one torpedo from reserve into an empty tube, seconds. */
  readonly reloadDurationS: number;
  /** Maximum tubes that can reload simultaneously per torpedo room bank. */
  readonly maxConcurrentReloads: number;
  /** Maximum keel depth (metres) for torpedo operations (blocked at depths >= this value). */
  readonly maxOperationalDepthM: number;
}

/** Configurable hydrodynamic trajectory, tube ejection and depth-keeping tuning for torpedoes. */
export interface TorpedoTrajectoryConfig {
  /** Distance along the tube bore axis until the torpedo clears the muzzle rails (m). */
  readonly ejectionClearanceM: number;
  /** Maximum duration of the initial tube-ejection phase (s). */
  readonly ejectionDurationS: number;
  /** Hard minimum safe water depth below the waterline so torpedoes never breach into air (m). */
  readonly minSafeDepthM: number;
  /** Depth margin below `minSafeDepthM` across which upward pitch is smoothly suppressed (m). */
  readonly surfaceSafetyBufferM: number;
  /** Maximum bow-up hydrodynamic pitch angle during depth ascent, degrees. */
  readonly maxAscentPitchDeg: number;
  /** Maximum bow-down hydrodynamic pitch angle during depth descent, degrees. */
  readonly maxDivePitchDeg: number;
  /** First-order hydrodynamic pitch response rate k_p (1/s). */
  readonly pitchResponsePerS: number;
  /** Maximum pitch angular slew rate to prevent abrupt direction changes (deg/s). */
  readonly maxPitchRateDegPerS: number;
  /**
   * Depth-to-vertical-speed gain k_d (1/s). Keeping `depthGainPerS <= pitchResponsePerS / 4`
   * guarantees a critically/overdamped approach with zero sinusoidal oscillation or overshoot.
   */
  readonly depthGainPerS: number;
  /** Depth error tolerance to settle from `ADJUSTING_DEPTH` into `CRUISING` (m). */
  readonly depthSettleToleranceM: number;
  /** Pitch angle tolerance to settle from `ADJUSTING_DEPTH` into `CRUISING` (deg). */
  readonly pitchSettleToleranceDeg: number;
  /** Vertical speed tolerance to settle from `ADJUSTING_DEPTH` into `CRUISING` (m/s). */
  readonly verticalSpeedSettleMps: number;
  /** Maximum internal integration substep for FPS-independent curved trajectories (s). */
  readonly maxSubstepS: number;
}

export const DEFAULT_TORPEDO_TRAJECTORY_CONFIG: TorpedoTrajectoryConfig = Object.freeze({
  ejectionClearanceM: 7.2,
  ejectionDurationS: 1.35,
  minSafeDepthM: 0.8,
  surfaceSafetyBufferM: 0.9,
  maxAscentPitchDeg: 15,
  maxDivePitchDeg: 13,
  pitchResponsePerS: 2.2,
  maxPitchRateDegPerS: 22,
  depthGainPerS: 0.46,
  depthSettleToleranceM: 0.14,
  pitchSettleToleranceDeg: 0.85,
  verticalSpeedSettleMps: 0.08,
  maxSubstepS: 1 / 60,
});

export const DEFAULT_TORPEDO_ARMAMENT_CONFIG: TorpedoArmamentConfig = Object.freeze({
  bowTubeCount: 4,
  initialLoadedBow: 4,
  initialBowReserve: 8,
  minLaunchIntervalS: 2.0,
  firingDurationS: 0.95,
  reloadDurationS: 35,
  maxConcurrentReloads: 1,
  maxOperationalDepthM: 20,
});

export const DEFAULT_SUBMARINE_CONFIG: SubmarineConfig = Object.freeze({
  maxSpeedSurfacedMps: TYPE_VIIC.maxSpeedSurfacedKn * MPS_PER_KNOT,
  maxSpeedSubmergedMps: TYPE_VIIC.maxSpeedSubmergedKn * MPS_PER_KNOT,
  maxReverseSpeedMps: 2.0,
  propulsion: DEFAULT_PROPULSION_CONFIG,
  steering: DEFAULT_STEERING_CONFIG,
  route: DEFAULT_ROUTE_CONFIG,
  convoyAutopilot: DEFAULT_CONVOY_AUTOPILOT_CONFIG,

  maxDepthM: 220,
  dive: DEFAULT_DIVE_CONFIG,
  pressurePhysics: DEFAULT_PRESSURE_PHYSICS,
  pressureHull: DEFAULT_PRESSURE_HULL_CONFIG,
  seabedCollision: DEFAULT_SEABED_COLLISION_CONFIG,
  bathymetry: DEFAULT_BATHYMETRY_CONFIG,

  periscopeDepthMinM: 11,
  periscopeDepthMaxM: 14,
  periscopeExtendRatePerS: 0.35,

  torpedoDoorRatePerS: 0.38,
  torpedoDoorOpenDurationS: 2.6,
  torpedoDoorCloseDurationS: 2.5,
  maxTorpedoOperationalDepth: DEFAULT_TORPEDO_ARMAMENT_CONFIG.maxOperationalDepthM,
  initialTorpedoes:
    DEFAULT_TORPEDO_ARMAMENT_CONFIG.initialLoadedBow +
    DEFAULT_TORPEDO_ARMAMENT_CONFIG.initialBowReserve,
  initialSternTorpedoes: 1,
  torpedoLaunchCooldownS: DEFAULT_TORPEDO_ARMAMENT_CONFIG.minLaunchIntervalS,
  torpedoArmament: DEFAULT_TORPEDO_ARMAMENT_CONFIG,
  torpedoCruiseSpeedMps: 18,
  torpedoEjectSpeedMps: 4.5,
  torpedoAccelerationMps2: 2.4,
  torpedoPowerRampS: 6.0,
  torpedoMinPowerFraction: 0.35,
  torpedoRunDepthM: 3.2,
  torpedoDepthRateMps: 3.2,
  torpedoTrajectory: DEFAULT_TORPEDO_TRAJECTORY_CONFIG,
  torpedoMaxRangeM: 1800,
  torpedoMaxLifetimeS: 95,
  torpedoRadiusM: 0.27,
  torpedoTubeLateralM: 0.31,
  torpedoTubeForwardM: 29.55,
  torpedoTubeDepthOffsetM: 1.35,
  lowerTorpedoTubeLateralM: 0.23,
  lowerTorpedoTubeForwardM: 28.92,
  lowerTorpedoTubeDepthOffsetM: 2.7,
  sternTorpedoTubeForwardM: -31.85,
  sternTorpedoTubeDepthOffsetM: 1.77,
  impactRetentionS: 10,
  seaWave: DEFAULT_SUBMARINE_WAVE_CONFIG,
  deckGun: DEFAULT_DECK_GUN_CONFIG,
  flak: DEFAULT_FLAK_CONFIG,
});

/** Abstract gameplay damage rules for surface ships (presentation lives in `src/rendering/naval`). */
export interface ShipDamageConfig {
  /** Seconds a mortally damaged ship stays afloat (and targetable) before it founders, per class. */
  readonly founderS: Readonly<Record<ShipClass, number>>;
  /** Share of the remaining afloat time each further hit removes while the ship founders. */
  readonly extraHitFounderCut: number;
  /**
   * Seconds a `sunk` vessel stays in the snapshot (lets the sinking presentation finish)
   * before the simulation removes it and records it in `SimulationSnapshot.wrecks`.
   */
  readonly wreckRetentionS: number;
}

export const DEFAULT_SHIP_DAMAGE_CONFIG: ShipDamageConfig = Object.freeze({
  founderS: Object.freeze({
    merchantCargo: 130,
    gClassDestroyer: 68,
    tribalClassDestroyer: 78,
  }),
  extraHitFounderCut: 0.3,
  wreckRetentionS: 90,
});

/**
 * Balance of the sectional structural damage model (`structuralDamage.ts`). Hull layouts
 * (sections, joints, components) live per class in `vesselClasses.ts`; these values set how
 * hits, flooding, fire and girder fatigue play out. All provisional.
 */
export interface StructuralDamageConfig {
  /** Integrity a nominal full-power torpedo removes from the struck section (before strength). */
  readonly torpedoSectionDamage: number;
  /** Same for a nominal 1.0-power shell hit (much smaller, mostly topside). */
  readonly shellSectionDamage: number;
  /** Blast radius along the hull within which neighbouring sections share the damage, m. */
  readonly blastRadiusM: number;
  /** Share of the struck-section damage a neighbour takes at zero distance. */
  readonly neighbourDamageShare: number;
  /** Hull girder strength a full-power torpedo removes from a joint right at the hit. */
  readonly torpedoGirderDamage: number;
  /** Distance from the hit over which joints feel the girder blow, m. */
  readonly girderRadiusM: number;
  /** Excess damage through crushed frames transferred to the struck section's adjacent joints. */
  readonly crushedFrameGirderFactor: number;
  /** Girder blow multiplier for a detonation under the keel (depth >= draught x this ratio). */
  readonly underKeelGirderFactor: number;
  readonly underKeelDepthRatio: number;
  /** Flooding rate (fraction of section capacity per second) of a full-power torpedo breach. */
  readonly torpedoFloodRatePerS: number;
  /** Flooding rate of a shell waterline hole. */
  readonly shellFloodRatePerS: number;
  /** Highest flooding rate a section can reach, 1/s. */
  readonly maxFloodRatePerS: number;
  /** Damage control: flooding-rate decay per second, scaled by the section's remaining integrity. */
  readonly shoringPerS: number;
  /** Section integrity at or below which plating is too shredded for crew shoring to slow leaks. */
  readonly shoringFailureIntegrity: number;
  /** Initial blast inrush equivalent seconds of inflow applied immediately when a breach opens. */
  readonly breachInitialInrushS: number;
  /** Minimum inflow rate maintained in breached/open sections once the vessel is DOOMED, 1/s. */
  readonly doomedMinFloodRatePerS: number;
  /** Minimum flooding fraction in a breached section before projected bulkhead failure confirms DOOMED. */
  readonly doomedConfirmFlooding: number;
  /** Buoyancy margin at or below which a surviving vessel is classified as CRITICAL. */
  readonly criticalBuoyancyMargin: number;
  /** Projected equilibrium buoyancy margin at or below which a surviving vessel is CRITICAL. */
  readonly criticalProjectedBuoyancyMargin: number;
  /** Displacement-weighted hull integrity at or below which a surviving vessel is CRITICAL. */
  readonly criticalIntegrity: number;
  /** List angle (deg) at or above which a surviving vessel is CRITICAL. */
  readonly criticalListDeg: number;
  /** Section fire intensity at or above which a surviving vessel is CRITICAL. */
  readonly criticalFire: number;
  /** Weakest girder joint strength at or below which a surviving vessel is CRITICAL. */
  readonly criticalJointStrength: number;
  /** Sections below this integrity no longer hold their bulkheads (water spills onward). */
  readonly bulkheadFailIntegrity: number;
  /** Flooding level above which water spills over failed bulkheads. */
  readonly spillThreshold: number;
  /** Spill flow per second per unit of flooding difference across a failed bulkhead. */
  readonly spillRatePerS: number;
  /** Flooding rate of sections open to the sea after the hull breaks. */
  readonly brokenFloodRatePerS: number;
  /** Maximum flood inflow through submerged deck openings on a terminal hull, 1/s. */
  readonly deckFloodRatePerS: number;
  /** Depth of a deck opening below the surface for full downflooding, m. */
  readonly deckFloodDepthM: number;
  /** Maximum persistent model-space impact scars per section. */
  readonly maxBreachSitesPerSection: number;
  /** Nearby impacts on the same side share one scar within this longitudinal distance, m. */
  readonly breachMergeDistanceM: number;
  /** Fire added by a torpedo in a fuel/machinery section and elsewhere. */
  readonly torpedoFireFuel: number;
  readonly torpedoFireOther: number;
  /** Fire added per shell hit (scaled by power). */
  readonly shellFire: number;
  /** Natural fire decay and integrity burned per second at full fire. */
  readonly fireDecayPerS: number;
  readonly fireDamagePerS: number;
  /** Fire above this level spreads to neighbours at `fireSpreadPerS`. */
  readonly fireSpreadThreshold: number;
  readonly fireSpreadPerS: number;
  /** Flooding above this level drowns a section's fire. */
  readonly fireDrownFlooding: number;
  /** Joints weaker than this fatigue under uneven flooding loads. */
  readonly fatigueBelow: number;
  /** Girder strength lost per second per unit of bending load on a weakened joint. */
  readonly fatigueRatePerS: number;
  /** Component health lost per unit of section damage. */
  readonly componentVulnerability: number;
  /** Component health below which it is `damaged` / `destroyed`. */
  readonly componentDamagedBelow: number;
  readonly componentDestroyedBelow: number;
  /** Health a torpedo in a machinery section knocks off every propulsion component (shock). */
  readonly machineryShock: number;
  /** Propulsion components in a section flooded above this level stop working. */
  readonly machineryDrownFlooding: number;
  /** Propulsion factor below which the ship is dead in the water. */
  readonly immobilizedBelow: number;
  /** Steering factor of a ship whose steering gear is destroyed (jammed rudder, screws only). */
  readonly jammedSteeringFactor: number;
  /** Bow flooding speed penalty at a fully flooded bow (drag of a trimmed, holed bow). */
  readonly bowFloodDragPenalty: number;
  /** Hull-wide flooding speed & acceleration penalty as reserve buoyancy is consumed. */
  readonly floodSpeedDragPenalty: number;
  /** Peak trim and list from flooding (before capsizing), degrees. */
  readonly maxTrimDeg: number;
  readonly maxListDeg: number;
  /** List at which the ship capsizes (loss of stability), degrees. */
  readonly capsizeListDeg: number;
  /** Below this buoyancy margin, list grows (free surface, loss of stability). */
  readonly stabilityLossMargin: number;
  /** The crew breaks off and withdraws below these buoyancy margin / combat effectiveness levels. */
  readonly withdrawMargin: number;
  readonly withdrawEffectiveness: number;
  /** Section integrity below which the weapons sited in it are knocked out. */
  readonly weaponLostIntegrity: number;
  /** Afloat-time factors (x the class founder time) by cause of loss. */
  readonly founderFactorBroken: number;
  readonly founderFactorFlooded: number;
  readonly founderFactorCapsize: number;
}

export const DEFAULT_STRUCTURAL_DAMAGE_CONFIG: StructuralDamageConfig = Object.freeze({
  torpedoSectionDamage: 0.92,
  shellSectionDamage: 0.07,
  blastRadiusM: 14,
  neighbourDamageShare: 0.6,
  torpedoGirderDamage: 0.7,
  girderRadiusM: 14,
  crushedFrameGirderFactor: 1.15,
  underKeelGirderFactor: 1.6,
  underKeelDepthRatio: 0.95,
  torpedoFloodRatePerS: 0.028,
  shellFloodRatePerS: 0.0035,
  maxFloodRatePerS: 0.06,
  shoringPerS: 0.012,
  shoringFailureIntegrity: 0.16,
  breachInitialInrushS: 2.0,
  doomedMinFloodRatePerS: 0.014,
  doomedConfirmFlooding: 0.45,
  criticalBuoyancyMargin: 0.48,
  criticalProjectedBuoyancyMargin: 0.3,
  criticalIntegrity: 0.62,
  criticalListDeg: 11,
  criticalFire: 0.52,
  criticalJointStrength: 0.35,
  bulkheadFailIntegrity: 0.3,
  spillThreshold: 0.8,
  spillRatePerS: 0.02,
  brokenFloodRatePerS: 0.05,
  deckFloodRatePerS: 0.04,
  deckFloodDepthM: 1.5,
  maxBreachSitesPerSection: 2,
  breachMergeDistanceM: 2.5,
  torpedoFireFuel: 0.75,
  torpedoFireOther: 0.35,
  shellFire: 0.18,
  fireDecayPerS: 0.004,
  fireDamagePerS: 0.0025,
  fireSpreadThreshold: 0.6,
  fireSpreadPerS: 0.006,
  fireDrownFlooding: 0.75,
  fatigueBelow: 0.6,
  fatigueRatePerS: 0.01,
  componentVulnerability: 1.15,
  componentDamagedBelow: 0.6,
  componentDestroyedBelow: 0.18,
  machineryShock: 0.3,
  machineryDrownFlooding: 0.55,
  immobilizedBelow: 0.15,
  jammedSteeringFactor: 0.12,
  bowFloodDragPenalty: 0.55,
  floodSpeedDragPenalty: 0.52,
  maxTrimDeg: 9,
  maxListDeg: 14,
  capsizeListDeg: 38,
  stabilityLossMargin: 0.25,
  withdrawMargin: 0.45,
  withdrawEffectiveness: 0.45,
  weaponLostIntegrity: 0.3,
  founderFactorBroken: 0.6,
  founderFactorFlooded: 1,
  founderFactorCapsize: 0.8,
});

/** Sectional hull motion. SI units except where a field explicitly uses degrees. */
export const HULL_DYNAMICS_TUNING = Object.freeze({
  maxStepS: 1 / 30,
  topHeightM: 23,
  submergeMarginM: 0.4,
  descentAccelMps2: 0.55,
  waterDragPerM: 0.12,
  heaveOmega: 0.7,
  attitudeOmega: 0.55,
  damping: 0.9,
  maxAfloatTrimDeg: 16,
  maxAfloatListDeg: 25,
  plungeTrimDeg: 48,
  plungeDepthM: 12,
  hingeDeg: 12,
  hingeBuildS: 3,
  brokenPlungeDeg: 65,
  capsizeRollDeg: 120,
  separationSpeedMps: 1.5,
  separationDragPerS: 0.15,
  bedDragPerS: 1.5,
  bedSettleDeg: 1,
  bedSettleDegPerS: 0.4,
  pivotTauS: 1.5,
  kickHeaveMps: 0.9,
  kickRollRadPerS: 0.16,
  kickPitchRadPerS: 0.05,
  creakIntervalS: 6,
});

/** Shared tuning for enemy encounters (`encounters.ts`); scenarios override per encounter. */
export interface EncounterTuning {
  /** Simulated delay between the incident and the report reaching responders, s. */
  readonly responseDelayS: number;
  /**
   * Confidence of the abstract incident report in [0, 1]. Kept below the FSM encounter
   * threshold so responders investigate (`ALERT`) rather than treat it as a confirmed contact.
   */
  readonly reportConfidence: number;
  /** Radius of the deterministic error applied to the reported incident datum, m. */
  readonly datumErrorM: number;
  /** Seconds the report keeps being offered to a responder that has not taken it up. */
  readonly acknowledgeTimeoutS: number;
  /** Enables abstract enemy perception when the report reaches responders. */
  readonly enablePerceptionOnActivation: boolean;
}

export const DEFAULT_ENCOUNTER_TUNING: EncounterTuning = Object.freeze({
  responseDelayS: 6,
  reportConfidence: 0.6,
  datumErrorM: 90,
  acknowledgeTimeoutS: 20,
  enablePerceptionOnActivation: true,
});

/**
 * Dynamic destroyer gunnery accuracy & progressive target acquisition tuning (pure TypeScript).
 * All balance values live here so tuning never scatters across combat or AI code.
 */
export interface NavalCombatAccuracyConfig {
  /** Progressive acquisition build rate under clean visual contact, 1/s. */
  readonly acquisitionGainPerS: number;
  /** Extra acquisition jump when an active salvo's fall of shot is observed. */
  readonly acquisitionSalvoBonus: number;
  /** Range below which optical rangefinding acquires faster, m. */
  readonly closeRangeBoostM: number;
  /** Progressive acquisition decay rate when visual contact is lost, 1/s. */
  readonly acquisitionDecayPerS: number;
  /** Acquisition erosion per second caused by aggressive submarine manoeuvring. */
  readonly maneuverErosionPerS: number;
  /** Acquisition progress thresholds for discrete stages. */
  readonly bracketingThreshold: number;
  readonly trackingThreshold: number;
  readonly lockedThreshold: number;
  /** Exponential smoothing rate for the fire-control director's estimated target velocity, 1/s. */
  readonly velocitySmoothRatePerS: number;
  /** Minimum 1-sigma vertical dispersion at target plane, m (prevents infallible 100% hits). */
  readonly minSigmaVerticalM: number;
  /** Minimum 1-sigma lateral dispersion at target plane, m. */
  readonly minSigmaLateralM: number;
  /** Base 1-sigma vertical dispersion at close range before modifiers, m. */
  readonly baseSigmaVerticalM: number;
  /** Base 1-sigma lateral dispersion at close range before modifiers, m. */
  readonly baseSigmaLateralM: number;
  /** Additional 1-sigma vertical dispersion per km of range, m/km. */
  readonly verticalSigmaPerKmM: number;
  /** Additional 1-sigma lateral dispersion per km of range, m/km. */
  readonly lateralSigmaPerKmM: number;
  /** Dispersion multiplier on initial contact (first salvos bracket wider). */
  readonly initialContactSpreadMult: number;
  /** Dispersion multiplier at full LOCKED acquisition. */
  readonly lockedSpreadMult: number;
  /** Close-range reference distance (highest precision band), m. */
  readonly closeRangeM: number;
  /** Distance scale over which range accuracy falls off, m. */
  readonly rangeFalloffM: number;
  /** Hard balance caps on estimated hit probability (never infallible, never zero when in range). */
  readonly maxHitProbabilityCap: number;
  readonly minHitProbabilityFloor: number;
  /** Minimum visibility multiplier affecting gunnery optics in poor weather/night. */
  readonly minVisibilityFactor: number;
  /** Maximum sea-state spread penalty in rough weather/squalls. */
  readonly maxSeaStatePenalty: number;
  /** Maximum penalty for high target forward speed. */
  readonly maxTargetSpeedPenalty: number;
  /** Maximum penalty for active evasive turning / acceleration. */
  readonly maxTargetManeuverPenalty: number;
  /** Penalty while the submarine is actively diving / awash (reduced exposed silhouette). */
  readonly targetDivingPenalty: number;
  /** Maximum accuracy penalty on a heavily damaged / listing / burning destroyer. */
  readonly maxAttackerDamagePenalty: number;
  /** Continuous surface exposure duration (s) to reach full exposure tightening bonus. */
  readonly exposureFullBonusS: number;
  /** Maximum dispersion reduction fraction from sustained player exposure on the surface. */
  readonly exposureMaxBonus: number;
  /** Difficulty multipliers on dispersion (higher = wider / more forgiving). */
  readonly difficultySpreadScale: Readonly<Record<'forgiving' | 'standard' | 'intense', number>>;
  /** Difficulty multipliers on acquisition buildup rate. */
  readonly difficultyGainScale: Readonly<Record<'forgiving' | 'standard' | 'intense', number>>;
  /** Difficulty multipliers on velocity lead accuracy. */
  readonly difficultyLeadScale: Readonly<Record<'forgiving' | 'standard' | 'intense', number>>;
}

export const DEFAULT_NAVAL_COMBAT_ACCURACY_CONFIG: NavalCombatAccuracyConfig = Object.freeze({
  acquisitionGainPerS: 0.068,
  acquisitionSalvoBonus: 0.065,
  closeRangeBoostM: 700,
  acquisitionDecayPerS: 0.085,
  maneuverErosionPerS: 0.055,
  bracketingThreshold: 0.24,
  trackingThreshold: 0.56,
  lockedThreshold: 0.82,
  velocitySmoothRatePerS: 0.45,
  minSigmaVerticalM: 1.05,
  minSigmaLateralM: 2.3,
  baseSigmaVerticalM: 1.75,
  baseSigmaLateralM: 5.2,
  verticalSigmaPerKmM: 5.8,
  lateralSigmaPerKmM: 13.5,
  initialContactSpreadMult: 2.25,
  lockedSpreadMult: 0.48,
  closeRangeM: 450,
  rangeFalloffM: 1250,
  maxHitProbabilityCap: 0.82,
  minHitProbabilityFloor: 0.02,
  minVisibilityFactor: 0.36,
  maxSeaStatePenalty: 0.34,
  maxTargetSpeedPenalty: 0.24,
  maxTargetManeuverPenalty: 0.52,
  targetDivingPenalty: 0.4,
  maxAttackerDamagePenalty: 0.62,
  exposureFullBonusS: 32,
  exposureMaxBonus: 0.26,
  difficultySpreadScale: Object.freeze({ forgiving: 1.48, standard: 1.0, intense: 0.72 }),
  difficultyGainScale: Object.freeze({ forgiving: 0.72, standard: 1.0, intense: 1.32 }),
  difficultyLeadScale: Object.freeze({ forgiving: 0.68, standard: 1.0, intense: 1.18 }),
});

/** Configurable consequences of direct enemy gunfire, near-misses and depth charges on the submarine. */
export interface SubmarineCombatDamageConfig {
  /** Health threshold below which a subsystem enters `damaged` state. */
  readonly damagedThreshold: number;
  /** Health threshold below which a subsystem enters `critical` state. */
  readonly criticalThreshold: number;
  /** Health threshold at or below which a subsystem enters `inoperative` state. */
  readonly inoperativeThreshold: number;
  /** Base flooding jump on a hull/midships direct hit. */
  readonly baseFloodingJump: number;
  /** Extra flooding jump multiplier on waterline strikes. */
  readonly waterlineFloodingMult: number;
  /** Persistent leak rate added per hull breach, flooding fraction / s. */
  readonly breachLeakRatePerS: number;
  /** Extra leak rate multiplier on waterline breaches. */
  readonly waterlineLeakMult: number;
  /** Maximum total leak rate from cumulative breaches, flooding fraction / s. */
  readonly maxLeakRatePerS: number;
  /** Depth (m) over which hydrostatic pressure doubles leak ingress rate. */
  readonly leakPressureDepthM: number;
  /** Emergency crew leak containment decay rate per second (partially slows minor leaks). */
  readonly leakContainmentPerS: number;
  /** Engine health lost on stern/midships direct hit. */
  readonly engineHitPenalty: number;
  /** Electric motor health lost on stern/depth-charge concussion. */
  readonly electricMotorHitPenalty: number;
  /** Battery health lost on midships/waterline/depth-charge shock. */
  readonly batteryHitPenalty: number;
  /** Steering gear / rudder health lost on stern direct hit. */
  readonly steeringHitPenalty: number;
  /** Diving system & watertightness health lost on bow/midships/waterline hit. */
  readonly divingHitPenalty: number;
  /** Periscope/optics health lost on conning-tower direct hit. */
  readonly periscopeHitPenalty: number;
  /** Hydrophone array health lost on bow/depth-charge shock. */
  readonly hydrophoneHitPenalty: number;
  /** Torpedo tube mechanism health lost on bow/stern direct hit or concussion. */
  readonly torpedoTubeHitPenalty: number;
  /** Electrical distribution system health lost on midships/tower/depth-charge shock. */
  readonly electricalHitPenalty: number;
  /** Structural stress jump on any direct shell strike. */
  readonly hitStressSpike: number;
  /** Hull integrity & flooding reduction factor for superficial external element hits. */
  readonly externalHitHullFactor: number;
  /** Maximum horizontal distance (m) at which a shell water impact registers as a near-miss. */
  readonly nearMissRadiusM: number;
  /** Peak structural stress spike on an adjacent near-miss shell detonation. */
  readonly nearMissMaxStress: number;
  /** Peak hull integrity loss on a point-blank near-miss shell water detonation. */
  readonly nearMissMaxHullDamage: number;
  /** Topside fire intensity added on a direct surface hit. */
  readonly fireAddPerHit: number;
  /** Passive fire containment rate while surfaced, 1/s. */
  readonly fireDecaySurfacedPerS: number;
  /** Hull integrity drain per second at full fire intensity while burning on surface. */
  readonly fireHullDrainPerS: number;
  /** Minimum propulsion power floor when engines are damaged (drops to 0 when inoperative). */
  readonly minEnginePowerFloor: number;
  /** Minimum steering authority floor when rudders are damaged. */
  readonly minSteeringAuthorityFloor: number;
  /** Emergency hand-steering authority when rudders are inoperative. */
  readonly inoperativeSteeringFloor: number;
  /** Minimum ballast flood/blow speed factor when diving systems are damaged. */
  readonly minBallastRateFloor: number;
  /** Configurable factor controlling how strongly watertightness/hull damage reduces safe depth margin. */
  readonly pressureSafetyMarginImpact: number;
  /** Maximum persistent visual scars tracked on the submarine hull/tower. */
  readonly maxScars: number;
}

export const DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG: SubmarineCombatDamageConfig = Object.freeze({
  damagedThreshold: 0.78,
  criticalThreshold: 0.4,
  inoperativeThreshold: 0.1,
  baseFloodingJump: 0.08,
  waterlineFloodingMult: 1.75,
  breachLeakRatePerS: 0.0075,
  waterlineLeakMult: 1.9,
  maxLeakRatePerS: 0.045,
  leakPressureDepthM: 85,
  leakContainmentPerS: 0,
  engineHitPenalty: 0.22,
  electricMotorHitPenalty: 0.24,
  batteryHitPenalty: 0.22,
  steeringHitPenalty: 0.24,
  divingHitPenalty: 0.2,
  periscopeHitPenalty: 0.28,
  hydrophoneHitPenalty: 0.26,
  torpedoTubeHitPenalty: 0.24,
  electricalHitPenalty: 0.24,
  hitStressSpike: 0.22,
  externalHitHullFactor: 0.45,
  nearMissRadiusM: 28,
  nearMissMaxStress: 0.18,
  nearMissMaxHullDamage: 0.035,
  fireAddPerHit: 0.34,
  fireDecaySurfacedPerS: 0.018,
  fireHullDrainPerS: 0.0022,
  minEnginePowerFloor: 0.28,
  minSteeringAuthorityFloor: 0.38,
  inoperativeSteeringFloor: 0.14,
  minBallastRateFloor: 0.42,
  pressureSafetyMarginImpact: 0.35,
  maxScars: 12,
});

/**
 * Naval artillery balance (`navalArtillery.ts`). Enemy destroyer batteries use 3D ballistic
 * projectiles, dynamic accuracy, progressive target acquisition and 3D hull/tower collisions.
 */
export interface NavalArtilleryConfig {
  /** Deterministic seed for dispersion and reload jitter. */
  readonly seed: number;
  /** Enemy main battery shell caliber, mm (120 mm = Royal Navy QF 4.7-inch). */
  readonly caliberMm: number;
  /** Enemy 4.7-inch ballistic muzzle velocity, m/s. */
  readonly muzzleVelocityMps: number;
  /** Enemy 4.7-inch quadratic aerodynamic drag coefficient, 1/m. */
  readonly dragCoeffPerM: number;
  /** Relative shell impact power (1.0 = standard 4.7-inch HE shell). */
  readonly shellPower: number;
  /** Mount training (traverse) rate, deg/s. */
  readonly trainRateDegPerS: number;
  /** Barrel elevation rate, deg/s. */
  readonly elevationRateDegPerS: number;
  /** Maximum barrel elevation, deg. */
  readonly maxElevationDeg: number;
  /** A mount fires only once trained within this error, deg. */
  readonly aimToleranceDeg: number;
  /** Seconds between shots of one mount, plus up to `reloadJitterS`. */
  readonly reloadS: number;
  readonly reloadJitterS: number;
  /** Per-mount offset of the first shot so mounts do not fire in lockstep, s. */
  readonly staggerS: number;
  /** Visible training time after the battery engages before anyone may fire, s. */
  readonly firstShotDelayS: number;
  readonly minRangeM: number;
  readonly maxRangeM: number;
  /** Mean shell speed used for legacy fallback arcs, m/s. */
  readonly shellSpeedMps: number;
  readonly minFlightS: number;
  readonly maxFlightS: number;
  /** Visual arc apex per second squared of flight (legacy fallback), m/s^2. */
  readonly arcApexPerS2: number;
  /** Legacy dispersion parameters kept for compatibility. */
  readonly dispersionBaseM: number;
  readonly dispersionPerM: number;
  readonly rangeSpreadFactor: number;
  readonly lateralSpreadFactor: number;
  readonly bracketDecay: number;
  readonly minBracketFactor: number;
  /** A target estimate jumping farther than this degrades acquisition & restarts bracketing, m. */
  readonly retargetResetM: number;
  /** Minimum visual perception signal needed to lay guns on a contact. */
  readonly minVisualSignal: number;
  /** Deepest keel depth at which shells can strike the submarine (casing/tower exposed), m. */
  readonly maxHittableKeelDepthM: number;
  /** Submarine hull half-extents (m) used for legacy footprint fallback & hit margin. */
  readonly submarineHalfLengthM: number;
  readonly submarineHalfBeamM: number;
  readonly hitMarginM: number;
  /** Base hull integrity removed by one direct 4.7-inch shell hit on the surfaced submarine. */
  readonly hullHitDamage: number;
  /** A torpedo/shell hit within this distance (along the hull) disables a mount, m. */
  readonly mountDisableRadiusM: number;
  /** Seconds artillery events stay in the snapshot (renderers must never miss one). */
  readonly eventRetentionS: number;
  readonly maxShells: number;
  readonly maxEvents: number;
  /** Dynamic accuracy & progressive target acquisition balance. */
  readonly accuracy: NavalCombatAccuracyConfig;
  /** Submarine combat damage & system fault consequences. */
  readonly submarineDamage: SubmarineCombatDamageConfig;
}

export const DEFAULT_NAVAL_ARTILLERY_CONFIG: NavalArtilleryConfig = Object.freeze({
  seed: 1939,
  caliberMm: 120,
  muzzleVelocityMps: 435,
  dragCoeffPerM: 0.00028,
  shellPower: 1.0,
  trainRateDegPerS: 12,
  elevationRateDegPerS: 9,
  maxElevationDeg: 35,
  aimToleranceDeg: 1.5,
  reloadS: 6.5,
  reloadJitterS: 1.4,
  staggerS: 1.15,
  firstShotDelayS: 3.5,
  minRangeM: 120,
  maxRangeM: 3000,
  shellSpeedMps: 380,
  minFlightS: 0.5,
  maxFlightS: 12,
  arcApexPerS2: 1.3,
  dispersionBaseM: 14,
  dispersionPerM: 0.035,
  rangeSpreadFactor: 1.5,
  lateralSpreadFactor: 0.6,
  bracketDecay: 0.82,
  minBracketFactor: 0.4,
  retargetResetM: 160,
  minVisualSignal: 0.12,
  maxHittableKeelDepthM: 6.5,
  submarineHalfLengthM: 33.5,
  submarineHalfBeamM: 3.1,
  hitMarginM: 0.8,
  hullHitDamage: 0.12,
  mountDisableRadiusM: 6,
  eventRetentionS: 8,
  maxShells: 32,
  maxEvents: 64,
  accuracy: DEFAULT_NAVAL_COMBAT_ACCURACY_CONFIG,
  submarineDamage: DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
});

/** Gameplay domain events kept in `SimulationSnapshot.gameplayEvents` (newest last). */
export const GAMEPLAY_EVENT_LOG_SIZE = 16;

/** Station keeping for vessels that sail in a naval group (convoy or escort group). */
export interface FormationSteeringConfig {
  /** Distance ahead of its station a member steers toward (smooths heading), m. */
  readonly stationLookaheadM: number;
  /** Extra speed per metre of along-track station error, 1/s. */
  readonly stationSpeedGainPerS: number;
  /** Cap on the catch-up / drop-back speed correction, m/s. */
  readonly maxStationCorrectionMps: number;
  /** Beyond this distance from its station a member steams at full speed to rejoin, m. */
  readonly rejoinDistanceM: number;
}

/** Game-oriented collision avoidance between surface vessels (not a seamanship model). */
export interface VesselAvoidanceConfig {
  /** Shortest prediction horizon for the closest point of approach, s. */
  readonly lookaheadS: number;
  /** Longest horizon, for ships that need long to turn, s. */
  readonly maxLookaheadS: number;
  /** Horizon as a multiple of the time the ship needs to turn 45 degrees. */
  readonly manoeuvreMargin: number;
  /** Extra separation from ships that cannot manoeuvre (disabled, sinking). */
  readonly adriftClearanceFactor: number;
  /** Seconds the watch needs to recognise a risk before acting. */
  readonly reactionS: number;
  /** Rates at which the helm and engine orders change while avoiding, deg/s and 1/s. */
  readonly turnOrderRateDegPerS: number;
  readonly speedOrderRatePerS: number;
  /** Time to contact below which a ship on a touching course backs its engines down, s. */
  readonly emergencyS: number;
  readonly emergencySpeedFactor: number;
  /** Range at which merchant lookouts see a surfaced boat as an obstacle, m. */
  readonly boatSightingM: number;
  /** Required separation as a multiple of the two hulls' half-lengths. */
  readonly clearanceFactor: number;
  /** Largest heading offset avoidance may add to the ordered course, deg. */
  readonly maxTurnDeg: number;
  /** Close aboard, the ordered course is bent until the other hull bears at least this far off. */
  readonly passingBearingDeg: number;
  /** Largest offset of that bend, deg. */
  readonly maxBendDeg: number;
  /** Lowest speed fraction avoidance may order when a vessel is close ahead. */
  readonly minSpeedFactor: number;
}

/** Shared group behaviour: formation motion, alerts and lifecycle. */
export interface NavalGroupConfig {
  /** Keep cruising past stragglers and reserve the inner screen, even during local contacts. */
  readonly screenPatrol?: {
    readonly amplitudeM: number;
    readonly periodS: number;
    readonly periodSpreadS: number;
    /** Recall a hunter beyond this radius until it has rejoined its own station. */
    readonly pursuitRadiusM: number;
    readonly rejoinM: number;
  };
  readonly leaveStragglers?: boolean;
  readonly steering: FormationSteeringConfig;
  readonly avoidance: VesselAvoidanceConfig;
  /** Fraction of the slowest member's top speed the formation may order. */
  readonly speedMarginFraction: number;
  /** Formation speed fraction while the group is still forming up. */
  readonly formingSpeedFactor: number;
  /** All members within this distance of their stations completes forming, m. */
  readonly formingToleranceM: number;
  /** Forming ends after this time even if stragglers remain, s. */
  readonly formingTimeoutS: number;
  /** Turn rate of the formation reference (wing stations must keep up), deg/s. */
  readonly referenceTurnRateDegPerS: number;
  /** Distance at which the formation reaches an objective waypoint, m. */
  readonly objectiveArrivalRadiusM: number;
  /** Seconds an alert lasts after its last trigger. */
  readonly alertDurationS: number;
  /** Formation speed multiplier while alerted (still capped by the margin). */
  readonly alertSpeedFactor: number;
  readonly repeatIncidentS: number;
  readonly maxAlertS: number;
  readonly reportCooldownS: number;
  readonly reportErrorM: number;
  readonly scatterM: number;
  readonly speedVariation: number;
  /** Number of escorts sent to investigate an alert datum. */
  readonly respondersPerAlert: number;
  /** Minimum operational escorts retained on convoy screen when merchants remain (0 = no reserve). */
  readonly minScreenEscorts?: number;
  /** Confidence of the shared report escorts receive. */
  readonly sharedIntelConfidence: number;
  /** Speed factor applied to a damaged member's top speed. */
  readonly damagedSpeedFactor: number;
  /** Maximum group events kept in `NavalGroupState.events`. */
  readonly maxEventLog: number;
  /** Default merchant spacing between columns and rows, m. */
  readonly columnSpacingM: number;
  readonly rowSpacingM: number;
  /** Default distance between the merchant block and the escort screen, m. */
  readonly screenDistanceM: number;
}

export const DEFAULT_NAVAL_GROUP_CONFIG: NavalGroupConfig = Object.freeze({
  steering: Object.freeze({
    stationLookaheadM: 260,
    stationSpeedGainPerS: 0.012,
    maxStationCorrectionMps: 2.2,
    rejoinDistanceM: 900,
  }),
  avoidance: Object.freeze({
    lookaheadS: 45,
    maxLookaheadS: 90,
    manoeuvreMargin: 1.8,
    adriftClearanceFactor: 1.2,
    reactionS: 2.5,
    turnOrderRateDegPerS: 6,
    speedOrderRatePerS: 0.12,
    emergencyS: 14,
    emergencySpeedFactor: 0.1,
    boatSightingM: 450,
    clearanceFactor: 1.25,
    maxTurnDeg: 55,
    passingBearingDeg: 85,
    maxBendDeg: 130,
    minSpeedFactor: 0.35,
  }),
  speedMarginFraction: 0.82,
  formingSpeedFactor: 0.55,
  formingToleranceM: 140,
  formingTimeoutS: 240,
  referenceTurnRateDegPerS: 0.3,
  objectiveArrivalRadiusM: 260,
  alertDurationS: 150,
  alertSpeedFactor: 1.15,
  repeatIncidentS: 60,
  maxAlertS: 360,
  reportCooldownS: 12,
  reportErrorM: 110,
  scatterM: 100,
  speedVariation: 0.14,
  respondersPerAlert: 2,
  minScreenEscorts: 1,
  sharedIntelConfidence: 0.7,
  damagedSpeedFactor: 0.72,
  maxEventLog: 32,
  columnSpacingM: 550,
  rowSpacingM: 450,
  screenDistanceM: 700,
});

/**
 * Provisional Rockall patrol layout and pacing, in world metres and simulated seconds.
 * The boat starts north-west of the convoy, ahead of its track, and closes on BdU contact
 * reports. A negative first keyframe opens the mission part-way through the dusk blend.
 */
export const HAPPY_TIMES_CONFIG = {
  durationMin: [30, 50],
  start: { positionM: { x: -4800, z: 3300 }, headingDeg: 110 },
  sightingRangeM: 3000,
  contactReports: { intervalS: 600, gridM: 500 },
  objectives: { merchantGrt: 25000, withdrawWestM: 2100 },
  lighting: [
    { atS: -450, preset: 'sunset' },
    { atS: 1800, preset: 'night' },
  ],
  convoy: {
    id: 'rockall-convoy',
    name: 'HX 114',
    originM: { x: 1270, z: -610 },
    headingDeg: 0,
    cruiseSpeedMps: 3.6,
    route: [{ x: 1270, z: 24000 }],
    loop: false,
    startFormed: true,
    members: [
      ...(
        [
          ['SS Westmere', 3000, -350, 660],
          ['SS Larchfield', 6000, -350, 200],
          ['MV Amber Crown', 9000, -350, -260],
          ['SS Cairngorm', 3000, -350, -720],
          ['SS Northwood', 6000, 0, 490],
          ['MV Loch Fyne', 9000, 0, 30],
          ['SS Dunbar', 3000, 0, -430],
          ['SS Aldergrove', 3000, 350, 620],
          ['SS Ravenscar', 6000, 350, 160],
          ['SS Ashford', 6000, 350, -300],
        ] as const
      ).map(([name, tonnageGrt, rightM, forwardM]) => ({
        name,
        tonnageGrt,
        slot: { rightM, forwardM },
        role: 'merchant' as const,
        shipClass: 'merchantCargo' as const,
        variant:
          tonnageGrt === 9000
            ? ('tanker' as const)
            : tonnageGrt === 3000
              ? ('coaster' as const)
              : ('freighter' as const),
      })),
      {
        id: 'griffin',
        name: 'HMS Griffin',
        shipClass: 'gClassDestroyer',
        role: 'escort',
        slot: { rightM: 840, forwardM: 1050 },
      },
      {
        id: 'cossack',
        name: 'HMS Cossack',
        shipClass: 'tribalClassDestroyer',
        role: 'escort',
        slot: { rightM: -880, forwardM: -980 },
      },
    ],
  },
  reinforcements: {
    callAtS: 2100,
    delayS: 75,
    patrolLengthM: 4000,
    speedMps: 5,
    transitS: 620,
    searchS: 240,
    alertSpeedFactor: 1.9,
    patrols: [
      { id: 'greyhound', name: 'HMS Greyhound', positionM: { x: 5500, z: -1500 } },
      { id: 'garland', name: 'HMS Garland', positionM: { x: 6200, z: -800 } },
    ],
  },
} as const;

/** Fictional combined HX 229 / SC 122 formation. Rows run from van to rear, port to starboard. */
export const WOLFPACK_CONFIG = {
  date: '1943-03-16',
  startTimeS: (23 * 60 + 15) * 60,
  durationMin: [35, 65],
  start: { positionM: { x: 0, z: 0 }, headingDeg: 184, speedMps: 5 * MPS_PER_KNOT },
  lighting: [
    { atS: 0, preset: 'night' },
    { atS: AIR.dawnAfterS, preset: 'night' },
    { atS: AIR.dawnAfterS + AIR.twilightS, preset: 'overcast' },
  ],
  environment: 'atlanticNight',
  fogDensityAir: 0.000145,
  perception: {
    enabled: true,
    lightingPreset: 'night',
    difficulty: 'intense',
    visibilityFactor: 0.45,
  },
  contactReports: { intervalS: 480, gridM: 1000 },
  sightingRangeM: 2400,
  objectives: {
    merchantCount: 2,
    exceedGrt: 15000,
    exitRadiusM: 5000,
    withdrawM: 2000,
    clearTimeS: 60,
  },
  groupConfig: {
    ...DEFAULT_NAVAL_GROUP_CONFIG,
    columnSpacingM: 650,
    rowSpacingM: 450,
    screenDistanceM: 950,
    minScreenEscorts: 4,
    respondersPerAlert: 2,
    leaveStragglers: true,
    screenPatrol: {
      amplitudeM: 155,
      periodS: 390,
      periodSpreadS: 17,
      pursuitRadiusM: 4100,
      rejoinM: 460,
    },
    alertSpeedFactor: 1,
    scatterM: 35,
    speedVariation: 0.025,
  },
  formation: {
    id: 'hx229-sc122',
    name: 'HX 229 / SC 122',
    headingDeg: 67.5,
    cruiseSpeedMps: 8 * MPS_PER_KNOT,
    routeLengthM: 180000,
    playerSlot: { rightM: -6800, forwardM: 3500 },
    jitterM: 24,
    grt: { small: 3100, medium: 5800, heavy: 8300, tanker: 9800, transport: 11000, rescue: 2200 },
    rows: [
      ['small', 'medium', 'heavy', 'medium', 'tanker', 'medium', 'small'],
      ['medium', 'heavy', 'tanker', 'transport', 'medium', 'heavy', 'small'],
      ['small', 'medium', 'heavy', 'tanker', 'medium', 'medium', 'small'],
      ['medium', 'heavy', 'medium', 'transport', 'tanker', 'heavy', 'medium'],
      ['small', 'medium', 'tanker', 'heavy', 'medium', 'medium', 'small'],
      ['small', 'medium', 'small', 'rescue', 'heavy', 'medium', 'small'],
    ],
    // Fictional radio names, stable independently of the visible or surviving ship list.
    names: [
      'Alder',
      'Kelvin',
      'Glen Orchy',
      'Larch',
      'Crown Tide',
      'Kennet',
      'Audrey',
      'Ribble',
      'Brent',
      'Ocean Star',
      'Highland Queen',
      'Redhill',
      'Eastgate',
      'Skerry',
      'Haven',
      'Braemar',
      'Stirling',
      'Gulf Stream',
      'Vernon',
      'Kenmore',
      'Oak',
      'Devon',
      'Glencoe',
      'Winslow',
      'Pacific Rose',
      'Atlantic Sun',
      'Leith',
      'Taunton',
      'Magpie',
      'Medway',
      'Petrel',
      'Southbank',
      'Wessex',
      'Downs',
      'Wren',
      'Adair',
      'Norwood',
      'Wye',
      'Hearth',
      'Langley',
      'Glasgow',
      'Selby',
    ],
    // One hunter and one screening corvette in each sector. Offsets in units of half-span.
    escorts: [
      ['Griffin', 'gClassDestroyer', -0.55, 1],
      ['Cossack', 'tribalClassDestroyer', -1, -0.5],
      ['Greyhound', 'gClassDestroyer', 1, 0.5],
      ['Zulu', 'tribalClassDestroyer', 0.55, -1],
      ['Bluebell', 'flower', 0.55, 1],
      ['Campanula', 'flower', -1, 0.5],
      ['Dianthus', 'flower', 1, -0.5],
      ['Violet', 'flower', -0.55, -1],
    ],
  },
} as const;

/** Suggested fixed simulation tick (brief section 04). */
export const DEFAULT_FIXED_DT_S = 1 / 30;

/**
 * Time-compression factors offered by the time controls. Compression runs more fixed ticks
 * per frame (the step stays `DEFAULT_FIXED_DT_S`), so the dive model keeps its stability.
 */
export const TIME_COMPRESSION_RATES: readonly number[] = Object.freeze([1, 2, 4, 8]);
