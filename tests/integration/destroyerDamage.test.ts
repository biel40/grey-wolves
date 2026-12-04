// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Particle } from '@babylonjs/core/Particles/particle';
import type { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { GameLoop } from '../../src/core/gameLoop.ts';
import { createDestroyerSandboxScenario } from '../../src/gameplay/destroyerSandboxScenario.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { getLightingConfig } from '../../src/rendering/lighting.ts';
import { NavalEffects } from '../../src/rendering/naval/navalEffects.ts';
import { Ocean } from '../../src/rendering/ocean.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import {
  DESTROYER_FUNNELS,
  destroyerFunnelMouth,
} from '../../src/rendering/ships/destroyerGeometry.ts';
import type { DestroyerShip } from '../../src/rendering/ships/destroyerShip.ts';
import { NavalFleetRenderer } from '../../src/rendering/ships/fleetRenderer.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { createGClassDestroyer } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { NavalShipState } from '../../src/simulation/types.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

const DT = 1 / 30;

describe('destroyer funnel smoke, structural damage visuals and break-in-two', () => {
  const engines: NullEngine[] = [];
  afterEach(() => {
    while (engines.length > 0) engines.pop()?.dispose();
  });

  function setup(speedMps = 12) {
    const engine = new NullEngine();
    engines.push(engine);
    const scene = new Scene(engine);
    const profile = getQualityProfile('high');
    const lighting = getLightingConfig('overcast');
    const ocean = new Ocean(scene, profile, lighting);
    const naval = new NavalEffects(scene, ocean, profile, lighting);
    const fleet = new NavalFleetRenderer(scene, profile, lighting, true, naval, ocean);
    const dd = createGClassDestroyer({
      id: 'dd',
      positionM: { x: 60, z: 40 },
      headingDeg: 70,
      speedMps,
      founderS: 25,
      waypoints: [{ x: 2000, z: 800, speedMps }],
    });
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [dd], {
      bathymetry: { preset: 'shallow', worldSeed: 1, overrideDepthM: 120, reliefScale: 0 },
      wreckRetentionS: 2,
    });
    const cam = new Vector3(60, 20, -40);
    const frame = () => {
      const prev = sim.snapshot;
      sim.step(DT);
      fleet.update(sim.snapshot.ships, sim.snapshot.timeS, DT, prev.ships, 0.5, cam);
      naval.update(sim.snapshot.timeS, DT, cam);
    };
    const funnelSystem = () =>
      scene.particleSystems.find((p) => p.name === 'navalFunnelSmoke') as ParticleSystem;
    return { scene, naval, fleet, sim, cam, frame, funnelSystem };
  }

  it('rebuilds the breached plating at each LOD and carries it onto the separated stern', () => {
    const { scene, sim, frame } = setup(0);
    frame();
    const baseline = scene.meshes.length;
    const originalHull = scene.getMeshByName('destroyerShip_lod0_hull')!;
    const intactPositionCount = originalHull.getTotalVertices();
    sim.step(DT, [
      { type: 'debugDamageVessel', shipId: 'dd', localX: 3.5, localZ: -42, depthM: 1.5 },
    ]);
    frame();
    expect(originalHull.getTotalVertices()).not.toBe(intactPositionCount);
    for (let lod = 0; lod < 3; lod++) {
      expect(
        scene.getMeshByName(`destroyerShip_lod${lod}_damage`)?.getTotalIndices(),
      ).toBeGreaterThan(0);
    }

    sim.step(DT, [{ type: 'debugStructureVessel', shipId: 'dd', action: 'collapse', index: 0 }]);
    frame();
    const torn = scene.getMeshByName('dd_split0_0_damage')!;
    expect(torn.isEnabled()).toBe(true);
    expect(torn.parent?.parent).toBe(scene.getTransformNodeByName('destroyerShip_bodyAft'));
    expect(scene.getMeshByName('dd_split0_1_damage')).toBeNull();
    expect(originalHull.isEnabled()).toBe(false);

    sim.step(DT, [{ type: 'debugSetVessel', shipId: 'dd', integrity: 1 }]);
    frame();
    expect(scene.meshes.length).toBe(baseline);
    expect(originalHull.getTotalVertices()).toBe(intactPositionCount);
  });

  it('emits funnel smoke from the funnel mouths in world space while steaming', () => {
    const { fleet, frame, funnelSystem } = setup();
    let emitted = 0;
    for (let i = 0; i < 30; i++) {
      frame();
      emitted += funnelSystem().manualEmitCount;
    }
    expect(emitted).toBeGreaterThan(0);

    // Spawn queued puffs through the system's own position function: every one must start
    // just above one of the two open funnel mouths of the ship's current pose.
    const view = fleet.viewOf('dd') as DestroyerShip;
    const mouthsNow = () =>
      DESTROYER_FUNNELS.map((f) => {
        const m = destroyerFunnelMouth(f);
        return Vector3.TransformCoordinates(
          new Vector3(m[0], m[1], m[2]),
          view.root.getWorldMatrix(),
        );
      });
    const system = funnelSystem();
    let count = 0;
    for (let i = 0; i < 60 && count === 0; i++) {
      frame();
      count = system.manualEmitCount;
    }
    expect(count).toBeGreaterThan(0);
    const mouths = mouthsNow();
    const out = new Vector3();
    for (let k = 0; k < count; k++) {
      const p = new Particle(system);
      system.startPositionFunction!(Matrix.Identity(), out, p, false);
      const d = Math.min(...mouths.map((m) => Math.hypot(out.x - m.x, out.z - m.z)));
      expect(d).toBeLessThan(1.2);
      const nearest = mouths.reduce((a, b) =>
        Math.hypot(out.x - a.x, out.z - a.z) < Math.hypot(out.x - b.x, out.z - b.z) ? a : b,
      );
      expect(out.y - nearest.y).toBeGreaterThan(0);
      expect(out.y - nearest.y).toBeLessThan(1);
      // Rising smoke, not dragged along with the hull at ship speed.
      expect(p.direction.y).toBeGreaterThan(0.5);
    }
  });

  it('breaks the rendered hull into two halves with fracture faces and resets on respawn', () => {
    const { scene, fleet, sim, frame } = setup(6);
    frame();
    const baseMeshes = scene.meshes.length;
    sim.step(DT, [{ type: 'debugStructureVessel', shipId: 'dd', action: 'collapse', index: 1 }]);
    for (let i = 0; i < 90; i++) frame();

    const view = fleet.viewOf('dd') as DestroyerShip;
    const split = scene.meshes.filter((m) => m.name.includes('_split'));
    expect(split.length).toBeGreaterThan(0);
    expect(split.some((m) => m.name.includes('fractureInterior'))).toBe(true);
    expect(split.some((m) => m.name.includes('fracturePlating'))).toBe(true);
    // Fittings forward of the break ride on the fore body; the stern ones stay aft.
    const fore = scene.getTransformNodeByName('destroyerShip_bodyFore')!;
    const aft = scene.getTransformNodeByName('destroyerShip_bodyAft')!;
    expect(fore.isEnabled()).toBe(true);
    expect(scene.getTransformNodeByName('destroyerShip_gunA')!.parent).toBe(fore);
    expect(scene.getTransformNodeByName('destroyerShip_gunY')!.parent).toBe(aft);
    // The halves already move independently.
    expect(fore.rotation.x).not.toBeCloseTo(aft.rotation.x, 3);
    expect(view.root.isEnabled()).toBe(true);

    // Respawn in place: the whole hull returns and no split mesh leaks.
    sim.step(DT, [
      {
        type: 'debugRespawnVessel',
        ship: createGClassDestroyer({ id: 'dd', positionM: { x: 60, z: 40 }, headingDeg: 70 }),
      },
    ]);
    for (let i = 0; i < 3; i++) frame();
    expect(scene.meshes.filter((m) => m.name.includes('_split'))).toHaveLength(0);
    expect(scene.meshes.length).toBe(baseMeshes);
  });

  it('keeps both halves visible underwater through descent and releases resources after three sinkings', () => {
    const { scene, fleet, sim, cam, frame, funnelSystem } = setup(0);
    const dd = sim.snapshot.ships[0]!;
    const counts = () => ({
      meshes: scene.meshes.length,
      materials: scene.materials.length,
      nodes: scene.transformNodes.length,
      particles: scene.particleSystems.length,
    });
    const hit = { type: 'debugDamageVessel', shipId: dd.id, localX: 5, localZ: -49 } as const;
    let retiredCounts: ReturnType<typeof counts> | undefined;
    for (let cycle = 0; cycle < 3; cycle++) {
      cam.y = 20;
      sim.step(DT, [{ type: 'debugRespawnVessel', ship: dd }]);
      frame();
      sim.step(DT, [hit]);
      for (let i = 0; i < 300; i++) frame();
      expect(sim.snapshot.ships[0]?.hullMotion?.aft.pitchRad).toBeLessThan(0);
      sim.step(DT, [hit]);
      expect(sim.snapshot.ships[0]?.structure?.brokenJoint).toBe(0);
      for (let i = 0; i < 30 * 90 && sim.snapshot.ships[0]?.damageState !== 'sunk'; i++) frame();

      const positionAtSubmersion = sim.snapshot.ships[0]?.hullMotion;
      expect(positionAtSubmersion?.allSubmerged).toBe(true);
      expect(positionAtSubmersion?.allResting).toBe(false);
      cam.y = -35;
      frame();
      expect(fleet.viewOf(dd.id)?.root.isEnabled()).toBe(true);
      expect(scene.getTransformNodeByName('destroyerShip_bodyFore')?.isEnabled()).toBe(true);
      expect(funnelSystem().manualEmitCount).toBe(0);

      for (let i = 0; i < 30 * 90 && !sim.snapshot.ships[0]?.hullMotion?.allResting; i++) frame();
      const grounded = sim.snapshot.ships[0]?.hullMotion;
      expect(grounded?.aft.resting && grounded.fore?.resting).toBe(true);
      expect(grounded?.aft.sinkM).toBeGreaterThan(positionAtSubmersion!.aft.sinkM);
      expect(grounded?.fore?.sinkM).not.toBeCloseTo(grounded!.aft.sinkM);
      expect(fleet.viewOf(dd.id)?.root.isEnabled()).toBe(true);

      for (let i = 0; i < 90; i++) frame();
      expect(sim.snapshot.ships).toHaveLength(0);
      expect(sim.snapshot.wrecks).toHaveLength(cycle + 1);
      expect(fleet.viewOf(dd.id)).toBeNull();
      expect(scene.meshes.filter((m) => m.name.includes('_split'))).toHaveLength(0);
      retiredCounts ??= counts();
      expect(counts()).toEqual(retiredCounts);
    }
  }, 30_000);

  it('produces identical sinking snapshots on 15, 60 and 144 FPS frame schedules', () => {
    const run = (fps: number) => {
      const dd = createGClassDestroyer({ positionM: { x: 60, z: 40 } });
      const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [
        dd,
      ]);
      const scheduler = new FakeScheduler();
      const sample: NavalShipState['hullMotion'][] = [];
      const loop = new GameLoop(
        {
          tick: (dt) => {
            const hit = sim.snapshot.tick === 0 || sim.snapshot.tick === 150;
            sim.step(
              dt,
              hit ? [{ type: 'debugDamageVessel', shipId: dd.id, localX: 5, localZ: -49 }] : [],
            );
            if (sim.snapshot.tick % 300 === 0) sample.push(sim.snapshot.ships[0]?.hullMotion);
          },
          frame: () => undefined,
        },
        scheduler,
      );
      loop.start();
      scheduler.frames(fps * 61, 1000 / fps);
      loop.stop();
      expect(loop.droppedSteps).toBe(0);
      expect(sample).toHaveLength(6);
      return sample;
    };
    const expected = run(60);
    expect(expected[0]?.fore).toBeTruthy();
    expect(run(15)).toEqual(expected);
    expect(run(144)).toEqual(expected);
  });

  it('drives sections from the dev sandbox: targeted torpedo, collapse, emitter markers, reset', async () => {
    const engine = new NullEngine();
    engines.push(engine);
    const uiRoot = document.createElement('div');
    document.body.append(uiRoot);
    const scheduler = new FakeScheduler();
    const app = new GameApp({
      engine,
      uiRoot,
      scheduler,
      scenario: createDestroyerSandboxScenario({ perceptionEnabled: false }),
      attachCameraControls: false,
      destroyerSandbox: true,
      mainMenu: false,
      onFatalError: (err) => {
        throw err;
      },
    });
    const overlay = await vi.waitFor(() => {
      const el = uiRoot.querySelector('[data-testid="destroyer-debug-overlay"]');
      expect(el).not.toBeNull();
      return el!;
    });
    scheduler.frames(3, 50);
    const q = <T extends Element>(id: string) => uiRoot.querySelector<T>(`[data-testid="${id}"]`)!;
    const section = q<HTMLSelectElement>('structure-section');
    expect(section.options.length).toBe(6);
    expect(overlay.textContent).toContain('Structure buoy 100%');
    expect(overlay.textContent).toMatch(/stern +int 100 flood +0 buoy 100%/);

    // Torpedo into the boiler rooms: flooding, fires and lost steam in the readout.
    section.value = '3';
    q<HTMLButtonElement>('structure-torpedo').click();
    scheduler.frames(6, 50);
    const ship = () => app.session!.snapshot.ships[0]!;
    expect(ship().structure?.lastHitSection).toBe(3);
    expect(overlay.textContent).toMatch(/boilerRooms +int +[0-9]+ flood +[0-9]+↑? buoy +-?[0-9]+%/);
    expect(overlay.textContent).toContain('boilerRooms12:X');
    q<HTMLButtonElement>('structure-view-surface').click();
    scheduler.frames(3, 50);
    expect(app.session?.cameraMode).toBe('freeRoam');
    expect(app.session!.scene.activeCamera!.position.y).toBeGreaterThan(0);
    q<HTMLButtonElement>('structure-view-underwater').click();
    scheduler.frames(3, 50);
    expect(app.session!.scene.activeCamera!.position.y).toBeLessThan(0);

    // Funnel emitter markers appear on demand.
    const markers = q<HTMLInputElement>('structure-funnel-markers');
    markers.checked = true;
    markers.dispatchEvent(new Event('change'));
    const scene = app.session!.scene;
    expect(
      scene.meshes.filter((m) => m.name.includes('funnelMarker') && m.isEnabled()).length,
    ).toBe(2);

    // Collapse the girder forward of the engine room: the hull breaks in the readout and view.
    section.value = '2';
    q<HTMLButtonElement>('structure-collapse').click();
    scheduler.frames(6, 50);
    expect(ship().structure?.brokenJoint).toBe(2);
    expect(overlay.textContent).toContain('girder BROKEN');
    expect(scene.meshes.some((m) => m.name.includes('_split'))).toBe(true);

    // Reset the destroyer in place.
    q<HTMLButtonElement>('structure-reset').click();
    scheduler.frames(6, 50);
    expect(ship().structure?.brokenJoint).toBe(-1);
    expect(overlay.textContent).not.toContain('girder BROKEN');
    expect(scene.meshes.some((m) => m.name.includes('_split'))).toBe(false);

    app.dispose();
    uiRoot.remove();
  });
});
