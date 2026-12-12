// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeMenuCameraFrame,
  menuMoonDirection,
  computeMenuDivePose,
  computePeriscopeCameraFrame,
  DEFAULT_MENU_SCENE_CONFIG,
  MENU_LIGHTING,
  MenuScene,
  stormFlashIntensity,
} from '../../src/rendering/menuScene.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

describe('menu 3D scene framing and lifecycle', () => {
  let engine: NullEngine | null = null;

  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  it('places the Type VIIC on the right half on landscape viewports and adapts to portrait', () => {
    const desktop = computeMenuCameraFrame(16 / 9, 0, 10, true);
    const ultrawide = computeMenuCameraFrame(21 / 9, 0, 10, true);
    const mobilePortrait = computeMenuCameraFrame(390 / 844, 0, 10, true);

    expect(desktop.camX).toBeLessThan(0);
    expect(desktop.camZ).toBeGreaterThan(0);

    const desktopShift = Math.hypot(
      desktop.targetX,
      desktop.targetZ - DEFAULT_MENU_SCENE_CONFIG.targetOffsetZ,
    );
    expect(desktopShift).toBeGreaterThan(8);

    const desktopDist = Math.hypot(desktop.camX, desktop.camZ);
    const ultrawideDist = Math.hypot(ultrawide.camX, ultrawide.camZ);
    expect(ultrawideDist).toBeLessThan(desktopDist);

    const portraitDist = Math.hypot(mobilePortrait.camX, mobilePortrait.camZ);
    // Include the nearer bow in the horizontal field of view of a narrow phone.
    expect(portraitDist).toBeGreaterThan(desktopDist * 2.7);
    expect(Math.abs(mobilePortrait.targetX)).toBeLessThan(0.01);
  });

  it('choreographs the gate close-up pullback and departure dive kinematics', () => {
    const gate = computeMenuCameraFrame(16 / 9, 0, 10, false, DEFAULT_MENU_SCENE_CONFIG, 0, 0);
    const menu = computeMenuCameraFrame(16 / 9, 0, 10, false, DEFAULT_MENU_SCENE_CONFIG, 1, 0);
    const departing = computeMenuCameraFrame(16 / 9, 0, 10, false, DEFAULT_MENU_SCENE_CONFIG, 1, 1);

    const gateDist = Math.hypot(gate.camX, gate.camZ);
    const menuDist = Math.hypot(menu.camX, menu.camZ);
    const departDist = Math.hypot(departing.camX, departing.camZ);

    // Gate/reveal starts in a tighter low three-quarter bow shot, eases out to wide menu, then pushes in for dive.
    expect(gateDist).toBeLessThan(menuDist * 0.7);
    expect(gate.camY).toBeLessThan(menu.camY * 0.6);
    expect(Math.abs(gate.camX / gate.camZ)).toBeLessThan(0.52);
    // Let the bow fill the opening iris before the camera moves out to the title.
    const halfway = computeMenuCameraFrame(16 / 9, 0, 10, false, DEFAULT_MENU_SCENE_CONFIG, 0.5);
    expect(halfway.fovRad).toBeCloseTo((gate.fovRad + menu.fovRad) / 2, 5);
    expect(gate.fovRad).toBeLessThan(menu.fovRad);
    expect(departDist).toBeLessThan(menuDist * 0.8);

    // Alarm dive sinks the Type VIIC bow-first and retracts the periscopes.
    const surfaced = computeMenuDivePose(0);
    const diving = computeMenuDivePose(1);
    expect(diving.depthM).toBeGreaterThan(surfaced.depthM + 6);
    expect(diving.pitchRad).toBeGreaterThan(0.15);
    expect(diving.periscopeExtension).toBe(0);
    expect(diving.planeAngle).toBe(1);
  });

  it('emits sparse deterministic distant storm flashes without strobing', () => {
    expect(stormFlashIntensity(12.5)).toBe(stormFlashIntensity(12.5));
    let active = 0;
    let peak = 0;
    const samples = 4000;
    for (let i = 0; i < samples; i++) {
      const v = stormFlashIntensity(i * 0.025);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      if (v > 0.1) active++;
      peak = Math.max(peak, v);
    }
    expect(peak).toBeGreaterThan(0.4);
    expect(active).toBeGreaterThan(0);
    expect(active / samples).toBeLessThan(0.1);
  });

  it('freezes camera drift under reduced motion', () => {
    const a = computeMenuCameraFrame(16 / 9, 0, 4, true);
    const b = computeMenuCameraFrame(16 / 9, 0, 19, true);
    expect(a).toEqual(b);

    const c = computeMenuCameraFrame(16 / 9, 0, 4, false);
    const d = computeMenuCameraFrame(16 / 9, 0, 19, false);
    expect(c.camX).not.toBe(d.camX);
  });

  it('frames the broadside merchant through the periscope and adapts FOV for portrait', () => {
    const desktop = computePeriscopeCameraFrame(16 / 9, 1800, 610, 10, false);
    const portrait = computePeriscopeCameraFrame(390 / 844, 1800, 610, 10, false);

    expect(desktop.camX).toBe(1800);
    expect(desktop.targetZ - desktop.camZ).toBeCloseTo(
      DEFAULT_MENU_SCENE_CONFIG.periscopeRangeM,
      1,
    );
    expect(desktop.camY).toBeGreaterThan(1.3);
    expect(portrait.fovRad).toBeGreaterThan(desktop.fovRad);

    // Reduced motion removes periscope drift while preserving wave-safe height.
    const frozenA = computePeriscopeCameraFrame(16 / 9, 1800, 610, 4, true);
    const frozenB = computePeriscopeCameraFrame(16 / 9, 1800, 610, 22, true);
    expect(frozenA.targetX).toBe(1800);
    expect(frozenB.targetX).toBe(1800);
    expect(frozenA.targetY).toBe(frozenB.targetY);

    const wide = computePeriscopeCameraFrame(16 / 9, 1800, 610, 10, false, undefined, undefined, 0);
    expect(wide.fovRad).toBeGreaterThan(desktop.fovRad * 1.15);
  });

  it('uses blue moonlight and keeps the horizon brighter than the hull fill', () => {
    expect(MENU_LIGHTING.id).toBe('night');
    expect(MENU_LIGHTING.sunColor.b).toBeGreaterThan(MENU_LIGHTING.sunColor.r);
    expect(MENU_LIGHTING.ambientColor.b).toBeLessThan(MENU_LIGHTING.horizonHaze.b);
    expect(MENU_LIGHTING.horizonHaze.b).toBeLessThan(0.32);
  });

  it.each([16 / 9, 21 / 9, 1, 390 / 844])(
    'frames the moon inside both shots at aspect %s',
    (aspect) => {
      for (const scope of [true, false]) {
        const ray = menuMoonDirection(scope, aspect);
        expect(ray.length()).toBeCloseTo(1);
        expect(ray.y).toBeLessThan(0);
        const frame = scope
          ? computePeriscopeCameraFrame(aspect, 1800, 610, 10, true)
          : computeMenuCameraFrame(aspect, 0, 10, true);
        const dx = frame.targetX - frame.camX;
        const dz = frame.targetZ - frame.camZ;
        const yaw = Math.atan2(dx, dz);
        const pitch = Math.atan2(frame.targetY - frame.camY, Math.hypot(dx, dz));
        const halfHeight = Math.tan(frame.fovRad / 2);
        const x = Math.tan(Math.atan2(-ray.x, -ray.z) - yaw) / halfHeight;
        const y = Math.tan(Math.asin(-ray.y) - pitch) / halfHeight;
        expect(x).toBeGreaterThan(0);
        expect(y).toBeGreaterThan(0.1);
        const extent = scope ? Math.hypot(x, y) / Math.min(aspect, 1) : x / aspect;
        expect(extent).toBeLessThan(scope ? 0.8 : 0.78);
        expect(y).toBeLessThan(0.8);
      }
    },
  );

  it('preloads both MerchantShip and Type VIIC Uboat, transitions cleanly and disposes all resources', () => {
    engine = new NullEngine();
    const scheduler = new FakeScheduler();
    const menuScene = new MenuScene(engine, {
      quality: 'medium',
      reducedMotion: false,
      scheduler,
    });

    expect(engine.scenes.length).toBe(1);
    const merchant = menuScene.scene.getMeshByName('merchantShip');
    const sub = menuScene.scene.getMeshByName('submarine');
    expect(merchant).not.toBeNull();
    expect(sub).not.toBeNull();
    expect(menuScene.scene.getMeshByName('ocean')).not.toBeNull();
    expect(menuScene.scene.getMeshByName('skyDome')).not.toBeNull();
    expect(menuScene.scene.getMeshByName('menuRain')).not.toBeNull();
    expect(scheduler.pendingCount).toBe(1);

    // Starts in PERISCOPE_IDLE framing the moving merchant ship (not the U-boat).
    expect(menuScene.cinematicState).toBe('PERISCOPE_IDLE');
    expect(menuScene.activeSubject).toBe('merchant');
    const key = menuScene.scene.getLightByName('sun');
    expect(key).toMatchObject({ direction: menuMoonDirection(true, 16 / 9) });
    expect(merchant!.isEnabled()).toBe(true);
    const startMerchantX = merchant!.position.x;
    menuScene.stepAndRender(1.0);
    expect(merchant!.position.x).toBeGreaterThan(startMerchantX + 2);

    // Stays on merchant during CINEMATIC_TRANSITION until the hidden cut switches to SUBMARINE_REVEAL.
    menuScene.setCinematicState('CINEMATIC_TRANSITION');
    expect(menuScene.activeSubject).toBe('merchant');
    menuScene.setCinematicState('SUBMARINE_REVEAL');
    expect(menuScene.activeSubject).toBe('submarine');
    expect(key).toMatchObject({
      direction: menuMoonDirection(false, engine.getRenderWidth() / engine.getRenderHeight()),
    });
    expect(merchant!.isEnabled()).toBe(false);

    scheduler.frames(3, 16.67);
    menuScene.setCinematicState('MAIN_MENU_IDLE');
    menuScene.setPhase('departing');
    menuScene.setQuality('high');
    menuScene.stepAndRender(0.4);

    menuScene.dispose();
    expect(engine.scenes.length).toBe(0);
    expect(scheduler.pendingCount).toBe(0);
  });

  it('does not schedule a continuous animation loop when reducedMotion is true', () => {
    engine = new NullEngine();
    const scheduler = new FakeScheduler();
    const menuScene = new MenuScene(engine, {
      quality: 'high',
      reducedMotion: true,
      scheduler,
    });

    expect(engine.scenes.length).toBe(1);
    expect(scheduler.pendingCount).toBe(0);

    menuScene.dispose();
    expect(engine.scenes.length).toBe(0);
  });
});
