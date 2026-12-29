import { createArtilleryMount, setMountAim, setMountManned } from './artilleryMount.ts';
import { createAirspace, stepAviation, hitAircraft } from './aviation.ts';
import { crossesAirframe } from './aviationCombat.ts';
import { AIR, type AirMission } from './aviationConfig.ts';
import type { BallisticProjectileConfig } from './artilleryProjectiles.ts';
import type { ArtilleryImpactConfig } from './artilleryImpacts.ts';
import type { BathymetryConfig } from './bathymetry.ts';
import { IDLE_SUBMARINE_BLAST_DYNAMICS, applyBlastImpulses } from './blastHydrodynamics.ts';
import {
  DEFAULT_NAVAL_ARTILLERY_CONFIG,
  DEFAULT_NAVAL_GROUP_CONFIG,
  DEFAULT_SHIP_DAMAGE_CONFIG,
  DEFAULT_SUBMARINE_CONFIG,
  GAMEPLAY_EVENT_LOG_SIZE,
  type NavalArtilleryConfig,
  type NavalGroupConfig,
  type SubmarineConfig,
} from './config.ts';
import {
  IDLE_CONVOY_AUTOPILOT,
  engageConvoyAutopilot,
  stepConvoyAutopilot,
} from './convoyAutopilot.ts';
import {
  EMPTY_CONVOY_CONTACTS,
  applyRadioConvoyReport,
  stepConvoyContacts,
} from './convoyContacts.ts';
import {
  createDeployedDepthCharge,
  stepDepthCharges,
  syncDepthChargeRacks,
} from './depthCharges.ts';
import {
  createEncounterState,
  dispatchEncounterIntel,
  receiveGameplayEvents,
  triggerEncounterManually,
  type EncounterDefinition,
} from './encounters.ts';
import { appendGameplayEvents, detectShipFounderingEvents } from './gameplayEvents.ts';
import type { SeaObstacle } from './formationSteering.ts';
import type { NavalCollisionConfig } from './collisionConfig.ts';
import { TYPE_VIIC } from './typeVIIC.ts';
import {
  NO_COLLISION_CONTACTS,
  NO_COLLISION_EVENTS,
  NavalCollisionSystem,
} from './navalCollisions.ts';
import { DEG_TO_RAD, clamp } from './math.ts';
import {
  DEFAULT_DEPTH_CHARGE_CONFIG,
  DEFAULT_NAVAL_AI_CONFIG,
  type NavalAiSystemConfig,
} from './navalAiConfig.ts';
import { applyHelmCommand, getDiveState, sanitizeState, stepSubmarine } from './navigation.ts';
import { disengageRoute, EMPTY_ROUTE } from './route.ts';
import { STEERING_AT_REST } from './steering.ts';
import {
  applyArtilleryControl,
  stepNavalArtillery,
  syncArtilleryBatteries,
  type ArtilleryDebugCommand,
} from './navalArtillery.ts';
import { stepNavalDetection, type AsdicPingEvent, type VisualObstacle } from './navalDetection.ts';
import { planNavalGroups, resolveNavalGroups, type NavalGroupState } from './navalGroups.ts';
import {
  addSmokeStimulus,
  EMPTY_WORLD_STIMULI,
  stepWorldStimuli,
  type WorldStimuliState,
} from './navalStimuli.ts';
import { applyExternalHullDamage, createPressureState } from './pressure.ts';
import {
  applyShipDebugPatch,
  applyShipHit,
  createGClassDestroyer,
  createTribalClassDestroyer,
  removeExpiredWrecks,
  sanitizeShip,
  stepShips,
} from './ships.ts';
import { applyStructureDebug } from './shipStructure.ts';
import {
  INTACT_SUBMARINE_DAMAGE,
  applyDirectSubsystemDamage,
  applySubmarineNearMiss,
  applySubmarineShellHit,
} from './submarineDamage.ts';
import { TARGET_SUBMARINE_ENTITY_ID, withWeaponBlockReasons } from './targetingSystem.ts';
import {
  createLaunchedTorpedo,
  evaluateTorpedoLaunch,
  isTorpedoDepthExceeded,
  stepTorpedoes,
} from './torpedoes.ts';
import {
  EMPTY_TORPEDO_EVENTS,
  mergeTorpedoEvents,
  sanitizeTorpedoArmamentState,
  stepTorpedoArmament,
  totalRemainingBowTorpedoes,
  type TorpedoEvent,
} from './torpedoSystem.ts';
import type {
  Command,
  ImpactEvent,
  NavalShipState,
  SimulationSnapshot,
  SubmarineState,
  TorpedoState,
} from './types.ts';
import { recordDirectAiTransition } from './vesselAi.ts';
import type { VesselIntelEvent } from './vesselEvents.ts';
import type { VesselFsmCallbacks } from './vesselFsm.ts';
import { createPerceptionConfig, type VesselPerceptionConfig } from './vesselPerception.ts';

const MAX_DT_S = 1;

export interface SimulationOptions {
  readonly aviation?: AirMission;
  /** Sandbox naval sensors have a fixed test preset. Lookouts start in the actual scene lighting. */
  readonly initialAirLighting?: Pick<VesselPerceptionConfig, 'lightingPreset' | 'visibilityFactor'>;
  /** Overrides the bathymetry preset/seed for this run. */
  readonly bathymetry?: BathymetryConfig;
  /** Deterministic seed for the per-vessel manufacturing hull-resistance modifier. */
  readonly vesselSeed?: number;
  /** Optional synchronous FSM exit/enter lifecycle hooks for naval entities. */
  readonly vesselFsmCallbacks?: VesselFsmCallbacks;
  /** Optional abstract enemy perception configuration (disabled unless `enabled: true`). */
  readonly perception?: Partial<VesselPerceptionConfig>;
  /** Convoys / escort groups whose members are part of `initialShips` (see `spawnNavalGroup`). */
  readonly groups?: readonly NavalGroupState[];
  /** Formation, alert and collision-avoidance tuning for naval groups. */
  readonly groupConfig?: NavalGroupConfig;
  /** Seconds between physical completion (or legacy sinking) and retirement into `wrecks`. */
  readonly wreckRetentionS?: number;
  /** Encounters activated by gameplay events (see `encounters.ts`). */
  readonly encounters?: readonly EncounterDefinition[];
  /** Deck-gun balance (fictional, arcade). */
  readonly artilleryConfig?: NavalArtilleryConfig;
  /** Ballistic projectile physics tuning (gravity, wind, substeps). */
  readonly projectileConfig?: BallisticProjectileConfig;
  /** Localized shell damage tuning for surface ships. */
  readonly impactConfig?: ArtilleryImpactConfig;
  /** Centralized Naval AI, detection, smoke, sonar, targeting & depth-charge config. */
  readonly aiConfig?: NavalAiSystemConfig;
  /** Optional scenario visual LOS obstacles (islands, rocks, harbour moles). */
  readonly obstacles?: readonly VisualObstacle[];
  /** Hull contact physics and damage tuning. */
  readonly collisionConfig?: NavalCollisionConfig;
}

/**
 * Deterministic, framework-free simulation (brief section 04):
 * `Simulation.step(dtSeconds, commands) -> snapshot`.
 *
 * Commands are applied in order at the start of the step, then the world is
 * integrated (unless paused). The same initial state, config and sequence of
 * (dt, commands) always yields the same snapshots.
 */
