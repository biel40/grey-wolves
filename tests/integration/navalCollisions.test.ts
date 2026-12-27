import { describe, expect, it } from 'vitest';
import { DEFAULT_SUBMARINE_CONFIG, WOLFPACK_CONFIG } from '../../src/simulation/config.ts';
import { wolfpackConvoy } from '../../src/gameplay/wolfpack.ts';
import { spawnNavalGroup } from '../../src/simulation/navalGroups.ts';
import {
  applyShipDebugPatch,
  createGClassDestroyer,
  createMerchantShip,
} from '../../src/simulation/ships.ts';
import type { NavalShipState } from '../../src/simulation/types.ts';
import { FAR_BOAT, boat, collisionRun } from '../helpers/collisions.ts';

const shipOf = (run: ReturnType<typeof collisionRun>, id: string): NavalShipState =>
  run.sim.snapshot.ships.find((s) => s.id === id)!;

describe('boat against a freighter', () => {
  it('1. a head-on ram stops the boat, damages its bow and barely moves the freighter', () => {
    const run = collisionRun(boat({ speedMps: 5, targetSpeedMps: 5 }), [
      createMerchantShip({ id: 'm', positionM: { x: 0, z: 60 }, headingDeg: 90 }),
    ]);
    run.advance(20);
    expect(run.impacts).toHaveLength(1);
    const hit = run.impacts[0]!;
    expect(hit.severity).toBe('severe');
    const side = hit.a.id === 'submarine' ? hit.a : hit.b;
    expect(side.zone).toBe('bow');
    expect(side.localZ).toBeGreaterThan(30);
    const { submarine } = run.sim.snapshot;
    expect(submarine.pressure!.hullIntegrity).toBeLessThan(0.85);
    expect(submarine.damage!.subsystems.torpedoTubes.health).toBeLessThan(0.8);
    expect(submarine.speedMps).toBeLessThan(0.6);
    expect(submarine.speedMps).toBeGreaterThan(-0.05);
    expect(shipOf(run, 'm').contactMotion).toBeDefined();
    expect(Math.abs(shipOf(run, 'm').positionM.z - 60)).toBeLessThan(6);
    expect(run.maxDepthM).toBeLessThan(1);
    expect(run.sim.snapshot.impacts).toHaveLength(0);
  });

  it('2. a glancing contact scrapes, costs little speed and turns the boat along the hull', () => {
    const run = collisionRun(
      boat({ speedMps: 5, targetSpeedMps: 5, headingDeg: 6, targetHeadingDeg: 6 }),
      [createMerchantShip({ id: 'm', positionM: { x: 18, z: 80 }, headingDeg: 0 })],
    );
    run.advance(14);
    expect(run.events.every((e) => e.severity === 'light')).toBe(true);
    expect(run.events.some((e) => e.kind === 'scrape')).toBe(true);
    const { submarine } = run.sim.snapshot;
    expect(submarine.speedMps).toBeGreaterThan(4);
    expect(submarine.speedMps).toBeLessThan(4.99);
    expect(submarine.headingDeg).toBeLessThan(5);
    expect(submarine.pressure!.hullIntegrity).toBeGreaterThan(0.95);
    expect(shipOf(run, 'm').damageState).toBe('intact');
  });

  it('3. passes under a line of ships with enough depth and touches at a shallower one', () => {
    const line = (): NavalShipState[] =>
      [60, 200, 340].map((z, i) =>
        createMerchantShip({ id: `m${i}`, positionM: { x: 0, z }, headingDeg: 90 }),
      );
    const deep = collisionRun(
      boat({ speedMps: 3, targetSpeedMps: 3, depthM: 25, targetDepthM: 25 }),
      line(),
    );
    deep.advance(230, [{ type: 'setSpeed', speedMps: 3 }]);
    expect(deep.sim.snapshot.submarine.positionM.z).toBeGreaterThan(350);
    expect(deep.events).toHaveLength(0);
    const shallow = collisionRun(
      boat({ speedMps: 3, targetSpeedMps: 3, depthM: 13, targetDepthM: 13 }),
      line(),
    );
    shallow.advance(60, [{ type: 'setSpeed', speedMps: 3 }]);
    expect(shallow.impacts.length).toBeGreaterThan(0);
  });

  it('4. surfacing under a freighter strikes its keel and holds the boat down', () => {
    const run = collisionRun(
      boat({ depthM: 25, targetDepthM: 25, speedMps: 1, targetSpeedMps: 1 }),
      [createMerchantShip({ id: 'm', positionM: { x: 0, z: 25 }, headingDeg: 0 })],
    );
    run.advance(60, [{ type: 'setDepth', depthM: 0 }]);
    const hit = run.impacts[0]!;
    expect(hit.a.id === 'm' ? hit.a.zone : hit.b.zone).toBe('keel');
    expect(hit.heightM).toBeLessThan(-6);
    expect(run.sim.snapshot.submarine.depthM).toBeGreaterThan(14);
    expect(shipOf(run, 'm').damageSinkM).toBe(0);
  });

  it('8. collides with a half-sunk hull and with a wreck while it is on the scene', () => {
    const sinking = applyShipDebugPatch(
      createMerchantShip({ id: 'm', positionM: { x: 0, z: 55 }, headingDeg: 90, founderS: 90 }),
      { aiState: 'SINKING' },
    );
    const run = collisionRun(boat(), [sinking]);
    run.advance(25);
    expect(shipOf(run, 'm').hullMotion!.aft.sinkM).toBeGreaterThan(0.5);
    expect(run.impacts).toHaveLength(0);
    run.advance(45, [{ type: 'setSpeed', speedMps: 6 }]);
    expect(run.impacts.length).toBeGreaterThan(0);
    expect(run.maxDepthM).toBeLessThan(1.6);

    // Let another hull settle on a 45 m bottom, then sail into the wreck.
    const shallows = { ...DEFAULT_SUBMARINE_CONFIG.bathymetry, overrideDepthM: 45, reliefScale: 0 };
    const lost = applyShipDebugPatch(
      createMerchantShip({ id: 'w', positionM: { x: 0, z: 60 }, headingDeg: 90, founderS: 20 }),
      { aiState: 'SINKING' },
    );
    const sinkingRun = collisionRun(FAR_BOAT, [lost], { bathymetry: shallows });
    for (let i = 0; i < 40 && !shipOf(sinkingRun, 'w').hullMotion?.allResting; i++) {
      sinkingRun.advance(5);
    }
    const wreck = shipOf(sinkingRun, 'w');
    expect(wreck.hullMotion!.allResting).toBe(true);
    const above = collisionRun(boat({ depthM: 14, targetDepthM: 14 }), [wreck], {
      bathymetry: shallows,
      wreckRetentionS: 1000,
    });
    above.advance(90, [{ type: 'setSpeed', speedMps: 3 }]);
    expect(above.events).toHaveLength(0);
    const into = collisionRun(boat({ depthM: 40, targetDepthM: 40 }), [wreck], {
      bathymetry: shallows,
      wreckRetentionS: 1000,
    });
    into.advance(90, [{ type: 'setSpeed', speedMps: 3 }]);
    expect(into.impacts.length).toBeGreaterThan(0);
    expect(shipOf(into, 'w').positionM).toEqual(wreck.positionM);
  });

  it('9. engines cannot push the boat through a hull', () => {
    const run = collisionRun(boat({ speedMps: 2, targetSpeedMps: 2 }), [
      createMerchantShip({ id: 'm', positionM: { x: 0, z: 50 }, headingDeg: 90 }),
    ]);
    run.advance(180, [{ type: 'setEngineOrder', order: 'aheadFlank' }]);
    const { submarine, collisionContacts } = run.sim.snapshot;
    const ship = shipOf(run, 'm');
    expect(submarine.positionM.z).toBeLessThan(ship.positionM.z - 35);
    expect(run.maxDepthM).toBeLessThan(1);
    expect(collisionContacts![0]?.depthM ?? 0).toBeLessThan(0.3);
    // One blow, not one per tick.
    expect(run.impacts.length).toBeLessThanOrEqual(2);
  });
});

