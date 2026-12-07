import { describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_SHIP_DAMAGE_CONFIG } from '../../src/simulation/config.ts';
import {
  applyShipHit,
  createGClassDestroyer,
  createMerchantShip,
  sanitizeShip,
  stepShips,
  testSegmentShipCollision,
} from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { NavalShipState } from '../../src/simulation/types.ts';

const DT = 1 / 30;
const ship = (): NavalShipState =>
  createMerchantShip({ positionM: { x: 100, z: 0 }, headingDeg: 0, maxHits: 2, founderS: 60 });

function step(ships: readonly NavalShipState[], seconds: number): readonly NavalShipState[] {
  let out = ships;
  for (let i = 0; i < Math.round(seconds / DT); i++) out = stepShips(out, DT);
  return out;
}

describe('ship foundering (gameplay)', () => {
  it('founders a mortally damaged ship through progressive flooding and stops it', () => {
    const mortal = applyShipHit(applyShipHit(ship(), 4), 4);
    expect(mortal.damageState).toBe('heavilyDamaged');
    expect(mortal.survivalState).toBe('DOOMED');
    expect(mortal.founderingS).toBe(0);
    const descending = step([{ ...mortal, speedMps: 3 }], 10)[0]!;
    expect(descending.damageState).toBe('heavilyDamaged');
    expect(descending.speedMps).toBeLessThan(3);
    const sunk = step([descending], 120)[0]!;
    expect(sunk.damageState).toBe('sunk');
    expect(sunk.survivalState).toBe('SUNK');
    expect(sunk.speedMps).toBe(0);
  });

  it('keeps an intact stationary ship allocation-free and a lightly damaged ship afloat', () => {
    const intact = [ship()];
    expect(step(intact, 60)).toBe(intact); // nothing changes, no allocation
    const bowHit = applyShipHit(ship(), -4, undefined, 0.75, 0, 48, 3.2);
    const later = step([bowHit], 180)[0]!;
    expect(later.damageState).toBe('damaged');
    expect(later.survivalState).toBe('DAMAGED');
  });

  it('lets further hits cut the remaining afloat time, never resetting it', () => {
    const mortal = step([applyShipHit(applyShipHit(ship(), 4), 4)], 15)[0]!;
    const cut = DEFAULT_SHIP_DAMAGE_CONFIG.extraHitFounderCut;
    const hitAgain = applyShipHit(mortal, -4);
    expect(hitAgain.hitCount).toBe(3);
    expect(hitAgain.damageState).toBe('heavilyDamaged');
    expect(hitAgain.founderingS).toBeCloseTo(15 + (mortal.founderS - 15) * cut, 5);
  });

  it('ignores torpedoes once sunk', () => {
    const afloat = ship();
    expect(testSegmentShipCollision(80, 0, 120, 0, 3, 0.27, afloat)).not.toBeNull();
    const sunk = step([applyShipHit(applyShipHit(afloat, 4), 4)], 120)[0]!;
    expect(sunk.damageState).toBe('sunk');
    expect(testSegmentShipCollision(80, 0, 120, 0, 3, 0.27, sunk)).toBeNull();
    expect(applyShipHit(sunk, 4)).toBe(sunk);
  });

  it('sanitizes foundering data and keeps a sunk ship sunk', () => {
    const odd = { ...ship(), founderS: Number.NaN, founderingS: 5 };
    const clean = sanitizeShip(odd);
    expect(clean.founderS).toBe(DEFAULT_SHIP_DAMAGE_CONFIG.founderS.merchantCargo);
    expect(clean.founderingS).toBe(0); // intact ships are not foundering
    const sunk = sanitizeShip({ ...ship(), hitCount: 2, damageState: 'sunk', speedMps: 4 });
    expect(sunk.damageState).toBe('sunk');
    expect(sunk.speedMps).toBe(0);
    expect(sunk.founderingS).toBe(sunk.founderS);
  });

  it('runs deterministically inside the simulation', () => {
    const mortal = applyShipHit(applyShipHit(ship(), 4), 4);
    const run = (): NavalShipState => {
      const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, undefined, [mortal]);
      for (let i = 0; i < 120 * 30; i++) sim.step(DT);
      return sim.snapshot.ships[0]!;
    };
    const a = run();
    expect(a.damageState).toBe('sunk');
    expect(run()).toEqual(a);
  });

  it('lets fractured destroyer bodies descend to the local seabed before wreck retirement', () => {
    const dd = createGClassDestroyer({ positionM: { x: 100, z: 0 }, founderS: 6 });
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, undefined, [dd], {
      bathymetry: { preset: 'deep', worldSeed: 1, overrideDepthM: 120, reliefScale: 0 },
      wreckRetentionS: 1,
    });
    const hit = { type: 'debugDamageVessel', shipId: dd.id, localX: 2, localZ: -49 } as const;
    sim.step(DT, [hit]);
    expect(sim.snapshot.ships[0]?.structure?.brokenJoint).toBe(-1);
    for (let i = 0; i < 30; i++) sim.step(DT);
    sim.step(DT, [hit]);

    for (let i = 0; i < 30 * 180 && !sim.snapshot.ships[0]?.hullMotion?.allSubmerged; i++) {
      sim.step(DT);
    }
    const waterline = sim.snapshot.ships[0]!;
    expect(waterline.damageState).toBe('sunk');
    expect(waterline.hullMotion?.fore?.active).toBe(true);
    expect(waterline.hullMotion?.allResting).toBe(false);
    expect(sim.snapshot.wrecks).toHaveLength(0);

    for (let i = 0; i < 30 * 180 && !sim.snapshot.ships[0]?.hullMotion?.allResting; i++) {
      sim.step(DT);
    }
    const wreck = sim.snapshot.ships[0]!.hullMotion!;
    expect(wreck.allResting).toBe(true);
    expect(wreck.aft.sinkM).toBeGreaterThan(70);
    expect(wreck.fore?.sinkM).toBeGreaterThan(70);
    expect(wreck.aft.sinkM).not.toBe(wreck.fore?.sinkM);
    expect(sim.snapshot.wrecks).toHaveLength(0);

    for (let i = 0; i < 60; i++) sim.step(DT);
    expect(sim.snapshot.ships).toHaveLength(0);
    expect(sim.snapshot.wrecks?.map((w) => w.id)).toEqual([dd.id]);
  });
});
