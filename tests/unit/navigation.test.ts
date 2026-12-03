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
import { DEG_TO_RAD, shortestHeadingDeltaDeg } from '../../src/simulation/math.ts';
import { maxRpm, type EngineOrderId } from '../../src/simulation/propulsion.ts';
import type { Command, SubmarineState } from '../../src/simulation/types.ts';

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
const KN = 1852 / 3600;
const order = (s: SubmarineState, engine: EngineOrderId): SubmarineState =>
  applyHelmCommand(s, { type: 'setEngineOrder', order: engine }, CFG);
const submerged = (overrides: Partial<SubmarineState> = {}): SubmarineState =>
  state({ depthM: 40, targetDepthM: 40, ...overrides });
/** Steady at ahead standard (11 kn surfaced), on the given course. */
const underway = (headingDeg = 0): SubmarineState =>
  run(order(state({ headingDeg, targetHeadingDeg: headingDeg }), 'aheadStandard'), 300);
const turnOff = (s: SubmarineState): number => shortestHeadingDeltaDeg(0, s.headingDeg);

describe('propulsion', () => {
  it('holds the documented Type VIIC top speeds at full power', () => {
    const surfaced = run(order(state(), 'aheadFlank'), 600);
    expect(surfaced.speedMps / KN).toBeCloseTo(17.7, 1);
    expect(surfaced.propulsion!.rpm).toBeCloseTo(CFG.propulsion.dieselMaxRpm, 6);
    const deep = run(order(submerged(), 'aheadFlank'), 600);
    expect(deep.speedMps / KN).toBeCloseTo(7.6, 1);
    expect(deep.propulsion!.rpm).toBeCloseTo(maxRpm('electric', CFG.propulsion), 6);
  });

  it('sets a regime, not a speed: shafts spin up first and the hull follows with inertia', () => {
    const ordered = order(state(), 'aheadStandard');
    expect(ordered.speedMps).toBe(0);
    expect(ordered.targetSpeedMps / KN).toBeCloseTo(11, 9);
    const after1 = stepSubmarine(ordered, CFG, DT);
    expect(after1.propulsion!.rpm).toBeCloseTo(CFG.propulsion.diesel.spinUpRpmPerS * DT, 9);
    expect(after1.speedMps).toBeLessThan(1e-3);
    let previous = 0;
    const at30 = run(ordered, 30, (s) => {
      expect(s.speedMps).toBeGreaterThanOrEqual(previous);
      expect(s.speedMps - previous).toBeLessThan(0.2 * DT);
      previous = s.speedMps;
    });
    expect(at30.speedMps).toBeLessThan(0.9 * ordered.targetSpeedMps);
    expect(run(ordered, 400).speedMps / KN).toBeCloseTo(11, 1);
  });

  it('gives each order its own speed per drive, not a linear fraction of the top speed', () => {
    const diesel = CFG.propulsion.diesel.orderSpeedKn;
    const electric = CFG.propulsion.electric.orderSpeedKn;
    expect(diesel.aheadOneThird / diesel.aheadFlank).not.toBeCloseTo(1 / 3, 1);
    expect(run(order(state(), 'aheadOneThird'), 500).speedMps / KN).toBeCloseTo(
      diesel.aheadOneThird,
      1,
    );
    expect(run(order(submerged(), 'aheadOneThird'), 500).speedMps / KN).toBeCloseTo(
      electric.aheadOneThird,
      1,
    );
  });

  it('keeps way on after all stop and coasts to rest', () => {
    const cruising = run(order(state(), 'aheadFull'), 400);
    const stopped = order(cruising, 'allStop');
    expect(run(stopped, 10).speedMps).toBeGreaterThan(0.8 * cruising.speedMps);
    let previous = cruising.speedMps;
    const end = run(stopped, 900, (s) => {
      expect(s.speedMps).toBeLessThanOrEqual(previous);
      expect(s.speedMps).toBeGreaterThanOrEqual(0);
      previous = s.speedMps;
    });
    expect(end.speedMps).toBe(0);
    expect(end.propulsion!.rpm).toBe(0);
  });

  it('reverses progressively: shafts run down, rest, then turn astern', () => {
    const cruising = underway();
    let restTicks = 0;
    let rpmWhileResting = 0;
    let previous = cruising.speedMps;
    const end = run(order(cruising, 'backEmergency'), 600, (s) => {
      const resting = s.propulsion!.reversalHoldS > 0;
      restTicks += resting ? 1 : 0;
      rpmWhileResting = Math.max(rpmWhileResting, resting ? Math.abs(s.propulsion!.rpm) : 0);
      expect(Math.abs(s.speedMps - previous)).toBeLessThan(0.3 * DT);
      previous = s.speedMps;
    });
    expect(restTicks * DT).toBeCloseTo(CFG.propulsion.reversalDwellS, 1);
    expect(rpmWhileResting).toBe(0);
    expect(end.propulsion!.rpm).toBeLessThan(0);
    expect(end.speedMps / KN).toBeCloseTo(CFG.propulsion.diesel.orderSpeedKn.backEmergency, 1);
  });

  it('changes to the electric drive on diving and slows to its top speed gradually', () => {
    expect(currentMaxForwardSpeedMps('surfaced', CFG)).toBe(CFG.maxSpeedSurfacedMps);
    expect(currentMaxForwardSpeedMps('preparingDive', CFG)).toBe(CFG.maxSpeedSubmergedMps);
    const fast = run(order(state(), 'aheadFlank'), 400);
    expect(fast.propulsion!.mode).toBe('diesel');
    const diving = applyHelmCommand(fast, { type: 'setDepth', depthM: 40 }, CFG);
    // The drive follows the dive phase from the next tick.
    const after2 = run(diving, 2 * DT);
    expect(after2.propulsion!.mode).toBe('electric');
    expect(after2.speedMps).toBeGreaterThan(fast.speedMps - 0.05);
    const end = run(diving, 900);
    expect(end.speedMps / KN).toBeCloseTo(7.6, 1);
    expect(end.targetSpeedMps).toBeCloseTo(CFG.maxSpeedSubmergedMps, 9);
  });

  it('clamps speed orders and ignores invalid orders', () => {
    const s = state();
    expect(applyHelmCommand(s, { type: 'setSpeed', speedMps: 999 }, CFG).targetSpeedMps).toBe(
      CFG.maxSpeedSurfacedMps,
    );
    expect(applyHelmCommand(s, { type: 'setSpeed', speedMps: -999 }, CFG).targetSpeedMps).toBe(
      -CFG.maxReverseSpeedMps,
    );
    expect(applyHelmCommand(s, { type: 'setSpeed', speedMps: Number.NaN }, CFG)).toBe(s);
    expect(applyHelmCommand(s, { type: 'setHeading', headingDeg: Infinity }, CFG)).toBe(s);
    expect(applyHelmCommand(s, { type: 'setRudder', rudderDeg: Number.NaN }, CFG)).toBe(s);
    expect(applyHelmCommand(s, { type: 'setDepth', depthM: Number.NaN }, CFG)).toBe(s);
    const bogus = { type: 'setEngineOrder', order: 'warp' } as unknown as Command;
    expect(applyHelmCommand(s, bogus, CFG)).toBe(s);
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

describe('steering', () => {
  it('cannot pivot at rest, whatever the rudder or course order', () => {
    const rudder = run(applyHelmCommand(state(), { type: 'setRudder', rudderDeg: 35 }, CFG), 120);
    expect(rudder.headingDeg).toBe(0);
    expect(rudder.steering!.rudderAngleDeg).toBe(35);
    const course = run(applyHelmCommand(state(), { type: 'setHeading', headingDeg: 90 }, CFG), 120);
    expect(course.headingDeg).toBe(0);
  });

  it('swings to an ordered course on a curve, easing off without overshoot', () => {
    const start = applyHelmCommand(underway(), { type: 'setHeading', headingDeg: 90 }, CFG);
    let maxHeading = 0;
    let rudder = 0;
    const end = run(start, 240, (s) => {
      maxHeading = Math.max(maxHeading, turnOff(s));
      const angle = s.steering!.rudderAngleDeg;
      expect(Math.abs(angle - rudder)).toBeLessThanOrEqual(
        CFG.steering.rudderRateDegPerS * DT + 1e-9,
      );
      rudder = angle;
    });
    expect(maxHeading).toBeLessThan(90.5);
    expect(Math.abs(end.headingDeg - 90)).toBeLessThan(0.3);
    expect(Math.abs(end.steering!.yawRateDegPerS)).toBeLessThan(0.05);
  });

  it('turns on a circle set by the rudder, not the speed, and loses speed in the turn', () => {
    const radius = CFG.steering.turningDiameterSurfacedM / 2;
    for (const engine of ['aheadSlow', 'aheadFull'] as const) {
      const straight = run(order(state(), engine), 500);
      const turning = run(
        applyHelmCommand(straight, { type: 'setRudder', rudderDeg: 35 }, CFG),
        300,
      );
      const yawRad = turning.steering!.yawRateDegPerS * DEG_TO_RAD;
      expect(turning.speedMps / yawRad).toBeGreaterThan(0.6 * radius);
      expect(turning.speedMps / yawRad).toBeLessThan(1.05 * radius);
      const loss = 1 - turning.speedMps / straight.speedMps;
      expect(loss).toBeGreaterThan(0.08);
      expect(loss).toBeLessThan(0.45);
      // The stern skids outward: a starboard turn drifts to port.
      expect(turning.steering!.swayMps).toBeLessThan(0);
    }
  });

  it('reverses the rudder effect when moving astern', () => {
    const astern = run(order(state(), 'backStandard'), 300);
    expect(astern.speedMps).toBeLessThan(-1);
    const end = run(applyHelmCommand(astern, { type: 'setRudder', rudderDeg: 35 }, CFG), 30);
    expect(turnOff(end)).toBeLessThan(-1);
  });

  it('takes the shortest way across north', () => {
    const start = applyHelmCommand(underway(350), { type: 'setHeading', headingDeg: 10 }, CFG);
    const end = run(start, 150, (s) => {
      expect(s.headingDeg >= 349.9 || s.headingDeg <= 10.5).toBe(true);
    });
    expect(Math.abs(shortestHeadingDeltaDeg(end.headingDeg, 10))).toBeLessThan(0.3);
  });

  it('direct rudder overrides the ordered course until a course is ordered again', () => {
    const manual = applyHelmCommand(underway(), { type: 'setRudder', rudderDeg: -20 }, CFG);
    expect(manual.steering!.mode).toBe('manual');
    const turned = run(manual, 60);
    expect(turned.targetHeadingDeg).toBe(turned.headingDeg);
    expect(turnOff(turned)).toBeLessThan(-20);
    const resumed = run(applyHelmCommand(turned, { type: 'setHeading', headingDeg: 0 }, CFG), 300);
    expect(resumed.steering!.mode).toBe('heading');
    expect(Math.abs(turnOff(resumed))).toBeLessThan(0.3);
  });

  it('normalizes ordered headings', () => {
    const s = applyHelmCommand(state(), { type: 'setHeading', headingDeg: -45 }, CFG);
    expect(s.targetHeadingDeg).toBe(315);
  });
});

describe('fixed-step consistency', () => {
  it('gives the same manoeuvre with 30, 60 and 120 Hz steps', () => {
    const results = [1 / 30, 1 / 60, 1 / 120].map((dt) => {
      let s = applyHelmCommand(
        order(state(), 'aheadFull'),
        { type: 'setHeading', headingDeg: 120 },
        CFG,
      );
      const steps = Math.round(180 / dt);
      for (let i = 0; i < steps; i++) s = stepSubmarine(s, CFG, dt);
      return s;
    });
    const [base, ...others] = results;
    for (const r of others) {
      expect(Math.abs(r.speedMps - base!.speedMps)).toBeLessThan(0.02);
      expect(Math.abs(shortestHeadingDeltaDeg(r.headingDeg, base!.headingDeg))).toBeLessThan(0.3);
      const dx = r.positionM.x - base!.positionM.x;
      const dz = r.positionM.z - base!.positionM.z;
      expect(Math.hypot(dx, dz)).toBeLessThan(3);
    }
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
