import { describe, expect, it } from 'vitest';
import {
  createSandboxEncounterDestroyer,
  SANDBOX_DESTROYER_ID,
  SANDBOX_ENCOUNTER_CONFIG,
  SANDBOX_ENCOUNTER_ID,
  SANDBOX_MERCHANT_ID,
} from '../../src/gameplay/sandboxEncounter.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import {
  createEncounterState,
  dispatchEncounterIntel,
  receiveGameplayEvents,
  type EncounterDefinition,
} from '../../src/simulation/encounters.ts';
import { detectShipFounderingEvents } from '../../src/simulation/gameplayEvents.ts';
import { createGClassDestroyer, createMerchantShip } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { NavalShipState, SimulationSnapshot } from '../../src/simulation/types.ts';
import {
  createInitialFsmSnapshot,
  DEFAULT_VESSEL_FSM_CONFIG,
  stepVesselFsm,
  type VesselFsmConfig,
} from '../../src/simulation/vesselFsm.ts';

const DT = 1 / 30;
const CFG = DEFAULT_SUBMARINE_CONFIG;

function sandboxSim(): Simulation {
  const s = TRAINING_SCENARIO;
  return new Simulation(s.initialSubmarine, CFG, s.initialShips, {
    ...(s.perception ? { perception: s.perception } : {}),
    ...(s.encounters ? { encounters: s.encounters } : {}),
  });
}

function advance(sim: Simulation, seconds: number, onStep?: (s: SimulationSnapshot) => void): void {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    const snap = sim.step(DT);
    onStep?.(snap);
  }
}

function ship(snap: SimulationSnapshot, id: string): NavalShipState | undefined {
  return snap.ships.find((s) => s.id === id);
}

function encounter(snap: SimulationSnapshot) {
  return snap.encounters?.find((e) => e.id === SANDBOX_ENCOUNTER_ID);
}

/** Mortally damages the sandbox merchant (enters irreversible foundering). */
const SINK_MERCHANT = {
  type: 'debugSetVessel',
  shipId: SANDBOX_MERCHANT_ID,
  integrity: 0,
} as const;

describe('gameplay domain events', () => {
  const merchant = createMerchantShip({ id: 'm', positionM: { x: 10, z: 20 } });
  const foundering: NavalShipState = { ...merchant, damageState: 'heavilyDamaged', integrity: 0 };
  const sunk: NavalShipState = { ...merchant, damageState: 'sunk', integrity: 0 };

  it('raises shipFoundering once, on the transition into irreversible sinking', () => {
    expect(detectShipFounderingEvents([merchant], [merchant], 1, 1)).toBeNull();
    const events = detectShipFounderingEvents([merchant], [foundering], 2, 7);
    expect(events).toEqual([
      { id: 7, timeS: 2, kind: 'shipFoundering', shipId: 'm', positionM: { x: 10, z: 20 } },
    ]);
    // Foundering -> sunk is the same loss, not a new one.
    expect(detectShipFounderingEvents([foundering], [sunk], 3, 8)).toBeNull();
    // Skipping straight to sunk still counts once.
    expect(detectShipFounderingEvents([merchant], [sunk], 3, 8)).toHaveLength(1);
  });

  it('treats a respawned hull as a new ship', () => {
    const respawned: NavalShipState = { ...foundering, spawnGeneration: 1 };
    expect(detectShipFounderingEvents([foundering], [respawned], 5, 9)).toHaveLength(1);
  });
});

