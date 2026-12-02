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
import {
  createEncounterState,
  dispatchEncounterIntel,
  receiveGameplayEvents,
  triggerEncounterManually,
  type EncounterDefinition,
} from './encounters.ts';
import { appendGameplayEvents, detectShipFounderingEvents } from './gameplayEvents.ts';
import { DEG_TO_RAD } from './math.ts';
import { applyHelmCommand, getDiveState, sanitizeState, stepSubmarine } from './navigation.ts';
import {
  applyArtilleryControl,
  stepNavalArtillery,
  syncArtilleryBatteries,
  type ArtilleryDebugCommand,
} from './navalArtillery.ts';
import { planNavalGroups, resolveNavalGroups, type NavalGroupState } from './navalGroups.ts';
import { applyExternalHullDamage } from './pressure.ts';
import {
  applyShipDebugPatch,
  applyShipHit,
  removeExpiredWrecks,
  sanitizeShip,
  stepShips,
} from './ships.ts';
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
import {
  createPerceptionConfig,
  stepVesselPerception,
  type VesselPerceptionConfig,
} from './vesselPerception.ts';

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
  /** Seconds a sunk vessel stays in `ships` before it is moved to `wrecks`. */
  readonly wreckRetentionS?: number;
  /** Encounters activated by gameplay events (see `encounters.ts`). */
  readonly encounters?: readonly EncounterDefinition[];
  /** Deck-gun balance (fictional, arcade). */
  readonly artilleryConfig?: NavalArtilleryConfig;
  /** Ballistic projectile physics tuning (gravity, wind, substeps). */
  readonly projectileConfig?: BallisticProjectileConfig;
  /** Localized shell damage tuning for surface ships. */
  readonly impactConfig?: ArtilleryImpactConfig;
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
  #perceptionConfig: VesselPerceptionConfig;
  #snapshot: SimulationSnapshot;
  #nextTorpedoId = 1;
  #nextImpactId = 1;
  #nextGameplayEventId = 1;
  #nextShellId = 1;
  #nextArtilleryEventId = 1;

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
        });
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
          const updated = applyShipHit(struck, localX, undefined, power, eventTimeS);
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
      if (this.#perceptionConfig.enabled) {
        const perc = stepVesselPerception(
          ships,
          submarine,
          torpedoes,
          nextTimeS,
          dtS,
          this.#perceptionConfig,
        );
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
          ),
        };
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
    };
    return this.#snapshot;
  }
}
