import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';
import { describe, expect, it } from 'vitest';
import {
  CameraWetnessController,
  DEFAULT_CAMERA_WETNESS_CONFIG,
} from '../../src/rendering/cameraWetness.ts';
import { CameraWetnessPass } from '../../src/rendering/cameraWetnessPass.ts';
import { GameRenderer } from '../../src/rendering/gameRenderer.ts';
import { getLightingConfig } from '../../src/rendering/lighting.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_FIXED_DT_S, DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { Simulation } from '../../src/simulation/simulation.ts';

describe('CameraWetnessController', () => {
  it('starts quiet without a false splash whether initialized in air or underwater', () => {
    const dry = new CameraWetnessController();
    const sDry = dry.update(-5, 1 / 60, 'external');
    expect(sDry.active).toBe(false);
    expect(sDry.submerged).toBe(false);
    expect(sDry.droplets).toBe(0);
    expect(sDry.sheet).toBe(0);

    const wet = new CameraWetnessController();
    const sWet = wet.update(8, 1 / 60, 'external');
    expect(sWet.active).toBe(false);
    expect(sWet.submerged).toBe(true);
    expect(sWet.droplets).toBe(0);
    expect(sWet.sheet).toBe(0);
  });

  it('triggers a draining sheet and dripping droplets when emerging from water, then dries completely', () => {
    const ctrl = new CameraWetnessController();
    // Baseline underwater and accumulate full submersion charge.
    ctrl.update(2.0, 1 / 60, 'external');
    ctrl.update(2.0, 0.05, 'external');

    // Cross into air.
    const onExit = ctrl.update(-0.6, 0.05, 'external');
    expect(onExit.active).toBe(true);
    expect(onExit.submerged).toBe(false);
    expect(onExit.droplets).toBeGreaterThan(0.8);
    expect(onExit.sheet).toBeGreaterThan(0.8);
    expect(onExit.sheetProgress).toBeLessThan(0.2);

    const startDrip = onExit.dripOffset;
    const startSheetProgress = onExit.sheetProgress;
    const mid = ctrl.update(-2.0, 0.08, 'external');
    expect(mid.dripOffset).toBeGreaterThan(startDrip);
    expect(mid.sheetProgress).toBeGreaterThan(startSheetProgress);

    // Step past sheet runoff duration: sheet drains first while droplets linger.
    for (let i = 0; i < 25; i++) {
      ctrl.update(-2.0, 0.05, 'external');
    }
    expect(ctrl.state.sheet).toBe(0);
    expect(ctrl.state.droplets).toBeGreaterThan(0.2);
    expect(ctrl.state.active).toBe(true);

    // Step past full drying duration: droplets evaporate cleanly and pass can detach.
    for (let i = 0; i < 120; i++) {
      ctrl.update(-2.0, 0.05, 'external');
    }
    expect(ctrl.state.droplets).toBe(0);
    expect(ctrl.state.sheet).toBe(0);
    expect(ctrl.state.active).toBe(false);
  });

  it('stays inactive when entering water from air and washes off any residual air-side droplets', () => {
    const ctrl = new CameraWetnessController();
    ctrl.update(-0.5, 1 / 60, 'freeRoam');
    const onEnter = ctrl.update(0.6, 0.05, 'freeRoam');

    expect(onEnter.submerged).toBe(true);
    expect(onEnter.active).toBe(false);
    expect(onEnter.droplets).toBe(0);
    expect(onEnter.sheet).toBe(0);

    // Re-emerge then immediately dip back under: air-side droplets wash away quickly.
    ctrl.update(-0.5, 0.05, 'freeRoam');
    expect(ctrl.state.droplets).toBeGreaterThan(0.5);
    expect(ctrl.state.active).toBe(true);

    ctrl.update(0.8, 0.05, 'freeRoam');
    const afterDip = ctrl.state.droplets;
    for (let i = 0; i < 15; i++) {
      ctrl.update(1.5, 0.05, 'freeRoam');
    }
    expect(ctrl.state.droplets).toBeLessThan(afterDip * 0.1);
  });

  it('ignores tiny oscillations inside the crossing hysteresis band', () => {
    const ctrl = new CameraWetnessController();
    const h = DEFAULT_CAMERA_WETNESS_CONFIG.crossingHysteresisM;
    ctrl.update(-h * 0.5, 1 / 60, 'external');
    ctrl.update(h * 0.5, 1 / 60, 'external');
    ctrl.update(-h * 0.8, 1 / 60, 'external');
    ctrl.update(h * 0.8, 1 / 60, 'external');
    expect(ctrl.state.active).toBe(false);
    expect(ctrl.state.submerged).toBe(false);
  });

  it('re-baselines without a false splash when cutting between different cameras', () => {
    const ctrl = new CameraWetnessController();
    ctrl.update(4.0, 1 / 60, 'external');
    ctrl.update(4.0, 0.05, 'external');

    // Cut directly to dry bridge camera: must NOT trigger an exit splash.
    const onCut = ctrl.update(-6.0, 0.05, 'bridge');
    expect(onCut.active).toBe(false);
    expect(onCut.submerged).toBe(false);
    expect(onCut.droplets).toBe(0);
    expect(onCut.sheet).toBe(0);
  });

  it('freezes animation state when paused (dtS === 0)', () => {
    const ctrl = new CameraWetnessController();
    ctrl.update(1.5, 1 / 60, 'periscope');
    const wet = ctrl.update(-0.5, 0.05, 'periscope');
    const frozenDroplets = wet.droplets;
    const frozenSheet = wet.sheet;
    const frozenDrip = wet.dripOffset;

    const next = ctrl.update(-0.5, 0, 'periscope');
    expect(next.droplets).toBe(frozenDroplets);
    expect(next.sheet).toBe(frozenSheet);
    expect(next.dripOffset).toBe(frozenDrip);
  });

  it('returns the same state object instance across frames (allocation-free)', () => {
    const ctrl = new CameraWetnessController();
    const refA = ctrl.update(-1, 1 / 60, 'external');
    const refB = ctrl.update(1, 1 / 60, 'external');
    const refC = ctrl.update(-1, 1 / 60, 'external');
    expect(refB).toBe(refA);
    expect(refC).toBe(refA);
  });
});

