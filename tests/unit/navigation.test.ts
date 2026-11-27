import { describe, expect, it } from 'vitest';
import { DEFAULT_SUBMARINE_CONFIG as CFG } from '../../src/simulation/config.ts';
import {
  applyHelmCommand,
  currentMaxForwardSpeedMps,
  getDiveState,
  isAtPeriscopeDepth,
  sanitizeState,
  stepSubmarine,
} from '../../src/simulation/navigation.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import type { SubmarineState } from '../../src/simulation/types.ts';

const DT = 1 / 30;
const DRAUGHT = CFG.dive.surfacedDraughtM;

function state(overrides: Partial<SubmarineState> = {}): SubmarineState {
  return {
    positionM: { x: 0, z: 0 },
    headingDeg: 0,
    speedMps: 0,
    depthM: DRAUGHT,
    targetHeadingDeg: 0,
    targetSpeedMps: 0,
    targetDepthM: 0,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'CLOSED',
    torpedoDoorProgress: 0,
    torpedoesRemaining: CFG.initialTorpedoes,
    sternTorpedoesRemaining: CFG.initialSternTorpedoes,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(overrides.depthM ?? DRAUGHT, CFG.dive),
    ...overrides,
  };
}

function run(
  s: SubmarineState,
  seconds: number,
  each?: (s: SubmarineState) => void,
): SubmarineState {
  let current = s;
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    current = stepSubmarine(current, CFG, DT);
    each?.(current);
  }
  return current;
}

describe('speed', () => {
  it('accelerates gradually, never jumping to the ordered speed', () => {
    const start = state({ targetSpeedMps: CFG.maxSpeedSurfacedMps });
    const after1 = stepSubmarine(start, CFG, DT);
    expect(after1.speedMps).toBeCloseTo(CFG.accelerationMps2 * DT, 10);
    let previous = 0;
    run(start, 120, (s) => {
      expect(s.speedMps - previous).toBeLessThanOrEqual(CFG.accelerationMps2 * DT + 1e-12);
      previous = s.speedMps;
    });
    expect(previous).toBeCloseTo(CFG.maxSpeedSurfacedMps, 6);
  });

  it('decelerates gradually to stop', () => {
    const end = run(state({ speedMps: 5, targetSpeedMps: 0 }), 10);
    expect(end.speedMps).toBeCloseTo(5 - CFG.decelerationMps2 * 10, 6);
    expect(run(end, 60).speedMps).toBe(0);
  });

  it('clamps speed orders to configured limits', () => {
    const s = state();
    expect(applyHelmCommand(s, { type: 'setSpeed', speedMps: 999 }, CFG).targetSpeedMps).toBe(
      CFG.maxSpeedSurfacedMps,
    );
    expect(applyHelmCommand(s, { type: 'setSpeed', speedMps: -999 }, CFG).targetSpeedMps).toBe(
      -CFG.maxReverseSpeedMps,
    );
  });

  it('ignores non-finite orders', () => {
    const s = state({ targetSpeedMps: 2 });
    expect(applyHelmCommand(s, { type: 'setSpeed', speedMps: Number.NaN }, CFG)).toBe(s);
    expect(applyHelmCommand(s, { type: 'setHeading', headingDeg: Infinity }, CFG)).toBe(s);
    expect(applyHelmCommand(s, { type: 'setDepth', depthM: Number.NaN }, CFG)).toBe(s);
  });

  it('is limited to the submerged maximum while submerged, decaying gradually', () => {
    expect(currentMaxForwardSpeedMps('surfaced', CFG)).toBe(CFG.maxSpeedSurfacedMps);
    expect(currentMaxForwardSpeedMps('preparingDive', CFG)).toBe(CFG.maxSpeedSubmergedMps);
    expect(currentMaxForwardSpeedMps('submerged', CFG)).toBe(CFG.maxSpeedSubmergedMps);
    const submergedFast = state({ depthM: 30, targetDepthM: 30, speedMps: 8, targetSpeedMps: 9 });
    const after1 = stepSubmarine(submergedFast, CFG, DT);
    expect(after1.speedMps).toBeLessThan(8);
    expect(after1.speedMps).toBeGreaterThan(8 - 0.1);
    expect(run(submergedFast, 60).speedMps).toBeCloseTo(CFG.maxSpeedSubmergedMps, 6);
  });

  it('never exceeds hard limits under any order sequence', () => {
    let s = state();
    const orders = [50, -50, 3, 9.1, -2, 20];
    for (const speedMps of orders) {
      s = applyHelmCommand(s, { type: 'setSpeed', speedMps }, CFG);
      s = applyHelmCommand(s, { type: 'setDepth', depthM: speedMps * 40 }, CFG);
      s = run(s, 30, (x) => {
        expect(x.speedMps).toBeLessThanOrEqual(CFG.maxSpeedSurfacedMps);
        expect(x.speedMps).toBeGreaterThanOrEqual(-CFG.maxReverseSpeedMps);
        expect(x.depthM).toBeGreaterThanOrEqual(0);
        expect(x.depthM).toBeLessThanOrEqual(CFG.maxDepthM);
      });
    }
  });
});

