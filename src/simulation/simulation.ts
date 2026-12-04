import { createArtilleryMount, setMountAim, setMountManned } from './artilleryMount.ts';
import type { BallisticProjectileConfig } from './artilleryProjectiles.ts';
import type { ArtilleryImpactConfig } from './artilleryImpacts.ts';
import type { BathymetryConfig } from './bathymetry.ts';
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
import { stepDepthCharges, syncDepthChargeRacks } from './depthCharges.ts';
import {
  createEncounterState,
  dispatchEncounterIntel,
  receiveGameplayEvents,
  triggerEncounterManually,
  type EncounterDefinition,
} from './encounters.ts';
import { appendGameplayEvents, detectShipFounderingEvents } from './gameplayEvents.ts';
import { DEG_TO_RAD } from './math.ts';
import { DEFAULT_NAVAL_AI_CONFIG, type NavalAiSystemConfig } from './navalAiConfig.ts';
import { applyHelmCommand, getDiveState, sanitizeState, stepSubmarine } from './navigation.ts';
import {
  applyArtilleryControl,
  stepNavalArtillery,
  syncArtilleryBatteries,
  type ArtilleryDebugCommand,
} from './navalArtillery.ts';
import { stepNavalDetection, type VisualObstacle } from './navalDetection.ts';
import { planNavalGroups, resolveNavalGroups, type NavalGroupState } from './navalGroups.ts';
import {
  addSmokeStimulus,
  EMPTY_WORLD_STIMULI,
  stepWorldStimuli,
  type WorldStimuliState,
} from './navalStimuli.ts';
import { applyExternalHullDamage } from './pressure.ts';
import {
  applyShipDebugPatch,
  applyShipHit,
  removeExpiredWrecks,
  sanitizeShip,
  stepShips,
} from './ships.ts';
import { applyStructureDebug } from './shipStructure.ts';
import { withWeaponBlockReasons } from './targetingSystem.ts';
import {
  canLaunchSternTorpedo,
  canLaunchTorpedo,
  createLaunchedTorpedo,
  stepTorpedoes,
} from './torpedoes.ts';
import type {
  Command,
  ImpactEvent,
  NavalShipState,
  SimulationSnapshot,
  SubmarineState,
  TorpedoState,
} from './types.ts';
import type { VesselIntelEvent } from './vesselEvents.ts';
import type { VesselFsmCallbacks } from './vesselFsm.ts';
import { createPerceptionConfig, type VesselPerceptionConfig } from './vesselPerception.ts';

const MAX_DT_S = 1;

export interface SimulationOptions {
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

  constructor(
    initialState: SubmarineState,
    config: SubmarineConfig = DEFAULT_SUBMARINE_CONFIG,
    initialShips: readonly NavalShipState[] = [],
    options?: SimulationOptions,
  ) {
    this.config = config;
    this.bathymetry = options?.bathymetry ?? config.bathymetry;
    this.vesselSeed = options?.vesselSeed ?? 96;
    this.#vesselFsmCallbacks = options?.vesselFsmCallbacks;
    this.#perceptionConfig = createPerceptionConfig(options?.perception);
    this.#groupConfig = options?.groupConfig ?? DEFAULT_NAVAL_GROUP_CONFIG;
    this.#wreckRetentionS = options?.wreckRetentionS ?? DEFAULT_SHIP_DAMAGE_CONFIG.wreckRetentionS;
    this.#artilleryConfig = options?.artilleryConfig ?? DEFAULT_NAVAL_ARTILLERY_CONFIG;
    this.#projectileConfig = options?.projectileConfig;
    this.#impactConfig = options?.impactConfig;
    this.#aiConfig = options?.aiConfig ?? DEFAULT_NAVAL_AI_CONFIG;
    this.#obstacles = options?.obstacles;
    const submarine = sanitizeState(initialState, config, this.bathymetry, this.vesselSeed);
    const ships = initialShips.map(sanitizeShip);
    this.#snapshot = {
      tick: 0,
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
      groups: options?.groups ?? [],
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
    let wrecks = previous.wrecks ?? [];
    let encounters = previous.encounters ?? [];
    let gameplayEvents = previous.gameplayEvents ?? [];
    let artillery = previous.artillery ?? [];
    let shells = previous.shells ?? [];
    let ballisticShells = previous.ballisticShells ?? [];
    let artilleryEvents = previous.artilleryEvents ?? [];
    let depthChargeRacks = previous.depthChargeRacks ?? [];
    let depthCharges = previous.depthCharges ?? [];
    let depthChargeEvents = previous.depthChargeEvents ?? [];
    let artilleryFire: ArtilleryDebugCommand[] | null = null;
    let deckGunFireRequested = false;

    for (const command of commands) {
      if (command.type === 'pause') {
        paused = command.paused;
      } else if (command.type === 'setPerceptionConfig') {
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
        const isStern = command.type === 'launchSternTorpedo';
        const allowed = isStern
          ? canLaunchSternTorpedo(submarine, this.config)
          : canLaunchTorpedo(submarine, this.config);
        if (!paused && allowed) {
          const launched = createLaunchedTorpedo(
            this.#nextTorpedoId++,
            submarine,
            this.config,
            isStern ? 'stern' : 'bow',
          );
          submarine = launched.submarine;
          if (!mutableTorpedoes) {
            mutableTorpedoes = [...torpedoes];
            torpedoes = mutableTorpedoes;
          }
          mutableTorpedoes.push(launched.torpedo);
        }
      } else {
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
      submarine = stepSubmarine(submarine, this.config, dtS, nextTimeS, this.bathymetry);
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
          ...(this.#obstacles ? { obstacles: this.#obstacles } : {}),
        });
        ships = perc.ships;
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
      const plan = planNavalGroups(groups, ships, nextTimeS, dtS, this.#groupConfig);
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
      ships = stepShips(ships, dtS, {
        timeS: nextTimeS,
        bathymetry: this.bathymetry,
        ...(vesselEventsByShipId ? { eventsByShipId: vesselEventsByShipId } : {}),
        ...(this.#vesselFsmCallbacks ? { callbacks: this.#vesselFsmCallbacks } : {}),
        formation: plan.guidance,
        groupConfig: this.#groupConfig,
      });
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
      artilleryEvents = gunnery.events;
      ships = gunnery.ships;
      if (gunnery.deckGun) {
        submarine = { ...submarine, deckGun: gunnery.deckGun };
      }
      if (gunnery.submarineCombatDamage) {
        submarine = { ...submarine, damage: gunnery.submarineCombatDamage };
      }
      this.#nextShellId = gunnery.nextShellId;
      this.#nextArtilleryEventId = gunnery.nextEventId;
      if (gunnery.submarineDamage > 0 && submarine.pressure) {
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
        },
        this.#aiConfig.depthCharges,
      );
      depthChargeRacks = dcResult.racks;
      depthCharges = dcResult.charges;
      depthChargeEvents = dcResult.events;
      this.#nextDepthChargeId = dcResult.nextChargeId;
      this.#nextDepthChargeEventId = dcResult.nextEventId;
      if (dcResult.submarineDamage > 0 && submarine.pressure) {
        submarine = {
          ...submarine,
          pressure: applyExternalHullDamage(
            submarine.pressure,
            dcResult.submarineDamage,
            'depthCharge',
            nextTimeS,
            submarine.depthM,
            submarine.positionM,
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
    };
    return this.#snapshot;
  }
}
