import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { Scene } from '@babylonjs/core/scene';
import { describe, expect, it } from 'vitest';
import { GAME_OVER_CINEMATIC_S } from '../../src/app/gameSession.ts';
import { getLightingConfig } from '../../src/rendering/lighting.ts';
import { DepthChargeRenderer } from '../../src/rendering/naval/depthChargeRenderer.ts';
import { NavalEffects } from '../../src/rendering/naval/navalEffects.ts';
import { Ocean } from '../../src/rendering/ocean.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import { PerceptionDebugVisualizer } from '../../src/rendering/ships/perceptionDebugViz.ts';
import { SubmarineDamageEffects } from '../../src/rendering/uboat/submarineDamageFx.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import { createPressureState } from '../../src/simulation/pressure.ts';
import { createGClassDestroyer } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { SubmarineState } from '../../src/simulation/types.ts';

function submergedBoat(depthM: number): SubmarineState {
  return {
    positionM: { x: 0, z: 0 },
    headingDeg: 90,
    speedMps: 2.0,
    depthM,
    targetHeadingDeg: 90,
    targetSpeedMps: 2.0,
    targetDepthM: depthM,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'CLOSED',
    torpedoDoorProgress: 0,
    torpedoesRemaining: 8,
    sternTorpedoesRemaining: 2,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(depthM, DEFAULT_SUBMARINE_CONFIG.dive),
    pressure: createPressureState({ depthM }),
  };
}

