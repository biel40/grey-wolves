import { describe, expect, it } from 'vitest';
import { GameLoop } from '../../src/core/gameLoop.ts';
import { isActionEnabled } from '../../src/core/input/inputContext.ts';
import { DEFAULT_KEY_BINDINGS, describeKeyCode } from '../../src/core/input/keyBindings.ts';
import { resolveAction } from '../../src/core/input/keyboardInput.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_SUBMARINE_CONFIG as CONFIG } from '../../src/simulation/config.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { Command } from '../../src/simulation/types.ts';
import { bearingDeg, gridSpacingM, TrackRecorder } from '../../src/ui/chartStation.ts';
import { unwrapDeg } from '../../src/ui/components.ts';
import {
  ENGINE_ORDERS,
  engineOrderPosition,
  engineOrderSpeedMps,
  holdDepthOrder,
} from '../../src/ui/helmController.ts';
import {
  depthAngleDeg,
  depthFromAngle,
  depthScaleMaxM,
  formatRudder,
  rudderDisplayUnits,
  telegraphAngleDeg,
} from '../../src/ui/instruments.ts';
import { ReportGenerator, type Report } from '../../src/ui/reports.ts';
import { nextBowTube, tubeGroupState } from '../../src/ui/stationPanels.ts';
import { inputContextFor, stationAvailability } from '../../src/ui/stations.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

function sim(): Simulation {
  return new Simulation(TRAINING_SCENARIO.initialSubmarine, CONFIG, TRAINING_SCENARIO.initialShips);
}

describe('needle maths', () => {
  it('unwraps across 0/360 so needles take the short way round', () => {
    expect(unwrapDeg(359, 1)).toBe(361);
    expect(unwrapDeg(361, 358)).toBe(358);
    expect(unwrapDeg(10, 350)).toBe(-10);
    expect(unwrapDeg(Number.NaN, 90)).toBe(90);
    expect(unwrapDeg(720, 0)).toBe(720);
  });

  it('maps telegraph positions symmetrically with stop at the top', () => {
    expect(telegraphAngleDeg(0)).toBe(-125);
    expect(telegraphAngleDeg(9)).toBe(125);
  });

  it('places ordered speeds between telegraph notches', () => {
    const stopIndex = ENGINE_ORDERS.findIndex((o) => o.action === 'engineStop');
    expect(engineOrderPosition(0, CONFIG)).toBe(stopIndex);
    const standard = ENGINE_ORDERS.findIndex((o) => o.action === 'engineAheadStandard');
    expect(
      engineOrderPosition(engineOrderSpeedMps(ENGINE_ORDERS[standard]!, CONFIG), CONFIG),
    ).toBeCloseTo(standard, 9);
    expect(engineOrderSpeedMps(ENGINE_ORDERS[0]!, CONFIG)).toBeCloseTo(
      CONFIG.propulsion.diesel.orderSpeedKn.backEmergency * (1852 / 3600),
      9,
    );
    expect(engineOrderPosition(99, CONFIG)).toBe(ENGINE_ORDERS.length - 1);
    const between = engineOrderPosition(0.1 * CONFIG.maxSpeedSurfacedMps, CONFIG);
    expect(between).toBeGreaterThan(stopIndex);
    expect(between).toBeLessThan(stopIndex + 1);
  });

  it('reads the rudder in half degrees, port negative, amidships within half a degree', () => {
    expect(rudderDisplayUnits(12.26)).toBe(12.5);
    expect(rudderDisplayUnits(-0.2)).toBe(0);
    expect(Object.is(rudderDisplayUnits(-0.2), -0)).toBe(false);
    expect(formatRudder(0.3)).toBe('amidships');
    expect(formatRudder(15)).toBe('15° S');
    expect(formatRudder(-35)).toBe('35° P');
  });

  it('converts depth-gauge angles to orders the dive officer accepts', () => {
    const scale = depthScaleMaxM(CONFIG.maxDepthM);
    expect(depthFromAngle(depthAngleDeg(2, scale), scale, CONFIG)).toBe(0);
    expect(depthFromAngle(depthAngleDeg(9, scale), scale, CONFIG)).toBe(
      CONFIG.dive.minSubmergedDepthM,
    );
    expect(depthFromAngle(depthAngleDeg(47, scale), scale, CONFIG)).toBe(45);
    expect(depthFromAngle(depthAngleDeg(scale, scale), scale, CONFIG)).toBe(CONFIG.maxDepthM);
    // The dead zone at the bottom of the dial snaps to the nearest end stop.
    expect(depthFromAngle(170, scale, CONFIG)).toBe(CONFIG.maxDepthM);
    expect(depthFromAngle(200, scale, CONFIG)).toBe(0);
  });
});

