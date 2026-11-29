// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import type { SinkingPhase } from '../../src/rendering/naval/sinkingController.ts';
import { applyShipHit, createMerchantShip } from '../../src/simulation/ships.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

const FRAME_MS = 1000 / 60;
const NAVAL_SYSTEMS = 7;

function key(type: 'keydown' | 'keyup', code: string): void {
  document.body.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
}

function tap(code: string, scheduler: FakeScheduler): void {
  key('keydown', code);
  scheduler.frames(3, FRAME_MS);
  key('keyup', code);
  scheduler.frames(1, FRAME_MS);
}

const button = (name: string): HTMLButtonElement =>
  document.querySelector<HTMLButtonElement>(`[data-sandbox="${name}"]`)!;

describe('naval explosions and sinking (NullEngine, dev sandbox)', () => {
  let engine: NullEngine;
  let scheduler: FakeScheduler;
  let app: GameApp | null;

  beforeEach(async () => {
    engine = new NullEngine();
    scheduler = new FakeScheduler();
    document.body.innerHTML = '<canvas id="scene" tabindex="0"></canvas><div id="ui"></div>';
    app = new GameApp({
      engine,
      uiRoot: document.getElementById('ui')!,
      focusTarget: document.querySelector('canvas')!,
      scheduler,
      attachCameraControls: false,
      navalSandbox: true,
      onFatalError: (error) => {
        throw error;
      },
    });
    scheduler.frame(0);
    // The dev panel module is imported lazily.
    await vi.waitFor(() => {
      if (!document.querySelector('.naval-sandbox')) throw new Error('sandbox panel not loaded');
    });
  });

  afterEach(() => {
    app?.dispose();
    engine.dispose();
    document.body.innerHTML = '';
  });

  const navalSystems = (): number =>
    app!.session!.scene.particleSystems.filter((s) => s.name.startsWith('naval')).length;

  it('runs a layered explosion that camera switches neither reset nor duplicate', () => {
    const session = app!.session!;
    expect(navalSystems()).toBe(NAVAL_SYSTEMS);
    expect(session.scene.getMeshByName('navalWaterPlumes')).not.toBeNull();
    button('explode').click();
    scheduler.frames(30, FRAME_MS);
    expect(session.navalExplosions).toBe(1);

    tap('KeyC', scheduler); // Free Roam
    tap('KeyV', scheduler);
    tap('KeyC', scheduler); // back to the follow camera
    expect(session.navalExplosions).toBe(1);
    expect(navalSystems()).toBe(NAVAL_SYSTEMS);

    // Cosmetic only: gameplay damage is untouched.
    expect(session.snapshot.ships[0]!.damageState).toBe('intact');
    scheduler.frames(60 * 18, FRAME_MS);
    expect(session.navalExplosions).toBe(0);
  });

  it('sinks the test vessel through every phase without snapping and keeps the wreck', () => {
    const session = app!.session!;
    const time = document.querySelector<HTMLSelectElement>('[data-sandbox="time"]')!;
    const fast = document.createElement('option');
    fast.value = '50';
    time.append(fast);
    time.value = '50';
    time.dispatchEvent(new Event('change'));
    button('sink').click();

    const ship = session.scene.getMeshByName('merchantShip')!;
    const phases: SinkingPhase[] = [];
    let lastY = ship.position.y;
    let biggestDrop = 0;
    for (let i = 0; i < 60 * 12 && session.shipPhase('merchant-1') !== 'SUBMERGED'; i++) {
      scheduler.frame(FRAME_MS);
      const phase = session.shipPhase('merchant-1')!;
      if (phases.at(-1) !== phase) phases.push(phase);
      biggestDrop = Math.max(biggestDrop, lastY - ship.position.y);
      lastY = ship.position.y;
    }
    expect(phases).toEqual(['UNSTABLE', 'SINKING', 'SUBMERGED']);
    // Even at 50x the hull moves continuously (no teleport to the sea bed).
    expect(biggestDrop).toBeLessThan(3);
    scheduler.frames(60 * 4, FRAME_MS);
    expect(ship.isEnabled()).toBe(true);
    expect(ship.position.y).toBeLessThan(-20);
    expect(session.snapshot.ships[0]!.damageState).toBe('intact');
    // Structural breakup occurred: rigging snapped during sinking.
    const rigging = session.scene.getTransformNodeByName('merchantShip_rigging');
    expect(rigging?.isEnabled()).toBe(false);

    // Reset brings back a fresh vessel at the surface with intact rigging & reattached parts.
    button('reset').click();
    scheduler.frames(60 * 20, FRAME_MS);
    expect(session.shipPhase('merchant-1')).toBe('AFLOAT');
    expect(ship.position.y).toBeGreaterThan(-3);
    expect(rigging?.isEnabled()).toBe(true);
  });

  it('AC-05: restarting releases every naval particle system, texture, mesh and light', () => {
    button('explode').click();
    button('sink').click();
    scheduler.frames(60 * 6, FRAME_MS);
    const oldScene = app!.session!.scene;
    app!.restart();
    scheduler.frame(FRAME_MS);
    expect(oldScene.particleSystems).toHaveLength(0);
    expect(oldScene.textures.some((t) => t.name.startsWith('naval'))).toBe(false);
    expect(oldScene.getMeshByName('navalWaterPlumes')).toBeNull();
    expect(oldScene.getMeshByName('merchantDebrisWood')).toBeNull();
    expect(oldScene.getLightByName('navalFlash')).toBeNull();
    expect(engine.scenes).toHaveLength(1);
    expect(navalSystems()).toBe(NAVAL_SYSTEMS);
    expect(app!.session!.navalExplosions).toBe(0);
    expect(document.querySelectorAll('.naval-sandbox').length).toBeLessThanOrEqual(1);
  });
});

