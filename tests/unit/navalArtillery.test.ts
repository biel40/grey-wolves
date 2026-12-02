import { describe, expect, it } from 'vitest';
import { SANDBOX_DESTROYER_ID, SANDBOX_ENCOUNTER_ID } from '../../src/gameplay/sandboxEncounter.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import {
  DEFAULT_NAVAL_ARTILLERY_CONFIG,
  DEFAULT_SUBMARINE_CONFIG,
} from '../../src/simulation/config.ts';
import {
  createShipArtillery,
  shellPositionAt,
  stepNavalArtillery,
  submarineExposed,
  type ArtilleryEvent,
  type ShellState,
} from '../../src/simulation/navalArtillery.ts';
import { createGClassDestroyer } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type {
  Command,
  NavalShipState,
  SimulationSnapshot,
  SubmarineState,
} from '../../src/simulation/types.ts';

const DT = 1 / 30;
const CFG = DEFAULT_SUBMARINE_CONFIG;
const ART = DEFAULT_NAVAL_ARTILLERY_CONFIG;
const DD = 'dd';
const SUB = TRAINING_SCENARIO.initialSubmarine;

/** Stationary destroyer `rangeM` due north of the surfaced submarine, beam-on (heading 90). */
function destroyer(rangeM = 900, overrides: Partial<NavalShipState> = {}): NavalShipState {
  return {
    ...createGClassDestroyer({
      id: DD,
      positionM: { x: 0, z: rangeM },
      headingDeg: 90,
      speedMps: 0,
      initialAiState: 'IDLE',
    }),
    ...overrides,
  };
}

function sim(ship: NavalShipState = destroyer()): Simulation {
  return new Simulation(SUB, CFG, [ship], { perception: { enabled: false } });
}

function run(
  s: Simulation,
  seconds: number,
  commands: readonly Command[] = [],
  onStep?: (snap: SimulationSnapshot) => void,
): SimulationSnapshot {
  let snap = s.step(DT, commands);
  onStep?.(snap);
  const steps = Math.round(seconds / DT);
  for (let i = 1; i < steps; i++) {
    snap = s.step(DT);
    onStep?.(snap);
  }
  return snap;
}

function collect(s: Simulation, seconds: number, commands: readonly Command[] = []) {
  const seen = new Map<number, ArtilleryEvent>();
  const snap = run(s, seconds, commands, (sn) => {
    for (const ev of sn.artilleryEvents ?? []) seen.set(ev.id, ev);
  });
  return { snap, events: [...seen.values()] };
}

const integrity = (snap: SimulationSnapshot) => snap.submarine.pressure?.hullIntegrity ?? 1;

describe('naval artillery: engagement rules', () => {
  it('stays stowed and silent without a hostile engagement, even with the boat in plain sight', () => {
    const { snap, events } = collect(sim(), 90);
    expect(events).toHaveLength(0);
    expect(snap.shells).toHaveLength(0);
    const battery = snap.artillery?.find((b) => b.shipId === DD);
    expect(battery?.engaged).toBe(false);
    expect(battery?.mounts.map((m) => m.status)).toEqual(['STOWED', 'STOWED', 'STOWED', 'STOWED']);
  });

  it('trains visibly before the first shot and fires only bearing mounts with reload gaps', () => {
    const s = sim();
    const engage: Command = { type: 'debugArtillery', shipId: DD, action: 'engage' };
    const first = run(s, DT, [engage]);
    expect(first.artillery?.[0]?.engaged).toBe(true);
    const seen = new Map<number, ArtilleryEvent>();
    const statuses = new Set<string>();
    run(s, 40, [], (sn) => {
      for (const ev of sn.artilleryEvents ?? []) seen.set(ev.id, ev);
      for (const m of sn.artillery?.[0]?.mounts ?? []) statuses.add(m.status);
    });
    const fires = [...seen.values()].filter((e) => e.kind === 'fire');
    expect(fires.length).toBeGreaterThan(4);
    expect(statuses).toContain('TRAINING');
    expect(statuses).toContain('RELOADING');
    expect(Math.min(...fires.map((f) => f.timeS))).toBeGreaterThanOrEqual(ART.firstShotDelayS);
    // Beam target: every mount bears; per-mount shots are at least one reload apart.
    const byMount = new Map<string, number[]>();
    for (const f of fires) byMount.set(f.mountId, [...(byMount.get(f.mountId) ?? []), f.timeS]);
    expect([...byMount.keys()].toSorted()).toEqual(['A', 'B', 'X', 'Y']);
    for (const times of byMount.values()) {
      for (let i = 1; i < times.length; i++) {
        expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(ART.reloadS - 1e-6);
      }
    }
  });

  it('respects blind arcs: a target dead ahead is engaged only by the forward mounts', () => {
    // Destroyer pointing straight at the boat (heading 180, boat to the south).
    const s = sim(destroyer(900, { headingDeg: 180 }));
    const { events } = collect(s, 30, [{ type: 'debugArtillery', shipId: DD, action: 'engage' }]);
    const mounts = new Set(events.filter((e) => e.kind === 'fire').map((e) => e.mountId));
    expect([...mounts].toSorted()).toEqual(['A', 'B']);
  });

  it('hold fire keeps the battery silent', () => {
    const { events } = collect(sim(), 30, [{ type: 'debugArtillery', shipId: DD, action: 'hold' }]);
    expect(events.filter((e) => e.kind === 'fire')).toHaveLength(0);
  });

  it('a responder in the active sandbox encounter fires on its own visual contact', () => {
    const s = new Simulation(SUB, CFG, TRAINING_SCENARIO.initialShips, {
      ...(TRAINING_SCENARIO.perception ? { perception: TRAINING_SCENARIO.perception } : {}),
      ...(TRAINING_SCENARIO.encounters ? { encounters: TRAINING_SCENARIO.encounters } : {}),
    });
    // Quiet patrol first: no encounter, no gunfire.
    const before = collect(s, 30);
    expect(before.events).toHaveLength(0);
    const { events } = collect(s, 300, [
      { type: 'triggerEncounter', encounterId: SANDBOX_ENCOUNTER_ID },
    ]);
    const fires = events.filter((e) => e.kind === 'fire' && e.shipId === SANDBOX_DESTROYER_ID);
    expect(fires.length).toBeGreaterThan(0);
  });
});

