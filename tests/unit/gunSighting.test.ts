import { describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_DECK_GUN_CONFIG } from '../../src/simulation/artilleryMount.ts';
import { flatFireSuperelevationDeg } from '../../src/simulation/artilleryProjectiles.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import {
  estimateSightRange,
  predictDeckGunImpact,
  SuperelevationTable,
  vesselSightLimitM,
  type SightRangeEstimate,
} from '../../src/simulation/gunSighting.ts';
import { createMerchantShip } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { NavalShipState } from '../../src/simulation/types.ts';

const DT = 1 / 30;
const DRAUGHT = DEFAULT_SUBMARINE_CONFIG.dive.surfacedDraughtM;
const EYE = { x: 0, y: 4, z: 0 };

function range(
  slope: number,
  ships: readonly NavalShipState[] = [],
  bearing: readonly [number, number] = [0, 1],
  limitM = 8000,
): SightRangeEstimate {
  const out: SightRangeEstimate = { reference: 'none', rangeM: Number.NaN, targetId: null };
  estimateSightRange(EYE, bearing[0], bearing[1], slope, ships, limitM, out);
  return out;
}

describe('predictDeckGunImpact', () => {
  function fireAt(azimuthDeg: number, elevationDeg: number, ships: readonly NavalShipState[]) {
    const sim = new Simulation(
      { ...TRAINING_SCENARIO.initialSubmarine, speedMps: 5 },
      DEFAULT_SUBMARINE_CONFIG,
      ships,
    );
    sim.step(DT, [
      { type: 'setDeckGunManned', manned: true },
      { type: 'setDeckGunAim', azimuthDeg, elevationDeg },
    ]);
    for (let i = 0; i < 240; i++) sim.step(DT, []);
    const fired = sim.step(DT, [{ type: 'fireDeckGun' }]);
    // The shell leaves within this very tick, so the snapshot is the gun as it fired.
    const predicted = predictDeckGunImpact(fired.submarine, fired.ships, fired.timeS, DRAUGHT);
    for (let i = 0; i < 900; i++) {
      const snap = sim.step(DT, []);
      const landed = snap.artilleryEvents?.find(
        (e) => e.kind === 'waterImpact' || e.kind === 'shipHit',
      );
      if (landed) return { predicted: predicted!, landed };
    }
    throw new Error('the shell never landed');
  }

  it.each([
    [40, 1.5],
    [-70, 4],
    [90, 9],
  ])('lands where the fired shell lands (azimuth %d, elevation %d)', (azimuth, elevation) => {
    const { predicted, landed } = fireAt(azimuth, elevation, []);
    expect(predicted.kind).toBe('water');
    const miss = Math.hypot(
      predicted.positionM.x - landed.positionM.x,
      predicted.positionM.z - landed.positionM.z,
    );
    expect(miss).toBeLessThan(2);
  });

  it('reports a hit when a ship stands in the way', () => {
    // The training boat heads east, so dead ahead is +X.
    const ship = createMerchantShip({ positionM: { x: 500, z: 0 }, headingDeg: 0 });
    const { predicted, landed } = fireAt(0, 1, [ship]);
    expect(predicted.kind).toBe('ship');
    expect(predicted.targetId).toBe(ship.id);
    expect(landed.kind).toBe('shipHit');
  });

  it('is null while there is no gun', () => {
    expect(predictDeckGunImpact(TRAINING_SCENARIO.initialSubmarine, [], 0, DRAUGHT)).toBeNull();
  });
});

describe('estimateSightRange', () => {
  const ship = createMerchantShip({ positionM: { x: 0, z: 900 }, headingDeg: 90 });
  const waterline = -EYE.y / 900;

  it('ranges open sea from the depression of the line of sight', () => {
    expect(range(-0.01)).toMatchObject({ reference: 'sea', targetId: null });
    expect(range(-0.01).rangeM).toBeCloseTo(400, 6);
  });

  it('gives no distance at the horizon or in the sky', () => {
    expect(range(-0.0005)).toMatchObject({ reference: 'horizon', rangeM: Number.NaN });
    expect(range(0.01).reference).toBe('horizon');
    expect(range(0.2)).toMatchObject({ reference: 'none', rangeM: Number.NaN });
  });

  it('ranges a vessel on the crosshair and while a range mark is laid on it', () => {
    for (const lift of [0, 0.02, 0.1]) {
      const out = range(waterline + lift, [ship]);
      expect(out).toMatchObject({ reference: 'vessel', targetId: ship.id });
      expect(out.rangeM).toBeCloseTo(900 - ship.hull.halfBeamM, 3);
    }
  });

  it('passes to the water in front, beside or over a vessel', () => {
    expect(range(-0.02, [ship]).reference).toBe('sea');
    expect(range(waterline, [ship], [0.3, 1]).reference).not.toBe('vessel');
    expect(range(0.5, [ship]).reference).toBe('none');
  });

  it('takes the nearest vessel and ignores sunk, hazy or astern ones', () => {
    const far = createMerchantShip({ id: 'far', positionM: { x: 0, z: 1500 }, headingDeg: 90 });
    expect(range(waterline, [far, ship]).targetId).toBe(ship.id);
    expect(range(waterline, [{ ...ship, damageState: 'sunk' }]).reference).not.toBe('vessel');
    expect(range(waterline, [ship], [0, 1], 600).reference).not.toBe('vessel');
    expect(range(waterline, [ship], [0, -1]).reference).not.toBe('vessel');
  });

  it('shortens the vessel limit as the haze thickens', () => {
    expect(vesselSightLimitM(0)).toBe(8000);
    expect(vesselSightLimitM(0.002)).toBeLessThan(vesselSightLimitM(0.0005));
  });
});

describe('SuperelevationTable', () => {
  it('interpolates the ballistic superelevation and ends at its last range', () => {
    const table = new SuperelevationTable(DEFAULT_DECK_GUN_CONFIG, 4000);
    const exact = flatFireSuperelevationDeg(
      1130,
      DEFAULT_DECK_GUN_CONFIG.muzzleVelocityMps,
      DEFAULT_DECK_GUN_CONFIG.dragCoeffPerM,
    );
    expect(table.at(1130)).toBeCloseTo(exact, 1);
    expect(table.at(0)).toBe(0);
    expect(table.at(5000)).toBeNaN();
    expect(table.at(Number.NaN)).toBeNaN();
  });
});