describe('CameraWetnessPass & GameRenderer integration', () => {
  it('scales detail tiers across quality profiles and stays safely detached on NullEngine', () => {
    const low = getQualityProfile('low');
    const med = getQualityProfile('medium');
    const high = getQualityProfile('high');
    expect(low.cameraWetnessTier).toBe(0);
    expect(med.cameraWetnessTier).toBe(1);
    expect(high.cameraWetnessTier).toBe(2);

    const engine = new NullEngine();
    const scene = new Scene(engine);
    const cam = new FreeCamera('testCam', new Vector3(0, 2, 0), scene);
    const pass = new CameraWetnessPass(true, med, getLightingConfig('overcast'));
    const ctrl = new CameraWetnessController();

    ctrl.update(2, 1 / 60, 'freeRoam');
    const wet = ctrl.update(-1, 0.05, 'freeRoam');
    expect(wet.active).toBe(true);

    pass.update(cam, wet, 1.0, 0);
    expect(pass.attached).toBe(false); // headless skips GPU PostProcess
    pass.setQuality(high);
    expect(pass.detailTier).toBe(2);
    pass.applyLighting(getLightingConfig('night'));
    pass.dispose();
    scene.dispose();
    engine.dispose();
  });

  it('tracks live air <-> water crossings through GameRenderer when Free Roam dives and surfaces', () => {
    const engine = new NullEngine();
    const renderer = new GameRenderer(engine, {
      fixedDtS: DEFAULT_FIXED_DT_S,
      attachCameraControls: false,
      quality: 'medium',
      lighting: 'overcast',
    });
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG);
    const snap = sim.snapshot;

    // First frame initializes baseline in air (dry).
    renderer.inspectFrom(new Vector3(0, 4, -20), new Vector3(0, 0, 0));
    renderer.render(snap, snap, 1, 1 / 60);
    expect(renderer.cameraWetness.active).toBe(false);
    expect(renderer.cameraWetness.submerged).toBe(false);

    // Move Free Roam below the waves -> no entry animation is triggered.
    renderer.inspectFrom(new Vector3(0, -3.5, -20), new Vector3(0, -3.5, 0));
    renderer.render(snap, snap, 1, 0.05);
    expect(renderer.cameraWetness.submerged).toBe(true);
    expect(renderer.cameraWetness.active).toBe(false);
    expect(renderer.cameraWetness.droplets).toBe(0);
    expect(renderer.cameraWetness.sheet).toBe(0);

    // Rise back above the waves -> triggers exit water sheet & refractive droplets.
    renderer.inspectFrom(new Vector3(0, 3.0, -20), new Vector3(0, 0, 0));
    renderer.render(snap, snap, 1, 0.05);
    expect(renderer.cameraWetness.submerged).toBe(false);
    expect(renderer.cameraWetness.droplets).toBeGreaterThan(0.5);
    expect(renderer.cameraWetness.sheet).toBeGreaterThan(0.5);
    expect(renderer.cameraWetness.active).toBe(true);

    // Live quality & lighting changes do not throw.
    renderer.setQuality('high');
    renderer.setLighting('sunset');
    renderer.render(snap, snap, 1, 0.05);

    renderer.dispose();
    engine.dispose();
  });
});