describe('heading', () => {
  it('turns gradually and settles exactly on the ordered heading', () => {
    const start = state({
      speedMps: CFG.fullRudderSpeedMps,
      targetSpeedMps: CFG.fullRudderSpeedMps,
      targetHeadingDeg: 90,
    });
    const after1 = stepSubmarine(start, CFG, DT);
    expect(after1.headingDeg).toBeGreaterThan(0);
    expect(after1.headingDeg).toBeLessThanOrEqual(CFG.maxTurnRateDegPerS * DT + 1e-12);
    expect(run(start, 120).headingDeg).toBe(90);
  });

  it('takes the shortest way across north', () => {
    const start = state({ headingDeg: 350, speedMps: 4, targetSpeedMps: 4, targetHeadingDeg: 10 });
    const after = stepSubmarine(start, CFG, DT);
    expect(after.headingDeg).toBeGreaterThan(350);
    const end = run(start, 60, (s) => {
      expect(s.headingDeg).toBeGreaterThanOrEqual(0);
      expect(s.headingDeg).toBeLessThan(360);
      const ok = s.headingDeg >= 350 || s.headingDeg <= 10;
      expect(ok).toBe(true);
    });
    expect(end.headingDeg).toBe(10);
  });

  it('turns slower at low speed but still answers the helm (accessibility aid)', () => {
    const slow = stepSubmarine(state({ targetHeadingDeg: 90 }), CFG, DT);
    const fast = stepSubmarine(
      state({ speedMps: 6, targetSpeedMps: 6, targetHeadingDeg: 90 }),
      CFG,
      DT,
    );
    expect(slow.headingDeg).toBeGreaterThan(0);
    expect(slow.headingDeg).toBeLessThan(fast.headingDeg);
  });

  it('normalizes ordered headings', () => {
    const s = applyHelmCommand(state(), { type: 'setHeading', headingDeg: -45 }, CFG);
    expect(s.targetHeadingDeg).toBe(315);
  });
});

