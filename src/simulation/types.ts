import type { ShipArtilleryDamageState } from './artilleryImpacts.ts';
import type { Airspace } from './aviationTypes.ts';
import type { ArtilleryMountState } from './artilleryMount.ts';
import type { BallisticShellState } from './artilleryProjectiles.ts';
import type { BathymetryConfig } from './bathymetry.ts';
import type { SubmarineBlastDynamicsState } from './blastHydrodynamics.ts';
import type { ShipContactMotion } from './collisionDynamics.ts';
import type { ConvoyAutopilotState } from './convoyAutopilot.ts';
import type { ConvoyContactRecord } from './convoyContacts.ts';
import type {
  DepthChargeEvent,
  DepthChargeState,
  ShipDepthChargeRackState,
} from './depthCharges.ts';
import type { EncounterState } from './encounters.ts';
import type { AvoidanceState } from './formationSteering.ts';
import type { GameplayEvent } from './gameplayEvents.ts';
import type { HullMotionState } from './hullSinkingDynamics.ts';
import type { WeatherConditionId } from './navalAiConfig.ts';
import type {
  ArtilleryDebugCommand,
  ArtilleryEvent,
  ShellState,
  ShipArtilleryState,
} from './navalArtillery.ts';
import type { CollisionContact, CollisionEvent, CollisionWarning } from './navalCollisions.ts';
import type { NavalContact } from './navalContacts.ts';
import type { AsdicPingEvent } from './navalDetection.ts';
import type { NavalGroupState } from './navalGroups.ts';
import type {
  NavalExplosionStimulus,
  NavalSmokeStimulus,
  SmokeSourceKind,
} from './navalStimuli.ts';
import type { SubmarinePressureState } from './pressure.ts';
import type { EngineOrderId, PropulsionState } from './propulsion.ts';
import type { SeabedContactState } from './seabedCollision.ts';
import type { RouteState } from './route.ts';
import type { SteeringState } from './steering.ts';
import type {
  ShipStructureState,
  ShipSurvivalState,
  VesselDamageState,
} from './structuralDamage.ts';
export { SHIP_SURVIVAL_STATES, type ShipSurvivalState } from './structuralDamage.ts';
import type {
  SubmarineCombatDamageState,
  SubmarineHitSurfaceKind,
  SubmarineHitZone,
  SubmarineSubsystemId,
} from './submarineDamage.ts';
import type { VesselTargetingState } from './targetingSystem.ts';
import type { TorpedoArmamentState, TorpedoEvent } from './torpedoSystem.ts';
import type {
  VesselAiState,
  VesselAiStateData,
  VesselIntelEvent,
  VesselWaypoint,
} from './vesselAi.ts';
import type { VesselAffiliation, VesselFaction, VesselRole } from './vesselClasses.ts';
import type {
  PerceptionDifficultyId,
  VesselPerceptionConfig,
  VesselPerceptionState,
} from './vesselPerception.ts';
import type { SeaMotionState } from './waves.ts';

/**
 * Simulation contracts (brief section 04).
 *
 * Conventions:
 * - Internal units are SI: metres, seconds, metres per second.
 * - Depth is positive DOWNWARD (0 = mean sea level). Submarine `depthM` is KEEL depth, as read
 *   on the boat's depth gauge: a boat surfaced at trim reads its draught (`surfacedDraughtM`).
 *   Torpedo depths are measured at the weapon's axis.
 * - Heading 0deg points to +Z, 90deg points to +X (clockwise, compass-like), normalized to [0, 360).
 * - Knots exist only in the UI layer.
 */

export interface Vec2 {
  readonly x: number;
  readonly z: number;
}

/** Shared torpedo shutter state for the sandbox control. */
export type TorpedoDoorState = 'CLOSED' | 'OPENING' | 'OPEN' | 'CLOSING';

