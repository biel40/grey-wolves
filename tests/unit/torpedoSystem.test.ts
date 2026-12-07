import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../src/i18n/index.ts';
import {
  DEFAULT_SUBMARINE_CONFIG as CFG,
  DEFAULT_TORPEDO_ARMAMENT_CONFIG,
  type SubmarineConfig,
} from '../../src/simulation/config.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { totalRemainingBowTorpedoes } from '../../src/simulation/torpedoSystem.ts';
import type { SubmarineState } from '../../src/simulation/types.ts';
import { ReportGenerator, type Report } from '../../src/ui/reports.ts';

const DT = 1 / 30;

afterEach(() => {
  setLocale('en');
});

function openSub(overrides: Partial<SubmarineState> = {}): SubmarineState {
  return {
    positionM: { x: 0, z: 0 },
    headingDeg: 90,
    speedMps: 0,
    depthM: CFG.dive.surfacedDraughtM,
    targetHeadingDeg: 90,
    targetSpeedMps: 0,
    targetDepthM: 0,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'OPEN',
    torpedoDoorProgress: 1,
    torpedoesRemaining: CFG.initialTorpedoes,
    sternTorpedoesRemaining: CFG.initialSternTorpedoes,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(CFG.dive.surfacedDraughtM, CFG.dive),
    ...overrides,
  };
}

function stepSeconds(sim: Simulation, seconds: number): void {
  const ticks = Math.round(seconds / DT);
  for (let i = 0; i < ticks; i++) sim.step(DT);
}

