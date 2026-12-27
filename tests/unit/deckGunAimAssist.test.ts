import { beforeEach, describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import {
  createArtilleryMount,
  DEFAULT_DECK_GUN_CONFIG,
} from '../../src/simulation/artilleryMount.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import type { ArtilleryEvent } from '../../src/simulation/navalArtillery.ts';
import { createMerchantShip } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { SimulationSnapshot } from '../../src/simulation/types.ts';
import { DeckGunAimAssist } from '../../src/ui/deckGunAimAssist.ts';
import {
  readUiPreferences,
  UI_STORAGE_KEY,
  UiPreferenceStore,
} from '../../src/ui/uiPreferences.ts';

const DT = 1 / 60;
const EYE = { x: 0, y: 4, z: 0 };
/** Boat heads east (+X); the ship lies 700 m ahead. */
const SHIP = createMerchantShip({ positionM: { x: 700, z: 0 }, headingDeg: 0 });
const AT_SHIP = { x: 1, y: -EYE.y / 700, z: 0 };
const AT_SKY = { x: 1, y: 0.6, z: 0 };

function snapshot(patch: Partial<SimulationSnapshot> = {}): SimulationSnapshot {
  const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [SHIP]);
  return {
    ...sim.snapshot,
    submarine: {
      ...sim.snapshot.submarine,
      deckGun: { ...createArtilleryMount(), state: 'READY', elevationDeg: 3, azimuthDeg: 60 },
    },
    ...patch,
  };
}

describe('DeckGunAimAssist', () => {
  let assist: DeckGunAimAssist;
  beforeEach(() => {
    assist = new DeckGunAimAssist(
      DEFAULT_DECK_GUN_CONFIG,
      DEFAULT_SUBMARINE_CONFIG.dive.surfacedDraughtM,
    );
  });
  const run = (snap: SimulationSnapshot, sight: typeof AT_SHIP, seconds: number): void => {
    for (let t = 0; t < seconds; t += DT) assist.update(snap, 'standard', EYE, sight, DT);
  };

  it('ranges the vessel under the crosshair in steady 10 m steps', () => {
    run(snapshot(), AT_SHIP, 1);
    expect(assist.view.reference).toBe('vessel');
    expect(assist.view.rangeM % 10).toBe(0);
    expect(Math.abs(assist.view.rangeM - 690)).toBeLessThanOrEqual(10);
    expect(assist.view.impactValid).toBe(true);
  });

  it('follows a moving vessel without lagging behind it', () => {
    const snap = snapshot();
    let x = 700;
    for (let t = 0; t < 6; t += DT) {
      x += 9 * DT;
      const ships = [{ ...SHIP, positionM: { x, z: 0 } }];
      assist.update({ ...snap, ships }, 'standard', EYE, AT_SHIP, DT);
    }
    expect(Math.abs(assist.view.rangeM - (x - SHIP.hull.halfBeamM))).toBeLessThanOrEqual(12);
  });

  it('holds the reading through a passing swell, then admits it has none', () => {
    const snap = snapshot();
    run(snap, AT_SHIP, 1);
    run(snap, AT_SKY, 0.1);
    expect(assist.view.reference).toBe('vessel');
    run(snap, AT_SKY, 2);
    expect(assist.view.reference).toBe('none');
    expect(assist.view.rangeM).toBeNaN();
  });

  it('shows one steady number while the boat rolls over open water', () => {
    const snap = snapshot({ ships: [] });
    run(snap, { x: 1, y: -0.01, z: 0 }, 2);
    const readings = new Set<number>();
    for (let i = 0; i < 240; i++) {
      assist.update(
        snap,
        'standard',
        EYE,
        { x: 1, y: -0.01 + 0.0003 * (i % 2 ? 1 : -1), z: 0 },
        DT,
      );
      readings.add(assist.view.rangeM);
    }
    expect(readings.size).toBe(1);
  });

  it('drops the predicted fall of shot when the gun could not fire', () => {
    const snap = snapshot();
    run(snap, AT_SHIP, 0.2);
    const gun = snap.submarine.deckGun!;
    for (const patch of [
      { ammoRemaining: 0 },
      { obstructed: true },
      { state: 'DESTROYED' as const },
    ]) {
      run(snap, AT_SHIP, 0.2);
      expect(assist.view.impactValid).toBe(true);
      run(
        { ...snap, submarine: { ...snap.submarine, deckGun: { ...gun, ...patch } } },
        AT_SHIP,
        0.1,
      );
      expect(assist.view.impactValid).toBe(false);
    }
  });

  it('gives no reading at the simulation level', () => {
    const snap = snapshot();
    run(snap, AT_SHIP, 1);
    assist.update(snap, 'simulation', EYE, AT_SHIP, DT);
    expect(assist.view).toMatchObject({
      reference: 'none',
      rangeM: Number.NaN,
      impactValid: false,
    });
  });

  it('reports only its own new shells, for a while', () => {
    const event = (id: number, shipId: string, kind: ArtilleryEvent['kind']): ArtilleryEvent => ({
      id,
      kind,
      timeS: 0,
      shipId,
      mountId: 'm',
      shellId: id,
      positionM: { x: 640, z: 0 },
      heightM: 0,
    });
    const events = [event(1, 'submarine', 'shipHit')];
    run(snapshot({ artilleryEvents: events }), AT_SHIP, 0.1);
    expect(assist.view.fallOfShot).toBe('none');
    events.push(event(2, 'destroyer', 'waterImpact'));
    run(snapshot({ artilleryEvents: [...events] }), AT_SHIP, 0.1);
    expect(assist.view.fallOfShot).toBe('none');
    events.push(event(3, 'submarine', 'waterImpact'));
    const landed = snapshot({ artilleryEvents: [...events] });
    run(landed, AT_SHIP, 0.1);
    expect(assist.view).toMatchObject({ fallOfShot: 'water', fallOfShotRangeM: 640 });
    run(landed, AT_SHIP, 6);
    expect(assist.view.fallOfShot).toBe('none');
  });
});

describe('deck gun preferences', () => {
  function storage(initial?: string): Storage {
    const data = new Map(initial === undefined ? [] : [[UI_STORAGE_KEY, initial]]);
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    } as unknown as Storage;
  }

  it('defaults to standard, persists changes and rejects bad values', () => {
    const s = storage();
    const store = new UiPreferenceStore(s);
    expect(store.value).toMatchObject({ navalAimAssist: 'standard', gunSensitivity: 1 });
    store.update({ navalAimAssist: 'assisted', gunSensitivity: 9 });
    store.update({ showHints: false });
    expect(readUiPreferences(s)).toMatchObject({ navalAimAssist: 'assisted', gunSensitivity: 2 });
    expect(
      readUiPreferences(storage('{"navalAimAssist":"aimbot","gunSensitivity":"x"}')),
    ).toMatchObject({ navalAimAssist: 'standard', gunSensitivity: 1 });
  });
});