export interface SubmarineState {
  readonly positionM: Vec2;
  readonly headingDeg: number;
  readonly speedMps: number;
  readonly depthM: number;
  readonly targetHeadingDeg: number;
  /** Speed the current engine or speed order is expected to settle at, in the current drive, m/s. */
  readonly targetSpeedMps: number;
  readonly targetDepthM: number;
  readonly periscopeRaised: boolean;
  /** Current periscope mast extension in [0, 1] (0 = retracted, 1 = fully raised). */
  readonly periscopeExtension: number;
  /** Current outer torpedo shutter state. */
  readonly torpedoDoorState: TorpedoDoorState;
  /** Torpedo shutter opening progress in [0, 1] (0 = closed, 1 = fully open). */
  readonly torpedoDoorProgress: number;
  /** Remaining bow test torpedoes available to fire in the current scenario. */
  readonly torpedoesRemaining: number;
  /** Remaining stern (Tube V) test torpedoes available to fire in the current scenario. */
  readonly sternTorpedoesRemaining: number;
  /** Remaining launch cooldown in seconds (0 = ready). */
  readonly torpedoCooldownS: number;
  /** Authoritative bow torpedo tube states, finite reserve inventory and sequential reload queue. */
  readonly torpedoSystem?: TorpedoArmamentState;
  /** Vertical dynamics: ballast, inertia, attitude and the dive state machine. */
  readonly dive: DiveDynamics;
  /** Hydrostatic pressure load, hull integrity, structural stress and implosion state. */
  readonly pressure?: SubmarinePressureState;
  /** Physical seabed contact, water depth beneath boat and under-keel clearance. */
  readonly seabedContact?: SeabedContactState;
  /** Shared surface wave heave, pitch and roll integrated deterministically in simulation. */
  readonly seaMotion?: SeaMotionState;
  /** Articulated 8.8 cm SK C/35 deck gun mount state (ammo, FSM, aim, condition). */
  readonly deckGun?: ArtilleryMountState;
  readonly flak?: ArtilleryMountState;
  /** Engine order, shaft revolutions and surge forces (defaults from `sanitizeState`). */
  readonly propulsion?: PropulsionState;
  /** Rudder, yaw rate and sway (defaults from `sanitizeState`). */
  readonly steering?: SteeringState;
  /** Waypoint route and whether the route pilot is steering it (defaults to no route). */
  readonly route?: RouteState;
  /** Automatic navigation pilot toward a player-discovered convoy contact. */
  readonly convoyAutopilot?: ConvoyAutopilotState;
  /** Persistent combat damage: system faults (engines/steering/diving/periscope), fires, leaks & scars. */
  readonly damage?: SubmarineCombatDamageState;
  /** Transient hydrodynamic blast displacement, underdamped oscillations & 5-stage recovery. */
  readonly blastDynamics?: SubmarineBlastDynamicsState;
}

/**
 * Dive manoeuvre phases. `ascending` covers a rise between two submerged depths
 * (`surfacing` always ends on the surface).
 */
export type DiveState =
  | 'surfaced'
  | 'preparingDive'
  | 'diving'
  | 'crashDiving'
  | 'levelingOff'
  | 'submerged'
  | 'ascending'
  | 'surfacing';

/** Authoritative vertical state shared by rendering, cameras, HUD, audio and gameplay. */
export interface DiveDynamics {
  readonly phase: DiveState;
  /** Seconds spent in the current phase. */
  readonly phaseTimeS: number;
  /** Alarm (crash) dive in progress; cleared once the boat settles or surfaces. */
  readonly emergency: boolean;
  /** Vertical speed, m/s, positive DOWNWARD (diving). */
  readonly verticalSpeedMps: number;
  /** Main ballast flood level in [0, 1] (0 = blown, 1 = flooded). */
  readonly ballast: number;
  /** Hull trim angle, degrees, positive = bow down. */
  readonly pitchDeg: number;
  readonly pitchRateDegPerS: number;
  /** Heel angle, degrees, positive = starboard side down. */
  readonly rollDeg: number;
  readonly rollRateDegPerS: number;
  /** Normalized hydroplane order in [-1, 1] (positive = planes to dive). */
  readonly planeAngle: number;
  /** Actual bow / stern plane deflection in [-1, 1] (positive = to dive), slewing toward the order. */
  readonly bowPlaneAngle: number;
  readonly sternPlaneAngle: number;
}