describe('Type VII-C torpedo tube armament, finite inventory & sequential reload', () => {
  it('initializes four READY bow tubes, 8 reserve torpedoes and 12 total available', () => {
    const sim = new Simulation(openSub(), CFG);
    const arm = sim.snapshot.submarine.torpedoSystem!;

    expect(DEFAULT_TORPEDO_ARMAMENT_CONFIG.bowTubeCount).toBe(4);
    expect(DEFAULT_TORPEDO_ARMAMENT_CONFIG.initialLoadedBow).toBe(4);
    expect(DEFAULT_TORPEDO_ARMAMENT_CONFIG.initialBowReserve).toBe(8);
    expect(DEFAULT_TORPEDO_ARMAMENT_CONFIG.minLaunchIntervalS).toBe(2);
    expect(DEFAULT_TORPEDO_ARMAMENT_CONFIG.reloadDurationS).toBe(35);
    expect(DEFAULT_TORPEDO_ARMAMENT_CONFIG.maxConcurrentReloads).toBe(1);
    expect(DEFAULT_TORPEDO_ARMAMENT_CONFIG.maxOperationalDepthM).toBe(20);

    expect(arm.bowTubes.map((t) => ({ id: t.id, state: t.state }))).toEqual([
      { id: 1, state: 'READY' },
      { id: 2, state: 'READY' },
      { id: 3, state: 'READY' },
      { id: 4, state: 'READY' },
    ]);
    expect(arm.loadedCount).toBe(4);
    expect(arm.reserveAmmo).toBe(8);
    expect(arm.reloadingCount).toBe(0);
    expect(arm.launchedCount).toBe(0);
    expect(arm.initialTotal).toBe(12);
    expect(sim.snapshot.submarine.torpedoesRemaining).toBe(12);
  });

  it('fires four consecutive torpedoes respecting the 2 s global interval and blocks the 5th until reload finishes', () => {
    const sim = new Simulation(openSub(), CFG);

    // Fire Tubes I, II, III, IV consecutively with 2.0 s spacing.
    const launchedTubes: number[] = [];
    for (let shot = 0; shot < 4; shot++) {
      sim.step(DT, [{ type: 'launchTorpedo' }]);
      launchedTubes.push(sim.snapshot.torpedoes.at(-1)!.tubeIndex!);
      // Immediate spam during cooldown must not fire another torpedo.
      sim.step(DT, [{ type: 'launchTorpedo' }, { type: 'launchTorpedo' }]);
      expect(sim.snapshot.submarine.torpedoSystem!.launchedCount).toBe(shot + 1);
      // Advance just past the 2.0 s global interval (exact 2.0 s total elapsed).
      stepSeconds(sim, 2.0);
    }

    expect(launchedTubes).toEqual([1, 2, 3, 4]);
    const afterSalvo = sim.snapshot.submarine.torpedoSystem!;
    expect(afterSalvo.launchedCount).toBe(4);
    expect(afterSalvo.loadedCount).toBe(0);
    // Tube I already began reloading (consuming 1 from reserve: 8 -> 7); Tubes II-IV wait EMPTY.
    expect(afterSalvo.bowTubes[0]!.state).toBe('RELOADING');
    expect(afterSalvo.bowTubes[1]!.state).toBe('EMPTY');
    expect(afterSalvo.bowTubes[2]!.state).toBe('EMPTY');
    expect(afterSalvo.bowTubes[3]!.state).toBe('EMPTY');
    expect(afterSalvo.reloadingCount).toBe(1);
    expect(afterSalvo.reserveAmmo).toBe(7);
    expect(afterSalvo.reloadQueue).toEqual([2, 3, 4]);

    // 5th launch attempt is strictly blocked while no tube is READY.
    const countBefore5th = sim.snapshot.torpedoes.length;
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    expect(sim.snapshot.torpedoes.length).toBe(countBefore5th);
    expect(sim.snapshot.submarine.torpedoSystem!.launchedCount).toBe(4);
    expect(sim.snapshot.torpedoEvents?.some((ev) => ev.kind === 'noTubeReady')).toBe(true);
  });

  it('reloads strictly one tube at a time in exactly 35 s of simulation time while other READY tubes can still fire', () => {
    const sim = new Simulation(openSub(), CFG);

    // Fire Tube I.
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    expect(sim.snapshot.submarine.torpedoSystem!.bowTubes[0]!.state).toBe('FIRING');
    expect(sim.snapshot.submarine.torpedoSystem!.reserveAmmo).toBe(8);

    // Advance past FIRING duration (~1.0 s): Tube I starts RELOADING and deducts 1 from reserve.
    stepSeconds(sim, 1.0);
    const reloadStartArm = sim.snapshot.submarine.torpedoSystem!;
    expect(reloadStartArm.bowTubes[0]!.state).toBe('RELOADING');
    expect(reloadStartArm.reserveAmmo).toBe(7);
    expect(reloadStartArm.reloadingCount).toBe(1);
    expect(reloadStartArm.loadedCount).toBe(3);

    // Wait remaining cooldown (~1.1 s) and fire Tube II while Tube I is actively reloading.
    stepSeconds(sim, 1.1);
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    const midReload = sim.snapshot.submarine.torpedoSystem!;
    expect(midReload.bowTubes[0]!.state).toBe('RELOADING');
    expect(midReload.bowTubes[1]!.state).toBe('FIRING');
    expect(midReload.launchedCount).toBe(2);

    // Advance 1.0 s so Tube II finishes FIRING -> stays EMPTY in queue (only 1 concurrent reload).
    stepSeconds(sim, 1.0);
    const queued = sim.snapshot.submarine.torpedoSystem!;
    expect(queued.bowTubes[0]!.state).toBe('RELOADING');
    expect(queued.bowTubes[1]!.state).toBe('EMPTY');
    expect(queued.reloadingCount).toBe(1);
    expect(queued.reserveAmmo).toBe(7); // not deducted until Tube II's reload actually begins

    // Pause simulation for 20 s of step calls: reload timer must freeze completely.
    const remBeforePause = queued.bowTubes[0]!.reloadRemainingS;
    sim.step(DT, [{ type: 'pause', paused: true }]);
    stepSeconds(sim, 20);
    expect(sim.snapshot.submarine.torpedoSystem!.bowTubes[0]!.reloadRemainingS).toBe(
      remBeforePause,
    );
    sim.step(DT, [{ type: 'pause', paused: false }]);

    // Advance just short of the 35 s reload completion: still RELOADING.
    stepSeconds(sim, remBeforePause - 0.5);
    expect(sim.snapshot.submarine.torpedoSystem!.bowTubes[0]!.state).toBe('RELOADING');

    // Cross the 35 s mark: Tube I becomes READY and Tube II immediately starts RELOADING (reserve 7 -> 6).
    stepSeconds(sim, 0.6);
    const afterFirstReload = sim.snapshot.submarine.torpedoSystem!;
    expect(afterFirstReload.bowTubes[0]!.state).toBe('READY');
    expect(afterFirstReload.bowTubes[1]!.state).toBe('RELOADING');
    expect(afterFirstReload.bowTubes[1]!.reloadRemainingS).toBeGreaterThan(34);
    expect(afterFirstReload.bowTubes[1]!.reloadRemainingS).toBeLessThanOrEqual(35);
    expect(afterFirstReload.reserveAmmo).toBe(6);
    expect(
      sim.snapshot.torpedoEvents?.some((ev) => ev.kind === 'reloadCompleted' && ev.tubeId === 1),
    ).toBe(true);
    expect(
      sim.snapshot.torpedoEvents?.some((ev) => ev.kind === 'reloadStarted' && ev.tubeId === 2),
    ).toBe(true);
  });

  it('enforces the hard 12-torpedo patrol cap with exact ammo conservation, zero duplication and permanent exhaustion', () => {
    const sim = new Simulation(openSub(), CFG);
    let totalFired = 0;

    // Fire every torpedo as tubes become READY across the entire patrol.
    for (let attempt = 0; attempt < 20; attempt++) {
      // Wait up to 40 s for any ready tube + cooldown clearance.
      for (let tick = 0; tick < 40 * 30; tick++) {
        const arm = sim.snapshot.submarine.torpedoSystem!;
        // Verify strict ammo conservation invariant on every tick.
        const inTubes = arm.bowTubes.reduce(
          (acc, t) => acc + (t.hasTorpedo || t.reloadRemainingS > 0 ? 1 : 0),
          0,
        );
        expect(inTubes + arm.reserveAmmo + arm.launchedCount).toBe(12);
        expect(arm.reserveAmmo).toBeGreaterThanOrEqual(0);
        expect(totalRemainingBowTorpedoes(arm)).toBe(12 - arm.launchedCount);

        if (arm.loadedCount > 0 && arm.launchCooldownS <= 0) break;
        sim.step(DT);
      }

      const before = sim.snapshot.submarine.torpedoSystem!.launchedCount;
      // Hammer fire command 3 times in the same tick to test anti-race protection.
      sim.step(DT, [
        { type: 'launchTorpedo' },
        { type: 'launchTorpedo' },
        { type: 'launchTorpedo' },
      ]);
      const after = sim.snapshot.submarine.torpedoSystem!.launchedCount;
      expect(after - before).toBeLessThanOrEqual(1);
      if (after > before) totalFired++;
    }

    expect(totalFired).toBe(12);
    const exhausted = sim.snapshot.submarine.torpedoSystem!;
    expect(exhausted.launchedCount).toBe(12);
    expect(exhausted.reserveAmmo).toBe(0);
    expect(exhausted.loadedCount).toBe(0);
    expect(exhausted.reloadingCount).toBe(0);
    expect(sim.snapshot.submarine.torpedoesRemaining).toBe(0);
    expect(exhausted.bowTubes.every((t) => t.state === 'EMPTY')).toBe(true);

    // Waiting 60 s never regenerates ammo.
    stepSeconds(sim, 60);
    expect(sim.snapshot.submarine.torpedoSystem!.reserveAmmo).toBe(0);
    expect(sim.snapshot.submarine.torpedoSystem!.loadedCount).toBe(0);

    // Attempting a 13th shot emits ammoDepleted and never produces negative ammo.
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    expect(sim.snapshot.submarine.torpedoSystem!.launchedCount).toBe(12);
    expect(sim.snapshot.submarine.torpedoSystem!.reserveAmmo).toBe(0);
    expect(sim.snapshot.torpedoEvents?.some((ev) => ev.kind === 'ammoDepleted')).toBe(true);
  });

  it('blocks launches at >= 20 m depth with depthBlocked event and never consumes ordnance', () => {
    const deepSub = openSub({
      depthM: 20,
      targetDepthM: 20,
      dive: createDiveDynamics(20, CFG.dive),
    });
    const sim = new Simulation(deepSub, CFG);
    sim.step(DT, [{ type: 'launchTorpedo' }]);

    expect(sim.snapshot.torpedoes.length).toBe(0);
    expect(sim.snapshot.submarine.torpedoSystem!.loadedCount).toBe(4);
    expect(sim.snapshot.submarine.torpedoSystem!.reserveAmmo).toBe(8);
    expect(sim.snapshot.submarine.torpedoSystem!.launchedCount).toBe(0);
    expect(sim.snapshot.torpedoEvents?.some((ev) => ev.kind === 'depthBlocked')).toBe(true);
  });

  it('marks tubes DISABLED when torpedoTubes subsystem is inoperative and preserves ordnance across repair', () => {
    const sim = new Simulation(openSub(), CFG);
    // Fire Tube I and let it enter RELOADING (reserve 8 -> 7).
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    stepSeconds(sim, 1.2);
    const beforeDmg = sim.snapshot.submarine.torpedoSystem!;
    expect(beforeDmg.bowTubes[0]!.state).toBe('RELOADING');
    const remBeforeDmg = beforeDmg.bowTubes[0]!.reloadRemainingS;

    // Destroy torpedoTubes subsystem.
    sim.step(DT, [
      { type: 'debugSubmarineDamage', action: 'subsystem', subsystem: 'torpedoTubes', delta: 0.95 },
    ]);
    const disabledArm = sim.snapshot.submarine.torpedoSystem!;
    expect(disabledArm.bowTubes.every((t) => t.state === 'DISABLED')).toBe(true);
    expect(disabledArm.loadedCount).toBe(0);

    // Launch attempts are blocked and reload pauses without losing torpedoes.
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    expect(sim.snapshot.torpedoEvents?.some((ev) => ev.kind === 'tubesDisabled')).toBe(true);
    stepSeconds(sim, 10);
    expect(sim.snapshot.submarine.torpedoSystem!.bowTubes[0]!.reloadRemainingS).toBeCloseTo(
      remBeforeDmg,
      3,
    );

    // Repair restores Tube I to RELOADING and Tubes II-IV to READY with exact ammo conservation.
    sim.step(DT, [{ type: 'debugSubmarineDamage', action: 'repairAll' }]);
    const repaired = sim.snapshot.submarine.torpedoSystem!;
    expect(repaired.bowTubes[0]!.state).toBe('RELOADING');
    expect(repaired.bowTubes[1]!.state).toBe('READY');
    expect(repaired.bowTubes[2]!.state).toBe('READY');
    expect(repaired.bowTubes[3]!.state).toBe('READY');
    expect(repaired.reserveAmmo).toBe(7);
    expect(repaired.launchedCount).toBe(1);
    expect(totalRemainingBowTorpedoes(repaired)).toBe(11);
  });

  it('respects custom centralized TorpedoArmamentConfig timings and emits localized crew reports', () => {
    const customCfg: SubmarineConfig = {
      ...CFG,
      torpedoArmament: {
        ...DEFAULT_TORPEDO_ARMAMENT_CONFIG,
        initialLoadedBow: 4,
        initialBowReserve: 1,
        minLaunchIntervalS: 1.5,
        firingDurationS: 0.5,
        reloadDurationS: 10,
      },
      initialTorpedoes: 5,
    };
    const sim = new Simulation(openSub({ torpedoesRemaining: 5 }), customCfg);
    const reports: Report[] = [];
    const gen = new ReportGenerator(customCfg);
    gen.observe(sim.snapshot, (r) => reports.push(r));

    const observeStep = (cmds: Parameters<Simulation['step']>[1] = []): void => {
      sim.step(DT, cmds);
      gen.observe(sim.snapshot, (r) => reports.push(r));
    };

    // Fire Tube I.
    observeStep([{ type: 'launchTorpedo' }]);
    expect(reports.some((r) => r.message.includes('Tube I fired!'))).toBe(true);

    // Finish FIRING -> reload starts on Tube I (consumes the 1 reserve torpedo).
    for (let i = 0; i < 20; i++) observeStep();
    expect(reports.some((r) => r.message.includes('Reloading tube I (reserve: 0).'))).toBe(true);
    expect(sim.snapshot.submarine.torpedoSystem!.bowTubes[0]!.state).toBe('RELOADING');
    expect(sim.snapshot.submarine.torpedoSystem!.reserveAmmo).toBe(0);

    // Finish 10 s reload -> Tube I ready again.
    for (let i = 0; i < 10 * 30; i++) observeStep();
    expect(sim.snapshot.submarine.torpedoSystem!.bowTubes[0]!.state).toBe('READY');
    expect(reports.some((r) => r.message.includes('Tube I reloaded and ready.'))).toBe(true);
  });
});
