// @vitest-environment happy-dom

import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { afterEach, describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { GameRenderer, type ImpactTestKind } from '../../src/rendering/gameRenderer.ts';
import type { NavalSoundKind } from '../../src/rendering/naval/navalEffects.ts';
import { DEFAULT_FIXED_DT_S, DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { ImpactTestPanel } from '../../src/ui/impactTestPanel.ts';

describe('naval impact audiovisual overhaul integration', () => {
  const engines: NullEngine[] = [];
  afterEach(() => {
    while (engines.length > 0) engines.pop()?.dispose();
    document.body.innerHTML = '';
  });

  it('runs all 6 impact test archetypes, keeps scars attached while navigating/diving, isolates visual shudder from navigation pose, and disposes cleanly', () => {
    const engine = new NullEngine();
    engines.push(engine);
    const renderer = new GameRenderer(engine, {
      fixedDtS: DEFAULT_FIXED_DT_S,
      attachCameraControls: false,
      quality: 'medium',
      lighting: 'overcast',
    });
    const sim = new Simulation(
      TRAINING_SCENARIO.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      TRAINING_SCENARIO.initialShips,
      { perception: { enabled: false } },
    );

    let prev = sim.snapshot;
    let curr = sim.step(DEFAULT_FIXED_DT_S);
    renderer.render(prev, curr, 1, DEFAULT_FIXED_DT_S);

    const sounds: NavalSoundKind[] = [];
    const renderFrames = (count: number, commands: Parameters<Simulation['step']>[1] = []) => {
      for (let i = 0; i < count; i++) {
        prev = curr;
        curr = sim.step(DEFAULT_FIXED_DT_S, i === 0 ? commands : []);
        renderer.render(prev, curr, 1, DEFAULT_FIXED_DT_S);
        renderer.drainNavalSounds((k) => sounds.push(k));
      }
    };

    // Trigger direct light/heavy/deck hull hits -> sparks, 3D fragments, persistent attached scars & audio cues.
    renderer.triggerImpactTest('lightHull');
    renderer.triggerImpactTest('heavyHull');
    renderer.triggerImpactTest('deck');
    renderFrames(3);

    const afterDirect = renderer.impactDiagnostics;
    expect(afterDirect.surfaceImpacts).toBe(3);
    expect(afterDirect.metalFragments).toBeGreaterThan(0);
    expect(afterDirect.submarineScars).toBe(3);
    expect(sounds).toContain('impactHullLight');
    expect(sounds).toContain('impactHullHeavy');
    expect(sounds).toContain('impactDeck');

    // Verify persistent scars are parented under the submarine visualRoot (never orphaned in world space).
    const visualRoot = renderer.scene.transformNodes.find((n) => n.name === 'uboatVisualRoot');
    const subRoot = renderer.scene.getMeshByName('submarine');
    expect(visualRoot).toBeDefined();
    expect(subRoot).toBeDefined();
    const scarAnchor = renderer.scene.transformNodes.find((n) => n.name === 'subDamageAnchor_0');
    expect(scarAnchor?.parent).toBe(visualRoot);
    expect(visualRoot?.parent).toBe(subRoot);

    // Visual hull shudder moves visualRoot while submarine root mesh tracks exact simulation navigation.
    expect(
      Math.abs(visualRoot!.position.x) +
        Math.abs(visualRoot!.position.y) +
        Math.abs(visualRoot!.rotation.z),
    ).toBeGreaterThan(0);
    expect(subRoot!.position.x).toBeCloseTo(curr.submarine.positionM.x, 2);
    expect(subRoot!.position.z).toBeCloseTo(curr.submarine.positionM.z, 2);

    // Record pool counts after lazy scar pool creation; subsequent hits must never grow pools.
    const meshesPooled = renderer.scene.meshes.length;
    const systemsPooled = renderer.scene.particleSystems.length;
    const lightsPooled = renderer.scene.lights.length;

    // Trigger water column, near-miss and underwater explosion tests.
    renderer.triggerImpactTest('water');
    renderer.triggerImpactTest('nearMiss');
    renderer.triggerImpactTest('underwater');
    renderFrames(4);

    const afterWaterAndUw = renderer.impactDiagnostics;
    expect(afterWaterAndUw.waterColumns).toBe(2);
    expect(afterWaterAndUw.underwaterExplosions).toBe(1);
    expect(sounds).toContain('impactWater');
    expect(sounds).toContain('impactNearMiss');
    expect(sounds).toContain('impactUnderwater');

    // Navigate & dive: scars remain attached and pool counts stay strictly bounded.
    renderFrames(20, [
      { type: 'setSpeed', speedMps: 6 },
      { type: 'setDepth', depthM: 24 },
    ]);
    expect(renderer.impactDiagnostics.submarineScars).toBe(3);
    expect(renderer.scene.meshes.length).toBe(meshesPooled);
    expect(renderer.scene.particleSystems.length).toBe(systemsPooled);
    expect(renderer.scene.lights.length).toBe(lightsPooled);

    // Clear resets preview scars and active impact slots cleanly.
    renderer.clearImpactTests();
    renderFrames(2);
    expect(renderer.impactDiagnostics.surfaceImpacts).toBe(0);
    expect(renderer.impactDiagnostics.waterColumns).toBe(0);
    expect(renderer.impactDiagnostics.underwaterExplosions).toBe(0);
    expect(renderer.impactDiagnostics.submarineScars).toBe(0);

    renderer.dispose();
  });

  it('mounts the dev ImpactTestPanel, fires every scenario button immediately, and disposes cleanly', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const triggered: ImpactTestKind[] = [];
    let cleared = 0;
    let quality = 'medium' as 'low' | 'medium' | 'high';

    const panel = new ImpactTestPanel(container, {
      trigger: (k) => triggered.push(k),
      clear: () => cleared++,
      inspect: () => {},
      quality: () => quality,
      setQuality: (q) => {
        quality = q;
      },
      perspective: () => 'aboveWater',
      diagnostics: () => ({
        surfaceImpacts: 1,
        waterColumns: 1,
        underwaterExplosions: 1,
        metalFragments: 12,
        submarineScars: 2,
        textureCategories: [],
      }),
      audioStatus: () => [],
    });

    const kinds: readonly ImpactTestKind[] = [
      'lightHull',
      'heavyHull',
      'deck',
      'water',
      'nearMiss',
      'underwater',
    ];
    for (const k of kinds) {
      const btn = panel.element.querySelector<HTMLButtonElement>(`[data-impact="${k}"]`);
      expect(btn).not.toBeNull();
      btn!.click();
    }
    expect(triggered).toEqual(kinds);

    panel.element.querySelector<HTMLButtonElement>('[data-impact-clear]')!.click();
    expect(cleared).toBe(1);

    panel.dispose();
    expect(container.querySelector('[data-testid="impact-test-panel"]')).toBeNull();
  });
});
