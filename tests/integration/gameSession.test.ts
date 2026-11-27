// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';
import { ListenerTracker } from '../helpers/listenerTracker.ts';

const FRAME_MS = 1000 / 60;

function key(type: 'keydown' | 'keyup', code: string): void {
  document.body.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
}

function tap(code: string, scheduler: FakeScheduler): void {
  key('keydown', code);
  scheduler.frames(3, FRAME_MS);
  key('keyup', code);
  scheduler.frames(1, FRAME_MS);
}

function hudText(selector: string): string {
  return document.querySelector(selector)?.textContent?.trim() ?? '';
}

function gaugeOrder(name: string): HTMLElement {
  return document.querySelector<HTMLElement>(`[data-gauge="${name}"] [data-hud="order"]`)!;
}

describe('GameApp / GameSession integration (NullEngine)', () => {
  let tracker: ListenerTracker;
  let engine: NullEngine;
  let scheduler: FakeScheduler;
  let uiRoot: HTMLElement;
  let canvas: HTMLCanvasElement;
  let app: GameApp | null;
  const onFatalError = vi.fn<(error: unknown) => void>();

  beforeEach(() => {
    tracker = new ListenerTracker();
    tracker.install();
    engine = new NullEngine();
    scheduler = new FakeScheduler();
    document.body.innerHTML = '<canvas id="scene" tabindex="0"></canvas><div id="ui"></div>';
    canvas = document.querySelector('canvas')!;
    uiRoot = document.getElementById('ui')!;
    app = new GameApp({
      engine,
      uiRoot,
      focusTarget: canvas,
      scheduler,
      attachCameraControls: false,
      onFatalError,
    });
    scheduler.frame(0);
  });

  afterEach(() => {
    app?.dispose();
    engine.dispose();
    tracker.uninstall();
    document.body.innerHTML = '';
    onFatalError.mockReset();
  });

  it('renders the training scene with ocean, sky and submarine', () => {
    const scene = app!.session!.scene;
    const names = scene.meshes.map((m) => m.name);
    expect(names).toEqual(expect.arrayContaining(['ocean', 'skyDome', 'submarine']));
    expect(scene.activeCamera?.name).toBe('externalCamera');
    expect(engine.scenes.length).toBe(1);
  });

  it('AC-03: keyboard orders flow to the simulation and the HUD shows real and ordered values', () => {
    expect(hudText('[data-gauge="speed"] [data-hud="value"]')).toBe('0.0 kn');
    expect(gaugeOrder('speed').hidden).toBe(true);

    for (let i = 0; i < 5; i++) tap('KeyW', scheduler);
    tap('KeyD', scheduler);
    tap('KeyE', scheduler);

    const snapshot = app!.session!.snapshot;
    expect(snapshot.submarine.targetSpeedMps).toBeCloseTo((5 * 1852) / 3600, 9);
    expect(snapshot.submarine.targetHeadingDeg).toBe(95);
    expect(snapshot.submarine.targetDepthM).toBe(5);

    // Ordered values differ from actual ones -> shown with the ORD label.
    expect(gaugeOrder('speed').hidden).toBe(false);
    expect(gaugeOrder('speed').textContent).toContain('5.0 kn');
    expect(gaugeOrder('heading').textContent).toContain('095°');
    expect(gaugeOrder('depth').textContent).toContain('5 m');
    expect(hudText('[data-hud="dive-state"]')).toBe('Diving');

    // Run 60 s of game time: actual values converge gradually (AC-02 end to end).
    scheduler.frames(60 * 60, FRAME_MS);
    const later = app!.session!.snapshot.submarine;
    expect(later.speedMps).toBeLessThanOrEqual(later.targetSpeedMps + 1e-9);
    expect(later.depthM).toBe(5);
    expect(later.headingDeg).toBe(95);
    expect(hudText('[data-gauge="depth"] [data-hud="value"]')).toBe('5 m');
    expect(gaugeOrder('depth').hidden).toBe(true);
  });

  it('AC-03: Esc pauses (menu opens, world freezes) and Resume continues', () => {
    tap('KeyW', scheduler);
    scheduler.frames(30, FRAME_MS);
    tap('Escape', scheduler);
    const session = app!.session!;
    expect(session.snapshot.paused).toBe(true);
    const dialog = document.querySelector('dialog')!;
    expect(dialog.open).toBe(true);
    expect(document.querySelector<HTMLElement>('[data-hud="paused"]')!.hidden).toBe(false);

    const frozen = session.snapshot.submarine;
    scheduler.frames(120, FRAME_MS);
    expect(session.snapshot.submarine).toBe(frozen);

    dialog.close('resume');
    scheduler.frames(3, FRAME_MS);
    expect(session.snapshot.paused).toBe(false);
    expect(dialog.open).toBe(false);
    scheduler.frames(30, FRAME_MS);
    expect(session.snapshot.submarine.positionM).not.toEqual(frozen.positionM);
  });

  it('hiding the tab pauses the game without a time jump', () => {
    const session = app!.session!;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    scheduler.frame(FRAME_MS);
    scheduler.frame(30_000); // long gap while hidden
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(session.snapshot.paused).toBe(true);
    expect(session.snapshot.timeS).toBeLessThan(0.5);
    Reflect.deleteProperty(document, 'hidden');
  });

  it('C cycles the external camera mode and the HUD reflects it', () => {
    expect(hudText('[data-hud="camera"]')).toContain('orbit');
    tap('KeyC', scheduler);
    expect(app!.session!.cameraMode).toBe('chase');
    expect(hudText('[data-hud="camera"]')).toContain('chase');
  });

  it('switches graphics quality and lighting presets live and preserves them across restart', () => {
    tap('Escape', scheduler);
    const lowBtn = document.querySelector<HTMLButtonElement>(
      '[data-menu="quality"] [data-value="low"]',
    )!;
    const sunsetBtn = document.querySelector<HTMLButtonElement>(
      '[data-menu="lighting"] [data-value="sunset"]',
    )!;
    lowBtn.click();
    sunsetBtn.click();
    expect(app!.session!.quality).toBe('low');
    expect(app!.session!.lighting).toBe('sunset');
    expect(lowBtn.getAttribute('aria-pressed')).toBe('true');
    expect(sunsetBtn.getAttribute('aria-pressed')).toBe('true');

    document.querySelector('dialog')!.close('restart');
    scheduler.frames(2, FRAME_MS);
    expect(app!.session!.quality).toBe('low');
    expect(app!.session!.lighting).toBe('sunset');
  });

  it('activates bow foam and stern wake when moving on the surface and hides them when submerged', () => {
    const scene = app!.session!.scene;
    const bowFoam = scene.getMeshByName('bowFoam')!;
    const sternWake = scene.getMeshByName('sternWake')!;
    expect(bowFoam.isEnabled()).toBe(false);
    expect(sternWake.isEnabled()).toBe(false);

    for (let i = 0; i < 6; i++) tap('KeyW', scheduler);
    scheduler.frames(60 * 10, FRAME_MS);
    expect(bowFoam.isEnabled()).toBe(true);
    expect(sternWake.isEnabled()).toBe(true);

    // Dive deep: bow foam fades away below the surface layer.
    for (let i = 0; i < 4; i++) tap('KeyE', scheduler);
    scheduler.frames(60 * 30, FRAME_MS);
    expect(bowFoam.isEnabled()).toBe(false);
  });

  it('AC-05: restarting leaves no duplicated loops, scenes, DOM or listeners', () => {
    const baselineListeners = tracker.active().length;
    for (let i = 0; i < 5; i++) {
      tap('KeyW', scheduler);
      tap('Escape', scheduler);
      document.querySelector('dialog')!.close('restart');
      scheduler.frames(2, FRAME_MS);
    }
    expect(app!.sessionCount).toBe(6);
    expect(scheduler.pendingCount).toBe(1);
    expect(engine.scenes.length).toBe(1);
    expect(document.querySelectorAll('.hud').length).toBe(1);
    expect(document.querySelectorAll('dialog').length).toBe(1);
    expect(document.querySelectorAll('.debug-overlay').length).toBe(1);
    expect(tracker.active().length).toBe(baselineListeners);
    // Fresh scenario state after restart.
    expect(app!.session!.snapshot.submarine.targetSpeedMps).toBe(0);
    expect(app!.session!.snapshot.paused).toBe(false);
  });

  it('AC-05: disposing the app and engine removes every loop, scene, element and listener', () => {
    tap('KeyW', scheduler);
    app!.dispose();
    app = null;
    expect(scheduler.pendingCount).toBe(0);
    expect(engine.scenes.length).toBe(0);
    expect(uiRoot.children.length).toBe(0);
    engine.dispose();
    expect(tracker.active()).toEqual([]);
    expect(onFatalError).not.toHaveBeenCalled();
  });
});
