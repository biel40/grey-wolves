import { describe, expect, it } from 'vitest';
import {
  HULL_DYNAMICS_TUNING,
  HullSinkingDynamics,
} from '../../src/rendering/naval/hullSinkingDynamics.ts';
import {
  createShipStructure,
  debugCollapseJoint,
  debugFloodSection,
  jointZ,
  stepShipStructure,
  type ShipStructureState,
} from '../../src/simulation/structuralDamage.ts';
import type { ShipDamageState } from '../../src/simulation/types.ts';
import { G_CLASS_DESTROYER_STRUCTURE as LAYOUT } from '../../src/simulation/vesselClasses.ts';

const DT = 1 / 30;
const RAD = 180 / Math.PI;

function run(
  dyn: HullSinkingDynamics,
  start: ShipStructureState,
  seconds: number,
  damageState: ShipDamageState = 'damaged',
  founderS = 40,
): ShipStructureState {
  let s = start;
  let t = 0;
  for (let i = 0; i < seconds / DT; i++) {
    t += DT;
    s = stepShipStructure(LAYOUT, s, DT, t);
    const founderRemainingS =
      damageState === 'heavilyDamaged' || damageState === 'sunk'
        ? Math.max(0, founderS - t)
        : undefined;
    dyn.update({ structure: s, damageState, founderRemainingS, founderS }, DT);
  }
  return s;
}

function flooded(sections: readonly number[], amount = 1, side = 1): ShipStructureState {
  let s = createShipStructure(LAYOUT);
  for (const i of sections) s = debugFloodSection(s, i, amount, side);
  return s;
}

describe('section-driven hull sinking dynamics', () => {
  it('keeps an intact hull level at its waterline', () => {
    const dyn = new HullSinkingDynamics(LAYOUT, 1);
    run(dyn, createShipStructure(LAYOUT), 10, 'intact');
    expect(Math.abs(dyn.aft.sinkM)).toBeLessThan(1e-6);
    expect(Math.abs(dyn.aft.pitchRad)).toBeLessThan(1e-6);
    expect(dyn.fore.active).toBe(false);
    expect(dyn.allSubmerged).toBe(false);
  });

  it('settles bow down and lists towards the water without sinking from one flooded bow', () => {
    const dyn = new HullSinkingDynamics(LAYOUT, 2);
    run(dyn, flooded([5], 0.9, 1), 25);
    expect(dyn.aft.pitchRad).toBeGreaterThan(0.5 / RAD); // bow down
    expect(dyn.aft.rollRad).toBeGreaterThan(0); // starboard down
    expect(dyn.aft.sinkM).toBeGreaterThan(0.05);
    expect(dyn.aft.sinkM).toBeLessThan(HULL_DYNAMICS_TUNING.freeboardM);
    expect(dyn.aft.sinkRateMps).toBeLessThan(0.05);
  });

  it('settles stern down from flooded after sections', () => {
    const dyn = new HullSinkingDynamics(LAYOUT, 3);
    run(dyn, flooded([0, 1], 0.8), 25);
    expect(dyn.aft.pitchRad).toBeLessThan(-0.5 / RAD);
  });

  it('loses buoyancy, plunges by its heavy end and goes under once the reserve is gone', () => {
    const dyn = new HullSinkingDynamics(LAYOUT, 4);
    const plunges = dyn.plungeCount;
    run(dyn, flooded([3, 4, 5, 2], 1), 120, 'heavilyDamaged', 40);
    expect(dyn.aft.sinkM).toBeGreaterThan(HULL_DYNAMICS_TUNING.topHeightM);
    expect(dyn.aft.pitchRad).toBeGreaterThan(10 / RAD); // bow first
    expect(dyn.allSubmerged).toBe(true);
    expect(dyn.plungeCount).toBe(plunges + 1);
    expect(dyn.creakCount).toBeGreaterThan(0);
  });

  it('breaks into two independent halves that hinge at the break and sink differently', () => {
    const dyn = new HullSinkingDynamics(LAYOUT, 5);
    let s = createShipStructure(LAYOUT);
    s = debugCollapseJoint(LAYOUT, s, 1, 0);
    run(dyn, s, 6, 'heavilyDamaged', 30);
    expect(dyn.broken).toBe(true);
    expect(dyn.breakCount).toBe(1);
    expect(dyn.fore.active).toBe(true);
    expect(dyn.breakZ).toBeCloseTo(jointZ(LAYOUT, 1));
    // Open ends hang: the aft half dips its bow, the fore half its stern.
    expect(dyn.aft.pitchRad).toBeGreaterThan(2 / RAD);
    expect(dyn.fore.pitchRad).toBeLessThan(-2 / RAD);
    // The halves drift apart along the hull.
    expect(dyn.fore.zShift).toBeGreaterThan(0.5);
    expect(dyn.aft.zShift).toBeLessThan(-0.5);
    expect(dyn.isForeAt(dyn.breakZ + 1)).toBe(true);
    expect(dyn.isForeAt(dyn.breakZ - 1)).toBe(false);

    // Each half floods and sinks at its own pace...
    run(dyn, s, 20, 'heavilyDamaged', 30);
    expect(Math.abs(dyn.aft.sinkM - dyn.fore.sinkM)).toBeGreaterThan(1);
    // ...and both end up under water at different plunge angles, then rest on the way down.
    run(dyn, s, 100, 'heavilyDamaged', 30);
    expect(dyn.allSubmerged).toBe(true);
    expect(dyn.aft.resting && dyn.fore.resting).toBe(true);
    expect(Math.abs(Math.abs(dyn.aft.pitchRad) - Math.abs(dyn.fore.pitchRad))).toBeGreaterThan(
      0.5 / RAD,
    );
    expect(Math.abs(dyn.aft.pitchRad)).toBeGreaterThan(30 / RAD);
  });

  it('capsizes a hull flooded heavily on one side', () => {
    const dyn = new HullSinkingDynamics(LAYOUT, 6);
    let s = createShipStructure(LAYOUT);
    for (let k = 0; k < 3; k++) s = debugFloodSection(s, 2, 0.4, -1);
    for (let k = 0; k < 3; k++) s = debugFloodSection(s, 3, 0.4, -1);
    run(dyn, s, 90, 'heavilyDamaged', 30);
    expect(dyn.aft.rollRad).toBeLessThan(-60 / RAD);
  });

  it('is deterministic for a seed and resets to a whole hull', () => {
    const a = new HullSinkingDynamics(LAYOUT, 9);
    const b = new HullSinkingDynamics(LAYOUT, 9);
    const s = debugCollapseJoint(LAYOUT, createShipStructure(LAYOUT), 1, 0);
    run(a, s, 20, 'heavilyDamaged');
    run(b, s, 20, 'heavilyDamaged');
    expect(a.fore.sinkM).toBe(b.fore.sinkM);
    expect(a.aft.pitchRad).toBe(b.aft.pitchRad);
    a.reset(9);
    expect(a.broken).toBe(false);
    expect(a.fore.active).toBe(false);
    expect(a.aft.sinkM).toBe(0);
  });
});