describe('contextual key bindings', () => {
  it('Shift chords give depth orders in the command room but never in Free Roam', () => {
    expect(resolveAction(DEFAULT_KEY_BINDINGS, 'KeyS', true, 'command')).toBe('orderSurface');
    expect(resolveAction(DEFAULT_KEY_BINDINGS, 'KeyS', false, 'command')).toBe('speedDown');
    expect(resolveAction(DEFAULT_KEY_BINDINGS, 'KeyS', true, 'freeRoam')).toBe('speedDown');
    expect(resolveAction(DEFAULT_KEY_BINDINGS, 'KeyD', true, 'freeRoam')).toBe('turnStarboard');
  });

  it('optics keys only act in the bridge/periscope context; C stays the free camera', () => {
    expect(resolveAction(DEFAULT_KEY_BINDINGS, 'Tab', false, 'command')).toBeUndefined();
    expect(resolveAction(DEFAULT_KEY_BINDINGS, 'Tab', false, 'optics')).toBe('opticZoom');
    expect(resolveAction(DEFAULT_KEY_BINDINGS, 'ArrowLeft', false, 'optics')).toBe('trainLeft');
    expect(resolveAction(DEFAULT_KEY_BINDINGS, 'KeyC', false, 'freeRoam')).toBe('toggleFreeRoam');
    expect(isActionEnabled('freeRoam', 'binoculars')).toBe(false);
  });

  it('every physical key has one action per context (no silent duplicates)', () => {
    const codes = Object.keys(DEFAULT_KEY_BINDINGS);
    expect(new Set(codes).size).toBe(codes.length);
    expect(DEFAULT_KEY_BINDINGS['F12']).toBeUndefined();
    expect(describeKeyCode('Shift+KeyS')).toBe('⇧S');
  });
});

describe('stations', () => {
  it('closes the bridge while submerged and maps stations to input contexts', () => {
    const s = sim();
    expect(stationAvailability('bridge', s.snapshot).available).toBe(true);
    s.step(1 / 30, [{ type: 'setDepth', depthM: 20 }]);
    expect(stationAvailability('bridge', s.snapshot).available).toBe(false);
    expect(stationAvailability('periscope', s.snapshot).available).toBe(true);
    expect(inputContextFor('external')).toBe('freeRoam');
    expect(inputContextFor('periscope')).toBe('optics');
    expect(inputContextFor('chart')).toBe('command');
  });

  it('holds the surface while surfaced and the current depth once submerged', () => {
    const s = sim();
    expect(holdDepthOrder(s.snapshot, CONFIG)).toBe(0);
    s.step(1 / 30, [{ type: 'setDepth', depthM: 40, emergency: true }]);
    for (let i = 0; i < 30 * 60; i++) s.step(1 / 30);
    const held = holdDepthOrder(s.snapshot, CONFIG);
    expect(held).toBeGreaterThanOrEqual(CONFIG.dive.minSubmergedDepthM);
    expect(Math.abs(held - s.snapshot.submarine.depthM)).toBeLessThanOrEqual(0.5);
  });

  it('derives tube readiness from the simulation rules and cycles bow tubes I-IV', () => {
    const s = sim();
    expect(tubeGroupState(s.snapshot.submarine, false)).toBe('doorsShut');
    s.step(1 / 30, [{ type: 'toggleTorpedoDoor' }]);
    expect(tubeGroupState(s.snapshot.submarine, false)).toBe('doorsMoving');
    for (let i = 0; i < 30 * 5; i++) s.step(1 / 30);
    expect(tubeGroupState(s.snapshot.submarine, false)).toBe('ready');
    expect(nextBowTube(s.snapshot.submarine, CONFIG.initialTorpedoes)).toBe(1);
    s.step(1 / 30, [{ type: 'launchTorpedo' }]);
    expect(tubeGroupState(s.snapshot.submarine, false)).toBe('interval');
    expect(nextBowTube(s.snapshot.submarine, CONFIG.initialTorpedoes)).toBe(2);
  });
});

