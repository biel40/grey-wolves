import { describe, expect, it } from 'vitest';
import { HullSinkingView } from '../../src/rendering/naval/hullSinkingDynamics.ts';
import {
  hullPointY,
  kickHullMotion,
  stepHullMotion,
} from '../../src/simulation/hullSinkingDynamics.ts';
import { projectStructure } from '../../src/simulation/shipStructure.ts';
import { createGClassDestroyer, stepShips } from '../../src/simulation/ships.ts';
import {
  createShipStructure,
  debugCollapseJoint,
  debugFloodSection,
  jointZ,
  type ShipStructureState,
} from '../../src/simulation/structuralDamage.ts';
import type { NavalShipState } from '../../src/simulation/types.ts';
import { G_CLASS_DESTROYER_STRUCTURE as LAYOUT } from '../../src/simulation/vesselClasses.ts';

const DT = 1 / 30;
const RAD_TO_DEG = 180 / Math.PI;
const BATHYMETRY = { preset: 'deep', worldSeed: 5, overrideDepthM: 120, reliefScale: 0 } as const;

function run(start: NavalShipState, seconds: number): NavalShipState {
  let vessel = start;
  for (let i = 0; i < seconds / DT; i++) {
    vessel = stepShips([vessel], DT, { timeS: i * DT, bathymetry: BATHYMETRY })[0]!;
  }
  return vessel;
}

function flooded(sections: readonly number[], amount = 1, side = 1): ShipStructureState {
  let s = createShipStructure(LAYOUT);
  for (const i of sections) s = debugFloodSection(s, i, amount, side);
  return s;
}

function ship(structure = createShipStructure(LAYOUT)): NavalShipState {
  const afloat = createGClassDestroyer({ positionM: { x: 100, z: 0 } });
  return projectStructure(afloat, structure, 0);
}

describe('section-driven hull sinking dynamics', () => {
  it('keeps an intact hull level at its waterline without storing a motion state', () => {
    const afloat = run(ship(), 10);
    expect(afloat.damageState).toBe('intact');
    expect(afloat.hullMotion).toBeUndefined();
  });

  it('settles bow down and lists towards the water without sinking from one flooded bow', () => {
    const afloat = run(ship(flooded([5], 0.9)), 25);
    const pose = afloat.hullMotion!.aft;
    expect(pose.pitchRad * RAD_TO_DEG).toBeGreaterThan(0.5);
    expect(pose.rollRad).toBeGreaterThan(0);
    expect(pose.sinkM).toBeGreaterThan(0.05);
    expect(pose.sinkM).toBeLessThan(afloat.hull.freeboardM);
    expect(Math.abs(pose.sinkRateMps)).toBeLessThan(0.05);
  });

  it('settles stern down from flooded after sections', () => {
    const pose = run(ship(flooded([0, 1], 0.8)), 25).hullMotion!.aft;
    expect(pose.pitchRad * RAD_TO_DEG).toBeLessThan(-0.5);
  });

  it('loses buoyancy, plunges by its heavy end and goes under once the reserve is gone', () => {
    const initial = ship(flooded([2, 3, 4, 5]));
    const plunge = run(initial, 10);
    expect(plunge.hullMotion!.aft.sinkRateMps).toBeGreaterThan(0.5);
    expect(plunge.hullMotion!.aft.pitchRad * RAD_TO_DEG).toBeGreaterThan(5);
    const sunk = run(initial, 110);
    expect(sunk.damageState).toBe('sunk');
    expect(sunk.hullMotion?.allSubmerged).toBe(true);
  });

  it('capsizes a hull flooded heavily on one side', () => {
    const start = ship(flooded([2, 3, 4], 0.58, -1));
    expect(run(start, 35).hullMotion!.aft.rollRad * RAD_TO_DEG).toBeLessThan(-60);
  });

  it('preserves both half transforms at the split, including at the interpolation boundary', () => {
    const afloat = run(ship(flooded([0, 1], 0.8)), 20);
    const structure = debugCollapseJoint(LAYOUT, afloat.structure!, 0, 20);
    const split = stepHullMotion({ ...afloat, structure }, 0, BATHYMETRY)!;
    const j = jointZ(LAYOUT, split.brokenJoint);
    const original = hullPointY(afloat.hullMotion!.aft, -4, 3, j);
    expect(hullPointY(split.aft, -4, 3, j)).toBe(original);
    expect(hullPointY(split.fore!, -4, 3, j)).toBe(original);
    expect(split.fore!.sinkRateMps).toBe(split.aft.sinkRateMps);
    const current = stepHullMotion({ ...afloat, structure, hullMotion: split }, DT, BATHYMETRY);
    const view = new HullSinkingView(LAYOUT);
    view.update(current, afloat.hullMotion, 0, 20);
    expect(hullPointY(view.aft, -4, 3, j)).toBe(original);
    expect(hullPointY(view.fore, -4, 3, j)).toBe(original);
    expect(view.breakCount).toBe(1);
    view.update(current, afloat.hullMotion, 0.5, 20);
    expect(view.breakCount).toBe(1);
    expect(view.fore.zShift).toBeGreaterThan(view.aft.zShift);
    view.reset();
    expect(view.broken).toBe(false);
    expect(view.fore.active).toBe(false);
    expect(view.aft.sinkM).toBe(0);
  });

  it('runs deterministically and an additional hit only kicks its own fragment', () => {
    const start = ship(debugCollapseJoint(LAYOUT, createShipStructure(LAYOUT), 0, 0));
    const a = run(start, 15);
    const b = run(start, 15);
    expect(a.hullMotion).toEqual(b.hullMotion);
    const kicked = kickHullMotion(a, {
      kind: 'torpedo',
      localX: 4,
      localZ: 5,
      depthM: 3,
      power: 1,
      timeS: 15,
    });
    expect(kicked.aft).toBe(a.hullMotion?.aft);
    expect(kicked.fore!.sinkRateMps).toBeLessThan(a.hullMotion!.fore!.sinkRateMps);
  });

  it('lets a fragment settle onto a shallow bed beyond its first tilted keel contact', () => {
    let vessel = ship(debugCollapseJoint(LAYOUT, flooded([0, 1]), 0, 0));
    const bathymetry = { ...BATHYMETRY, overrideDepthM: 45 };
    for (let i = 0; i < 30 * 120 && !vessel.hullMotion?.allResting; i++) {
      vessel = stepShips([vessel], DT, { timeS: i * DT, bathymetry })[0]!;
    }
    const motion = vessel.hullMotion!;
    expect(motion.allResting).toBe(true);
    expect(motion.allSubmerged).toBe(true);
    expect(Math.abs(motion.fore!.pitchRad * RAD_TO_DEG)).toBeLessThan(1);
    expect(vessel.damageState).toBe('sunk');
  });
});
