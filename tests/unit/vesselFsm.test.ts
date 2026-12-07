import { describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { createGClassDestroyer } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { NavalShipState } from '../../src/simulation/types.ts';
import type { VesselFsmLifecycleEvent } from '../../src/simulation/vesselEvents.ts';
import {
  DEFAULT_VESSEL_FSM_CONFIG,
  stepVesselFsm,
  createInitialFsmSnapshot,
  type VesselFsmConfig,
} from '../../src/simulation/vesselFsm.ts';

const DT = 1 / 30;

function makePatrolDestroyer(
  overrides?: Partial<Parameters<typeof createGClassDestroyer>[0]>,
): NavalShipState {
  return createGClassDestroyer({
    id: 'destroyer-1',
    positionM: { x: 300, z: 0 },
    headingDeg: 0,
    speedMps: 7.5,
    founderS: 20,
    waypoints: [
      { x: 300, z: 220, speedMps: 7.5 },
      { x: 520, z: 220, speedMps: 7.5 },
      { x: 520, z: -220, speedMps: 7.5 },
      { x: 300, z: -220, speedMps: 7.5 },
    ],
    loopPatrol: true,
    ...overrides,
  });
}

function advance(sim: Simulation, seconds: number, dt = DT): void {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) sim.step(dt);
}

describe('enemy naval FSM — non-omniscience & full tactical lifecycle', () => {
  it('never reacts to submarine proximity without an explicit gameplay intel event', () => {
    // Put the player submarine directly beside the destroyer on the surface at full speed.
    const closeSub = {
      ...TRAINING_SCENARIO.initialSubmarine,
      positionM: { x: 260, z: 10 },
      speedMps: 8,
      targetSpeedMps: 8,
    };
    const sim = new Simulation(closeSub, DEFAULT_SUBMARINE_CONFIG, [makePatrolDestroyer()]);
    advance(sim, 20);

    const dd = sim.snapshot.ships[0]!;
    expect(dd.ai?.state).toBe('PATROL');
    expect(dd.ai?.knowledge.confidence).toBe(0);
    expect(dd.ai?.knowledge.datumPositionM).toBeNull();
    expect(dd.ai?.transitionHistory).toHaveLength(0);
  });

  it('progresses deterministically PATROL -> ALERT -> ENCOUNTER -> SEARCH -> RETURN_TO_PATROL -> PATROL', () => {
    const lifecycleLog: VesselFsmLifecycleEvent[] = [];
    const sim = new Simulation(
      TRAINING_SCENARIO.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      [makePatrolDestroyer()],
      {
        vesselFsmCallbacks: {
          onExit: (ev) => lifecycleLog.push(ev),
          onEnter: (ev) => lifecycleLog.push(ev),
        },
      },
    );

    // Wait past PATROL min dwell (2 s), then inject tentative acoustic contact -> INVESTIGATING.
    advance(sim, 3);
    sim.step(DT, [
      {
        type: 'injectVesselEvent',
        shipId: 'destroyer-1',
        event: {
          kind: 'acousticContact',
          positionM: { x: 180, z: 120 },
          confidence: 0.55,
          source: 'synthetic',
        },
      },
    ]);
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('INVESTIGATING');
    expect(sim.snapshot.ships[0]?.ai?.knowledge.datumPositionM).toEqual({ x: 180, z: 120 });

    // Confirm contact with visual sighting -> ENGAGING.
    advance(sim, 2);
    sim.step(DT, [
      {
        type: 'injectVesselEvent',
        shipId: 'destroyer-1',
        event: {
          kind: 'visualSighting',
          positionM: { x: 200, z: 140 },
          confidence: 0.92,
          source: 'synthetic',
        },
      },
    ]);
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('ENGAGING');

    // Dwell past ENGAGING minDwellS (8 s), then lose contact -> SEARCHING with expanding box pattern.
    advance(sim, 9);
    sim.step(DT, [
      {
        type: 'injectVesselEvent',
        shipId: 'destroyer-1',
        event: { kind: 'contactLost', source: 'synthetic' },
      },
    ]);
    let dd = sim.snapshot.ships[0]!;
    expect(dd.ai?.state).toBe('SEARCHING');
    expect(dd.ai?.search?.waypoints.length).toBe(DEFAULT_VESSEL_FSM_CONFIG.searchMaxLegs);
    expect(dd.ai?.cooldowns.reEncounterS).toBeGreaterThan(0);

    // Advance until SEARCHING expires -> RETURNING_TO_PATROL -> reaches patrol leg -> PATROL.
    advance(sim, 50);
    dd = sim.snapshot.ships[0]!;
    expect(['RETURNING_TO_PATROL', 'PATROL']).toContain(dd.ai?.state);

    // Give enough time to navigate back to nearest patrol waypoint and resume PATROL.
    advance(sim, 60);
    dd = sim.snapshot.ships[0]!;
    expect(dd.ai?.state).toBe('PATROL');

    const states = dd.ai?.transitionHistory.map((t) => `${t.from}->${t.to}`);
    expect(states).toEqual([
      'PATROL->INVESTIGATING',
      'INVESTIGATING->ENGAGING',
      'ENGAGING->SEARCHING',
      'SEARCHING->RETURNING_TO_PATROL',
      'RETURNING_TO_PATROL->PATROL',
    ]);

    // Verify strict exit-before-enter lifecycle ordering on every transition.
    expect(lifecycleLog.length).toBe(10);
    for (let i = 0; i < lifecycleLog.length; i += 2) {
      expect(lifecycleLog[i]?.phase).toBe('exit');
      expect(lifecycleLog[i + 1]?.phase).toBe('enter');
      expect(lifecycleLog[i]?.otherState).toBe(lifecycleLog[i + 1]?.state);
    }
  });
});

