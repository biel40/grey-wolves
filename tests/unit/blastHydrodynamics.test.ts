import { describe, expect, it } from 'vitest';
import {
  IDLE_SUBMARINE_BLAST_DYNAMICS,
  applyBlastImpulses,
  stepBlastHydrodynamics,
  type BlastRecoveryPhase,
} from '../../src/simulation/blastHydrodynamics.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import { shortestHeadingDeltaDeg } from '../../src/simulation/math.ts';
import { DEFAULT_DEPTH_CHARGE_CONFIG } from '../../src/simulation/navalAiConfig.ts';
import { createPressureState } from '../../src/simulation/pressure.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { SubmarineState } from '../../src/simulation/types.ts';

const BLAST_CFG = DEFAULT_DEPTH_CHARGE_CONFIG.blastResponse!;

function makeSubmergedSub(depthM = 35, speedMps = 0, headingDeg = 0): SubmarineState {
  return {
    positionM: { x: 0, z: 0 },
    headingDeg,
    speedMps,
    depthM,
    targetHeadingDeg: headingDeg,
    targetSpeedMps: speedMps,
    targetDepthM: depthM,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'CLOSED',
    torpedoDoorProgress: 0,
    torpedoesRemaining: 8,
    sternTorpedoesRemaining: 1,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(depthM, DEFAULT_SUBMARINE_CONFIG.dive),
    pressure: createPressureState({ depthM }),
  };
}

