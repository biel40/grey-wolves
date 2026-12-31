import { describe, expect, it } from 'vitest';
import { createBoatHarm } from '../../src/simulation/boats.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { applyHelmCommand } from '../../src/simulation/navigation.ts';
import { stationWorldPosition } from '../../src/simulation/navalGroups.ts';
import type { SimulationSnapshot, SubmarineState } from '../../src/simulation/types.ts';
import { PACK, PACK_RADIO } from '../../src/simulation/packConfig.ts';
import { WolfpackCoordinator } from '../../src/simulation/wolfpackCoordinator.ts';
import { Plot } from '../../src/simulation/packPlot.ts';
import { PackRandom } from '../../src/simulation/packRandom.ts';
import type { PackBoatState, RadioMessage } from '../../src/simulation/packTypes.ts';
import { Wolfpack } from '../../src/simulation/wolfpack.ts';
import { packSetup, packSimulation, STEP_S } from '../helpers/packSimulation.ts';

const { sim: reference, base } = packSimulation(1);
const start = reference.snapshot;
const player = start.submarine;
const [first] = start.wolfpack!.boats as [PackBoatState];
const deep = (boat: SubmarineState): SubmarineState => ({
  ...boat,
  depthM: 90,
  dive: { ...boat.dive, phase: 'submerged' },
});

/** Runs the net alone with frozen boats. */
function relay(
  net: WolfpackCoordinator,
  boats: readonly PackBoatState[],
  own: SubmarineState,
  fromS: number,
  toS: number,
): RadioMessage[] {
  const out: RadioMessage[] = [];
  for (let t = fromS; t < toS; t += 0.5) out.push(...net.step(boats, own, t, 0.5));
  return out;
}

describe('pack plotting', () => {
  it('only plots what a crew can see, and never exactly', () => {
    const plot = new Plot(new PackRandom(3));
    const scan = (boat: SubmarineState, timeS: number) =>
      plot.scan(boat, start.ships, start.perception, DEFAULT_SUBMARINE_CONFIG, timeS, 1);
    scan(first.submarine, 1);
    expect(plot.ships.size).toBe(0);
    expect(plot.fix).toBeNull();

    const lead = start.ships[0]!;
    const near = {
      ...first.submarine,
      positionM: { x: lead.positionM.x + 900, z: lead.positionM.z + 400 },
    };
    scan(near, 2);
    const known = plot.ships.get(lead.id)!;
    const error = () => Math.hypot(known.x - lead.positionM.x, known.z - lead.positionM.z);
    const rough = error();
    expect(rough).toBeGreaterThan(0);
    for (let t = 3; t < 60; t++) scan(near, t);
    expect(known.quality).toBeGreaterThan(0.8);
    expect(error()).toBeLessThan(rough);
    expect(plot.ships.size).toBeLessThan(start.ships.length);

    // Out of sight the plot stops following the ship, then forgets it.
    const held = { x: known.x, z: known.z };
    scan(first.submarine, 61);
    expect(known).toMatchObject(held);
    scan(first.submarine, 61 + PACK.contactMemoryS + 1);
    expect(plot.ships.size).toBe(0);
  });
});

describe('pack radio', () => {
  const briefing = base.wolfpack!.briefing;

  it('delivers late, keeps a cooldown and says nothing of what was not signalled', () => {
    const net = new WolfpackCoordinator(start.wolfpack!.boats, briefing, 5);
    expect(net.signal(first.id, { kind: 'torpedoAway', targetId: 'x' }, 0)).toBe(true);
    expect(net.signal(first.id, { kind: 'torpedoAway', targetId: 'x' }, 5)).toBe(false);
    expect(net.step(start.wolfpack!.boats, player, 0, STEP_S)).toHaveLength(0);
    const heard = relay(net, start.wolfpack!.boats, player, 0.5, 30);
    expect(heard.map((m) => m.kind)).toEqual(['torpedoAway']);
    expect(heard[0]).toMatchObject({ from: first.id, sentAtS: 0 });
  });

  it('needs both antennas near the surface', () => {
    const boats = start.wolfpack!.boats;
    const net = new WolfpackCoordinator(boats, briefing, 5);
    const submerged = boats.map((b) => ({ ...b, submarine: deep(b.submarine) }));
    net.signal(first.id, { kind: 'regrouping' }, 0);
    expect(relay(net, submerged, player, 0, 40)).toHaveLength(0);
    expect(relay(net, boats, deep(player), 40, 60)).toHaveLength(0);
    expect(relay(net, boats, player, 60, 70).map((m) => m.kind)).toEqual(['regrouping']);
  });

  it('plots allied boats where they last signalled, not where they are', () => {
    const net = new WolfpackCoordinator(start.wolfpack!.boats, briefing, 5);
    const moved = start.wolfpack!.boats.map((b) =>
      b.id === first.id
        ? { ...b, submarine: { ...b.submarine, positionM: { x: 9000, z: -9000 } } }
        : b,
    );
    relay(net, moved, player, 0, 30);
    const known = () => net.known.find((k) => k.id === first.id)!;
    expect(known().positionM).toEqual(first.submarine.positionM);
    net.signal(first.id, { kind: 'position' }, 30);
    relay(net, moved, player, 30, 60);
    expect(known()).toMatchObject({ positionM: { x: 9000, z: -9000 }, timeS: 30 });
  });

  it('declares a silent boat lost only after a while, and moves the others away from trouble', () => {
    const boats = start.wolfpack!.boats;
    const net = new WolfpackCoordinator(boats, briefing, 5);
    const lost = boats.map((b) => (b.id === first.id ? { ...b, condition: 'lost' as const } : b));
    const early = relay(net, lost, player, 0, PACK_RADIO.lossDeclaredS[0]);
    expect(early.some((m) => m.kind === 'lost')).toBe(false);
    const late = relay(net, lost, player, PACK_RADIO.lossDeclaredS[0], 220);
    expect(late.filter((m) => m.kind === 'lost')).toMatchObject([{ from: 'bdu', about: first.id }]);
    expect(net.known.find((k) => k.id === first.id)?.condition).toBe('lost');
    const sectors = lost.slice(1).map((b) => net.adviceFor(b.id).sectorDeg);
    expect(new Set(sectors).size).toBe(3);
  });
});

