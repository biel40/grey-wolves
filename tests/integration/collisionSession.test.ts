// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { createCollisionScenario } from '../../src/gameplay/collisionScenario.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

describe('hull contacts in a running session', () => {
  let app: GameApp | null = null;
  let engine: NullEngine | null = null;

  afterEach(() => {
    app?.dispose();
    engine?.dispose();
    document.body.innerHTML = '';
  });

  function start(): { scheduler: FakeScheduler; session: NonNullable<GameApp['session']> } {
    engine = new NullEngine();
    const scheduler = new FakeScheduler();
    document.body.innerHTML = '<canvas id="scene" tabindex="0"></canvas><div id="ui"></div>';
    const onFatalError = vi.fn<(error: unknown) => void>((error) => {
      throw error;
    });
    app = new GameApp({
      engine,
      uiRoot: document.getElementById('ui')!,
      focusTarget: document.querySelector('canvas')!,
      scheduler,
      scenario: createCollisionScenario(),
      attachCameraControls: false,
      onFatalError,
    });
    scheduler.frame(0);
    return { scheduler, session: app.session! };
  }

  it('gives the same blow at 20 and 60 FPS and drops time compression before it', () => {
    const blow = (fps: number, faster: number) => {
      const { scheduler, session } = start();
      for (let i = 0; i < faster; i++) session.stepTimeScale(1);
      const compressed = session.timeScale;
      let atContact = 0;
      for (let i = 0; i < fps * 40; i++) {
        scheduler.frames(1, 1000 / fps);
        const hit = session.snapshot.collisionEvents?.find((e) => e.kind === 'impact');
        if (hit) {
          atContact = session.timeScale;
          const result = { compressed, atContact, hit };
          app!.dispose();
          app = null;
          engine!.dispose();
          engine = null;
          return result;
        }
      }
      throw new Error('no contact');
    };
    const slow = blow(20, 0);
    const smooth = blow(60, 0);
    const fast = blow(30, 9);
    expect(smooth.hit).toEqual(slow.hit);
    expect(fast.hit).toEqual(slow.hit);
    expect(fast.compressed).toBeGreaterThan(1);
    expect(fast.atContact).toBe(1);
  });
});
