// @vitest-environment happy-dom
import type { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { Ray } from '@babylonjs/core/Culling/ray';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { GameAudio } from '../../src/audio/gameAudio.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { createFlight } from '../../src/simulation/aviation.ts';
import { PATROL_AIR } from '../../src/simulation/aviationConfig.ts';
import { t } from '../../src/i18n/index.ts';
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

  it('renders the training scene with ocean, sky, submarine and static merchant ship', () => {
    const scene = app!.session!.scene;
    const names = scene.meshes.map((m) => m.name);
    expect(names).toEqual(
      expect.arrayContaining(['ocean', 'skyDome', 'submarine', 'merchantShip']),
    );
    expect(scene.activeCamera?.name).toBe('externalCamera');
    expect(engine.scenes.length).toBe(1);
  });

  it('shows a live aircraft, warns the crew, freezes on pause and releases the flight on restart', () => {
    app!.dispose();
    const flight = createFlight(1, 'hudson', { x: 0, z: -480 }, 0, { x: 0, z: 0 });
    app = new GameApp({
      engine,
      uiRoot,
      focusTarget: canvas,
      scheduler,
      attachCameraControls: false,
      onFatalError,
      scenario: {
        ...TRAINING_SCENARIO,
        initialShips: [],
        encounters: [],
        aviation: { ...PATROL_AIR, initialFlights: [flight] },
      },
    });
    scheduler.frame(0);
    scheduler.frames(15, FRAME_MS);
    const session = app.session!;
    expect(session.snapshot.aviation?.contacts).toHaveLength(1);
    expect(uiRoot.textContent).toContain(t('air.enemy'));
    const mesh = session.scene.getMeshByName('hudson')!;
    expect(mesh.isEnabled()).toBe(true);
    const prop = mesh.getChildMeshes()[0]!;
    const initial = prop.rotation.z;
    scheduler.frames(8, FRAME_MS);
    expect(prop.rotation.z).not.toEqual(initial);
    tap('Escape', scheduler);
    const paused = session.snapshot.aviation;
    scheduler.frames(8, FRAME_MS);
    expect(session.snapshot.aviation).toBe(paused);
    app.restart();
    expect(mesh.isDisposed()).toBe(true);
    expect(prop.isDisposed()).toBe(true);
    expect(app.session!.snapshot.aviation?.contacts).toHaveLength(0);
    expect(engine.scenes).toHaveLength(1);
    expect(onFatalError).not.toHaveBeenCalled();
  });

  it('announces accepted keyboard and on-screen orders through the same mixer', () => {
    const play = vi.spyOn(GameAudio.prototype, 'playCommandVoice');
    tap('Comma', scheduler);
    app!.session!.issue({ type: 'setPeriscope', raised: true });
    scheduler.frames(3, FRAME_MS);
    app!.session!.launchTorpedo();
    scheduler.frames(3, FRAME_MS);
    expect(play.mock.calls).toEqual([['port'], ['scopeUp']]);
    expect(onFatalError).not.toHaveBeenCalled();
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
    // First step down from the surface orders periscope depth (keel depth).
    expect(snapshot.submarine.targetDepthM).toBe(13);

    // Ordered values differ from actual ones -> shown with the ORD label.
    expect(gaugeOrder('speed').hidden).toBe(false);
    expect(gaugeOrder('speed').textContent).toContain('5.0 kn');
    expect(gaugeOrder('heading').textContent).toContain('095°');
    expect(gaugeOrder('depth').textContent).toContain('13 m');
    expect(snapshot.diveState).toBe('preparingDive');

    // Run 90 s of game time: actual values converge gradually (AC-02 end to end).
    scheduler.frames(90 * 60, FRAME_MS);
    const later = app!.session!.snapshot.submarine;
    expect(later.speedMps).toBeLessThanOrEqual(later.targetSpeedMps + 1e-9);
    expect(Math.abs(later.depthM - 13)).toBeLessThanOrEqual(0.3);
    expect(Math.abs(later.headingDeg - 95)).toBeLessThan(0.3);
    expect(hudText('[data-gauge="depth"] [data-hud="value"]')).toBe('13 m');
    expect(app!.session!.snapshot.diveState).toBe('submerged');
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

  it('C toggles Free Roam without controlling the submarine, supports underwater flight, and restores the previous camera mode', () => {
    const session = app!.session!;
    const scene = session.scene;
    const skyDome = scene.getMeshByName('skyDome')!;

    expect(session.cameraMode).toBe('orbit');
    // Switch external follow mode to chase with V first so we verify restoring chase on exit.
    tap('KeyV', scheduler);
    expect(session.cameraMode).toBe('chase');

    // Order the submarine forward before entering Free Roam so we verify it keeps running.
    for (let i = 0; i < 4; i++) tap('KeyW', scheduler);
    // Give the shafts and hull time to gather way (the boat has real inertia).
    scheduler.frames(60 * 30, FRAME_MS);
    const orderedSpeedBefore = session.snapshot.submarine.targetSpeedMps;
    const orderedHeadingBefore = session.snapshot.submarine.targetHeadingDeg;
    const orderedDepthBefore = session.snapshot.submarine.targetDepthM;
    const subXBefore = session.snapshot.submarine.positionM.x;

    tap('KeyC', scheduler);
    expect(session.cameraMode).toBe('freeRoam');
    expect(scene.activeCamera?.name).toBe('freeRoamCamera');
    expect(document.querySelector<HTMLElement>('[data-hud="camera-controls"]')?.hidden).toBe(false);
    expect(hudText('[data-hud="camera-controls"]')).toContain('Free Roam');
    expect(hudText('[data-hud="camera-controls"]')).toContain('Exit');
    expect(hudText('[data-hud="hints"]')).toContain('Move');
    expect(hudText('[data-hud="hints"]')).not.toContain('Exit');

    const startY = scene.activeCamera!.position.y;
    // Hold Q (descend) and W (forward) in Free Roam: camera moves underwater, submarine orders stay untouched!
    key('keydown', 'KeyQ');
    key('keydown', 'KeyW');
    scheduler.frames(90, FRAME_MS);
    key('keyup', 'KeyQ');
    key('keyup', 'KeyW');
    scheduler.frames(2, FRAME_MS);

    expect(scene.activeCamera!.position.y).toBeLessThan(startY - 10);
    expect(scene.activeCamera!.position.y).toBeLessThan(-2);
    expect(skyDome.isEnabled()).toBe(false); // underwater atmosphere active
    expect((scene.activeCamera as FreeCamera).rotation.z).toBe(0); // zero camera roll

    // Submarine kept moving on its prior orders without accepting camera WASD/QE inputs.
    expect(session.snapshot.submarine.positionM.x).toBeGreaterThan(subXBefore + 0.1);
    expect(session.snapshot.submarine.speedMps).toBeGreaterThan(0.15);
    expect(session.snapshot.submarine.targetSpeedMps).toBe(orderedSpeedBefore);
    expect(session.snapshot.submarine.targetHeadingDeg).toBe(orderedHeadingBefore);
    expect(session.snapshot.submarine.targetDepthM).toBe(orderedDepthBefore);

    // Ascend back above water with E.
    key('keydown', 'KeyE');
    scheduler.frames(120, FRAME_MS);
    key('keyup', 'KeyE');
    scheduler.frames(2, FRAME_MS);
    expect(scene.activeCamera!.position.y).toBeGreaterThan(5);
    expect(skyDome.isEnabled()).toBe(true); // surface atmosphere restored

    // Press C again: restores previous follow camera mode ('chase').
    tap('KeyC', scheduler);
    expect(session.cameraMode).toBe('chase');
    expect(scene.activeCamera?.name).toBe('externalCamera');
  });

  it('G animates all five torpedo doors through opening and closing', () => {
    const session = app!.session!;
    const scene = session.scene;
    const bowSpecs = [
      ['torpedoDoorStarboard', 1],
      ['torpedoDoorPort', -1],
      ['torpedoDoorLowerStarboard', 1],
      ['torpedoDoorLowerPort', -1],
    ] as const;
    const bowDoors = bowSpecs.map(([name, sideSign]) => {
      const node = scene.getTransformNodeByName(`uboat_${name}`)!;
      return { name, node, sideSign, restX: node.position.x, restZ: node.position.z };
    });
    const sternNode = scene.getTransformNodeByName('uboat_torpedoDoorStern')!;
    const allDoorNodes = [...bowDoors.map((d) => d.node), sternNode];
    for (const node of allDoorNodes) expect(node.rotation.y).toBeCloseTo(0);

    const views = [
      new Ray(new Vector3(3, -1.35, 29.95), new Vector3(-1, 0, 0)),
      new Ray(new Vector3(-3, -1.35, 29.95), new Vector3(1, 0, 0)),
      new Ray(new Vector3(3, -2.7, 29.25), new Vector3(-1, 0, 0)),
      new Ray(new Vector3(-3, -2.7, 29.25), new Vector3(1, 0, 0)),
      new Ray(new Vector3(0, -1.77, -36), new Vector3(0, 0, 1)),
    ];
    const hull = scene.getMeshByName('submarine')!;
    const visiblePart = (view: Ray) =>
      scene.pickWithRay(
        Ray.Transform(view, hull.computeWorldMatrix(true)),
        (mesh) => mesh.name.startsWith('uboat') && mesh.isEnabled(),
      )?.pickedMesh?.name;
    for (const [i, view] of views.entries()) {
      expect(visiblePart(view)).toBe(`${allDoorNodes[i]!.name}_paint`);
    }

    tap('KeyC', scheduler);
    tap('KeyG', scheduler);
    scheduler.frames(60, FRAME_MS);
    const openingBowSlides = bowDoors.map((d) => d.restZ - d.node.position.z);
    const openingSternAngle = sternNode.rotation.y;
    expect(session.snapshot.submarine.torpedoDoorState).toBe('OPENING');
    scheduler.frames(120, FRAME_MS);

    // Bow shutters retract compactly aft along the bow plating (low cant, no oversized wing flaps).
    const openBowSlides = bowDoors.map((d) => d.restZ - d.node.position.z);
    for (const [i, d] of bowDoors.entries()) {
      expect(openingBowSlides[i]).toBeGreaterThan(0);
      expect(openBowSlides[i]).toBeGreaterThan(openingBowSlides[i]!);
      expect(openBowSlides[i]).toBeGreaterThan(0.65);
      // Restrained hull-parallel cant (< 5 deg) rather than wide lateral wing rotation.
      expect(Math.abs(d.node.rotation.y)).toBeLessThan(0.1);
      // Hull-hugging lateral shift following the curved bow taper as the full shutter retracts aft.
      expect(Math.abs(d.node.position.x - d.restX)).toBeLessThan(0.36);
    }
    // Stern Tube V circular door swings cleanly with restrained angle (~81 deg).
    const openSternAngle = sternNode.rotation.y;
    expect(openingSternAngle).toBeGreaterThan(0);
    expect(openSternAngle).toBeGreaterThan(openingSternAngle);
    expect(openSternAngle).toBeGreaterThan(1.2);
    expect(openSternAngle).toBeLessThan(1.6);

    for (const view of views) expect(visiblePart(view)).toBe('uboatLod0_palette');

    session.setQuality('medium');
    scheduler.frames(2, FRAME_MS);
    for (const [i, d] of bowDoors.entries()) {
      const distantDoor = scene.getTransformNodeByName(`uboatLod1_${d.name}`)!;
      expect(distantDoor.isEnabled()).toBe(true);
      expect(d.restZ - distantDoor.position.z).toBeCloseTo(openBowSlides[i]!);
    }
    const distantStern = scene.getTransformNodeByName('uboatLod1_torpedoDoorStern')!;
    expect(distantStern.isEnabled()).toBe(true);
    expect(distantStern.rotation.y).toBeCloseTo(openSternAngle);
    for (const view of views) expect(visiblePart(view)).toBe('uboatLod1_palette');
    session.setQuality('high');
    scheduler.frames(2, FRAME_MS);

    tap('KeyG', scheduler);
    scheduler.frames(60, FRAME_MS);
    expect(session.snapshot.submarine.torpedoDoorState).toBe('CLOSING');
    for (const [i, d] of bowDoors.entries()) {
      const slide = d.restZ - d.node.position.z;
      expect(slide).toBeGreaterThan(0);
      expect(slide).toBeLessThan(openBowSlides[i]!);
    }
    expect(sternNode.rotation.y).toBeGreaterThan(0);
    expect(sternNode.rotation.y).toBeLessThan(openSternAngle);
    scheduler.frames(120, FRAME_MS);
    expect(session.snapshot.submarine.torpedoDoorState).toBe('CLOSED');
    for (const [i, d] of bowDoors.entries()) {
      expect(d.node.position.x).toBeCloseTo(d.restX);
      expect(d.node.position.z).toBeCloseTo(d.restZ);
      expect(d.node.rotation.y).toBeCloseTo(0);
      expect(visiblePart(views[i]!)).toBe(`${d.node.name}_paint`);
    }
    expect(sternNode.rotation.y).toBeCloseTo(0);
    expect(visiblePart(views[4]!)).toBe(`${sternNode.name}_paint`);
  });

  it('T launches a visible test torpedo through the opened bow doors, impacts the merchant ship and cleans up', () => {
    const session = app!.session!;
    const scene = session.scene;
    const doorStbd = scene.getTransformNodeByName('uboat_torpedoDoorStarboard')!;
    const doorPort = scene.getTransformNodeByName('uboat_torpedoDoorPort')!;
    const restStbdZ = doorStbd.position.z;
    const restPortZ = doorPort.position.z;

    expect(hudText('[data-hud="torpedo-door"]')).toBe('Tube doors · closed');
    expect(
      document.querySelector<HTMLElement>('[data-hud="torpedo-tube-1"]')?.dataset['state'],
    ).toBe('ready');
    expect(hudText('[data-hud="torpedo-reserve-count"]')).toBe('8');
    expect(doorStbd.rotation.y).toBeCloseTo(0, 6);

    // Launch while closed is rejected.
    tap('KeyT', scheduler);
    expect(session.snapshot.torpedoes.length).toBe(0);
    expect(
      document.querySelector<HTMLElement>('[data-hud="torpedo-tube-1"]')?.dataset['state'],
    ).toBe('ready');
    expect(hudText('[data-hud="torpedo-reserve-count"]')).toBe('8');

    tap('KeyG', scheduler);
    expect(session.snapshot.submarine.torpedoDoorState).toBe('OPENING');
    expect(hudText('[data-hud="torpedo-door"]')).toBe('Tube doors · opening');

    scheduler.frames(60 * 3, FRAME_MS);
    expect(session.snapshot.submarine.torpedoDoorState).toBe('OPEN');
    expect(hudText('[data-hud="torpedo-door"]')).toBe('Tube doors · open');
    expect(restStbdZ - doorStbd.position.z).toBeGreaterThan(0.65);
    expect(restPortZ - doorPort.position.z).toBeGreaterThan(0.65);

    // Launch a test torpedo from Free Roam so we verify end-to-end observation and seamless handoff.
    tap('KeyC', scheduler);
    tap('KeyT', scheduler);
    expect(session.snapshot.torpedoes.length).toBe(1);
    expect(session.snapshot.submarine.torpedoesRemaining).toBe(11);
    expect(
      document.querySelector<HTMLElement>('[data-hud="torpedo-tube-1"]')?.dataset['state'],
    ).toBe('firing');
    expect(scene.getTransformNodeByName('torpedo_1')).not.toBeNull();
    expect(scene.getMeshByName('torpedo_1_uwTrail')).not.toBeNull();
    // Seated warhead nose in Tube I hides on the exact launch frame (no double-mesh overlap).
    expect(scene.getMeshByName('torpedoTubeLoaded_1')?.isEnabled()).toBe(false);

    // Advance until impact against the merchant ship (342 m away with acceleration ramp ~= 22 s).
    for (let i = 0; i < 60 * 28 && session.snapshot.impacts.length === 0; i++) {
      scheduler.frame(FRAME_MS);
    }
    expect(session.snapshot.impacts.length).toBe(1);
    expect(session.snapshot.ships[0]!.damageState).toBe('damaged');
    expect(scene.getTransformNodeByName('torpedo_1')).toBeNull(); // projectile mesh cleaned up
    expect(session.navalExplosions).toBe(1); // layered explosion running
    expect(session.shipPhase('merchant-1')).toBe('DAMAGED'); // one hit: listing, stays afloat
    // Meanwhile Tube I has been reloading from reserve (reserve dropped 8 -> 7).
    expect(
      document.querySelector<HTMLElement>('[data-hud="torpedo-tube-1"]')?.dataset['state'],
    ).toBe('reloading');
    expect(hudText('[data-hud="torpedo-reserve-count"]')).toBe('7');

    // Run past the explosion slot lifetime (~16 s): the pooled slot is released and Tube I finishes its 35 s reload!
    scheduler.frames(60 * 18, FRAME_MS);
    expect(session.navalExplosions).toBe(0);
    expect(session.shipPhase('merchant-1')).toBe('DAMAGED');
    expect(
      document.querySelector<HTMLElement>('[data-hud="torpedo-tube-1"]')?.dataset['state'],
    ).toBe('ready');
    expect(scene.getMeshByName('torpedoTubeLoaded_1')?.isEnabled()).toBe(true);

    // Launch stern Tube V torpedo with R (fires astern, toward -X while heading 090).
    tap('KeyR', scheduler);
    expect(session.snapshot.torpedoes.length).toBe(1);
    expect(session.snapshot.torpedoes[0]!.tubeSide).toBe('stern');
    expect(session.snapshot.torpedoes[0]!.headingDeg).toBe(270);
    expect(session.snapshot.submarine.sternTorpedoesRemaining).toBe(0);
    expect(scene.getTransformNodeByName('torpedo_2')).not.toBeNull();

    // Restarting the patrol resets all four bow tubes to READY and reserve to 8.
    app!.restart();
    scheduler.frames(2, FRAME_MS);
    const restarted = app!.session!.snapshot.submarine.torpedoSystem!;
    expect(restarted.loadedCount).toBe(4);
    expect(restarted.reserveAmmo).toBe(8);
    expect(restarted.launchedCount).toBe(0);
    expect(hudText('[data-hud="torpedo-reserve-count"]')).toBe('8');
    expect(
      document.querySelector<HTMLElement>('[data-hud="torpedo-tube-1"]')?.dataset['state'],
    ).toBe('ready');
  });

  it('P and the HUD toggle raise and lower the periscope manually without depth auto-raise', () => {
    const scene = app!.session!.scene;
    const attackScope = scene.getTransformNodeByName('uboat_attackPeriscope')!;
    const skyScope = scene.getTransformNodeByName('uboat_skyPeriscope')!;
    const restAttackY = attackScope.position.y;
    const restSkyY = skyScope.position.y;
    const periscopeBtn = document.querySelector<HTMLButtonElement>('[data-hud="periscope"]')!;

    expect(periscopeBtn.textContent).toBe('Periscope · down');
    expect(periscopeBtn.getAttribute('aria-pressed')).toBe('false');

    // Diving to periscope depth alone must not auto-raise the periscope.
    tap('KeyE', scheduler);
    scheduler.frames(60 * 90, FRAME_MS);
    expect(Math.abs(app!.session!.snapshot.submarine.depthM - 13)).toBeLessThanOrEqual(0.3);
    expect(app!.session!.snapshot.submarine.periscopeRaised).toBe(false);
    expect(attackScope.position.y).toBeCloseTo(restAttackY, 6);

    // Press P to raise manually: HUD updates and both masts rise smoothly.
    tap('KeyP', scheduler);
    expect(app!.session!.snapshot.submarine.periscopeRaised).toBe(true);
    expect(periscopeBtn.textContent).toBe('Periscope · raising');
    expect(periscopeBtn.getAttribute('aria-pressed')).toBe('true');

    scheduler.frames(60 * 4, FRAME_MS);
    expect(app!.session!.snapshot.submarine.periscopeExtension).toBe(1);
    expect(periscopeBtn.textContent).toBe('Periscope · up');
    expect(attackScope.position.y).toBeGreaterThan(restAttackY + 3.5);
    expect(skyScope.position.y).toBeGreaterThan(restSkyY + 2.0);

    // Click HUD button to retract manually.
    periscopeBtn.click();
    scheduler.frames(3, FRAME_MS);
    expect(app!.session!.snapshot.submarine.periscopeRaised).toBe(false);
    expect(periscopeBtn.textContent).toBe('Periscope · lowering');

    scheduler.frames(60 * 4, FRAME_MS);
    expect(app!.session!.snapshot.submarine.periscopeExtension).toBe(0);
    expect(periscopeBtn.textContent).toBe('Periscope · down');
    expect(attackScope.position.y).toBeCloseTo(restAttackY, 6);
    expect(skyScope.position.y).toBeCloseTo(restSkyY, 6);
  });

  it('switches graphics quality and lighting presets live and preserves them across restart', () => {
    tap('Escape', scheduler);
    const pauseDialog = document.querySelector<HTMLDialogElement>('dialog.pause-menu')!;
    expect(pauseDialog.open).toBe(true);

    // Graphics quality lives in the shared SettingsPanel (Display category).
    pauseDialog.querySelector<HTMLButtonElement>('[data-pause-action="settings"]')!.click();
    const settingsOverlay = document.querySelector<HTMLElement>('[data-panel="options"]')!;
    expect(settingsOverlay.hidden).toBe(false);
    settingsOverlay.querySelector<HTMLButtonElement>('[data-category="graphics"]')!.click();
    const lowBtn = settingsOverlay.querySelector<HTMLButtonElement>(
      '[data-setting="quality"] [data-value="low"]',
    )!;
    lowBtn.click();
    settingsOverlay.querySelector<HTMLButtonElement>('[data-settings-action="apply"]')!.click();
    expect(app!.session!.quality).toBe('low');
    expect(lowBtn.getAttribute('aria-pressed')).toBe('true');
    settingsOverlay.querySelector<HTMLButtonElement>('[data-settings-action="back"]')!.click();
    expect(pauseDialog.open).toBe(true);

    // Environmental lighting lives in the dedicated ScenarioConfigPanel.
    pauseDialog.querySelector<HTMLButtonElement>('[data-pause-action="scenario"]')!.click();
    const scenarioOverlay = document.querySelector<HTMLElement>('[data-panel="scenario-config"]')!;
    expect(scenarioOverlay.hidden).toBe(false);
    const sunsetBtn = scenarioOverlay.querySelector<HTMLButtonElement>(
      '[data-setting="scenario-lighting"] [data-value="sunset"]',
    )!;
    sunsetBtn.click();
    expect(app!.session!.lighting).toBe('sunset');
    expect(sunsetBtn.getAttribute('aria-pressed')).toBe('true');
    scenarioOverlay.querySelector<HTMLButtonElement>('[data-scenario-action="back"]')!.click();
    expect(pauseDialog.open).toBe(true);

    pauseDialog.close('restart');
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
    scheduler.frames(60 * 30, FRAME_MS);
    expect(bowFoam.isEnabled()).toBe(true);
    expect(sternWake.isEnabled()).toBe(true);

    // Dive deep: bow foam fades away below the surface layer.
    for (let i = 0; i < 4; i++) tap('KeyE', scheduler);
    scheduler.frames(60 * 90, FRAME_MS);
    expect(bowFoam.isEnabled()).toBe(false);
  });

  it('dive effects follow the simulated dive: foam and bubbles while going under, none once deep', () => {
    const scene = app!.session!.scene;
    // NullEngine does not animate particles, so assert on the simulation-driven emission.
    const live = (name: string): number =>
      scene.particleSystems.find((system) => system.name === name)?.emitRate ?? -1;
    expect(live('diveFoam')).toBe(0);
    expect(live('diveBubbles')).toBe(0);

    for (let i = 0; i < 6; i++) tap('KeyW', scheduler);
    scheduler.frames(60 * 10, FRAME_MS);
    expect(live('diveFoam')).toBe(0);

    tap('KeyX', scheduler); // alarm dive to the default alarm depth
    expect(app!.session!.snapshot.diveState).toBe('crashDiving');
    let sawFoam = false;
    let sawSpray = false;
    let sawBubbles = false;
    for (let s = 0; s < 40; s++) {
      scheduler.frames(30, FRAME_MS);
      sawFoam ||= live('diveFoam') > 0;
      sawSpray ||= live('diveVentSpray') > 0;
      sawBubbles ||= live('diveBubbles') > 0;
    }
    expect(sawFoam && sawSpray && sawBubbles).toBe(true);

    // Settled deep: every emitter is silent.
    scheduler.frames(60 * 60, FRAME_MS);
    expect(app!.session!.snapshot.diveState).toBe('submerged');
    for (const name of ['diveFoam', 'diveBubbles', 'diveVentSpray', 'diveRunoff']) {
      expect(live(name)).toBe(0);
    }
  });

  it('surfacing pours runoff from the casing and the camera atmosphere follows the camera, not the boat', () => {
    const session = app!.session!;
    const scene = session.scene;
    const runoff = scene.particleSystems.find((system) => system.name === 'diveRunoff')!;
    for (let i = 0; i < 4; i++) tap('KeyW', scheduler);
    tap('KeyX', scheduler);
    scheduler.frames(60 * 70, FRAME_MS);
    expect(session.snapshot.submarine.depthM).toBeGreaterThan(15);
    // Orbit camera above the water while the boat is deep: air atmosphere, sky visible.
    expect(scene.getMeshByName('skyDome')!.isEnabled()).toBe(true);

    for (let i = 0; i < 6; i++) tap('KeyQ', scheduler); // order the surface
    expect(session.snapshot.submarine.targetDepthM).toBe(0);
    let sawRunoff = false;
    for (let s = 0; s < 140 && session.snapshot.diveState !== 'surfaced'; s++) {
      scheduler.frames(60, FRAME_MS);
      sawRunoff ||= runoff.emitRate > 0;
    }
    expect(session.snapshot.diveState).toBe('surfaced');
    expect(sawRunoff).toBe(true);
  });

  it('restarting disposes every dive particle system and texture', () => {
    const count = (): number =>
      app!.session!.scene.particleSystems.filter((system) => system.name.startsWith('dive')).length;
    expect(count()).toBe(5);
    const oldScene = app!.session!.scene;
    app!.session!.dispose();
    expect(oldScene.particleSystems.length).toBe(0);
    expect(oldScene.textures.some((texture) => texture.name.startsWith('dive'))).toBe(false);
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
    expect(document.querySelectorAll('dialog.pause-menu').length).toBe(1);
    expect(document.querySelectorAll('dialog.pause-confirm').length).toBe(1);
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
