import { DEFAULT_SUBMARINE_CONFIG, type SubmarineConfig } from './config.ts';
import { applyHelmCommand, getDiveState, sanitizeState, stepSubmarine } from './navigation.ts';
import type { Command, SimulationSnapshot, SubmarineState } from './types.ts';

const MAX_DT_S = 1;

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
  #snapshot: SimulationSnapshot;

  constructor(initialState: SubmarineState, config: SubmarineConfig = DEFAULT_SUBMARINE_CONFIG) {
    this.config = config;
    const submarine = sanitizeState(initialState, config);
    this.#snapshot = {
      tick: 0,
      timeS: 0,
      paused: false,
      submarine,
      diveState: getDiveState(submarine, config),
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

    for (const command of commands) {
      if (command.type === 'pause') paused = command.paused;
      else submarine = applyHelmCommand(submarine, command, this.config);
    }

    if (!paused) submarine = stepSubmarine(submarine, this.config, dtS);

    this.#snapshot = {
      tick: previous.tick + 1,
      timeS: paused ? previous.timeS : previous.timeS + dtS,
      paused,
      submarine,
      diveState: getDiveState(submarine, this.config),
    };
    return this.#snapshot;
  }
}
