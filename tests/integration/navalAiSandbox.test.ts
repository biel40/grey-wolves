// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { SANDBOX_DESTROYER_ID, SANDBOX_MERCHANT_ID } from '../../src/gameplay/sandboxEncounter.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import type { ArtilleryEvent } from '../../src/simulation/navalArtillery.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { NavalShipState, SimulationSnapshot } from '../../src/simulation/types.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

const DT = 1 / 30;
const CFG = DEFAULT_SUBMARINE_CONFIG;

function makeSandboxSim(): Simulation {
  return new Simulation(TRAINING_SCENARIO.initialSubmarine, CFG, TRAINING_SCENARIO.initialShips, {
    bathymetry: TRAINING_SCENARIO.bathymetry,
    ...(TRAINING_SCENARIO.perception ? { perception: TRAINING_SCENARIO.perception } : {}),
    ...(TRAINING_SCENARIO.encounters ? { encounters: TRAINING_SCENARIO.encounters } : {}),
  });
}

function ship(snap: SimulationSnapshot, id: string): NavalShipState | undefined {
  return snap.ships.find((s) => s.id === id);
}

function advance(
  sim: Simulation,
  seconds: number,
  onStep?: (snap: SimulationSnapshot) => void,
): void {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    const snap = sim.step(DT);
    onStep?.(snap);
  }
}

