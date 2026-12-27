import { describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { shortestHeadingDeltaDeg } from '../../src/simulation/math.ts';
import {
  applyShipHit,
  createGClassDestroyer,
  createMerchantShip,
  createNavalVessel,
  stepShips,
  testSegmentShipCollision,
} from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { NavalShipState } from '../../src/simulation/types.ts';
import { getVesselClassConfig, VESSEL_CLASS_REGISTRY } from '../../src/simulation/vesselClasses.ts';

const DT = 1 / 30;

function runSim(sim: Simulation, seconds: number, dt = DT): void {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) sim.step(dt);
}

describe('enemy naval class registry & vessel factories', () => {
  it('registers G-class destroyer with historical proportions and hostile Royal Navy identity', () => {
    const cls = getVesselClassConfig('gClassDestroyer');
    expect(cls).toBe(VESSEL_CLASS_REGISTRY.gClassDestroyer);
    expect(cls.faction).toBe('royalNavy');
    expect(cls.affiliation).toBe('hostile');
    expect(cls.role).toBe('destroyer');
    expect(cls.hull.halfLengthM * 2).toBeCloseTo(98.5, 1);
    expect(cls.hull.halfBeamM * 2).toBeCloseTo(10.1, 1);
    expect(cls.hull.draughtM).toBeCloseTo(3.8, 1);
    expect(cls.navigation.maxSpeedMps).toBeGreaterThan(17);

    const dd = createGClassDestroyer({ positionM: { x: 200, z: 100 } });
    expect(dd.shipClass).toBe('gClassDestroyer');
    expect(dd.faction).toBe('royalNavy');
    expect(dd.affiliation).toBe('hostile');
    expect(dd.integrity).toBe(1);
    expect(dd.ai?.state).toBe('IDLE');
  });

  it('creates extensible vessels via createNavalVessel without altering merchant behavior', () => {
    const merchant = createMerchantShip({ positionM: { x: 100, z: 0 } });
    expect(merchant.ai).toBeUndefined();
    const list = [merchant];
    expect(stepShips(list, DT)).toBe(list); // static merchant stays allocation-free

    const custom = createNavalVessel({
      id: 'escort-7',
      name: 'HMS Glowworm (H92)',
      shipClass: 'gClassDestroyer',
      positionM: { x: 0, z: 0 },
      waypoints: [{ x: 0, z: 500 }],
    });
    expect(custom.id).toBe('escort-7');
    expect(custom.name).toBe('HMS Glowworm (H92)');
    expect(custom.ai?.state).toBe('PATROL');
  });
});

/** Boat well clear of the vessels under test: hulls cannot share a position. */
const DISTANT_BOAT = {
  ...TRAINING_SCENARIO.initialSubmarine,
  positionM: { x: -5000, z: -5000 },
};