/** Reusable ship archetypes for merchant traffic and hostile naval warships. */
export type ShipClass = 'merchantCargo' | 'gClassDestroyer' | 'tribalClassDestroyer';

/**
 * Gameplay damage states for surface vessels. A mortally damaged ship founders; sectional
 * hulls become sunk when the bodies are under water or grounded. Sunk ships cannot be hit.
 */
export type ShipDamageState = 'intact' | 'damaged' | 'heavilyDamaged' | 'sunk';

/** Simplified oriented bounding box hull dimensions in ship-local coordinates. */
export interface ShipCollisionHull {
  /** Half-beam (local X), metres. */
  readonly halfBeamM: number;
  /** Half-length (local Z), metres. */
  readonly halfLengthM: number;
  /** Underwater keel depth below waterline (positive downward), metres. */
  readonly draughtM: number;
  /** Freeboard above waterline, metres. */
  readonly freeboardM: number;
  /** Superstructure height above hull freeboard for shell ballistics/LOS, metres. */
  readonly superstructureHeightM?: number;
}

/** Reusable naval vessel entity state (static today, ready for moving traffic). */
export interface NavalShipState {
  readonly id: string;
  readonly name: string;
  readonly shipClass: ShipClass;
  readonly positionM: Vec2;
  readonly headingDeg: number;
  readonly speedMps: number;
  readonly hull: ShipCollisionHull;
  readonly hitCount: number;
  readonly maxHits: number;
  readonly damageState: ShipDamageState;
  /** Authoritative 5-state survival status derived from real structural damage & flooding. */
  readonly survivalState?: ShipSurvivalState;
  /**
   * 7-state operational damage classification (`OPERATIONAL`, `DAMAGED`, `HEAVILY_DAMAGED`,
   * `CRITICAL`, `DISABLED`, `SINKING`, `SUNK`) driving visuals, navigation and AI behaviour.
   */
  readonly operationalState?: VesselDamageState;
  /** Visual list angle induced by hull damage (degrees, positive = starboard down). */
  readonly damageListDeg: number;
  /** Extra hull sinkage induced by flooding (positive downward), metres. */
  readonly damageSinkM: number;
  /** Afloat duration for legacy classes and flood pacing for scripted structural losses. */
  readonly founderS: number;
  /** Progress through the class foundering duration, capped at `founderS`. */
  readonly founderingS: number;
  readonly variant?: 'coaster' | 'freighter' | 'tanker';
  /** Manifest entry independent of the reusable hull / combat class. */
  readonly convoyType?:
    'small' | 'medium' | 'heavy' | 'tanker' | 'transport' | 'rescue' | 'destroyer' | 'flower';
  /** Gross register tonnage (GRT) or standard displacement used for reporting. */
  readonly tonnageGrt?: number;
  /** Historical service faction (data-driven from vessel class or scenario override). */
  readonly faction?: VesselFaction;
  /** Tactical affiliation relative to the player submarine. */
  readonly affiliation?: VesselAffiliation;
  /** Operational naval role (merchant, destroyer, corvette, frigate, etc.). */
  readonly role?: VesselRole;
  /** Normalized structural hull integrity in [0, 1] (1 = intact, 0 = mortally damaged/sunk). */
  readonly integrity?: number;
  /** Current ordered compass heading for manoeuvring surface vessels, deg [0, 360). */
  readonly targetHeadingDeg?: number;
  /** Current ordered ahead speed for manoeuvring surface vessels, m/s. */
  readonly targetSpeedMps?: number;
  /** Smoothed rudder deflection in [-1, 1] (positive = turning starboard) for visual animation. */
  readonly rudderAngle?: number;
  /** Current angular yaw rate (deg/s, positive = turning starboard) for rotational inertia. */
  readonly yawRateDegPerS?: number;
  /** Smoothed outward roll angle from turning, degrees (positive = starboard down). */
  readonly turnHeelDeg?: number;
  /** Autonomous AI state machine & patrol route (present on AI-controlled vessels). */
  readonly ai?: VesselAiStateData;
  /** Abstract game-balanced perception state & uncertain contact estimate (when sensors enabled). */
  readonly perception?: VesselPerceptionState;
  /** Independent per-vessel contact registry (`navalContacts.ts`). */
  readonly contacts?: readonly NavalContact[];
  /** Independent target acquisition & weapon block diagnostics (`targetingSystem.ts`). */
  readonly targeting?: VesselTargetingState;
  /** Monotonic lifecycle generation incremented on respawn so renderers dispose & rebuild cleanly. */
  readonly spawnGeneration?: number;
  /** Naval group (convoy / escort group) this vessel currently sails with, if any. */
  readonly groupId?: string;
  /** Seconds since sinking (or bed contact for sectional wrecks), used for retirement. */
  readonly wreckAgeS?: number;
  /** Localized shell damage zones, ongoing flooding, fires and propulsion degradation. */
  readonly artilleryDamage?: ShipArtilleryDamageState;
  /**
   * Sectional structural damage (classes with a hull `structure` layout): per-section integrity,
   * flooding, fire and components, girder joints and the hull break (`structuralDamage.ts`).
   */
  readonly structure?: ShipStructureState;
  /** Fixed-tick poses of the connected hull or both separated bodies. */
  readonly hullMotion?: HullMotionState | undefined;
  /** Flooding trim, degrees (positive = bow down); set by the structural model. */
  readonly damageTrimDeg?: number;
  /** Drift, swing and tilt left by a hull contact, on top of the ship's own navigation. */
  readonly contactMotion?: ShipContactMotion | undefined;
  /** Collision avoidance the watch is carrying out (absent on a clear course). */
  readonly avoidance?: AvoidanceState | undefined;
}

