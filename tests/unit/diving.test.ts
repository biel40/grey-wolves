import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SUBMARINE_CONFIG as CFG,
  type SubmarineConfig,
} from '../../src/simulation/config.ts';
import { createDiveDynamics, normalizeDepthOrder } from '../../src/simulation/diving.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type {
  Command,
  DiveState,
  SimulationSnapshot,
  SubmarineState,
} from '../../src/simulation/types.ts';

const DT = 1 / 30;
const KNOT = 1852 / 3600;
const DRAUGHT = CFG.dive.surfacedDraughtM;
/** Upper bound on vertical acceleration, m/s² (planes + drag while braking a reversal). */
const MAX_VERTICAL_ACCEL = 0.25;

function boat(depthM: number, speedKn = 6, config: SubmarineConfig = CFG): SubmarineState {
  const speedMps = speedKn * KNOT;
  return {
    positionM: { x: 0, z: 0 },
    headingDeg: 0,
    speedMps,
    depthM,
    targetHeadingDeg: 0,
    targetSpeedMps: speedMps,
    targetDepthM: depthM <= DRAUGHT ? 0 : depthM,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'CLOSED',
    torpedoDoorProgress: 0,
    torpedoesRemaining: 0,
    sternTorpedoesRemaining: 0,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(depthM, config.dive),
  };
}

interface Trace {
  readonly snapshots: SimulationSnapshot[];
  /** Seconds from the order until `phase` was first reached (null if never). */
  timeTo(phase: DiveState): number | null;
  readonly last: SimulationSnapshot;
}

/** Runs `seconds` of simulation at `dtS`, issuing `orders` at t = 0 and `later` at given times. */
function maneuver(
  start: SubmarineState,
  orders: readonly Command[],
  seconds: number,
  options: {
    dtS?: number;
    later?: ReadonlyArray<readonly [number, Command]>;
    config?: SubmarineConfig;
  } = {},
): Trace {
  const dtS = options.dtS ?? DT;
  const sim = new Simulation(start, options.config ?? CFG);
  const snapshots: SimulationSnapshot[] = [sim.step(dtS, orders)];
  const later = [...(options.later ?? [])];
  const steps = Math.round(seconds / dtS);
  for (let i = 1; i < steps; i++) {
    const t = i * dtS;
    const due = later.filter(([at]) => at <= t).map(([, cmd]) => cmd);
    if (due.length > 0) later.splice(0, due.length);
    snapshots.push(sim.step(dtS, due));
  }
  return {
    snapshots,
    last: snapshots[snapshots.length - 1]!,
    timeTo(phase) {
      const index = snapshots.findIndex((s) => s.diveState === phase);
      return index < 0 ? null : (index + 1) * dtS;
    },
  };
}

const dive = (depthM: number, emergency = false): Command =>
  emergency ? { type: 'setDepth', depthM, emergency } : { type: 'setDepth', depthM };

function maxOf(trace: Trace, pick: (s: SimulationSnapshot) => number): number {
  return trace.snapshots.reduce((m, s) => Math.max(m, pick(s)), Number.NEGATIVE_INFINITY);
}
function minOf(trace: Trace, pick: (s: SimulationSnapshot) => number): number {
  return trace.snapshots.reduce((m, s) => Math.min(m, pick(s)), Number.POSITIVE_INFINITY);
}

/** Largest per-step change of a quantity (no teleport / snap). */
function maxStep(trace: Trace, pick: (s: SimulationSnapshot) => number): number {
  let worst = 0;
  for (let i = 1; i < trace.snapshots.length; i++) {
    worst = Math.max(worst, Math.abs(pick(trace.snapshots[i]!) - pick(trace.snapshots[i - 1]!)));
  }
  return worst;
}

const depth = (s: SimulationSnapshot): number => s.submarine.depthM;
const pitch = (s: SimulationSnapshot): number => s.submarine.dive.pitchDeg;
const vertical = (s: SimulationSnapshot): number => s.submarine.dive.verticalSpeedMps;