describe('autonomous surface vessel navigation', () => {
  it('accelerates smoothly, turns gradually without instant snaps, and reaches waypoints', () => {
    const dd = createGClassDestroyer({
      positionM: { x: 0, z: 0 },
      headingDeg: 0,
      speedMps: 0,
      waypoints: [
        { x: 300, z: 0, speedMps: 10 },
        { x: 300, z: 300, speedMps: 10 },
      ],
      loopPatrol: false,
    });

    const sim = new Simulation(DISTANT_BOAT, DEFAULT_SUBMARINE_CONFIG, [dd]);
    let prevHeading = dd.headingDeg;
    let prevSpeed = dd.speedMps;
    let maxHeadingStepDeg = 0;
    let maxSpeedStepMps = 0;
    let sawHeel = false;

    for (let i = 0; i < 30 * 115; i++) {
      const snap = sim.step(DT);
      const cur = snap.ships[0]!;
      const dH = Math.abs(shortestHeadingDeltaDeg(prevHeading, cur.headingDeg));
      const dV = Math.abs(cur.speedMps - prevSpeed);
      if (dH > maxHeadingStepDeg) maxHeadingStepDeg = dH;
      if (dV > maxSpeedStepMps) maxSpeedStepMps = dV;
      if (Math.abs(cur.turnHeelDeg ?? 0) > 0.5) sawHeel = true;
      prevHeading = cur.headingDeg;
      prevSpeed = cur.speedMps;
    }

    const finalShip = sim.snapshot.ships[0]!;
    // No instant rotations or speed teleports (max step bounded by configured rates).
    expect(maxHeadingStepDeg).toBeLessThan(0.25);
    expect(maxSpeedStepMps).toBeLessThan(0.05);
    expect(sawHeel).toBe(true);
    // Completed non-looping patrol route and decelerated smoothly to rest in IDLE.
    expect(finalShip.ai?.state).toBe('IDLE');
    expect(Math.hypot(finalShip.positionM.x - 300, finalShip.positionM.z - 300)).toBeLessThan(150);
    expect(finalShip.speedMps).toBeLessThan(0.2);
  });

  it('loops patrol waypoints continuously when loopPatrol is true', () => {
    const dd = createGClassDestroyer({
      positionM: { x: 0, z: 0 },
      headingDeg: 90,
      speedMps: 8,
      waypoints: [
        { x: 120, z: 0, speedMps: 9 },
        { x: 120, z: 120, speedMps: 9 },
        { x: 0, z: 120, speedMps: 9 },
        { x: 0, z: 0, speedMps: 9 },
      ],
      loopPatrol: true,
    });
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [dd]);
    const visited = new Set<number>();
    for (let i = 0; i < 30 * 110; i++) {
      const snap = sim.step(DT);
      const idx = snap.ships[0]?.ai?.patrol?.currentIndex;
      if (idx !== undefined) visited.add(idx);
    }
    expect(visited.size).toBe(4);
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('PATROL');
  });

  it('stays consistent across different simulation tick sizes and freezes while paused', () => {
    const make = (): NavalShipState =>
      createGClassDestroyer({
        positionM: { x: 0, z: 0 },
        headingDeg: 350,
        speedMps: 6,
        waypoints: [{ x: 180, z: 260, speedMps: 10 }],
        loopPatrol: false,
      });

    const coarse = new Simulation(DISTANT_BOAT, DEFAULT_SUBMARINE_CONFIG, [make()]);
    const fine = new Simulation(DISTANT_BOAT, DEFAULT_SUBMARINE_CONFIG, [make()]);
    runSim(coarse, 25, 1 / 30);
    runSim(fine, 25, 1 / 60);

    const a = coarse.snapshot.ships[0]!;
    const b = fine.snapshot.ships[0]!;
    expect(Math.hypot(a.positionM.x - b.positionM.x, a.positionM.z - b.positionM.z)).toBeLessThan(
      2.5,
    );
    expect(Math.abs(shortestHeadingDeltaDeg(a.headingDeg, b.headingDeg))).toBeLessThan(1.5);
    expect(a.speedMps).toBeCloseTo(b.speedMps, 1);

    // Pausing stops movement and AI clocks completely.
    coarse.step(DT, [{ type: 'pause', paused: true }]);
    const pausedAt = coarse.snapshot.ships[0]!;
    for (let i = 0; i < 60; i++) coarse.step(DT);
    expect(coarse.snapshot.ships[0]!.positionM).toEqual(pausedAt.positionM);
    expect(coarse.snapshot.ships[0]!.ai?.stateTimeS).toBe(pausedAt.ai?.stateTimeS);
  });
});