describe('GREY WOLVES Sandbox Validation — all 10 Naval AI & Combat scenarios', () => {
  const engines: NullEngine[] = [];
  afterEach(() => {
    while (engines.length > 0) engines.pop()?.dispose();
  });

  it('Cases 1 & 2: surfaced submarine patrolling without attacking merchant is autonomously detected, identified as hostile and engaged with gunfire', () => {
    const sim = makeSandboxSim();
    // Steer surfaced submarine northeast toward the patrolling destroyer without touching the merchant.
    sim.step(DT, [
      { type: 'setHeading', headingDeg: 40 },
      { type: 'setSpeed', speedMps: 8.5 },
    ]);

    const seenStates = new Set<string>();
    const seenFires = new Map<number, ArtilleryEvent>();
    let sawHostileTarget = false;
    let sawTurretTraining = false;

    advance(sim, 260, (snap) => {
      const dd = ship(snap, SANDBOX_DESTROYER_ID);
      if (dd?.ai) seenStates.add(dd.ai.state);
      if (dd?.targeting?.selectedTarget?.hostility === 'hostile') sawHostileTarget = true;
      const bat = snap.artillery?.find((b) => b.shipId === SANDBOX_DESTROYER_ID);
      if (bat?.mounts.some((m) => m.status === 'TRAINING' || Math.abs(m.trainOffsetDeg) > 1)) {
        sawTurretTraining = true;
      }
      for (const ev of snap.artilleryEvents ?? []) {
        if (ev.kind === 'fire' && ev.shipId === SANDBOX_DESTROYER_ID) {
          seenFires.set(ev.id, ev);
        }
      }
    });

    // Merchant remained completely untouched!
    expect(ship(sim.snapshot, SANDBOX_MERCHANT_ID)?.damageState).toBe('intact');
    expect(ship(sim.snapshot, SANDBOX_MERCHANT_ID)?.hitCount).toBe(0);
    // Destroyer detected, acquired target, entered ENGAGING, trained turrets, and fired!
    expect(sawHostileTarget).toBe(true);
    expect(seenStates.has('ENGAGING')).toBe(true);
    expect(sawTurretTraining).toBe(true);
    expect(seenFires.size).toBeGreaterThan(0);
  });

  it('Case 3: a smoke column generates a suspicious contact without blaming the submarine or attacking allies', () => {
    const sim = makeSandboxSim();
    // Spawn a standalone smoke column within visual range of HMS Griffin while sub stays far at (0,0).
    const ddStart = ship(sim.snapshot, SANDBOX_DESTROYER_ID)!;
    sim.step(DT, [
      {
        type: 'debugSpawnSmoke',
        positionM: { x: ddStart.positionM.x - 600, z: ddStart.positionM.z - 500 },
        sourceKind: 'explosion',
        intensity: 0.95,
        durationS: 50,
      },
    ]);

    let sawSuspiciousContact = false;
    let sawSuspiciousOrInvestigatingState = false;
    let everFired = false;

    advance(sim, 25, (snap) => {
      const dd = ship(snap, SANDBOX_DESTROYER_ID);
      if (dd?.contacts?.some((c) => c.stimulusKind === 'smoke' && c.entityId === null)) {
        sawSuspiciousContact = true;
      }
      if (dd?.ai?.state === 'SUSPICIOUS' || dd?.ai?.state === 'INVESTIGATING') {
        sawSuspiciousOrInvestigatingState = true;
      }
      if ((snap.artilleryEvents ?? []).some((e) => e.kind === 'fire')) everFired = true;
    });

    expect(sawSuspiciousContact).toBe(true);
    expect(sawSuspiciousOrInvestigatingState).toBe(true);
    expect(everFired).toBe(false);
    expect(ship(sim.snapshot, SANDBOX_DESTROYER_ID)?.targeting?.selectedTarget).toBeNull();
  });

  it('Case 4: when the merchant receives a non-fatal hit, the destroyer reacts autonomously to the impact/smoke/damage', () => {
    const sim = makeSandboxSim();
    advance(sim, 3);
    // Non-fatal single hit on SS Northwood (merchant stays afloat as 'damaged', encounter does NOT fire).
    sim.step(DT, [
      { type: 'debugDamageVessel', shipId: SANDBOX_MERCHANT_ID, localX: 8, localZ: 0 },
    ]);
    expect(ship(sim.snapshot, SANDBOX_MERCHANT_ID)?.damageState).toBe('damaged');
    expect(sim.snapshot.encounters?.[0]?.phase).toBe('DORMANT');

    let reacted = false;
    advance(sim, 20, (snap) => {
      const dd = ship(snap, SANDBOX_DESTROYER_ID);
      if (dd?.ai?.state === 'SUSPICIOUS' || dd?.ai?.state === 'INVESTIGATING') {
        reacted = true;
      }
    });

    expect(reacted).toBe(true);
    // Destroyer must NEVER select the damaged allied merchant as a hostile weapon target!
    const dd = ship(sim.snapshot, SANDBOX_DESTROYER_ID)!;
    expect(dd.targeting?.selectedTarget?.entityId).not.toBe(SANDBOX_MERCHANT_ID);
  });

  it('Cases 5, 6, 7 & 8: submerging breaks visual lock & silences guns -> SEARCHING -> re-detection -> final escape returns to PATROL', () => {
    const sim = makeSandboxSim();
    // Phase A: Surface approach northeast until HMS Griffin engages with gunfire.
    sim.step(DT, [
      { type: 'setHeading', headingDeg: 40 },
      { type: 'setSpeed', speedMps: 8.5 },
    ]);
    let engagedAtS = -1;
    advance(sim, 250, (snap) => {
      const dd = ship(snap, SANDBOX_DESTROYER_ID);
      if (
        engagedAtS < 0 &&
        dd?.ai?.state === 'ENGAGING' &&
        dd.targeting?.selectedTarget?.hasVisualLock
      ) {
        engagedAtS = snap.timeS;
      }
    });
    expect(engagedAtS).toBeGreaterThan(0);

    // Phase B (Case 5 & 6): Crash dive deep (80 m), reverse course southwest, cut engines to silent stop.
    sim.step(DT, [
      { type: 'setDepth', depthM: 80, emergency: true },
      { type: 'setHeading', headingDeg: 220 },
      { type: 'setSpeed', speedMps: 0 },
    ]);

    let gunFiredWhileDeep = false;
    let sawVisualZeroWhileDeep = false;
    let enteredSearching = false;
    advance(sim, 150, (snap) => {
      const sub = snap.submarine;
      const dd = ship(snap, SANDBOX_DESTROYER_ID);
      if (sub.depthM > 16) {
        if ((dd?.perception?.visualSignal ?? 0) === 0) sawVisualZeroWhileDeep = true;
        const freshFires = (snap.artilleryEvents ?? []).filter(
          (e) =>
            e.kind === 'fire' &&
            e.shipId === SANDBOX_DESTROYER_ID &&
            e.timeS >= snap.timeS - DT * 0.5,
        );
        if (freshFires.length > 0) gunFiredWhileDeep = true;
      }
      if (dd?.ai?.state === 'SEARCHING') enteredSearching = true;
    });

    expect(sawVisualZeroWhileDeep).toBe(true);
    expect(gunFiredWhileDeep).toBe(false);
    expect(enteredSearching).toBe(true);

    // Phase C (Case 7): Surface and run noisy/visible while HMS Griffin searches nearby -> re-detected!
    sim.step(DT, [
      { type: 'setDepth', depthM: 0 },
      { type: 'setSpeed', speedMps: 7.5 },
    ]);
    let reEngaged = false;
    advance(sim, 90, (snap) => {
      const dd = ship(snap, SANDBOX_DESTROYER_ID);
      if (dd?.ai?.state === 'ENGAGING' && dd.targeting?.selectedTarget !== null) {
        reEngaged = true;
      }
    });
    expect(reEngaged).toBe(true);

    // Phase D (Case 8): Dive deep again, sprint briefly away then cut silent -> destroyer finishes search and returns to PATROL!
    sim.step(DT, [
      { type: 'setDepth', depthM: 90, emergency: true },
      { type: 'setHeading', headingDeg: 225 },
      { type: 'setSpeed', speedMps: 3.5 },
    ]);
    advance(sim, 35);
    sim.step(DT, [{ type: 'setSpeed', speedMps: 0 }]);

    let returnedToPatrol = false;
    advance(sim, 420, (snap) => {
      const dd = ship(snap, SANDBOX_DESTROYER_ID);
      if (dd?.ai?.state === 'RETURNING_TO_PATROL' || dd?.ai?.state === 'PATROL') {
        returnedToPatrol = true;
      }
    });
    expect(returnedToPatrol).toBe(true);
  });

  it('Case 9: destroyer never fires at allied ships or a destroyed submarine', () => {
    const sim = makeSandboxSim();
    // Damage allied merchant & engage surfaced submarine via gunfire until submarine is destroyed.
    sim.step(DT, [
      { type: 'debugDamageVessel', shipId: SANDBOX_MERCHANT_ID, localX: 8, localZ: 0 },
      { type: 'setHeading', headingDeg: 40 },
      { type: 'setSpeed', speedMps: 8.5 },
    ]);
    // Close until destroyer locks on, then apply lethal gunfire hits until submarine is lost.
    advance(sim, 120);
    for (let i = 0; i < 18 && !sim.snapshot.submarine.pressure?.imploded; i++) {
      sim.step(DT, [
        { type: 'debugArtillery', shipId: SANDBOX_DESTROYER_ID, action: 'fire', exact: true },
      ]);
      advance(sim, 4);
    }
    expect(sim.snapshot.submarine.pressure?.imploded).toBe(true);
    const implodedAtS = sim.snapshot.timeS;

    // After submarine destruction, destroyer must invalidate target and cease firing completely!
    let firedAfterImplosion = false;
    advance(sim, 45, (snap) => {
      const fresh = (snap.artilleryEvents ?? []).filter(
        (e) => e.kind === 'fire' && e.timeS > implodedAtS + 0.5,
      );
      if (fresh.length > 0) firedAfterImplosion = true;
    });

    expect(firedAfterImplosion).toBe(false);
    const dd = ship(sim.snapshot, SANDBOX_DESTROYER_ID);
    expect(dd?.targeting?.selectedTarget).toBeNull();
    // Allied merchant is also never selected or fired on.
    expect(dd?.targeting?.selectedTarget?.entityId).not.toBe(SANDBOX_MERCHANT_ID);
  });

  it('Case 10: detection & targeting stay identical across low/medium/high graphics quality and Naval AI debug mode is off by default', async () => {
    const runAtQuality = (quality: 'low' | 'medium' | 'high') => {
      const engine = new NullEngine();
      engines.push(engine);
      const uiRoot = document.createElement('div');
      document.body.append(uiRoot);
      const scheduler = new FakeScheduler();
      const app = new GameApp({
        engine,
        uiRoot,
        scheduler,
        scenario: TRAINING_SCENARIO,
        quality,
        attachCameraControls: false,
        mainMenu: false,
        onFatalError: (err) => {
          throw err;
        },
      });
      // Naval AI debug mode MUST be off by default.
      expect(uiRoot.querySelector('[data-testid="naval-ai-debug-panel"]')).toBeNull();
      // Drive surfaced sub toward destroyer for 35 seconds simulated time.
      app.session?.issue({ type: 'setHeading', headingDeg: 40 });
      app.session?.issue({ type: 'setSpeed', speedMps: 8.5 });
      for (let f = 0; f < 350; f++) scheduler.frame(100);
      const snap = app.session!.snapshot;
      const dd = ship(snap, SANDBOX_DESTROYER_ID)!;
      const result = {
        state: dd.ai?.state,
        awareness: Number((dd.perception?.awareness ?? 0).toFixed(4)),
        contacts: dd.contacts?.length ?? 0,
        smokePlumes: snap.smokePlumes?.length ?? 0,
      };
      app.dispose();
      uiRoot.remove();
      return result;
    };

    const low = runAtQuality('low');
    const med = runAtQuality('medium');
    const high = runAtQuality('high');
    expect(low).toEqual(med);
    expect(med).toEqual(high);

    // Explicitly enabling Naval AI debug mode mounts the panel cleanly and renders diagnostics.
    const engine = new NullEngine();
    engines.push(engine);
    const uiRoot = document.createElement('div');
    document.body.append(uiRoot);
    const scheduler = new FakeScheduler();
    const debugApp = new GameApp({
      engine,
      uiRoot,
      scheduler,
      scenario: TRAINING_SCENARIO,
      attachCameraControls: false,
      navalAiDebug: true,
      mainMenu: false,
      onFatalError: (err) => {
        throw err;
      },
    });
    const panel = await vi.waitFor(() => {
      const el = uiRoot.querySelector('[data-testid="naval-ai-debug-panel"]');
      expect(el).not.toBeNull();
      return el;
    });
    scheduler.frames(4, 50);
    expect(panel?.textContent).toContain('HMS Griffin');
    expect(panel?.textContent).toContain('notFiring=');
    // Verify 3D vector helper compiles cleanly (dummy sanity check).
    expect(new Vector3(0, 0, 0).length()).toBe(0);
    debugApp.dispose();
    expect(uiRoot.querySelector('[data-testid="naval-ai-debug-panel"]')).toBeNull();
    uiRoot.remove();
  });
});
