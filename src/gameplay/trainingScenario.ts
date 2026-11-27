import type { SubmarineState } from '../simulation/types.ts';

/** Data describing a playable scenario. Missions/AI arrive in later milestones. */
export interface Scenario {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly initialSubmarine: SubmarineState;
}

/**
 * Milestone 1: free navigation in a fictional stretch of the Atlantic, daylight,
 * moderate sea, no contacts, no combat. The boat starts surfaced and stopped.
 */
export const TRAINING_SCENARIO: Scenario = Object.freeze({
  id: 'training-m1',
  title: 'Training — North Atlantic',
  summary:
    'Free navigation exercise. Practise helm orders, diving and the external camera. No contacts, no combat.',
  initialSubmarine: Object.freeze({
    positionM: Object.freeze({ x: 0, z: 0 }),
    headingDeg: 90,
    speedMps: 0,
    depthM: 0,
    targetHeadingDeg: 90,
    targetSpeedMps: 0,
    targetDepthM: 0,
  }),
});