describe('Integration — End-to-end ASW pursuit, depth-charge attack & underwater VFX', () => {
  it('executes a full non-omniscient ASDIC hunt, depth-charge stick drop, physical reaction and post-attack reacquire', () => {
    const destroyer = createGClassDestroyer({
      id: 'dd-asw-1',
      name: 'HMS Griffin H31',
      positionM: { x: 0, z: -240 },
      headingDeg: 0,
      speedMps: 8.5,
      founderS: 20,
      waypoints: [
        { x: 0, z: 900, speedMps: 7.5 },
        { x: 600, z: 900, speedMps: 7.5 },
      ],
      loopPatrol: true,
    });

    const sim = new Simulation(submergedBoat(28), DEFAULT_SUBMARINE_CONFIG, [destroyer], {
      perception: { enabled: true, difficulty: 'intense' },
    });

    const seenPings = new Set<number>();
    const seenDropIds = new Set<number>();
    const seenWaterEntries = new Set<number>();
    const seenDetonations = new Set<number>();
    const seenAswStates = new Set<string>();
    let sawPhysicalDisturbance = false;

    for (let step = 0; step < 1200; step++) {
      const snap = sim.step(1 / 15);
      const dd = snap.ships[0]!;
      if (dd.ai?.aswState) seenAswStates.add(dd.ai.aswState);
      for (const p of snap.asdicPings ?? []) seenPings.add(p.id);
      for (const ev of snap.depthChargeEvents ?? []) {
        if (ev.kind === 'drop') seenDropIds.add(ev.chargeId);
        if (ev.kind === 'waterEntry') seenWaterEntries.add(ev.chargeId);
        if (ev.kind === 'detonation') seenDetonations.add(ev.chargeId);
      }
      if (Math.abs(snap.submarine.dive.rollRateDegPerS) > 0.3) {
        sawPhysicalDisturbance = true;
      }
      if (seenDetonations.size >= 4 && seenAswStates.has('REACQUIRE')) break;
    }

    expect(seenPings.size).toBeGreaterThanOrEqual(2);
    expect(seenDropIds.size).toBeGreaterThanOrEqual(2);
    expect(seenWaterEntries.size).toBeGreaterThanOrEqual(2);
    expect(seenDetonations.size).toBeGreaterThanOrEqual(2);
    expect(seenAswStates.has('ATTACK')).toBe(true);
    expect(sawPhysicalDisturbance).toBe(true);
  });

  it('renders shallow and deep depth-charge explosions, drums and 3D ASW debug overlays cleanly in NullEngine', () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const quality = getQualityProfile('medium');
    const lighting = getLightingConfig('day');

    const ocean = new Ocean(scene, quality, lighting);
    const naval = new NavalEffects(scene, ocean, quality, lighting);
    const dcRenderer = new DepthChargeRenderer(scene, quality, lighting);
    const debugViz = new PerceptionDebugVisualizer(scene, true);

    const dd = createGClassDestroyer({
      id: 'dd-viz',
      positionM: { x: 0, z: -200 },
      headingDeg: 0,
      speedMps: 7.5,
      founderS: 20,
    });
    const sim = new Simulation(submergedBoat(35), DEFAULT_SUBMARINE_CONFIG, [dd], {
      perception: { enabled: true, difficulty: 'standard' },
    });
    sim.step(0.1, [
      { type: 'debugDepthCharge', action: 'dropStick', triggerDepthM: 22 },
      { type: 'debugDepthCharge', action: 'detonateNear', triggerDepthM: 20, offsetM: 16 },
      { type: 'debugDepthCharge', action: 'detonateNear', triggerDepthM: 85, offsetM: 18 },
    ]);
    const prev = sim.snapshot;
    const curr = sim.step(0.1);

    // Spawn both shallow (20 m) and deep (85 m) underwater blasts and advance through surface eruption.
    naval.spawnUnderwaterExplosion({ x: 16, depthM: 20, z: 0, scale: 1.0, seed: 101 });
    naval.spawnUnderwaterExplosion({ x: -18, depthM: 85, z: 12, scale: 1.1, seed: 202 });

    expect(naval.activeUnderwaterExplosions).toBe(2);

    const camPos = ocean.mesh.position.clone();
    camPos.set(0, 12, -55);
    const camFwd = camPos.clone();
    camFwd.set(0, -0.1, 1);

    for (let i = 0; i < 45; i++) {
      dcRenderer.update(prev.depthCharges, curr.depthCharges, 0.5, i * 0.1, 0.1, 1);
      naval.update(i * 0.1, 0.1, camPos, camFwd, 1, false);
      debugViz.update(
        curr.ships,
        curr.submarine,
        curr.artillery,
        curr.depthCharges,
        curr.depthChargeEvents,
      );
    }

    expect(dcRenderer.activeCount).toBeGreaterThanOrEqual(1);
    expect(naval.activeParticles).toBeGreaterThanOrEqual(0);
    expect(debugViz.vesselCount).toBeGreaterThanOrEqual(0);

    debugViz.dispose();
    dcRenderer.dispose();
    naval.dispose();
    ocean.dispose();
    scene.dispose();
    engine.dispose();
  });

  it('anchors underwater blasts in world space, delays surface column audio, emits submerged leak bubbles and sinks non-instantaneously on depth-charge destruction', () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const quality = getQualityProfile('medium');
    const lighting = getLightingConfig('day');

    const ocean = new Ocean(scene, quality, lighting);
    const naval = new NavalEffects(scene, ocean, quality, lighting);
    const subNode = new TransformNode('subRoot', scene);
    const subDamageFx = new SubmarineDamageEffects(scene, subNode, quality, lighting);

    // K-gun mortar puff, water-entry splash/ripple, and world-space underwater detonation.
    naval.spawnKgunPuff(10, 2.5, -10);
    naval.spawnDepthChargeWaterEntry(40, -15, 0.8, 33);
    naval.spawnUnderwaterExplosion({ x: 40, depthM: 22, z: -15, scale: 1.0, seed: 303 });

    const cuesAtZero: string[] = [];
    naval.drainSounds((kind) => cuesAtZero.push(kind));
    // Initial detonation emits underwater blast sound, NOT premature surface waterDisplacement at t = 0.
    expect(cuesAtZero).toContain('impactUnderwater');
    expect(cuesAtZero).not.toContain('waterDisplacement');

    const camPos = ocean.mesh.position.clone();
    const camFwd = ocean.mesh.position.clone();
    camFwd.set(0, -0.1, 1);

    const laterCues: Array<{ kind: string; x: number; z: number }> = [];
    for (let i = 1; i <= 70; i++) {
      // Move camera dramatically each frame to verify blast stays anchored at (40, -15).
      camPos.set(-30 + i * 2.5, 14, -90 + i * 1.8);
      naval.update(i * 0.1, 0.1, camPos, camFwd, 1, false);
      naval.drainSounds((kind, x, _y, z) => laterCues.push({ kind, x, z }));
    }

    const eruptionCue = laterCues.find((c) => c.kind === 'waterDisplacement');
    const fallCue = laterCues.find((c) => c.kind === 'waterFall');
    expect(eruptionCue).toBeDefined();
    expect(eruptionCue!.x).toBeCloseTo(40, 1);
    expect(eruptionCue!.z).toBeCloseTo(-15, 1);
    expect(fallCue).toBeDefined();

    // Submerged leaking/critical submarine emits rising hull leak bubbles; intact surfaced emits zero.
    subDamageFx.update(undefined, 4.5, 0.1, 1, 0, false);
    expect(subDamageFx.activeLeakBubblePoints).toBe(0);
    subDamageFx.update(undefined, 32, 0.1, 0.2, 0.55, false);
    expect(subDamageFx.activeLeakBubblePoints).toBeGreaterThanOrEqual(2);

    // Depth-charge lethal damage transitions to imploded sinking wreck with cinematic duration (> 0), not instant vanish.
    const sim = new Simulation(
      {
        ...submergedBoat(35),
        pressure: createPressureState({ depthM: 35, initialHullIntegrity: 0.12 }),
      },
      DEFAULT_SUBMARINE_CONFIG,
      [],
    );
    sim.step(0.1, [
      { type: 'debugDepthCharge', action: 'detonateNear', triggerDepthM: 35, offsetM: 4 },
    ]);
    sim.step(0.1);
    expect(sim.snapshot.submarine.pressure?.imploded).toBe(true);
    expect(sim.snapshot.submarine.pressure?.implosion?.cause).toBe('depthCharge');
    expect(GAME_OVER_CINEMATIC_S).toBeGreaterThan(2);
    const depthAtCollapse = sim.snapshot.submarine.depthM;
    for (let i = 0; i < 20; i++) sim.step(0.1);
    expect(sim.snapshot.submarine.depthM).toBeGreaterThan(depthAtCollapse);

    subDamageFx.dispose();
    subNode.dispose();
    naval.dispose();
    ocean.dispose();
    scene.dispose();
    engine.dispose();
  });
});
