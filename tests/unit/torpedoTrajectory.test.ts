import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene } from '@babylonjs/core/scene';
import { describe, expect, it } from 'vitest';
import { createPose } from '../../src/rendering/coordinates.ts';
import { getLightingConfig } from '../../src/rendering/lighting.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import type { NavalFleetRenderer } from '../../src/rendering/ships/fleetRenderer.ts';
import { TorpedoRenderer } from '../../src/rendering/torpedoRenderer.ts';
import { Uboat } from '../../src/rendering/uboat/uboat.ts';
import { DEFAULT_SUBMARINE_CONFIG as CFG } from '../../src/simulation/config.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import { DEG_TO_RAD } from '../../src/simulation/math.ts';
import {
  createGClassDestroyer,
  createMerchantShip,
  testSegmentShipCollision,
} from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import {
  computeSubmarineTubeWorldPose,
  createLaunchedTorpedo,
  stepTorpedoes,
} from '../../src/simulation/torpedoes.ts';
import type { SubmarineState, TorpedoPhase, TorpedoState } from '../../src/simulation/types.ts';

const DT = 1 / 60;

function makeSub(overrides: Partial<SubmarineState> = {}): SubmarineState {
  const depthM = overrides.depthM ?? CFG.dive.surfacedDraughtM;
  return {
    positionM: { x: 0, z: 0 },
    headingDeg: 0,
    speedMps: 0,
    depthM,
    targetHeadingDeg: overrides.headingDeg ?? 0,
    targetSpeedMps: overrides.speedMps ?? 0,
    targetDepthM: depthM,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'OPEN',
    torpedoDoorProgress: 1,
    torpedoesRemaining: CFG.initialTorpedoes,
    sternTorpedoesRemaining: CFG.initialSternTorpedoes,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(depthM, CFG.dive),
    ...overrides,
  };
}