/** Sunk vessel removed from `SimulationSnapshot.ships`, kept for tallies and reports. */
export interface WreckRecord {
  readonly id: string;
  readonly name: string;
  readonly shipClass: ShipClass;
  readonly tonnageGrt: number;
  readonly hitCount: number;
  /** Simulated time at which the wreck was removed, s. */
  readonly removedAtS: number;
}

/** Historical WWII German 533 mm torpedo propulsion variants (visual wake differentiation). */
export type TorpedoType = 'G7a' | 'G7e';

/** Lifecycle and underwater trajectory phases of a launched torpedo. */
export const TORPEDO_PHASES = [
  'EJECTING',
  'ADJUSTING_DEPTH',
  'CRUISING',
  'IMPACTED',
  'EXPIRED',
] as const;

export type TorpedoPhase = (typeof TORPEDO_PHASES)[number];

/** Active underwater torpedo projectile state. */
export interface TorpedoState {
  readonly ownerId?: string;
  readonly id: number;
  readonly positionM: Vec2;
  readonly depthM: number;
  readonly targetDepthM: number;
  readonly headingDeg: number;
  readonly speedMps: number;
  readonly ageS: number;
  readonly maxLifetimeS: number;
  readonly distanceTravelledM: number;
  readonly maxRangeM: number;
  /** Which tube fired this projectile (for model-aligned muzzle FX). */
  readonly tubeSide: 'starboard' | 'port' | 'stern';
  /** Specific Type VIIC tube number (1-2 upper bow, 3-4 lower bow, 5 stern). */
  readonly tubeIndex?: 1 | 2 | 3 | 4 | 5;
  /** Torpedo propulsion type for visual wake differentiation (G7a steam vs G7e electric). */
  readonly torpedoType?: TorpedoType;
  /** Normalized propulsion & warhead power buildup in [0, 1] (ramps to 1.0 over `torpedoPowerRampS`). */
  readonly powerFraction?: number;
  /** Authoritative trajectory & lifecycle phase (`EJECTING` -> `ADJUSTING_DEPTH` -> `CRUISING` -> terminal). */
  readonly phase?: TorpedoPhase;
  /** Hydrodynamic 3D pitch angle in radians (+ = nose down, - = nose up; Babylon convention). */
  readonly pitchRad?: number;
  /** Current vertical velocity in depth coordinates, m/s (+ = diving deeper, - = ascending). */
  readonly verticalSpeedMps?: number;
  /** Distance travelled along the bore ejection path relative to the tube since launch, metres. */
  readonly ejectDistanceM?: number;
  /** Initial bore pitch angle inherited from the submarine tube at launch, radians (+ = nose down). */
  readonly launchPitchRad?: number;
  /** Submarine speed component along the firing tube axis at launch, m/s (for bore-relative clearance). */
  readonly launchPlatformSpeedMps?: number;
}

