import { describe, expect, it } from 'vitest';
import { DEFAULT_SUBMARINE_CONFIG as CFG } from '../../src/simulation/config.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import { shortestHeadingDeltaDeg } from '../../src/simulation/math.ts';
import { applyHelmCommand, stepSubmarine } from '../../src/simulation/navigation.ts';
import type { EngineOrderId } from '../../src/simulation/propulsion.ts';
import {
  bearingToDeg,
  EMPTY_ROUTE,
  engageRoute,
  etaS,
  routeRemainingM,
  sanitizeRoute,
  stepRoute,
} from '../../src/simulation/route.ts';
import type { Command, SubmarineState, Vec2 } from '../../src/simulation/types.ts';

const DT = 1 / 30;
const R = CFG.route;
const DRAUGHT = CFG.dive.surfacedDraughtM;

function boat(engine: EngineOrderId = 'aheadStandard'): SubmarineState {
  const s: SubmarineState = {
    positionM: { x: 0, z: 0 },
    headingDeg: 0,
    speedMps: 0,
    depthM: DRAUGHT,
    targetHeadingDeg: 0,
    targetSpeedMps: 0,
    targetDepthM: 0,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'CLOSED',
    torpedoDoorProgress: 0,
    torpedoesRemaining: CFG.initialTorpedoes,
    sternTorpedoesRemaining: CFG.initialSternTorpedoes,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(DRAUGHT, CFG.dive),
  };
  return applyHelmCommand(s, { type: 'setEngineOrder', order: engine }, CFG);
}

const apply = (s: SubmarineState, ...commands: Command[]): SubmarineState =>
  commands.reduce((acc, c) => applyHelmCommand(acc, c, CFG), s);

function routeOf(waypoints: Vec2[]): Command[] {
  return [
    { type: 'setRoute', waypoints },
    { type: 'followRoute', following: true },
  ];
}

describe('route navigator (pure)', () => {
  const route = sanitizeRoute(
    [
      { x: 0, z: 1000 },
      { x: 1000, z: 1000 },
    ],
    0,
    true,
    R,
  );

  it('orders the course to the active waypoint and advances when it is reached', () => {
    expect(stepRoute(route, { x: 0, z: 0 }, R)).toEqual({ route, headingDeg: 0 });
    const reached = stepRoute(route, { x: 0, z: 1000 - R.arrivalRadiusM + 1 }, R);
    expect(reached.route.activeIndex).toBe(1);
    expect(reached.headingDeg).toBeCloseTo(bearingToDeg({ x: 0, z: 801 }, { x: 1000, z: 1000 }), 9);
  });

  it('completes and stops steering after the last waypoint', () => {
    const done = stepRoute({ ...route, activeIndex: 1 }, { x: 990, z: 1000 }, R);
    expect(done.headingDeg).toBeNull();
    expect(done.route.engaged).toBe(false);
    expect(done.route.activeIndex).toBe(2);
    // Resuming a completed route starts it again.
    expect(engageRoute(done.route)).toMatchObject({ activeIndex: 0, engaged: true });
  });

  it('measures the distance still to run and the time at the present speed', () => {
    expect(routeRemainingM(route, { x: 0, z: 0 })).toBeCloseTo(2000, 9);
    expect(routeRemainingM({ ...route, activeIndex: 1 }, { x: 0, z: 1000 })).toBeCloseTo(1000, 9);
    expect(routeRemainingM(EMPTY_ROUTE, { x: 5, z: 5 })).toBe(0);
    expect(etaS(2000, 5)).toBe(400);
    expect(etaS(2000, 0)).toBeNull();
  });

  it('drops invalid points, caps the length and never engages an empty route', () => {
    const many = Array.from({ length: R.maxWaypoints + 5 }, (_, i) => ({ x: i, z: i }));
    expect(sanitizeRoute(many, 0, true, R).waypoints).toHaveLength(R.maxWaypoints);
    const bad = sanitizeRoute(
      [
        { x: Number.NaN, z: 0 },
        { x: 1, z: 2 },
      ],
      7,
      true,
      R,
    );
    expect(bad.waypoints).toEqual([{ x: 1, z: 2 }]);
    expect(bad.activeIndex).toBe(1);
    expect(bad.engaged).toBe(false);
    expect(engageRoute(EMPTY_ROUTE).engaged).toBe(false);
  });

  it('reaches any point by turning: arrival radius covers the turning radius', () => {
    const maxDiameter = Math.max(
      CFG.steering.turningDiameterSurfacedM,
      CFG.steering.turningDiameterSubmergedM,
    );
    expect(R.arrivalRadiusM).toBeGreaterThanOrEqual(maxDiameter / 2);
  });
});

