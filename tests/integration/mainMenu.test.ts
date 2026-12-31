// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { MENU_THEME } from '../../src/audio/audioConfig.ts';
import { MENU_SCORE } from '../../src/core/menuTiming.ts';
import { TITLE_TIMING } from '../../src/ui/mainMenu.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';
import { ListenerTracker } from '../helpers/listenerTracker.ts';

const FRAME_MS = 1000 / 60;
const FIRST_REVEAL_MS = Math.round((MENU_SCORE.firstBeatS + MENU_SCORE.pullbackS) * 1000);

describe('GameApp title screen (NullEngine)', () => {
  let tracker: ListenerTracker;
  let engine: NullEngine;
  let scheduler: FakeScheduler;
  let uiRoot: HTMLElement;
  let app: GameApp | null;
  const onFatalError = vi.fn<(error: unknown) => void>();

  beforeEach(() => {
    vi.useFakeTimers();
    tracker = new ListenerTracker();
    tracker.install();
    engine = new NullEngine();
    scheduler = new FakeScheduler();
    document.body.innerHTML = '<canvas id="scene" tabindex="0"></canvas><div id="ui"></div>';
    uiRoot = document.getElementById('ui')!;
    app = new GameApp({
      engine,
      uiRoot,
      focusTarget: document.querySelector('canvas')!,
      scheduler,
      attachCameraControls: false,
      mainMenu: true,
      onFatalError,
    });
  });

  afterEach(() => {
    app?.dispose();
    engine.dispose();
    tracker.uninstall();
    document.body.innerHTML = '';
    onFatalError.mockReset();
    vi.useRealTimers();
  });

  it('opens the guide and releases the school panel and listeners on exit', async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    vi.advanceTimersByTime(FIRST_REVEAL_MS);
    const click = (selector: string) =>
      document.querySelector<HTMLButtonElement>(selector)!.click();
    click('[data-action="guide"]');
    expect(app!.mainMenu!.settingsPanel.activeCategory).toBe('controls');
    app!.mainMenu!.settingsPanel.cancelAndClose();
    click('[data-action="school"]');
    vi.advanceTimersByTime(TITLE_TIMING.departS * 1000);
    scheduler.frames(3, FRAME_MS);
    expect(app!.session!.snapshot.ships).toHaveLength(0);
    click('.school [value="options"]');
    click('.school [value="phase3"]');
    await Promise.resolve();
    scheduler.frames(3, FRAME_MS);
    expect(app!.session!.snapshot.ships).toHaveLength(1);
    expect(document.querySelectorAll('.school')).toHaveLength(1);
    app!.dispose();
    expect(document.querySelector('.school,.school-lit')).toBeNull();
    expect(tracker.active()).toEqual([]);
    localStorage.removeItem('grey-wolves.school.v1');
  });
  function beginPatrol(): void {
    vi.advanceTimersByTime(FIRST_REVEAL_MS);
    document.querySelector<HTMLButtonElement>('.title-item[data-action="start"]')!.click();
    vi.advanceTimersByTime(TITLE_TIMING.departS * 1000);
    scheduler.frames(2, FRAME_MS);
  }

  it('launches Wolfpack from the dossier, tracks a radio fix and releases the fleet on restart', () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    vi.advanceTimersByTime(FIRST_REVEAL_MS);
    document.querySelector<HTMLButtonElement>('[data-action="missions"]')!.click();
    document.querySelector<HTMLButtonElement>('.mission-tabs [value="wolfpack"]')!.click();
    document
      .querySelector<HTMLButtonElement>(
        'article:not([hidden]) [data-action="deploy"][value="wolfpack"]',
      )!
      .click();
    vi.advanceTimersByTime(TITLE_TIMING.departS * 1000);
    scheduler.frames(6, FRAME_MS);
    const original = app!.session!;
    expect(original.snapshot.ships).toHaveLength(50);
    expect(original.snapshot.convoyContacts?.[0]?.status).toBe('radio');
    expect(original.lighting).toBe('night');
    expect(document.querySelector('.time-clock-value')?.textContent).toBe('23:15:00');
    expect(document.querySelector<HTMLElement>('[data-hud="contact-status"]')?.hidden).toBe(true);
    expect(original.scene.meshes.length).toBeLessThan(500);
    const shipId = original.snapshot.ships[0]!.id;
    expect(original.scene.getMeshByName('convoy_' + shipId)).not.toBeNull();
    original.issue({ type: 'debugSetVessel', shipId, integrity: 0 });
    scheduler.frames(4, FRAME_MS);
    expect(original.scene.getMeshByName('convoy_' + shipId)).toBeNull();
    expect(original.scene.getMeshByName('merchantShip')).not.toBeNull();
    expect(original.scene.getMeshByName(shipId + '_navStbd')).toBeNull();
    app!.restart();
    scheduler.frames(4, FRAME_MS);
    expect(original.scene.isDisposed).toBe(true);
    expect(engine.scenes).toHaveLength(1);
    expect(app!.session!.snapshot.ships).toHaveLength(50);
    expect(onFatalError).not.toHaveBeenCalled();
    app!.dispose();
    expect(scheduler.pendingCount).toBe(0);
    expect(engine.scenes).toHaveLength(0);
  });

  it('starts a mission, debriefs, retries and returns to a clean selection and sandbox', () => {
    const click = (selector: string) =>
      document.querySelector<HTMLButtonElement>(selector)!.click();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    vi.advanceTimersByTime(FIRST_REVEAL_MS);
    click('[data-action="missions"]');
    click('[data-action="deploy"]');
    vi.advanceTimersByTime(TITLE_TIMING.departS * 1000);
    scheduler.frames(4, FRAME_MS);
    expect(app!.session!.snapshot.ships).toHaveLength(14);
    expect(document.querySelectorAll('.mission-watch')).toHaveLength(1);
    const original = app!.session!;
    expect(original.lighting).toBe('sunset');
    expect(document.body.textContent).toContain('BdU: convoy HX 114');
    const tankers = original.snapshot.ships.filter((s) => s.variant === 'tanker');
    expect(tankers).toHaveLength(2);
    expect(
      original.scene.getMeshByName('merchantShip_' + tankers[0]!.id + '_manifold'),
    ).not.toBeNull();
    original.issue({ type: 'debugRemoveVessel', shipId: original.snapshot.ships[0]!.id });
    for (const ship of original.snapshot.ships.slice(1))
      original.issue({ type: 'debugRemoveVessel', shipId: ship.id });
    scheduler.frames(6, FRAME_MS);
    expect(document.querySelector('.mission-report[open]')).not.toBeNull();
    click('[data-mission="retry"]');
    expect(original.scene.isDisposed).toBe(true);
    expect(app!.session!.snapshot.ships).toHaveLength(14);
    expect(document.querySelectorAll('.mission-watch')).toHaveLength(1);
    for (const ship of app!.session!.snapshot.ships)
      app!.session!.issue({ type: 'debugRemoveVessel', shipId: ship.id });
    scheduler.frames(6, FRAME_MS);
    click('[data-mission="selection"]');
    vi.advanceTimersByTime(1200);
    expect(app!.mainMenu!.openPanel).toBe('missions');
    expect(document.querySelector('.mission-watch')).toBeNull();
    click('[data-panel="missions"] [data-action="back"]');
    beginPatrol();
    expect(app!.session!.snapshot.ships).toHaveLength(2);
    expect(app!.session!.lighting).toBe('night');
    expect(onFatalError).not.toHaveBeenCalled();
    app!.dispose();
    expect(scheduler.pendingCount).toBe(0);
    expect(engine.scenes).toHaveLength(0);
  });

  it('opens on the periscope merchant hunt with the 3D menu scene and no patrol or HUD yet', () => {
    expect(app!.session).toBeNull();
    expect(app!.mainMenu?.phase).toBe('gate');
    expect(app!.mainMenu?.cinematicState).toBe('PERISCOPE_IDLE');
    expect(app!.menuScene).not.toBeNull();
    expect(app!.menuScene?.activeSubject).toBe('merchant');
    expect(app!.mainMenu?.element.dataset['backdrop']).toBe('3d');
    expect(engine.scenes.length).toBe(1);
    expect(scheduler.pendingCount).toBe(1);
    expect(document.querySelector('.hud')).toBeNull();
  });

  it('starts the main theme on load without restarting it when engaging the gate', () => {
    const playedSrcs: string[] = [];
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      playedSrcs.push(this.src);
      Object.defineProperty(this, 'paused', { value: false, configurable: true });
      return Promise.resolve();
    });

    app!.dispose();
    app = new GameApp({
      engine,
      uiRoot,
      focusTarget: document.querySelector('canvas')!,
      scheduler,
      attachCameraControls: false,
      mainMenu: true,
      onFatalError,
    });

    const themePlaysOnLoad = playedSrcs.filter((src) => src.includes(MENU_THEME.file));
    expect(themePlaysOnLoad).toHaveLength(1);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    const themePlaysAfterEngage = playedSrcs.filter((src) => src.includes(MENU_THEME.file));
    expect(themePlaysAfterEngage).toHaveLength(1);

    playSpy.mockRestore();
  });

  it('hides the merchant-to-submarine switch in the transition, disposes the menu scene on patrol start and lifts cleanly', () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(app!.mainMenu?.phase).toBe('menu');
    expect(app!.mainMenu?.cinematicState).toBe('CINEMATIC_TRANSITION');
    expect(app!.menuScene?.activeSubject).toBe('merchant');

    const cutMs = Math.round((MENU_SCORE.firstBeatS - MENU_SCORE.cutLeadS) * 1000);
    vi.advanceTimersByTime(cutMs - 1);
    expect(app!.menuScene?.activeSubject).toBe('merchant');
    vi.advanceTimersByTime(1);
    expect(app!.menuScene?.activeSubject).toBe('submarine');
    expect(app!.menuScene?.cinematicState).toBe('SUBMARINE_REVEAL');

    vi.advanceTimersByTime(FIRST_REVEAL_MS - cutMs);
    expect(app!.mainMenu?.cinematicState).toBe('MAIN_MENU_IDLE');
    expect(app!.menuScene?.cinematicState).toBe('MAIN_MENU_IDLE');

    document.querySelector<HTMLButtonElement>('.title-item[data-action="start"]')!.click();
    vi.advanceTimersByTime(TITLE_TIMING.departS * 1000);
    scheduler.frames(2, FRAME_MS);
    expect(app!.menuScene).toBeNull();
    expect(app!.session).not.toBeNull();
    const patrol = app!.session!;
    expect(patrol.lighting).toBe('night');
    for (const preset of ['night', 'day', 'night'] as const) {
      patrol.setLighting(preset);
      for (const name of ['skyMaterial', 'oceanMaterial']) {
        const material = patrol.scene.getMaterialByName(name);
        expect.assert(material instanceof ShaderMaterial);
        expect(material.options.defines.includes('MOONLIGHT true')).toBe(preset === 'night');
      }
    }
    // Only the patrol scene exists; the menu scene was disposed before patrol creation.
    expect(engine.scenes.length).toBe(1);
    expect(app!.mainMenu?.phase).toBe('lifting');
    vi.advanceTimersByTime((TITLE_TIMING.liftHoldS + TITLE_TIMING.liftS) * 1000);
    expect(document.querySelector('.title-screen')).toBeNull();
    expect(onFatalError).not.toHaveBeenCalled();
  });

  it('switches to the lightweight 2D fallback on low quality and restores 3D on high', () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    vi.advanceTimersByTime(FIRST_REVEAL_MS);
    document.querySelector<HTMLButtonElement>('.title-item[data-action="options"]')!.click();
    document.querySelector<HTMLButtonElement>('[data-category="graphics"]')!.click();

    document
      .querySelector<HTMLButtonElement>('[data-setting="quality"] [data-value="low"]')!
      .click();
    document.querySelector<HTMLButtonElement>('[data-settings-action="apply"]')!.click();
    expect(app!.menuScene).toBeNull();
    expect(engine.scenes.length).toBe(0);
    expect(app!.mainMenu?.element.dataset['backdrop']).toBe('fallback');

    document
      .querySelector<HTMLButtonElement>('[data-setting="quality"] [data-value="high"]')!
      .click();
    document.querySelector<HTMLButtonElement>('[data-settings-action="apply"]')!.click();
    expect(app!.menuScene).not.toBeNull();
    expect(engine.scenes.length).toBe(1);
    expect(app!.mainMenu?.element.dataset['backdrop']).toBe('3d');
  });

  it('returns from the pause menu to the title screen without leaks', () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    const baseline = tracker.active().length;
    for (let i = 0; i < 3; i++) {
      beginPatrol();
      vi.advanceTimersByTime((TITLE_TIMING.liftHoldS + TITLE_TIMING.liftS) * 1000);
      for (const type of ['keydown', 'keyup'] as const) {
        document.body.dispatchEvent(new KeyboardEvent(type, { code: 'Escape', bubbles: true }));
        scheduler.frames(2, FRAME_MS);
      }
      const pause = document.querySelector<HTMLDialogElement>('.pause-menu')!;
      expect(pause.open).toBe(true);
      const mainMenuBtn = pause.querySelector<HTMLButtonElement>('[data-menu="main-menu"]')!;
      expect(mainMenuBtn).not.toBeNull();
      const confirm = document.querySelector<HTMLDialogElement>('.pause-confirm')!;
      mainMenuBtn.click();
      expect(confirm.open).toBe(true);
      confirm.querySelector<HTMLButtonElement>('[data-confirm="cancel"]')!.click();
      expect(confirm.open).toBe(false);
      expect(pause.open).toBe(true);
      expect(app!.session).not.toBeNull();

      mainMenuBtn.click();
      confirm.querySelector<HTMLButtonElement>('[data-confirm="confirm"]')!.click();
      expect(app!.session).toBeNull();
      expect(app!.menuScene).not.toBeNull();
      // Returning carries a gesture: no gate, straight to the menu.
      expect(app!.mainMenu?.phase).toBe('menu');
    }
    expect(engine.scenes.length).toBe(1);
    expect(document.querySelectorAll('.title-screen').length).toBe(1);
    expect(document.querySelector('.hud')).toBeNull();
    expect(tracker.active().length).toBe(baseline);
  });

  it('disposing on the title screen removes every scene, frame, element and listener', () => {
    app!.dispose();
    app = null;
    expect(engine.scenes.length).toBe(0);
    expect(scheduler.pendingCount).toBe(0);
    expect(uiRoot.children.length).toBe(0);
    engine.dispose();
    expect(tracker.active()).toEqual([]);
  });
});
