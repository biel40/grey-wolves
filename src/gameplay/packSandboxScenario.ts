import { MISSIONS, createMissionScenario } from './missions.ts';
import type { Scenario } from './trainingScenario.ts';

/** Dev only (`?pack`): the Wolfpack battle with the allied boats starting around the player. */
export function createPackSandboxScenario(): Scenario {
  const base = createMissionScenario(MISSIONS[1]);
  const pack = base.wolfpack!;
  const { positionM: own, headingDeg } = base.initialSubmarine;
  return {
    ...base,
    wolfpack: {
      ...pack,
      scatterM: 0,
      boats: pack.boats.map(({ id, submarine }, i) => ({
        id,
        submarine: {
          ...submarine,
          positionM: {
            x: own.x + (i < 2 ? -1 : 1) * (150 + 130 * (i % 2)),
            z: own.z - 90 + 60 * i,
          },
          headingDeg,
          targetHeadingDeg: headingDeg,
        },
      })),
    },
  };
}