describe('pack boats under fire', () => {
  const world = {
    player,
    ships: [],
    impacts: [],
    artilleryEvents: [],
    depthChargeEvents: [],
    collisionEvents: [],
    asdicPings: [],
    flights: [],
    perception: start.perception!,
  };
  const pack = () =>
    new Wolfpack(packSetup({ nachtwolf: {} }), DEFAULT_SUBMARINE_CONFIG, start.bathymetry!, 5);

  it('crash dives from shellfire, signals it and comes back up', () => {
    const allies = pack();
    const at = allies.boats[0]!.submarine.positionM;
    const splash = {
      id: 1,
      kind: 'waterImpact' as const,
      timeS: 1,
      shipId: 'hms',
      mountId: 'a',
      shellId: 1,
      positionM: at,
      heightM: 0,
    };
    const kinds: string[] = [];
    let deepest = 0;
    let surfacedAgain = false;
    for (let i = 1; i < 30 * 700; i++) {
      const t = i * STEP_S;
      allies.step({ ...world, artilleryEvents: i > 30 ? [splash] : [] }, t, STEP_S, () => 1);
      const state = allies.settle(player, t, STEP_S);
      kinds.push(...state.received.map((m) => m.kind));
      const boat = state.boats[0]!.submarine;
      deepest = Math.max(deepest, boat.depthM);
      if (deepest > 60 && boat.dive.phase === 'surfaced') {
        surfacedAgain = true;
        break;
      }
    }
    expect(kinds).toContain('alarmDive');
    expect(deepest).toBeGreaterThan(60);
    expect(surfacedAgain).toBe(true);
  });

  it('goes home when badly hurt, and sinks for good when the hull gives way', () => {
    const allies = pack();
    const hurt = createBoatHarm(allies.boats[0]!.submarine);
    hurt.hull = 0.7;
    const run = (fromS: number, seconds: number) => {
      for (let i = 1; i <= seconds * 30; i++) {
        const t = fromS + i * STEP_S;
        allies.step(world, t, STEP_S, () => 1);
        allies.settle(player, t, STEP_S);
      }
    };
    allies.suffer(new Map([['nachtwolf', hurt]]), 'gunfire', 1);
    run(1, 20);
    expect(allies.state.boats[0]).toMatchObject({ mode: 'retreat', condition: 'critical' });

    const fatal = createBoatHarm(allies.boats[0]!.submarine);
    fatal.hull = 1;
    allies.suffer(new Map([['nachtwolf', fatal]]), 'gunfire', 21);
    const before = allies.boats[0]!.submarine.depthM;
    run(21, 30);
    expect(allies.state.boats[0]!.condition).toBe('lost');
    expect(allies.state.boats[0]!.submarine.depthM).toBeGreaterThan(before + 10);
    expect(allies.state.tally.lost).toBe(1);
    run(51, PACK.wreckReleaseS + 5);
    expect(allies.state.boats).toHaveLength(0);
  });
});

describe('enemy forces against allied boats', () => {
  it('lets escorts detect and engage an ally while the player is out of reach', () => {
    const escort = start.ships.find((s) => s.shipClass === 'gClassDestroyer')!;
    const beside = stationWorldPosition(escort.positionM, escort.headingDeg, {
      rightM: 700,
      forwardM: 500,
    });
    const { sim } = packSimulation(2, {
      wolfpack: packSetup({ eisenhai: { positionM: beside } }),
    });
    let engaged = false;
    let s: SimulationSnapshot = sim.snapshot;
    for (let i = 0; i < 30 * 90 && !engaged; i++) {
      s = sim.step(STEP_S, []);
      engaged = s.ships.some((v) => v.targeting?.selectedTarget?.entityId === 'eisenhai');
    }
    expect(engaged).toBe(true);
    expect(s.ships.some((v) => v.contacts?.some((c) => c.entityId === 'submarine'))).toBe(false);
    expect(s.wolfpack!.boats[0]!.alert).toBeGreaterThan(0.3);
  });

  it('replays the same battle from the same seed and another one from a different seed', () => {
    const trace = (seed: number) => {
      const { sim } = packSimulation(seed);
      for (let i = 0; i < 30 * 60; i++) sim.step(STEP_S, []);
      return JSON.stringify(sim.snapshot.wolfpack!.boats.map((b) => b.submarine.positionM));
    };
    const one = trace(11);
    expect(trace(11)).toBe(one);
    expect(trace(12)).not.toBe(one);
  });

  it('gives allied commanders no order the player could not give', () => {
    const boat = first.submarine;
    const tooDeep = applyHelmCommand(
      boat,
      { type: 'setDepth', depthM: 900 },
      DEFAULT_SUBMARINE_CONFIG,
    );
    expect(tooDeep.targetDepthM).toBeLessThanOrEqual(DEFAULT_SUBMARINE_CONFIG.maxDepthM);
    expect(boat.torpedoesRemaining).toBe(player.torpedoesRemaining);
    expect(boat.torpedoSystem?.bowTubes).toHaveLength(4);
  });
});
