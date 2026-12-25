// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { createDestroyerSandboxScenario } from '../../src/gameplay/destroyerSandboxScenario.ts';
import { createMissionScenario, MISSIONS } from '../../src/gameplay/missions.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { resolveCrewCoherentListener } from '../../src/audio/listenerCoherence.ts';
import { computeArtilleryPerception } from '../../src/core/navalArtilleryProfiles.ts';
import { GameRenderer } from '../../src/rendering/gameRenderer.ts';
import { getLightingConfig } from '../../src/rendering/lighting.ts';
import { ArtilleryEffects } from '../../src/rendering/naval/artilleryFx.ts';
import {
  ARTILLERY_FX_CONFIG,
  muzzleFlashEnvelope,
  recoilOffsetM,
} from '../../src/rendering/naval/artilleryFxConfig.ts';
import { NavalEffects, type NavalSoundKind } from '../../src/rendering/naval/navalEffects.ts';
import { Ocean } from '../../src/rendering/ocean.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import { buildDestroyerModel } from '../../src/rendering/ships/destroyerGeometry.ts';
import type { DestroyerShip } from '../../src/rendering/ships/destroyerShip.ts';
import { NavalFleetRenderer } from '../../src/rendering/ships/fleetRenderer.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { reserveImmersion } from '../../src/simulation/diving.ts';
import { clamp } from '../../src/simulation/math.ts';
import { createGClassDestroyer, createTribalClassDestroyer } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { G_CLASS_DESTROYER_ARTILLERY } from '../../src/simulation/vesselClasses.ts';

const DT = 1 / 30;

