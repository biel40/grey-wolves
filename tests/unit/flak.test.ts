import {
  resolveArtilleryClassProfile,
  resolveArtilleryRecoilM,
} from '../../src/core/navalArtilleryProfiles.ts';
import {
  deckGunBreechOpen,
  flakBoltTravel,
  flakMagazineOut,
} from '../../src/rendering/uboat/gunAnimation.ts';
import { crossesAirframe } from '../../src/simulation/aviationCombat.ts';
import { FlakSight } from '../../src/ui/flakSight.ts';
import { expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { createFlight } from '../../src/simulation/aviation.ts';
import { PATROL_AIR } from '../../src/simulation/aviationConfig.ts';
import {
  DEFAULT_FLAK_CONFIG as cfg,
  createArtilleryMount,
  setMountAim,
} from '../../src/simulation/artilleryMount.ts';
import type { Command } from '../../src/simulation/types.ts';
const dt = 1 / 30;
it('sweeps through a banked wing and misses the space where its tip used to be', () => {
  const p = {
    ...createFlight(1, 'sunderland', { x: 0, z: 0 }, 0, { x: 10, z: 0 }),
    altitudeM: 100,
    bankDeg: 30,
  };
  const wing = (y: number) => crossesAirframe(p, { x: 12, y, z: -10 }, { x: 12, y, z: 10 });
  expect(wing(93)).toBe(true);
  expect(wing(100)).toBe(false);
});
const boat = { ...TRAINING_SCENARIO.initialSubmarine, headingDeg: 0, targetHeadingDeg: 0 };
const man: Command = { type: 'setFlakManned', manned: true };
const fire: Command = { type: 'fireFlak' };
const aim = (azimuthDeg: number, elevationDeg: number): Command => ({
  type: 'setFlakAim',
  azimuthDeg,
  elevationDeg,
});
function run(sim: Simulation, n: number, commands: Command[] = []) {
  for (let i = 0; i < n; i++) sim.step(dt, commands);
  return sim.snapshot.submarine.flak!;
}
it('cycles a full magazine, changes it, then stops at the last round without spending deck ammunition', () => {
  const sim = new Simulation(boat);
  sim.step(dt, [man, aim(0, 20)]);
  const deck = sim.snapshot.submarine.deckGun!.ammoRemaining;
  const burst = run(sim, 115, [fire]);
  expect(burst.shotsFired).toBe(20);
  expect(burst.reloadRemainingS).toBeGreaterThan(1);
  expect(
    sim.snapshot.ballisticShells?.some((s) => s.mountId === 'flak' && s.caliberMm === 20),
  ).toBe(true);
  expect(run(sim, 120, [fire]).shotsFired).toBeGreaterThan(20);
  expect(sim.snapshot.submarine.deckGun!.ammoRemaining).toBe(deck);
  const dry = new Simulation({ ...boat, flak: createArtilleryMount(cfg, { ammoRemaining: 2 }) });
  dry.step(dt, [man]);
  expect(run(dry, 100, [fire]).shotsFired).toBe(2);
  expect(dry.snapshot.submarine.flak?.blockReason).toBe('outOfAmmo');
});
it('traverses across the bow by the short arc and interlocks the tower, damaged mount and dive', () => {
  const sim = new Simulation(boat);
  sim.step(dt, [man, aim(178, 3)]);
  expect(run(sim, 110).obstructed).toBe(true);
  expect(run(sim, 10, [fire]).shotsFired).toBe(0);
  sim.step(dt, [aim(-178, 40)]);
  expect(Math.abs(run(sim, 4).azimuthDeg)).toBeGreaterThan(175);
  expect(run(sim, 30, [fire]).shotsFired).toBe(0);
  sim.step(dt, [aim(-178, 65)]);
  expect(run(sim, 40, [fire]).shotsFired).toBeGreaterThan(0);
  const before = sim.snapshot.submarine.flak!.shotsFired;
  sim.step(dt, [{ type: 'setDepth', depthM: 35, emergency: true }, fire]);
  expect(run(sim, 5, [fire])).toMatchObject({ manned: false, shotsFired: before });
  const damaged = new Simulation({ ...boat, flak: createArtilleryMount(cfg, { condition: 0 }) });
  damaged.step(dt, [man]);
  expect(run(damaged, 70, [fire]).shotsFired).toBe(0);
  expect(setMountAim(createArtilleryMount(cfg), 0, 100, cfg).targetElevationDeg).toBe(
    cfg.maxElevationDeg,
  );
});
it('shoots down an incoming aircraft with actual ballistic rounds and registers its crash', () => {
  const plane = createFlight(1, 'sunderland', { x: 0, z: -700 }, 0, { x: 0, z: 0 });
  const sim = new Simulation(boat, undefined, [], {
    aviation: { ...PATROL_AIR, initialFlights: [plane] },
  });
  sim.step(dt, [man]);
  let crashed = false;
  let reported = 0;
  for (let i = 0; i < 600; i++) {
    const p = sim.snapshot.aviation!.flights[0];
    if (!p) break;
    const t = Math.hypot(p.z, p.altitudeM) / cfg.muzzleVelocityMps;
    const angle =
      (Math.atan2(p.altitudeM + p.climb * t - cfg.localY + 4.9 * t * t, -p.z - p.speedMps * t) *
        180) /
      Math.PI;
    const snap = sim.step(dt, [aim(0, angle), fire]);
    if (snap.aviation!.notices.includes('down')) reported++;
    if (snap.aviation!.crashes.length) crashed = true;
  }
  expect(crashed).toBe(true);
  expect(reported).toBe(1);
  expect(sim.snapshot.aviation!.flights).toHaveLength(0);
});

it('leads only a spotted hostile and suppresses assistance in simulation mode', () => {
  const sight = new FlakSight();
  const camera = {
    eye: { x: 0, y: 4, z: 0 },
    projectToNdc(x: number, y: number, _z: number, out: { x: number; y: number }) {
      out.x = x;
      out.y = y;
    },
  };
  const enemy = {
    ...createFlight(1, 'hudson', { x: 0, z: 950 }, 90, { x: 900, z: 950 }),
    spotted: true,
  };
  const friend = { ...enemy, id: 2, z: 200, model: 'condor' as const };
  const sim = new Simulation(boat, undefined, [], {
    aviation: { ...PATROL_AIR, initialFlights: [friend, enemy] },
  });
  sight.update(sim.snapshot, camera, cfg, 'standard');
  expect(sight.target?.id).toBe(1);
  expect(sight.lead.x).toBeGreaterThan(enemy.speedMps);
  expect(sight.lead.y).toBeGreaterThan(enemy.altitudeM);
  sight.update(sim.snapshot, camera, cfg, 'simulation');
  expect(sight.target).toBeNull();
  expect(sight.lead.x).toBeNaN();
  const hidden = new Simulation(boat, undefined, [], {
    aviation: { ...PATROL_AIR, initialFlights: [friend, { ...enemy, spotted: false }] },
  });
  sight.update(hidden.snapshot, camera, cfg, 'assisted');
  expect(sight.target).toBeNull();
});
it('does not convert a burst of light AA ammunition into heavy structural hits on a cargo ship', () => {
  const target = {
    ...TRAINING_SCENARIO.initialShips[0]!,
    positionM: { x: 0, z: -160 },
    headingDeg: 90,
    speedMps: 0,
  };
  const sim = new Simulation(boat, undefined, [target]);
  sim.step(dt, [man, aim(0, 0)]);
  run(sim, 100, [fire]);
  expect(
    sim.snapshot.artilleryEvents?.some((ev) => ev.kind === 'shipHit' && ev.mountId === 'flak'),
  ).toBe(true);
  expect(sim.snapshot.ships[0]!.integrity).toBe(target.integrity);
});
it('fires 450 rounds per minute and has the barrel back in battery before the next one', () => {
  const sim = new Simulation(boat);
  sim.step(dt, [man, aim(0, 20)]);
  run(sim, 40);
  expect(run(sim, 60, [fire]).shotsFired).toBe(15);
  const { recoil } = resolveArtilleryClassProfile('uboatDeckGun', 20);
  expect(resolveArtilleryRecoilM(0.02, recoil)).toBeCloseTo(recoil.recoilM);
  expect(resolveArtilleryRecoilM(4 * dt, recoil)).toBe(0);
});
it('swaps the magazine, cocks the gun and cycles the deck gun breech within each reload', () => {
  expect(flakMagazineOut(0)).toBe(0);
  expect(flakMagazineOut(0.4)).toBe(1);
  expect(flakMagazineOut(1)).toBe(0);
  expect(flakBoltTravel(0.5)).toBe(0);
  expect(flakBoltTravel(0.92)).toBe(1);
  expect(flakBoltTravel(1)).toBe(0);
  expect(deckGunBreechOpen(Infinity, 1)).toBe(0);
  expect(deckGunBreechOpen(0.1, 0)).toBe(0);
  expect(deckGunBreechOpen(1, 0.3)).toBe(1);
  expect(deckGunBreechOpen(2.6, 1)).toBe(0);
});
