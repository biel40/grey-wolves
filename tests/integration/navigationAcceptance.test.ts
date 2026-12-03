// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import type { GraphicsQuality } from '../../src/core/visualSettings.ts';
import type { Command, SubmarineState } from '../../src/simulation/types.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

/**
 * Navigation overhaul acceptance (brief §18, §21) through the real game session: the frame
 * rate and the graphics quality never change what the boat does.
 */

const ORDERS: Command[] = [
  { type: 'setEngineOrder', order: 'aheadFull' },
  {
    type: 'setRoute',
    waypoints: [
      { x: 600, z: 300 },
      { x: 900, z: -400 },
    ],
  },
  { type: 'followRoute', following: true },
  { type: 'setDepth', depthM: 25 },
];
const TICKS = 30 * 60;

let engine: NullEngine | null = null;
let app: GameApp | null = null;

afterEach(() => {
  app?.dispose();
  engine?.dispose();
  app = null;
  engine = null;
  document.body.innerHTML = '';
});

function sail(frameMs: number, quality: GraphicsQuality = 'medium'): SubmarineState {
  localStorage.clear();
  engine = new NullEngine();
  const scheduler = new FakeScheduler();
  document.body.innerHTML = '<canvas id="scene" tabindex="0"></canvas><div id="ui"></div>';
  app = new GameApp({
    engine,
    uiRoot: document.getElementById('ui')!,
    focusTarget: document.querySelector('canvas')!,
    scheduler,
    attachCameraControls: false,
    quality,
    onFatalError: vi.fn<(error: unknown) => void>(),
  });
  scheduler.frame(0);
  const session = app.session!;
  for (const c of ORDERS) session.issue(c);
  const startTick = session.snapshot.tick;
  // Step frames until exactly TICKS fixed steps have run (no step is ever skipped or doubled).
  while (session.snapshot.tick - startTick < TICKS) scheduler.frames(1, frameMs);
  const sub = session.snapshot.submarine;
  const ran = session.snapshot.tick - startTick;
  app.dispose();
  engine.dispose();
  app = null;
  engine = null;
  expect(ran).toBe(TICKS);
  return sub;
}

const pick = (s: SubmarineState) => ({
  x: s.positionM.x,
  z: s.positionM.z,
  heading: s.headingDeg,
  speed: s.speedMps,
  depth: s.depthM,
  pitch: s.dive.pitchDeg,
  rpm: s.propulsion?.rpm,
  rudder: s.steering?.rudderAngleDeg,
  leg: s.route?.activeIndex,
});

describe('navigation acceptance through the game session', () => {
  it('does the same manoeuvre at 30, 60 and 120 FPS', { timeout: 60_000 }, () => {
    const at60 = pick(sail(1000 / 60));
    const at30 = pick(sail(1000 / 30));
    const at120 = pick(sail(1000 / 120));
    // Under way on the motors, following the route and diving: a real manoeuvre is compared.
    expect(at60.speed).toBeGreaterThan(1);
    expect(at60.depth).toBeGreaterThan(6);
    for (const other of [at30, at120]) {
      expect(other.leg).toBe(at60.leg);
      for (const key of [
        'x',
        'z',
        'heading',
        'speed',
        'depth',
        'pitch',
        'rpm',
        'rudder',
      ] as const) {
        expect(other[key]).toBeCloseTo(at60[key]!, 6);
      }
    }
  });

  it('keeps the physics independent of the graphics quality', { timeout: 30_000 }, () => {
    const low = pick(sail(1000 / 60, 'low'));
    const high = pick(sail(1000 / 60, 'high'));
    expect(low).toEqual(high);
  });
});
