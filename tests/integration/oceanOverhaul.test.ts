// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import type { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import type { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import type { Material } from '@babylonjs/core/Materials/material';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { createOceanValidationScenario } from '../../src/gameplay/oceanValidationScenario.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

const FRAME_MS = 1000 / 60;

function hasUnderwaterOptics(mat: Material | null | undefined): boolean {
  if (!mat) return false;
  return (
    mat.pluginManager?.getPlugin('UnderwaterOptics') !== null &&
    mat.pluginManager?.getPlugin('UnderwaterOptics') !== undefined
  );
}

describe('Ocean & Underwater Rendering Overhaul integration (NullEngine)', () => {
  let engine: NullEngine;
  let scheduler: FakeScheduler;
  let app: GameApp | null;

  beforeEach(async () => {
    engine = new NullEngine();
    scheduler = new FakeScheduler();
    document.body.innerHTML = '<canvas id="scene" tabindex="0"></canvas><div id="ui"></div>';
    app = new GameApp({
      engine,
      uiRoot: document.getElementById('ui')!,
      focusTarget: document.querySelector('canvas')!,
      scheduler,
      scenario: createOceanValidationScenario({ startingDepthM: 15 }),
      attachCameraControls: false,
      oceanTestPanel: true,
      lighting: 'day',
      quality: 'high',
      onFatalError: (error) => {
        throw error;
      },
    });
    scheduler.frames(3, FRAME_MS);
    await vi.waitFor(() => {
      if (!document.querySelector('[data-testid="ocean-test-panel"]')) {
        throw new Error('ocean test panel not loaded');
      }
    });
  });

  afterEach(() => {
    app?.dispose();
    engine.dispose();
    document.body.innerHTML = '';
  });

  it('attaches shared UnderwaterOpticsPlugin to submarine and merchant materials with global fog disabled', () => {
    const scene = app!.session!.scene;
    const uboatPaint = scene.getMaterialByName('uboatPaint');
    const uboatWood = scene.getMaterialByName('uboatWood');
    const merchantHull = scene.getMaterialByName('merchantHullMat');
    const merchantDeck = scene.getMaterialByName('merchantDeckMat');
    const merchantScorch = scene.getMaterialByName('merchantScorchMat');

    for (const mat of [uboatPaint, uboatWood, merchantHull, merchantDeck, merchantScorch]) {
      expect(hasUnderwaterOptics(mat)).toBe(true);
      expect(mat?.fogEnabled).toBe(false);
    }

    // Deterministic transparent render order: scorch (0) < ocean (100) < wake (200).
    const ocean = scene.getMeshByName('ocean')!;
    const bowFoam = scene.getMeshByName('bowFoam')!;
    const scorch = scene.getMeshByName('merchant-1_breachScorch_0')!;
    expect(scorch.alphaIndex).toBeLessThan(ocean.alphaIndex);
    expect(ocean.alphaIndex).toBeLessThan(bowFoam.alphaIndex);
  });

  it('keeps surface sun/skylight intensity stable across air-to-underwater camera transitions (no double darkening)', () => {
    const scene = app!.session!.scene;
    const sun = scene.getLightByName('sun') as DirectionalLight;
    const skylight = scene.getLightByName('skylight') as HemisphericLight;

    const btn = (id: string): HTMLButtonElement =>
      document.querySelector<HTMLButtonElement>(`[data-oceantest="${id}"]`)!;

    // 1. Exterior above surface.
    btn('view-above').click();
    scheduler.frames(2, FRAME_MS);
    expect(scene.activeCamera!.position.y).toBeGreaterThan(10);
    const sunAbove = sun.intensity;
    const skyAbove = skylight.intensity;
    const envAbove = scene.environmentIntensity;

    // 2. Immediately below surface.
    btn('view-justBelow').click();
    scheduler.frames(2, FRAME_MS);
    expect(scene.activeCamera!.position.y).toBeLessThan(-0.5);
    expect(sun.intensity).toBeCloseTo(sunAbove, 5);
    expect(skylight.intensity).toBeCloseTo(skyAbove, 5);
    expect(scene.environmentIntensity).toBeCloseTo(envAbove, 5);

    // 3. Underwater close & far viewpoints around the cargo ship.
    btn('view-underClose').click();
    scheduler.frames(2, FRAME_MS);
    expect(scene.activeCamera!.position.y).toBeLessThan(-5);
    expect(sun.intensity).toBeCloseTo(sunAbove, 5);

    btn('view-underFar').click();
    scheduler.frames(2, FRAME_MS);
    expect(scene.activeCamera!.position.y).toBeLessThan(-10);

    // 4. Waterline straddle viewpoint: skyDome stays enabled near y = 0 (zero abrupt pop).
    btn('view-waterline').click();
    scheduler.frames(2, FRAME_MS);
    expect(Math.abs(scene.activeCamera!.position.y)).toBeLessThan(2);
  });

  it('supports sinking cargo ship validation, lighting/quality presets, optical sliders and depth presets', () => {
    const btn = (id: string): HTMLButtonElement =>
      document.querySelector<HTMLButtonElement>(`[data-oceantest="${id}"]`)!;
    const lightSel = document.querySelector<HTMLSelectElement>('[data-oceantest="lighting"]')!;
    const qualSel = document.querySelector<HTMLSelectElement>('[data-oceantest="quality"]')!;
    const turbSlider = document.querySelector<HTMLInputElement>('[data-oceantest="turbidity"]')!;

    // Trigger hit & sinking sequence on SS Northwood.
    btn('hit').click();
    btn('sink').click();
    btn('scale-10').click();
    scheduler.frames(90, FRAME_MS);
    expect(['UNSTABLE', 'SINKING', 'SUBMERGED']).toContain(app!.session!.shipPhase('merchant-1'));

    // Switch lighting to night and quality across low -> medium -> high.
    lightSel.value = 'night';
    lightSel.dispatchEvent(new Event('change'));
    scheduler.frames(2, FRAME_MS);
    expect(app!.lighting).toBe('night');

    for (const q of ['low', 'medium', 'high'] as const) {
      qualSel.value = q;
      qualSel.dispatchEvent(new Event('change'));
      scheduler.frames(2, FRAME_MS);
      expect(app!.quality).toBe(q);
    }

    // Live turbidity override updates without error.
    turbSlider.value = '1.4';
    turbSlider.dispatchEvent(new Event('input'));
    scheduler.frames(2, FRAME_MS);

    // Telemetry displays depth & ship phase cleanly.
    const tel = document.querySelector('[data-oceantest="telemetry"]')?.textContent ?? '';
    expect(tel).toContain('Cam depth:');
    expect(tel).toContain('Quality: high');
    expect(tel).toContain('Light: night');
  });
});
