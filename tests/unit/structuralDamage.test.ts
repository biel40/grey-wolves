import { describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import {
  DEFAULT_STRUCTURAL_DAMAGE_CONFIG,
  DEFAULT_SUBMARINE_CONFIG,
} from '../../src/simulation/config.ts';
import { kickHullMotion } from '../../src/simulation/hullSinkingDynamics.ts';
import { applyShipHit, createGClassDestroyer, stepShips } from '../../src/simulation/ships.ts';
import { stepStructuralShip, structureMetricsOf } from '../../src/simulation/shipStructure.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import {
  applyStructuralHit,
  componentStatus,
  createShipStructure,
  deriveStructuralMetrics,
  jointZ,
  sectionIndexAt,
  stepShipStructure,
  weaponLostAt,
  type ShipStructureState,
  type StructuralHit,
} from '../../src/simulation/structuralDamage.ts';
import type { NavalShipState } from '../../src/simulation/types.ts';
import { G_CLASS_DESTROYER_STRUCTURE } from '../../src/simulation/vesselClasses.ts';
import { stepVesselFsm, createInitialFsmSnapshot } from '../../src/simulation/vesselFsm.ts';
import { getVesselClassConfig } from '../../src/simulation/vesselClasses.ts';

const LAYOUT = G_CLASS_DESTROYER_STRUCTURE;
const CFG = DEFAULT_STRUCTURAL_DAMAGE_CONFIG;
const DT = 1 / 30;

const torpedo = (localZ: number, depthM = 3.2, localX = 5, power = 1): StructuralHit => ({
  kind: 'torpedo',
  localX,
  localZ,
  depthM,
  power,
  timeS: 0,
});

function run(state: ShipStructureState, seconds: number): ShipStructureState {
  let s = state;
  for (let i = 0; i < Math.round(seconds / DT); i++) s = stepShipStructure(LAYOUT, s, DT, i * DT);
  return s;
}

const destroyer = (): NavalShipState =>
  createGClassDestroyer({
    positionM: { x: 300, z: 0 },
    headingDeg: 0,
    speedMps: 10,
    waypoints: [
      { x: 300, z: 800, speedMps: 10 },
      { x: 600, z: 800, speedMps: 10 },
    ],
  });

function stepFleet(ships: readonly NavalShipState[], seconds: number, t0 = 0) {
  let out = ships;
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    out = stepShips(out, DT, { timeS: t0 + i * DT });
  }
  return out;
}

describe('structural layout', () => {
  it('has contiguous sections, joints at their boundaries and shares summing to 1', () => {
    const secs = LAYOUT.sections;
    expect(secs[0]!.zMinM).toBeCloseTo(-LAYOUT.halfLengthM);
    expect(secs[secs.length - 1]!.zMaxM).toBeCloseTo(LAYOUT.halfLengthM);
    for (let i = 1; i < secs.length; i++) expect(secs[i]!.zMinM).toBe(secs[i - 1]!.zMaxM);
    expect(LAYOUT.jointStrength.length).toBe(secs.length - 1);
    expect(secs.reduce((a, s) => a + s.buoyancyShare, 0)).toBeCloseTo(1, 5);
    expect(sectionIndexAt(LAYOUT, 40)).toBe(secs.length - 1);
    expect(sectionIndexAt(LAYOUT, -45)).toBe(0);
    expect(jointZ(LAYOUT, 2)).toBe(secs[2]!.zMaxM);
  });

  it('starts intact and returns the same object while nothing is in progress', () => {
    const s = createShipStructure(LAYOUT);
    const m = deriveStructuralMetrics(LAYOUT, s);
    expect(m.buoyancyMargin).toBe(1);
    expect(m.propulsion).toBe(1);
    expect(m.mortal).toBe(false);
    expect(stepShipStructure(LAYOUT, s, DT, 0)).toBe(s);
  });
});

