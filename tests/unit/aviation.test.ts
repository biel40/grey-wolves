import { describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { createMissionScenario, MISSIONS } from '../../src/gameplay/missions.ts';
import { createPerceptionConfig } from '../../src/simulation/vesselPerception.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { airSignal } from '../../src/simulation/aviationSensors.ts';
import {
  createFlight,
  stepAviation,
  createAirspace,
  hitAircraft,
} from '../../src/simulation/aviation.ts';
import { PATROL_AIR, WOLFPACK_AIR, AIR } from '../../src/simulation/aviationConfig.ts';
import { crossesAirframe } from '../../src/simulation/aviationCombat.ts';

const boat = TRAINING_SCENARIO.initialSubmarine;
const clear = createPerceptionConfig({
  lightingPreset: 'day',
  weather: 'clear',
  visibilityFactor: 1,
});
const plane = createFlight(1, 'sunderland', { x: 0, z: -1800 }, 0, { x: 0, z: 0 });
const sky = { ...createAirspace(PATROL_AIR, 42), nextSpawnS: 1e6, flights: [plane] };
const world = {
  submarine: boat,
  ships: [],
  groups: [],
  perception: clear,
  smoke: 0,
  mission: PATROL_AIR,
};
const dt = 1 / 30;
describe('maritime aviation', () => {
  it('banks into a turn without snapping or tracking a submerged boat', () => {
    const silent = { ...boat, depthM: 90 };
    const w = { ...world, submarine: silent };
    const start = { ...sky, flights: [{ ...plane, headingDeg: 90 }] };
    const a = stepAviation(start, w, dt, dt);
    const b = stepAviation(
      start,
      { ...w, submarine: { ...silent, positionM: { x: 800, z: -1200 } } },
      dt,
      dt,
    );
    const p = a.flights[0]!;
    expect(p).toEqual(b.flights[0]);
    expect(p.bankDeg).toBeCloseTo(-AIR.rollRate * dt);
    expect(p.headingDeg).toBeLessThan(90);
    expect(p.headingDeg).toBeGreaterThan(89.9);
    expect(p.fix).toBeNull();
  });
  it('varies schedules with weather and region, gating airframes by date and spawning beyond observation', () => {
    const start = { ...sky, flights: [], nextSpawnS: 1 };
    const ocean = stepAviation(start, world, 1, 1);
    const coast = stepAviation(
      start,
      { ...world, mission: { ...PATROL_AIR, region: 'coastal' } },
      1,
      1,
    );
    const fog = stepAviation(start, { ...world, perception: { ...clear, weather: 'fog' } }, 1, 1);
    const early = stepAviation(start, { ...world, mission: { ...PATROL_AIR, year: 1937 } }, 1, 1);
    expect(coast.nextSpawnS).toBeLessThan(ocean.nextSpawnS);
    expect(fog.nextSpawnS).toBeGreaterThan(ocean.nextSpawnS);
    expect(early.flights).toHaveLength(0);
    expect(ocean.contacts).toHaveLength(0);
    const p = ocean.flights[0]!;
    expect(Math.hypot(p.x, p.z)).toBeGreaterThan(AIR.lookoutM);
  });
  it('aborts a blind approach and does not issue repeated alarms during egress', () => {
    let s = stepAviation(sky, world, dt, dt);
    let alerts = 0,
      drops = 0;
    for (let i = 2; i < 1150; i++) {
      s = stepAviation(
        s,
        i < 300 ? world : { ...world, submarine: { ...boat, depthM: 80 } },
        i * dt,
        dt,
      );
      alerts += Number(s.notices.includes('dive'));
      drops += s.drops.length;
    }
    expect(alerts).toBe(1);
    expect(drops).toBe(0);
    expect(s.flights[0]?.phase).toBe('SEARCH');
  });
  it('routes aircraft intel through the escort FSM without granting a weapon track', () => {
    const escort = { ...TRAINING_SCENARIO.initialShips[1]!, positionM: { x: 4500, z: 1000 } };
    const sim = new Simulation(boat, undefined, [escort], {
      aviation: { ...PATROL_AIR, initialFlights: [plane] },
      perception: { ...clear, enabled: false },
    });
    for (let i = 0; i < 240; i++) sim.step(dt, []);
    const ship = sim.snapshot.ships[0]!;
    expect(ship.ai?.knowledge.lastIntelKind).toBe('distressReport');
    expect(ship.ai?.knowledge.datumPositionM).not.toEqual(boat.positionM);
    expect(ship.ai?.state).not.toBe('PATROL');
    expect(sim.snapshot.depthCharges).toHaveLength(0);
  });
  it('schedules both sides in Wolfpack, keeps Happy Times untouched and drops expired intelligence', () => {
    const scenario = createMissionScenario(MISSIONS[1]);
    expect(createMissionScenario(MISSIONS[0]).aviation).toBeUndefined();
    const mission = scenario.aviation!;
    const w = {
      ...world,
      mission,
      ships: scenario.initialShips,
      groups: scenario.initialGroups!,
      perception: createPerceptionConfig(scenario.perception),
    };
    let state = createAirspace(mission, 96);
    const types = new Set<string>();
    let messages = 0;
    for (let t = 1; t <= 800; t++) {
      state = stepAviation(state, w, t, 1);
      for (const p of state.flights) types.add(p.model);
      messages += Number(state.notices.includes('recon'));
    }
    expect(types.has('condor')).toBe(true);
    expect(types.size).toBeGreaterThan(1);
    expect(messages).toBeGreaterThan(1);
    state = stepAviation({ ...state, flights: [], nextSpawnS: 1e6 }, w, 801 + AIR.reportExpiryS, 1);
    expect(state.report).toBeNull();
    expect(state.pack[0]?.report).toBeNull();
  });
  it('gates visual and radar evidence by depth, range, year, cone, light, sea, wake and exhaust', () => {
    const signal = (overrides: Partial<typeof world> = {}, flight = plane) =>
      airSignal(flight, { ...world, ...overrides });
    expect(signal()).toBeGreaterThan(0);
    expect(signal({ submarine: { ...boat, depthM: 80, periscopeExtension: 1 }, smoke: 1 })).toBe(0);
    expect(signal({}, { ...plane, headingDeg: 180 })).toBe(0);
    expect(signal({}, { ...plane, z: -25000 })).toBe(0);
    expect(signal({ smoke: 1 })).toBeGreaterThan(signal());
    expect(signal({ submarine: { ...boat, speedMps: 8 } })).toBeGreaterThan(signal());
    const dark = createPerceptionConfig({
      lightingPreset: 'night',
      weather: 'squall',
      visibilityFactor: 0.4,
    });
    expect(signal({ perception: dark })).toBeLessThan(signal());
    expect(signal({ perception: dark, mission: { ...PATROL_AIR, year: 1939 } })).toBeLessThan(
      signal({ perception: dark }),
    );
  });
  it('builds confidence, releases on a real pass, loses the fix and widens its search without following a dive', () => {
    let state = stepAviation(sky, world, dt, dt);
    expect(state.flights[0]!.confidence).toBeLessThan(AIR.confirm);
    const phases = new Set<string>();
    let drops = 0;
    for (let i = 2; i <= 30 / dt; i++) {
      state = stepAviation(state, world, i * dt, dt);
      const p = state.flights[0]!;
      phases.add(p.phase);
      drops += state.drops.length;
    }
    expect([...phases]).toEqual(
      expect.arrayContaining(['INVESTIGATE', 'CONTACT_CONFIRMED', 'ATTACK', 'SEARCH']),
    );
    expect(drops).toBeGreaterThan(0);
    expect(state.flights[0]!.ammo).toBeLessThan(plane.ammo);
    const fix = state.flights[0]!.fix!;
    for (let i = 901; i <= 1500; i++)
      state = stepAviation(
        state,
        { ...world, submarine: { ...boat, depthM: 70, positionM: { x: 2000, z: 10 } } },
        i * dt,
        dt,
      );
    const p = state.flights[0]!;
    expect(p.phase).toBe('SEARCH');
    expect(p.fix).toEqual(fix);
    expect(p.confidence).toBe(0);
    expect(p.uncertaintyM).toBeGreaterThan(fix.errorM);
    expect(state.contacts).toHaveLength(0);
  });
  it('limits turn rate, coasts out of range and retires without accumulating flights or scans', () => {
    let state: ReturnType<typeof createAirspace> = { ...sky, flights: [{ ...plane, fuelS: 2 }] };
    let scans = 0;
    const departing = new Set<string>();
    for (let i = 1; i <= 300 / dt; i++) {
      const before = state.flights[0];
      state = stepAviation(state, world, i * dt, dt);
      const p = state.flights[0];
      if (!p || !before) continue;
      if (before.nextScanS !== p.nextScanS) scans++;
      if (i > 90) departing.add(p.phase);
      expect(Math.abs(p.bankDeg)).toBeLessThanOrEqual(AIR.maxBankDeg);
      expect(p.speedMps).toBeGreaterThan(0);
    }
    expect([...departing]).toEqual(['RETURN_TO_BASE']);
    // Count both the initial active scans and the slower lookout fixes on departure.
    expect(scans).toBeLessThan(2 / AIR.scanS + 300 / AIR.departingScanS);
    expect(state.flights).toHaveLength(0);
    expect(state.contacts).toHaveLength(0);
  });
  it('loses an engine to a swept shell and crashes after further hits', () => {
    const a0 = { x: 0, y: plane.altitudeM, z: plane.z - 30 };
    expect(crossesAirframe(plane, a0, { ...a0, z: plane.z + 30 })).toBe(true);
    expect(crossesAirframe(plane, a0, { ...a0, x: 100, z: plane.z + 30 })).toBe(false);
    const a = hitAircraft(plane, 1);
    expect(a.enginesOut).toBe(1);
    const b = hitAircraft(a, 1);
    expect(b.enginesOut).toBe(4);
    let state: ReturnType<typeof createAirspace> = { ...sky, flights: [b] };
    let splashes = 0;
    for (let i = 1; i < 1000; i++) {
      state = stepAviation(state, world, i * dt, dt);
      splashes += state.crashes.filter((c) => c.timeS === i * dt).length;
    }
    expect(splashes).toBe(1);
    expect(state.crashes).toHaveLength(0);
    expect(state.flights).toHaveLength(0);
  });
  it('sends an imperfect time-stamped fix to nearby escorts only while contact lasts', () => {
    const ship = TRAINING_SCENARIO.initialShips[1]!;
    const ships = [
      { ...ship, positionM: { x: 400, z: 0 } },
      { ...ship, id: 'far', positionM: { x: 60000, z: 0 } },
    ];
    let state: ReturnType<typeof createAirspace> = sky;
    const reports = [];
    for (let i = 1; i < 900; i++) {
      state = stepAviation(
        state,
        { ...world, ships, submarine: i > 450 ? { ...boat, depthM: 80 } : boat },
        i * dt,
        dt,
      );
      reports.push(...state.intel);
    }
    expect(reports.length).toBeGreaterThan(0);
    for (const msg of reports) {
      expect(msg.shipId).toBe(ship.id);
      expect(msg.fix.timeS).toBeLessThanOrEqual(15);
      expect(msg.fix.positionM).not.toEqual(boat.positionM);
    }
  });
  it('runs both sides at night and shares Condor fixes with the pack and chart', () => {
    const scenario = createMissionScenario(MISSIONS[1]);
    const groups = scenario.initialGroups!;
    const state0 = createAirspace(WOLFPACK_AIR, 96);
    const target = groups[0]!.referenceM;
    const scout = createFlight(1, 'condor', { ...target, z: target.z - 1500 }, 0, target);
    let state: ReturnType<typeof createAirspace> = { ...state0, flights: [scout] };
    for (let i = 1; i <= 450; i++)
      state = stepAviation(
        state,
        {
          ...world,
          mission: WOLFPACK_AIR,
          perception: createPerceptionConfig(scenario.perception),
          groups,
          ships: scenario.initialShips,
        },
        i * dt,
        dt,
      );
    expect(state.report?.groupId).toBe(groups[0]!.id);
    expect(state.pack.length).toBeGreaterThan(0);
    expect(state.pack[0]!.report).toEqual(state.report);
    expect(state.contacts.some((c) => c.id === scout.id)).toBe(true);
  });
  it('keeps quiet periods deterministic and respects the encounter budget', () => {
    let state = createAirspace(PATROL_AIR, 96);
    expect(state.nextSpawnS).toBeGreaterThan(60);
    expect(state).toEqual(createAirspace(PATROL_AIR, 96));
    for (let t = 1; t <= 7200; t++) {
      state = stepAviation(state, world, t, 1);
      expect(state.flights.length).toBeLessThanOrEqual(PATROL_AIR.maxFlights);
    }
    expect(state.nextId).toBeGreaterThan(1);
    expect(state.nextId).toBeLessThan(20);
  });
  it('integrates an airborne charge through water entry, blast, damage and cleanup', () => {
    const sim = new Simulation(boat, undefined, [], {
      aviation: { ...PATROL_AIR, initialFlights: [plane] },
      perception: clear,
    });
    const kinds = new Set<string>();
    const releases = new Set<number>();
    for (let i = 1; i < 1500; i++) {
      const snapshot = sim.step(dt, []);
      for (const e of snapshot.depthChargeEvents ?? []) {
        kinds.add(e.kind);
        if (e.kind === 'drop') releases.add(e.timeS);
      }
    }
    expect(releases.size).toBe(AIR.chargesPerPass);
    expect([...kinds]).toEqual(['drop', 'waterEntry', 'detonation']);
    expect(sim.snapshot.submarine.damage?.totalCombatDamage).toBeGreaterThan(0);
    expect(sim.snapshot.depthCharges).toHaveLength(0);
  });
});