export class Simulation {
  readonly #airMission: AirMission | undefined;
  #initialAirLighting: SimulationOptions['initialAirLighting'];
  readonly config: SubmarineConfig;
  readonly bathymetry: BathymetryConfig;
  readonly vesselSeed: number;
  readonly #vesselFsmCallbacks: VesselFsmCallbacks | undefined;
  readonly #groupConfig: NavalGroupConfig;
  readonly #wreckRetentionS: number;
  readonly #artilleryConfig: NavalArtilleryConfig;
  readonly #projectileConfig: BallisticProjectileConfig | undefined;
  readonly #impactConfig: ArtilleryImpactConfig | undefined;
  readonly #aiConfig: NavalAiSystemConfig;
  readonly #obstacles: readonly VisualObstacle[] | undefined;
  /** Hull contacts of the whole scenario. */
  readonly collisions: NavalCollisionSystem;
  #perceptionConfig: VesselPerceptionConfig;
  #stimuli: WorldStimuliState = EMPTY_WORLD_STIMULI;
  #snapshot: SimulationSnapshot;
  #nextTorpedoId = 1;
  #nextImpactId = 1;
  #nextGameplayEventId = 1;
  #nextShellId = 1;
  #nextArtilleryEventId = 1;
  #nextDepthChargeId = 1;
  #nextDepthChargeEventId = 1;
  #nextAsdicPingId = 1;
  #nextTorpedoEventId = 1;
  readonly #pendingShipIntel = new Map<string, VesselIntelEvent[]>();

  constructor(
    initialState: SubmarineState,
    config: SubmarineConfig = DEFAULT_SUBMARINE_CONFIG,
    initialShips: readonly NavalShipState[] = [],
    options?: SimulationOptions,
  ) {
    this.config = config;
    this.bathymetry = options?.bathymetry ?? config.bathymetry;
    this.vesselSeed = options?.vesselSeed ?? 96;
    this.#airMission = options?.aviation;
    this.#initialAirLighting = options?.initialAirLighting;
    this.#vesselFsmCallbacks = options?.vesselFsmCallbacks;
    this.#perceptionConfig = createPerceptionConfig(options?.perception);
    this.#groupConfig = options?.groupConfig ?? DEFAULT_NAVAL_GROUP_CONFIG;
    this.#wreckRetentionS = options?.wreckRetentionS ?? DEFAULT_SHIP_DAMAGE_CONFIG.wreckRetentionS;
    this.#artilleryConfig = options?.artilleryConfig ?? DEFAULT_NAVAL_ARTILLERY_CONFIG;
    this.#projectileConfig = options?.projectileConfig;
    this.#impactConfig = options?.impactConfig;
    this.#aiConfig = options?.aiConfig ?? DEFAULT_NAVAL_AI_CONFIG;
    this.#obstacles = options?.obstacles;
    this.collisions = new NavalCollisionSystem(options?.collisionConfig);
    const submarine = sanitizeState(initialState, config, this.bathymetry, this.vesselSeed);
    const ships = initialShips.map(sanitizeShip);
    const initialGroups = options?.groups ?? [];
    const initialConvoyContacts = stepConvoyContacts(
      {
        contacts: EMPTY_CONVOY_CONTACTS,
        groups: initialGroups,
        ships,
        submarine,
        periscopeDepthMaxM: config.periscopeDepthMaxM,
        perception: this.#perceptionConfig,
        timeS: 0,
      },
      config.convoyAutopilot.contacts,
    );
    this.#snapshot = {
      tick: 0,
      ...(this.#airMission ? { aviation: createAirspace(this.#airMission, this.vesselSeed) } : {}),
      timeS: 0,
      paused: false,
      submarine,
      diveState: getDiveState(submarine),
      ships,
      torpedoes: [],
      impacts: [],
      bathymetry: this.bathymetry,
      patrol: {
        maxDepthReachedM: submarine.depthM,
        distanceTravelledM: 0,
      },
      perception: this.#perceptionConfig,
      groups: initialGroups,
      convoyContacts: initialConvoyContacts,
      wrecks: [],
      gameplayEvents: [],
      encounters: Object.freeze((options?.encounters ?? []).map(createEncounterState)),
      artillery: syncArtilleryBatteries([], ships),
      shells: [],
      ballisticShells: [],
      artilleryEvents: [],
      smokePlumes: [],
      explosionStimuli: [],
      depthChargeRacks: syncDepthChargeRacks([], ships),
      depthCharges: [],
      depthChargeEvents: [],
      torpedoEvents: EMPTY_TORPEDO_EVENTS,
      collisionEvents: NO_COLLISION_EVENTS,
      collisionContacts: NO_COLLISION_CONTACTS,
      collisionWarning: null,
    };
  }

  get snapshot(): SimulationSnapshot {
    return this.#snapshot;
  }