describe('surface ships', () => {
  it('5. two freighters on crossing courses crush plating and lose way without being thrown', () => {
    const run = collisionRun(FAR_BOAT, [
      createMerchantShip({ id: 'a', positionM: { x: 0, z: 0 }, headingDeg: 0, speedMps: 4.5 }),
      createMerchantShip({ id: 'b', positionM: { x: 90, z: 90 }, headingDeg: 270, speedMps: 4.5 }),
    ]);
    run.advance(60);
    expect(run.impacts.length).toBeGreaterThan(0);
    expect(['moderate', 'severe', 'critical']).toContain(run.impacts[0]!.severity);
    expect(run.sim.snapshot.ships.some((s) => s.damageState !== 'intact')).toBe(true);
    // A blow is not a torpedo hit: no group alert, no kill credit.
    expect(run.sim.snapshot.ships.every((s) => s.hitCount === 0)).toBe(true);
    expect(run.maxDepthM).toBeLessThan(1);
    expect(run.maxJumpMps).toBeLessThan(6);
  });

  it('6. a destroyer ramming the boat sinks it and is damaged itself', () => {
    const run = collisionRun(boat(), [
      createGClassDestroyer({
        id: 'd',
        positionM: { x: 110, z: 0 },
        headingDeg: 270,
        speedMps: 14,
        waypoints: [{ x: -2000, z: 0, speedMps: 14 }],
      }),
    ]);
    run.advance(15);
    expect(run.impacts[0]!.severity).toBe('critical');
    expect(run.sim.snapshot.submarine.pressure!.implosion?.cause).toBe('collision');
    const destroyer = shipOf(run, 'd');
    expect(destroyer.damageState).toBe('damaged');
    expect(destroyer.structure!.sections.at(-1)!.integrity).toBeLessThan(0.95);
    expect(destroyer.structure!.sections.every((s) => s.fire === 0)).toBe(true);
    expect(run.maxJumpMps).toBeLessThan(15);
  });

  it('keeps ships apart in a head-on meeting, but not when one cannot steer', () => {
    const meeting = (helm: boolean): number => {
      const course = { x: 0, z: 4000, speedMps: 4.6 };
      const run = collisionRun(FAR_BOAT, [
        createMerchantShip({
          id: 'a',
          positionM: { x: 0, z: 0 },
          headingDeg: 0,
          speedMps: 4.6,
          ...(helm ? { waypoints: [course] } : {}),
        }),
        createMerchantShip({
          id: 'b',
          positionM: { x: 5, z: 900 },
          headingDeg: 180,
          speedMps: 4.6,
          ...(helm ? { waypoints: [{ x: 0, z: -4000, speedMps: 4.6 }] } : {}),
        }),
      ]);
      run.advance(150);
      return run.impacts.length;
    };
    expect(meeting(true)).toBe(0);
    expect(meeting(false)).toBeGreaterThan(0);
  });

  it('steers clear of a disabled ship gradually', () => {
    const run = collisionRun(FAR_BOAT, [
      createMerchantShip({
        id: 'a',
        positionM: { x: 0, z: 0 },
        headingDeg: 0,
        speedMps: 4.6,
        waypoints: [{ x: 0, z: 3000, speedMps: 4.6 }],
      }),
      createMerchantShip({ id: 'adrift', positionM: { x: 0, z: 700 }, headingDeg: 90 }),
    ]);
    let turnedDeg = 0;
    for (let i = 0; i < 220; i++) {
      const before = shipOf(run, 'a').headingDeg;
      run.advance(1);
      const change = Math.abs(((shipOf(run, 'a').headingDeg - before + 540) % 360) - 180);
      turnedDeg = Math.max(turnedDeg, change);
    }
    expect(run.impacts).toHaveLength(0);
    expect(turnedDeg).toBeGreaterThan(0.1);
    expect(turnedDeg).toBeLessThan(1.9);
    expect(shipOf(run, 'a').positionM.z).toBeGreaterThan(780);
  });
});