describe('torpedo outcomes depend on where and how deep the hit lands', () => {
  it('bow hit: localized loss of A gun, bow-down trim, slower but still mobile, no break', () => {
    let s = applyStructuralHit(LAYOUT, createShipStructure(LAYOUT), torpedo(40));
    expect(s.outcomes).toContain('localized');
    expect(s.outcomes).not.toContain('sectionSeparation');
    expect(weaponLostAt(LAYOUT, s, 35.6, 'gunnery')).toBe(true);
    expect(weaponLostAt(LAYOUT, s, -28.6, 'gunnery')).toBe(false);
    s = run(s, 60);
    const m = deriveStructuralMetrics(LAYOUT, s);
    expect(s.brokenJoint).toBe(-1);
    expect(m.mortal).toBe(false);
    expect(m.trimDeg).toBeGreaterThan(0.5);
    expect(m.propulsion).toBeGreaterThan(CFG.immobilizedBelow);
    expect(m.propulsion).toBeLessThan(1);
    expect(m.immobilized).toBe(false);
  });

  it('boiler-room side hit: steam plant lost (dead in the water) and progressive flooding', () => {
    let s = applyStructuralHit(LAYOUT, createShipStructure(LAYOUT), torpedo(4));
    expect(s.outcomes).toContain('functionLoss');
    expect(s.outcomes).toContain('progressiveFlooding');
    expect(s.brokenJoint).toBe(-1);
    expect(deriveStructuralMetrics(LAYOUT, s).immobilized).toBe(true);
    s = run(s, 30);
    const boilers = s.sections[sectionIndexAt(LAYOUT, 4)]!;
    expect(boilers.flooding).toBeGreaterThan(0.8);
    expect(deriveStructuralMetrics(LAYOUT, s).buoyancyMargin).toBeGreaterThan(0);
  });

  it('stern hit: rudder jammed, depth-charge racks and Y gun knocked out', () => {
    const s = applyStructuralHit(LAYOUT, createShipStructure(LAYOUT), torpedo(-44));
    const m = deriveStructuralMetrics(LAYOUT, s);
    expect(m.steering).toBe(CFG.jammedSteeringFactor);
    expect(m.asw).toBe(0);
    expect(weaponLostAt(LAYOUT, s, -46.5, 'asw')).toBe(true);
    expect(componentStatus(s.sections[0]!.components[0]!)).toBe('destroyed');
  });

  it('under-keel detonation at a machinery joint breaks the hull in two at once', () => {
    const z = jointZ(LAYOUT, 2);
    const s = applyStructuralHit(LAYOUT, createShipStructure(LAYOUT), torpedo(z + 0.5, 4.5));
    expect(s.brokenJoint).toBe(2);
    expect(s.outcomes).toEqual(
      expect.arrayContaining(['structuralCollapse', 'sectionSeparation', 'sinking']),
    );
    expect(s.lossCause).toBe('broken');
    expect(deriveStructuralMetrics(LAYOUT, s).mortal).toBe(true);
  });

  it('the same position as a side (contact) hit does not break the hull', () => {
    const z = jointZ(LAYOUT, 2);
    const s = applyStructuralHit(LAYOUT, createShipStructure(LAYOUT), torpedo(z + 0.5, 3.2));
    expect(s.brokenJoint).toBe(-1);
  });

  it('distinguishes hull-relative hit depth from depth below the sea surface', () => {
    const z = jointZ(LAYOUT, 2);
    const hull = createShipStructure(LAYOUT);
    const side = applyStructuralHit(LAYOUT, hull, { ...torpedo(z, 8), localY: -3.2 });
    const underKeel = applyStructuralHit(LAYOUT, hull, { ...torpedo(z, 3.2), localY: -4.5 });
    expect(side.brokenJoint).toBe(-1);
    expect(underKeel.brokenJoint).toBe(2);
  });

  it('two hits either side of the machinery joint break the weakened girder', () => {
    let s = applyStructuralHit(LAYOUT, createShipStructure(LAYOUT), torpedo(4));
    expect(s.brokenJoint).toBe(-1);
    s = applyStructuralHit(LAYOUT, s, torpedo(-6, 3.2, -5));
    expect(s.brokenJoint).toBe(2);
  });

  it('crushed stern frames load the adjacent joint on a second severe hit at the tip', () => {
    const tip = LAYOUT.sections[0]!.zMinM + 0.25;
    const first = applyStructuralHit(LAYOUT, createShipStructure(LAYOUT), torpedo(tip));
    const afloat = run(first, 60);
    expect(afloat.brokenJoint).toBe(-1);
    expect(afloat.sections[0]!.flooding).toBeGreaterThan(0.9);
    expect(deriveStructuralMetrics(LAYOUT, afloat).mortal).toBe(false);

    const second = applyStructuralHit(LAYOUT, afloat, { ...torpedo(tip), timeS: 60 });
    expect(second.brokenJoint).toBe(0);
    expect(second.brokenAtS).toBe(60);
    expect(second.outcomes).toContain('sectionSeparation');
    expect(second.lossCause).toBe('broken');
  });

  it('keeps damage from two distant torpedo strikes local without forcing a fracture', () => {
    const first = applyStructuralHit(LAYOUT, createShipStructure(LAYOUT), torpedo(-46));
    const second = applyStructuralHit(LAYOUT, first, torpedo(43));
    expect(second.brokenJoint).toBe(-1);
    expect(second.sections[0]!.breaches).toBe(1);
    expect(second.sections.at(-1)!.breaches).toBe(1);
    expect(second.sections[2]!.integrity).toBe(1);
    expect(second.sections[3]!.integrity).toBe(1);
  });

  it('retains the first distinct breaches and accumulates repeated local damage', () => {
    const firstHit = { ...torpedo(-30, 3.2, 5, 0.8), localY: -1.2 };
    const secondHit = torpedo(-24, 3.2, -5);
    const burst = [firstHit, secondHit, torpedo(-19), torpedo(-29.5)].reduce(
      (state, hit) => applyStructuralHit(LAYOUT, state, hit),
      createShipStructure(LAYOUT),
    );
    const aft = burst.sections[1]!;
    expect(aft.breaches).toBe(4);
    expect(aft.breachSites).toEqual([
      { kind: 'torpedo', localX: 5, localY: -1.2, localZ: -30, power: 1 },
      { kind: 'torpedo', localX: -5, localY: -3.2, localZ: -24, power: 1 },
    ]);
  });

  it('is deterministic', () => {
    const a = run(applyStructuralHit(LAYOUT, createShipStructure(LAYOUT), torpedo(-9)), 20);
    const b = run(applyStructuralHit(LAYOUT, createShipStructure(LAYOUT), torpedo(-9)), 20);
    expect(a).toEqual(b);
  });
});