describe('naval artillery: shells and damage', () => {
  it('a shell needs its flight time; a surfaced boat under the impact point takes hull damage', () => {
    const s = sim();
    const fire: Command = {
      type: 'debugArtillery',
      shipId: DD,
      action: 'fire',
      mountId: 'A',
      exact: true,
    };
    const fired = run(s, DT, [fire]);
    const shell = fired.shells?.[0];
    expect(shell).toBeDefined();
    expect(shell!.flightS).toBeGreaterThan(1.5);
    expect(fired.artilleryEvents?.map((e) => e.kind)).toEqual(['fire']);
    const start = integrity(fired);
    // Just before landing: no damage yet.
    const mid = run(s, shell!.flightS - 0.2);
    expect(integrity(mid)).toBe(start);
    const after = run(s, 0.4);
    expect(after.shells).toHaveLength(0);
    const hit = after.artilleryEvents?.find((e) => e.kind === 'submarineHit');
    expect(hit?.damage).toBe(ART.hullHitDamage);
    expect(integrity(after)).toBeCloseTo(start - ART.hullHitDamage, 6);
  });

  it('never damages a submerged boat: the shell splashes into the sea', () => {
    const ship = destroyer();
    const battery = createShipArtillery(ship)!;
    const submerged: SubmarineState = { ...SUB, depthM: 25 };
    expect(submarineExposed(submerged)).toBe(false);
    const shell: ShellState = {
      id: 1,
      shipId: DD,
      mountId: 'A',
      launchM: { x: 0, y: 7, z: 900 },
      impactM: { x: 0, z: 0 },
      firedAtS: 0,
      flightS: 2,
      apexM: 5,
    };
    const out = stepNavalArtillery({
      batteries: [battery],
      shells: [shell],
      events: [],
      ships: [ship],
      submarine: submerged,
      encounters: [],
      impacts: [],
      fireCommands: [],
      timeS: 2,
      dtS: DT,
      nextShellId: 2,
      nextEventId: 1,
    });
    expect(out.submarineDamage).toBe(0);
    expect(out.events.map((e) => e.kind)).toEqual(['waterImpact']);
  });

  it('a boat that manoeuvres out from under the impact point is missed', () => {
    const ship = destroyer();
    const shell: ShellState = {
      id: 1,
      shipId: DD,
      mountId: 'A',
      launchM: { x: 0, y: 7, z: 900 },
      impactM: { x: 0, z: 0 },
      firedAtS: 0,
      flightS: 2,
      apexM: 5,
    };
    const moved: SubmarineState = { ...SUB, positionM: { x: 0, z: -40 } };
    const out = stepNavalArtillery({
      batteries: [createShipArtillery(ship)!],
      shells: [shell],
      events: [],
      ships: [ship],
      submarine: moved,
      encounters: [],
      impacts: [],
      fireCommands: [],
      timeS: 2,
      dtS: DT,
      nextShellId: 2,
      nextEventId: 1,
    });
    expect(out.submarineDamage).toBe(0);
    expect(out.events[0]?.kind).toBe('waterImpact');
  });

  it('repeated hits can sink the surfaced boat with a gunfire loss cause', () => {
    const s = sim();
    let snap = s.snapshot;
    for (let i = 0; i < 20 && !snap.submarine.pressure?.imploded; i++) {
      run(s, DT, [{ type: 'debugArtillery', shipId: DD, action: 'fire', exact: true }]);
      snap = run(s, 3);
    }
    expect(snap.submarine.pressure?.imploded).toBe(true);
    expect(snap.submarine.pressure?.implosion?.cause).toBe('gunfire');
  });

  it('shells fly a visible arc from the muzzle down to the impact point', () => {
    const shell: ShellState = {
      id: 1,
      shipId: DD,
      mountId: 'A',
      launchM: { x: 0, y: 7, z: 900 },
      impactM: { x: 100, z: 0 },
      firedAtS: 10,
      flightS: 2,
      apexM: 5.2,
    };
    const p = { x: 0, y: 0, z: 0 };
    expect(shellPositionAt(shell, 10, p)).toBe(0);
    expect(p).toEqual({ x: 0, y: 7, z: 900 });
    shellPositionAt(shell, 11, p);
    expect(p.y).toBeCloseTo(3.5 + 5.2, 6);
    expect(shellPositionAt(shell, 13, p)).toBe(1);
    expect(p).toEqual({ x: 100, y: 0, z: 0 });
  });
});

