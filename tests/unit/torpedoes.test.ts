import { describe, expect, it } from 'vitest';
import { DEFAULT_SUBMARINE_CONFIG as CFG } from '../../src/simulation/config.ts';
import {
  applyShipHit,
  createMerchantShip,
  testSegmentShipCollision,
} from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import type { SubmarineState } from '../../src/simulation/types.ts';

const DT = 1 / 30;

function baseSub(overrides: Partial<SubmarineState> = {}): SubmarineState {
  return {
    positionM: { x: 0, z: 0 },
    headingDeg: 90,
    speedMps: 0,
    depthM: CFG.dive.surfacedDraughtM,
    targetHeadingDeg: 90,
    targetSpeedMps: 0,
    targetDepthM: 0,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'CLOSED',
    torpedoDoorProgress: 0,
    torpedoesRemaining: CFG.initialTorpedoes,
    sternTorpedoesRemaining: CFG.initialSternTorpedoes,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(CFG.dive.surfacedDraughtM, CFG.dive),
    ...overrides,
  };
}

describe('torpedo door state machine', () => {
  it('transitions CLOSED -> OPENING -> OPEN -> CLOSING -> CLOSED cleanly', () => {
    const sim = new Simulation(baseSub(), CFG);
    expect(sim.snapshot.submarine.torpedoDoorState).toBe('CLOSED');
    expect(sim.snapshot.submarine.torpedoDoorProgress).toBe(0);

    // Start opening.
    const opening = sim.step(DT, [{ type: 'toggleTorpedoDoor' }]);
    expect(opening.submarine.torpedoDoorState).toBe('OPENING');
    expect(opening.submarine.torpedoDoorProgress).toBeGreaterThan(0);
    expect(opening.submarine.torpedoDoorProgress).toBeLessThan(1);

    // Toggle requests while OPENING are ignored (no overlapping/contradictory reversal).
    const ignoredDuringOpen = sim.step(DT, [{ type: 'toggleTorpedoDoor' }]);
    expect(ignoredDuringOpen.submarine.torpedoDoorState).toBe('OPENING');
    expect(ignoredDuringOpen.submarine.torpedoDoorProgress).toBeGreaterThan(
      opening.submarine.torpedoDoorProgress,
    );

    // Advance until fully OPEN.
    let snap = ignoredDuringOpen;
    for (let i = 0; i < 120; i++) snap = sim.step(DT);
    expect(snap.submarine.torpedoDoorState).toBe('OPEN');
    expect(snap.submarine.torpedoDoorProgress).toBe(1);

    // Start closing.
    const closing = sim.step(DT, [{ type: 'toggleTorpedoDoor' }]);
    expect(closing.submarine.torpedoDoorState).toBe('CLOSING');
    expect(closing.submarine.torpedoDoorProgress).toBeLessThan(1);

    // Toggle requests while CLOSING are ignored.
    const ignoredDuringClose = sim.step(DT, [{ type: 'toggleTorpedoDoor' }]);
    expect(ignoredDuringClose.submarine.torpedoDoorState).toBe('CLOSING');
    expect(ignoredDuringClose.submarine.torpedoDoorProgress).toBeLessThan(
      closing.submarine.torpedoDoorProgress,
    );

    // Advance until fully CLOSED.
    snap = ignoredDuringClose;
    for (let i = 0; i < 120; i++) snap = sim.step(DT);
    expect(snap.submarine.torpedoDoorState).toBe('CLOSED');
    expect(snap.submarine.torpedoDoorProgress).toBe(0);
  });

  it('rejects torpedo launch unless the outer door is fully OPEN', () => {
    const sim = new Simulation(baseSub(), CFG);
    // CLOSED -> rejected.
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    expect(sim.snapshot.torpedoes.length).toBe(0);
    expect(sim.snapshot.submarine.torpedoesRemaining).toBe(CFG.initialTorpedoes);

    // OPENING -> rejected.
    sim.step(DT, [{ type: 'toggleTorpedoDoor' }]);
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    expect(sim.snapshot.submarine.torpedoDoorState).toBe('OPENING');
    expect(sim.snapshot.torpedoes.length).toBe(0);
    expect(sim.snapshot.submarine.torpedoesRemaining).toBe(CFG.initialTorpedoes);

    // Wait until OPEN -> accepted!
    for (let i = 0; i < 100; i++) sim.step(DT);
    expect(sim.snapshot.submarine.torpedoDoorState).toBe('OPEN');
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    expect(sim.snapshot.torpedoes.length).toBe(1);
    expect(sim.snapshot.submarine.torpedoesRemaining).toBe(CFG.initialTorpedoes - 1);

    // Immediate second launch during cooldown -> rejected.
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    expect(sim.snapshot.torpedoes.length).toBe(1);

    // CLOSING -> rejected even after cooldown.
    for (let i = 0; i < 60; i++) sim.step(DT);
    sim.step(DT, [{ type: 'toggleTorpedoDoor' }]);
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    expect(sim.snapshot.submarine.torpedoDoorState).toBe('CLOSING');
    expect(sim.snapshot.torpedoes.length).toBe(1);
  });
});