describe('enemy naval FSM — dwell hysteresis, cooldowns & bounded history', () => {
  it('enforces minimum dwell times and cooldowns to prevent erratic oscillation', () => {
    const cfg: VesselFsmConfig = {
      ...DEFAULT_VESSEL_FSM_CONFIG,
      minDwellS: {
        ...DEFAULT_VESSEL_FSM_CONFIG.minDwellS,
        PATROL: 2,
        SUSPICIOUS: 4,
        INVESTIGATING: 6,
        ENGAGING: 8,
        SEARCHING: 10,
        RETURNING_TO_PATROL: 4,
      },
      reAlertCooldownS: 10,
      reEncounterCooldownS: 8,
      maxTransitionHistory: 4,
    };

    // 1. In ENGAGING, an immediate contactLost before minDwellS is suppressed.
    let snap = createInitialFsmSnapshot('ENGAGING');
    let out = stepVesselFsm({
      current: snap,
      positionM: { x: 0, z: 0 },
      damageState: 'intact',
      integrity: 1,
      disabledIntegrityThreshold: 0.35,
      hasPatrolRoute: true,
      patrolCompleted: false,
      searchCompleted: false,
      returnPointReached: false,
      timeS: 1,
      dtS: 1,
      events: [{ kind: 'contactLost' }],
      config: cfg,
    });
    expect(out.next.state).toBe('ENGAGING');
    expect(out.transitioned).toBe(false);

    // 2. After minDwellS (8 s), contactLost transitions to SEARCHING and starts reEncounterCooldownS.
    snap = { ...out.next, stateTimeS: 8 };
    out = stepVesselFsm({
      current: snap,
      positionM: { x: 0, z: 0 },
      damageState: 'intact',
      integrity: 1,
      disabledIntegrityThreshold: 0.35,
      hasPatrolRoute: true,
      patrolCompleted: false,
      searchCompleted: false,
      returnPointReached: false,
      timeS: 9,
      dtS: 1,
      events: [{ kind: 'contactLost' }],
      config: cfg,
    });
    expect(out.next.state).toBe('SEARCHING');
    expect(out.next.cooldowns.reEncounterS).toBe(cfg.reEncounterCooldownS);

    // 3. Immediate visual sighting while reEncounterCooldownS > 0 does not flap back to ENGAGING.
    out = stepVesselFsm({
      current: out.next,
      positionM: { x: 0, z: 0 },
      damageState: 'intact',
      integrity: 1,
      disabledIntegrityThreshold: 0.35,
      hasPatrolRoute: true,
      patrolCompleted: false,
      searchCompleted: false,
      returnPointReached: false,
      timeS: 10,
      dtS: 1,
      events: [{ kind: 'visualSighting', positionM: { x: 100, z: 100 }, confidence: 0.95 }],
      config: cfg,
    });
    expect(out.next.state).toBe('SEARCHING');

    // 4. Once reEncounterCooldownS expires, confirmed sighting cleanly re-enters ENGAGING.
    snap = { ...out.next, cooldowns: { ...out.next.cooldowns, reEncounterS: 0 } };
    out = stepVesselFsm({
      current: snap,
      positionM: { x: 0, z: 0 },
      damageState: 'intact',
      integrity: 1,
      disabledIntegrityThreshold: 0.35,
      hasPatrolRoute: true,
      patrolCompleted: false,
      searchCompleted: false,
      returnPointReached: false,
      timeS: 19,
      dtS: 1,
      events: [{ kind: 'visualSighting', positionM: { x: 100, z: 100 }, confidence: 0.95 }],
      config: cfg,
    });
    expect(out.next.state).toBe('ENGAGING');

    // 5. After standing down to RETURNING_TO_PATROL, reAlertCooldownS blocks tentative re-alerts.
    out = stepVesselFsm({
      current: out.next,
      positionM: { x: 0, z: 0 },
      damageState: 'intact',
      integrity: 1,
      disabledIntegrityThreshold: 0.35,
      hasPatrolRoute: true,
      patrolCompleted: false,
      searchCompleted: false,
      returnPointReached: false,
      timeS: 20,
      dtS: 1,
      events: [{ kind: 'allClear' }],
      config: cfg,
    });
    expect(out.next.state).toBe('RETURNING_TO_PATROL');
    expect(out.next.cooldowns.reAlertS).toBe(cfg.reAlertCooldownS);

    out = stepVesselFsm({
      current: { ...out.next, stateTimeS: 5 },
      positionM: { x: 0, z: 0 },
      damageState: 'intact',
      integrity: 1,
      disabledIntegrityThreshold: 0.35,
      hasPatrolRoute: true,
      patrolCompleted: false,
      searchCompleted: false,
      returnPointReached: false,
      timeS: 25,
      dtS: 1,
      events: [{ kind: 'acousticContact', bearingDeg: 90, confidence: 0.55 }],
      config: cfg,
    });
    expect(out.next.state).toBe('RETURNING_TO_PATROL');
    expect(out.next.transitionHistory.length).toBeLessThanOrEqual(cfg.maxTransitionHistory);
  });
});