describe('Submarine hydrodynamic blast response (pure physics)', () => {
  it('applies directionally coherent 3D translational, roll, pitch and yaw impulses', () => {
    // 1. Starboard abeam blast -> pushes to port (-X) and heels port down (rollRate < 0).
    const stbd = applyBlastImpulses(
      undefined,
      [{ physicalImpulse: 0.85, localX: 16, localY: 0, localZ: 0 }],
      BLAST_CFG,
    );
    expect(stbd.state.swayVelMps).toBeLessThan(-0.5);
    expect(stbd.state.rollRateDegPerS).toBeLessThan(-4);
    expect(Math.abs(stbd.state.yawRateDegPerS)).toBeLessThan(0.2);

    // 2. Port abeam blast -> symmetric opposite sign (pushes starboard +X, heels starboard down).
    const port = applyBlastImpulses(
      undefined,
      [{ physicalImpulse: 0.85, localX: -16, localY: 0, localZ: 0 }],
      BLAST_CFG,
    );
    expect(port.state.swayVelMps).toBeCloseTo(-stbd.state.swayVelMps, 4);
    expect(port.state.rollRateDegPerS).toBeCloseTo(-stbd.state.rollRateDegPerS, 4);

    // 3. Starboard-bow blast -> pushes bow to port (negative/CCW yaw) and slows/shoves astern (-Z).
    const stbdBow = applyBlastImpulses(
      undefined,
      [{ physicalImpulse: 0.85, localX: 14, localY: -6, localZ: 20 }],
      BLAST_CFG,
    );
    expect(stbdBow.state.yawRateDegPerS).toBeLessThan(-0.5);
    expect(stbdBow.state.surgeVelMps).toBeLessThan(-0.15);
    expect(stbdBow.state.pitchRateDegPerS).toBeLessThan(-0.5); // bow below lifts bow (pitch < 0)

    // 4. Starboard-stern blast -> pushes stern to port -> bow swings starboard (+yaw) & shoves forward (+Z).
    const stbdStern = applyBlastImpulses(
      undefined,
      [{ physicalImpulse: 0.85, localX: 14, localY: -6, localZ: -20 }],
      BLAST_CFG,
    );
    expect(stbdStern.state.yawRateDegPerS).toBeGreaterThan(0.5);
    expect(stbdStern.state.surgeVelMps).toBeGreaterThan(0.15);
    expect(stbdStern.state.pitchRateDegPerS).toBeGreaterThan(0.5); // stern below -> bow dips down (+pitch)

    // 5. Blast above submarine (+localY) pushes boat deeper (+heaveDriftVelMps); below (-localY) lifts shallower.
    const above = applyBlastImpulses(
      undefined,
      [{ physicalImpulse: 0.85, localX: 0, localY: 14, localZ: 0 }],
      BLAST_CFG,
    );
    const below = applyBlastImpulses(
      undefined,
      [{ physicalImpulse: 0.85, localX: 0, localY: -14, localZ: 0 }],
      BLAST_CFG,
    );
    expect(above.state.heaveDriftVelMps).toBeGreaterThan(0.35);
    expect(below.state.heaveDriftVelMps).toBeLessThan(-0.35);
  });

  it('progresses cleanly through all 5 recovery stages with underdamped oscillation and settles to idle', () => {
    let state = applyBlastImpulses(
      IDLE_SUBMARINE_BLAST_DYNAMICS,
      [{ physicalImpulse: 0.9, localX: 14, localY: 5, localZ: 12 }],
      BLAST_CFG,
    ).state;

    const seenPhases = new Set<BlastRecoveryPhase>([state.phase]);
    let sawNegativeRoll = false;
    let sawPositiveRollOvershoot = false;
    let totalWorldDispX = 0;

    for (let i = 0; i < 900; i++) {
      const res = stepBlastHydrodynamics({ state, headingDeg: 0, dtS: 1 / 30 }, BLAST_CFG);
      state = res.state;
      seenPhases.add(state.phase);
      totalWorldDispX += res.worldDeltaX;
      if (state.rollDeg < -2.0) sawNegativeRoll = true;
      if (sawNegativeRoll && state.rollDeg > 0.35) sawPositiveRollOvershoot = true;
      expect(Math.abs(state.rollDeg)).toBeLessThanOrEqual(BLAST_CFG.maxRollDeg + 1e-6);
      expect(Math.abs(state.pitchDeg)).toBeLessThanOrEqual(BLAST_CFG.maxPitchDeg + 1e-6);
      if (state.phase === 'idle') break;
    }

    expect(seenPhases.has('impact')).toBe(true);
    expect(seenPhases.has('displaced')).toBe(true);
    expect(seenPhases.has('oscillating')).toBe(true);
    expect(seenPhases.has('recovering')).toBe(true);
    expect(state.phase).toBe('idle');
    // Heavy-mass underdamped roll swings past equilibrium before settling smoothly.
    expect(sawNegativeRoll).toBe(true);
    expect(sawPositiveRollOvershoot).toBe(true);
    // Boat shifts permanently in world space (~0.5..3.5 m, never teleports back, never launched like a cork).
    expect(Math.abs(totalWorldDispX)).toBeGreaterThan(0.4);
    expect(Math.abs(totalWorldDispX)).toBeLessThan(4.5);
  });

  it('produces FPS-independent displacement and oscillation trajectories across 15, 30, 60 and 120 Hz', () => {
    const runAtDt = (dtS: number) => {
      let state = applyBlastImpulses(
        IDLE_SUBMARINE_BLAST_DYNAMICS,
        [{ physicalImpulse: 0.82, localX: 15, localY: 4, localZ: 14 }],
        BLAST_CFG,
      ).state;
      let dx = 0;
      let dz = 0;
      let dDepth = 0;
      let dHead = 0;
      const steps = Math.round(6 / dtS);
      for (let i = 0; i < steps; i++) {
        const res = stepBlastHydrodynamics({ state, headingDeg: dHead, dtS }, BLAST_CFG);
        state = res.state;
        dx += res.worldDeltaX;
        dz += res.worldDeltaZ;
        dDepth += res.depthDeltaM;
        dHead += res.headingDeltaDeg;
      }
      return { dx, dz, dDepth, dHead, peakRoll: state.peakRollDeg, peakPitch: state.peakPitchDeg };
    };

    const r15 = runAtDt(1 / 15);
    const r30 = runAtDt(1 / 30);
    const r60 = runAtDt(1 / 60);
    const r120 = runAtDt(1 / 120);

    // 15/30/60 Hz share the exact 1/60 s internal substep -> practically identical.
    expect(r15.dx).toBeCloseTo(r60.dx, 5);
    expect(r30.dx).toBeCloseTo(r60.dx, 5);
    expect(r30.dDepth).toBeCloseTo(r60.dDepth, 5);
    expect(r30.dHead).toBeCloseTo(r60.dHead, 5);
    expect(r30.peakRoll).toBeCloseTo(r60.peakRoll, 4);
    // 120 Hz stays tightly consistent within ~2%.
    expect(Math.abs(r120.dx - r60.dx)).toBeLessThan(0.05);
    expect(Math.abs(r120.peakRoll - r60.peakRoll)).toBeLessThan(0.25);
  });

  it('caps consecutive overlapping explosions with soft saturation and zero instability', () => {
    let state = IDLE_SUBMARINE_BLAST_DYNAMICS;
    for (let burst = 0; burst < 10; burst++) {
      state = applyBlastImpulses(
        state,
        [{ physicalImpulse: 1.0, localX: 10, localY: 6, localZ: 14 }],
        BLAST_CFG,
      ).state;
      for (let i = 0; i < 6; i++) {
        const res = stepBlastHydrodynamics({ state, headingDeg: 0, dtS: 1 / 30 }, BLAST_CFG);
        state = res.state;
        expect(Number.isFinite(state.rollDeg)).toBe(true);
        expect(Number.isFinite(state.pitchDeg)).toBe(true);
        expect(Math.abs(state.rollDeg)).toBeLessThanOrEqual(BLAST_CFG.maxRollDeg + 1e-6);
        expect(Math.abs(state.pitchDeg)).toBeLessThanOrEqual(BLAST_CFG.maxPitchDeg + 1e-6);
        expect(Math.abs(state.yawRateDegPerS)).toBeLessThanOrEqual(
          BLAST_CFG.maxYawRateDegPerS + 1e-6,
        );
        expect(Math.abs(state.swayVelMps)).toBeLessThanOrEqual(BLAST_CFG.maxTotalSwayMps + 1e-6);
        expect(Math.abs(state.surgeVelMps)).toBeLessThanOrEqual(BLAST_CFG.maxTotalSurgeMps + 1e-6);
        expect(Math.abs(state.heaveDriftVelMps)).toBeLessThanOrEqual(
          BLAST_CFG.maxTotalVerticalMps + 1e-6,
        );
      }
    }
    expect(state.totalBlastCount).toBe(10);

    // After the barrage stops, the submarine recovers smoothly to idle.
    for (let i = 0; i < 1200; i++) {
      state = stepBlastHydrodynamics({ state, headingDeg: 0, dtS: 1 / 30 }, BLAST_CFG).state;
      if (state.phase === 'idle') break;
    }
    expect(state.phase).toBe('idle');
  });

  it('displaces both stopped and moving submarines without instant autopilot cancellation or teleport return', () => {
    for (const initialSpeed of [0, 3.0]) {
      const sim = new Simulation(
        makeSubmergedSub(40, initialSpeed, 0),
        DEFAULT_SUBMARINE_CONFIG,
        [],
      );
      const startX = sim.snapshot.submarine.positionM.x;
      const startDepth = sim.snapshot.submarine.depthM;

      // Detonate off starboard bow, slightly above -> pushes port (-X), deeper (+depth), CCW yaw.
      sim.step(1 / 30, [
        {
          type: 'debugDepthCharge',
          action: 'detonateNear',
          bearingRelDeg: 55,
          offsetM: 18,
          depthOffsetM: -8,
          intensity: 1.0,
        },
      ]);

      let maxDepthExcursion = 0;
      let maxHeadingExcursion = 0;
      let maxBlastRoll = 0;
      let sawSuppressedControl = false;

      for (let i = 0; i < 600; i++) {
        const snap = sim.step(1 / 30);
        const sub = snap.submarine;
        const b = sub.blastDynamics;
        maxDepthExcursion = Math.max(maxDepthExcursion, sub.depthM - startDepth);
        maxHeadingExcursion = Math.max(
          maxHeadingExcursion,
          Math.abs(shortestHeadingDeltaDeg(0, sub.headingDeg)),
        );
        if (b) {
          maxBlastRoll = Math.max(maxBlastRoll, Math.abs(b.rollDeg));
          if (b.headingSuppression > 0.3 && b.depthSuppression > 0.3) sawSuppressedControl = true;
        }
      }

      const finalSub = sim.snapshot.submarine;
      expect(sawSuppressedControl).toBe(true);
      expect(maxBlastRoll).toBeGreaterThan(2.5);
      expect(maxDepthExcursion).toBeGreaterThan(0.35);
      expect(maxHeadingExcursion).toBeGreaterThan(0.8);
      // Boat stays genuinely shifted to port in world space (never snapped back to startX).
      expect(finalSub.positionM.x).toBeLessThan(startX - 0.35);
      // And smoothly recovers to idle without unbounded instability.
      expect(finalSub.blastDynamics?.phase).toBe('idle');
    }
  });

  it('separates physical reaction from structural damage on mid-range non-damaging blasts', () => {
    const sim = new Simulation(makeSubmergedSub(40, 0, 0), DEFAULT_SUBMARINE_CONFIG, []);
    const hullBefore = sim.snapshot.submarine.pressure?.hullIntegrity ?? 1;

    // 55 m abeam: outside structuralDamage (42 m), well inside physicalRadius (96 m).
    sim.step(1 / 30, [
      {
        type: 'debugDepthCharge',
        action: 'detonateNear',
        bearingRelDeg: 90,
        offsetM: 55,
        depthOffsetM: 0,
        intensity: 1.0,
      },
    ]);

    let detEventFound = false;
    for (let i = 0; i < 120; i++) {
      const snap = sim.step(1 / 30);
      if (snap.depthChargeEvents?.some((e) => e.kind === 'detonation')) detEventFound = true;
    }

    expect(detEventFound).toBe(true);
    expect(sim.snapshot.submarine.pressure?.hullIntegrity).toBe(hullBefore);
    expect(sim.snapshot.submarine.blastDynamics?.peakRollDeg ?? 0).toBeGreaterThan(0.5);
    expect(sim.snapshot.submarine.blastDynamics?.episodeDisplacementM ?? 0).toBeGreaterThan(0.08);
  });

  it('runs consecutive detonateSalvo charges with one unique event per charge and bounded stability', () => {
    const sim = new Simulation(makeSubmergedSub(45, 2.0, 0), DEFAULT_SUBMARINE_CONFIG, []);
    sim.step(1 / 30, [
      {
        type: 'debugDepthCharge',
        action: 'detonateSalvo',
        bearingRelDeg: 90,
        offsetM: 24,
        depthOffsetM: -4,
        salvoCount: 4,
        salvoIntervalS: 0.4,
        intensity: 1.0,
      },
    ]);

    const detonatedIds = new Set<number>();
    let detonationEvents = 0;
    const seenEventIds = new Set<number>();
    for (let i = 0; i < 360; i++) {
      const snap = sim.step(1 / 30);
      for (const ev of snap.depthChargeEvents ?? []) {
        if (ev.kind === 'detonation' && !seenEventIds.has(ev.id)) {
          seenEventIds.add(ev.id);
          detonationEvents++;
          detonatedIds.add(ev.chargeId);
        }
      }
      expect(Math.abs(snap.submarine.blastDynamics?.rollDeg ?? 0)).toBeLessThanOrEqual(
        BLAST_CFG.maxRollDeg + 1e-6,
      );
      expect(Math.abs(snap.submarine.blastDynamics?.pitchDeg ?? 0)).toBeLessThanOrEqual(
        BLAST_CFG.maxPitchDeg + 1e-6,
      );
    }

    // Strictly 1 detonation event per charge (zero duplication).
    expect(detonationEvents).toBe(4);
    expect(detonatedIds.size).toBe(4);
    expect(sim.snapshot.depthCharges).toHaveLength(0);
    expect(sim.snapshot.submarine.blastDynamics?.totalBlastCount).toBe(4);
  });
});
