import type { BathymetryConfig } from './bathymetry.ts';
import { DEFAULT_SUBMARINE_CONFIG, type SubmarineConfig } from './config.ts';
import { applyHelmCommand, getDiveState, sanitizeState, stepSubmarine } from './navigation.ts';
import { sanitizeShip, stepShips } from './ships.ts';
import {
  canLaunchSternTorpedo,
  canLaunchTorpedo,
  createLaunchedTorpedo,
  stepTorpedoes,
} from './torpedoes.ts';
import type {
  Command,
  NavalShipState,
  SimulationSnapshot,
  SubmarineState,
  TorpedoState,
} from './types.ts';

const MAX_DT_S = 1;

export interface SimulationOptions {
  /** Overrides the bathymetry preset/seed for this run. */
  readonly bathymetry?: BathymetryConfig;
  /** Deterministic seed for the per-vessel manufacturing hull-resistance modifier. */
  readonly vesselSeed?: number;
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
  #snapshot: SimulationSnapshot;
  #nextTorpedoId = 1;
  #nextImpactId = 1;

  constructor(
    initialState: SubmarineState,
    config: SubmarineConfig = DEFAULT_SUBMARINE_CONFIG,
    initialShips: readonly NavalShipState[] = [],
    options?: SimulationOptions,
  ) {
    this.config = config;
    this.bathymetry = options?.bathymetry ?? config.bathymetry;
    this.vesselSeed = options?.vesselSeed ?? 96;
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

    for (const command of commands) {
      if (command.type === 'pause') {
        paused = command.paused;
      } else if (submarine.pressure?.imploded) {
        // Controls are permanently disabled once the pressure hull collapses.
        continue;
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
      ships = stepShips(ships, dtS);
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
    };
    return this.#snapshot;
  }
}