describe('gameplay foundering drives the sinking (NullEngine)', () => {
  it('a mortally hit ship founders in gameplay and goes under on screen at the same time', () => {
    const founderS = 24;
    const mortal = applyShipHit(
      applyShipHit(
        createMerchantShip({ id: 'merchant-1', positionM: { x: 260, z: 0 }, maxHits: 2, founderS }),
        4,
      ),
      4,
    );
    const engine = new NullEngine();
    const scheduler = new FakeScheduler();
    document.body.innerHTML = '<canvas id="scene" tabindex="0"></canvas><div id="ui"></div>';
    const app = new GameApp({
      engine,
      uiRoot: document.getElementById('ui')!,
      scheduler,
      attachCameraControls: false,
      scenario: { ...TRAINING_SCENARIO, initialShips: [mortal] },
      onFatalError: (error) => {
        throw error;
      },
    });
    try {
      scheduler.frame(0);
      const session = app.session!;
      let sunkAtS = -1;
      let submergedAtS = -1;
      for (let i = 0; i < 60 * (founderS + 30); i++) {
        scheduler.frame(FRAME_MS);
        const t = session.snapshot.timeS;
        if (sunkAtS < 0 && session.snapshot.ships[0]!.damageState === 'sunk') sunkAtS = t;
        if (submergedAtS < 0 && session.shipPhase('merchant-1') === 'SUBMERGED') submergedAtS = t;
      }
      expect(sunkAtS).toBeCloseTo(founderS, 0);
      // The presentation paced itself to the gameplay deadline (bounded pace, no snapping).
      expect(submergedAtS).toBeGreaterThan(0);
      expect(Math.abs(submergedAtS - sunkAtS)).toBeLessThan(12);
      expect(session.scene.getMeshByName('merchantShip')!.isEnabled()).toBe(true);
    } finally {
      app.dispose();
      engine.dispose();
      document.body.innerHTML = '';
    }
  });
});
