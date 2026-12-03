// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { TRAINING_SCENARIO, type Scenario } from '../../src/gameplay/trainingScenario.ts';
import { GameRenderer } from '../../src/rendering/gameRenderer.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';
import { ListenerTracker } from '../helpers/listenerTracker.ts';

const FRAME_MS = 1000 / 60;

function scenarioAtDepth(depthM: number): Scenario {
  return {
    ...TRAINING_SCENARIO,
    initialSubmarine: {
      ...TRAINING_SCENARIO.initialSubmarine,
      depthM,
      targetDepthM: depthM,
      speedMps: 0,
      targetSpeedMps: 0,
    },
  };
}

function indicatorEl(): HTMLElement {
  return document.querySelector<HTMLElement>('[data-hud="submarine-indicator"]')!;
}

function indicatorDepth(): string {
  return (
    document.querySelector<HTMLElement>('[data-sub-indicator="depth"]')?.textContent?.trim() ?? ''
  );
}

describe('SubmarinePositionIndicator integration (NullEngine)', () => {
  let tracker: ListenerTracker;
  let engine: NullEngine;
  let scheduler: FakeScheduler;
  let uiRoot: HTMLElement;
  let canvas: HTMLCanvasElement;
  let app: GameApp | null;
  const onFatalError = vi.fn<(error: unknown) => void>();

  function mount(depthM: number): void {
    app?.dispose();
    document.body.innerHTML = '<canvas id="scene" tabindex="0"></canvas><div id="ui"></div>';
    canvas = document.querySelector('canvas')!;
    uiRoot = document.getElementById('ui')!;
    Object.defineProperty(uiRoot, 'clientWidth', { value: 1280, configurable: true });
    Object.defineProperty(uiRoot, 'clientHeight', { value: 720, configurable: true });
    app = new GameApp({
      engine,
      uiRoot,
      focusTarget: canvas,
      scheduler,
      scenario: scenarioAtDepth(depthM),
      attachCameraControls: false,
      onFatalError,
    });
    const hud = document.querySelector<HTMLElement>('[data-testid="hud"]')!;
    Object.defineProperty(hud, 'clientWidth', { value: 1280, configurable: true });
    Object.defineProperty(hud, 'clientHeight', { value: 720, configurable: true });
    scheduler.frame(0);
    scheduler.frames(40, FRAME_MS);
  }

  beforeEach(() => {
    localStorage.clear();
    tracker = new ListenerTracker();
    tracker.install();
    engine = new NullEngine();
    scheduler = new FakeScheduler();
    app = null;
  });

  afterEach(() => {
    app?.dispose();
    app = null;
    engine.dispose();
    tracker.uninstall();
    document.body.innerHTML = '';
    localStorage.clear();
    onFatalError.mockReset();
  });

  it('stays hidden at 15 m and 30 m', () => {
    mount(15);
    expect(indicatorEl().hidden).toBe(true);

    mount(30);
    expect(indicatorEl().hidden).toBe(true);
  });

  it('appears with U-BOAT label and live depth at 35 m, 100 m and 180 m', () => {
    for (const depthM of [35, 100, 180]) {
      mount(depthM);
      const el = indicatorEl();
      expect(el.hidden).toBe(false);
      expect(el.dataset['offscreen']).toBe('false');
      expect(Number(el.style.opacity)).toBeGreaterThan(0.95);
      expect(el.querySelector('[data-sub-indicator="label"]')?.textContent).toBe('U-BOAT');
      expect(indicatorDepth()).toBe(`${depthM} m`);
    }
  });

  it('disappears when ascending from 40 m back to 30 m', () => {
    mount(40);
    expect(indicatorEl().hidden).toBe(false);

    // Order ascent to 25 m and advance simulation until depth passes 30 m
    const session = app!.session!;
    session.issue({ type: 'setSpeed', speedMps: 3.5 });
    session.issue({ type: 'setDepth', depthM: 25 });
    scheduler.frames(60 * 60, FRAME_MS);

    expect(session.snapshot.submarine.depthM).toBeLessThanOrEqual(30);
    expect(indicatorEl().hidden).toBe(true);
  });

  it('tracks the submarine on-screen, off-screen and behind the camera in Free Roam', () => {
    mount(80);
    const session = app!.session!;
    session.selectStation('external');
    scheduler.frames(5, FRAME_MS);

    // 1. Entering Free Roam from orbit looks directly at the submarine -> on-screen
    expect(indicatorEl().hidden).toBe(false);
    expect(indicatorEl().dataset['offscreen']).toBe('false');

    // 2. Fly Free Roam camera straight past the submarine with W -> submarine goes behind camera
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true, cancelable: true }),
    );
    scheduler.frames(60 * 6, FRAME_MS);
    document.body.dispatchEvent(
      new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true, cancelable: true }),
    );
    scheduler.frames(5, FRAME_MS);
    expect(indicatorEl().hidden).toBe(false);
    expect(indicatorEl().dataset['offscreen']).toBe('true');

    // 3. Direct GameRenderer projection verification at 0deg, 90deg left, 90deg right and 180deg behind
    const sim = new Simulation(scenarioAtDepth(80).initialSubmarine);
    const snap = sim.snapshot;
    const renderer = new GameRenderer(engine, { fixedDtS: 1 / 30, attachCameraControls: false });
    try {
      renderer.render(snap, snap, 1, 1 / 60);
      const subPos = renderer.scene.getMeshByName('submarine')!.position.clone();
      const eye = new Vector3(subPos.x, subPos.y + 8, subPos.z - 60);

      // Facing submarine: inFront = true, centered near NDC (0, 0)
      renderer.inspectFrom(eye, subPos);
      renderer.render(snap, snap, 1, 1 / 60);
      expect(renderer.submarineProjection.valid).toBe(true);
      expect(renderer.submarineProjection.inFront).toBe(true);
      expect(Math.abs(renderer.submarineProjection.ndcX)).toBeLessThan(0.15);
      expect(Math.abs(renderer.submarineProjection.ndcY)).toBeLessThan(0.15);

      // Looking 90deg left (-X): submarine is to camera's right -> clipX > 0
      renderer.inspectFrom(eye, new Vector3(eye.x - 60, eye.y, eye.z));
      renderer.render(snap, snap, 1, 1 / 60);
      expect(renderer.submarineProjection.clipX).toBeGreaterThan(0);

      // Looking 90deg right (+X): submarine is to camera's left -> clipX < 0
      renderer.inspectFrom(eye, new Vector3(eye.x + 60, eye.y, eye.z));
      renderer.render(snap, snap, 1, 1 / 60);
      expect(renderer.submarineProjection.clipX).toBeLessThan(0);

      // Looking 180deg away (-Z): submarine is strictly behind camera -> inFront = false
      renderer.inspectFrom(eye, new Vector3(eye.x, eye.y, eye.z - 60));
      renderer.render(snap, snap, 1, 1 / 60);
      expect(renderer.submarineProjection.valid).toBe(true);
      expect(renderer.submarineProjection.inFront).toBe(false);
    } finally {
      renderer.dispose();
    }
  });

  it('disappears immediately when switching to the periscope and returns in external cameras', () => {
    mount(50);
    expect(indicatorEl().hidden).toBe(false);

    const session = app!.session!;
    session.selectStation('periscope');
    scheduler.frames(2, FRAME_MS);
    expect(indicatorEl().hidden).toBe(true);

    // Returning to command room (external orbit) restores the indicator smoothly
    session.selectStation('command');
    scheduler.frames(35, FRAME_MS);
    expect(indicatorEl().hidden).toBe(false);
  });

  it('respects the Submarine Position Indicator interface setting and leaves zero leaks on dispose', () => {
    mount(60);
    expect(indicatorEl().hidden).toBe(false);

    // Open pause menu -> Settings -> Interface -> toggle Submarine Position Indicator off
    app!.session!.setPaused(true, true);
    scheduler.frames(5, FRAME_MS);
    document.querySelector<HTMLButtonElement>('[data-pause-action="settings"]')!.click();
    document.querySelector<HTMLButtonElement>('[data-category="interface"]')!.click();
    const toggle = document.querySelector<HTMLButtonElement>('#settings-submarine-indicator')!;
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    toggle.click();
    document.querySelector<HTMLButtonElement>('[data-settings-action="apply"]')!.click();
    document.querySelector<HTMLButtonElement>('[data-settings-action="back"]')!.click();
    document.querySelector<HTMLButtonElement>('[data-pause-action="resume"]')!.click();
    scheduler.frames(10, FRAME_MS);

    expect(indicatorEl().hidden).toBe(true);

    app!.dispose();
    app = null;
    expect(uiRoot.children.length).toBe(0);
    expect(tracker.active()).toEqual([]);
    expect(onFatalError).not.toHaveBeenCalled();
  });
});
