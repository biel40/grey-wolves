import { describe, it, expect } from 'vitest';
import { MISSIONS, createMissionScenario } from '../../src/gameplay/missions.ts';
import { MissionRun, readBest, saveResult } from '../../src/gameplay/missionRun.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { Command, SimulationSnapshot } from '../../src/simulation/types.ts';

const mission = MISSIONS[0]!;
const scenario = createMissionScenario(mission);
function simulation() {
  return new Simulation(scenario.initialSubmarine, undefined, scenario.initialShips, {
    groups: scenario.initialGroups!,
    encounters: scenario.encounters!,
    perception: scenario.perception!,
  });
}
const initial = simulation().snapshot;
const merchants = initial.ships.filter((s) => s.role === 'merchant');
function loss(count: number): SimulationSnapshot {
  return {
    ...initial,
    ships: initial.ships.map((s) =>
      merchants.slice(0, count).includes(s) || s.role !== 'merchant'
        ? { ...s, damageState: 'sunk' }
        : s,
    ),
  };
}

describe('single missions', () => {
  it('launches a surface boat and moving 54,000 GRT formation with two distant responders', () => {
    const sim = simulation();
    expect(initial.diveState).toBe('surfaced');
    expect(merchants.map((s) => s.tonnageGrt).sort()).toEqual([
      3000, 3000, 3000, 3000, 6000, 6000, 6000, 6000, 9000, 9000,
    ]);
    expect(initial.groups![0]!.members).toHaveLength(12);
    const convoyEscorts = initial.ships.filter(
      (s) => s.groupId === initial.groups![0]!.id && s.role === 'destroyer',
    );
    expect(convoyEscorts.map((s) => s.shipClass).sort()).toEqual([
      'gClassDestroyer',
      'tribalClassDestroyer',
    ]);
    const [escortA, escortB] = convoyEscorts;
    expect(
      Math.hypot(
        escortA!.positionM.x - escortB!.positionM.x,
        escortA!.positionM.z - escortB!.positionM.z,
      ),
    ).toBeGreaterThan(1500);
    for (const escort of convoyEscorts) {
      for (const merchant of merchants) {
        expect(
          Math.hypot(
            escort.positionM.x - merchant.positionM.x,
            escort.positionM.z - merchant.positionM.z,
          ),
        ).toBeGreaterThan(450);
      }
    }
    expect(initial.ships.filter((s) => !s.groupId && s.positionM.x > 4000)).toHaveLength(2);
    expect(initial.submarine.torpedoSystem).toMatchObject({ loadedCount: 4, reserveAmmo: 8 });
    for (let i = 0; i < 60; i++) sim.step(1 / 30, []);
    expect(sim.snapshot.ships[0]!.positionM.z).toBeGreaterThan(merchants[0]!.positionM.z);
  });
  it('starts outside sighting range with a short approach from the north-west', () => {
    const sub = initial.submarine.positionM;
    for (const ship of initial.ships)
      expect(Math.hypot(ship.positionM.x - sub.x, ship.positionM.z - sub.z)).toBeGreaterThan(
        mission.sightingRangeM,
      );
    const group = initial.groups![0]!;
    const rangeM = Math.hypot(group.referenceM.x - sub.x, group.referenceM.z - sub.z);
    expect(rangeM).toBeGreaterThan(6000);
    expect(rangeM).toBeLessThan(8000);
    expect(sub.x).toBeLessThan(group.referenceM.x);
    expect(sub.z).toBeGreaterThan(group.referenceM.z);
    expect(initial.submarine.headingDeg).toBe(mission.initialSubmarine.targetHeadingDeg);
  });
  it('radios rounded contact reports at the start and every interval until the convoy is sighted', () => {
    const notes: string[] = [];
    const run = new MissionRun(mission, (kind) => notes.push(kind));
    const { intervalS, gridM } = mission.contactReports;
    run.update({ ...initial, timeS: 1 }, []);
    expect(run.reports).toHaveLength(1);
    const first = run.reports[0]!;
    expect(first).toMatchObject({ name: 'HX 114', courseDeg: 0, timeS: 1 });
    expect(Math.abs(first.positionM.x % gridM)).toBe(0);
    expect(Math.abs(first.positionM.z % gridM)).toBe(0);
    run.update({ ...initial, timeS: intervalS }, []);
    expect(run.reports).toHaveLength(1);
    run.update({ ...initial, timeS: intervalS + 1 }, []);
    expect(run.reports).toHaveLength(2);
    const near = { ...initial.submarine, positionM: { ...merchants[0]!.positionM } };
    run.update({ ...initial, timeS: intervalS + 2, submarine: near }, []);
    expect(notes).toEqual(['report', 'report', 'sighted']);
    run.update({ ...initial, timeS: 3 * intervalS, submarine: near }, []);
    expect(run.reports).toHaveLength(2);
  });
  it('credits each confirmed merchant once, through wreck retirement, then requires westward withdrawal', () => {
    const run = new MissionRun(mission);
    run.update(
      { ...initial, ships: merchants.map((s) => ({ ...s, damageState: 'heavilyDamaged' })) },
      [],
    );
    expect(run.grt).toBe(0);
    const first = loss(1);
    run.update(first, []);
    run.update(first, []);
    expect(run.grt).toBe(merchants[0]!.tonnageGrt);
    expect(run.escorts).toBe(4);
    const ship = merchants[0]!;
    run.update(
      {
        ...first,
        ships: first.ships.slice(1),
        wrecks: [{ ...ship, tonnageGrt: ship.tonnageGrt!, removedAtS: 10 }],
      },
      [],
    );
    expect(run.merchants).toBe(1);
    run.update(loss(10), []);
    expect(run.grt).toBe(54000);
    expect(run.withdrawing).toBe(true);
    expect(run.result).toBeNull();
    run.update(
      {
        ...loss(10),
        timeS: 1200,
        submarine: {
          ...initial.submarine,
          positionM: {
            x: initial.submarine.positionM.x - mission.objectives.withdrawWestM - 1,
            z: 100,
          },
        },
      },
      [],
    );
    expect(run.result).toMatchObject({ outcome: 'success', grt: 54000, durationS: 1200 });
    expect(new MissionRun(mission).grt).toBe(0);
  });
  it('gives loss priority and waits for pending sinking before declaring ammunition exhaustion', () => {
    const run = new MissionRun(mission);
    const empty = {
      ...initial,
      submarine: {
        ...initial.submarine,
        torpedoesRemaining: 0,
        sternTorpedoesRemaining: 0,
        deckGun: { ...initial.submarine.deckGun!, ammoRemaining: 0 },
      },
    };
    run.update(
      { ...empty, ships: merchants.map((s) => ({ ...s, damageState: 'heavilyDamaged' })) },
      [],
    );
    expect(run.result).toBeNull();
    run.update(empty, []);
    expect(run.result?.outcome).toBe('impossible');
    const doomed = new MissionRun(mission);
    doomed.update(loss(10), []);
    doomed.update(
      {
        ...loss(10),
        submarine: {
          ...initial.submarine,
          positionM: { x: -5000, z: 0 },
          pressure: { ...initial.submarine.pressure!, imploded: true },
        },
      },
      [],
    );
    expect(doomed.result?.outcome).toBe('lost');
  });
  it('dispatches only once on simulated time or an earlier loss, using incident intelligence', () => {
    const sim = simulation();
    const run = new MissionRun(mission);
    const commands: Command[] = [];
    run.update({ ...initial, timeS: mission.reinforcements.callAtS - 1 }, commands);
    expect(commands).toHaveLength(0);
    run.update({ ...initial, timeS: mission.reinforcements.callAtS }, commands);
    expect(commands).toHaveLength(1);
    const triggered = sim.step(1 / 30, commands);
    expect(triggered.encounters![0]!.phase).toBe('TRIGGERED');
    expect(triggered.encounters![0]!.incidentM).toEqual(initial.groups![0]!.referenceM);
    commands.length = 0;
    run.update({ ...triggered, timeS: mission.reinforcements.callAtS + 1 }, commands);
    expect(commands).toHaveLength(0);
    const early = simulation();
    early.step(1 / 30, [{ type: 'debugSetVessel', shipId: merchants[0]!.id, integrity: 0 }]);
    expect(early.snapshot.encounters![0]!.phase).toBe('TRIGGERED');
    for (let i = 0; i < mission.reinforcements.delayS * 10 + 40; i++) early.step(0.1, []);
    expect(early.snapshot.encounters![0]!.phase).toBe('ACTIVE');
    expect(early.snapshot.ships.slice(-2).every((s) => s.ai?.state !== 'PATROL')).toBe(true);
  });
  it('can reach the quota using ordinary structural losses within the stock limit', () => {
    const sim = simulation();
    const run = new MissionRun(mission);
    const targets = merchants.filter((m) => m.tonnageGrt! >= 6000);
    const impacts: Command[] = targets.flatMap((s) =>
      [-10, 9].map((localZ) => ({ type: 'debugDamageVessel' as const, shipId: s.id, localZ })),
    );
    expect(impacts.length).toBeLessThanOrEqual(initial.submarine.torpedoesRemaining);
    run.update(sim.step(1 / 30, impacts), []);
    expect(run.grt).toBe(0);
    for (let i = 0; i < 2400 && !run.withdrawing; i++) run.update(sim.step(0.1, []), []);
    expect(run.grt).toBeGreaterThanOrEqual(25000);
  });
  it('persists completed runs above defeats and handles denied or corrupt storage', () => {
    let data = '{}';
    const store = {
      getItem: () => data,
      setItem: (_: string, v: string) => {
        data = v;
      },
    };
    expect(readBest(store, mission.id)).toBeNull();
    const best = { outcome: 'success', grt: 27000, durationS: 1600 } as const;
    saveResult(store, mission.id, best);
    saveResult(store, mission.id, { ...best, outcome: 'lost', grt: 54000 });
    expect(readBest(store, mission.id)).toEqual(best);
    data = '{';
    expect(readBest(store, mission.id)).toBeNull();
    expect(() => saveResult(null, mission.id, best)).not.toThrow();
  });
});
