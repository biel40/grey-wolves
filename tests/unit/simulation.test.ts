import { describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { Command, SimulationSnapshot } from '../../src/simulation/types.ts';

const DT = 1 / 30;

/** A scripted sequence of (tick index -> commands). */
const SCRIPT: ReadonlyMap<number, readonly Command[]> = new Map([
  [0, [{ type: 'setSpeed', speedMps: 6 }]],
  [90, [{ type: 'setHeading', headingDeg: 200 }]],
  [
    300,
    [
      { type: 'setDepth', depthM: 35 },
      { type: 'setSpeed', speedMps: 3 },
    ],
  ],
  [500, [{ type: 'pause', paused: true }]],
  [530, [{ type: 'pause', paused: false }]],
  [
    700,
    [
      { type: 'setHeading', headingDeg: 10 },
      { type: 'setDepth', depthM: 12 },
      { type: 'setPeriscope', raised: true },
    ],
  ],
]);

function runScript(ticks: number): SimulationSnapshot {
  const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG);
  let snapshot = sim.snapshot;
  for (let tick = 0; tick < ticks; tick++) snapshot = sim.step(DT, SCRIPT.get(tick) ?? []);
  return snapshot;
}

describe('Simulation', () => {
  it('AC-04: same commands and ticks produce the same state', () => {
    const a = runScript(1500);
    const b = runScript(1500);
    expect(b.tick).toBe(a.tick);
    expect(b.timeS).toBeCloseTo(a.timeS, 9);
    expect(b.diveState).toBe(a.diveState);
    expect(b.submarine.periscopeRaised).toBe(a.submarine.periscopeRaised);
    for (const key of [
      'headingDeg',
      'speedMps',
      'depthM',
      'targetHeadingDeg',
      'targetSpeedMps',
      'targetDepthM',
      'periscopeExtension',
    ] as const) {
      expect(b.submarine[key]).toBeCloseTo(a.submarine[key], 9);
    }
    expect(b.submarine.positionM.x).toBeCloseTo(a.submarine.positionM.x, 9);
    expect(b.submarine.positionM.z).toBeCloseTo(a.submarine.positionM.z, 9);
    // Sanity: the script actually moved the boat.
    expect(Math.hypot(a.submarine.positionM.x, a.submarine.positionM.z)).toBeGreaterThan(100);
  });

  it('pause freezes the world but still counts ticks and accepts resume', () => {
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine);
    sim.step(DT, [{ type: 'setSpeed', speedMps: 5 }]);
    for (let i = 0; i < 30; i++) sim.step(DT);
    const before = sim.step(DT, [{ type: 'pause', paused: true }]);
    expect(before.paused).toBe(true);
    let paused = before;
    for (let i = 0; i < 60; i++) paused = sim.step(DT);
    expect(paused.submarine).toBe(before.submarine);
    expect(paused.timeS).toBe(before.timeS);
    expect(paused.tick).toBe(before.tick + 60);
    const resumed = sim.step(DT, [{ type: 'pause', paused: false }]);
    expect(resumed.paused).toBe(false);
    expect(resumed.timeS).toBeGreaterThan(before.timeS);
    expect(resumed.submarine.speedMps).toBeGreaterThan(before.submarine.speedMps);
  });

  it('applies commands in order within a step (last one wins)', () => {
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine);
    const s = sim.step(DT, [
      { type: 'setHeading', headingDeg: 10 },
      { type: 'setHeading', headingDeg: 20 },
    ]);
    expect(s.submarine.targetHeadingDeg).toBe(20);
  });

  it('produces new immutable snapshots each step', () => {
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine);
    const a = sim.snapshot;
    const b = sim.step(DT);
    expect(b).not.toBe(a);
    expect(a.tick).toBe(0);
    expect(b.tick).toBe(1);
  });

  it('rejects invalid time steps', () => {
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine);
    expect(() => sim.step(0)).toThrow(RangeError);
    expect(() => sim.step(-1)).toThrow(RangeError);
    expect(() => sim.step(Number.NaN)).toThrow(RangeError);
    expect(() => sim.step(5)).toThrow(RangeError);
  });
});