describe('route following in the simulation', () => {
  function sail(start: SubmarineState, seconds: number, each?: (s: SubmarineState) => void) {
    let s = start;
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      s = stepSubmarine(s, CFG, DT);
      each?.(s);
    }
    return s;
  }

  it('steers through every waypoint in order with the boat’s own turning and speed', () => {
    const waypoints = [
      { x: 1200, z: 1500 },
      { x: 1200, z: 3500 },
      { x: -500, z: 4500 },
    ];
    const start = apply(boat(), ...routeOf(waypoints));
    let maxStep = 0;
    let maxTurn = 0;
    let previous = start;
    const closest = waypoints.map(() => Infinity);
    const end = sail(start, 1400, (s) => {
      maxStep = Math.max(
        maxStep,
        Math.hypot(s.positionM.x - previous.positionM.x, s.positionM.z - previous.positionM.z),
      );
      maxTurn = Math.max(
        maxTurn,
        Math.abs(shortestHeadingDeltaDeg(previous.headingDeg, s.headingDeg)),
      );
      waypoints.forEach((p, i) => {
        closest[i] = Math.min(closest[i]!, Math.hypot(p.x - s.positionM.x, p.z - s.positionM.z));
      });
      previous = s;
    });
    for (const d of closest) expect(d).toBeLessThanOrEqual(R.arrivalRadiusM);
    expect(end.route).toMatchObject({ engaged: false, activeIndex: 3 });
    // Physical limits hold: no jumps, yaw within the boat's turning ability.
    expect(maxStep).toBeLessThanOrEqual(CFG.maxSpeedSurfacedMps * DT * 1.05);
    expect(maxTurn).toBeLessThan(5 * DT);
  });

  it('reaches a waypoint close abeam by turning, not by circling it forever', () => {
    const start = apply(boat(), ...routeOf([{ x: 250, z: 0 }]));
    const end = sail(start, 400);
    expect(end.route?.engaged).toBe(false);
    expect(end.route?.activeIndex).toBe(1);
  });

  it('cannot turn the boat at rest: the order stands until there is way on', () => {
    const start = apply(boat('allStop'), ...routeOf([{ x: 1000, z: 0 }]));
    const end = sail(start, 60);
    expect(end.headingDeg).toBe(0);
    expect(end.targetHeadingDeg).toBeCloseTo(90, 6);
    expect(end.route?.engaged).toBe(true);
  });

  it('a captain’s course or rudder cancels the route; resuming continues the same leg', () => {
    const waypoints = [
      { x: 0, z: 1500 },
      { x: 1500, z: 1500 },
    ];
    let s = sail(apply(boat(), ...routeOf(waypoints)), 360);
    expect(s.route?.activeIndex).toBe(1);
    s = apply(s, { type: 'setHeading', headingDeg: 300 });
    expect(s.route?.engaged).toBe(false);
    s = sail(s, 5);
    expect(s.targetHeadingDeg).toBe(300);
    s = apply(s, { type: 'followRoute', following: true });
    expect(s.route).toMatchObject({ engaged: true, activeIndex: 1 });
    s = apply(s, { type: 'setRudder', rudderDeg: 10 });
    expect(s.route?.engaged).toBe(false);
  });

  it('cancelling holds the present course', () => {
    let s = sail(apply(boat(), ...routeOf([{ x: 3000, z: 3000 }])), 60);
    s = apply(s, { type: 'followRoute', following: false });
    expect(s.route?.engaged).toBe(false);
    expect(s.targetHeadingDeg).toBe(s.headingDeg);
  });

  it('editing the route while following keeps following it', () => {
    let s = sail(apply(boat(), ...routeOf([{ x: 0, z: 5000 }])), 10);
    s = apply(s, {
      type: 'setRoute',
      waypoints: [
        { x: 0, z: 5000 },
        { x: 900, z: 7000 },
      ],
    });
    expect(s.route).toMatchObject({ engaged: true, activeIndex: 0 });
    expect(s.route?.waypoints).toHaveLength(2);
  });
});