describe('enemy naval FSM — interruptions, terminal lifecycle & simulation timing', () => {
  it('interrupts active ENCOUNTER/SEARCH immediately on disabling or fatal damage (bypassing dwell)', () => {
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [
      makePatrolDestroyer({ founderS: 15 }),
    ]);

    // Enter ENCOUNTER immediately via confirmed visual sighting.
    sim.step(DT, [
      {
        type: 'injectVesselEvent',
        shipId: 'destroyer-1',
        event: { kind: 'visualSighting', positionM: { x: 200, z: 50 }, confidence: 0.95 },
      },
    ]);
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('ENGAGING');

    // Immediately hit with a torpedo before ENGAGING minDwellS elapses -> interrupts straight to DISABLED.
    sim.step(DT, [{ type: 'debugDamageVessel', shipId: 'destroyer-1', localX: 5, localZ: 0 }]);
    let dd = sim.snapshot.ships[0]!;
    expect(dd.ai?.state).toBe('DISABLED');
    expect(dd.ai?.transitionHistory.at(-1)?.reason).toBe('damageDisabled');

    // Tactical events while DISABLED are ignored.
    sim.step(DT, [
      {
        type: 'injectVesselEvent',
        shipId: 'destroyer-1',
        event: { kind: 'visualSighting', positionM: { x: 200, z: 50 }, confidence: 1 },
      },
    ]);
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('DISABLED');

    // Second hit interrupts to SINKING. Full submersion marks it DESTROYED.
    sim.step(DT, [{ type: 'debugDamageVessel', shipId: 'destroyer-1', localX: -5, localZ: 0 }]);
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('SINKING');
    advance(sim, 16);
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('SINKING');
    for (let i = 0; i < 30 * 120 && !sim.snapshot.ships[0]?.hullMotion?.allSubmerged; i++) {
      sim.step(DT);
    }
    dd = sim.snapshot.ships[0]!;
    expect(dd.ai?.state).toBe('DESTROYED');
    expect(dd.damageState).toBe('sunk');
    expect(dd.ai?.transitionHistory.map((t) => t.to)).toEqual([
      'ENGAGING',
      'DISABLED',
      'SINKING',
      'DESTROYED',
    ]);

    // Tactical events while DESTROYED are permanently ignored.
    sim.step(DT, [
      {
        type: 'injectVesselEvent',
        shipId: 'destroyer-1',
        event: { kind: 'allClear' },
      },
    ]);
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('DESTROYED');
  });

  it('interrupts RETURNING_TO_PATROL back into ENGAGING on confirmed sighting', () => {
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [
      makePatrolDestroyer(),
    ]);
    sim.step(DT, [
      {
        type: 'injectVesselEvent',
        shipId: 'destroyer-1',
        event: { kind: 'visualSighting', positionM: { x: 100, z: 100 }, confidence: 0.9 },
      },
    ]);
    sim.step(DT, [
      {
        type: 'injectVesselEvent',
        shipId: 'destroyer-1',
        event: { kind: 'allClear' },
      },
    ]);
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('RETURNING_TO_PATROL');

    // Fresh confirmed sighting interrupts RETURNING_TO_PATROL back into ENGAGING.
    sim.step(DT, [
      {
        type: 'injectVesselEvent',
        shipId: 'destroyer-1',
        event: { kind: 'torpedoAlert', bearingDeg: 270, estimatedRangeM: 350, confidence: 0.9 },
      },
    ]);
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('ENGAGING');
    expect(sim.snapshot.ships[0]?.ai?.knowledge.datumPositionM).not.toBeNull();
  });

  it('freezes FSM timers & event ingestion while paused and stays deterministic across tick sizes', () => {
    const run = (dt: number) => {
      const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [
        makePatrolDestroyer(),
      ]);
      advance(sim, 3, dt);
      sim.step(dt, [
        {
          type: 'injectVesselEvent',
          shipId: 'destroyer-1',
          event: { kind: 'acousticContact', bearingDeg: 250, confidence: 0.55 },
        },
      ]);
      advance(sim, 5, dt);
      return sim;
    };

    const a = run(1 / 30);
    const b = run(1 / 60);
    expect(a.snapshot.ships[0]?.ai?.state).toBe('INVESTIGATING');
    expect(b.snapshot.ships[0]?.ai?.state).toBe('INVESTIGATING');
    expect(a.snapshot.ships[0]?.ai?.knowledge.confidence).toBeCloseTo(
      b.snapshot.ships[0]?.ai?.knowledge.confidence ?? 0,
      2,
    );

    // Pausing freezes stateTimeS, confidence decay and ignores injected events.
    a.step(DT, [{ type: 'pause', paused: true }]);
    const frozen = a.snapshot.ships[0]!.ai!;
    a.step(DT, [
      {
        type: 'injectVesselEvent',
        shipId: 'destroyer-1',
        event: { kind: 'visualSighting', positionM: { x: 0, z: 0 }, confidence: 1 },
      },
    ]);
    for (let i = 0; i < 60; i++) a.step(DT);
    const stillFrozen = a.snapshot.ships[0]!.ai!;
    expect(stillFrozen.state).toBe(frozen.state);
    expect(stillFrozen.stateTimeS).toBe(frozen.stateTimeS);
    expect(stillFrozen.knowledge.confidence).toBe(frozen.knowledge.confidence);
  });

  it('transitions ENGAGING -> REEVALUATING after an ASW attack run and returns to SEARCHING or ENGAGING', () => {
    const cfg = DEFAULT_VESSEL_FSM_CONFIG;
    const snap = createInitialFsmSnapshot('ENGAGING');
    const afterStick = stepVesselFsm({
      current: snap,
      positionM: { x: 0, z: 0 },
      damageState: 'intact',
      integrity: 1,
      disabledIntegrityThreshold: 0.35,
      hasPatrolRoute: true,
      patrolCompleted: false,
      searchCompleted: false,
      returnPointReached: false,
      timeS: 10,
      dtS: 1,
      events: [{ kind: 'attackRunCompleted' }],
      config: cfg,
    });
    expect(afterStick.next.state).toBe('REEVALUATING');
    expect(afterStick.transition?.reason).toBe('attackRunCompleted');

    // During reevaluation dwell, does not immediately re-engage even with fresh sonar.
    const duringDwell = stepVesselFsm({
      current: afterStick.next,
      positionM: { x: 50, z: 0 },
      damageState: 'intact',
      integrity: 1,
      disabledIntegrityThreshold: 0.35,
      hasPatrolRoute: true,
      patrolCompleted: false,
      searchCompleted: false,
      returnPointReached: false,
      hasValidHostileTarget: true,
      timeS: 12,
      dtS: 1,
      events: [],
      config: cfg,
    });
    expect(duringDwell.next.state).toBe('REEVALUATING');

    // After dwell + cooldown with confirmed target -> re-engages cleanly.
    const reengaged = stepVesselFsm({
      current: {
        ...afterStick.next,
        stateTimeS: 10,
        cooldowns: { ...afterStick.next.cooldowns, reEncounterS: 0 },
      },
      positionM: { x: 300, z: 0 },
      damageState: 'intact',
      integrity: 1,
      disabledIntegrityThreshold: 0.35,
      hasPatrolRoute: true,
      patrolCompleted: false,
      searchCompleted: false,
      returnPointReached: false,
      hasValidHostileTarget: true,
      timeS: 20,
      dtS: 1,
      events: [],
      config: cfg,
    });
    expect(reengaged.next.state).toBe('ENGAGING');
    expect(reengaged.transition?.reason).toBe('targetReacquired');

    // Without fresh target once reevaluation duration expires -> shifts to SEARCHING.
    const searched = stepVesselFsm({
      current: {
        ...afterStick.next,
        stateTimeS: (cfg.reevaluateDurationS ?? 16) + 1,
        cooldowns: { ...afterStick.next.cooldowns, reEncounterS: 0 },
      },
      positionM: { x: 300, z: 0 },
      damageState: 'intact',
      integrity: 1,
      disabledIntegrityThreshold: 0.35,
      hasPatrolRoute: true,
      patrolCompleted: false,
      searchCompleted: false,
      returnPointReached: false,
      hasValidHostileTarget: false,
      timeS: 28,
      dtS: 1,
      events: [],
      config: cfg,
    });
    expect(searched.next.state).toBe('SEARCHING');
    expect(searched.transition?.reason).toBe('reevaluationExpired');
  });
});