describe('torpedo movement, collision, ship damage and expiration', () => {
  it('spawns aligned with the bow tube, travels underwater, impacts the merchant ship and applies progressive damage', () => {
    const merchant = createMerchantShip({
      id: 'merchant-test',
      positionM: { x: 240, z: 0 },
      headingDeg: 10,
      maxHits: 2,
    });
    const sim = new Simulation(baseSub({ torpedoDoorState: 'OPEN', torpedoDoorProgress: 1 }), CFG, [
      merchant,
    ]);

    const afterLaunch = sim.step(DT, [{ type: 'launchTorpedo' }]);
    const torp = afterLaunch.torpedoes[0]!;
    expect(torp.positionM.x).toBeGreaterThan(CFG.torpedoTubeForwardM);
    expect(torp.depthM).toBeGreaterThanOrEqual(CFG.torpedoTubeDepthOffsetM);
    expect(torp.headingDeg).toBe(90);

    // Run until first impact.
    let hitSnap = afterLaunch;
    for (let i = 0; i < 600 && hitSnap.impacts.length === 0; i++) {
      hitSnap = sim.step(DT);
    }
    expect(hitSnap.impacts.length).toBe(1);
    expect(hitSnap.torpedoes.length).toBe(0);
    expect(hitSnap.ships[0]!.hitCount).toBe(1);
    expect(hitSnap.ships[0]!.damageState).toBe('damaged');
    expect(Math.abs(hitSnap.ships[0]!.damageListDeg)).toBeGreaterThan(0);
    expect(hitSnap.ships[0]!.damageSinkM).toBeGreaterThan(0);

    // Fire a second torpedo to reach heavilyDamaged.
    for (let i = 0; i < 60; i++) sim.step(DT);
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    let secondHit = sim.snapshot;
    for (let i = 0; i < 600 && secondHit.ships[0]!.hitCount < 2; i++) {
      secondHit = sim.step(DT);
    }
    expect(secondHit.ships[0]!.hitCount).toBe(2);
    expect(secondHit.ships[0]!.damageState).toBe('heavilyDamaged');
  });

  it('expires torpedoes that travel beyond max range or lifetime and prunes old impacts', () => {
    const sim = new Simulation(
      baseSub({ torpedoDoorState: 'OPEN', torpedoDoorProgress: 1 }),
      { ...CFG, torpedoMaxRangeM: 100, impactRetentionS: 2 },
      [],
    );
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    expect(sim.snapshot.torpedoes.length).toBe(1);
    for (let i = 0; i < 300; i++) sim.step(DT);
    expect(sim.snapshot.torpedoes.length).toBe(0);
  });

  it('uses swept oriented-box collision so torpedoes miss below keel or outside beam', () => {
    const ship = createMerchantShip({ positionM: { x: 100, z: 0 }, headingDeg: 0 });
    const hit = testSegmentShipCollision(80, 0, 120, 0, 3.0, 0.27, ship);
    expect(hit).not.toBeNull();
    expect(hit!.worldX).toBeCloseTo(100 - ship.hull.halfBeamM - 0.27, 4);

    // Passing well beneath the keel misses cleanly.
    expect(testSegmentShipCollision(80, 0, 120, 0, 20.0, 0.27, ship)).toBeNull();
    // Passing ahead of the bow misses cleanly.
    expect(testSegmentShipCollision(80, 90, 120, 90, 3.0, 0.27, ship)).toBeNull();

    const damaged = applyShipHit(ship, -4);
    expect(damaged.damageListDeg).toBeLessThan(0);
    expect(damaged.damageState).toBe('damaged');
  });

  it('launches stern Tube V torpedoes astern when doors are open and respects dedicated stern ammo', () => {
    const targetAstern = createMerchantShip({
      id: 'merchant-stern',
      positionM: { x: -240, z: 0 },
      headingDeg: 0,
      maxHits: 2,
    });
    const sim = new Simulation(baseSub(), CFG, [targetAstern]);

    // Rejected while closed.
    sim.step(DT, [{ type: 'launchSternTorpedo' }]);
    expect(sim.snapshot.torpedoes.length).toBe(0);
    expect(sim.snapshot.submarine.sternTorpedoesRemaining).toBe(CFG.initialSternTorpedoes);

    // Open outer doors.
    sim.step(DT, [{ type: 'toggleTorpedoDoor' }]);
    for (let i = 0; i < 100; i++) sim.step(DT);
    expect(sim.snapshot.submarine.torpedoDoorState).toBe('OPEN');

    // Launch Tube V: heading is opposite submarine heading (90 -> 270 deg), spawned at stern muzzle.
    const after = sim.step(DT, [{ type: 'launchSternTorpedo' }]);
    expect(after.torpedoes.length).toBe(1);
    const torp = after.torpedoes[0]!;
    expect(torp.tubeSide).toBe('stern');
    expect(torp.headingDeg).toBe(270);
    expect(torp.positionM.x).toBeLessThan(CFG.sternTorpedoTubeForwardM);
    expect(after.submarine.sternTorpedoesRemaining).toBe(CFG.initialSternTorpedoes - 1);
    expect(after.submarine.torpedoesRemaining).toBe(CFG.initialTorpedoes);

    // Wait past cooldown: second stern launch rejected because stern ammo is exhausted, bow still works.
    for (let i = 0; i < 60; i++) sim.step(DT);
    sim.step(DT, [{ type: 'launchSternTorpedo' }]);
    expect(sim.snapshot.torpedoes.length).toBe(1);
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    expect(sim.snapshot.torpedoes.length).toBe(2);

    // Stern torpedo travels astern and hits the target ship behind the submarine.
    let hitSnap = sim.snapshot;
    for (let i = 0; i < 600 && hitSnap.impacts.length === 0; i++) hitSnap = sim.step(DT);
    expect(hitSnap.impacts.length).toBe(1);
    expect(hitSnap.ships[0]!.hitCount).toBe(1);
  });

  it('cycles bow launches across all four Type VIIC tubes (I-IV) with upper and lower depths', () => {
    const sim = new Simulation(baseSub({ torpedoDoorState: 'OPEN', torpedoDoorProgress: 1 }), CFG);
    const tubes: Array<{ idx: number | undefined; side: string; depth: number }> = [];
    for (let shot = 0; shot < 4; shot++) {
      const snap = sim.step(DT, [{ type: 'launchTorpedo' }]);
      const t = snap.torpedoes.at(-1)!;
      tubes.push({ idx: t.tubeIndex, side: t.tubeSide, depth: t.depthM });
      for (let i = 0; i < 50; i++) sim.step(DT);
    }
    expect(tubes.map((t) => t.idx)).toEqual([1, 2, 3, 4]);
    expect(tubes.map((t) => t.side)).toEqual(['starboard', 'port', 'starboard', 'port']);
    // Lower tubes III and IV start deeper than upper tubes I and II.
    expect(tubes[2]!.depth).toBeGreaterThan(tubes[0]!.depth + 0.8);
    expect(tubes[3]!.depth).toBeGreaterThan(tubes[1]!.depth + 0.8);
  });

  it('ramps torpedo propulsion and power progressively to 100% over torpedoPowerRampS', () => {
    const sim = new Simulation(baseSub({ torpedoDoorState: 'OPEN', torpedoDoorProgress: 1 }), CFG);
    const launched = sim.step(DT, [{ type: 'launchTorpedo' }]);
    const t0 = launched.torpedoes[0]!;
    expect(t0.speedMps).toBeLessThan(CFG.torpedoCruiseSpeedMps * 0.5);
    expect(t0.powerFraction ?? 0).toBeLessThan(0.1);

    // Mid-ramp (~2 s): still accelerating and below 100% power.
    for (let i = 0; i < 60; i++) sim.step(DT);
    const tMid = sim.snapshot.torpedoes[0]!;
    expect(tMid.speedMps).toBeGreaterThan(t0.speedMps);
    expect(tMid.speedMps).toBeLessThan(CFG.torpedoCruiseSpeedMps);
    expect(tMid.powerFraction ?? 0).toBeGreaterThan(0.2);
    expect(tMid.powerFraction ?? 0).toBeLessThan(0.8);

    // Past torpedoPowerRampS (~8 s): reaches full 100% cruise speed & power.
    for (let i = 0; i < 180; i++) sim.step(DT);
    const tFull = sim.snapshot.torpedoes[0]!;
    expect(tFull.powerFraction).toBe(1);
    expect(tFull.speedMps).toBeCloseTo(CFG.torpedoCruiseSpeedMps, 2);
  });
});
