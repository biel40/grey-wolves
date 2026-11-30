// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { GAME_OVER_CINEMATIC_S, GAME_OVER_FADE_S } from '../../src/app/gameSession.ts';
import { createDepthTestScenario } from '../../src/gameplay/depthTestScenario.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';
import { ListenerTracker } from '../helpers/listenerTracker.ts';

const FRAME_MS = 1000 / 60;

function key(type: 'keydown' | 'keyup', code: string): void {
  document.body.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
}

describe('Depth, seabed, implosion and Game Over integration (NullEngine)', () => {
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

  it('exposes sounding, UKC, hull integrity and stress on the HUD without leaking collapse depth', () => {
    const scenario = createDepthTestScenario({
      seabedPreset: 'shallow',
      seabedDepthM: 60,
      reliefScale: 0,
      startingDepthM: 25,
      initialHullIntegrity: 0.85,
      vesselSeed: 77,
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

    const sounding = document.querySelector('[data-hud="seabed-sounding"]')?.textContent ?? '';
    const hull = document.querySelector('[data-hud="hull-integrity"]')?.textContent ?? '';
    const stress = document.querySelector('[data-hud="hull-stress"]')?.textContent ?? '';
    expect(sounding).toContain('60m');
    expect(sounding).toContain('35m'); // UKC = 60 - 25
    expect(hull).toBe('85%');
    expect(stress).toBe('normal');

    // Verify procedural seabed chunks are active in the scene.
    expect(app.session!.scene.meshes.some((m) => m.name.startsWith('seabedChunk_'))).toBe(true);
    expect(onFatalError).not.toHaveBeenCalled();
  });

  it('transitions from catastrophic implosion -> cinematic -> fade -> SUBMARINE LOST Game Over -> clean restart', () => {
    const scenario = createDepthTestScenario({
      seabedPreset: 'deep',
      seabedDepthM: 450,
      reliefScale: 0,
      startingDepthM: 200,
      initialHullIntegrity: 0.9,
      vesselSeed: 42,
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

    const firstSession = app.session!;
    scheduler.frames(5, FRAME_MS);

    // Implosion triggers immediately at 255 m with 75% hull.
    expect(firstSession.snapshot.submarine.pressure?.imploded).toBe(true);
    expect(firstSession.isGameOver).toBe(false);

    // Gameplay inputs must be ignored during the implosion cinematic.
    const orderedBefore = firstSession.snapshot.submarine.targetDepthM;
    key('keydown', 'KeyQ');
    scheduler.frames(5, FRAME_MS);
    key('keyup', 'KeyQ');
    expect(firstSession.snapshot.submarine.targetDepthM).toBe(orderedBefore);

    // Advance past cinematic + fade duration -> Game Over modal appears.
    const totalFrames = Math.ceil((GAME_OVER_CINEMATIC_S + GAME_OVER_FADE_S + 0.5) * 60);
    scheduler.frames(totalFrames, FRAME_MS);

    expect(firstSession.isGameOver).toBe(true);
    const dialog = uiRoot.querySelector<HTMLDialogElement>('dialog.gameover-dialog')!;
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain('SUBMARINE LOST');
    expect(dialog.textContent).toContain('Catastrophic pressure hull failure.');
    expect(dialog.querySelector('[data-gameover="stat-collapse-depth"]')?.textContent).toContain(
      'm',
    );
    expect(dialog.querySelector('[data-gameover="stat-max-depth"]')?.textContent).toContain('m');

    // Trigger Restart from Game Over -> clears all previous pressure, terrain and lifecycle state!
    const sessionsBefore = app.sessionCount;
    dialog.close('restart');
    scheduler.frames(4, FRAME_MS);

    expect(app.sessionCount).toBe(sessionsBefore + 1);
    expect(app.session).not.toBe(firstSession);
    expect(engine.scenes.length).toBe(1);
    expect(uiRoot.querySelectorAll('dialog.gameover-dialog').length).toBe(0);
    expect(onFatalError).not.toHaveBeenCalled();
  });

  it('Return to menu from Game Over resets cleanly into paused scenario menu with zero leaks', () => {
    const scenario = createDepthTestScenario({
      seabedPreset: 'deep',
      seabedDepthM: 450,
      reliefScale: 0,
      startingDepthM: 200,
      initialHullIntegrity: 0.85,
      vesselSeed: 42,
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

    const totalFrames = Math.ceil((GAME_OVER_CINEMATIC_S + GAME_OVER_FADE_S + 0.5) * 60);
    scheduler.frames(totalFrames, FRAME_MS);

    const gameOverDialog = uiRoot.querySelector<HTMLDialogElement>('dialog.gameover-dialog')!;
    expect(gameOverDialog.open).toBe(true);

    gameOverDialog.close('menu');
    scheduler.frames(4, FRAME_MS);

    expect(app.session!.snapshot.paused).toBe(true);
    const pauseDialog = uiRoot.querySelector<HTMLDialogElement>('dialog.pause-menu')!;
    expect(pauseDialog.open).toBe(true);
    expect(engine.scenes.length).toBe(1);
    expect(onFatalError).not.toHaveBeenCalled();
  });
});
