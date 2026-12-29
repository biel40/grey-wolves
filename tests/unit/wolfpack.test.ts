import { describe, expect, it } from 'vitest';
import { MISSIONS, createMissionScenario } from '../../src/gameplay/missions.ts';
import { MissionRun } from '../../src/gameplay/missionRun.ts';
import { convoyDetailRange } from '../../src/rendering/ships/convoyLod.ts';
import { atlanticNight, LIGHTING_CONFIGS, LightingBlend } from '../../src/rendering/lighting.ts';
import { MPS_PER_KNOT } from '../../src/simulation/math.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { planNavalGroups, resolveNavalGroups } from '../../src/simulation/navalGroups.ts';
import type { SimulationSnapshot } from '../../src/simulation/types.ts';
import { formatClock } from '../../src/ui/components.ts';
import { cycleContactSelection, resolveObservedContact } from '../../src/ui/contactStatusModel.ts';

const mission = MISSIONS[1];
function start() {
  const scenario = createMissionScenario(mission);
  const sim = new Simulation(scenario.initialSubmarine, undefined, scenario.initialShips, {
    groups: scenario.initialGroups!,
    groupConfig: scenario.groupConfig!,
    perception: scenario.perception!,
  });
  return { scenario, sim, s: sim.snapshot, run: new MissionRun(mission) };
}