// Dive dynamics, durations and reversals: tests/unit/diving.test.ts.
describe('depth', () => {
  it('dives gradually from rest and settles on the ordered depth', () => {
    const start = state({ targetDepthM: 40, speedMps: 3, targetSpeedMps: 3 });
    const after1 = stepSubmarine(start, CFG, DT);
    expect(after1.depthM - DRAUGHT).toBeLessThan(0.001);
    const end = run(start, 200, (s) => expect(s.depthM).toBeLessThanOrEqual(40.3));
    expect(Math.abs(end.depthM - 40)).toBeLessThanOrEqual(CFG.dive.depthToleranceM);
    expect(getDiveState(end)).toBe('submerged');
  });

  it('clamps depth orders to [0, maxDepth] and snaps shallow ones to periscope depth', () => {
    expect(applyHelmCommand(state(), { type: 'setDepth', depthM: 5000 }, CFG).targetDepthM).toBe(
      CFG.maxDepthM,
    );
    expect(applyHelmCommand(state(), { type: 'setDepth', depthM: -10 }, CFG).targetDepthM).toBe(0);
    expect(applyHelmCommand(state(), { type: 'setDepth', depthM: 5 }, CFG).targetDepthM).toBe(
      CFG.dive.minSubmergedDepthM,
    );
  });

  it('latches an alarm order until the boat settles; a surface order cancels it', () => {
    const crash = applyHelmCommand(state(), { type: 'setDepth', depthM: 20, emergency: true }, CFG);
    expect(crash.dive.emergency).toBe(true);
    const deeper = applyHelmCommand(crash, { type: 'setDepth', depthM: 40 }, CFG);
    expect(deeper.dive.emergency).toBe(true);
    expect(applyHelmCommand(crash, { type: 'setDepth', depthM: 0 }, CFG).dive.emergency).toBe(
      false,
    );
  });

  it('sanitizes out-of-range initial states', () => {
    const s = sanitizeState(
      state({ depthM: -5, speedMps: 100, headingDeg: 370, targetDepthM: 900 }),
      CFG,
    );
    expect(s.depthM).toBe(0);
    expect(s.speedMps).toBe(CFG.maxSpeedSurfacedMps);
    expect(s.headingDeg).toBe(10);
    expect(s.targetDepthM).toBe(CFG.maxDepthM);
  });
});

describe('position', () => {
  it('moves along the heading: 0deg = +Z, 90deg = +X', () => {
    const north = run(
      state({ speedMps: 2, targetSpeedMps: 2, headingDeg: 0, targetHeadingDeg: 0 }),
      10,
    );
    expect(north.positionM.z).toBeCloseTo(20, 6);
    expect(north.positionM.x).toBeCloseTo(0, 6);
    const east = run(
      state({ speedMps: 2, targetSpeedMps: 2, headingDeg: 90, targetHeadingDeg: 90 }),
      10,
    );
    expect(east.positionM.x).toBeCloseTo(20, 6);
    expect(east.positionM.z).toBeCloseTo(0, 6);
  });
});

describe('getDiveState', () => {
  it.each([
    [state(), 'surfaced'],
    [stepSubmarine(state({ targetDepthM: 20 }), CFG, DT), 'preparingDive'],
    [stepSubmarine(state({ depthM: 20, targetDepthM: 0 }), CFG, DT), 'surfacing'],
    [state({ depthM: 60, targetDepthM: 60 }), 'submerged'],
  ] as const)('classifies %#', (s, expected) => {
    expect(getDiveState(s)).toBe(expected);
  });

  it('reports periscope depth only inside the keel-depth band', () => {
    expect(isAtPeriscopeDepth(state({ depthM: 13, targetDepthM: 13 }), CFG)).toBe(true);
    expect(isAtPeriscopeDepth(state({ depthM: 30, targetDepthM: 30 }), CFG)).toBe(false);
    expect(isAtPeriscopeDepth(state(), CFG)).toBe(false);
  });
});

describe('periscope', () => {
  it('raises and retracts gradually at the configured rate and clamps extension', () => {
    const ordered = applyHelmCommand(state(), { type: 'setPeriscope', raised: true }, CFG);
    expect(ordered.periscopeRaised).toBe(true);
    expect(ordered.periscopeExtension).toBe(0);

    const after1 = stepSubmarine(ordered, CFG, DT);
    expect(after1.periscopeExtension).toBeCloseTo(CFG.periscopeExtendRatePerS * DT, 10);

    const raised = run(ordered, 5);
    expect(raised.periscopeExtension).toBe(1);

    const lowering = applyHelmCommand(raised, { type: 'setPeriscope', raised: false }, CFG);
    const mid = stepSubmarine(lowering, CFG, 1);
    expect(mid.periscopeExtension).toBeCloseTo(1 - CFG.periscopeExtendRatePerS, 10);
    expect(run(lowering, 5).periscopeExtension).toBe(0);

    const sanitized = sanitizeState(state({ periscopeExtension: 2.5 }), CFG);
    expect(sanitized.periscopeExtension).toBe(1);
    expect(sanitizeState(state({ periscopeExtension: -1 }), CFG).periscopeExtension).toBe(0);
  });
});
