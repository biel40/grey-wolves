// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { createDestroyerSandboxScenario } from '../../src/gameplay/destroyerSandboxScenario.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { getLightingConfig } from '../../src/rendering/lighting.ts';
import { NavalEffects } from '../../src/rendering/naval/navalEffects.ts';
import { Ocean } from '../../src/rendering/ocean.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import { DestroyerShip } from '../../src/rendering/ships/destroyerShip.ts';
import { NavalFleetRenderer } from '../../src/rendering/ships/fleetRenderer.ts';
import { PerceptionDebugVisualizer } from '../../src/rendering/ships/perceptionDebugViz.ts';
import { createPerceptionScenario } from '../../src/gameplay/perceptionScenarios.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { createGClassDestroyer, createMerchantShip } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

describe('G-class destroyer rendering, LOD switching, sinking & leak-free disposal', () => {
  const engines: NullEngine[] = [];

  afterEach(() => {
    while (engines.length > 0) engines.pop()?.dispose();
  });

  function setupScene() {
    const engine = new NullEngine();
    engines.push(engine);
    const scene = new Scene(engine);
    const profile = getQualityProfile('medium');
    const lighting = getLightingConfig('overcast');
    const ocean = new Ocean(scene, profile, lighting);
    const naval = new NavalEffects(scene, ocean, profile, lighting);
    const fleet = new NavalFleetRenderer(scene, profile, lighting, true, naval, ocean);
    return { engine, scene, ocean, naval, fleet };
  }

  it('spawns destroyer & merchant together, switches LODs with camera distance, and animates wake/sinking', () => {
    const { scene, naval, fleet } = setupScene();
    const dd = createGClassDestroyer({
      id: 'destroyer-1',
      positionM: { x: 200, z: 0 },
      headingDeg: 0,
      speedMps: 10,
      founderS: 20,
      waypoints: [{ x: 200, z: 600, speedMps: 10 }],
    });
    const merchant = createMerchantShip({ id: 'merchant-1', positionM: { x: -300, z: 0 } });
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [
      dd,
      merchant,
    ]);

    const nearCam = new Vector3(200, 10, 80);
    const midCam = new Vector3(200, 20, 320);
    const farCam = new Vector3(200, 30, 820);

    fleet.update(sim.snapshot.ships, 0, 1 / 30, undefined, 1, nearCam);
    expect(fleet.count).toBe(2);
    const view = fleet.viewOf('destroyer-1');
    expect(view).toBeInstanceOf(DestroyerShip);
    const ddView = view as DestroyerShip;
    expect(ddView.activeLod).toBe(0);

    fleet.update(sim.snapshot.ships, 0.1, 1 / 30, undefined, 1, midCam);
    expect(ddView.activeLod).toBe(1);

    fleet.update(sim.snapshot.ships, 0.2, 1 / 30, undefined, 1, farCam);
    expect(ddView.activeLod).toBe(2);

    // Hit twice -> SINKING -> SUBMERGED in presentation, explosions spawn cleanly.
    const before = sim.snapshot;
    sim.step(1 / 30, [{ type: 'debugDamageVessel', shipId: 'destroyer-1', localX: 5, localZ: 3 }]);
    const impact1 = sim.snapshot.impacts[0]!;
    fleet.notifyImpact(impact1);
    expect(naval.activeExplosions).toBe(1);

    sim.step(1 / 30, [
      { type: 'debugDamageVessel', shipId: 'destroyer-1', localX: -5, localZ: -4 },
    ]);
    fleet.notifyImpact(sim.snapshot.impacts[1]!);
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('SINKING');

    for (let i = 0; i < 30 * 24; i++) {
      const prev = sim.snapshot;
      sim.step(1 / 30);
      fleet.update(sim.snapshot.ships, sim.snapshot.timeS, 1 / 30, prev.ships, 0.5, nearCam);
      naval.update(sim.snapshot.timeS, 1 / 30, nearCam);
    }

    expect(sim.snapshot.ships[0]?.ai?.state).toBe('SINKING');
    // Both bodies must clear the waterline before combat marks the destroyer lost.
    for (let i = 0; i < 30 * 120 && fleet.phaseOf('destroyer-1') !== 'SUBMERGED'; i++) {
      const prev = sim.snapshot;
      sim.step(1 / 30);
      fleet.update(sim.snapshot.ships, sim.snapshot.timeS, 1 / 30, prev.ships, 0.5, nearCam);
      naval.update(sim.snapshot.timeS, 1 / 30, nearCam);
    }
    expect(fleet.phaseOf('destroyer-1')).toBe('SUBMERGED');
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('DESTROYED');
    // Merchant remains intact and unaffected.
    expect(fleet.phaseOf('merchant-1')).toBe('AFLOAT');
    expect(before.ships.length).toBe(2);

    fleet.dispose();
    naval.dispose();
    scene.dispose();
  });

  it('releases all Babylon meshes and materials cleanly on respawn and removal (zero leaks)', () => {
    const { scene, naval, fleet } = setupScene();
    const baseMeshes = scene.meshes.length;
    const baseMaterials = scene.materials.length;

    const dd = createGClassDestroyer({
      id: 'destroyer-1',
      positionM: { x: 150, z: 0 },
      headingDeg: 45,
      speedMps: 8,
    });
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [dd]);
    fleet.update(sim.snapshot.ships, 0, 1 / 30);
    const meshesAfterFirstSpawn = scene.meshes.length;
    const matsAfterFirstSpawn = scene.materials.length;
    expect(meshesAfterFirstSpawn).toBeGreaterThan(baseMeshes);

    // Respawn 3 times in-place: mesh & material count must stay flat (no leaks!).
    for (let r = 0; r < 3; r++) {
      sim.step(1 / 30, [
        {
          type: 'debugRespawnVessel',
          ship: createGClassDestroyer({
            id: 'destroyer-1',
            positionM: { x: 150, z: 0 },
            headingDeg: 45,
          }),
        },
      ]);
      fleet.update(sim.snapshot.ships, (r + 1) * 0.1, 1 / 30);
      expect(scene.meshes.length).toBe(meshesAfterFirstSpawn);
      expect(scene.materials.length).toBe(matsAfterFirstSpawn);
    }

    // Remove vessel: all per-vessel meshes and nav-light/wake materials return to baseline
    // (shared DestroyerMaterialSet stays cached until fleet.dispose()).
    sim.step(1 / 30, [{ type: 'debugRemoveVessel', shipId: 'destroyer-1' }]);
    fleet.update(sim.snapshot.ships, 1, 1 / 30);
    expect(fleet.count).toBe(0);
    expect(scene.meshes.length).toBe(baseMeshes);

    fleet.dispose();
    naval.dispose();
    // Shared materials disposed cleanly too.
    expect(scene.materials.length).toBeLessThanOrEqual(baseMaterials);
    scene.dispose();
  });

  it('mounts dev destroyer sandbox overlay & controls, supports free-roam camera, and omits overlay in standard patrol', async () => {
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

    // Wait deterministically for the dynamic dev panel import to mount.
    const overlay = await vi.waitFor(() => {
      const el = uiRoot.querySelector('[data-testid="destroyer-debug-overlay"]');
      expect(el).not.toBeNull();
      return el;
    });
    scheduler.frame(50);
    scheduler.frame(200);

    const panel = uiRoot.querySelector('[data-testid="destroyer-sandbox-panel"]');
    expect(panel).not.toBeNull();
    expect(overlay?.textContent).toContain('HMS Griffin (H31)');
    expect(overlay?.textContent).toContain('PATROL');
    expect(overlay?.textContent).toContain('Transitions (0 total):');

    // Inject synthetic Visual Sighting via dev panel button -> transitions PATROL -> ENGAGING and logs history.
    const visualBtn = uiRoot.querySelector<HTMLButtonElement>(
      '[data-testid="inject-event-visual"]',
    );
    expect(visualBtn).not.toBeNull();
    visualBtn?.click();
    scheduler.frames(4, 50);
    expect(app.session?.snapshot.ships[0]?.ai?.state).toBe('ENGAGING');
    expect(overlay?.textContent).toContain('FSM State ENGAGING');
    expect(overlay?.textContent).toContain('PATROL -> ENGAGING');

    // Inject synthetic All Clear -> transitions ENGAGING -> RETURNING_TO_PATROL.
    const clearBtn = uiRoot.querySelector<HTMLButtonElement>('[data-testid="inject-event-clear"]');
    clearBtn?.click();
    scheduler.frames(4, 50);
    expect(app.session?.snapshot.ships[0]?.ai?.state).toBe('RETURNING_TO_PATROL');
    expect(overlay?.textContent).toContain('ENGAGING -> RETURNING_TO_PATROL');

    // Toggle perception sensors on & switch difficulty via dev panel controls.
    const sensorCheck = uiRoot.querySelector<HTMLInputElement>(
      '[data-testid="perception-enabled-toggle"]',
    );
    const diffSelect = uiRoot.querySelector<HTMLSelectElement>(
      '[data-testid="perception-difficulty-select"]',
    );
    expect(sensorCheck).not.toBeNull();
    expect(diffSelect).not.toBeNull();
    if (sensorCheck) {
      sensorCheck.checked = true;
      sensorCheck.dispatchEvent(new Event('change'));
    }
    if (diffSelect) {
      diffSelect.value = 'intense';
      diffSelect.dispatchEvent(new Event('change'));
    }
    scheduler.frames(4, 50);
    expect(app.session?.snapshot.perception?.enabled).toBe(true);
    expect(app.session?.snapshot.perception?.difficulty).toBe('intense');
    expect(overlay?.textContent).toContain('intense');

    // Free-roam camera activates cleanly alongside the patrolling destroyer.
    app.session?.selectStation('external');
    expect(app.session?.cameraMode).toBe('freeRoam');

    app.dispose();
    expect(uiRoot.querySelector('[data-testid="destroyer-debug-overlay"]')).toBeNull();
    expect(uiRoot.querySelector('[data-testid="destroyer-sandbox-panel"]')).toBeNull();

    // Standard training patrol must NOT mount any destroyer debug overlay.
    const standardApp = new GameApp({
      engine,
      uiRoot,
      scheduler,
      scenario: TRAINING_SCENARIO,
      attachCameraControls: false,
      destroyerSandbox: false,
      mainMenu: false,
      onFatalError: (err) => {
        throw err;
      },
    });
    await new Promise((r) => setTimeout(r, 25));
    expect(uiRoot.querySelector('[data-testid="destroyer-debug-overlay"]')).toBeNull();
    expect(uiRoot.querySelector('[data-testid="destroyer-sandbox-panel"]')).toBeNull();
    standardApp.dispose();
    uiRoot.remove();
  });

  it('renders and disposes dev 3D perception debug rings with zero mesh leaks', () => {
    const engine = new NullEngine();
    engines.push(engine);
    const scene = new Scene(engine);
    const baseMeshes = scene.meshes.length;

    const scenario = createPerceptionScenario('surfacedApproach', { difficulty: 'standard' });
    const sim = new Simulation(
      scenario.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      scenario.initialShips,
      { perception: scenario.perception },
    );
    const viz = new PerceptionDebugVisualizer(scene, true);

    for (let i = 0; i < 30 * 10; i++) sim.step(1 / 30);
    viz.update(sim.snapshot.ships);
    expect(viz.vesselCount).toBe(1);
    expect(scene.meshes.length).toBeGreaterThan(baseMeshes);

    viz.setVisible(false);
    viz.update(sim.snapshot.ships);
    viz.dispose();
    expect(scene.meshes.length).toBe(baseMeshes);
    scene.dispose();
  });
});
