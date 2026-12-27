import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import type { CollisionEvent } from '../../src/simulation/navalCollisions.ts';
import { Simulation, type SimulationOptions } from '../../src/simulation/simulation.ts';
import type { Command, NavalShipState, SubmarineState } from '../../src/simulation/types.ts';

/** Boat at the origin heading north, on the given state. */
export function boat(state: Partial<SubmarineState> = {}): SubmarineState {
  return {
    ...TRAINING_SCENARIO.initialSubmarine,
    positionM: { x: 0, z: 0 },
    headingDeg: 0,
    targetHeadingDeg: 0,
    speedMps: 0,
    targetSpeedMps: 0,
    // At rest and in trim at the requested depth.
    dive: createDiveDynamics(
      state.depthM ?? DEFAULT_SUBMARINE_CONFIG.dive.surfacedDraughtM,
      DEFAULT_SUBMARINE_CONFIG.dive,
    ),
    ...state,
  };
}

/** Boat out of the way of a test about surface ships. */
export const FAR_BOAT = boat({ positionM: { x: -9000, z: -9000 } });

export interface CollisionRun {
  readonly sim: Simulation;
  readonly events: CollisionEvent[];
  readonly impacts: CollisionEvent[];
  /** Deepest overlap seen, m. */
  maxDepthM: number;
  /** Largest movement of any vessel in one tick, as a speed, m/s. */
  maxJumpMps: number;
  advance(seconds: number, commands?: readonly Command[]): void;
}

/** Runs a scenario over a flat 300 m seabed and records every contact. */
export function collisionRun(
  submarine: SubmarineState,
  ships: readonly NavalShipState[],
  options: SimulationOptions & { readonly dtS?: number } = {},
): CollisionRun {
  const { dtS = 1 / 30, ...simulation } = options;
  const sim = new Simulation(submarine, DEFAULT_SUBMARINE_CONFIG, ships, {
    perception: { enabled: false },
    bathymetry: { ...DEFAULT_SUBMARINE_CONFIG.bathymetry, overrideDepthM: 300, reliefScale: 0 },
    ...simulation,
  });
  const run: CollisionRun = {
    sim,
    events: [],
    impacts: [],
    maxDepthM: 0,
    maxJumpMps: 0,
    advance(seconds, commands = []) {
      const steps = Math.round(seconds / dtS);
      for (let i = 0; i < steps; i++) {
        const before = sim.snapshot;
        const next = sim.step(dtS, i === 0 ? commands : []);
        for (const c of next.collisionContacts ?? []) {
          run.maxDepthM = Math.max(run.maxDepthM, c.depthM);
        }
        for (const e of next.collisionEvents ?? []) {
          if (e.id <= (run.events.at(-1)?.id ?? 0)) continue;
          run.events.push(e);
          if (e.kind === 'impact') run.impacts.push(e);
        }
        const moved = (a: { x: number; z: number }, b: { x: number; z: number }): number =>
          Math.hypot(a.x - b.x, a.z - b.z) / dtS;
        run.maxJumpMps = Math.max(
          run.maxJumpMps,
          moved(next.submarine.positionM, before.submarine.positionM),
          ...next.ships.map((s) => {
            const old = before.ships.find((o) => o.id === s.id);
            return old ? moved(s.positionM, old.positionM) : 0;
          }),
        );
      }
    },
  };
  return run;
}