describe('encounter director', () => {
  const def: EncounterDefinition = {
    id: 'enc',
    trigger: { kind: 'shipFoundering', shipIds: ['m'] },
    responderIds: ['dd'],
    tuning: { responseDelayS: 2, datumErrorM: 80 },
  };
  const loss = {
    id: 1,
    timeS: 4,
    kind: 'shipFoundering',
    shipId: 'm',
    positionM: { x: 100, z: 0 },
  } as const;

  it('activates once on the first matching event and only counts later ones', () => {
    const start = [createEncounterState(def)];
    expect(receiveGameplayEvents(start, [{ ...loss, shipId: 'other' }], 4)).toBe(start);

    const active = receiveGameplayEvents(start, [loss], 4);
    const enc = active[0]!;
    expect(enc.phase).toBe('TRIGGERED');
    expect(enc.source).toBe('gameplayEvent');
    expect(enc.triggerEventId).toBe(1);
    expect(enc.dispatchAtS).toBe(6);
    expect(enc.incidentM).toEqual({ x: 100, z: 0 });
    // Reported datum is imprecise but bounded by the configured error.
    const err = Math.hypot(enc.reportedDatumM!.x - 100, enc.reportedDatumM!.z);
    expect(err).toBeGreaterThan(0);
    expect(err).toBeLessThanOrEqual(80);

    const again = receiveGameplayEvents(active, [{ ...loss, id: 2 }], 9);
    expect(again[0]!.phase).toBe('TRIGGERED');
    expect(again[0]!.triggerEventId).toBe(1);
    expect(again[0]!.activatedAtS).toBe(4);
    expect(again[0]!.ignoredTriggers).toBe(1);
  });

  it('waits for the response delay on simulated time, then offers the report until taken up', () => {
    const dd = createGClassDestroyer({ id: 'dd', positionM: { x: 2000, z: 0 } });
    const triggered = receiveGameplayEvents([createEncounterState(def)], [loss], 4);

    const early = dispatchEncounterIntel(triggered, [dd], 5.9);
    expect(early.intel).toBeNull();
    expect(early.encounters).toBe(triggered);

    const due = dispatchEncounterIntel(triggered, [dd], 6);
    expect(due.encounters[0]!.phase).toBe('ACTIVE');
    expect(due.enablePerception).toBe(true);
    const report = due.intel?.get('dd')?.[0];
    expect(report?.kind).toBe('distressReport');
    expect(report?.positionM).toEqual(triggered[0]!.reportedDatumM);
    expect(report?.confidence).toBeLessThan(DEFAULT_VESSEL_FSM_CONFIG.encounterConfidenceThreshold);

    const alerted: NavalShipState = { ...dd, ai: { ...dd.ai!, state: 'INVESTIGATING' } };
    const ack = dispatchEncounterIntel(due.encounters, [alerted], 6.1);
    expect(ack.intel).toBeNull();
    expect(ack.encounters[0]!.responders[0]).toEqual({
      shipId: 'dd',
      status: 'acknowledged',
      resolvedAtS: 6.1,
    });
    expect(dispatchEncounterIntel(ack.encounters, [alerted], 7).encounters).toBe(ack.encounters);
  });

  it('marks a missing or sinking responder unavailable instead of reporting to it', () => {
    const triggered = receiveGameplayEvents([createEncounterState(def)], [loss], 4);
    const res = dispatchEncounterIntel(triggered, [], 6);
    expect(res.intel).toBeNull();
    expect(res.encounters[0]!.responders[0]!.status).toBe('unavailable');
  });
});

describe('INVESTIGATING transit hold (FSM)', () => {
  const far = { x: 0, z: 3000 };
  function alertStep(config: VesselFsmConfig, stateTimeS: number, positionM = { x: 0, z: 0 }) {
    const base = createInitialFsmSnapshot('INVESTIGATING');
    return stepVesselFsm({
      current: {
        ...base,
        stateTimeS,
        knowledge: { ...base.knowledge, confidence: 0.5, lastIntelTimeS: 0, datumPositionM: far },
      },
      positionM,
      damageState: 'intact',
      integrity: 1,
      disabledIntegrityThreshold: 0.35,
      hasPatrolRoute: true,
      patrolCompleted: false,
      searchCompleted: false,
      returnPointReached: false,
      timeS: stateTimeS + DT,
      dtS: DT,
      events: [],
      config,
    }).next.state;
  }
  const hold = { ...DEFAULT_VESSEL_FSM_CONFIG, alertTransitMaxS: 300, alertArrivalRadiusM: 200 };

  it('keeps legacy expiry when disabled', () => {
    expect(alertStep(DEFAULT_VESSEL_FSM_CONFIG, 30)).toBe('SEARCHING');
  });

  it('holds the investigation while closing a distant datum, bounded by alertTransitMaxS', () => {
    expect(alertStep(hold, 30)).toBe('INVESTIGATING');
    expect(alertStep(hold, 30, { x: 0, z: 2850 })).toBe('SEARCHING');
    expect(alertStep(hold, 300)).toBe('SEARCHING');
  });
});