/** Recorded torpedo hit against a naval entity, retained briefly so renderers never miss a tick. */
export interface ImpactEvent {
  readonly ownerId?: string;
  readonly id: number;
  readonly timeS: number;
  readonly torpedoId: number;
  readonly targetId: string;
  readonly positionM: Vec2;
  readonly depthM: number;
  /** Impact position in the target ship's local XZ frame for persistent hull damage decals. */
  readonly localX: number;
  readonly localZ: number;
  /** Effective blast power fraction in [torpedoMinPowerFraction, 1] based on charge time at impact. */
  readonly powerFraction?: number;
}

export type Command =
  | { readonly type: 'setHeading'; readonly headingDeg: number }
  /** Speed order in m/s: the engine room sets the revolutions for it. */
  | { readonly type: 'setSpeed'; readonly speedMps: number }
  /** Telegraph order: sets a propulsion regime, never a speed. */
  | { readonly type: 'setEngineOrder'; readonly order: EngineOrderId }
  /** Direct rudder order, degrees (+ = starboard); cancels steering to an ordered course. */
  | { readonly type: 'setRudder'; readonly rudderDeg: number }
  /** Replaces the waypoint route (chart edits); keeps following it if it was engaged. */
  | {
      readonly type: 'setRoute';
      readonly waypoints: readonly Vec2[];
      readonly activeIndex?: number;
    }
  /** Engages / resumes (true) or cancels (false) steering along the route. */
  | { readonly type: 'followRoute'; readonly following: boolean }
  /** Registers or updates a player-received radio contact report for a convoy. */
  | {
      readonly type: 'reportConvoyContact';
      readonly contactId: string;
      readonly name: string;
      readonly positionM: Vec2;
      readonly courseDeg: number;
      readonly speedMps: number;
      readonly timeS: number;
    }
  /** Engages automatic navigation toward a detected/known convoy contact. */
  | { readonly type: 'engageConvoyAutopilot'; readonly contactId: string }
  /** Cancels active convoy automatic navigation and holds the present course. */
  | { readonly type: 'cancelConvoyAutopilot' }
  /** `emergency` orders an alarm (crash) dive: no preparation delay, fast flooding, steep angle. */
  | { readonly type: 'setDepth'; readonly depthM: number; readonly emergency?: boolean }
  | { readonly type: 'setPeriscope'; readonly raised: boolean }
  | { readonly type: 'toggleTorpedoDoor' }
  | { readonly type: 'launchTorpedo' }
  | { readonly type: 'launchSternTorpedo' }
  | { readonly type: 'setDeckGunManned'; readonly manned: boolean }
  | {
      readonly type: 'setDeckGunAim';
      readonly azimuthDeg: number;
      readonly elevationDeg: number;
    }
  | { readonly type: 'fireDeckGun' }
  | { readonly type: 'setFlakManned'; readonly manned: boolean }
  | { readonly type: 'setFlakAim'; readonly azimuthDeg: number; readonly elevationDeg: number }
  | { readonly type: 'fireFlak' }
  | {
      readonly type: 'debugDeckGun';
      readonly condition?: number;
      readonly ammoRemaining?: number;
    }
  | { readonly type: 'pause'; readonly paused: boolean }
  | {
      readonly type: 'debugSetVessel';
      readonly shipId: string;
      readonly targetSpeedMps?: number;
      readonly targetHeadingDeg?: number;
      readonly integrity?: number;
      readonly aiState?: VesselAiState;
      readonly waypoints?: readonly VesselWaypoint[];
      readonly loop?: boolean;
    }
  | {
      readonly type: 'debugDamageVessel';
      readonly shipId: string;
      readonly localX?: number;
      readonly localZ?: number;
      readonly depthM?: number;
      readonly powerFraction?: number;
    }
  | {
      /** Dev sandbox: drives a vessel's sectional structure directly (flood, fire, collapse). */
      readonly type: 'debugStructureVessel';
      readonly shipId: string;
      readonly action: 'flood' | 'fire' | 'collapse';
      /** Section index (flood, fire) or joint index (collapse). */
      readonly index: number;
      readonly amount?: number;
    }
  | { readonly type: 'debugRespawnVessel'; readonly ship: NavalShipState }
  | { readonly type: 'debugRemoveVessel'; readonly shipId: string }
  | {
      /** Delivers a non-omniscient gameplay intelligence event to a specific naval vessel. */
      readonly type: 'injectVesselEvent';
      readonly shipId: string;
      readonly event: VesselIntelEvent;
    }
  | {
      /** Updates runtime perception difficulty, visibility, weather or enabled flag deterministically. */
      readonly type: 'setPerceptionConfig';
      readonly enabled?: boolean;
      readonly difficulty?: PerceptionDifficultyId;
      readonly visibilityFactor?: number;
      readonly lightingPreset?: string;
      readonly weather?: WeatherConditionId;
      readonly fogDensityAir?: number;
    }
  | {
      /** Spawns a standalone logical smoke column stimulus (dev/test & scenario triggers). */
      readonly type: 'debugSpawnSmoke';
      readonly positionM: Vec2;
      readonly sourceKind?: SmokeSourceKind;
      readonly intensity?: number;
      readonly heightM?: number;
      readonly durationS?: number;
    }
  | ({
      /** Development artillery control: mode override, test shot, mount disable/repair. */
      readonly type: 'debugArtillery';
    } & ArtilleryDebugCommand)
  | {
      /** Activates a dormant encounter at a scheduled or manually supplied datum. */
      readonly type: 'triggerEncounter';
      readonly encounterId: string;
      /** Incident datum; defaults to the encounter's first trigger ship still present. */
      readonly datumM?: Vec2;
    }
  | {
      /** Development sandbox command: reproducible submarine hits, near-misses, subsystem faults & repair. */
      readonly type: 'debugSubmarineDamage';
      readonly action:
        'shellHit' | 'nearMiss' | 'subsystem' | 'flooding' | 'critical' | 'destroy' | 'repairAll';
      readonly zone?: SubmarineHitZone;
      readonly surfaceKind?: SubmarineHitSurfaceKind;
      readonly subsystem?: SubmarineSubsystemId;
      readonly delta?: number;
    }
  | {
      /** Development sandbox command: spawns real 3D depth-charge entities or near underwater blasts. */
      readonly type: 'debugDepthCharge';
      readonly action: 'dropStick' | 'dropSingle' | 'detonateNear' | 'detonateSalvo';
      readonly triggerDepthM?: number;
      /** Vertical offset relative to submarine keel depth (- = above, + = below), m. */
      readonly depthOffsetM?: number;
      readonly offsetM?: number;
      /** Relative bearing around submarine in degrees (0 = bow, 90 = stbd, 180 = stern, 270 = port). */
      readonly bearingRelDeg?: number;
      /** Number of charges in a consecutive salvo (`detonateSalvo`, 2..6). */
      readonly salvoCount?: number;
      /** Stagger interval between consecutive detonations in seconds (`detonateSalvo`). */
      readonly salvoIntervalS?: number;
      /** Optional fictional blast intensity scalar in [0.4, 2.0] for sandbox visual/damage testing. */
      readonly intensity?: number;
    }
  | {
      /** Development sandbox command: forces a destroyer to emit a spatial ASDIC ping immediately. */
      readonly type: 'debugAsdicPing';
      readonly shipId?: string;
      readonly hitTarget?: boolean;
    }
  | {
      /** Development sandbox command: forces a destroyer to lose sensor contact and enter CONTACT_LOST / REACQUIRE. */
      readonly type: 'debugForceContactLost';
      readonly shipId?: string;
    }
  | {
      /** Development sandbox command: spawns an additional hostile escort destroyer for multi-ship tests. */
      readonly type: 'debugSpawnEscort';
    };

