import { describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_SHIP_DAMAGE_CONFIG } from '../../src/simulation/config.ts';
import {
  applyShipHit,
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
  it('founders a mortally damaged ship after founderS and stops it', () => {
    const mortal = applyShipHit(applyShipHit(ship(), 4), 4);
    expect(mortal.damageState).toBe('heavilyDamaged');
    expect(mortal.founderingS).toBe(0);
    const almost = step([{ ...mortal, speedMps: 3 }], 59)[0]!;
    expect(almost.damageState).toBe('heavilyDamaged');
    expect(almost.founderingS).toBeCloseTo(59, 5);
    const sunk = step([almost], 1.1)[0]!;
    expect(sunk.damageState).toBe('sunk');
    expect(sunk.founderingS).toBe(60);
    expect(sunk.speedMps).toBe(0);
  });

  it('keeps a damaged (not mortal) ship afloat indefinitely', () => {
    const damaged = applyShipHit(ship(), -4);
    const ships = [damaged];
    expect(step(ships, 600)).toBe(ships); // nothing changes, no allocation
    expect(damaged.damageState).toBe('damaged');
  });

  it('lets further hits cut the remaining afloat time, never resetting it', () => {
    const mortal = step([applyShipHit(applyShipHit(ship(), 4), 4)], 20)[0]!;
    const cut = DEFAULT_SHIP_DAMAGE_CONFIG.extraHitFounderCut;
    const hitAgain = applyShipHit(mortal, -4);
    expect(hitAgain.hitCount).toBe(3);
    expect(hitAgain.damageState).toBe('heavilyDamaged');
    expect(hitAgain.founderingS).toBeCloseTo(20 + (60 - 20) * cut, 5);
    expect(hitAgain.damageListDeg).toBe(mortal.damageListDeg);
  });

  it('ignores torpedoes once sunk', () => {
    const afloat = ship();
    expect(testSegmentShipCollision(80, 0, 120, 0, 3, 0.27, afloat)).not.toBeNull();
    const sunk = step([applyShipHit(applyShipHit(afloat, 4), 4)], 61)[0]!;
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
      for (let i = 0; i < 61 * 30; i++) sim.step(DT);
      return sim.snapshot.ships[0]!;
    };
    const a = run();
    expect(a.damageState).toBe('sunk');
    expect(run()).toEqual(a);
  });
});
