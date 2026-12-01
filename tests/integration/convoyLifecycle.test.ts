// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { createConvoySandboxScenario } from '../../src/gameplay/convoySandboxScenario.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { getLightingConfig } from '../../src/rendering/lighting.ts';
import { NavalEffects } from '../../src/rendering/naval/navalEffects.ts';
import { Ocean } from '../../src/rendering/ocean.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import { DestroyerShip } from '../../src/rendering/ships/destroyerShip.ts';
import { NavalFleetRenderer } from '../../src/rendering/ships/fleetRenderer.ts';
import { MerchantShip } from '../../src/rendering/ships/merchantShip.ts';
import { PerceptionDebugVisualizer } from '../../src/rendering/ships/perceptionDebugViz.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

describe('Convoy & escort rendering, wreck pruning, and dev sandbox integration', () => {
  const engines: NullEngine[] = [];

  afterEach(() => {
    while (engines.length > 0) engines.pop()?.dispose();
  });

  it('renders 3 merchants and 2 G-class destroyers with independent views and disposes pruned wrecks cleanly', () => {
    const engine = new NullEngine();
    engines.push(engine);
    const scene = new Scene(engine);
    const profile = getQualityProfile('medium');
    const lighting = getLightingConfig('overcast');
    const ocean = new Ocean(scene, profile, lighting);
    const naval = new NavalEffects(scene, ocean, profile, lighting);
    const fleet = new NavalFleetRenderer(scene, profile, lighting, true, naval, ocean);
    const percViz = new PerceptionDebugVisualizer(scene, true);

    const baseMeshes = scene.meshes.length;
    const baseMaterials = scene.materials.length;

    const scenario = createConvoySandboxScenario({ perceptionEnabled: true });
    const sim = new Simulation(
      scenario.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      scenario.initialShips,
      {
        groups: scenario.initialGroups,
        perception: scenario.perception,
        wreckRetentionS: 8,
      },
    );

    const cam = new Vector3(0, 25, 0);
    fleet.update(sim.snapshot.ships, 0, 1 / 30, undefined, 1, cam);
    percViz.update(sim.snapshot.ships);

    expect(fleet.count).toBe(5);
    expect(fleet.viewOf('merchant-1')).toBeInstanceOf(MerchantShip);
    expect(fleet.viewOf('merchant-2')).toBeInstanceOf(MerchantShip);
    expect(fleet.viewOf('merchant-3')).toBeInstanceOf(MerchantShip);
    expect(fleet.viewOf('destroyer-1')).toBeInstanceOf(DestroyerShip);
    expect(fleet.viewOf('destroyer-2')).toBeInstanceOf(DestroyerShip);

    const meshesWith5Ships = scene.meshes.length;
    expect(meshesWith5Ships).toBeGreaterThan(baseMeshes);

    // Destroy one merchant and advance past wreckRetentionS so it is pruned from ships -> wrecks.
    sim.step(0.2, [{ type: 'debugSetVessel', shipId: 'merchant-2', aiState: 'DESTROYED' }]);
    for (let i = 0; i < 45; i++) {
      const prev = sim.snapshot;
      sim.step(0.2);
      fleet.update(sim.snapshot.ships, sim.snapshot.timeS, 0.2, prev.ships, 1, cam);
      percViz.update(sim.snapshot.ships);
      naval.update(sim.snapshot.timeS, 0.2, cam);
    }

    expect(sim.snapshot.ships).toHaveLength(4);
    expect(sim.snapshot.wrecks).toHaveLength(1);
    expect(sim.snapshot.wrecks![0]?.id).toBe('merchant-2');
    expect(fleet.count).toBe(4);
    expect(fleet.viewOf('merchant-2')).toBeNull();
    expect(scene.meshes.length).toBeLessThan(meshesWith5Ships);

    // Dispose all rendering layers: zero leaked meshes or materials.
    percViz.dispose();
    fleet.dispose();
    naval.dispose();
    expect(scene.meshes.length).toBeLessThanOrEqual(baseMeshes);
    expect(scene.materials.length).toBeLessThanOrEqual(baseMaterials);
    scene.dispose();
  });

  it('mounts convoy sandbox UI with vessel selector and group overlay, and hides it in standard patrol', async () => {
    const engine = new NullEngine();
    engines.push(engine);
    const uiRoot = document.createElement('div');
    document.body.append(uiRoot);
    const scheduler = new FakeScheduler();

    const app = new GameApp({
      engine,
      uiRoot,
      scheduler,
      scenario: createConvoySandboxScenario(),
      attachCameraControls: false,
      destroyerSandbox: true,
      onFatalError: (error) => {
        throw error;
      },
    });

    await vi.waitFor(() => {
      expect(uiRoot.querySelector('[data-testid="destroyer-sandbox-panel"]')).not.toBeNull();
    });

    scheduler.frames(8, 33);

    const overlay = uiRoot.querySelector('[data-testid="destroyer-debug-overlay"]');
    expect(overlay?.textContent).toContain('GROUP · Convoy HX-14');
    expect(overlay?.textContent).toContain('3M + 2DD');

    const vesselSelect = uiRoot.querySelector(
      '[data-testid="sandbox-vessel-select"]',
    ) as HTMLSelectElement | null;
    expect(vesselSelect).not.toBeNull();
    expect(vesselSelect!.options.length).toBe(5);

    // Switch inspected vessel to a merchant ship and verify overlay updates.
    vesselSelect!.value = 'merchant-1';
    vesselSelect!.dispatchEvent(new Event('change'));
    scheduler.frames(8, 33);
    expect(overlay?.textContent).toContain('SS Northwood');

    app.dispose();
    expect(uiRoot.querySelector('[data-testid="destroyer-sandbox-panel"]')).toBeNull();
    uiRoot.remove();

    // Standard patrol never exposes convoy/destroyer sandbox UI.
    const stdRoot = document.createElement('div');
    document.body.append(stdRoot);
    const stdApp = new GameApp({
      engine: new NullEngine(),
      uiRoot: stdRoot,
      scheduler: new FakeScheduler(),
      scenario: TRAINING_SCENARIO,
      attachCameraControls: false,
      onFatalError: (error) => {
        throw error;
      },
    });
    expect(stdRoot.querySelector('[data-testid="destroyer-sandbox-panel"]')).toBeNull();
    expect(stdRoot.querySelector('[data-testid="destroyer-debug-overlay"]')).toBeNull();
    stdApp.dispose();
    stdRoot.remove();
  });
});
