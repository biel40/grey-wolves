import { MISSIONS, createMissionScenario } from '../../src/gameplay/missions.ts';
import { Simulation, type SimulationOptions } from '../../src/simulation/simulation.ts';
import type { SubmarineState } from '../../src/simulation/types.ts';
import type { PackBoatId } from '../../src/simulation/packConfig.ts';

export const STEP_S = 1 / 30;

/** The Wolfpack mission with its allied boats, exactly as a session builds it. */
export function packSimulation(packSeed: number, options: Partial<SimulationOptions> = {}) {
  const base = createMissionScenario(MISSIONS[1]);
  const sim = new Simulation(base.initialSubmarine, undefined, base.initialShips, {
    groups: base.initialGroups!,
    groupConfig: base.groupConfig!,
    perception: base.perception!,
    aviation: base.aviation!,
    wolfpack: base.wolfpack!,
    packSeed,
    ...options,
  });
  return { base, sim };
}

/** The mission reduced to chosen boats at chosen places, for focused cases. */
export function packSetup(boats: Partial<Record<PackBoatId, Partial<SubmarineState>>>) {
  const setup = createMissionScenario(MISSIONS[1]).wolfpack!;
  return {
    ...setup,
    scatterM: 0,
    boats: setup.boats
      .filter(({ id }) => boats[id])
      .map(({ id, submarine }) => ({ id, submarine: { ...submarine, ...boats[id] } })),
  };
}