describe('torpedo 3D launch, curved depth transition, FSM & collisions', () => {
  it('1. Surface launch: smoothly dives from tube depth to run depth, levels horizontally and never breaches surface', () => {
    const sim = new Simulation(makeSub({ depthM: CFG.dive.surfacedDraughtM }), CFG);
    sim.step(DT, [{ type: 'launchTorpedo' }]);

    const phasesSeen = new Set<TorpedoPhase>();
    let minDepth = Infinity;
    let maxDivePitchRad = 0;
    let prevDepth = sim.snapshot.torpedoes[0]!.depthM;
    let maxDepthJump = 0;

    for (let i = 0; i < 60 * 10; i++) {
      const torp = sim.snapshot.torpedoes[0]!;
      phasesSeen.add(torp.phase!);
      minDepth = Math.min(minDepth, torp.depthM);
      maxDivePitchRad = Math.max(maxDivePitchRad, torp.pitchRad ?? 0);
      maxDepthJump = Math.max(maxDepthJump, Math.abs(torp.depthM - prevDepth));
      prevDepth = torp.depthM;
      sim.step(DT);
    }

    const finalTorp = sim.snapshot.torpedoes[0]!;
    expect(phasesSeen.has('EJECTING')).toBe(true);
    expect(phasesSeen.has('ADJUSTING_DEPTH')).toBe(true);
    expect(phasesSeen.has('CRUISING')).toBe(true);
    expect(minDepth).toBeGreaterThanOrEqual(CFG.torpedoTrajectory.minSafeDepthM);
    expect(maxDivePitchRad).toBeGreaterThan(0.02);
    expect(maxDivePitchRad).toBeLessThanOrEqual(
      CFG.torpedoTrajectory.maxDivePitchDeg * DEG_TO_RAD + 1e-4,
    );
    expect(maxDepthJump).toBeLessThan(0.08);
    expect(finalTorp.phase).toBe('CRUISING');
    expect(finalTorp.depthM).toBeCloseTo(CFG.torpedoRunDepthM, 1);
    expect(Math.abs(finalTorp.pitchRad ?? 0)).toBeLessThan(0.01);
    expect(sim.snapshot.impacts.length).toBe(0);
  });

  it('2. Periscope depth launch: climbs along a smooth curve with bow pitched up, zero overshoot and horizontal stabilization', () => {
    const sim = new Simulation(makeSub({ depthM: 13.5 }), CFG);
    sim.step(DT, [{ type: 'launchTorpedo' }]);

    const startDepth = sim.snapshot.torpedoes[0]!.depthM;
    expect(startDepth).toBeGreaterThan(9.5);

    const phasesOrder: TorpedoPhase[] = [];
    let minAscentPitchRad = 0;
    let minDepthSeen = Infinity;
    let enteredAdjusting = false;
    let prevDepthAfterAdjusting = startDepth;
    let maxAscentReversalM = 0;
    let prevPitch = sim.snapshot.torpedoes[0]!.pitchRad ?? 0;
    let maxPitchDelta = 0;

    for (let i = 0; i < 60 * 14; i++) {
      const torp = sim.snapshot.torpedoes[0]!;
      if (phasesOrder[phasesOrder.length - 1] !== torp.phase) {
        phasesOrder.push(torp.phase!);
      }
      if (torp.phase === 'ADJUSTING_DEPTH') {
        enteredAdjusting = true;
      }
      if (enteredAdjusting) {
        maxAscentReversalM = Math.max(maxAscentReversalM, torp.depthM - prevDepthAfterAdjusting);
        prevDepthAfterAdjusting = torp.depthM;
      }
      const pitch = torp.pitchRad ?? 0;
      minAscentPitchRad = Math.min(minAscentPitchRad, pitch);
      minDepthSeen = Math.min(minDepthSeen, torp.depthM);
      maxPitchDelta = Math.max(maxPitchDelta, Math.abs(pitch - prevPitch));
      prevPitch = pitch;
      sim.step(DT);
    }

    const finalTorp = sim.snapshot.torpedoes[0]!;
    expect(phasesOrder).toEqual(['EJECTING', 'ADJUSTING_DEPTH', 'CRUISING']);
    // Monotonic non-oscillating ascent: never plunges back down or oscillates.
    expect(maxAscentReversalM).toBeLessThanOrEqual(0.01);
    // Bow pitches clearly upward (-pitchRad) but never vertically.
    expect(minAscentPitchRad).toBeLessThan(-0.12);
    expect(minAscentPitchRad).toBeGreaterThanOrEqual(
      -CFG.torpedoTrajectory.maxAscentPitchDeg * DEG_TO_RAD - 1e-4,
    );
    // Critically/overdamped: never overshoots significantly shallower than targetDepthM and never breaches surface.
    expect(minDepthSeen).toBeGreaterThanOrEqual(CFG.torpedoRunDepthM - 0.12);
    expect(minDepthSeen).toBeGreaterThanOrEqual(CFG.torpedoTrajectory.minSafeDepthM);
    // Smooth progressive pitch transitions (no abrupt snaps).
    expect(maxPitchDelta).toBeLessThan(0.01);
    expect(finalTorp.phase).toBe('CRUISING');
    expect(finalTorp.depthM).toBeCloseTo(CFG.torpedoRunDepthM, 1);
    expect(Math.abs(finalTorp.pitchRad ?? 0)).toBeLessThan(0.01);
    expect(sim.snapshot.impacts.length).toBe(0);
  });

  it('3. Various permitted depths & configurable run depth: runs flat when tube matches run depth, ascends cleanly from 19.5 m', () => {
    // 3a. Tube depth ~ targetDepthM (keel 6.59 m -> upper bow tube at 3.20 m = torpedoRunDepthM).
    const levelSub = makeSub({ depthM: 6.59 });
    const simLevel = new Simulation(levelSub, CFG);
    simLevel.step(DT, [{ type: 'launchTorpedo' }]);

    let maxAbsPitchLevel = 0;
    for (let i = 0; i < 60 * 5; i++) {
      const t = simLevel.snapshot.torpedoes[0]!;
      maxAbsPitchLevel = Math.max(maxAbsPitchLevel, Math.abs(t.pitchRad ?? 0));
      simLevel.step(DT);
    }
    expect(maxAbsPitchLevel).toBeLessThan(0.02);
    expect(simLevel.snapshot.torpedoes[0]!.phase).toBe('CRUISING');
    expect(simLevel.snapshot.torpedoes[0]!.depthM).toBeCloseTo(CFG.torpedoRunDepthM, 1);

    // 3b. Deepest permitted launch (19.5 m) with custom configurable torpedoRunDepthM = 5.0 m.
    const customCfg = { ...CFG, torpedoRunDepthM: 5.0 };
    const simDeep = new Simulation(makeSub({ depthM: 19.5 }), customCfg);
    simDeep.step(DT, [{ type: 'launchTorpedo' }]);
    expect(simDeep.snapshot.torpedoes[0]!.depthM).toBeGreaterThan(15.5);

    for (let i = 0; i < 60 * 16; i++) simDeep.step(DT);
    const settled = simDeep.snapshot.torpedoes[0]!;
    expect(settled.phase).toBe('CRUISING');
    expect(settled.depthM).toBeCloseTo(5.0, 1);
    expect(Math.abs(settled.pitchRad ?? 0)).toBeLessThan(0.01);
  });

  it('4. Moving & maneuvering submarine: clears tube cleanly and flies independently after launch', () => {
    const movingSub = makeSub({
      depthM: 12,
      headingDeg: 45,
      speedMps: 7.5,
      targetSpeedMps: 7.5,
    });
    const sim = new Simulation(movingSub, CFG);
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    const launchHeading = sim.snapshot.torpedoes[0]!.headingDeg;

    // Immediately turn submarine hard starboard and crash-dive to 40 m after launch.
    sim.step(DT, [
      { type: 'setHeading', headingDeg: 180 },
      { type: 'setDepth', depthM: 40, emergency: true },
    ]);

    // Verify torpedo stays in EJECTING for bore clearance even at high sub speed, then ascends independently.
    let sawEjectingAtHalfSecond = false;
    for (let i = 0; i < 60 * 16; i++) {
      const t = sim.snapshot.torpedoes[0]!;
      if (t.ageS > 0.45 && t.ageS < 0.65 && t.phase === 'EJECTING') {
        sawEjectingAtHalfSecond = true;
      }
      expect(t.headingDeg).toBeCloseTo(launchHeading, 6);
      sim.step(DT);
    }

    expect(sawEjectingAtHalfSecond).toBe(true);
    expect(sim.snapshot.submarine.depthM).toBeGreaterThan(20);
    const finalTorp = sim.snapshot.torpedoes[0]!;
    expect(finalTorp.phase).toBe('CRUISING');
    expect(finalTorp.depthM).toBeCloseTo(CFG.torpedoRunDepthM, 1);
  });

  it('5. Pitched & heeled submarine (bow-down dive and bow-up surface): respects 3D bore pose and never breaches surface', () => {
    // 5a. Diving bow-down (+7 deg) at 14 m: bow tube is deeper & pitched down; stern tube is shallower & pitched up.
    const divingSub = makeSub({
      depthM: 14,
      headingDeg: 0,
      dive: { ...createDiveDynamics(14, CFG.dive), pitchDeg: 7, rollDeg: 2.5 },
    });
    const bowPose = computeSubmarineTubeWorldPose(divingSub, CFG, 1);
    const sternPose = computeSubmarineTubeWorldPose(divingSub, CFG, 5);
    expect(bowPose.depthM).toBeGreaterThan(13.5);
    expect(bowPose.pitchRad).toBeCloseTo(7 * DEG_TO_RAD, 3);
    expect(sternPose.depthM).toBeLessThan(8.5);
    expect(sternPose.pitchRad).toBeCloseTo(-7 * DEG_TO_RAD, 3);

    const bowLaunch = createLaunchedTorpedo(1, divingSub, CFG, 'bow').torpedo;
    expect(bowLaunch.pitchRad).toBeCloseTo(7 * DEG_TO_RAD, 3);

    // During EJECTING it travels along its downward bore pitch, then curves smoothly up to 3.2 m.
    let cur: readonly TorpedoState[] = [bowLaunch];
    let depthAtEndOfEject = bowLaunch.depthM;
    let timeS = 0;
    for (let i = 0; i < 60 * 14; i++) {
      timeS += DT;
      const res = stepTorpedoes(cur, [], [], timeS, DT, CFG, 1);
      cur = res.torpedoes;
      const t = cur[0]!;
      if (t.phase === 'EJECTING') depthAtEndOfEject = t.depthM;
    }
    expect(depthAtEndOfEject).toBeGreaterThan(bowLaunch.depthM + 0.5);
    expect(cur[0]!.phase).toBe('CRUISING');
    expect(cur[0]!.depthM).toBeCloseTo(CFG.torpedoRunDepthM, 1);

    // 5b. Surfaced bow-up (-6 deg): torpedo must stay submerged (>= minSafeDepthM) and never breach into air.
    const bowUpSurface = makeSub({
      depthM: CFG.dive.surfacedDraughtM,
      dive: { ...createDiveDynamics(CFG.dive.surfacedDraughtM, CFG.dive), pitchDeg: -6 },
    });
    let surfTorp: readonly TorpedoState[] = [
      createLaunchedTorpedo(2, bowUpSurface, CFG, 'bow').torpedo,
    ];
    expect(surfTorp[0]!.depthM).toBeGreaterThanOrEqual(CFG.torpedoTrajectory.minSafeDepthM);
    timeS = 0;
    for (let i = 0; i < 60 * 6; i++) {
      timeS += DT;
      const res = stepTorpedoes(surfTorp, [], [], timeS, DT, CFG, 1);
      surfTorp = res.torpedoes;
      expect(surfTorp[0]!.depthM).toBeGreaterThanOrEqual(CFG.torpedoTrajectory.minSafeDepthM);
    }
  });

  it('6 & 8. Multiple simultaneous torpedoes from all five tubes (I-IV bow + V stern) run independently', () => {
    const sim = new Simulation(makeSub({ depthM: 14, headingDeg: 90 }), CFG);
    // Fire all 4 bow tubes + stern tube V spaced by launch interval.
    for (let shot = 0; shot < 4; shot++) {
      sim.step(DT, [{ type: 'launchTorpedo' }]);
      for (let i = 0; i < 60 * 2 + 5; i++) sim.step(DT);
    }
    sim.step(DT, [{ type: 'launchSternTorpedo' }]);

    expect(sim.snapshot.torpedoes.length).toBe(5);
    const tubeIndices = sim.snapshot.torpedoes.map((t) => t.tubeIndex);
    expect(tubeIndices).toEqual([1, 2, 3, 4, 5]);
    // Verify staggered phases exist simultaneously (older bow torpedoes cruising/adjusting while stern is ejecting).
    expect(sim.snapshot.torpedoes[4]!.phase).toBe('EJECTING');
    expect(sim.snapshot.torpedoes[4]!.headingDeg).toBe(270);
    expect(sim.snapshot.torpedoes[0]!.phase).not.toBe('EJECTING');

    for (let i = 0; i < 60 * 14; i++) sim.step(DT);
    expect(sim.snapshot.torpedoes.length).toBe(5);
    for (const t of sim.snapshot.torpedoes) {
      expect(t.phase).toBe('CRUISING');
      expect(t.depthM).toBeCloseTo(CFG.torpedoRunDepthM, 1);
      expect(Math.abs(t.pitchRad ?? 0)).toBeLessThan(0.01);
    }
  });

  it('7. Collisions against moving vessels use real 3D ascending depth and emit IMPACTED / EXPIRED terminal states', () => {
    // 7a. Swept 3D segment hits ship at real depth when ascending through hull draught, misses if passing under keel.
    const destroyer = createGClassDestroyer({
      positionM: { x: 0, z: 120 },
      headingDeg: 90,
      speedMps: 6,
    });
    const deepMiss = testSegmentShipCollision(
      0,
      100,
      0,
      140,
      12.0,
      CFG.torpedoRadiusM,
      destroyer,
      11.0,
    );
    expect(deepMiss).toBeNull();

    const ascendingHit = testSegmentShipCollision(
      0,
      100,
      0,
      140,
      5.5,
      CFG.torpedoRadiusM,
      destroyer,
      2.5,
    );
    expect(ascendingHit).not.toBeNull();
    expect(ascendingHit!.depthM).toBeGreaterThan(3.0);
    expect(ascendingHit!.depthM).toBeLessThan(5.5);

    // 7b. Moving merchant intercepted by ascending torpedo from 16 m depth: impact occurs at deeper contact depth
    //     and records terminal phase IMPACTED.
    const closeMovingMerchant = createMerchantShip({
      id: 'merchant-moving',
      positionM: { x: -45, z: 95 },
      headingDeg: 90,
      speedMps: 5,
    });
    const subDeep = makeSub({ depthM: 16, headingDeg: 0 });
    let torps: readonly TorpedoState[] = [createLaunchedTorpedo(10, subDeep, CFG, 'bow').torpedo];
    let ships = [closeMovingMerchant];
    let impacts: ReturnType<typeof stepTorpedoes>['impacts'] = [];
    let impactedTerminal: TorpedoState | undefined;
    let timeS = 0;

    for (let i = 0; i < 60 * 15 && !impactedTerminal; i++) {
      timeS += DT;
      // Advance moving merchant manually along its heading (+X at 5 m/s).
      ships = ships.map((s) => ({
        ...s,
        positionM: { x: s.positionM.x + s.speedMps * DT, z: s.positionM.z },
      }));
      const res = stepTorpedoes(torps, ships, impacts, timeS, DT, CFG, 1);
      torps = res.torpedoes;
      ships = [...res.ships];
      impacts = res.impacts;
      impactedTerminal = res.terminated?.find((t) => t.phase === 'IMPACTED');
    }

    expect(impactedTerminal).toBeDefined();
    expect(impactedTerminal!.phase).toBe('IMPACTED');
    expect(impacts.length).toBe(1);
    expect(ships[0]!.hitCount).toBe(1);
    // Struck while still ascending (deeper than nominal 3.2 m cruise depth).
    expect(impacts[0]!.depthM).toBeGreaterThan(CFG.torpedoRunDepthM + 1.0);

    // 7c. Short-range torpedo transitions explicitly to EXPIRED without fake impact.
    const shortCfg = { ...CFG, torpedoMaxRangeM: 40 };
    let expTorps: readonly TorpedoState[] = [
      createLaunchedTorpedo(11, makeSub({ depthM: 10 }), shortCfg, 'bow').torpedo,
    ];
    let expiredTerminal: TorpedoState | undefined;
    timeS = 0;
    for (let i = 0; i < 60 * 10 && !expiredTerminal; i++) {
      timeS += DT;
      const res = stepTorpedoes(expTorps, [], [], timeS, DT, shortCfg, 1);
      expTorps = res.torpedoes;
      expiredTerminal = res.terminated?.find((t) => t.phase === 'EXPIRED');
    }
    expect(expiredTerminal).toBeDefined();
    expect(expiredTerminal!.phase).toBe('EXPIRED');
    expect(expTorps.length).toBe(0);
  });

  it('9. Frame-rate independence: 15 Hz, 30 Hz, 60 Hz and 120 Hz produce matching curved trajectories', () => {
    const runAtFps = (fps: number): TorpedoState => {
      const dt = 1 / fps;
      const sub = makeSub({
        depthM: 16,
        headingDeg: 30,
        speedMps: 4,
        dive: { ...createDiveDynamics(16, CFG.dive), pitchDeg: 4 },
      });
      let torps: readonly TorpedoState[] = [createLaunchedTorpedo(1, sub, CFG, 'bow').torpedo];
      let timeS = 0;
      const steps = fps * 8; // Exact 8.0 seconds of simulation time.
      for (let i = 0; i < steps; i++) {
        timeS += dt;
        torps = stepTorpedoes(torps, [], [], timeS, dt, CFG, 1).torpedoes;
      }
      return torps[0]!;
    };

    const ref60 = runAtFps(60);
    for (const fps of [15, 30, 120]) {
      const sample = runAtFps(fps);
      expect(sample.phase).toBe(ref60.phase);
      expect(Math.abs(sample.depthM - ref60.depthM)).toBeLessThan(0.03);
      expect(Math.abs(sample.positionM.x - ref60.positionM.x)).toBeLessThan(0.15);
      expect(Math.abs(sample.positionM.z - ref60.positionM.z)).toBeLessThan(0.15);
      expect(Math.abs((sample.pitchRad ?? 0) - (ref60.pitchRad ?? 0))).toBeLessThan(0.005);
      expect(Math.abs(sample.speedMps - ref60.speedMps)).toBeLessThan(0.02);
    }
  });

  it('synchronizes TorpedoRenderer 3D mesh pitch, propellers and world-space curved trail with simulation', () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const profile = getQualityProfile('high');
    const lighting = getLightingConfig('day');
    const uboat = new Uboat(scene, profile, lighting, true);
    const fleet = { notifyImpact() {} } as unknown as NavalFleetRenderer;
    const renderer = new TorpedoRenderer(scene, profile, lighting);

    const sub = makeSub({ depthM: 15, headingDeg: 0 });
    const pose = createPose();
    pose.depthM = sub.depthM;
    uboat.update(pose, 0, DT);

    const sim = new Simulation(sub, CFG);
    sim.step(DT, [{ type: 'launchTorpedo' }]);

    let sawNegativeVisualPitch = false;
    let maxVisualPitchAbs = 0;
    let maxPostEjectPitchSyncError = 0;
    let timeS = 0;

    for (let i = 0; i < 60 * 12; i++) {
      const prev = sim.snapshot;
      const curr = sim.step(DT);
      timeS += DT;
      uboat.update(pose, timeS, DT);
      renderer.update(
        prev.torpedoes,
        curr.torpedoes,
        curr.impacts,
        1,
        timeS,
        DT,
        uboat,
        fleet,
        undefined,
        undefined,
        undefined,
        0.75,
      );

      const torp = curr.torpedoes[0]!;
      const node = scene.getTransformNodeByName(`torpedo_${torp.id}`);
      expect(node).not.toBeNull();
      if (torp.phase === 'ADJUSTING_DEPTH' && node) {
        if (node.rotation.x < -0.08) sawNegativeVisualPitch = true;
        maxVisualPitchAbs = Math.max(maxVisualPitchAbs, Math.abs(node.rotation.x));
        if (torp.ageS >= 1.5) {
          maxPostEjectPitchSyncError = Math.max(
            maxPostEjectPitchSyncError,
            Math.abs(node.rotation.x - (torp.pitchRad ?? 0)),
          );
        }
      }
    }

    const finalTorp = sim.snapshot.torpedoes[0]!;
    const finalNode = scene.getTransformNodeByName(`torpedo_${finalTorp.id}`);
    const propMesh = scene.getMeshByName(`torpedo_${finalTorp.id}_prop`);
    expect(sawNegativeVisualPitch).toBe(true);
    expect(maxVisualPitchAbs).toBeLessThan(0.35);
    expect(maxPostEjectPitchSyncError).toBeLessThan(1e-4);
    expect(finalNode!.rotation.x).toBeCloseTo(0, 2);
    expect(propMesh).not.toBeNull();
    expect(Math.abs(propMesh!.rotation.z)).toBeGreaterThan(0);

    renderer.dispose();
    uboat.dispose();
    scene.dispose();
    engine.dispose();
  });
});