describe('time and scale', () => {
  it('10. gives the same result at any frame rate and never tunnels on long steps', () => {
    const ram = (dtS: number) => {
      const run = collisionRun(
        boat({ speedMps: 8, targetSpeedMps: 8 }),
        [
          createGClassDestroyer({
            id: 'd',
            positionM: { x: 0, z: 120 },
            headingDeg: 180,
            speedMps: 15,
            waypoints: [{ x: 0, z: -3000, speedMps: 15 }],
          }),
        ],
        { dtS },
      );
      run.advance(12);
      return run;
    };
    // Every frame rate and compression runs the same fixed ticks; only the step size could differ.
    expect(ram(1 / 30).impacts).toEqual(ram(1 / 30).impacts);
    for (const dtS of [1 / 60, 0.1, 0.5, 1]) {
      const run = ram(dtS);
      expect(run.impacts.length, `dt ${dtS}`).toBeGreaterThan(0);
      expect(run.impacts[0]!.severity, `dt ${dtS}`).toBe('critical');
    }
  });

  it('warns of an approaching hull in three dimensions', () => {
    const merchant = (): NavalShipState =>
      createMerchantShip({ id: 'm', positionM: { x: 0, z: 80 }, headingDeg: 90 });
    const shallow = collisionRun(boat({ speedMps: 5, targetSpeedMps: 5 }), [merchant()]);
    shallow.advance(1);
    expect(shallow.sim.snapshot.collisionWarning?.shipId).toBe('m');
    const deep = collisionRun(
      boat({ speedMps: 5, targetSpeedMps: 5, depthM: 40, targetDepthM: 40 }),
      [merchant()],
    );
    deep.advance(1);
    expect(deep.sim.snapshot.collisionWarning).toBeNull();
  });

  it('11. sails the 50-ship Wolfpack convoy without contacts and with few close pairs', () => {
    const composition = wolfpackConvoy();
    const { group, ships } = spawnNavalGroup(composition, WOLFPACK_CONFIG.groupConfig);
    expect(ships).toHaveLength(50);
    const run = collisionRun(FAR_BOAT, ships, {
      groups: [group],
      groupConfig: WOLFPACK_CONFIG.groupConfig,
    });
    run.advance(120);
    expect(run.events).toHaveLength(0);
    // 1,275 possible pairs; the broad phase leaves almost none.
    expect(run.sim.collisions.candidatePairs).toBeLessThan(10);
  });
});