describe('dive orders', () => {
  it('normalizes orders: 0 surfaces, anything shallower than periscope depth snaps to it', () => {
    expect(normalizeDepthOrder(0, CFG.dive, CFG.maxDepthM)).toBe(0);
    expect(normalizeDepthOrder(-3, CFG.dive, CFG.maxDepthM)).toBe(0);
    expect(normalizeDepthOrder(5, CFG.dive, CFG.maxDepthM)).toBe(CFG.dive.minSubmergedDepthM);
    expect(normalizeDepthOrder(999, CFG.dive, CFG.maxDepthM)).toBe(CFG.maxDepthM);
  });

  it('periscope depth band matches the model: tower under, attack periscope head out', () => {
    // Model heights above the keel: bridge top 9.6 m, raised attack periscope head ~14.5 m.
    expect(CFG.periscopeDepthMinM).toBeGreaterThan(9.6);
    expect(CFG.periscopeDepthMaxM).toBeLessThan(14.5);
    expect(CFG.dive.minSubmergedDepthM).toBeGreaterThanOrEqual(CFG.periscopeDepthMinM);
    expect(CFG.dive.minSubmergedDepthM).toBeLessThanOrEqual(CFG.periscopeDepthMaxM);
  });

  it('a surfaced boat at trim stays at its draught with no drift', () => {
    const trace = maneuver(boat(DRAUGHT), [], 60);
    expect(trace.last.diveState).toBe('surfaced');
    expect(Math.abs(trace.last.submarine.depthM - DRAUGHT)).toBeLessThan(1e-9);
  });
});

describe('balancing targets (1x, 6 kn)', () => {
  it('normal dive to 13 m: 45-60 s, preparing first, bow down 3-7 deg', () => {
    const trace = maneuver(boat(DRAUGHT), [dive(13)], 120);
    expect(trace.snapshots[0]!.diveState).toBe('preparingDive');
    const t = trace.timeTo('submerged');
    expect(t).toBeGreaterThanOrEqual(45);
    expect(t).toBeLessThanOrEqual(60);
    expect(maxOf(trace, pitch)).toBeGreaterThanOrEqual(3);
    expect(maxOf(trace, pitch)).toBeLessThanOrEqual(7);
    expect(maxOf(trace, depth)).toBeLessThanOrEqual(13 + CFG.dive.depthToleranceM);
  });

  it('emergency dive to 13 m: 25-35 s, no preparation, bow down 8-12 deg', () => {
    const trace = maneuver(boat(DRAUGHT), [dive(13, true)], 90);
    expect(trace.snapshots[0]!.diveState).toBe('crashDiving');
    const t = trace.timeTo('submerged');
    expect(t).toBeGreaterThanOrEqual(25);
    expect(t).toBeLessThanOrEqual(35);
    expect(maxOf(trace, pitch)).toBeGreaterThanOrEqual(8);
    expect(maxOf(trace, pitch)).toBeLessThanOrEqual(12);
    expect(trace.last.submarine.dive.emergency).toBe(false);
  });

  it.each([
    [50, 90, 120],
    [100, 150, 210],
  ])('normal dive to %i m takes %i-%i s', (target, min, max) => {
    const trace = maneuver(boat(DRAUGHT), [dive(target)], max + 30);
    const t = trace.timeTo('submerged');
    expect(t).toBeGreaterThanOrEqual(min);
    expect(t).toBeLessThanOrEqual(max);
    expect(maxOf(trace, pitch)).toBeLessThanOrEqual(CFG.dive.maxDivePitchDeg + 1e-9);
  });

  it.each([
    [13, 35, 50],
    [50, 90, 130],
  ])('surfacing from %i m takes %i-%i s, bow up 3-6 deg', (from, min, max) => {
    const trace = maneuver(boat(from), [dive(0)], max + 30);
    expect(trace.snapshots[0]!.diveState).toBe('surfacing');
    const t = trace.timeTo('surfaced');
    expect(t).toBeGreaterThanOrEqual(min);
    expect(t).toBeLessThanOrEqual(max);
    expect(-minOf(trace, pitch)).toBeGreaterThanOrEqual(3);
    expect(-minOf(trace, pitch)).toBeLessThanOrEqual(6);
    expect(trace.last.submarine.dive.ballast).toBe(0);
    expect(Math.abs(trace.last.submarine.depthM - DRAUGHT)).toBeLessThan(0.3);
  });
});