  step(dtS: number, commands: readonly Command[] = []): SimulationSnapshot {
    if (!Number.isFinite(dtS) || dtS <= 0 || dtS > MAX_DT_S) {
      throw new RangeError(`Simulation.step: dtS must be in (0, ${MAX_DT_S}], got ${dtS}`);
    }
    const previous = this.#snapshot;
    let paused = previous.paused;
    let submarine = previous.submarine;
    let ships = previous.ships;
    let torpedoes: readonly TorpedoState[] = previous.torpedoes;
    let mutableTorpedoes: TorpedoState[] | null = null;
    let impacts = previous.impacts;
    let mutableImpacts: ImpactEvent[] | null = null;
    let vesselEventsByShipId: Map<string, VesselIntelEvent[]> | null = null;
    let groups = previous.groups ?? [];
    let convoyContacts = previous.convoyContacts ?? EMPTY_CONVOY_CONTACTS;
    let wrecks = previous.wrecks ?? [];
    let encounters = previous.encounters ?? [];
    let gameplayEvents = previous.gameplayEvents ?? [];
    let artillery = previous.artillery ?? [];
    let shells = previous.shells ?? [];
    let ballisticShells = previous.ballisticShells ?? [];
    let artilleryEvents = previous.artilleryEvents ?? [];
    let depthChargeRacks = previous.depthChargeRacks ?? [];
    let depthCharges = previous.depthCharges ?? [];
    let aviation = previous.aviation;
    let depthChargeEvents = previous.depthChargeEvents ?? [];
    let asdicPings: readonly AsdicPingEvent[] = previous.asdicPings ?? [];
    const prevTorpedoEvents = previous.torpedoEvents ?? EMPTY_TORPEDO_EVENTS;
    let addedTorpedoEvents: TorpedoEvent[] | null = null;
    const pushTorpedoEvent = (ev: Omit<TorpedoEvent, 'id'>): void => {
      addedTorpedoEvents ??= [];
      addedTorpedoEvents.push(Object.freeze({ id: this.#nextTorpedoEventId++, ...ev }));
    };
    let collisionEvents = previous.collisionEvents ?? NO_COLLISION_EVENTS;
    let collisionContacts = previous.collisionContacts ?? NO_COLLISION_CONTACTS;
    let collisionWarning = previous.collisionWarning ?? null;
    let artilleryFire: ArtilleryDebugCommand[] | null = null;
    let flakFireRequested = false;
    let deckGunFireRequested = false;

    for (const command of commands) {
      if (command.type === 'pause') {
        paused = command.paused;
      } else if (command.type === 'setPerceptionConfig') {
        if (command.lightingPreset !== undefined || command.visibilityFactor !== undefined)
          this.#initialAirLighting = undefined;
        this.#perceptionConfig = createPerceptionConfig({
          ...this.#perceptionConfig,
          ...(command.enabled !== undefined ? { enabled: command.enabled } : {}),
          ...(command.difficulty !== undefined ? { difficulty: command.difficulty } : {}),
          ...(command.visibilityFactor !== undefined && Number.isFinite(command.visibilityFactor)
            ? { visibilityFactor: command.visibilityFactor }
            : {}),
          ...(command.lightingPreset !== undefined
            ? { lightingPreset: command.lightingPreset }
            : {}),
          ...(command.weather !== undefined ? { weather: command.weather } : {}),
          ...(command.fogDensityAir !== undefined && Number.isFinite(command.fogDensityAir)
            ? { fogDensityAir: Math.max(0, command.fogDensityAir) }
            : {}),
        });
      } else if (command.type === 'debugSpawnSmoke') {
        if (Number.isFinite(command.positionM.x) && Number.isFinite(command.positionM.z)) {
          this.#stimuli = addSmokeStimulus(
            this.#stimuli,
            command,
            paused ? previous.timeS : previous.timeS + dtS,
            this.#aiConfig.smoke,
          );
        }
      } else if (command.type === 'injectVesselEvent') {
        if (!paused) {
          vesselEventsByShipId ??= new Map();
          let list = vesselEventsByShipId.get(command.shipId);
          if (!list) {
            list = [];
            vesselEventsByShipId.set(command.shipId, list);
          }
          list.push(command.event);
        }
      } else if (command.type === 'debugSetVessel') {
        const eventTimeS = paused ? previous.timeS : previous.timeS + dtS;
        ships = ships.map((ship) =>
          ship.id === command.shipId ? applyShipDebugPatch(ship, command, eventTimeS) : ship,
        );
      } else if (command.type === 'debugDamageVessel') {
        const idx = ships.findIndex((s) => s.id === command.shipId);
        const struck = idx >= 0 ? ships[idx] : undefined;
        if (struck && struck.damageState !== 'sunk') {
          const localX = command.localX ?? struck.hull.halfBeamM;
          const localZ = command.localZ ?? 0;
          const depthM = command.depthM ?? this.config.torpedoRunDepthM;
          const power = command.powerFraction ?? 1;
          const eventTimeS = paused ? previous.timeS : previous.timeS + dtS;
          const rad = struck.headingDeg * DEG_TO_RAD;
          const sinH = Math.sin(rad);
          const cosH = Math.cos(rad);
          const worldX = struck.positionM.x + localX * cosH + localZ * sinH;
          const worldZ = struck.positionM.z - localX * sinH + localZ * cosH;
          const updated = applyShipHit(
            struck,
            localX,
            undefined,
            power,
            eventTimeS,
            localZ,
            depthM,
          );
          const nextShips = [...ships];
          nextShips[idx] = updated;
          ships = nextShips;
          if (!mutableImpacts) {
            mutableImpacts = [...impacts];
            impacts = mutableImpacts;
          }
          mutableImpacts.push({
            id: this.#nextImpactId++,
            timeS: eventTimeS,
            torpedoId: 0,
            targetId: struck.id,
            positionM: { x: worldX, z: worldZ },
            depthM,
            localX,
            localZ,
            powerFraction: power,
          });
        }
      } else if (command.type === 'debugStructureVessel') {
        const eventTimeS = paused ? previous.timeS : previous.timeS + dtS;
        ships = ships.map((ship) =>
          ship.id === command.shipId
            ? applyStructureDebug(
                ship,
                command.action,
                command.index,
                command.amount ?? (command.action === 'fire' ? 0.9 : 0.5),
                eventTimeS,
              )
            : ship,
        );
      } else if (command.type === 'debugRespawnVessel') {
        const clean = sanitizeShip(command.ship);
        const idx = ships.findIndex((s) => s.id === clean.id);
        if (idx >= 0) {
          const prevGen = ships[idx]?.spawnGeneration ?? 0;
          const nextShips = [...ships];
          nextShips[idx] = {
            ...clean,
            spawnGeneration: Math.max(clean.spawnGeneration ?? 0, prevGen + 1),
          };
          ships = nextShips;
        } else {
          ships = [...ships, { ...clean, spawnGeneration: (clean.spawnGeneration ?? 0) + 1 }];
        }
      } else if (command.type === 'triggerEncounter') {
        encounters = triggerEncounterManually(
          encounters,
          command.encounterId,
          ships,
          paused ? previous.timeS : previous.timeS + dtS,
          command.datumM,
        );
      } else if (command.type === 'debugArtillery') {
        if (command.action === 'fire') {
          if (!paused) (artilleryFire ??= []).push(command);
        } else {
          artillery = applyArtilleryControl(syncArtilleryBatteries(artillery, ships), command);
        }
      } else if (command.type === 'debugSubmarineDamage') {
        const eventTimeS = paused ? previous.timeS : previous.timeS + dtS;
        if (command.action === 'repairAll') {
          submarine = {
            ...submarine,
            damage: INTACT_SUBMARINE_DAMAGE,
            blastDynamics: IDLE_SUBMARINE_BLAST_DYNAMICS,
            pressure: createPressureState({
              depthM: submarine.depthM,
              vesselSeed: this.vesselSeed,
              initialHullIntegrity: 1,
              physics: this.config.pressurePhysics,
              hull: this.config.pressureHull,
            }),
          };
        } else if (command.action === 'critical' && submarine.pressure) {
          let nextDmg = applyDirectSubsystemDamage(
            submarine.damage,
            'watertightness',
            0.72,
            eventTimeS,
            this.#artilleryConfig.submarineDamage,
          );
          nextDmg = applyDirectSubsystemDamage(
            nextDmg,
            'electricalSystems',
            0.68,
            eventTimeS,
            this.#artilleryConfig.submarineDamage,
          );
          nextDmg = applyDirectSubsystemDamage(
            nextDmg,
            'rudders',
            0.55,
            eventTimeS,
            this.#artilleryConfig.submarineDamage,
          );
          const targetHull = 0.2;
          const hullDelta = Math.max(0, submarine.pressure.hullIntegrity - targetHull);
          submarine = {
            ...submarine,
            damage: Object.freeze({
              ...nextDmg,
              leakRatePerS: Math.max(nextDmg.leakRatePerS, 0.018),
              instrumentFlickerS: Math.max(nextDmg.instrumentFlickerS ?? 0, 2.2),
            }),
            pressure: applyExternalHullDamage(
              submarine.pressure,
              hullDelta,
              'depthCharge',
              eventTimeS,
              submarine.depthM,
              submarine.positionM,
              {
                floodingAdded: Math.max(0, 0.52 - submarine.pressure.flooding),
                stressAdded: 0.45,
              },
            ),
          };
        } else if (command.action === 'destroy' && submarine.pressure) {
          submarine = {
            ...submarine,
            pressure: applyExternalHullDamage(
              submarine.pressure,
              1,
              'gunfire',
              eventTimeS,
              submarine.depthM,
              submarine.positionM,
              { floodingAdded: 1, stressAdded: 1 },
            ),
          };
        } else if (command.action === 'flooding' && submarine.pressure) {
          const floodAdd = command.delta ?? 0.25;
          submarine = {
            ...submarine,
            damage: applyDirectSubsystemDamage(
              submarine.damage,
              'watertightness',
              floodAdd * 0.8,
              eventTimeS,
              this.#artilleryConfig.submarineDamage,
            ),
            pressure: applyExternalHullDamage(
              submarine.pressure,
              0,
              'gunfire',
              eventTimeS,
              submarine.depthM,
              submarine.positionM,
              { floodingAdded: floodAdd, stressAdded: 0.12 },
            ),
          };
        } else if (command.action === 'subsystem' && command.subsystem) {
          const nextDmg = applyDirectSubsystemDamage(
            submarine.damage,
            command.subsystem,
            command.delta ?? 0.95,
            eventTimeS,
            this.#artilleryConfig.submarineDamage,
          );
          submarine = { ...submarine, damage: nextDmg };
        } else if (command.action === 'nearMiss') {
          const distM = 10;
          const rad = submarine.headingDeg * DEG_TO_RAD;
          const wx = submarine.positionM.x + Math.cos(rad) * distM;
          const wz = submarine.positionM.z - Math.sin(rad) * distM;
          const nm = applySubmarineNearMiss(
            {
              damage: submarine.damage,
              pressure: submarine.pressure,
              distanceM: distM,
              shellPower: 1.0,
              timeS: eventTimeS,
            },
            this.#artilleryConfig.submarineDamage,
          );
          submarine = {
            ...submarine,
            damage: nm.damage,
            ...(submarine.pressure
              ? {
                  pressure: applyExternalHullDamage(
                    submarine.pressure,
                    nm.hullDamage,
                    'gunfire',
                    eventTimeS,
                    submarine.depthM,
                    submarine.positionM,
                    { floodingAdded: nm.floodingAdded, stressAdded: nm.stressAdded },
                  ),
                }
              : {}),
          };
          artilleryEvents = [
            ...artilleryEvents,
            Object.freeze({
              id: this.#nextArtilleryEventId++,
              kind: 'waterImpact' as const,
              timeS: eventTimeS,
              shipId: 'dev-sandbox',
              mountId: 'dev',
              shellId: this.#nextShellId++,
              positionM: Object.freeze({ x: wx, z: wz }),
              heightM: 0,
              caliberMm: 120,
              nearMiss: true,
              nearMissIntensity: nm.intensity,
            }),
          ];
        } else if (command.action === 'shellHit') {
          const zone = command.zone ?? 'midships';
          const coords =
            zone === 'bow'
              ? { lx: 1.7, ly: 0.9, lz: 18 }
              : zone === 'stern'
                ? { lx: -1.7, ly: 0.9, lz: -18 }
                : zone === 'waterline'
                  ? { lx: 2.3, ly: 0.1, lz: 2 }
                  : zone === 'conningTower'
                    ? { lx: 1.1, ly: 3.1, lz: 0.5 }
                    : { lx: 2.2, ly: 1.0, lz: 0 };
          const outcome = applySubmarineShellHit(
            {
              damage: submarine.damage,
              pressure: submarine.pressure,
              baseHullDamage: this.#artilleryConfig.hullHitDamage,
              shellPower: 1.0,
              localX: coords.lx,
              localY: coords.ly,
              localZ: coords.lz,
              ...(command.surfaceKind ? { surfaceKind: command.surfaceKind } : {}),
              timeS: eventTimeS,
              depthM: submarine.depthM,
              positionM: submarine.positionM,
            },
            this.#artilleryConfig.submarineDamage,
          );
          const rad = submarine.headingDeg * DEG_TO_RAD;
          const sinH = Math.sin(rad);
          const cosH = Math.cos(rad);
          const wx = submarine.positionM.x + coords.lx * cosH + coords.lz * sinH;
          const wz = submarine.positionM.z - coords.lx * sinH + coords.lz * cosH;
          const wy = 4.74 - submarine.depthM + coords.ly;
          const nx = Math.sign(coords.lx || 1) * cosH;
          const nz = -Math.sign(coords.lx || 1) * sinH;
          submarine = {
            ...submarine,
            damage: outcome.damage,
            ...(submarine.pressure
              ? {
                  pressure: applyExternalHullDamage(
                    submarine.pressure,
                    outcome.hullDamage,
                    'gunfire',
                    eventTimeS,
                    submarine.depthM,
                    submarine.positionM,
                    { floodingAdded: outcome.floodingAdded, stressAdded: outcome.stressAdded },
                  ),
                }
              : {}),
          };
          artilleryEvents = [
            ...artilleryEvents,
            Object.freeze({
              id: this.#nextArtilleryEventId++,
              kind: 'submarineHit' as const,
              timeS: eventTimeS,
              shipId: 'dev-sandbox',
              mountId: 'dev',
              shellId: this.#nextShellId++,
              positionM: Object.freeze({ x: wx, z: wz }),
              heightM: wy,
              caliberMm: 120,
              targetId: 'submarine',
              damage: outcome.hullDamage,
              localX: coords.lx,
              localY: coords.ly,
              localZ: coords.lz,
              normalX: nx,
              normalY: 0.25,
              normalZ: nz,
              subHitZone: outcome.zone,
              subSurfaceKind: outcome.surfaceKind,
              subFaultKind: outcome.faultKind,
              affectedSubsystems: outcome.affectedSubsystems,
              fireIgnited: outcome.fireIgnited,
              floodingAdded: outcome.floodingAdded > 0.01,
            }),
          ];
        }
      } else if (command.type === 'debugDepthCharge') {
        const eventTimeS = paused ? previous.timeS : previous.timeS + dtS;
        const dcCfg = this.#aiConfig.depthCharges;
        const resolvedDepthM =
          command.triggerDepthM !== undefined
            ? command.triggerDepthM
            : command.depthOffsetM !== undefined
              ? submarine.depthM + command.depthOffsetM
              : Math.max(22, submarine.depthM);
        const baseDepth = clamp(resolvedDepthM, 10, dcCfg.maxTriggerDepthM);
        const offsetM = Math.max(0, command.offsetM ?? 14);
        const rad = submarine.headingDeg * DEG_TO_RAD;
        const isSalvo = command.action === 'detonateSalvo';
        const isNear = command.action === 'detonateNear' || isSalvo;
        const count =
          command.action === 'dropStick'
            ? 4
            : isSalvo
              ? clamp(Math.round(command.salvoCount ?? 4), 2, 6)
              : 1;
        const salvoIntervalS = clamp(command.salvoIntervalS ?? 0.55, 0.15, 2.0);
        const spawned: (typeof depthCharges)[number][] = [];
        const newEvents: (typeof depthChargeEvents)[number][] = [];
        for (let k = 0; k < count; k++) {
          let px: number;
          let pz: number;
          let launchMode: 'sternRail' | 'throwerPort' | 'throwerStarboard' = 'sternRail';
          let triggerM: number;

          if (isNear) {
            // Directional placement relative to submarine heading (0° = bow, 90° = starboard).
            const relDeg =
              command.bearingRelDeg !== undefined
                ? command.bearingRelDeg + (isSalvo ? (k - (count - 1) * 0.5) * 18 : 0)
                : isSalvo
                  ? 90 + (k % 2 === 0 ? -1 : 1) * (25 + k * 14)
                  : 90;
            const relRad = relDeg * DEG_TO_RAD;
            const localX = Math.sin(relRad) * offsetM;
            const localZ = Math.cos(relRad) * offsetM;
            px = submarine.positionM.x + Math.sin(rad) * localZ + Math.cos(rad) * localX;
            pz = submarine.positionM.z + Math.cos(rad) * localZ - Math.sin(rad) * localX;
            triggerM = clamp(
              baseDepth + (isSalvo ? (k - (count - 1) * 0.5) * 4 : 0),
              10,
              dcCfg.maxTriggerDepthM,
            );
            launchMode =
              localX < -1 ? 'throwerPort' : localX > 1 ? 'throwerStarboard' : 'sternRail';
          } else {
            const along = (k - (count - 1) * 0.5) * 18;
            const lat = k === 1 ? -offsetM : k === 2 ? offsetM : 6;
            px = submarine.positionM.x + Math.sin(rad) * along + Math.cos(rad) * lat;
            pz = submarine.positionM.z + Math.cos(rad) * along - Math.sin(rad) * lat;
            launchMode = k === 1 ? 'throwerPort' : k === 2 ? 'throwerStarboard' : 'sternRail';
            triggerM = clamp(
              baseDepth + (k - (count - 1) * 0.5) * 6,
              dcCfg.minTriggerDepthM,
              dcCfg.maxTriggerDepthM,
            );
          }

          const id = this.#nextDepthChargeId++;
          const baseCharge = createDeployedDepthCharge({
            id,
            shipId: ships.find((s) => s.role !== 'merchant')?.id ?? 'dev-escort',
            positionM: { x: px, z: pz },
            headingDeg: submarine.headingDeg,
            shipSpeedMps: 6,
            triggerDepthM: triggerM,
            launchMode,
            timeS: eventTimeS,
            ...(command.intensity !== undefined ? { intensity: command.intensity } : {}),
            config: dcCfg,
          });
          // Stagger consecutive salvos cleanly through the real sinking entity lifecycle so each
          // charge triggers its own single detonation, physics impulse & damage event.
          const startDepthM = isNear
            ? Math.max(
                1.5,
                triggerM - 0.18 - (isSalvo ? k * salvoIntervalS * baseCharge.sinkRateMps : 0),
              )
            : baseCharge.depthM;
          const charge = isNear
            ? Object.freeze({
                ...baseCharge,
                state: 'ACTIVE' as const,
                depthM: startDepthM,
                triggerDepthM: triggerM,
                velocityMps: Object.freeze({ x: 0, y: baseCharge.sinkRateMps, z: 0 }),
              })
            : baseCharge;
          spawned.push(charge);
          newEvents.push(
            Object.freeze({
              id: this.#nextDepthChargeEventId++,
              kind: 'drop' as const,
              timeS: eventTimeS,
              shipId: charge.shipId,
              chargeId: charge.id,
              positionM: charge.positionM,
              depthM: charge.depthM,
              launchMode,
            }),
          );
        }
        depthCharges = Object.freeze([...depthCharges, ...spawned]);
        depthChargeEvents = Object.freeze([...depthChargeEvents, ...newEvents]);
      } else if (command.type === 'debugAsdicPing') {
        const eventTimeS = paused ? previous.timeS : previous.timeS + dtS;
        const sender =
          (command.shipId ? ships.find((s) => s.id === command.shipId) : undefined) ??
          ships.find((s) => s.role !== 'merchant' && s.damageState !== 'sunk');
        if (sender) {
          const dx = submarine.positionM.x - sender.positionM.x;
          const dz = submarine.positionM.z - sender.positionM.z;
          const dist = Math.hypot(dx, dz);
          const bearingDeg = ((Math.atan2(dx, dz) * 180) / Math.PI + 360) % 360;
          const hit =
            command.hitTarget ??
            (submarine.depthM >= this.#aiConfig.sonar.minTargetDepthM &&
              dist <= this.#aiConfig.sonar.baseRangeM);
          const echo = hit
            ? Math.max(0.25, 1 - dist / Math.max(1, this.#aiConfig.sonar.baseRangeM))
            : 0;
          asdicPings = Object.freeze([
            ...asdicPings,
            Object.freeze({
              id: this.#nextAsdicPingId++,
              timeS: eventTimeS,
              shipId: sender.id,
              positionM: Object.freeze({ x: sender.positionM.x, z: sender.positionM.z }),
              headingDeg: sender.headingDeg,
              sweepBearingDeg: bearingDeg,
              rangeM: this.#aiConfig.sonar.baseRangeM,
              cadenceS: this.#aiConfig.sonar.activePingIntervalS,
              hitTarget: hit,
              echoStrength: echo,
              pingIntensity: hit ? 0.96 : 0.78,
              inActiveHunt: true,
            }),
          ]);
        }
      } else if (command.type === 'debugForceContactLost') {
        const eventTimeS = paused ? previous.timeS : previous.timeS + dtS;
        const targetShip =
          (command.shipId ? ships.find((s) => s.id === command.shipId) : undefined) ??
          ships.find((s) => s.role !== 'merchant' && s.damageState !== 'sunk');
        if (targetShip) {
          ships = ships.map((s) => {
            if (s.id !== targetShip.id) return s;
            const lostContacts = (s.contacts ?? []).map((c) =>
              Object.freeze({
                ...c,
                active: false,
                activeStimuli: Object.freeze([]),
                hasVisualLock: false,
                hasSubmergedTrack: false,
                status: 'lost' as const,
                consecutiveHits: 0,
                confidence: Math.min(c.confidence, 0.28),
              }),
            );
            return {
              ...s,
              contacts: Object.freeze(lostContacts),
              targeting: s.targeting
                ? Object.freeze({
                    ...s.targeting,
                    selectedTarget: null,
                    invalidReason: 'contactLost' as const,
                    recommendedWeapon: 'none' as const,
                    gunBlockReason: 'noValidTarget' as const,
                    depthChargeBlockReason: 'noValidTarget' as const,
                  })
                : s.targeting,
              ...(s.ai
                ? {
                    ai: recordDirectAiTransition(
                      {
                        ...s.ai,
                        knowledge: Object.freeze({
                          ...s.ai.knowledge,
                          confidence: Math.min(s.ai.knowledge.confidence, 0.25),
                          lastIntelKind: 'contactLost' as const,
                          lastIntelTimeS: eventTimeS,
                        }),
                      },
                      'SEARCHING',
                      eventTimeS,
                      'contactLost',
                      24,
                      'contactLost',
                    ),
                  }
                : {}),
            };
          });
        }
      } else if (command.type === 'debugSpawnEscort') {
        const escortIndex = ships.filter((s) => s.role === 'destroyer').length + 1;
        const rad = submarine.headingDeg * DEG_TO_RAD;
        const spawnX = submarine.positionM.x + Math.cos(rad) * 650 - Math.sin(rad) * 320;
        const spawnZ = submarine.positionM.z - Math.sin(rad) * 650 - Math.cos(rad) * 320;
        const factory = escortIndex % 2 === 0 ? createTribalClassDestroyer : createGClassDestroyer;
        const escort = sanitizeShip(
          factory({
            id: `destroyer-dev-${escortIndex}`,
            name:
              escortIndex % 2 === 0
                ? `HMS Cossack G03 #${escortIndex}`
                : `HMS Garland H37 #${escortIndex}`,
            positionM: { x: spawnX, z: spawnZ },
            headingDeg: (submarine.headingDeg + 270) % 360,
            speedMps: 8,
            waypoints: [
              { x: submarine.positionM.x + 250, z: submarine.positionM.z + 250 },
              { x: submarine.positionM.x - 250, z: submarine.positionM.z - 250 },
            ],
            loopPatrol: true,
          }),
        );
        ships = [...ships, escort];
      } else if (command.type === 'debugRemoveVessel') {
        ships = ships.filter((s) => s.id !== command.shipId);
      } else if (command.type === 'debugDeckGun') {
        const prevGun = submarine.deckGun ?? createArtilleryMount(this.config.deckGun);
        const nextCond =
          command.condition !== undefined && Number.isFinite(command.condition)
            ? Math.max(0, Math.min(1, command.condition))
            : prevGun.condition;
        const nextAmmo =
          command.ammoRemaining !== undefined && Number.isFinite(command.ammoRemaining)
            ? Math.max(0, Math.min(prevGun.maxAmmo, Math.round(command.ammoRemaining)))
            : prevGun.ammoRemaining;
        submarine = {
          ...submarine,
          deckGun: Object.freeze({
            ...prevGun,
            condition: nextCond,
            ammoRemaining: nextAmmo,
            reloadRemainingS: nextAmmo <= 0 ? 0 : prevGun.reloadRemainingS,
            state:
              nextCond <= 0
                ? 'DESTROYED'
                : prevGun.state === 'DESTROYED'
                  ? 'INACTIVE'
                  : prevGun.state,
            blockReason:
              nextCond <= 0 ? 'destroyed' : nextAmmo <= 0 ? 'outOfAmmo' : prevGun.blockReason,
          }),
        };
      } else if (submarine.pressure?.imploded) {
        // Controls are permanently disabled once the pressure hull collapses.
        continue;
      } else if (command.type === 'reportConvoyContact') {
        convoyContacts = applyRadioConvoyReport(
          convoyContacts,
          command,
          paused ? previous.timeS : previous.timeS + dtS,
          this.config.convoyAutopilot.contacts,
        );
      } else if (command.type === 'engageConvoyAutopilot') {
        if (!submarine.pressure?.imploded) {
          const contact = convoyContacts.find((c) => c.id === command.contactId);
          if (contact) {
            const eventTimeS = paused ? previous.timeS : previous.timeS + dtS;
            const nextAuto = engageConvoyAutopilot(
              contact,
              submarine.positionM,
              submarine.speedMps,
              eventTimeS,
              this.config.convoyAutopilot,
            );
            submarine = {
              ...submarine,
              route: disengageRoute(submarine.route ?? EMPTY_ROUTE),
              steering: { ...(submarine.steering ?? STEERING_AT_REST), mode: 'heading' },
              convoyAutopilot: nextAuto,
            };
          }
        }
      } else if (command.type === 'setFlakManned' || command.type === 'setFlakAim') {
        const mount = submarine.flak ?? createArtilleryMount(this.config.flak);
        submarine = {
          ...submarine,
          flak:
            command.type === 'setFlakManned'
              ? setMountManned(mount, command.manned)
              : setMountAim(mount, command.azimuthDeg, command.elevationDeg, this.config.flak),
        };
      } else if (command.type === 'fireFlak') {
        if (!paused) flakFireRequested = true;
      } else if (command.type === 'setDeckGunManned') {
        const gun = submarine.deckGun ?? createArtilleryMount(this.config.deckGun);
        submarine = { ...submarine, deckGun: setMountManned(gun, Boolean(command.manned)) };
      } else if (command.type === 'setDeckGunAim') {
        const gun = submarine.deckGun ?? createArtilleryMount(this.config.deckGun);
        submarine = {
          ...submarine,
          deckGun: setMountAim(gun, command.azimuthDeg, command.elevationDeg, this.config.deckGun),
        };
      } else if (command.type === 'fireDeckGun') {
        if (!paused) deckGunFireRequested = true;
      } else if (command.type === 'launchTorpedo' || command.type === 'launchSternTorpedo') {
        if (!paused) {
          const isStern = command.type === 'launchSternTorpedo';
          const location = isStern ? 'stern' : 'bow';
          const check = evaluateTorpedoLaunch(submarine, this.config, location);
          const eventTimeS = previous.timeS + dtS;
          if (check.allowed) {
            const launched = createLaunchedTorpedo(
              this.#nextTorpedoId++,
              submarine,
              this.config,
              location,
              TARGET_SUBMARINE_ENTITY_ID,
            );
            submarine = launched.submarine;
            if (!mutableTorpedoes) {
              mutableTorpedoes = [...torpedoes];
              torpedoes = mutableTorpedoes;
            }
            mutableTorpedoes.push(launched.torpedo);
            pushTorpedoEvent({
              timeS: eventTimeS,
              kind: 'launched',
              tubeId: check.tubeId,
              location,
              remainingLoaded: submarine.torpedoSystem?.loadedCount ?? 0,
              reserveAmmo: submarine.torpedoSystem?.reserveAmmo ?? 0,
            });
          } else if (check.reason !== 'cooldown') {
            pushTorpedoEvent({
              timeS: eventTimeS,
              kind: check.reason,
              location,
              remainingLoaded: submarine.torpedoSystem?.loadedCount ?? 0,
              reserveAmmo: submarine.torpedoSystem?.reserveAmmo ?? 0,
            });
          }
        }
      } else {
        if (
          !paused &&
          command.type === 'toggleTorpedoDoor' &&
          submarine.torpedoDoorState === 'CLOSED' &&
          isTorpedoDepthExceeded(submarine.depthM, this.config)
        ) {
          pushTorpedoEvent({
            timeS: previous.timeS + dtS,
            kind: 'depthBlocked',
            location: 'bow',
            remainingLoaded: submarine.torpedoSystem?.loadedCount ?? 0,
            reserveAmmo: submarine.torpedoSystem?.reserveAmmo ?? 0,
          });
        }
        submarine = applyHelmCommand(submarine, command, this.config);
      }
    }

    const nextTimeS = paused ? previous.timeS : previous.timeS + dtS;
    const prevPatrol = previous.patrol ?? {
      maxDepthReachedM: previous.submarine.depthM,
      distanceTravelledM: 0,
    };
    let patrol = prevPatrol;

    if (!paused) {
      const prevX = submarine.positionM.x;
      const prevZ = submarine.positionM.z;
      const prevAuto = submarine.convoyAutopilot ?? IDLE_CONVOY_AUTOPILOT;
      if (prevAuto.status === 'active') {
        const autoStep = stepConvoyAutopilot(
          {
            state: prevAuto,
            contacts: convoyContacts,
            submarinePosM: submarine.positionM,
            submarineSpeedMps: submarine.speedMps,
            submarineImploded: Boolean(submarine.pressure?.imploded),
            timeS: nextTimeS,
          },
          this.config.convoyAutopilot,
        );
        const disengagedNow = autoStep.state.status !== 'active';
        submarine = {
          ...submarine,
          convoyAutopilot: autoStep.state,
          ...(disengagedNow ? { targetHeadingDeg: submarine.headingDeg } : {}),
        };
      }
      submarine = stepSubmarine(submarine, this.config, dtS, nextTimeS, this.bathymetry);
      if (!submarine.pressure?.imploded) {
        const currentArmament = sanitizeTorpedoArmamentState(
          submarine.torpedoSystem,
          submarine.torpedoesRemaining,
          submarine.torpedoCooldownS,
          this.config,
          submarine.damage,
        );
        const armStep = stepTorpedoArmament(
          currentArmament,
          this.config,
          dtS,
          nextTimeS,
          this.#nextTorpedoEventId,
          submarine.damage,
        );
        this.#nextTorpedoEventId = armStep.nextEventId;
        if (armStep.events.length > 0) {
          addedTorpedoEvents ??= [];
          for (let i = 0; i < armStep.events.length; i++) {
            addedTorpedoEvents.push(armStep.events[i]!);
          }
        }
        if (
          armStep.system !== submarine.torpedoSystem ||
          armStep.system.launchCooldownS !== submarine.torpedoCooldownS
        ) {
          submarine = {
            ...submarine,
            torpedoSystem: armStep.system,
            torpedoCooldownS: armStep.system.launchCooldownS,
            torpedoesRemaining: totalRemainingBowTorpedoes(armStep.system),
          };
        }
      }
      const stepDistM = Math.hypot(submarine.positionM.x - prevX, submarine.positionM.z - prevZ);
      patrol = {
        maxDepthReachedM: Math.max(prevPatrol.maxDepthReachedM, submarine.depthM),
        distanceTravelledM: prevPatrol.distanceTravelledM + stepDistM,
      };
      this.#stimuli = stepWorldStimuli({
        current: this.#stimuli,
        ships,
        submarine,
        impacts,
        artilleryEvents,
        depthChargeEvents,
        timeS: nextTimeS,
        dtS,
        smokeConfig: this.#aiConfig.smoke,
        explosionConfig: this.#aiConfig.explosions,
      });
      if (aviation && this.#airMission) {
        const smoke =
          this.#stimuli.smokePlumes.find((p) => p.sourceEntityId === 'submarine')?.intensity ?? 0;
        aviation = stepAviation(
          aviation,
          {
            mission: this.#airMission,
            submarine,
            ships,
            groups,
            perception: this.#initialAirLighting
              ? { ...this.#perceptionConfig, ...this.#initialAirLighting }
              : this.#perceptionConfig,
            smoke,
          },
          nextTimeS,
          dtS,
        );
        for (const { shipId, fix } of aviation.intel) {
          const events = this.#pendingShipIntel.get(shipId) ?? [];
          events.push({
            kind: 'distressReport',
            positionM: fix.positionM,
            confidence: AIR.radioConfidence,
            source: 'aircraft',
          });
          this.#pendingShipIntel.set(shipId, events);
        }
        const report = aviation.report;
        if (report && report !== previous.aviation?.report) {
          convoyContacts = applyRadioConvoyReport(
            convoyContacts,
            { ...report, contactId: report.groupId },
            nextTimeS,
            this.config.convoyAutopilot.contacts,
          );
        }
        for (const p of aviation.drops) {
          const id = this.#nextDepthChargeId++;
          const shipId = 'air-' + p.id,
            positionM = { x: p.x, z: p.z };
          const cfg = this.#aiConfig.depthCharges;
          const charge = createDeployedDepthCharge({
            aircraft: p,
            id,
            shipId,
            positionM,
            headingDeg: p.headingDeg,
            shipSpeedMps: p.speedMps,
            launchMode: 'aircraft',
            triggerDepthM: AIR.fuseM,
            timeS: nextTimeS,
            config: cfg,
          });
          depthCharges = [...depthCharges, charge];
          depthChargeEvents = [
            ...depthChargeEvents,
            {
              kind: 'drop',
              id: this.#nextDepthChargeEventId++,
              chargeId: id,
              shipId,
              positionM,
              timeS: nextTimeS,
              launchMode: 'aircraft',
              depthM: -p.altitudeM,
            },
          ];
        }
      }
      const pingRetention = this.#aiConfig.sonar.pingEventRetentionS ?? 5;
      if (asdicPings.length > 0) {
        asdicPings = Object.freeze(asdicPings.filter((p) => nextTimeS - p.timeS <= pingRetention));
      }
      let sensorReports: ReadonlyMap<string, readonly VesselIntelEvent[]> | undefined;
      if (this.#perceptionConfig.enabled) {
        const perc = stepNavalDetection({
          ships,
          submarine,
          torpedoes,
          stimuli: this.#stimuli,
          timeS: nextTimeS,
          dtS,
          perceptionConfig: this.#perceptionConfig,
          aiConfig: this.#aiConfig,
          nextAsdicPingId: this.#nextAsdicPingId,
          ...(this.#obstacles ? { obstacles: this.#obstacles } : {}),
        });
        ships = perc.ships;
        sensorReports = perc.eventsByShipId;
        this.#nextAsdicPingId = perc.nextAsdicPingId;
        if (perc.asdicPings.length > 0) {
          asdicPings = Object.freeze([...asdicPings, ...perc.asdicPings]);
        }
        if (perc.eventsByShipId.size > 0) {
          vesselEventsByShipId ??= new Map();
          for (const [shipId, evs] of perc.eventsByShipId) {
            let list = vesselEventsByShipId.get(shipId);
            if (!list) {
              list = [];
              vesselEventsByShipId.set(shipId, list);
            }
            list.push(...evs);
          }
        }
      }
      const plan = planNavalGroups(groups, ships, nextTimeS, dtS, this.#groupConfig, sensorReports);
      groups = plan.groups;
      ships = plan.ships;
      for (const [shipId, evs] of plan.intel) {
        vesselEventsByShipId ??= new Map();
        let list = vesselEventsByShipId.get(shipId);
        if (!list) {
          list = [];
          vesselEventsByShipId.set(shipId, list);
        }
        list.push(...evs);
      }
      if (encounters.length > 0) {
        const dispatch = dispatchEncounterIntel(encounters, ships, nextTimeS);
        encounters = dispatch.encounters;
        if (dispatch.enablePerception && !this.#perceptionConfig.enabled) {
          this.#perceptionConfig = createPerceptionConfig({
            ...this.#perceptionConfig,
            enabled: true,
          });
        }
        if (dispatch.intel) {
          for (const [shipId, evs] of dispatch.intel) {
            vesselEventsByShipId ??= new Map();
            let list = vesselEventsByShipId.get(shipId);
            if (!list) {
              list = [];
              vesselEventsByShipId.set(shipId, list);
            }
            list.push(...evs);
          }
        }
      }
      if (this.#pendingShipIntel.size > 0) {
        for (const [shipId, evs] of this.#pendingShipIntel) {
          vesselEventsByShipId ??= new Map();
          let list = vesselEventsByShipId.get(shipId);
          if (!list) {
            list = [];
            vesselEventsByShipId.set(shipId, list);
          }
          list.push(...evs);
        }
        this.#pendingShipIntel.clear();
      }
      ships = stepShips(ships, dtS, {
        timeS: nextTimeS,
        bathymetry: this.bathymetry,
        ...(vesselEventsByShipId ? { eventsByShipId: vesselEventsByShipId } : {}),
        ...(this.#vesselFsmCallbacks ? { callbacks: this.#vesselFsmCallbacks } : {}),
        formation: plan.guidance,
        groupConfig: this.#groupConfig,
        ...(submarine.depthM < this.config.periscopeDepthMinM && !submarine.pressure?.imploded
          ? { surfacedBoat: boatObstacle(submarine) }
          : {}),
      });
      const collided = this.collisions.step({
        ships,
        previousShips: previous.ships,
        submarine,
        previousSubmarine: previous.submarine,
        surfacedDraughtM: this.config.dive.surfacedDraughtM,
        timeS: nextTimeS,
        dtS,
      });
      ships = collided.ships;
      submarine = collided.submarine;
      collisionEvents = collided.events;
      collisionContacts = collided.contacts;
      collisionWarning = collided.warning;
      const torpedoResult = stepTorpedoes(
        torpedoes,
        ships,
        impacts,
        nextTimeS,
        dtS,
        this.config,
        this.#nextImpactId,
      );
      torpedoes = torpedoResult.torpedoes;
      ships = torpedoResult.ships;
      impacts = torpedoResult.impacts;
      this.#nextImpactId = torpedoResult.nextImpactId;
      const gunnery = stepNavalArtillery(
        {
          batteries: artillery,
          shells,
          ballisticShells,
          events: artilleryEvents,
          ships,
          submarine,
          encounters,
          impacts,
          fireCommands: artilleryFire ?? [],
          deckGunFireRequested,
          flakFireRequested,
          flakConfig: this.config.flak,
          surfacedDraughtM: this.config.dive.surfacedDraughtM,
          deckGunConfig: this.config.deckGun,
          perception: this.#perceptionConfig,
          ...(this.#projectileConfig ? { projectileConfig: this.#projectileConfig } : {}),
          ...(this.#impactConfig ? { impactConfig: this.#impactConfig } : {}),
          timeS: nextTimeS,
          dtS,
          nextShellId: this.#nextShellId,
          nextEventId: this.#nextArtilleryEventId,
        },
        this.#artilleryConfig,
      );
      artillery = gunnery.batteries;
      shells = gunnery.shells;
      ballisticShells = gunnery.ballisticShells;
      if (aviation?.flights.length && ballisticShells.length) {
        const flights = aviation.flights.slice();
        let notices = aviation.notices;
        ballisticShells = ballisticShells.filter((shell) => {
          if (shell.ownerId !== 'submarine') return true;
          const i = flights.findIndex((p) =>
            crossesAirframe(p, shell.prevPositionM, shell.positionM, Math.min(dtS, shell.ageS)),
          );
          if (i < 0) return true;
          const before = flights[i]!;
          const hit = hitAircraft(before, shell.shellPower);
          flights[i] = hit;
          if (before.spotted && before.health > 0)
            notices = [
              ...notices,
              before.model === 'condor' ? 'friendlyHit' : hit.health === 0 ? 'down' : 'hit',
            ];
          return false;
        });
        aviation = { ...aviation, flights, notices };
      }
      artilleryEvents = gunnery.events;
      ships = gunnery.ships;
      if (gunnery.flak) submarine = { ...submarine, flak: gunnery.flak };
      if (gunnery.deckGun) {
        submarine = { ...submarine, deckGun: gunnery.deckGun };
      }
      if (gunnery.submarineCombatDamage) {
        submarine = { ...submarine, damage: gunnery.submarineCombatDamage };
      }
      this.#nextShellId = gunnery.nextShellId;
      this.#nextArtilleryEventId = gunnery.nextEventId;
      if (
        (gunnery.submarineDamage > 0 ||
          gunnery.submarineFloodingAdded > 0 ||
          gunnery.submarineStressAdded > 0) &&
        submarine.pressure
      ) {
        submarine = {
          ...submarine,
          pressure: applyExternalHullDamage(
            submarine.pressure,
            gunnery.submarineDamage,
            'gunfire',
            nextTimeS,
            submarine.depthM,
            submarine.positionM,
            {
              floodingAdded: gunnery.submarineFloodingAdded,
              stressAdded: gunnery.submarineStressAdded,
            },
          ),
        };
      }
      const dcResult = stepDepthCharges(
        {
          racks: depthChargeRacks,
          charges: depthCharges,
          events: depthChargeEvents,
          ships,
          submarine,
          bathymetry: this.bathymetry,
          timeS: nextTimeS,
          dtS,
          nextChargeId: this.#nextDepthChargeId,
          nextEventId: this.#nextDepthChargeEventId,
          damageConfig: this.#artilleryConfig.submarineDamage,
        },
        this.#aiConfig.depthCharges,
      );
      depthChargeRacks = dcResult.racks;
      depthCharges = dcResult.charges;
      depthChargeEvents = dcResult.events;
      this.#nextDepthChargeId = dcResult.nextChargeId;
      this.#nextDepthChargeEventId = dcResult.nextEventId;
      if (dcResult.stickCompletedShipIds.length > 0) {
        for (let i = 0; i < dcResult.stickCompletedShipIds.length; i++) {
          const shipId = dcResult.stickCompletedShipIds[i];
          if (!shipId) continue;
          let list = this.#pendingShipIntel.get(shipId);
          if (!list) {
            list = [];
            this.#pendingShipIntel.set(shipId, list);
          }
          list.push(Object.freeze({ kind: 'attackRunCompleted', source: 'depthChargeRack' }));
        }
      }
      if (dcResult.submarineCombatDamage) {
        submarine = { ...submarine, damage: dcResult.submarineCombatDamage };
      }
      if (dcResult.submarineBlastImpulses.length > 0 && !submarine.pressure?.imploded) {
        // Separated heavy-mass hydrodynamic blast impulse model (3D displacement, directional
        // underdamped roll/pitch/heave/yaw oscillations, soft saturation & autopilot suppression).
        const br =
          this.#aiConfig.depthCharges.blastResponse ?? DEFAULT_DEPTH_CHARGE_CONFIG.blastResponse!;
        const applied = applyBlastImpulses(
          submarine.blastDynamics,
          dcResult.submarineBlastImpulses,
          br,
          {
            flooding: submarine.pressure?.flooding ?? 0,
            hullIntegrity: submarine.pressure?.hullIntegrity ?? 1,
          },
        );
        const prevSteer = submarine.steering ?? STEERING_AT_REST;
        submarine = {
          ...submarine,
          blastDynamics: applied.state,
          steering: {
            ...prevSteer,
            swayMps: clamp(prevSteer.swayMps + applied.coupledSwayMps, -1.8, 1.8),
          },
          dive: {
            ...submarine.dive,
            rollRateDegPerS: clamp(
              submarine.dive.rollRateDegPerS + applied.coupledDiveRollRateDegPerS,
              -14,
              14,
            ),
            pitchRateDegPerS: clamp(
              submarine.dive.pitchRateDegPerS + applied.coupledDivePitchRateDegPerS,
              -10,
              10,
            ),
          },
        };
      }
      if (
        (dcResult.submarineDamage > 0 ||
          dcResult.submarineFloodingAdded > 0 ||
          dcResult.submarineStressAdded > 0) &&
        submarine.pressure
      ) {
        submarine = {
          ...submarine,
          pressure: applyExternalHullDamage(
            submarine.pressure,
            dcResult.submarineDamage,
            'depthCharge',
            nextTimeS,
            submarine.depthM,
            submarine.positionM,
            {
              floodingAdded: dcResult.submarineFloodingAdded,
              stressAdded: dcResult.submarineStressAdded,
            },
          ),
        };
      }

      // Synchronize combat fire-block reasons back onto each ship's targeting snapshot for debugging.
      if (artillery.length > 0 || depthChargeRacks.length > 0) {
        let updatedTargeting = false;
        const syncedShips = ships.map((s) => {
          if (!s.targeting) return s;
          const bat = artillery.find((b) => b.shipId === s.id);
          const rack = depthChargeRacks.find((r) => r.shipId === s.id);
          const nextGunBlock = bat?.fireBlockReason ?? s.targeting.gunBlockReason;
          const nextDcBlock = rack?.fireBlockReason ?? s.targeting.depthChargeBlockReason;
          const nextT = withWeaponBlockReasons(s.targeting, nextGunBlock, nextDcBlock);
          if (nextT === s.targeting) return s;
          updatedTargeting = true;
          return { ...s, targeting: nextT };
        });
        if (updatedTargeting) ships = syncedShips;
      }

      const resolved = resolveNavalGroups(groups, ships, nextTimeS, this.#groupConfig);
      groups = resolved.groups;
      const pruned = removeExpiredWrecks(resolved.ships, wrecks, nextTimeS, this.#wreckRetentionS);
      ships = pruned.ships;
      wrecks = pruned.wrecks;
      convoyContacts = stepConvoyContacts(
        {
          contacts: convoyContacts,
          groups,
          ships,
          submarine,
          periscopeDepthMaxM: this.config.periscopeDepthMaxM,
          perception: this.#perceptionConfig,
          timeS: nextTimeS,
        },
        this.config.convoyAutopilot.contacts,
      );
    }

    // Gameplay domain events: compare against the previous tick so each loss fires once.
    const founderingEvents = detectShipFounderingEvents(
      previous.ships,
      ships,
      nextTimeS,
      this.#nextGameplayEventId,
    );
    if (founderingEvents) {
      this.#nextGameplayEventId += founderingEvents.length;
      gameplayEvents = appendGameplayEvents(
        gameplayEvents,
        founderingEvents,
        GAMEPLAY_EVENT_LOG_SIZE,
      );
      encounters = receiveGameplayEvents(encounters, founderingEvents, nextTimeS);
    }

    this.#snapshot = {
      tick: previous.tick + 1,
      ...(aviation ? { aviation } : {}),
      timeS: nextTimeS,
      paused,
      submarine,
      diveState: getDiveState(submarine),
      ships,
      torpedoes,
      impacts,
      bathymetry: this.bathymetry,
      patrol,
      perception: this.#perceptionConfig,
      groups,
      convoyContacts,
      wrecks,
      gameplayEvents,
      encounters,
      artillery,
      shells,
      ballisticShells,
      artilleryEvents,
      smokePlumes: this.#stimuli.smokePlumes,
      explosionStimuli: this.#stimuli.explosions,
      depthChargeRacks,
      depthCharges,
      depthChargeEvents,
      asdicPings,
      torpedoEvents: mergeTorpedoEvents(
        prevTorpedoEvents,
        addedTorpedoEvents ?? EMPTY_TORPEDO_EVENTS,
        nextTimeS,
      ),
      collisionEvents,
      collisionContacts,
      collisionWarning,
    };
    return this.#snapshot;
  }
}

/** The boat as other ships' lookouts see it. */
function boatObstacle(submarine: SubmarineState): SeaObstacle {
  return {
    id: TARGET_SUBMARINE_ENTITY_ID,
    positionM: submarine.positionM,
    headingDeg: submarine.headingDeg,
    speedMps: submarine.speedMps,
    hull: { halfBeamM: TYPE_VIIC.beamOverallM / 2, halfLengthM: TYPE_VIIC.lengthOverallM / 2 },
    damageState: 'intact',
  };
}
