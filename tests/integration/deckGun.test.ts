// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { afterEach, describe, expect, it } from 'vitest';
import { GameSession } from '../../src/app/gameSession.ts';
import { ActionState } from '../../src/core/input/actions.ts';
import { SANDBOX_MERCHANT_ID } from '../../src/gameplay/sandboxEncounter.ts';
import { UiPreferenceStore } from '../../src/ui/uiPreferences.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { getLightingConfig } from '../../src/rendering/lighting.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import { Uboat } from '../../src/rendering/uboat/uboat.ts';
import { createPose, interpolatePose } from '../../src/rendering/coordinates.ts';
import {
  computeMountMuzzleWorld,
  DEFAULT_DECK_GUN_CONFIG,
} from '../../src/simulation/artilleryMount.ts';
import { submarinePlatformPose } from '../../src/simulation/navalArtillery.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { Scene } from '@babylonjs/core/scene';
import { ZERO_SEA_MOTION } from '../../src/simulation/waves.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

describe('Deck Gun 8.8 cm SK C/35 sandbox integration (all 12 validation scenarios)', () => {
  const disposables: Array<{ dispose(): void }> = [];

  afterEach(() => {
    while (disposables.length > 0) disposables.pop()?.dispose();
    document.body.innerHTML = '';
  });

  it('switches between both guns, holds Flak fire, releases on exit and clears the platform on a dive', () => {
    const { uiRoot, session, scheduler, input } = mountSession();
    const frames = (n: number) => scheduler.frames(n, 1000 / 30);
    input.press('stationFlak', 'f');
    frames(50);
    expect(session.station).toBe('flak');
    expect(uiRoot.querySelector('.flak-hud')).not.toBeNull();
    input.press('fireDeckGun', 'space');
    frames(24);
    input.release('fireDeckGun', 'space');
    const shots = session.snapshot.submarine.flak!.shotsFired;
    expect(shots).toBeGreaterThan(1);
    frames(12);
    expect(session.snapshot.submarine.flak!.shotsFired).toBe(shots);
    const button = uiRoot.querySelector<HTMLButtonElement>('[data-flak="fire"]')!;
    button.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 6 }));
    frames(20);
    button.dispatchEvent(new PointerEvent('pointerup', { pointerId: 6 }));
    expect(session.snapshot.submarine.flak!.shotsFired).toBeGreaterThan(shots);
    input.press('fireDeckGun', 'space');
    frames(10);
    session.setPaused(true, false);
    frames(4);
    const pausedShots = session.snapshot.submarine.flak!.shotsFired;
    session.setPaused(false, false);
    frames(15);
    expect(session.snapshot.submarine.flak!.shotsFired).toBe(pausedShots);
    input.release('fireDeckGun', 'space');
    input.press('trainRight', 'right');
    frames(30);
    input.release('trainRight', 'right');
    expect(session.snapshot.submarine.flak!.azimuthDeg).toBeGreaterThan(5);
    session.selectStation('deckGun');
    frames(35);
    expect(session.snapshot.submarine.flak!.manned).toBe(false);
    expect(session.snapshot.submarine.deckGun!.manned).toBe(true);
    session.selectStation('flak');
    frames(35);
    expect(session.snapshot.submarine.flak!.azimuthDeg).toBeCloseTo(0);
    session.issue({ type: 'setDepth', depthM: 40, emergency: true });
    frames(5);
    expect(session.station).toBe('command');
    expect(uiRoot.querySelector('.flak-hud')).toBeNull();
  });

  it('isolates the optical sight across toggles, resizes and station changes', () => {
    const { uiRoot, scheduler, session, input } = mountSession();
    const frame = () => scheduler.frames(1, 1000 / 30);
    session.selectStation('deckGun');
    frame();
    const gun = uiRoot.querySelector<HTMLElement>('.deck-gun-hud')!;
    const toggle = gun.querySelector<HTMLButtonElement>('[data-deck-gun="optics-btn"]')!;
    const strip = uiRoot.querySelector('.command-strip');
    expect(strip).not.toBeNull();
    const active = () => uiRoot.hasAttribute('data-gun-optical');
    expect(active()).toBe(false);
    for (const [width, height] of [
      [1920, 1080],
      [2560, 1440],
      [3840, 2160],
      [3840, 1600],
      [390, 844],
      [1024, 768],
    ] as const) {
      Object.defineProperties(gun, {
        clientWidth: { configurable: true, value: width },
        clientHeight: { configurable: true, value: height },
      });
      if (!active()) toggle.click();
      frame();
      expect(active()).toBe(true);
      const ring = gun.querySelector('.reticle-ring')!;
      expect(Number(ring.getAttribute('cx'))).toBe(width / 2);
      expect(Number(ring.getAttribute('cy'))).toBe(height / 2);
      expect(Number(ring.getAttribute('r'))).toBeCloseTo(Math.min(width, height) * 0.42);
    }
    for (const expected of [false, true, false, true]) {
      toggle.click();
      frame();
      expect(active()).toBe(expected);
      expect(toggle.getAttribute('aria-pressed')).toBe(String(expected));
      expect(uiRoot.querySelector('.command-strip')).toBe(strip);
    }
    input.press('toggleHud', 'test');
    input.press('opticZoom', 'test');
    frame();
    expect(active()).toBe(true);
    expect(uiRoot.querySelector('.hud')?.getAttribute('data-mode')).toBe('hidden');
    toggle.click();
    frame();
    expect(active()).toBe(false);
    expect(uiRoot.querySelector('.hud')?.getAttribute('data-mode')).toBe('hidden');
    toggle.click();
    frame();
    expect(active()).toBe(true);
    session.selectStation('bridge');
    frame();
    expect(active()).toBe(false);
    expect(gun.isConnected).toBe(false);
  });

  it('shows the sighting aids of each assistance level', () => {
    const uiPreferences = new UiPreferenceStore(null);
    const { uiRoot, scheduler, session } = mountSession(uiPreferences);
    session.selectStation('deckGun');
    session.issue({ type: 'setDeckGunAim', azimuthDeg: 0, elevationDeg: 1 });
    scheduler.frames(90, 1000 / 30);
    const gun = uiRoot.querySelector<HTMLElement>('.deck-gun-hud')!;
    const part = (id: string) => gun.querySelector<HTMLElement>(`[data-deck-gun="${id}"]`)!;
    const visible = (selector: string) =>
      gun.querySelector(selector)!.getAttribute('visibility') === 'visible';
    part('optics-btn').click();
    scheduler.frames(30, 1000 / 30);

    // SS Northwood lies 380 m dead ahead.
    expect(gun.dataset['assist']).toBe('standard');
    expect(gun.dataset['reference']).toBe('vessel');
    expect(part('range').textContent).toMatch(/^3[5-8]0 m$/);
    expect(part('range-field').textContent).toBe(part('range').textContent);
    expect(visible('.deck-gun-impact')).toBe(true);
    expect(visible('.impact-callout')).toBe(false);
    expect(visible('.deck-gun-lay')).toBe(false);

    uiPreferences.update({ navalAimAssist: 'assisted' });
    scheduler.frames(30, 1000 / 30);
    expect(visible('.deck-gun-impact')).toBe(true);
    expect(visible('.impact-callout')).toBe(true);
    expect(visible('.deck-gun-lay')).toBe(true);

    uiPreferences.update({ navalAimAssist: 'simulation' });
    scheduler.frames(30, 1000 / 30);
    expect(gun.dataset['assist']).toBe('simulation');
    expect(visible('.deck-gun-impact')).toBe(false);
    expect(visible('.impact-callout')).toBe(false);
    expect(visible('.deck-gun-lay')).toBe(false);
    expect(part('range').textContent).not.toMatch(/\d/);
    expect(gun.querySelector('.reticle-ring')).not.toBeNull();

    // The magnification button stays in the sight: 2.5x -> 5x -> 2.5x.
    const zoom = part('magnification');
    zoom.click();
    scheduler.frames(1, 1000 / 30);
    expect(zoom.textContent).toContain('5.0');
    zoom.click();
    scheduler.frames(1, 1000 / 30);
    expect(zoom.textContent).toContain('2.5');
  });

  function mountSession(uiPreferences?: UiPreferenceStore) {
    const engine = new NullEngine();
    disposables.push(engine);
    const uiRoot = document.createElement('div');
    document.body.append(uiRoot);
    const input = new ActionState();
    const scheduler = new FakeScheduler();
    const session = new GameSession({
      engine,
      uiRoot,
      input,
      scenario: TRAINING_SCENARIO,
      scheduler,
      attachCameraControls: false,
      ...(uiPreferences ? { uiPreferences } : {}),
      onRestartRequested: () => {},
      onFatalError: (err) => {
        throw err;
      },
    });
    disposables.push(session);
    scheduler.frame(0);
    return { engine, uiRoot, input, scheduler, session };
  }

  it('matches Babylon 3D deck gun muzzle pose with simulation computeMountMuzzleWorld under waves and trim', () => {
    const engine = new NullEngine();
    disposables.push(engine);
    const scene = new Scene(engine);
    const uboat = new Uboat(scene, getQualityProfile('high'), getLightingConfig('day'), true);

    // Non-trivial submarine pose with heading, dive trim, heel, wave heave/pitch/roll + gun train/elev.
    const subState = {
      ...TRAINING_SCENARIO.initialSubmarine,
      positionM: { x: 42, z: -18 },
      headingDeg: 127,
      depthM: 4.74,
      dive: {
        ...TRAINING_SCENARIO.initialSubmarine.dive,
        pitchDeg: 2.3,
        rollDeg: -3.1,
      },
      seaMotion: {
        ...ZERO_SEA_MOTION,
        heaveM: 0.36,
        pitchRad: 0.042,
        rollRad: -0.055,
      },
      deckGun: {
        id: 'deckGun',
        state: 'READY' as const,
        stateTimeS: 2,
        azimuthDeg: 64,
        targetAzimuthDeg: 64,
        elevationDeg: 11.5,
        targetElevationDeg: 11.5,
        ammoRemaining: 120,
        maxAmmo: 120,
        reloadRemainingS: 0,
        reloadDurationS: 3.8,
        reloadProgress: 1,
        deployProgress: 1,
        condition: 1,
        manned: true,
        obstructed: false,
        blockReason: 'none' as const,
        shotsFired: 0,
        lastFiredAtS: null,
      },
    };

    const pose = createPose();
    interpolatePose(subState, subState, 1, 1 / 30, pose);
    uboat.update(pose, 10, 1 / 30);
    uboat.applyDeckGun(subState.deckGun, 10);

    const bPos = new Vector3();
    const bDir = new Vector3();
    expect(uboat.getDeckGunMuzzleWorld(bPos, bDir)).toBe(true);

    const simMuzzle = computeMountMuzzleWorld(
      submarinePlatformPose(subState, DEFAULT_SUBMARINE_CONFIG.dive.surfacedDraughtM),
      subState.deckGun.azimuthDeg,
      subState.deckGun.elevationDeg,
      DEFAULT_DECK_GUN_CONFIG,
    );

    expect(bPos.x).toBeCloseTo(simMuzzle.position.x, 2);
    expect(bPos.y).toBeCloseTo(simMuzzle.position.y, 2);
    expect(bPos.z).toBeCloseTo(simMuzzle.position.z, 2);
    expect(bDir.x).toBeCloseTo(simMuzzle.direction.x, 3);
    expect(bDir.y).toBeCloseTo(simMuzzle.direction.y, 3);
    expect(bDir.z).toBeCloseTo(simMuzzle.direction.z, 3);
    const flak = { ...subState.deckGun, id: 'flak', azimuthDeg: -39, elevationDeg: 61 };
    uboat.applyFlak(flak, undefined, 1, 10);
    expect(uboat.getDeckGunMuzzleWorld(bPos, bDir, true)).toBe(true);
    const aa = computeMountMuzzleWorld(
      submarinePlatformPose(subState),
      flak.azimuthDeg,
      flak.elevationDeg,
      DEFAULT_SUBMARINE_CONFIG.flak,
    );
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(bPos[axis]).toBeCloseTo(aa.position[axis], 2);
      expect(bDir[axis]).toBeCloseTo(aa.direction[axis], 3);
    }
    uboat.dispose();
  });

  it('validates deck gun access, aiming, optical view, firing, reload lock, ocean splash, cargo hits & sinking, ammo depletion, dive auto-exit and free-roam view', () => {
    const { uiRoot, scheduler, session } = mountSession();
    const stepSeconds = (s: number) => scheduler.frames(Math.ceil(s * 30), 1000 / 30);

    // 1. Access Deck Gun while surfaced.
    session.selectStation('deckGun');
    expect(session.station).toBe('deckGun');
    expect(session.cameraMode).toBe('deckGun');
    stepSeconds(2.0);
    expect(session.snapshot.submarine.deckGun?.state).toBe('READY');
    expect(uiRoot.querySelector('[data-hud="deck-gun"]')).not.toBeNull();

    // 2. Rotate & elevate gun (aim off starboard into open sea first for a water splash test).
    session.issue({ type: 'setDeckGunAim', azimuthDeg: 55, elevationDeg: 5 });
    stepSeconds(2.8);
    expect(session.snapshot.submarine.deckGun?.azimuthDeg).toBeCloseTo(55, 0);
    expect(session.snapshot.submarine.deckGun?.elevationDeg).toBeCloseTo(5, 0);

    // 3 & 4. Fire projectile into open water, observe ballistic flight & wave-surface splash.
    session.issue({ type: 'fireDeckGun' });
    stepSeconds(0.1);
    expect(session.snapshot.ballisticShells?.length).toBeGreaterThanOrEqual(1);
    expect(session.snapshot.submarine.deckGun?.ammoRemaining).toBe(
      DEFAULT_DECK_GUN_CONFIG.maxAmmo - 1,
    );

    // 8. Attempt to fire during reload -> blocked without spending ammo.
    stepSeconds(0.5);
    expect(session.snapshot.submarine.deckGun?.state).toBe('RELOADING');
    const ammoBeforeBlocked = session.snapshot.submarine.deckGun!.ammoRemaining;
    session.issue({ type: 'fireDeckGun' });
    stepSeconds(0.1);
    expect(session.snapshot.submarine.deckGun!.ammoRemaining).toBe(ammoBeforeBlocked);

    // Wait for water impact (~7.5 s flight at 5 deg, 420 m/s) and reload completion.
    let sawSplash = false;
    for (let i = 0; i < 300; i++) {
      scheduler.frames(1, 1000 / 30);
      if ((session.snapshot.artilleryEvents ?? []).some((e) => e.kind === 'waterImpact')) {
        sawSplash = true;
      }
    }
    expect(sawSplash).toBe(true);
    expect(session.snapshot.submarine.deckGun?.state).toBe('READY');

    // 5 & 6. Aim directly at SS Northwood (at x = 380, z = 0; submarine at (0, 0) heading 90 -> dead ahead +X!).
    // Azimuth 0 is dead ahead; elevation ~0.8..1.2 deg puts 8.8 cm shells right into the freighter's hull & waterline at 366 m!
    session.issue({ type: 'setDeckGunAim', azimuthDeg: 0, elevationDeg: 0.9 });
    stepSeconds(2.6);

    let hits = 0;
    const seenHitIds = new Set<number>();
    for (let volley = 0; volley < 16; volley++) {
      // Wait until ready if still reloading.
      for (let w = 0; w < 180 && session.snapshot.submarine.deckGun?.state !== 'READY'; w++) {
        scheduler.frames(1, 1000 / 30);
      }
      // Small elevation spread around waterline & hull.
      session.issue({
        type: 'setDeckGunAim',
        azimuthDeg: 0,
        elevationDeg: 0.75 + (volley % 3) * 0.25,
      });
      stepSeconds(0.1);
      session.issue({ type: 'fireDeckGun' });
      for (let f = 0; f < 50; f++) {
        scheduler.frames(1, 1000 / 30);
        for (const ev of session.snapshot.artilleryEvents ?? []) {
          if (
            ev.kind === 'shipHit' &&
            ev.targetId === SANDBOX_MERCHANT_ID &&
            !seenHitIds.has(ev.id)
          ) {
            seenHitIds.add(ev.id);
            hits++;
          }
        }
      }
      const merchant = session.snapshot.ships.find((s) => s.id === SANDBOX_MERCHANT_ID);
      if (
        !merchant ||
        merchant.damageState === 'heavilyDamaged' ||
        merchant.damageState === 'sunk'
      ) {
        break;
      }
    }
    expect(hits).toBeGreaterThanOrEqual(4);
    const damagedCargo = session.snapshot.ships.find((s) => s.id === SANDBOX_MERCHANT_ID);
    expect(damagedCargo?.damageState).not.toBe('intact');
    expect(damagedCargo?.artilleryDamage?.shellHits).toBeGreaterThanOrEqual(4);

    // Wait for progressive flooding/damage or continue until foundering/sunk.
    if (damagedCargo && damagedCargo.damageState === 'damaged') {
      stepSeconds(60);
    }
    const finalCargo = session.snapshot.ships.find((s) => s.id === SANDBOX_MERCHANT_ID);
    expect(
      !finalCargo ||
        finalCargo.damageState === 'heavilyDamaged' ||
        finalCargo.damageState === 'sunk',
    ).toBe(true);

    // 11. Observe gun from Free Roam without interrupting simulation.
    session.selectStation('external');
    expect(session.cameraMode).toBe('freeRoam');
    stepSeconds(0.5);
    session.selectStation('deckGun');
    stepSeconds(1.6);
    expect(session.station).toBe('deckGun');

    // 7. Exhaust ammunition -> blocked from firing.
    session.issue({ type: 'debugDeckGun', ammoRemaining: 0 });
    stepSeconds(0.2);
    session.issue({ type: 'fireDeckGun' });
    stepSeconds(0.1);
    expect(session.snapshot.submarine.deckGun?.blockReason).toBe('outOfAmmo');

    // 9. Order dive while manning Deck Gun -> automatically vacates station to command room.
    session.issue({ type: 'setDepth', depthM: 25 });
    stepSeconds(0.2);
    expect(session.station).toBe('command');
    expect(session.cameraMode).not.toBe('deckGun');
    // Re-entering Deck Gun while diving/submerged is refused.
    session.selectStation('deckGun');
    expect(session.station).toBe('command');
  });
});