describe('motion quality', () => {
  it('accelerates progressively and brakes before the ordered depth (no constant-rate ramp)', () => {
    const trace = maneuver(boat(30), [dive(80)], 160);
    const speeds = trace.snapshots.map(vertical);
    // Starts from rest and builds up speed over several seconds.
    expect(speeds[Math.round(1 / DT)]!).toBeLessThan(0.2);
    const peak = Math.max(...speeds);
    expect(peak).toBeGreaterThan(0.5);
    // Leveling off begins well before arrival, while still several metres short.
    const levelIndex = trace.snapshots.findIndex((s) => s.diveState === 'levelingOff');
    expect(levelIndex).toBeGreaterThan(0);
    expect(80 - trace.snapshots[levelIndex]!.submarine.depthM).toBeGreaterThan(3);
    // Vertical acceleration is bounded (no velocity snaps).
    expect(maxStep(trace, vertical)).toBeLessThan(MAX_VERTICAL_ACCEL * DT);
  });

  it.each([0, 2, 4, 7])(
    'holds the ordered depth within ±0.3 m without oscillation at %i kn',
    (kn) => {
      const trace = maneuver(boat(30, kn), [dive(60)], 360);
      const settledAt = trace.timeTo('submerged');
      expect(settledAt).not.toBeNull();
      const after = trace.snapshots.slice(Math.round(settledAt! / DT));
      for (const s of after) {
        expect(Math.abs(s.submarine.depthM - 60)).toBeLessThanOrEqual(0.3);
        expect(s.diveState).toBe('submerged');
      }
      expect(maxOf(trace, depth)).toBeLessThanOrEqual(60.3);
    },
  );

  it('pitch and roll change smoothly (bounded rate) and return to level when holding', () => {
    const trace = maneuver(
      boat(DRAUGHT),
      [dive(40, true), { type: 'setHeading', headingDeg: 90 }],
      200,
    );
    expect(maxStep(trace, pitch)).toBeLessThan(6 * DT); // < 6 deg/s
    expect(maxStep(trace, (s) => s.submarine.dive.rollDeg)).toBeLessThan(3 * DT);
    expect(Math.abs(trace.last.submarine.dive.pitchDeg)).toBeLessThan(0.3);
    expect(Math.abs(trace.last.submarine.dive.rollDeg)).toBeLessThan(0.2);
  });

  it('heels outward in a surfaced turn within the configured limit', () => {
    const trace = maneuver(boat(DRAUGHT, 12), [{ type: 'setHeading', headingDeg: 120 }], 30);
    const roll = minOf(trace, (s) => s.submarine.dive.rollDeg);
    expect(roll).toBeLessThan(-0.5); // starboard turn -> heel to port
    expect(roll).toBeGreaterThanOrEqual(-CFG.dive.maxHeelDeg);
  });
});

describe('interruptions and reversals', () => {
  it('cancelling during preparation returns to surfaced without moving', () => {
    const trace = maneuver(boat(DRAUGHT), [dive(13)], 20, { later: [[5, dive(0)]] });
    expect(trace.last.diveState).toBe('surfaced');
    expect(maxOf(trace, depth) - DRAUGHT).toBeLessThan(0.05);
  });

  it('a deeper order mid-dive continues smoothly to the new depth', () => {
    const trace = maneuver(boat(DRAUGHT), [dive(30)], 200, { later: [[50, dive(70)]] });
    expect(trace.last.submarine.depthM).toBeCloseTo(70, 0);
    expect(trace.last.diveState).toBe('submerged');
    expect(maxStep(trace, vertical)).toBeLessThan(MAX_VERTICAL_ACCEL * DT);
    expect(maxStep(trace, depth)).toBeLessThan(1.5 * DT);
  });

  it('a shallower order mid-dive brakes and rises without overshooting the new depth', () => {
    const trace = maneuver(boat(DRAUGHT), [dive(80)], 240, { later: [[70, dive(25)]] });
    const turnaround = trace.snapshots.findIndex((s, i) => i > 70 / DT && vertical(s) < 0);
    expect(turnaround).toBeGreaterThan(0);
    expect(trace.snapshots.some((s) => s.diveState === 'ascending')).toBe(true);
    expect(minOf(trace, (s) => (s.timeS > 70 ? s.submarine.depthM : 99))).toBeGreaterThan(24.7);
    expect(trace.last.submarine.depthM).toBeCloseTo(25, 0);
    expect(maxStep(trace, vertical)).toBeLessThan(MAX_VERTICAL_ACCEL * DT);
  });

  it('reversing a dive into a surfacing (and back) has no discontinuities', () => {
    const trace = maneuver(boat(DRAUGHT), [dive(40)], 260, {
      later: [
        [40, dive(0)],
        [60, dive(20, true)],
        [120, dive(0)],
      ],
    });
    const phases = new Set(trace.snapshots.map((s) => s.diveState));
    for (const phase of [
      'preparingDive',
      'diving',
      'surfacing',
      'crashDiving',
      'surfaced',
    ] as const) {
      expect(phases.has(phase)).toBe(true);
    }
    expect(trace.last.diveState).toBe('surfaced');
    expect(maxStep(trace, depth)).toBeLessThan(1.5 * DT);
    expect(maxStep(trace, vertical)).toBeLessThan(MAX_VERTICAL_ACCEL * DT);
    expect(maxStep(trace, pitch)).toBeLessThan(6 * DT);
  });
});