describe('progression', () => {
  it('prevents fire and impact load from crossing the fracture between bodies', () => {
    const z = jointZ(LAYOUT, 2);
    const separated = applyStructuralHit(LAYOUT, createShipStructure(LAYOUT), torpedo(z, 4.5));
    const before = separated.sections.slice(3);
    const hit = applyStructuralHit(LAYOUT, separated, torpedo(z - 1));
    expect(hit.sections.slice(3)).toEqual(before);

    const burning = {
      ...hit,
      sections: hit.sections.map((sec, i) => ({ ...sec, fire: i === 2 ? 1 : 0 })),
    };
    const after = run(burning, 15);
    expect(after.sections[2]!.fire).toBeGreaterThan(0);
    expect(after.sections[3]!.fire).toBe(0);
  });

  it('flooding a whole machinery block exhausts reserve buoyancy (flooded loss)', () => {
    let s = createShipStructure(LAYOUT);
    s = {
      ...s,
      sections: s.sections.map((sec, i) => (i === 2 || i === 3 ? { ...sec, flooding: 1 } : sec)),
    };
    const m = deriveStructuralMetrics(LAYOUT, s);
    expect(m.buoyancyMargin).toBeLessThanOrEqual(0);
    expect(m.lossCause).toBe('flooded');
  });

  it('heavy flooding drowns fires; unchecked fires burn the section', () => {
    const base = createShipStructure(LAYOUT);
    const burning = {
      ...base,
      sections: base.sections.map((sec, i) => (i === 4 ? { ...sec, fire: 1 } : sec)),
    };
    const burnt = run(burning, 30);
    expect(burnt.sections[4]!.integrity).toBeLessThan(1);
    expect(burnt.sections[4]!.fire).toBeLessThan(1);
    const drowned = run(
      {
        ...burning,
        sections: burning.sections.map((sec, i) => (i === 4 ? { ...sec, flooding: 0.9 } : sec)),
      },
      10,
    );
    expect(drowned.sections[4]!.fire).toBeLessThan(burnt.sections[4]!.fire);
  });
});

