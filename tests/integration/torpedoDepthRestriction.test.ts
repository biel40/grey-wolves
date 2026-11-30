// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { createDepthTestScenario } from '../../src/gameplay/depthTestScenario.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';
import { ListenerTracker } from '../helpers/listenerTracker.ts';

const FRAME_MS = 1000 / 60;
const EXPECTED_WARNING = 'Maximum torpedo operational depth exceeded. Ascend above 20 meters.';

function key(type: 'keydown' | 'keyup', code: string): void {
  document.body.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
}

function tap(code: string, scheduler: FakeScheduler): void {
  key('keydown', code);
  scheduler.frames(3, FRAME_MS);
  key('keyup', code);
  scheduler.frames(1, FRAME_MS);
}

describe('Torpedo operational depth restriction integration (NullEngine)', () => {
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
    app = null;
  });

  afterEach(() => {
    app?.dispose();
    engine.dispose();
    tracker.uninstall();
    document.body.innerHTML = '';
    onFatalError.mockReset();
  });

  it('locks HUD, touch controls, station panels and rejects keyboard/direct bypasses at 25 m without spamming', () => {
    const scenario = createDepthTestScenario({
      seabedPreset: 'deep',
      seabedDepthM: 300,
      reliefScale: 0,
      startingDepthM: 25,
      initialHullIntegrity: 1,
    });
    app = new GameApp({
      engine,
      uiRoot,
      focusTarget: canvas,
      scheduler,
      scenario,
      attachCameraControls: false,
      onFatalError,
    });
    scheduler.frames(4, FRAME_MS);

    const session = app.session!;
    const hudDoorBtn = uiRoot.querySelector<HTMLButtonElement>('[data-hud="torpedo-door"]')!;
    const touchDoorBtn = uiRoot.querySelector<HTMLButtonElement>(
      '.touch-button[data-action="toggleTorpedoDoor"]',
    )!;
    const touchBowBtn = uiRoot.querySelector<HTMLButtonElement>(
      '.touch-button[data-action="launchTorpedo"]',
    )!;
    const touchSternBtn = uiRoot.querySelector<HTMLButtonElement>(
      '.touch-button[data-action="launchSternTorpedo"]',
    )!;

    // UI & mobile touch controls are disabled at 25 m.
    expect(hudDoorBtn.disabled).toBe(true);
    expect(hudDoorBtn.textContent).toBe('Tube doors · locked');
    expect(touchDoorBtn.disabled).toBe(true);
    expect(touchBowBtn.disabled).toBe(true);
    expect(touchSternBtn.disabled).toBe(true);

    // Open Weapons station panel: shows locked notice and disabled open/close + fire buttons.
    session.selectStation('weapons');
    scheduler.frames(2, FRAME_MS);
    const notice = uiRoot.querySelector<HTMLElement>('.panel-weapons .depth-lock-notice')!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toBe(EXPECTED_WARNING);
    const fireButtons = uiRoot.querySelectorAll<HTMLButtonElement>('.panel-weapons .mech-guarded');
    expect(fireButtons.length).toBe(2);
    for (const btn of fireButtons) expect(btn.disabled).toBe(true);
    session.selectStation('command');
    scheduler.frames(2, FRAME_MS);

    // Try every keyboard shortcut and direct session method at 25 m: none bypass the lock.
    tap('KeyG', scheduler);
    tap('KeyT', scheduler);
    tap('KeyR', scheduler);
    session.toggleTorpedoDoor();
    session.launchTorpedo();
    session.launchSternTorpedo();
    session.issue({ type: 'toggleTorpedoDoor' });
    session.issue({ type: 'launchTorpedo' });
    scheduler.frames(6, FRAME_MS);

    expect(session.snapshot.submarine.torpedoDoorState).toBe('CLOSED');
    expect(session.snapshot.torpedoes.length).toBe(0);

    // Exact contextual warning is shown once (anti-spam throttle prevents repeated duplicates).
    const commsItems = [...uiRoot.querySelectorAll('.comms-list li')].map((el) => el.textContent);
    const warningHits = commsItems.filter((t) => t?.includes(EXPECTED_WARNING));
    expect(warningHits.length).toBe(1);
    expect(onFatalError).not.toHaveBeenCalled();
  });

  it('auto-closes open doors on diving past 20 m and restores controls upon ascending above 20 m without reopening', () => {
    const scenario = createDepthTestScenario({
      seabedPreset: 'deep',
      seabedDepthM: 300,
      reliefScale: 0,
      startingDepthM: 14,
      startingSpeedMps: 3,
      initialHullIntegrity: 1,
    });
    app = new GameApp({
      engine,
      uiRoot,
      focusTarget: canvas,
      scheduler,
      scenario,
      attachCameraControls: false,
      onFatalError,
    });
    scheduler.frames(4, FRAME_MS);

    const session = app.session!;
    const hudDoorBtn = uiRoot.querySelector<HTMLButtonElement>('[data-hud="torpedo-door"]')!;
    const touchDoorBtn = uiRoot.querySelector<HTMLButtonElement>(
      '.touch-button[data-action="toggleTorpedoDoor"]',
    )!;

    // Below 20 m: controls unlocked, doors open normally.
    expect(hudDoorBtn.disabled).toBe(false);
    expect(touchDoorBtn.disabled).toBe(false);
    tap('KeyG', scheduler);
    scheduler.frames(180, FRAME_MS);
    expect(session.snapshot.submarine.torpedoDoorState).toBe('OPEN');

    // Dive past 20 m: doors auto-close, controls lock, contextual alert appears.
    session.issue({ type: 'setDepth', depthM: 30, emergency: true });
    scheduler.frames(25 * 60, FRAME_MS);
    expect(session.snapshot.submarine.depthM).toBeGreaterThanOrEqual(20);
    expect(session.snapshot.submarine.torpedoDoorState).toBe('CLOSED');
    expect(hudDoorBtn.disabled).toBe(true);
    expect(touchDoorBtn.disabled).toBe(true);

    const commsText = uiRoot.querySelector('.comms-list')?.textContent ?? '';
    expect(commsText).toContain(EXPECTED_WARNING);

    // Ascend back above 20 m (to 13 m): controls unlock, doors stay CLOSED until manually opened.
    session.issue({ type: 'setDepth', depthM: 13 });
    scheduler.frames(45 * 60, FRAME_MS);
    expect(session.snapshot.submarine.depthM).toBeLessThan(18);
    expect(session.snapshot.submarine.torpedoDoorState).toBe('CLOSED');
    expect(hudDoorBtn.disabled).toBe(false);
    expect(touchDoorBtn.disabled).toBe(false);

    // Manual reopen works cleanly once above 20 m.
    tap('KeyG', scheduler);
    expect(session.snapshot.submarine.torpedoDoorState).toBe('OPENING');
    expect(onFatalError).not.toHaveBeenCalled();
  });
});