describe('naval sandbox encounter (training scenario)', () => {
  it('spawns the destroyer at a configurable distance, patrolling and unaware', () => {
    const sim = sandboxSim();
    const start = ship(sim.snapshot, SANDBOX_DESTROYER_ID)!;
    expect(ship(sim.snapshot, SANDBOX_MERCHANT_ID)).toBeDefined();
    expect(start.shipClass).toBe('gClassDestroyer');
    expect(Math.hypot(start.positionM.x, start.positionM.z)).toBeCloseTo(
      SANDBOX_ENCOUNTER_CONFIG.destroyerRangeM,
      3,
    );
    expect(sim.snapshot.perception?.enabled).toBe(true);
    expect(encounter(sim.snapshot)?.phase).toBe('DORMANT');

    const near = createSandboxEncounterDestroyer({
      ...SANDBOX_ENCOUNTER_CONFIG,
      destroyerRangeM: 900,
    });
    expect(Math.hypot(near.positionM.x, near.positionM.z)).toBeCloseTo(900, 3);

    advance(sim, 90);
    const later = ship(sim.snapshot, SANDBOX_DESTROYER_ID)!;
    expect(later.ai?.state).toBe('PATROL');
    expect(later.ai?.knowledge.confidence).toBe(0);
    expect(later.ai?.transitionHistory).toHaveLength(0);
    expect(
      Math.hypot(later.positionM.x - start.positionM.x, later.positionM.z - start.positionM.z),
    ).toBeGreaterThan(400);
  });

  it('sinking the merchant alerts the destroyer once and it closes the datum without teleporting', () => {
    const sim = sandboxSim();
    advance(sim, 5);
    sim.step(DT, [SINK_MERCHANT]);

    const triggered = encounter(sim.snapshot)!;
    expect(triggered.phase).toBe('TRIGGERED');
    expect(sim.snapshot.gameplayEvents?.map((e) => e.shipId)).toEqual([SANDBOX_MERCHANT_ID]);
    const datum = triggered.reportedDatumM!;

    let maxStepM = 0;
    let prev = ship(sim.snapshot, SANDBOX_DESTROYER_ID)!.positionM;
    let arrivedAtS = -1;
    let leftAlertAtS = -1;
    const maxSpeed = 18.26;
    advance(sim, 400, (snap) => {
      const dd = ship(snap, SANDBOX_DESTROYER_ID)!;
      maxStepM = Math.max(maxStepM, Math.hypot(dd.positionM.x - prev.x, dd.positionM.z - prev.z));
      prev = dd.positionM;
      const dist = Math.hypot(datum.x - dd.positionM.x, datum.z - dd.positionM.z);
      if (arrivedAtS < 0 && dist <= SANDBOX_ENCOUNTER_CONFIG.responderFsm.alertArrivalRadiusM!) {
        arrivedAtS = snap.timeS;
      }
      if (
        leftAlertAtS < 0 &&
        dd.ai?.state !== 'INVESTIGATING' &&
        encounter(snap)?.phase === 'ACTIVE'
      ) {
        if (dd.ai?.transitionHistory.some((t) => t.to === 'INVESTIGATING'))
          leftAlertAtS = snap.timeS;
      }
    });

    expect(maxStepM).toBeLessThanOrEqual(maxSpeed * DT * 1.01);
    const enc = encounter(sim.snapshot)!;
    expect(enc.phase).toBe('ACTIVE');
    expect(enc.responders[0]!.status).toBe('acknowledged');
    expect(sim.snapshot.perception?.enabled).toBe(true);

    const dd = ship(sim.snapshot, SANDBOX_DESTROYER_ID)!;
    const history = dd.ai!.transitionHistory;
    const alerts = history.filter((t) => t.to === 'INVESTIGATING');
    expect(alerts.length).toBeGreaterThanOrEqual(1);
    expect(['PATROL', 'SUSPICIOUS']).toContain(alerts[0]!.from);
    // The destroyer ran in toward the datum; it either arrived before searching or spotted the surfaced boat and escalated to ENGAGING.
    const nextFromInvestigating = history.find((t) => t.from === 'INVESTIGATING')?.to;
    expect(nextFromInvestigating).toMatch(/SEARCHING|ENGAGING/);
    expect(leftAlertAtS).toBeGreaterThan(0);
    expect(
      nextFromInvestigating !== 'SEARCHING' || (arrivedAtS > 0 && leftAlertAtS >= arrivedAtS),
    ).toBe(true);

    // The merchant's loss (foundering, then sunk, then cleared to wrecks) fired exactly once.
    expect(sim.snapshot.wrecks?.map((w) => w.id)).toContain(SANDBOX_MERCHANT_ID);
    expect(
      sim.snapshot.gameplayEvents?.filter((e) => e.shipId === SANDBOX_MERCHANT_ID),
    ).toHaveLength(1);
  });

  it('ignores repeated triggers after activation (event and manual)', () => {
    const sim = sandboxSim();
    sim.step(DT, [SINK_MERCHANT]);
    const first = encounter(sim.snapshot)!;
    sim.step(DT, [{ type: 'triggerEncounter', encounterId: SANDBOX_ENCOUNTER_ID }]);
    // A respawned merchant sunk again is a new loss event, but the encounter is spent.
    sim.step(DT, [{ type: 'debugRespawnVessel', ship: TRAINING_SCENARIO.initialShips[0]! }]);
    sim.step(DT, [SINK_MERCHANT]);
    const enc = encounter(sim.snapshot)!;
    expect(sim.snapshot.gameplayEvents).toHaveLength(2);
    expect(enc.triggerEventId).toBe(first.triggerEventId);
    expect(enc.activatedAtS).toBe(first.activatedAtS);
    expect(enc.ignoredTriggers).toBe(2);
  });

  it('can be triggered manually and still delivers within the patrol dwell window', () => {
    const sim = sandboxSim();
    sim.step(DT, [{ type: 'triggerEncounter', encounterId: SANDBOX_ENCOUNTER_ID }]);
    const enc = encounter(sim.snapshot)!;
    expect(enc.source).toBe('manual');
    expect(enc.incidentM).toEqual(TRAINING_SCENARIO.initialShips[0]!.positionM);
    advance(sim, enc.tuning.responseDelayS + 3);
    const dd = ship(sim.snapshot, SANDBOX_DESTROYER_ID)!;
    expect(dd.ai?.state).toBe('INVESTIGATING');
    // Knowledge holds the reported incident datum, never the submarine's position.
    expect(dd.ai?.knowledge.datumPositionM).toEqual(enc.reportedDatumM);
    expect(encounter(sim.snapshot)!.responders[0]!.status).toBe('acknowledged');
  });

  it('the destroyer takes real torpedo hits and sinks', () => {
    const dd = createSandboxEncounterDestroyer({
      ...SANDBOX_ENCOUNTER_CONFIG,
      destroyerRangeM: 600,
      destroyerBearingDeg: 90,
      patrolSpeedMps: 0,
    });
    const sim = new Simulation(
      {
        ...TRAINING_SCENARIO.initialSubmarine,
        headingDeg: 90,
        torpedoDoorState: 'OPEN',
        torpedoDoorProgress: 1,
      },
      CFG,
      [dd],
      { encounters: TRAINING_SCENARIO.encounters ?? [] },
    );
    // Stop the destroyer dead ahead for a deterministic shot.
    sim.step(DT, [
      { type: 'debugSetVessel', shipId: SANDBOX_DESTROYER_ID, aiState: 'IDLE', targetSpeedMps: 0 },
    ]);
    advance(sim, 15);
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    // Both shots run toward the destroyer before it starts rolling and submerging.
    advance(sim, 4);
    sim.step(DT, [{ type: 'launchTorpedo' }]);
    advance(sim, 32);
    expect(sim.snapshot.impacts.some((i) => i.targetId === SANDBOX_DESTROYER_ID)).toBe(true);
    advance(sim, 8);
    const struck = ship(sim.snapshot, SANDBOX_DESTROYER_ID)!;
    expect(struck.hitCount).toBeGreaterThanOrEqual(2);
    expect(struck.ai?.state).toMatch(/SINKING|DESTROYED/);
    advance(sim, 80);
    const final = ship(sim.snapshot, SANDBOX_DESTROYER_ID);
    expect(final === undefined || final.damageState === 'sunk').toBe(true);
    // Its own loss is a gameplay event but not this encounter's trigger.
    expect(sim.snapshot.gameplayEvents?.some((e) => e.shipId === SANDBOX_DESTROYER_ID)).toBe(true);
    expect(encounter(sim.snapshot)?.phase).toBe('DORMANT');
  });

  it('restarting rebuilds both ships and a dormant encounter from the scenario', () => {
    const first = sandboxSim();
    first.step(DT, [SINK_MERCHANT]);
    advance(first, 60);
    const restarted = sandboxSim();
    const snap = restarted.snapshot;
    expect(ship(snap, SANDBOX_MERCHANT_ID)?.damageState).toBe('intact');
    const dd = ship(snap, SANDBOX_DESTROYER_ID)!;
    expect(dd.damageState).toBe('intact');
    expect(dd.ai?.state).toBe('PATROL');
    expect(dd.positionM).toEqual(TRAINING_SCENARIO.initialShips[1]!.positionM);
    expect(encounter(snap)?.phase).toBe('DORMANT');
    expect(snap.gameplayEvents).toEqual([]);
    expect(snap.perception?.enabled).toBe(true);
  });
});