export type CommandType = Command['type'];

/** Cumulative patrol telemetry tracked deterministically inside the simulation. */
export interface PatrolStats {
  /** Deepest keel depth reached during the patrol, metres. */
  readonly maxDepthReachedM: number;
  /** Total horizontal distance travelled, metres. */
  readonly distanceTravelledM: number;
}

/** Immutable result of a simulation step. A new object is produced on every step. */
export interface SimulationSnapshot {
  readonly aviation?: Airspace;
  /** Number of `step()` calls processed (including paused steps). */
  readonly tick: number;
  /** Simulated time in seconds; does not advance while paused. */
  readonly timeS: number;
  readonly paused: boolean;
  readonly submarine: SubmarineState;
  /** Same as `submarine.dive.phase` (kept as a top-level shortcut for HUD/gameplay). */
  readonly diveState: DiveState;
  readonly ships: readonly NavalShipState[];
  readonly torpedoes: readonly TorpedoState[];
  readonly impacts: readonly ImpactEvent[];
  /** Shared bathymetry configuration for this session (terrain, collision and gauges). */
  readonly bathymetry?: BathymetryConfig;
  /** Cumulative patrol statistics (max depth, distance travelled). */
  readonly patrol?: PatrolStats;
  /** Active abstract enemy perception configuration (difficulty, visibility, enabled). */
  readonly perception?: VesselPerceptionConfig;
  /** Convoys and escort groups, including dissolved (inert) ones. */
  readonly groups?: readonly NavalGroupState[];
  /** Player-discovered convoy contacts (strictly non-omniscient: radio reports and visual sightings). */
  readonly convoyContacts?: readonly ConvoyContactRecord[];
  /** Sunk vessels already removed from `ships`. */
  readonly wrecks?: readonly WreckRecord[];
  /** Recent gameplay domain events, oldest first (bounded log). */
  readonly gameplayEvents?: readonly GameplayEvent[];
  /** Scenario encounters and their activation state. */
  readonly encounters?: readonly EncounterState[];
  /** Deck-gun batteries of armed ships (`navalArtillery.ts`). */
  readonly artillery?: readonly ShipArtilleryState[];
  /** Enemy arcade shells in flight. */
  readonly shells?: readonly ShellState[];
  /** Physically simulated ballistic shells in flight (`artilleryProjectiles.ts`). */
  readonly ballisticShells?: readonly BallisticShellState[];
  /** Recent artillery events (fire, impacts, reload), oldest first, retained for a few seconds. */
  readonly artilleryEvents?: readonly ArtilleryEvent[];
  /** Logical smoke plumes perceptible by NavalDetectionSystem (independent of visual particles). */
  readonly smokePlumes?: readonly NavalSmokeStimulus[];
  /** Active logical explosion/gunfire flash stimuli perceptible by NavalDetectionSystem. */
  readonly explosionStimuli?: readonly NavalExplosionStimulus[];
  /** Per-escort stern depth-charge racks (`depthCharges.ts`). */
  readonly depthChargeRacks?: readonly ShipDepthChargeRackState[];
  /** Active sinking depth charges in the water. */
  readonly depthCharges?: readonly DepthChargeState[];
  /** Recent depth-charge drop & detonation events (retained for renderers/audio). */
  readonly depthChargeEvents?: readonly DepthChargeEvent[];
  /** Recent active ASDIC sonar ping transmissions (retained for spatial audio & debug viz). */
  readonly asdicPings?: readonly AsdicPingEvent[];
  /** Recent torpedo launch, reload and block feedback events (retained for audio/UI). */
  readonly torpedoEvents?: readonly TorpedoEvent[];
  /** Recent hull-to-hull blows and scrapes, oldest first (`navalCollisions.ts`). */
  readonly collisionEvents?: readonly CollisionEvent[];
  /** Hulls touching on this tick. */
  readonly collisionContacts?: readonly CollisionContact[];
  /** Set while the boat is on course to strike a hull. */
  readonly collisionWarning?: CollisionWarning | null;
}
