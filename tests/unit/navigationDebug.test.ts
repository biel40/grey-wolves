// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_SUBMARINE_CONFIG as CFG } from '../../src/simulation/config.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import {
  DEFAULT_SUBMARINE_WAVE_CONFIG as WAVE,
  hullStationCount,
  hullStationOffsetM,
} from '../../src/simulation/waves.ts';
import { DebugOverlay, type DebugStats } from '../../src/ui/debugOverlay.ts';
import { navigationDebugLines } from '../../src/ui/navigationDebug.ts';

const STATS: DebugStats = {
  fps: 60,
  activeMeshes: 1,
  totalVertices: 1,
  renderWidth: 800,
  renderHeight: 450,
  hardwareScaling: 1,
  navalParticles: 0,
  navalExplosions: 0,
};

function underWay(seconds: number): Simulation {
  const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, CFG);
  sim.step(1 / 30, [
    { type: 'setEngineOrder', order: 'aheadFull' },
    { type: 'setRudder', rudderDeg: 15 },
  ]);
  for (let i = 0; i < seconds * 30; i++) sim.step(1 / 30);
  return sim;
}

describe('navigation debug readouts', () => {
  it('reads every value the brief asks for from the simulated state', () => {
    const snapshot = underWay(40).snapshot;
    const sub = snapshot.submarine;
    const text = navigationDebugLines(snapshot).join('\n');
    for (const label of [
      'speed',
      'shafts',
      'thrust',
      'drag',
      'surge acc',
      'yaw rate',
      'rudder',
      'planes',
      'attitude',
      'depth',
      'buoyancy',
      'sim',
    ]) {
      expect(text).toContain(label);
    }
    const rpm = sub.propulsion!.rpm.toFixed(0);
    expect(text).toContain(`P ${rpm} / S ${rpm} rpm`);
    expect(text).toContain(`thrust     ${(sub.propulsion!.thrustN / 1000).toFixed(1)} kN`);
    expect(text).toContain(`act +${sub.steering!.rudderAngleDeg.toFixed(1)}°`);
    expect(text).toContain(`yaw ${sub.headingDeg.toFixed(1)}°`);
    expect(text).toContain(`tick ${snapshot.tick}`);
    expect(sub.propulsion!.thrustN).toBeGreaterThan(0);
  });

  it('lists the route only when one is plotted', () => {
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, CFG);
    expect(navigationDebugLines(sim.snapshot).some((l) => l.startsWith('route'))).toBe(false);
    sim.step(1 / 30, [{ type: 'setRoute', waypoints: [{ x: 0, z: 900 }] }]);
    expect(navigationDebugLines(sim.snapshot)).toContain('route      WP1/1 idle');
  });
});

describe('debug overlay modes', () => {
  it('cycles off → readouts → vectors → off and stays out of the way when off', () => {
    const container = document.createElement('div');
    const overlay = new DebugOverlay(container, { webGLVersion: 2, gpu: 'test' }, 'off');
    expect(overlay.visible).toBe(false);
    expect(overlay.toggle()).toBe('panel');
    expect(overlay.visible).toBe(true);
    overlay.update(0.6, () => STATS, 0, underWay(1).snapshot);
    expect(overlay.element.textContent).toContain('FPS        60');
    expect(overlay.element.textContent).toContain('— navigation —');
    expect(overlay.toggle()).toBe('vectors');
    expect(overlay.visible).toBe(true);
    expect(overlay.toggle()).toBe('off');
    expect(overlay.visible).toBe(false);
    overlay.dispose();
  });
});

describe('wave sampling stations', () => {
  it('spread evenly from stern to bow, symmetric about amidships', () => {
    const n = hullStationCount(WAVE);
    expect(n).toBeGreaterThanOrEqual(2);
    expect(hullStationOffsetM(0, WAVE)).toBe(-WAVE.buoyancyHalfLengthM);
    expect(hullStationOffsetM(n - 1, WAVE)).toBe(WAVE.buoyancyHalfLengthM);
    for (let i = 0; i < n; i++) {
      expect(hullStationOffsetM(i, WAVE)).toBeCloseTo(-hullStationOffsetM(n - 1 - i, WAVE), 9);
    }
  });
});
