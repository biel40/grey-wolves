import { describe, expect, it } from 'vitest';
import {
  createConvoySandboxScenario,
  DEFAULT_CONVOY_MEMBERS,
} from '../../src/gameplay/convoySandboxScenario.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import {
  DEFAULT_NAVAL_GROUP_CONFIG,
  DEFAULT_SUBMARINE_CONFIG,
} from '../../src/simulation/config.ts';
import { applyAvoidance, computeAvoidance } from '../../src/simulation/formationSteering.ts';
import {
  spawnNavalGroup,
  stationWorldPosition,
  type NavalGroupComposition,
} from '../../src/simulation/navalGroups.ts';
import {
  createGClassDestroyer,
  createMerchantShip,
  tallySinkings,
} from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { SubmarineState } from '../../src/simulation/types.ts';

function farQuietSubmarine(): SubmarineState {
  return {
    ...TRAINING_SCENARIO.initialSubmarine,
    positionM: { x: -8000, z: -8000 },
    depthM: 40,
    targetDepthM: 40,
    speedMps: 0,
    targetSpeedMps: 0,
  };
}

describe('Modular convoy & escort system (naval groups)', () => {
  it('supports configurable convoy compositions without hardcoded scenarios in simulation', () => {
    const customComposition: NavalGroupComposition = {
      id: 'group-custom',
      name: 'Task Group Alpha',
      originM: { x: 100, z: 200 },
      headingDeg: 90,
      cruiseSpeedMps: 4.5,
      route: [
        { x: 1200, z: 200 },
        { x: 2400, z: 200 },
      ],
      loop: false,
      members: [
        {
          id: 'tanker-1',
          name: 'SS Calder',
          shipClass: 'merchantCargo',
          role: 'merchant',
          slot: { rightM: 0, forwardM: 0 },
          tonnageGrt: 7200,
        },
        {
          id: 'escort-1',
          name: 'HMS Grafton (H89)',
          shipClass: 'gClassDestroyer',
          role: 'escort',
          slot: { rightM: 240, forwardM: 180 },
        },
      ],
    };

    const { group, ships } = spawnNavalGroup(customComposition);
    expect(group.id).toBe('group-custom');
    expect(group.members).toHaveLength(2);
    expect(ships).toHaveLength(2);
    expect(ships[0]?.groupId).toBe('group-custom');
    expect(ships[1]?.groupId).toBe('group-custom');
    expect(ships[0]?.ai).toBeDefined();
    expect(ships[1]?.ai).toBeDefined();

    // Verify 90 deg east heading transforms +forwardM to +X and +rightM to -Z.
    const escortExpected = stationWorldPosition({ x: 100, z: 200 }, 90, {
      rightM: 240,
      forwardM: 180,
    });
    expect(ships[1]!.positionM.x).toBeCloseTo(escortExpected.x, 3);
    expect(ships[1]!.positionM.z).toBeCloseTo(escortExpected.z, 3);
    expect(escortExpected.x).toBeCloseTo(280, 3);
    expect(escortExpected.z).toBeCloseTo(-40, 3);

    // Default sandbox convoy uses 3 merchants + 2 G-class destroyers via the same data-driven API.
    const sandbox = createConvoySandboxScenario();
    expect(DEFAULT_CONVOY_MEMBERS).toHaveLength(5);
    expect(sandbox.initialShips.filter((s) => s.role === 'merchant')).toHaveLength(3);
    expect(sandbox.initialShips.filter((s) => s.shipClass === 'gClassDestroyer')).toHaveLength(2);
    expect(sandbox.initialGroups).toHaveLength(1);
    expect(sandbox.initialGroups![0]?.members).toHaveLength(5);
  });

  it('maintains formation movement along shared waypoints, wheels smoothly, and arrives cleanly', () => {
    const { group, ships } = spawnNavalGroup({
      id: 'convoy-move',
      name: 'Convoy Test',
      originM: { x: 0, z: 0 },
      headingDeg: 0,
      cruiseSpeedMps: 4.4,
      startFormed: false,
      route: [
        { x: 0, z: 420 },
        { x: 450, z: 1050 },
      ],
      loop: false,
      members: DEFAULT_CONVOY_MEMBERS,
    });
    expect(group.status).toBe('forming');

    const sim = new Simulation(farQuietSubmarine(), DEFAULT_SUBMARINE_CONFIG, ships, {
      groups: [group],
      perception: { enabled: false },
    });

    // Step 120 seconds: group transitions from forming -> cruising and navigates first leg & turn.
    for (let i = 0; i < 120 * 10; i++) {
      sim.step(0.1);
    }

    const midGroup = sim.snapshot.groups![0]!;
    expect(['cruising', 'arrived']).toContain(midGroup.status);
    expect(midGroup.events.some((e) => e.kind === 'groupFormed')).toBe(true);
    expect(midGroup.referenceM.z).toBeGreaterThan(250);

    // Every member stays reasonably near its assigned station (formation cohesion).
    for (const mem of midGroup.members) {
      const ship = sim.snapshot.ships.find((s) => s.id === mem.shipId)!;
      const station = stationWorldPosition(midGroup.referenceM, midGroup.headingDeg, mem.slot);
      const errM = Math.hypot(ship.positionM.x - station.x, ship.positionM.z - station.z);
      expect(errM).toBeLessThan(220);
    }

    // Advance until non-looping route completes -> status becomes 'arrived'.
    for (let i = 0; i < 300 * 5; i++) {
      sim.step(0.2);
      if (sim.snapshot.groups![0]?.status === 'arrived') break;
    }
    expect(sim.snapshot.groups![0]?.status).toBe('arrived');
    expect(sim.snapshot.groups![0]?.events.some((e) => e.kind === 'groupArrived')).toBe(true);
  });

  it('applies collision avoidance between close vessels and ignores sunk wrecks', () => {
    const a = createGClassDestroyer({
      id: 'dd-a',
      positionM: { x: 0, z: 0 },
      headingDeg: 0,
      speedMps: 8,
    });
    const b = createGClassDestroyer({
      id: 'dd-b',
      positionM: { x: 25, z: 45 },
      headingDeg: 180,
      speedMps: 8,
    });
    const sunk = {
      ...createMerchantShip({ id: 'wreck-1', positionM: { x: 0, z: 30 }, headingDeg: 0 }),
      damageState: 'sunk' as const,
      integrity: 0,
    };

    const avClose = computeAvoidance(a, [a, b], DEFAULT_NAVAL_GROUP_CONFIG.avoidance);
    expect(avClose.threatId).toBe('dd-b');
    expect(avClose.speedFactor).toBeLessThan(1);
    expect(avClose.headingOffsetDeg).not.toBe(0);

    const adjusted = applyAvoidance(
      { targetHeadingDeg: 0, targetSpeedMps: 8, steeringEnabled: true },
      avClose,
    );
    expect(adjusted.targetSpeedMps).toBeLessThan(8);
    expect(adjusted.targetHeadingDeg).not.toBe(0);

    // Sunk wrecks must not trigger active collision avoidance.
    const avWreckOnly = computeAvoidance(a, [a, sunk], DEFAULT_NAVAL_GROUP_CONFIG.avoidance);
    expect(avWreckOnly.threatId).toBeNull();
    expect(avWreckOnly.speedFactor).toBe(1);
    expect(avWreckOnly.headingOffsetDeg).toBe(0);
  });

  it('prevents vessel overlap during converging convoy manoeuvres', () => {
    const { group, ships } = spawnNavalGroup({
      id: 'convoy-avoid',
      name: 'Tight Convoy',
      originM: { x: 0, z: 0 },
      headingDeg: 0,
      cruiseSpeedMps: 4.5,
      route: [
        { x: 0, z: 600 },
        { x: 600, z: 600 },
      ],
      loop: true,
      members: DEFAULT_CONVOY_MEMBERS,
    });

    const sim = new Simulation(farQuietSubmarine(), DEFAULT_SUBMARINE_CONFIG, ships, {
      groups: [group],
      perception: { enabled: false },
    });

    let minPairClearanceM = Infinity;
    for (let i = 0; i < 180 * 5; i++) {
      sim.step(0.2);
      const list = sim.snapshot.ships;
      for (let a = 0; a < list.length; a++) {
        for (let b = a + 1; b < list.length; b++) {
          const sa = list[a]!;
          const sb = list[b]!;
          const centerDist = Math.hypot(
            sa.positionM.x - sb.positionM.x,
            sa.positionM.z - sb.positionM.z,
          );
          const minBody = sa.hull.halfBeamM + sb.hull.halfBeamM;
          minPairClearanceM = Math.min(minPairClearanceM, centerDist - minBody);
        }
      }
    }

    expect(minPairClearanceM).toBeGreaterThan(25);
  });

  it('persists damage on struck vessel, slows convoy pacing, and relays abstract non-omniscient group alerts', () => {
    const { group, ships } = spawnNavalGroup({
      id: 'convoy-alert',
      name: 'Convoy Alert Test',
      originM: { x: 0, z: 0 },
      headingDeg: 0,
      cruiseSpeedMps: 4.6,
      route: [{ x: 0, z: 3000 }],
      loop: true,
      members: DEFAULT_CONVOY_MEMBERS,
    });

    // Place the submarine 5 km away so no escort could possibly know its real position.
    const subPos = { x: -5000, z: -5000 };
    const sim = new Simulation(
      { ...farQuietSubmarine(), positionM: subPos },
      DEFAULT_SUBMARINE_CONFIG,
      ships,
      {
        groups: [group],
        perception: { enabled: false },
        groupConfig: {
          ...DEFAULT_NAVAL_GROUP_CONFIG,
          alertDurationS: 20,
          respondersPerAlert: 1,
        },
      },
    );

    // Let convoy reach steady cruising speed first.
    for (let i = 0; i < 40 * 5; i++) sim.step(0.2);
    const baselineSpeed = sim.snapshot.groups![0]!.speedMps;

    // Non-fatal torpedo hit on lead merchant's forward cargo hold (damaged, still mobile).
    sim.step(0.2, [{ type: 'debugDamageVessel', shipId: 'merchant-1', localX: 6, localZ: 25 }]);

    const damagedMerchant = sim.snapshot.ships.find((s) => s.id === 'merchant-1')!;
    expect(damagedMerchant.damageState).toBe('damaged');
    expect(damagedMerchant.hitCount).toBe(1);
    expect(sim.snapshot.groups![0]?.status).toBe('alerted');
    expect(sim.snapshot.groups![0]?.events.some((e) => e.kind === 'memberDamaged')).toBe(true);

    // Step a couple of seconds so planNavalGroups broadcasts abstract contactShared to at most 1 escort.
    for (let i = 0; i < 10; i++) sim.step(0.2);

    const gAfterAlert = sim.snapshot.groups![0]!;
    expect(gAfterAlert.events.some((e) => e.kind === 'contactShared')).toBe(true);

    const escorts = sim.snapshot.ships.filter((s) => s.shipClass === 'gClassDestroyer');
    const alertedEscorts = escorts.filter(
      (e) => e.ai?.state === 'INVESTIGATING' || e.ai?.state === 'SEARCHING',
    );
    expect(alertedEscorts).toHaveLength(1);

    // Non-omniscient check: the shared datum is near the damaged merchant, NEVER the real submarine.
    const datum = alertedEscorts[0]!.ai!.knowledge.datumPositionM!;
    expect(datum).toBeTruthy();
    expect(Math.hypot(datum.x - subPos.x, datum.z - subPos.z)).toBeGreaterThan(3000);
    expect(
      Math.hypot(datum.x - damagedMerchant.positionM.x, datum.z - damagedMerchant.positionM.z),
    ).toBeLessThan(650);

    // Undamaged vessels remain intact while damage persists on the struck merchant.
    const otherMerchant = sim.snapshot.ships.find((s) => s.id === 'merchant-2')!;
    expect(otherMerchant.damageState).toBe('intact');
    expect(otherMerchant.hitCount).toBe(0);

    // Step past alertDurationS + escort dwell -> convoy returns to cruising, damaged merchant still damaged,
    // and sustainable convoy speed is reduced for the crippled freighter.
    for (let i = 0; i < 80 * 5; i++) sim.step(0.2);
    const afterRecovery = sim.snapshot.groups![0]!;
    expect(afterRecovery.status).toBe('cruising');
    expect(afterRecovery.events.some((e) => e.kind === 'alertCleared')).toBe(true);
    expect(afterRecovery.speedMps).toBeLessThan(baselineSpeed);
    expect(sim.snapshot.ships.find((s) => s.id === 'merchant-1')?.damageState).toBe('damaged');
  });

  it('removes destroyed vessels cleanly after wreck retention, preserves sinking tallies, and dissolves empty groups', () => {
    const { group, ships } = spawnNavalGroup({
      id: 'convoy-loss',
      name: 'Small Convoy',
      originM: { x: 0, z: 0 },
      headingDeg: 0,
      cruiseSpeedMps: 4.0,
      route: [{ x: 0, z: 2000 }],
      loop: false,
      members: [
        {
          id: 'm-1',
          name: 'SS Northwood',
          shipClass: 'merchantCargo',
          role: 'merchant',
          slot: { rightM: 0, forwardM: 0 },
          tonnageGrt: 5500,
          founderS: 6,
        },
        {
          id: 'dd-1',
          name: 'HMS Griffin (H31)',
          shipClass: 'gClassDestroyer',
          role: 'escort',
          slot: { rightM: 220, forwardM: 120 },
          tonnageGrt: 1850,
          founderS: 6,
        },
      ],
    });

    const sim = new Simulation(farQuietSubmarine(), DEFAULT_SUBMARINE_CONFIG, ships, {
      groups: [group],
      perception: { enabled: false },
      bathymetry: { preset: 'shallow', worldSeed: 1, overrideDepthM: 55, reliefScale: 0 },
      wreckRetentionS: 10,
    });

    // Mortally damage merchant m-1 (2 hits -> heavilyDamaged, founderS = 6s).
    sim.step(0.2, [
      { type: 'debugDamageVessel', shipId: 'm-1', localX: 5, localZ: 0 },
      { type: 'debugDamageVessel', shipId: 'm-1', localX: -5, localZ: 2 },
    ]);
    expect(sim.snapshot.ships.find((s) => s.id === 'm-1')?.damageState).toBe('heavilyDamaged');

    // Step until m-1 physically submerges ('sunk') and leaves active group membership immediately.
    for (
      let i = 0;
      i < 400 && sim.snapshot.ships.find((s) => s.id === 'm-1')?.damageState !== 'sunk';
      i++
    ) {
      sim.step(0.2);
    }
    const sunkM1 = sim.snapshot.ships.find((s) => s.id === 'm-1');
    expect(sunkM1?.damageState).toBe('sunk');
    expect(sunkM1?.groupId).toBeUndefined();
    expect(sim.snapshot.groups![0]?.members.map((m) => m.shipId)).toEqual(['dd-1']);
    expect(sim.snapshot.groups![0]?.events.some((e) => e.kind === 'memberLost')).toBe(true);

    // Step until m-1 settles on the seabed and passes wreckRetentionS = 10s, retiring into wrecks.
    for (let i = 0; i < 600 && sim.snapshot.ships.some((s) => s.id === 'm-1'); i++) {
      sim.step(0.2);
    }
    expect(sim.snapshot.ships.find((s) => s.id === 'm-1')).toBeUndefined();
    expect(sim.snapshot.wrecks).toHaveLength(1);
    expect(sim.snapshot.wrecks![0]?.id).toBe('m-1');

    // Sinking tally still counts the removed vessel accurately.
    const tally1 = tallySinkings(sim.snapshot.ships, sim.snapshot.wrecks);
    expect(tally1.sunk).toBe(1);
    expect(tally1.tonnageGrt).toBe(5500);
    expect(tally1.hits).toBe(2);

    // Destroy the remaining escort dd-1 -> group transitions to 'dissolved' and logs groupDissolved.
    sim.step(0.2, [{ type: 'debugSetVessel', shipId: 'dd-1', aiState: 'DESTROYED' }]);
    expect(sim.snapshot.groups![0]?.status).toBe('dissolved');
    expect(sim.snapshot.groups![0]?.members).toHaveLength(0);
    expect(sim.snapshot.groups![0]?.events.some((e) => e.kind === 'groupDissolved')).toBe(true);

    // After wreckRetentionS, dd-1 is also removed from active ships and tally holds both vessels.
    for (let i = 0; i < 55; i++) sim.step(0.2);
    expect(sim.snapshot.ships).toHaveLength(0);
    expect(sim.snapshot.wrecks).toHaveLength(2);
    const tally2 = tallySinkings(sim.snapshot.ships, sim.snapshot.wrecks);
    expect(tally2.sunk).toBe(2);
    expect(tally2.tonnageGrt).toBe(5500 + 1850);
  });

  it('respects pause freezing, determinism, and tick-size stability across 30 Hz and 60 Hz', () => {
    const makeSim = () => {
      const scenario = createConvoySandboxScenario({ perceptionEnabled: false });
      return new Simulation(farQuietSubmarine(), DEFAULT_SUBMARINE_CONFIG, scenario.initialShips, {
        groups: scenario.initialGroups,
        perception: { enabled: false },
        wreckRetentionS: 10,
      });
    };

    const simA = makeSim();
    const simB = makeSim();
    const sim60 = makeSim();

    // Pause freezes group anchor, ships, and clock.
    simA.step(1 / 30, [{ type: 'pause', paused: true }]);
    const frozenRef = simA.snapshot.groups![0]!.referenceM;
    for (let i = 0; i < 30; i++) simA.step(1 / 30);
    expect(simA.snapshot.timeS).toBe(0);
    expect(simA.snapshot.groups![0]!.referenceM).toEqual(frozenRef);
    simA.step(1 / 30, [{ type: 'pause', paused: false }]);

    // Run 30 seconds on simA (after unpausing), simB (30 Hz), and sim60 (60 Hz).
    for (let i = 0; i < 30 * 30 - 1; i++) simA.step(1 / 30);
    for (let i = 0; i < 30 * 30; i++) simB.step(1 / 30);
    for (let i = 0; i < 30 * 60; i++) sim60.step(1 / 60);

    // Determinism: simA and simB have identical positions and group state.
    expect(simA.snapshot.groups![0]!.referenceM.x).toBeCloseTo(
      simB.snapshot.groups![0]!.referenceM.x,
      6,
    );
    expect(simA.snapshot.groups![0]!.referenceM.z).toBeCloseTo(
      simB.snapshot.groups![0]!.referenceM.z,
      6,
    );

    // Tick-size stability: 30 Hz vs 60 Hz stays tightly aligned.
    expect(simB.snapshot.groups![0]!.referenceM.z).toBeCloseTo(
      sim60.snapshot.groups![0]!.referenceM.z,
      0,
    );
    for (let i = 0; i < simB.snapshot.ships.length; i++) {
      const sb = simB.snapshot.ships[i]!;
      const s60 = sim60.snapshot.ships[i]!;
      expect(
        Math.hypot(sb.positionM.x - s60.positionM.x, sb.positionM.z - s60.positionM.z),
      ).toBeLessThan(4);
    }
  });

  it('steps a 5-vessel convoy with perception efficiently over 900 ticks', () => {
    const scenario = createConvoySandboxScenario({ perceptionEnabled: true });
    const sim = new Simulation(
      scenario.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      scenario.initialShips,
      {
        groups: scenario.initialGroups,
        perception: scenario.perception,
      },
    );

    const startMs = performance.now();
    for (let i = 0; i < 900; i++) {
      sim.step(1 / 30);
    }
    const elapsedMs = performance.now() - startMs;

    expect(elapsedMs).toBeLessThan(1500);
    expect(sim.snapshot.ships).toHaveLength(5);
    for (const s of sim.snapshot.ships) {
      expect(Number.isFinite(s.positionM.x)).toBe(true);
      expect(Number.isFinite(s.positionM.z)).toBe(true);
      expect(Number.isFinite(s.headingDeg)).toBe(true);
    }
  });
});