describe('crew reports', () => {
  function collect(
    steps: (s: Simulation, reports: Report[], gen: ReportGenerator) => void,
  ): Report[] {
    const s = sim();
    const reports: Report[] = [];
    const gen = new ReportGenerator(CONFIG);
    gen.observe(s.snapshot, (r) => reports.push(r));
    steps(s, reports, gen);
    return reports;
  }

  const run = (
    s: Simulation,
    gen: ReportGenerator,
    reports: Report[],
    seconds: number,
    first: readonly Command[] = [],
  ): void => {
    s.step(1 / 30, first);
    gen.observe(s.snapshot, (r) => reports.push(r));
    for (let i = 1; i < seconds * 30; i++) {
      s.step(1 / 30);
      gen.observe(s.snapshot, (r) => reports.push(r));
    }
  };

  it('confirms an order once after it settles, not on every helm step', () => {
    const reports = collect((s, out, gen) => {
      for (let k = 1; k <= 5; k++)
        run(s, gen, out, 0.1, [{ type: 'setHeading', headingDeg: 90 + k * 5 }]);
      run(s, gen, out, 2);
    });
    const helm = reports.filter((r) => r.source === 'Helm' && r.category === 'order');
    expect(helm).toHaveLength(1);
    expect(helm[0]!.message).toContain('115°');
  });

  it('reports dive phases and the alarm from simulation transitions only', () => {
    const reports = collect((s, out, gen) =>
      run(s, gen, out, 3, [{ type: 'setDepth', depthM: 30, emergency: true }]),
    );
    expect(reports.some((r) => r.category === 'alert' && r.message.includes('ALARM'))).toBe(true);
    expect(reports.filter((r) => r.message.includes('ALARM'))).toHaveLength(1);
  });

  it('reports the route by its events, never as a stream of course orders', () => {
    const reports = collect((s, out, gen) => {
      run(s, gen, out, 1, [
        { type: 'setEngineOrder', order: 'aheadFull' },
        {
          type: 'setRoute',
          waypoints: [
            { x: 600, z: 0 },
            { x: 1200, z: 300 },
          ],
        },
        { type: 'followRoute', following: true },
      ]);
      run(s, gen, out, 600);
    });
    const helm = reports.filter((r) => r.source === 'Helm').map((r) => r.message);
    expect(helm[0]).toBe('Following the route, steering for WP1.');
    expect(helm).toContain('WP1 reached, steering for WP2.');
    expect(helm.at(-1)).toMatch(/^Route complete\. Holding course \d{3}°\.$/);
    expect(helm.some((m) => m.startsWith('Come to'))).toBe(false);
  });

  it('reports a cancelled route once and does not echo the course it leaves', () => {
    const reports = collect((s, out, gen) => {
      run(s, gen, out, 1, [
        { type: 'setEngineOrder', order: 'aheadStandard' },
        { type: 'setRoute', waypoints: [{ x: 0, z: 4000 }] },
        { type: 'followRoute', following: true },
      ]);
      run(s, gen, out, 20);
      run(s, gen, out, 5, [{ type: 'followRoute', following: false }]);
    });
    const helm = reports.filter((r) => r.source === 'Helm').map((r) => r.message);
    expect(helm).toEqual(['Following the route, steering for WP1.', 'Route navigation cancelled.']);
  });

  it('stays silent when nothing changes', () => {
    const reports = collect((s, out, gen) => run(s, gen, out, 5));
    expect(reports).toEqual([]);
  });
});

describe('time compression and chart helpers', () => {
  it('runs proportionally more fixed ticks per frame without changing the step', () => {
    const scheduler = new FakeScheduler();
    const ticks: number[] = [];
    const loop = new GameLoop({ tick: (dt) => ticks.push(dt), frame: () => {} }, scheduler, {
      fixedDtS: 1 / 30,
    });
    loop.start();
    scheduler.frame(0);
    scheduler.frames(60, 1000 / 60);
    const realTime = ticks.length;
    ticks.length = 0;
    loop.setTimeScale(4);
    scheduler.frames(60, 1000 / 60);
    expect(ticks.length).toBeGreaterThanOrEqual(realTime * 4 - 1);
    expect(new Set(ticks)).toEqual(new Set([1 / 30]));
    expect(() => loop.setTimeScale(0)).toThrow(RangeError);
    loop.stop();
  });

  it('computes chart bearings, grid spacing and a spaced own track', () => {
    expect(bearingDeg({ x: 0, z: 0 }, { x: 0, z: 10 })).toBe(0);
    expect(bearingDeg({ x: 0, z: 0 }, { x: 10, z: 0 })).toBe(90);
    expect(bearingDeg({ x: 0, z: 0 }, { x: -10, z: 0 })).toBe(270);
    expect(gridSpacingM(0.06)).toBe(1852);
    expect(gridSpacingM(1)).toBe(185.2);
    const track = new TrackRecorder(25, 3);
    for (let x = 0; x <= 200; x += 5) track.record(x, 0);
    expect(track.points).toHaveLength(3);
    expect(track.points.at(-1)!.x).toBe(200);
  });
});