describe('naval artillery presentation', () => {
  const engines: NullEngine[] = [];
  afterEach(() => {
    while (engines.length > 0) engines.pop()?.dispose();
  });

  function setup() {
    const engine = new NullEngine();
    engines.push(engine);
    const scene = new Scene(engine);
    const profile = getQualityProfile('medium');
    const lighting = getLightingConfig('overcast');
    const ocean = new Ocean(scene, profile, lighting);
    const naval = new NavalEffects(scene, ocean, profile, lighting);
    const fleet = new NavalFleetRenderer(scene, profile, lighting, true, naval, ocean);
    const fx = new ArtilleryEffects(scene, naval, profile, lighting);
    const dd = createGClassDestroyer({
      id: 'dd',
      positionM: { x: 0, z: 900 },
      headingDeg: 90,
      speedMps: 0,
      initialAiState: 'IDLE',
    });
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [dd], {
      perception: { enabled: false },
    });
    const cam = new Vector3(0, 6, -40);
    const sounds: NavalSoundKind[] = [];
    const frame = (commands = [] as Parameters<Simulation['step']>[1]) => {
      const prev = sim.snapshot;
      const snap = sim.step(DT, commands);
      const dt = snap.paused ? 0 : DT;
      fleet.update(snap.ships, snap.timeS, dt, prev.ships, 1, cam);
      fleet.updateArtillery(snap.artillery, snap.timeS);
      fx.update(snap.artilleryEvents, snap.shells, snap.timeS, dt, cam, fleet.muzzleOf);
      naval.update(snap.timeS, dt, cam);
      fx.drainSounds((kind) => sounds.push(kind));
      return snap;
    };
    return { scene, naval, fleet, fx, sim, frame, sounds };
  }

  it('builds four trainable mounts from the class layout, separate from the static pedestals', () => {
    const model = buildDestroyerModel();
    expect(model.gunMounts.map((g) => g.id)).toEqual(['A', 'B', 'X', 'Y']);
    for (const gun of model.gunMounts) {
      expect(gun.shield.positions.length).toBeGreaterThan(0);
      expect(gun.barrel.positions.length).toBeGreaterThan(0);
      expect(gun.muzzleZ).toBe(G_CLASS_DESTROYER_ARTILLERY.barrelLengthM);
    }
  });

  it('recoil and flash envelopes kick instantly and settle back', () => {
    expect(recoilOffsetM(-1)).toBe(0);
    expect(recoilOffsetM(ARTILLERY_FX_CONFIG.recoilKickS)).toBeCloseTo(ARTILLERY_FX_CONFIG.recoilM);
    expect(recoilOffsetM(ARTILLERY_FX_CONFIG.recoilKickS + 0.3)).toBeLessThan(
      ARTILLERY_FX_CONFIG.recoilM,
    );
    expect(recoilOffsetM(5)).toBe(0);
    expect(muzzleFlashEnvelope(0)).toBe(1);
    expect(muzzleFlashEnvelope(ARTILLERY_FX_CONFIG.flashLifeS)).toBe(0);
  });

  it('trains and elevates the barrel, firing a flash at the real muzzle and a streak to impact', () => {
    const { fleet, fx, frame, sounds } = setup();
    frame();
    const view = fleet.viewOf('dd') as DestroyerShip;
    const pos = new Vector3();
    const dir = new Vector3();
    expect(view.getMuzzleWorld('A', pos, dir)).toBe(true);
    // Stowed: A points along the bow (heading 90 = +X), barrel level.
    expect(dir.x).toBeGreaterThan(0.99);

    frame([{ type: 'debugArtillery', shipId: 'dd', action: 'engage' }]);
    let fired = false;
    let snapIn = frame();
    for (let i = 0; i < 30 * 12 && !fired; i++) {
      snapIn = frame();
      fired = (snapIn.artilleryEvents ?? []).some((e) => e.kind === 'fire');
    }
    expect(fired).toBe(true);
    expect(fx.activeFlashes).toBeGreaterThan(0);
    expect(sounds).toContain('gunFire');
    // The boat lies to the south (beam): trained guns point toward -Z and elevate upward.
    const firedMount = snapIn.artilleryEvents!.find((e) => e.kind === 'fire')!.mountId;
    view.getMuzzleWorld(firedMount, pos, dir);
    expect(dir.z).toBeLessThan(-0.8);
    expect(dir.y).toBeGreaterThan(0);
    // Flash spawned at the barrel tip (within the recoil travel).
    const ev = snapIn.artilleryEvents!.find((e) => e.kind === 'fire')!;
    expect(Math.hypot(pos.x - ev.positionM.x, pos.z - ev.positionM.z)).toBeLessThan(1.5);

    frame();
    expect(fx.activeTracers).toBeGreaterThan(0);
    for (let i = 0; i < 30 * 6; i++) frame();
    expect(sounds.some((k) => k === 'shellSplash' || k === 'shellHit')).toBe(true);
  });

  it('a hull hit plays casing sparks and a hit cue; pause freezes the shell; disposal is leak-free', () => {
    const { scene, fleet, fx, naval, frame, sounds } = setup();
    frame();
    const meshesBefore = scene.meshes.length;
    const systemsBefore = scene.particleSystems.length;
    const lightsBefore = scene.lights.length;
    frame([{ type: 'debugArtillery', shipId: 'dd', action: 'fire', mountId: 'B', exact: true }]);
    frame();
    expect(fx.activeTracers).toBe(1);
    // Pause: shell stays in the air for many frames.
    for (let i = 0; i < 60; i++) frame([{ type: 'pause', paused: i === 0 }]);
    expect(fx.activeTracers).toBe(1);
    expect(sounds).not.toContain('shellHit');
    frame([{ type: 'pause', paused: false }]);
    for (let i = 0; i < 30 * 4; i++) frame();
    expect(fx.activeTracers).toBe(0);
    expect(sounds).toContain('shellHit');
    expect(fx.consumeShockImpulse()).toBeGreaterThanOrEqual(0);

    // Pools never grow at runtime.
    expect(scene.meshes.length).toBe(meshesBefore);
    expect(scene.particleSystems.length).toBe(systemsBefore);
    expect(scene.lights.length).toBe(lightsBefore);

    fx.dispose();
    fleet.dispose();
    naval.dispose();
    expect(scene.meshes.filter((m) => m.name.startsWith('artillery'))).toHaveLength(0);
    expect(scene.meshes.filter((m) => m.name.includes('_gun'))).toHaveLength(0);
    expect(scene.particleSystems.filter((p) => p.name.startsWith('artillery'))).toHaveLength(0);
    expect(scene.lights.filter((l) => l.name.startsWith('artillery'))).toHaveLength(0);
  });

  it('a renderer built after a restart does not replay old shots', () => {
    const { scene, naval, frame, sim } = setup();
    frame([{ type: 'debugArtillery', shipId: 'dd', action: 'fire', mountId: 'A' }]);
    const late = new ArtilleryEffects(
      scene,
      naval,
      getQualityProfile('medium'),
      getLightingConfig('overcast'),
    );
    const cues: string[] = [];
    late.update(
      sim.snapshot.artilleryEvents,
      sim.snapshot.shells,
      sim.snapshot.timeS,
      DT,
      new Vector3(),
      () => false,
    );
    late.drainSounds((k) => cues.push(k));
    expect(late.activeFlashes).toBe(0);
    expect(cues).toHaveLength(0);
    late.dispose();
  });

  it('recoils Tribal twin barrels independently and drives dual-destroyer dynamic lights within quality budgets', () => {
    const engine = new NullEngine();
    engines.push(engine);
    const scene = new Scene(engine);
    const profile = getQualityProfile('high');
    const night = getLightingConfig('night');
    const day = getLightingConfig('day');
    const ocean = new Ocean(scene, profile, night);
    const naval = new NavalEffects(scene, ocean, profile, night);
    const fleet = new NavalFleetRenderer(scene, profile, night, true, naval, ocean);
    const fx = new ArtilleryEffects(scene, naval, profile, night, undefined, undefined, ocean);

    const gClass = createGClassDestroyer({
      id: 'griffin',
      positionM: { x: 220, z: 400 },
      headingDeg: 180,
      speedMps: 8,
      initialAiState: 'IDLE',
    });
    const tribal = createTribalClassDestroyer({
      id: 'cossack',
      positionM: { x: -200, z: 420 },
      headingDeg: 180,
      speedMps: 8,
      initialAiState: 'IDLE',
    });
    const sim = new Simulation(
      TRAINING_SCENARIO.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      [gClass, tribal],
      { perception: { enabled: false } },
    );
    const cam = new Vector3(0, 6, 0);
    const meta: Array<{
      kind: NavalSoundKind;
      shipClass: string | undefined;
      caliber: number | undefined;
    }> = [];

    const stepFrame = (commands = [] as Parameters<Simulation['step']>[1]) => {
      const prev = sim.snapshot;
      const snap = sim.step(DT, commands);
      fleet.update(snap.ships, snap.timeS, DT, prev.ships, 1, cam);
      fleet.updateArtillery(snap.artillery, snap.timeS);
      fx.update(snap.artilleryEvents, snap.shells, snap.timeS, DT, cam, fleet.muzzleOf);
      naval.update(snap.timeS, DT, cam);
      fx.drainSounds((kind, _x, _y, _z, _i, shipClass, caliberMm) =>
        meta.push({ kind, shipClass, caliber: caliberMm }),
      );
      return snap;
    };

    stepFrame();
    const lightsBefore = scene.lights.length;
    const meshesBefore = scene.meshes.length;

    // Fire both destroyers simultaneously (Happy Times dual-escort salvo).
    const snap1 = stepFrame([
      { type: 'debugArtillery', shipId: 'griffin', action: 'fire', mountId: 'A' },
      { type: 'debugArtillery', shipId: 'cossack', action: 'fire', mountId: 'A' },
    ]);
    const tribalFire1 = snap1.artilleryEvents!.find(
      (e) => e.kind === 'fire' && e.shipId === 'cossack',
    )!;
    expect(tribalFire1.barrelIndex).toBe(0);
    expect(tribalFire1.shipClass).toBe('tribalClassDestroyer');
    expect(fx.activeFlashes).toBe(2);
    expect(fx.activeLights).toBe(2);
    expect(meta.some((m) => m.kind === 'gunFire' && m.shipClass === 'tribalClassDestroyer')).toBe(
      true,
    );
    expect(meta.some((m) => m.kind === 'gunFire' && m.shipClass === 'gClassDestroyer')).toBe(true);

    // Night dynamic flash light intensity exceeds daytime flash light intensity.
    const nightPeakIntensity = Math.max(
      ...scene.lights
        .filter((l) => l.name.startsWith('artilleryFlashLight'))
        .map((l) => l.intensity),
    );
    expect(nightPeakIntensity).toBeGreaterThan(10);

    // Advance 2 frames (~66 ms) so barrel 0 is deep in recoil, then fire barrel 1 on Tribal mount A.
    stepFrame();
    stepFrame();
    const snap2 = stepFrame([
      { type: 'debugArtillery', shipId: 'cossack', action: 'fire', mountId: 'A' },
    ]);
    const tribalFire2 = snap2.artilleryEvents!.find(
      (e) => e.kind === 'fire' && e.shipId === 'cossack' && e.id > tribalFire1.id,
    )!;
    expect(tribalFire2.barrelIndex).toBe(1);
    const mountA = snap2
      .artillery!.find((b) => b.shipId === 'cossack')!
      .mounts.find((m) => m.id === 'A')!;
    // Both barrels keep their own independent fire timestamps simultaneously!
    expect(mountA.barrelLastFiredAtS).toHaveLength(2);
    expect(mountA.barrelLastFiredAtS![0]).toBeCloseTo(tribalFire1.timeS, 4);
    expect(mountA.barrelLastFiredAtS![1]).toBeCloseTo(tribalFire2.timeS, 4);

    // Low quality caps active dynamic artillery lights to 1 while still maintaining pooled stability.
    fx.setQuality(getQualityProfile('low'));
    fx.applyLighting(day);
    stepFrame([
      { type: 'debugArtillery', shipId: 'griffin', action: 'fire', mountId: 'B' },
      { type: 'debugArtillery', shipId: 'cossack', action: 'fire', mountId: 'B' },
    ]);
    expect(fx.activeLights).toBe(1);
    const dayPeakIntensity = Math.max(
      ...scene.lights
        .filter((l) => l.name.startsWith('artilleryFlashLight'))
        .map((l) => l.intensity),
    );
    expect(dayPeakIntensity).toBeLessThan(nightPeakIntensity);

    // Zero runtime allocations of scene lights or meshes.
    expect(scene.lights.length).toBe(lightsBefore);
    expect(scene.meshes.length).toBe(meshesBefore);

    fx.dispose();
    fleet.dispose();
    naval.dispose();
    ocean.dispose();
  });

  it('exercises Sandbox (G-class + Tribal) and Happy Times across day/night, surfaced/submerged and Free Roam', () => {
    const engine = new NullEngine();
    engines.push(engine);

    // 1. Dual-destroyer Sandbox scenario (HMS Cossack + HMS Griffin): day & night + Free Roam coherence.
    const sandboxScenario = createDestroyerSandboxScenario({ compareBothClasses: true });
    const sandboxSim = new Simulation(
      sandboxScenario.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      sandboxScenario.initialShips,
      { perception: { enabled: false } },
    );
    const sandboxRenderer = new GameRenderer(engine, {
      fixedDtS: DT,
      attachCameraControls: false,
      quality: 'high',
      lighting: 'night',
    });
    const sandboxCues: Array<{ kind: NavalSoundKind; shipClass: string | undefined }> = [];
    const renderStep = (
      sim: Simulation,
      renderer: GameRenderer,
      commands = [] as Parameters<Simulation['step']>[1],
      sink?: (kind: NavalSoundKind, shipClass?: string) => void,
    ) => {
      const prev = sim.snapshot;
      const cur = sim.step(DT, commands);
      renderer.render(prev, cur, 1, DT);
      renderer.drainNavalSounds((kind, _x, _y, _z, _i, shipClass) => sink?.(kind, shipClass));
      return cur;
    };

    renderStep(sandboxSim, sandboxRenderer);
    renderStep(
      sandboxSim,
      sandboxRenderer,
      [
        { type: 'debugArtillery', shipId: 'tribal-1', action: 'fire', mountId: 'A' },
        { type: 'debugArtillery', shipId: 'destroyer-1', action: 'fire', mountId: 'A' },
      ],
      (kind, shipClass) => sandboxCues.push({ kind, shipClass }),
    );
    expect(sandboxRenderer.artilleryEffects.activeFlashes).toBe(2);
    expect(sandboxRenderer.artilleryEffects.activeLights).toBe(2);
    expect(sandboxCues.some((c) => c.shipClass === 'tribalClassDestroyer')).toBe(true);
    expect(sandboxCues.some((c) => c.shipClass === 'gClassDestroyer')).toBe(true);

    // Switch live from night to day and fire Tribal X-mount (4-inch HA/LA) + G-class B-mount.
    sandboxRenderer.setLighting('day');
    renderStep(sandboxSim, sandboxRenderer, [
      { type: 'debugArtillery', shipId: 'tribal-1', action: 'fire', mountId: 'X' },
      { type: 'debugArtillery', shipId: 'destroyer-1', action: 'fire', mountId: 'B' },
    ]);
    expect(sandboxRenderer.artilleryEffects.activeFlashes).toBeGreaterThanOrEqual(2);
    expect(sandboxRenderer.artilleryEffects.activeParticles).toBeGreaterThanOrEqual(0);
    sandboxRenderer.dispose();

    // 2. Happy Times mission: dual escorts (HMS Griffin + HMS Cossack), surfaced vs submerged & Free Roam.
    const happyScenario = createMissionScenario(MISSIONS[0]!);
    const happySim = new Simulation(
      happyScenario.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      happyScenario.initialShips,
      {
        groups: happyScenario.initialGroups,
        encounters: happyScenario.encounters,
        perception: { enabled: false },
      },
    );
    const happyRenderer = new GameRenderer(engine, {
      fixedDtS: DT,
      attachCameraControls: false,
      quality: 'medium',
      lighting: 'sunset',
    });
    const escorts = happySim.snapshot.ships.filter((s) => s.role === 'destroyer');
    expect(escorts.length).toBeGreaterThanOrEqual(2);

    renderStep(happySim, happyRenderer);
    const happyCues: NavalSoundKind[] = [];
    // Fire both Happy Times escorts simultaneously (within range off their beam).
    const firedSnap = renderStep(
      happySim,
      happyRenderer,
      escorts.slice(0, 2).map((s) => ({
        type: 'debugArtillery' as const,
        shipId: s.id,
        action: 'fire' as const,
        targetM: { x: s.positionM.x + 800, z: s.positionM.z },
      })),
      (kind) => happyCues.push(kind),
    );
    expect(happyCues).toContain('gunFire');
    expect(happyRenderer.artilleryEffects.activeFlashes).toBeGreaterThan(0);

    // Surfaced -> Submerged acoustic perception & Free Roam coherence check.
    const surfacedListener = resolveCrewCoherentListener({
      station: 'bridge',
      isFreeRoam: false,
      cameraPose: happyRenderer.listenerPose,
      cameraWaterBlend: 0,
      submarine: {
        x: firedSnap.submarine.positionM.x,
        z: firedSnap.submarine.positionM.z,
        depthM: firedSnap.submarine.depthM,
        headingDeg: firedSnap.submarine.headingDeg,
        surfacedDraughtM: DEFAULT_SUBMARINE_CONFIG.dive.surfacedDraughtM,
        immersion: clamp(
          reserveImmersion(firedSnap.submarine.depthM, DEFAULT_SUBMARINE_CONFIG.dive),
          0,
          1,
        ),
      },
    });
    const surfacedPerception = computeArtilleryPerception(
      surfacedListener.perspective,
      surfacedListener.periscope,
      surfacedListener.waterBlend,
    );
    expect(surfacedPerception.regime).toBe('surface');

    // Dive submarine & switch to Free Roam above water: crew acoustic regime MUST stay submerged!
    let deepSnap = firedSnap;
    for (let i = 0; i < 30 * 50; i++) {
      deepSnap = happySim.step(
        DT,
        i === 0
          ? [
              { type: 'setDepth', depthM: 35, emergency: true },
              { type: 'setSpeed', speedMps: 4 },
            ]
          : [],
      );
    }
    expect(deepSnap.submarine.depthM).toBeGreaterThan(18);
    happyRenderer.setCameraMode('freeRoam');
    happyRenderer.setLighting('night');
    happyRenderer.render(deepSnap, deepSnap, 1, DT);

    const freeRoamWhileSub = resolveCrewCoherentListener({
      station: 'external',
      isFreeRoam: true,
      cameraPose: { x: 0, y: 25, z: 0, forwardX: 0, forwardY: 0, forwardZ: 1 },
      cameraWaterBlend: 0,
      submarine: {
        x: deepSnap.submarine.positionM.x,
        z: deepSnap.submarine.positionM.z,
        depthM: deepSnap.submarine.depthM,
        headingDeg: deepSnap.submarine.headingDeg,
        surfacedDraughtM: DEFAULT_SUBMARINE_CONFIG.dive.surfacedDraughtM,
        immersion: clamp(
          reserveImmersion(deepSnap.submarine.depthM, DEFAULT_SUBMARINE_CONFIG.dive),
          0,
          1,
        ),
      },
    });
    const submergedPerception = computeArtilleryPerception(
      freeRoamWhileSub.perspective,
      freeRoamWhileSub.periscope,
      freeRoamWhileSub.waterBlend,
    );
    expect(submergedPerception.regime).toBe('submerged');
    expect(submergedPerception.busCutoffHz).toBeLessThan(surfacedPerception.busCutoffHz * 0.1);
    happyRenderer.dispose();
  });
});