describe('Wolfpack', () => {
  it('crosses midnight on the watch and withholds distant names even for pinned contacts', () => {
    expect(formatClock(45 * 60, mission.startTimeS)).toBe('00:00:00');
    expect(formatClock(86400)).toBe('24:00:00');
    const { s } = start();
    const range = mission.sightingRangeM;
    expect(cycleContactSelection(s.ships, s.submarine, null, range)).toBeNull();
    const corvette = s.ships.find((v) => v.convoyType === 'flower')!;
    expect(
      resolveObservedContact({
        ships: s.ships,
        submarine: { ...s.submarine, positionM: corvette.positionM },
        station: 'bridge',
        opticsUp: true,
        magnification: 1,
        pinnedShipId: corvette.id,
        maxRangeM: range,
      }),
    ).toMatchObject({
      name: corvette.name,
      convoyType: 'flower',
    });
    expect(
      resolveObservedContact({
        ships: s.ships,
        submarine: s.submarine,
        station: 'periscope',
        opticsUp: true,
        magnification: 6,
        pinnedShipId: s.ships[0]!.id,
        maxRangeM: range,
      }),
    ).toBeNull();
  });
  it('requires strictly more than 15,000 GRT and remembers earlier critical damage', () => {
    const { s, run } = start();
    const near = { ...s.submarine, positionM: s.ships[0]!.positionM };
    run.update(
      { ...s, submarine: { ...near, pressure: { ...near.pressure!, hullIntegrity: 0.25 } } },
      [],
    );
    const victims = s.ships.slice(0, 2);
    const after: SimulationSnapshot = {
      ...s,
      submarine: near,
      ships: s.ships.map((v, i) => (i < 2 ? { ...v, tonnageGrt: 7500, damageState: 'sunk' } : v)),
      impacts: victims.map((v, i) => ({
        ownerId: 'submarine',
        id: i,
        timeS: 0,
        torpedoId: i + 1,
        targetId: v.id,
        positionM: v.positionM,
        localX: 0,
        localZ: 0,
        depthM: 2,
      })),
    };
    run.update(after, []);
    run.update({ ...after, submarine: s.submarine, timeS: 100 }, []);
    expect(run.result).toMatchObject({
      outcome: 'success',
      grt: 15000,
      secondary: { tonnage: false, unscathed: false, tanker: false },
    });
  });
  it('extends optical detail with zoom, uses hysteresis and keeps the blackout local to this mission', () => {
    const night = atlanticNight(0.000145);
    const dawn = new LightingBlend(night);
    expect(dawn.between('night', 'overcast', 0).sunIntensity).toBeCloseTo(night.sunIntensity);
    expect(dawn.between('night', 'overcast', 1).fogDensityAir).toBeCloseTo(
      LIGHTING_CONFIGS.overcast.fogDensityAir,
    );
    expect(night.navLightIntensity).toBe(0);
    expect(night.sunIntensity).toBeLessThan(LIGHTING_CONFIGS.night.sunIntensity);
    expect(night.sunDirection.length()).toBeCloseTo(1);
    expect(LIGHTING_CONFIGS.night.navLightIntensity).toBeGreaterThan(0);
    expect(convoyDetailRange(1, 6, false)).toBeGreaterThan(convoyDetailRange(1, 1, true));
    expect(convoyDetailRange(1, 1, true)).toBeGreaterThan(convoyDetailRange(1, 1, false));
  });
  it('starts on the forward flank with a staggered ENE convoy and a silent radio plot', () => {
    const { scenario, sim, s, run } = start();
    expect(scenario.id).toBe('wolfpack');
    expect(scenario.initialLighting).toBe('night');
    expect(s.submarine.speedMps).toBeCloseTo(5 * MPS_PER_KNOT);
    expect(s.submarine.torpedoSystem?.bowTubes.filter((t) => t.state === 'READY')).toHaveLength(4);
    expect(s.diveState).toBe('surfaced');
    expect(s.submarine.pressure?.hullIntegrity).toBe(1);
    expect(new Set(s.ships.map((v) => v.id)).size).toBe(50);
    const g = s.groups![0]!;
    expect(g.headingDeg).toBe(67.5);
    expect(g.speedMps).toBeCloseTo(8 * MPS_PER_KNOT);
    expect(s.convoyContacts).toHaveLength(0);
    const slots = new Set<string>();
    const counts: Record<string, number> = {};
    const sectors = [0, 0, 0, 0];
    let closest = Infinity;
    for (const v of s.ships) {
      const role = v.convoyType!;
      counts[role] = (counts[role] ?? 0) + 1;
      const { rightM, forwardM } = g.members.find((m) => m.shipId === v.id)!.slot;
      if (v.shipClass !== 'merchantCargo') {
        const i =
          rightM > 2400 ? 0 : rightM < -2400 ? 1 : forwardM > 1600 ? 2 : forwardM < -1600 ? 3 : 4;
        sectors[i] = (sectors[i] ?? 0) + 1;
        continue;
      }
      closest = Math.min(closest, Math.hypot(v.positionM.x, v.positionM.z));
      const col = Math.round(rightM / 650),
        row = Math.round(forwardM / 450 + 2.5);
      expect(Math.abs(col)).toBeLessThanOrEqual(role === 'tanker' || role === 'transport' ? 2 : 3);
      expect(Math.abs(row - 2.5)).toBeLessThanOrEqual(2.5);
      slots.add(col + '/' + row);
    }
    expect(closest).toBeGreaterThan(5000);
    expect(closest).toBeLessThan(6000);
    expect(slots.size).toBe(42);
    expect(sectors).toEqual([2, 2, 2, 2]);
    expect(counts).toEqual({
      small: 10,
      medium: 16,
      heavy: 8,
      tanker: 5,
      transport: 2,
      rescue: 1,
      destroyer: 4,
      flower: 4,
    });
    run.update(s, []);
    expect(run.sighted).toBe(false);
    expect(run.reports[0]?.positionM).not.toEqual(g.referenceM);
    let next = s;
    for (let i = 0; i < 300; i++) next = sim.step(1 / 30, []);
    expect(next.ships.some((v) => v.targeting?.selectedTarget)).toBe(false);
    expect(next.groups![0]!.status).toBe('cruising');
    expect(next.ships[0]!.positionM.x - s.ships[0]!.positionM.x).toBeGreaterThan(35);
  });
  it('holds a screen during local alerts, preserves stations and leaves damaged ships behind', () => {
    const { s, scenario } = start();
    const g = s.groups![0]!;
    const plan = planNavalGroups(
      [{ ...g, pendingDamage: true, alertDatumM: g.referenceM }],
      s.ships.map((v, i) => (i === 0 ? { ...v, damageState: 'damaged' } : v)),
      45,
      1 / 30,
      scenario.groupConfig,
    );
    expect(plan.intel.size).toBe(2);
    expect([...plan.guidance.values()].filter((v) => v.holdScreen)).toHaveLength(4);
    for (const id of plan.intel.keys()) expect(plan.guidance.get(id)?.holdScreen).toBeFalsy();
    expect(plan.groups[0]!.speedMps).toBe(g.speedMps);
    const hunter = s.ships[42]!;
    const away = s.ships.map((v) =>
      v === hunter ? { ...v, positionM: s.submarine.positionM } : v,
    );
    const recalled = resolveNavalGroups([g], away, 50, scenario.groupConfig);
    expect(
      planNavalGroups(recalled.groups, away, 51, 1 / 30, scenario.groupConfig).guidance.get(
        hunter.id,
      )?.holdScreen,
    ).toBe(true);
    const rejoined = resolveNavalGroups(recalled.groups, s.ships, 100, scenario.groupConfig);
    expect(
      planNavalGroups(rejoined.groups, s.ships, 101, 1 / 30, scenario.groupConfig).guidance.get(
        hunter.id,
      )?.holdScreen,
    ).toBeFalsy();
  });
  it('credits only player hits, requires observation and a clear exit, evaluates all secondary goals', () => {
    const { s, run } = start();
    const tanker = s.ships.find((v) => v.convoyType === 'tanker')!;
    const heavy = s.ships.find((v) => v.convoyType === 'heavy')!;
    const near = { ...s, submarine: { ...s.submarine, positionM: tanker.positionM } };
    run.update(near, []);
    expect(run.sighted).toBe(true);
    const victims = [tanker, heavy, s.ships[0]!];
    const after: SimulationSnapshot = {
      ...near,
      ships: s.ships.map((v) => (victims.includes(v) ? { ...v, damageState: 'sunk' } : v)),
      impacts: victims.map((v, i) => ({
        ownerId: i === 2 ? 'other' : 'submarine',
        id: i,
        timeS: 0,
        torpedoId: i + 1,
        targetId: v.id,
        positionM: v.positionM,
        localX: 0,
        localZ: 0,
        depthM: 2,
      })),
    };
    run.update(after, []);
    run.update(after, []);
    expect(run.merchants).toBe(2);
    expect(run.withdrawing).toBe(true);
    const far = { ...after, submarine: s.submarine, timeS: 100 };
    const escort = s.ships.at(-1)!;
    run.update(
      {
        ...far,
        ships: [
          ...after.ships.slice(0, -1),
          {
            ...escort,
            contacts: [
              { entityId: 'submarine', hasVisualLock: true } as NonNullable<
                typeof escort.contacts
              >[number],
            ],
          },
        ],
      },
      [],
    );
    expect(run.result).toBeNull();
    run.update({ ...far, timeS: 101 }, []);
    expect(run.result).toBeNull();
    run.update({ ...far, timeS: 200 }, []);
    expect(run.result).toMatchObject({
      outcome: 'success',
      hits: 2,
      secondary: { tanker: true, tonnage: true, unscathed: true },
    });
  });
});