describe('timestep independence', () => {
  it.each([1 / 60, 1 / 120])('a 50 m dive at dt=%f matches the 1/30 s reference', (dtS) => {
    const reference = maneuver(boat(DRAUGHT), [dive(50)], 160);
    const fine = maneuver(boat(DRAUGHT), [dive(50)], 160, { dtS });
    expect(Math.abs(fine.timeTo('submerged')! - reference.timeTo('submerged')!)).toBeLessThan(2);
    expect(fine.last.submarine.depthM).toBeCloseTo(reference.last.submarine.depthM, 1);
    expect(maxOf(fine, pitch)).toBeCloseTo(maxOf(reference, pitch), 0);
  });

  it('stays stable with coarse steps (future time compression): dt = 0.25 s', () => {
    const coarse = maneuver(boat(DRAUGHT), [dive(50)], 160, { dtS: 0.25 });
    const reference = maneuver(boat(DRAUGHT), [dive(50)], 160);
    expect(coarse.last.diveState).toBe('submerged');
    expect(Math.abs(coarse.last.submarine.depthM - 50)).toBeLessThanOrEqual(0.3);
    expect(Math.abs(coarse.timeTo('submerged')! - reference.timeTo('submerged')!)).toBeLessThan(5);
    expect(maxOf(coarse, depth)).toBeLessThanOrEqual(50.3);
  });
});

describe('dive plane actuators', () => {
  const bow = (s: SimulationSnapshot): number => s.submarine.dive.bowPlaneAngle;
  const stern = (s: SimulationSnapshot): number => s.submarine.dive.sternPlaneAngle;

  it('slew toward the planesman order at a bounded rate (no instant deflection)', () => {
    const trace = maneuver(boat(30, 5), [dive(80)], 60);
    expect(maxStep(trace, bow)).toBeLessThanOrEqual(CFG.dive.bowPlaneSlewPerS * DT + 1e-9);
    expect(maxStep(trace, stern)).toBeLessThanOrEqual(CFG.dive.sternPlaneSlewPerS * DT + 1e-9);
    expect(maxOf(trace, bow)).toBeGreaterThan(0.3);
    for (const s of trace.snapshots) {
      expect(Math.abs(bow(s))).toBeLessThanOrEqual(1);
      expect(Math.abs(stern(s))).toBeLessThanOrEqual(1);
    }
  });

  it('track the order once it holds steady and return amidships when level at depth', () => {
    const trace = maneuver(boat(30, 5), [dive(40)], 240);
    const lastDive = trace.last.submarine.dive;
    expect(Math.abs(lastDive.bowPlaneAngle - lastDive.planeAngle)).toBeLessThan(0.05);
    expect(Math.abs(lastDive.sternPlaneAngle - lastDive.planeAngle)).toBeLessThan(0.05);
  });

  it('stern planes damp the pitch rate the bow planes leave alone', () => {
    const start = boat(40, 5);
    const pitching = {
      ...start,
      dive: { ...start.dive, pitchRateDegPerS: 1.5, bowPlaneAngle: 0, sternPlaneAngle: 0 },
    };
    const trace = maneuver(pitching, [], 1);
    expect(trace.snapshots[0]!.submarine.dive.sternPlaneAngle).toBeLessThan(
      trace.snapshots[0]!.submarine.dive.bowPlaneAngle,
    );
  });
});
