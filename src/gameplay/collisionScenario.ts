import { createDiveDynamics } from '../simulation/diving.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../simulation/config.ts';
import { createMerchantShip } from '../simulation/ships.ts';
import { TRAINING_SCENARIO, type Scenario } from './trainingScenario.ts';

/**
 * Development range for hull contacts (`?colliders=ram`): the boat closes on a stopped
 * freighter beam-on while two others meet on crossing courses, none of them under helm.
 */
export function createCollisionScenario(): Scenario {
  const depthM = DEFAULT_SUBMARINE_CONFIG.dive.surfacedDraughtM;
  return {
    id: 'collision-range',
    initialLighting: 'day',
    title: 'Collision range',
    summary: 'Hull contact test: boat against a freighter and two freighters crossing.',
    initialSubmarine: {
      ...TRAINING_SCENARIO.initialSubmarine,
      headingDeg: 0,
      targetHeadingDeg: 0,
      speedMps: 5,
      targetSpeedMps: 5,
      dive: createDiveDynamics(depthM, DEFAULT_SUBMARINE_CONFIG.dive),
    },
    initialShips: [
      createMerchantShip({ id: 'target', positionM: { x: 0, z: 140 }, headingDeg: 90 }),
      createMerchantShip({
        id: 'crossing-a',
        positionM: { x: 160, z: 60 },
        headingDeg: 0,
        speedMps: 4,
      }),
      createMerchantShip({
        id: 'crossing-b',
        positionM: { x: 300, z: 200 },
        headingDeg: 270,
        speedMps: 4,
      }),
    ],
    perception: { enabled: false },
  };
}
