import { describe, expect, it } from 'vitest';
import {
  classifyShipDamageZone,
  resolveShipShellImpact,
  stepShipArtilleryDamage,
} from '../../src/simulation/artilleryImpacts.ts';
import { createMerchantShip } from '../../src/simulation/ships.ts';

describe('ArtilleryImpactResolver localized ship damage', () => {
  it('classifies 3D hits into distinct zones with differentiated consequences', () => {
    const base = createMerchantShip({
      id: 'm1',
      positionM: { x: 380, z: 0 },
      headingDeg: 18,
      speedMps: 5,
    });

    expect(classifyShipDamageZone(base, 0.8, 0, 'hull')).toBe('waterline');
    expect(classifyShipDamageZone(base, 3.8, 0, 'hull')).toBe('machinery');
    expect(classifyShipDamageZone(base, 3.8, 22, 'hull')).toBe('deck');
    expect(classifyShipDamageZone(base, 3.8, 45, 'hull')).toBe('bow');
    expect(classifyShipDamageZone(base, 3.8, -45, 'hull')).toBe('stern');
    expect(classifyShipDamageZone(base, 9.0, 0, 'superstructure')).toBe('superstructure');

    // Waterline hit causes flooding & list, lighter fire.
    const waterHit = resolveShipShellImpact(base, 7.9, 0.7, 5, 'hull', 1, 10);
    expect(waterHit.zone).toBe('waterline');
    expect(waterHit.floodingAdded).toBe(true);
    expect(waterHit.ship.artilleryDamage!.floodingRateMps).toBeGreaterThan(0.015);
    expect(waterHit.ship.damageListDeg).toBeGreaterThan(0);

    // Superstructure hit ignites fire with lighter hull integrity loss and zero flooding.
    const superHit = resolveShipShellImpact(base, 2, 10, 0, 'superstructure', 1, 10);
    expect(superHit.zone).toBe('superstructure');
    expect(superHit.fireIgnited).toBe(true);
    expect(superHit.floodingAdded).toBe(false);
    expect(superHit.ship.artilleryDamage!.floodingRateMps).toBe(0);
    expect(superHit.integrityLoss).toBeLessThan(waterHit.integrityLoss);

    // Machinery hit degrades propulsion speed factor.
    const machHit = resolveShipShellImpact(base, 7.9, 3.8, 0, 'hull', 1, 10);
    expect(machHit.zone).toBe('machinery');
    expect(machHit.ship.artilleryDamage!.propulsionFactor).toBeLessThan(0.85);
  });

  it('causes progressive flooding, list and eventual foundering from cumulative gunfire (distinct from torpedoes)', () => {
    let ship = createMerchantShip({
      id: 'ss-northwood',
      positionM: { x: 380, z: 0 },
      headingDeg: 18,
      speedMps: 0,
    });

    // A single 8.8 cm hit damages the freighter modestly (never sinks it like a torpedo salvo).
    const first = resolveShipShellImpact(ship, 7.9, 0.8, 4, 'hull', 1, 5);
    ship = first.ship;
    expect(ship.damageState).toBe('damaged');
    expect(ship.integrity!).toBeGreaterThan(0.8);

    // Sustained waterline + machinery hits cause cumulative flooding that drives it into foundering.
    for (let i = 0; i < 6; i++) {
      ship = resolveShipShellImpact(ship, 7.9, 0.8, -10 + i * 5, 'hull', 1, 10 + i * 4).ship;
    }
    expect(ship.artilleryDamage!.shellHits).toBe(7);
    expect(ship.artilleryDamage!.floodingRateMps).toBeGreaterThan(0.08);

    // Progressive flooding and fire sink the hull further over time until heavilyDamaged.
    const sinkBefore = ship.damageSinkM;
    let t = 40;
    for (let i = 0; i < 60 * 30 && ship.damageState !== 'heavilyDamaged'; i++) {
      t += 1 / 30;
      ship = stepShipArtilleryDamage(ship, 1 / 30, t);
    }
    expect(ship.damageSinkM).toBeGreaterThan(sinkBefore);
    expect(ship.damageState).toBe('heavilyDamaged');
    expect(ship.integrity).toBe(0);
  });
});