describe('ship integration (gameplay consequences)', () => {
  it('new destroyers carry an intact structure', () => {
    const dd = destroyer();
    expect(dd.structure?.sections.length).toBe(LAYOUT.sections.length);
    expect(structureMetricsOf(dd)?.propulsion).toBe(1);
  });

  it('a bow hit slows the ship and keeps it under command', () => {
    const hit = applyShipHit(destroyer(), 5, undefined, 1, 0, 40, 3.2);
    expect(hit.damageState).toBe('damaged');
    expect(hit.ai?.state).not.toBe('DISABLED');
    const later = stepFleet([hit], 40)[0]!;
    const m = structureMetricsOf(later)!;
    expect(m.propulsion).toBeLessThan(1);
    const maxSpeed = getVesselClassConfig('gClassDestroyer').navigation.maxSpeedMps;
    expect(later.speedMps).toBeLessThanOrEqual(maxSpeed * m.propulsion + 1e-6);
    expect(later.damageTrimDeg ?? 0).toBeGreaterThan(0);
  });

  it('a machinery hit leaves the destroyer DISABLED and stopped', () => {
    const hit = applyShipHit(destroyer(), 5, undefined, 1, 0, 4, 3.2);
    expect(hit.ai?.state).toBe('DISABLED');
    const later = stepFleet([hit], 25)[0]!;
    expect(later.speedMps).toBe(0);
    expect(later.damageState).toBe('damaged');
  });

  it('a hull break makes the ship founder sooner (broken founder factor)', () => {
    const dd = destroyer();
    const broken = applyShipHit(dd, 5, undefined, 1, 0, jointZ(LAYOUT, 2), 4.5);
    expect(broken.damageState).toBe('heavilyDamaged');
    expect(broken.ai?.state).toBe('SINKING');
    expect(broken.founderS).toBeCloseTo(dd.founderS * CFG.founderFactorBroken, 5);
    expect(broken.structure?.brokenJoint).toBe(2);
  });

  it('only downfloods submerged decks and keeps flooding after combat marks the ship sunk', () => {
    const z = jointZ(LAYOUT, 2);
    const ship = applyShipHit(destroyer(), 5, undefined, 1, 0, z, 4.5);
    const motion = ship.hullMotion ?? kickHullMotion(ship, torpedo(z, 4.5));
    const submergedFore = {
      ...motion,
      aft: { ...motion.aft, sinkM: -6 },
      fore: { ...motion.fore!, sinkM: 12 },
    };
    const later = stepStructuralShip(
      { ...ship, damageState: 'sunk', hullMotion: submergedFore },
      1,
      1,
    );
    expect(later.structure!.sections[0]!.flooding).toBe(0);
    expect(later.structure!.sections[4]!.flooding).toBeCloseTo(CFG.deckFloodRatePerS);
    expect(later.structure!.sections[4]!.floodRate).toBe(0);
    expect(later.damageState).toBe('sunk');
  });

  it('applies new damage locally without resetting an ongoing separation', () => {
    const z = jointZ(LAYOUT, 2);
    const ship = applyShipHit(destroyer(), 5, undefined, 1, 0, z, 4.5);
    const hit = applyShipHit(ship, -5, undefined, 1, 2, 43, 3.2);
    expect(hit.damageState).toBe('heavilyDamaged');
    expect(hit.structure!.hits).toBe(2);
    expect(hit.structure!.brokenJoint).toBe(2);
    expect(hit.structure!.brokenAtS).toBe(0);
    expect(hit.structure!.sections.at(-1)!.breaches).toBe(1);
    expect(hit.structure!.sections.slice(0, 3)).toEqual(ship.structure!.sections.slice(0, 3));
  });

  it('sandbox debug commands flood, ignite and collapse sections through the simulation', () => {
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [
      destroyer(),
    ]);
    sim.step(DT, [
      { type: 'debugStructureVessel', shipId: 'destroyer-1', action: 'fire', index: 4 },
    ]);
    expect(sim.snapshot.ships[0]!.structure!.sections[4]!.fire).toBeGreaterThan(0.5);
    sim.step(DT, [
      {
        type: 'debugStructureVessel',
        shipId: 'destroyer-1',
        action: 'flood',
        index: 1,
        amount: 0.6,
      },
    ]);
    expect(sim.snapshot.ships[0]!.structure!.sections[1]!.flooding).toBeGreaterThanOrEqual(0.6);
    sim.step(DT, [
      { type: 'debugStructureVessel', shipId: 'destroyer-1', action: 'collapse', index: 3 },
    ]);
    const ship = sim.snapshot.ships[0]!;
    expect(ship.structure!.brokenJoint).toBe(3);
    expect(ship.damageState).toBe('heavilyDamaged');
    expect(ship.ai?.state).toBe('SINKING');
  });

  it('a debug repair restores a fresh structure', () => {
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [
      destroyer(),
    ]);
    sim.step(DT, [{ type: 'debugDamageVessel', shipId: 'destroyer-1', localX: 5, localZ: 40 }]);
    expect(sim.snapshot.ships[0]!.structure!.hits).toBe(1);
    sim.step(DT, [{ type: 'debugSetVessel', shipId: 'destroyer-1', integrity: 1 }]);
    expect(sim.snapshot.ships[0]!.structure!.hits).toBe(0);
  });
});