describe('AI state transitions, damage integration & destroyed lifecycle', () => {
  it('transitions PATROL -> DISABLED -> SINKING -> DESTROYED on torpedo hits and stops navigation', () => {
    const dd = createGClassDestroyer({
      positionM: { x: 250, z: 0 },
      headingDeg: 0,
      speedMps: 10,
      founderS: 30,
      waypoints: [
        { x: 250, z: 600, speedMps: 10 },
        { x: 500, z: 600, speedMps: 10 },
      ],
    });
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [dd]);
    runSim(sim, 2);
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('PATROL');
    const movingSpeed = sim.snapshot.ships[0]!.speedMps;
    expect(movingSpeed).toBeGreaterThan(8);

    // 1st full-power hit disables propulsion (integrity drops below disabledThreshold).
    sim.step(DT, [{ type: 'debugDamageVessel', shipId: 'destroyer-1', localX: 5, localZ: 4 }]);
    let cur = sim.snapshot.ships[0]!;
    expect(cur.hitCount).toBe(1);
    expect(cur.damageState).toBe('damaged');
    expect(cur.ai?.state).toBe('DISABLED');
    expect(sim.snapshot.impacts.length).toBe(1);

    // Navigation stops: vessel decelerates smoothly to 0 and does not turn.
    const headingAtDisable = cur.headingDeg;
    runSim(sim, 25);
    cur = sim.snapshot.ships[0]!;
    expect(cur.ai?.state).toBe('DISABLED');
    expect(cur.speedMps).toBe(0);
    expect(cur.headingDeg).toBeCloseTo(headingAtDisable, 5);

    // 2nd hit sinks the vessel (heavilyDamaged -> SINKING -> sunk/DESTROYED).
    sim.step(DT, [{ type: 'debugDamageVessel', shipId: 'destroyer-1', localX: -5, localZ: -6 }]);
    cur = sim.snapshot.ships[0]!;
    expect(cur.damageState).toBe('heavilyDamaged');
    expect(cur.integrity).toBe(0);
    expect(cur.ai?.state).toBe('SINKING');

    runSim(sim, 31);
    cur = sim.snapshot.ships[0]!;
    expect(cur.damageState).toBe('sunk');
    expect(cur.ai?.state).toBe('DESTROYED');
    expect(cur.speedMps).toBe(0);

    // No floating collision geometry once destroyed.
    expect(
      testSegmentShipCollision(
        cur.positionM.x - 40,
        cur.positionM.z,
        cur.positionM.x + 40,
        cur.positionM.z,
        3.0,
        0.27,
        cur,
      ),
    ).toBeNull();
    expect(applyShipHit(cur, 4)).toBe(cur);
  });

  it('registers real launched torpedo hits against a patrolling destroyer', () => {
    // Place destroyer directly ahead of the submarine (+X at 180 m), stationary in IDLE for a deterministic hit.
    const dd = createGClassDestroyer({
      positionM: { x: 180, z: 0 },
      headingDeg: 0,
      speedMps: 0,
    });
    const sub = {
      ...TRAINING_SCENARIO.initialSubmarine,
      headingDeg: 90,
      torpedoDoorState: 'OPEN' as const,
      torpedoDoorProgress: 1,
    };
    const sim = new Simulation(sub, DEFAULT_SUBMARINE_CONFIG, [dd]);
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    expect(sim.snapshot.torpedoes.length).toBe(1);

    runSim(sim, 14);
    expect(sim.snapshot.impacts.length).toBe(1);
    expect(sim.snapshot.impacts[0]?.targetId).toBe('destroyer-1');
    const struck = sim.snapshot.ships[0]!;
    expect(struck.hitCount).toBe(1);
    expect(struck.integrity).toBeLessThan(1);
    expect(struck.ai?.state).toBe('DISABLED');
  });

  it('supports debug overrides, respawn generation bump, and entity removal', () => {
    const dd = createGClassDestroyer({
      id: 'destroyer-1',
      positionM: { x: 300, z: 0 },
      headingDeg: 90,
      speedMps: 5,
    });
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [dd]);

    // Debug heading/speed override in IDLE.
    sim.step(DT, [
      {
        type: 'debugSetVessel',
        shipId: 'destroyer-1',
        aiState: 'IDLE',
        targetHeadingDeg: 180,
        targetSpeedMps: 12,
      },
    ]);
    runSim(sim, 20);
    expect(sim.snapshot.ships[0]!.speedMps).toBeGreaterThan(10);
    expect(Math.abs(shortestHeadingDeltaDeg(sim.snapshot.ships[0]!.headingDeg, 180))).toBeLessThan(
      5,
    );

    // Debug integrity -> DISABLED -> SINKING -> Respawn resets cleanly with incremented generation.
    sim.step(DT, [{ type: 'debugSetVessel', shipId: 'destroyer-1', integrity: 0.25 }]);
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('DISABLED');
    sim.step(DT, [{ type: 'debugSetVessel', shipId: 'destroyer-1', integrity: 0 }]);
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('SINKING');

    const fresh = createGClassDestroyer({
      id: 'destroyer-1',
      positionM: { x: 300, z: 0 },
      headingDeg: 0,
      waypoints: [{ x: 300, z: 500 }],
    });
    sim.step(DT, [{ type: 'debugRespawnVessel', ship: fresh }]);
    const respawned = sim.snapshot.ships[0]!;
    expect(respawned.damageState).toBe('intact');
    expect(respawned.integrity).toBe(1);
    expect(respawned.ai?.state).toBe('PATROL');
    expect(respawned.spawnGeneration).toBe(1);

    // Removal removes entity cleanly.
    sim.step(DT, [{ type: 'debugRemoveVessel', shipId: 'destroyer-1' }]);
    expect(sim.snapshot.ships).toHaveLength(0);
  });
});