describe('naval artillery: damage, pause, restart and determinism', () => {
  it('a hit near a mount knocks out that gun only; a sinking ship cannot fire at all', () => {
    const s = sim();
    const snap = run(s, DT, [
      { type: 'debugDamageVessel', shipId: DD, localZ: 35.6, powerFraction: 0.3 },
    ]);
    const mounts = snap.artillery?.[0]?.mounts ?? [];
    expect(mounts.find((m) => m.id === 'A')?.status).toBe('DISABLED');
    expect(mounts.filter((m) => m.status === 'DISABLED')).toHaveLength(1);
    const { events } = collect(s, 20, [
      { type: 'debugArtillery', shipId: DD, action: 'fire', mountId: 'A' },
    ]);
    expect(events.filter((e) => e.kind === 'fire')).toHaveLength(0);

    const sinking = sim(destroyer(900, { damageState: 'heavilyDamaged', integrity: 0 }));
    const res = collect(sinking, 20, [
      { type: 'debugArtillery', shipId: DD, action: 'engage' },
      { type: 'debugArtillery', shipId: DD, action: 'fire', exact: true },
    ]);
    expect(res.events.filter((e) => e.kind === 'fire')).toHaveLength(0);
    expect(res.snap.artillery?.[0]?.mounts.every((m) => m.status === 'DISABLED')).toBe(true);
  });

  it('pause freezes shells in flight; they land after resuming', () => {
    const s = sim();
    const fired = run(s, DT, [
      { type: 'debugArtillery', shipId: DD, action: 'fire', mountId: 'B', exact: true },
    ]);
    const shellId = fired.shells?.[0]?.id;
    const paused = run(s, 10, [{ type: 'pause', paused: true }]);
    expect(paused.shells?.[0]?.id).toBe(shellId);
    expect(paused.artilleryEvents?.some((e) => e.kind === 'submarineHit')).toBe(false);
    const resumed = run(s, 5, [{ type: 'pause', paused: false }]);
    expect(resumed.shells).toHaveLength(0);
    expect(resumed.artilleryEvents?.some((e) => e.kind === 'submarineHit')).toBe(true);
  });

  it('a respawned or restarted ship gets a fresh battery and no stray shells', () => {
    const s = sim();
    run(s, DT, [{ type: 'debugArtillery', shipId: DD, action: 'fire', mountId: 'A' }]);
    const respawned = run(s, DT, [{ type: 'debugRespawnVessel', ship: destroyer() }]);
    const battery = respawned.artillery?.[0];
    expect(battery?.spawnGeneration).toBeGreaterThan(0);
    expect(battery?.mounts.every((m) => m.shotsFired === 0)).toBe(true);
    const removed = run(s, DT, [{ type: 'debugRemoveVessel', shipId: DD }]);
    expect(removed.artillery).toHaveLength(0);
    const fresh = sim().snapshot;
    expect(fresh.shells).toHaveLength(0);
    expect(fresh.artilleryEvents).toHaveLength(0);
  });

  it('is deterministic for identical inputs', () => {
    const play = () =>
      collect(sim(), 45, [{ type: 'debugArtillery', shipId: DD, action: 'engage' }]).events.map(
        (e) => [e.kind, e.mountId, e.timeS, e.positionM.x, e.positionM.z],
      );
    expect(play()).toEqual(play());
  });
});