describe('FSM withdrawal', () => {
  it('a withdrawing crew stands down from ENGAGING and does not escalate again', () => {
    const cfg = getVesselClassConfig('gClassDestroyer').fsm;
    const base = {
      positionM: { x: 0, z: 0 },
      damageState: 'damaged' as const,
      integrity: 0.6,
      disabledIntegrityThreshold: 0.35,
      hasPatrolRoute: true,
      patrolCompleted: false,
      searchCompleted: false,
      returnPointReached: false,
      timeS: 10,
      dtS: DT,
      config: cfg,
    };
    const engaged = { ...createInitialFsmSnapshot('ENGAGING'), stateTimeS: 30 };
    const out = stepVesselFsm({ ...base, current: engaged, events: [], withdrawing: true });
    expect(out.next.state).toBe('RETURNING_TO_PATROL');
    expect(out.transition?.reason).toBe('damageWithdraw');

    const patrolling = { ...createInitialFsmSnapshot('PATROL'), stateTimeS: 30 };
    const alerted = stepVesselFsm({
      ...base,
      current: patrolling,
      withdrawing: true,
      hasValidHostileTarget: true,
      events: [{ kind: 'visualSighting', confidence: 0.95, positionM: { x: 100, z: 100 } }],
    });
    expect(alerted.next.state).toBe('PATROL');
  });

  it('immobilized forces DISABLED regardless of integrity', () => {
    const cfg = getVesselClassConfig('gClassDestroyer').fsm;
    const out = stepVesselFsm({
      current: createInitialFsmSnapshot('PATROL'),
      positionM: { x: 0, z: 0 },
      damageState: 'damaged',
      integrity: 0.9,
      disabledIntegrityThreshold: 0.35,
      immobilized: true,
      hasPatrolRoute: true,
      patrolCompleted: false,
      searchCompleted: false,
      returnPointReached: false,
      timeS: 1,
      dtS: DT,
      events: [],
      config: cfg,
    });
    expect(out.next.state).toBe('DISABLED');
  });
});
