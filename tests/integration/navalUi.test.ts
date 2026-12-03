// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

const FRAME_MS = 1000 / 60;

function key(type: 'keydown' | 'keyup', code: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(event);
  return event;
}

describe('naval command interface (NullEngine)', () => {
  let engine: NullEngine;
  let scheduler: FakeScheduler;
  let app: GameApp;

  const tap = (code: string, init: KeyboardEventInit = {}): void => {
    key('keydown', code, init);
    scheduler.frames(3, FRAME_MS);
    key('keyup', code, init);
    scheduler.frames(1, FRAME_MS);
  };
  const session = () => app.session!;

  beforeEach(() => {
    localStorage.clear();
    engine = new NullEngine();
    scheduler = new FakeScheduler();
    document.body.innerHTML = '<canvas id="scene" tabindex="0"></canvas><div id="ui"></div>';
    app = new GameApp({
      engine,
      uiRoot: document.getElementById('ui')!,
      focusTarget: document.querySelector('canvas')!,
      scheduler,
      attachCameraControls: false,
      onFatalError: vi.fn<(error: unknown) => void>(),
    });
    scheduler.frame(0);
  });

  afterEach(() => {
    app.dispose();
    engine.dispose();
    document.body.innerHTML = '';
  });

  it('renders the command strip with eleven stations, three instruments and live readouts', () => {
    expect(document.querySelectorAll('.station-selector button')).toHaveLength(11);
    for (const gauge of ['speed', 'heading', 'depth']) {
      expect(document.querySelector(`[data-gauge="${gauge}"] .dial`)).not.toBeNull();
    }
    expect(document.querySelector('[data-hud="dive-state"]')).toBeNull();
    expect(document.querySelector('[data-hud="camera"]')).toBeNull();
    expect(document.querySelector('[data-hud="pause-button"]')).not.toBeNull();
  });

  it('switches stations with F-keys; Esc closes the station before opening the menu', () => {
    tap('F5');
    expect(session().station).toBe('chart');
    expect(document.querySelector('.chart-panel')).not.toBeNull();
    tap('Escape');
    expect(session().station).toBe('command');
    expect(session().snapshot.paused).toBe(false);
    expect(document.querySelector('dialog')!.open).toBe(false);
    tap('F3');
    expect(session().station).toBe('periscope');
    expect(session().cameraMode).toBe('periscope');
    expect(session().scene.activeCamera?.name).toBe('stationCamera');
    // Shared periscope optical system is mounted and active in periscope station.
    const periscopeEl = document.querySelector<HTMLElement>('[data-periscope-optics]');
    expect(periscopeEl).not.toBeNull();
    expect(periscopeEl?.dataset['context']).toBe('gameplay');
    expect(periscopeEl?.dataset['iris']).toBe('open');
    // Switching to bridge hides the shared periscope view with zero optical leakage.
    tap('F4');
    expect(session().station).toBe('bridge');
    expect(document.querySelector<HTMLElement>('[data-periscope-optics]')?.dataset['iris']).toBe(
      'hidden',
    );
    tap('F2');
    expect(session().cameraMode).toBe('orbit');
    expect(document.querySelector('[data-periscope-optics]')).toBeNull();
    tap('Escape');
    expect(session().snapshot.paused).toBe(true);
    expect(document.querySelector('dialog')!.open).toBe(true);
  });

  it('toggles station menus and views closed when pressing their shortcut key a second time', () => {
    // Hydrophone (H)
    tap('KeyH');
    expect(session().station).toBe('hydrophone');
    expect(document.querySelector('.panel-hydrophone')).not.toBeNull();
    tap('KeyH');
    expect(session().station).toBe('command');
    expect(document.querySelector('.panel-hydrophone')).toBeNull();

    // Chart (M / F5), Weapons (F6), Crew (F7)
    tap('KeyM');
    expect(session().station).toBe('chart');
    tap('KeyM');
    expect(session().station).toBe('command');

    tap('F6');
    expect(session().station).toBe('weapons');
    tap('F6');
    expect(session().station).toBe('command');

    tap('F7');
    expect(session().station).toBe('crew');
    tap('F7');
    expect(session().station).toBe('command');

    // Log tabs: F8 (orders) and K (journal) switch between tabs and close on repeat press
    tap('F8');
    expect(session().station).toBe('log');
    tap('KeyK');
    expect(session().station).toBe('log');
    tap('KeyK');
    expect(session().station).toBe('command');

    tap('F8');
    expect(session().station).toBe('log');
    tap('F8');
    expect(session().station).toBe('command');

    // Optics views: Periscope (F3) and Bridge (F4)
    tap('F3');
    expect(session().station).toBe('periscope');
    tap('F3');
    expect(session().station).toBe('command');

    tap('F4');
    expect(session().station).toBe('bridge');
    tap('F4');
    expect(session().station).toBe('command');

    // Help (F1) toggles, and pressing a station key while Help is open closes Help to show that station
    tap('F1');
    expect(document.querySelector('.panel-help')).not.toBeNull();
    tap('F1');
    expect(document.querySelector('.panel-help')).toBeNull();

    tap('F1');
    expect(document.querySelector('.panel-help')).not.toBeNull();
    tap('KeyH');
    expect(document.querySelector('.panel-help')).toBeNull();
    expect(session().station).toBe('hydrophone');
    tap('KeyH');
    expect(session().station).toBe('command');
  });

  it('C keeps toggling the free camera; WASD then moves the camera, not the boat', () => {
    tap('KeyC');
    expect(session().station).toBe('external');
    expect(session().cameraMode).toBe('freeRoam');
    tap('KeyS', { shiftKey: true }); // would be "surface" in the command room
    tap('KeyW');
    expect(session().snapshot.submarine.targetSpeedMps).toBe(0);
    tap('KeyC');
    expect(session().station).toBe('command');
  });

  it('telegraph keys and depth chords issue orders through the simulation', () => {
    tap('Digit3');
    expect(session().snapshot.submarine.targetSpeedMps).toBeGreaterThan(0);
    tap('KeyD', { shiftKey: true });
    expect(session().snapshot.submarine.targetDepthM).toBe(30);
    expect(session().snapshot.submarine.targetHeadingDeg).toBe(90); // not a starboard step
    tap('KeyS', { shiftKey: true });
    expect(session().snapshot.submarine.targetDepthM).toBe(0);
  });

  it('shows the rudder and helm from the simulation and follows a route plotted on the chart', () => {
    const needle = document.querySelector<SVGGElement>('[data-hud="rudder"] .needle')!;
    expect(needle).not.toBeNull();
    const helm = document.querySelector<HTMLElement>('[data-hud="helm"]')!;
    expect(helm.dataset['mode']).toBe('course');
    expect(helm.textContent).toContain('090°');
    tap('Period');
    scheduler.frames(60, FRAME_MS);
    expect(session().snapshot.submarine.steering?.rudderAngleDeg).toBeGreaterThan(0);
    expect(needle.style.transform).toMatch(/rotate\(\d/);
    expect(helm.dataset['mode']).toBe('manual');

    tap('Digit3');
    tap('F5');
    const button = (label: string): HTMLButtonElement =>
      [...document.querySelectorAll<HTMLButtonElement>('.chart-tools button')].find((b) =>
        b.textContent?.includes(label),
      )!;
    const follow = button('Follow route');
    expect(follow.disabled).toBe(true);
    button('Waypoint').click();
    const chart = document.querySelector<SVGSVGElement>('.chart-svg')!;
    // happy-dom gives SVG elements no layout: give the chart a size.
    Object.defineProperty(chart, 'clientWidth', { value: 400 });
    Object.defineProperty(chart, 'clientHeight', { value: 300 });
    scheduler.frames(1, FRAME_MS);
    for (const [x, y] of [
      [40, 0],
      [80, -40],
    ]) {
      chart.dispatchEvent(
        new PointerEvent('pointerdown', { clientX: x, clientY: y, bubbles: true, button: 0 }),
      );
      chart.dispatchEvent(new PointerEvent('pointerup', { clientX: x, clientY: y, bubbles: true }));
    }
    scheduler.frames(2, FRAME_MS);
    expect(session().snapshot.submarine.route?.waypoints).toHaveLength(2);
    expect(session().snapshot.submarine.route?.engaged).toBe(false);

    follow.click();
    scheduler.frames(30, FRAME_MS);
    expect(session().snapshot.submarine.route).toMatchObject({ engaged: true, activeIndex: 0 });
    expect(follow.getAttribute('aria-pressed')).toBe('true');
    expect(helm.dataset['mode']).toBe('route');
    expect(helm.textContent).toContain('WP1/2');
    expect(document.querySelector('.chart-legend')!.textContent).toMatch(
      /WP1 \d{3}° · .* to go · ETA/,
    );

    follow.click();
    scheduler.frames(2, FRAME_MS);
    expect(session().snapshot.submarine.route?.engaged).toBe(false);
    expect(helm.dataset['mode']).toBe('course');
  });

  it('` cycles the developer readouts and the navigation vectors, hidden by default', () => {
    const overlay = document.querySelector<HTMLElement>('.debug-overlay')!;
    expect(overlay.hidden).toBe(true);
    const gizmos = () => engine.scenes[0]!.getMeshByName('navigationGizmos');
    expect(gizmos()).toBeNull(); // nothing is built until asked for
    tap('Digit5');
    tap('Backquote');
    scheduler.frames(60, FRAME_MS);
    expect(overlay.hidden).toBe(false);
    expect(overlay.textContent).toContain('— navigation —');
    expect(overlay.textContent).toMatch(/thrust {5}\d+\.\d kN/);
    expect(gizmos()).toBeNull();

    tap('Backquote');
    scheduler.frames(30, FRAME_MS);
    const mesh = gizmos()!;
    expect(mesh.isEnabled()).toBe(true);
    const sub = session().snapshot.submarine;
    const p = mesh.getVerticesData('position')!;
    expect(p.every(Number.isFinite)).toBe(true);
    // Velocity arrow starts on the boat and points along its heading (90° = +X).
    expect(p[0]).toBeCloseTo(sub.positionM.x, 0);
    expect(p[3]! - p[0]!).toBeGreaterThan(0);
    // Thrust arrow starts at the screws, astern of the boat.
    expect(p[6]!).toBeLessThan(sub.positionM.x);

    tap('Backquote');
    expect(overlay.hidden).toBe(true);
    expect(mesh.isEnabled()).toBe(false);
  });

  it('Backspace pauses without the menu; time compression runs more simulated time', () => {
    tap('Backspace');
    expect(session().snapshot.paused).toBe(true);
    expect(document.querySelector('dialog')!.open).toBe(false);
    tap('Backspace');
    expect(session().snapshot.paused).toBe(false);

    const t0 = session().snapshot.timeS;
    scheduler.frames(60, FRAME_MS);
    const realRate = session().snapshot.timeS - t0;
    tap('Equal');
    tap('Equal');
    expect(session().timeScale).toBe(4);
    const t1 = session().snapshot.timeS;
    scheduler.frames(60, FRAME_MS);
    // One real second at x4 is four simulated seconds (within one fixed tick).
    expect(Math.abs(session().snapshot.timeS - t1 - 4)).toBeLessThanOrEqual(1 / 30 + 1e-9);
    expect(realRate).toBeLessThanOrEqual(1 + 1e-9);
    tap('Minus');
    expect(session().timeScale).toBe(2);
  });

  it('clears the bridge when the boat dives and refuses it while submerged', () => {
    tap('F4');
    expect(session().station).toBe('bridge');
    tap('KeyX'); // alarm dive
    scheduler.frames(30, FRAME_MS);
    expect(session().station).toBe('command');
    expect(document.querySelector('[data-station="bridge"]')!.hasAttribute('disabled')).toBe(true);
    tap('F4');
    expect(session().station).toBe('command');
    expect(document.querySelector('.ui-layer, #ui')!.getAttribute('data-illumination')).toBe(
      'emergency',
    );
  });

  it('logs crew reports with timestamps and folds nothing that did not happen', () => {
    tap('KeyG');
    scheduler.frames(60 * 4, FRAME_MS);
    const entries = [...document.querySelectorAll('.comms-entry')].map((e) => e.textContent ?? '');
    expect(entries.some((text) => text.includes('Opening outer doors'))).toBe(true);
    expect(entries.some((text) => text.includes('Outer doors open'))).toBe(true);
    expect(entries.every((text) => /^\d\d:\d\d:\d\d/.test(text))).toBe(true);
  });

  it('on-screen controls dispatch the same actions as the keyboard', () => {
    document.querySelector<HTMLButtonElement>('[data-hud="periscope"]')!.click();
    scheduler.frames(2, FRAME_MS);
    expect(session().snapshot.submarine.periscopeRaised).toBe(true);
    const sector = document.querySelector<SVGPathElement>(
      '[data-gauge="speed"] .sector[data-index="9"]',
    )!;
    sector.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    scheduler.frames(2, FRAME_MS);
    expect(session().snapshot.submarine.propulsion?.engineOrder).toBe('aheadFlank');
  });

  it('separates Free Roam camera toolbar, station nav and hints, and supports cinematic exit', () => {
    const camBar = document.querySelector<HTMLElement>('[data-hud="camera-controls"]')!;
    const ctxRow = document.querySelector<HTMLElement>('[data-hud="context"]')!;
    const hudRoot = document.querySelector<HTMLElement>('[data-testid="hud"]')!;
    expect(camBar.hidden).toBe(true);
    expect(ctxRow.hidden).toBe(false);

    // Click External station button -> activates Free Roam and reveals camera toolbar only.
    document.querySelector<HTMLButtonElement>('[data-station="external"]')!.click();
    scheduler.frames(2, FRAME_MS);
    expect(session().cameraMode).toBe('freeRoam');
    expect(camBar.hidden).toBe(false);
    expect(ctxRow.hidden).toBe(true);
    expect(hudRoot.dataset['mode']).toBe('minimal');

    // Click Cinematic button -> hides non-essential HUD while preserving exit button.
    camBar.querySelector<HTMLButtonElement>('[data-camera-action="cinematic"]')!.click();
    scheduler.frames(2, FRAME_MS);
    expect(hudRoot.dataset['mode']).toBe('hidden');
    const restoreBtn = document.querySelector<HTMLButtonElement>('[data-hud="cinematic-exit"]')!;
    restoreBtn.click();
    scheduler.frames(2, FRAME_MS);
    expect(hudRoot.dataset['mode']).toBe('minimal');

    // Click Exit camera button -> returns to command room and hides camera toolbar.
    camBar.querySelector<HTMLButtonElement>('[data-camera-action="exit"]')!.click();
    scheduler.frames(2, FRAME_MS);
    expect(session().station).toBe('command');
    expect(camBar.hidden).toBe(true);
    expect(ctxRow.hidden).toBe(false);
  });

  it('toggles telegraph/speedometer, compass/rudder and Tiefenmesser precision/deep scales with dive controls', () => {
    const speedGauge = document.querySelector<HTMLElement>('[data-gauge="speed"]')!;
    const headingGauge = document.querySelector<HTMLElement>('[data-gauge="heading"]')!;
    const depthGauge = document.querySelector<HTMLElement>('[data-gauge="depth"]')!;

    // 1. Telegraph <-> Speedometer
    expect(speedGauge.dataset['mode']).toBe('telegraph');
    speedGauge.querySelector<HTMLButtonElement>('[data-hud="mode-toggle"]')!.click();
    expect(speedGauge.dataset['mode']).toBe('speedometer');
    speedGauge.querySelector<HTMLButtonElement>('[data-hud="mode-toggle"]')!.click();
    expect(speedGauge.dataset['mode']).toBe('telegraph');

    // 2. Compass <-> Rudder and direct amidships control
    expect(headingGauge.dataset['mode']).toBe('compass');
    headingGauge.querySelector<HTMLButtonElement>('[data-hud="mode-toggle"]')!.click();
    expect(headingGauge.dataset['mode']).toBe('rudder');
    tap('Period');
    scheduler.frames(40, FRAME_MS);
    expect(session().snapshot.submarine.steering?.rudderOrderDeg).toBeGreaterThan(0);
    headingGauge
      .querySelector<SVGGElement>('.rudder-center-hit')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    scheduler.frames(2, FRAME_MS);
    expect(session().snapshot.submarine.steering?.rudderOrderDeg).toBe(0);

    // 3. Tiefenmesser Deep (0-200 m) <-> Precision (0-25 m) and out-of-range quick-switch
    expect(depthGauge.dataset['mode']).toBe('deep');
    depthGauge.querySelector<HTMLButtonElement>('[data-hud="mode-toggle"]')!.click();
    expect(depthGauge.dataset['mode']).toBe('precision');

    // Order dive to 30 m via physical dive push-button: active state updates and OOR badge appears
    const diveBtn = document.querySelector<HTMLButtonElement>('[data-dive-order="dive"]')!;
    diveBtn.click();
    scheduler.frames(2, FRAME_MS);
    expect(session().snapshot.submarine.targetDepthM).toBe(30);
    expect(diveBtn.getAttribute('aria-pressed')).toBe('true');

    const oorBadge = depthGauge.querySelector<HTMLButtonElement>('[data-hud="depth-oor"]')!;
    expect(oorBadge.hidden).toBe(false);
    oorBadge.click();
    expect(depthGauge.dataset['mode']).toBe('deep');
    expect(oorBadge.hidden).toBe(true);

    // Emergency alarm dive activates crashDive button; surface restores surface button
    const alarmBtn = document.querySelector<HTMLButtonElement>('[data-dive-order="crashDive"]')!;
    alarmBtn.click();
    scheduler.frames(2, FRAME_MS);
    expect(session().snapshot.submarine.dive.emergency).toBe(true);
    expect(alarmBtn.getAttribute('aria-pressed')).toBe('true');

    const surfaceBtn = document.querySelector<HTMLButtonElement>('[data-dive-order="surface"]')!;
    surfaceBtn.click();
    scheduler.frames(2, FRAME_MS);
    expect(session().snapshot.submarine.targetDepthM).toBe(0);
    expect(surfaceBtn.getAttribute('aria-pressed')).toBe('true');
  });
});
