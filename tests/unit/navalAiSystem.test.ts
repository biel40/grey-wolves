import { describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_BATHYMETRY_CONFIG } from '../../src/simulation/bathymetry.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { createDepthChargeRack, stepDepthCharges } from '../../src/simulation/depthCharges.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import { DEFAULT_NAVAL_AI_CONFIG } from '../../src/simulation/navalAiConfig.ts';
import {
  assessFactionHostility,
  updateContactRegistry,
  type ContactObservation,
  type NavalContact,
} from '../../src/simulation/navalContacts.ts';
import {
  computeSubmarineVisualProfile,
  stepNavalDetection,
  testVisualLineOfSight,
} from '../../src/simulation/navalDetection.ts';
import {
  addSmokeStimulus,
  EMPTY_WORLD_STIMULI,
  stepWorldStimuli,
} from '../../src/simulation/navalStimuli.ts';
import { createPressureState } from '../../src/simulation/pressure.ts';
import { createGClassDestroyer, createMerchantShip } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import {
  evaluateTargeting,
  TARGET_SUBMARINE_ENTITY_ID,
} from '../../src/simulation/targetingSystem.ts';
import type { NavalShipState, SubmarineState } from '../../src/simulation/types.ts';
import {
  createInitialFsmSnapshot,
  DEFAULT_VESSEL_FSM_CONFIG,
  stepVesselFsm,
} from '../../src/simulation/vesselFsm.ts';
import { createPerceptionConfig } from '../../src/simulation/vesselPerception.ts';
import { formatNavalAiDebugLines } from '../../src/ui/navalAiDebug.ts';

const DT = 1 / 30;
const CFG = DEFAULT_SUBMARINE_CONFIG;

function makeSub(overrides: Partial<SubmarineState> = {}): SubmarineState {
  const depthM = overrides.depthM ?? CFG.dive.surfacedDraughtM;
  return {
    ...TRAINING_SCENARIO.initialSubmarine,
    depthM,
    targetDepthM: depthM > CFG.dive.surfacedDraughtM ? depthM : 0,
    dive: createDiveDynamics(depthM, CFG.dive),
    ...overrides,
  };
}

function advance(sim: Simulation, seconds: number): void {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) sim.step(DT);
}

describe('NavalDetectionSystem — visual profile, LOS occlusion, weather & fog', () => {
  it('treats a nearby launch transient as an incident without creating a submarine track', () => {
    const dd = createGClassDestroyer({ id: 'watch', positionM: { x: 0, z: 0 }, headingDeg: 0 });
    const submarine = makeSub({ positionM: { x: 10000, z: 10000 }, depthM: 50 });
    const perceptionConfig = createPerceptionConfig({ enabled: true });
    let ships: readonly NavalShipState[] = [dd];
    let reported = false;
    for (let i = 1; i <= 12; i++) {
      const timeS = i / 5;
      const result = stepNavalDetection({
        ships,
        submarine,
        timeS,
        dtS: 0.2,
        perceptionConfig,
        stimuli: EMPTY_WORLD_STIMULI,
        torpedoes: [
          {
            id: 1,
            positionM: { x: 100, z: 0 },
            depthM: 3,
            targetDepthM: 3,
            headingDeg: 0,
            speedMps: 0,
            ageS: timeS,
            maxLifetimeS: 60,
            distanceTravelledM: 0,
            maxRangeM: 1000,
            tubeSide: 'port',
          },
        ],
      });
      ships = result.ships;
      if (result.eventsByShipId.get(dd.id)?.some((e) => e.kind === 'torpedoAlert')) reported = true;
      expect(ships[0]?.targeting?.selectedTarget).toBeNull();
      expect(ships[0]?.contacts?.length).toBe(0);
    }
    expect(reported).toBe(true);
  });

  it('classifies exposed submarine model parts accurately and drops visibility to 0 when submerged', () => {
    const surfaced = computeSubmarineVisualProfile(makeSub({ depthM: 4.74, speedMps: 6 }));
    expect(surfaced.exposedPart).toBe('fullHull');
    expect(surfaced.exposedHeightM).toBeGreaterThan(4);
    expect(surfaced.exposureFactor).toBeGreaterThan(0.85);

    const awash = computeSubmarineVisualProfile(makeSub({ depthM: 8.5 }));
    expect(awash.exposedPart).toBe('conningTower');
    expect(awash.exposureFactor).toBeGreaterThan(0.2);
    expect(awash.exposureFactor).toBeLessThan(surfaced.exposureFactor);

    const periscope = computeSubmarineVisualProfile(
      makeSub({ depthM: 13.0, periscopeRaised: true, periscopeExtension: 1, speedMps: 2 }),
    );
    expect(periscope.exposedPart).toBe('periscope');
    expect(periscope.exposureFactor).toBeGreaterThan(0);
    expect(periscope.rangeScale).toBeLessThan(awash.rangeScale);

    const submergedNoScope = computeSubmarineVisualProfile(
      makeSub({ depthM: 13.0, periscopeRaised: false, periscopeExtension: 0 }),
    );
    expect(submergedNoScope.exposedPart).toBe('none');
    expect(submergedNoScope.exposedHeightM).toBe(0);
    expect(submergedNoScope.exposureFactor).toBe(0);

    const deep = computeSubmarineVisualProfile(
      makeSub({ depthM: 35, periscopeRaised: true, periscopeExtension: 1 }),
    );
    expect(deep.exposedPart).toBe('none');
    expect(deep.exposureFactor).toBe(0);
  });

  it('blocks visual line-of-sight through water, intervening ship hulls, obstacles and beyond horizon', () => {
    const dd = createGClassDestroyer({
      id: 'dd-1',
      positionM: { x: 0, z: 600 },
      headingDeg: 180,
    });
    const freighterBlocking = createMerchantShip({
      id: 'merchant-block',
      positionM: { x: 0, z: 300 },
      headingDeg: 90,
    });

    // Submerged target (height = 0) -> blocked by water.
    expect(testVisualLineOfSight(dd, { x: 0, z: 0 }, 0, 'submarine', [dd])).toEqual({
      clear: false,
      blockedBy: 'submerged',
    });

    // Clear sea -> unobstructed LOS.
    expect(testVisualLineOfSight(dd, { x: 0, z: 0 }, 5.0, 'submarine', [dd])).toEqual({
      clear: true,
      blockedBy: 'none',
    });

    // Freighter parked across the sightline blocks view of low submarine behind it.
    const blockedByShip = testVisualLineOfSight(dd, { x: 0, z: 0 }, 4.5, 'submarine', [
      dd,
      freighterBlocking,
    ]);
    expect(blockedByShip.clear).toBe(false);
    expect(blockedByShip.blockedBy).toBe('vessel');
    expect(blockedByShip.blockerId).toBe('merchant-block');

    // A tall smoke column rising 45 m above the horizon can still be seen over the freighter!
    const smokeOverShip = testVisualLineOfSight(dd, { x: 0, z: 0 }, 45, null, [
      dd,
      freighterBlocking,
    ]);
    expect(smokeOverShip.clear).toBe(true);

    // Scenario geometry obstacle blocks LOS.
    const blockedByIsland = testVisualLineOfSight(
      dd,
      { x: 0, z: 0 },
      5.0,
      'submarine',
      [dd],
      DEFAULT_NAVAL_AI_CONFIG,
      [{ id: 'rock-1', positionM: { x: 0, z: 250 }, radiusM: 40, heightM: 25 }],
    );
    expect(blockedByIsland.clear).toBe(false);
    expect(blockedByIsland.blockedBy).toBe('obstacle');

    // Beyond height-based horizon for a low periscope -> blocked by horizon.
    const pastHorizon = testVisualLineOfSight(dd, { x: 0, z: -5000 }, 1.2, 'submarine', [dd]);
    expect(pastHorizon.clear).toBe(false);
    expect(pastHorizon.blockedBy).toBe('horizon');
  });

  it('scales visual detection cleanly across lighting presets and weather/fog conditions', () => {
    const evalSignal = (lightingPreset: string, weather: 'clear' | 'overcast' | 'fog') => {
      const dd = createGClassDestroyer({
        id: 'dd-1',
        positionM: { x: 0, z: 1100 },
        headingDeg: 180,
      });
      const sub = makeSub({ positionM: { x: 0, z: 0 }, speedMps: 4 });
      const res = stepNavalDetection({
        ships: [dd],
        submarine: sub,
        torpedoes: [],
        stimuli: EMPTY_WORLD_STIMULI,
        timeS: 1,
        dtS: 0.2,
        perceptionConfig: createPerceptionConfig({
          enabled: true,
          lightingPreset,
          weather,
          visibilityFactor: lightingPreset === 'day' ? 1 : lightingPreset === 'night' ? 0.45 : 0.82,
        }),
      });
      return res.ships[0]?.perception?.visualSignal ?? 0;
    };

    const dayClear = evalSignal('day', 'clear');
    const overcast = evalSignal('overcast', 'overcast');
    const nightOvercast = evalSignal('night', 'overcast');
    const dayFog = evalSignal('day', 'fog');

    expect(dayClear).toBeGreaterThan(overcast);
    expect(overcast).toBeGreaterThan(nightOvercast);
    expect(dayClear).toBeGreaterThan(dayFog);
  });
});

describe('Logical smoke stimuli & independent Contact Registry', () => {
  it('generates logical smoke stimuli from underway funnels, fires, damage and explosions without particles', () => {
    const burningMerchant: NavalShipState = {
      ...createMerchantShip({ id: 'm-1', positionM: { x: 400, z: 0 }, speedMps: 4 }),
      damageState: 'damaged',
      artilleryDamage: {
        zoneIntegrity: {
          waterline: 1,
          machinery: 1,
          deck: 0.5,
          superstructure: 0.8,
          bow: 1,
          stern: 1,
        },
        shellHits: 2,
        fireIntensity: 0.65,
        floodingRateMps: 0,
        floodingSide: 0,
        propulsionFactor: 1,
        lastZone: 'deck',
      },
    };
    const steamingDestroyer = createGClassDestroyer({
      id: 'dd-1',
      positionM: { x: 1000, z: 0 },
      speedMps: 9,
    });
    const fastSurfacedSub = makeSub({ speedMps: 7.5 });

    const stimuli = stepWorldStimuli({
      current: EMPTY_WORLD_STIMULI,
      ships: [burningMerchant, steamingDestroyer],
      submarine: fastSurfacedSub,
      impacts: [
        {
          id: 1,
          timeS: 5,
          torpedoId: 1,
          targetId: 'm-1',
          positionM: { x: 400, z: 0 },
          depthM: 3,
          localX: 8,
          localZ: 0,
          powerFraction: 1,
        },
      ],
      artilleryEvents: [],
      timeS: 5,
      dtS: DT,
    });

    const kinds = new Set(stimuli.smokePlumes.map((p) => p.sourceKind));
    expect(kinds.has('fire')).toBe(true);
    expect(kinds.has('damage')).toBe(true);
    expect(kinds.has('funnel')).toBe(true);
    expect(kinds.has('explosion')).toBe(true);
    expect(stimuli.explosions.some((e) => e.kind === 'torpedoImpact')).toBe(true);
  });

  it('progresses contact statuses clue -> suspicious -> identified -> hostile -> lost and freezes lastKnownPositionM', () => {
    let contacts: readonly NavalContact[] = [];

    const subObs = (
      gain: number,
      ceiling: number,
      pos: { x: number; z: number },
    ): ContactObservation => ({
      correlationKey: TARGET_SUBMARINE_ENTITY_ID,
      identifiedEntityId: TARGET_SUBMARINE_ENTITY_ID,
      entityKind: 'submarine',
      observedFaction: 'kriegsmarine',
      stimulusKind: 'visual',
      estimatedPositionM: pos,
      estimatedDepthM: 0,
      uncertaintyRadiusM: 60,
      confidenceGain: gain,
      confidenceCeiling: ceiling,
      visualLock: true,
      submergedTrack: false,
      impliesHostile: true,
    });

    // 1. Weak clue
    contacts = updateContactRegistry(
      contacts,
      [subObs(0.18, 0.95, { x: 100, z: 100 })],
      'royalNavy',
      1,
      0.2,
    );
    expect(contacts[0]?.status).toBe('clue');

    // 2. Suspicious
    contacts = updateContactRegistry(
      contacts,
      [subObs(0.22, 0.95, { x: 105, z: 102 })],
      'royalNavy',
      2,
      0.2,
    );
    expect(contacts[0]?.status).toBe('suspicious');

    // 3. Identified
    contacts = updateContactRegistry(
      contacts,
      [subObs(0.24, 0.95, { x: 110, z: 104 })],
      'royalNavy',
      3,
      0.2,
    );
    expect(contacts[0]?.status).toBe('identified');
    expect(contacts[0]?.entityId).toBe(TARGET_SUBMARINE_ENTITY_ID);

    // 4. Hostile
    contacts = updateContactRegistry(
      contacts,
      [subObs(0.25, 0.95, { x: 115, z: 108 })],
      'royalNavy',
      4,
      0.2,
    );
    expect(contacts[0]?.status).toBe('hostile');
    expect(contacts[0]?.hostility).toBe('hostile');
    const lastKnown = contacts[0]!.lastKnownPositionM;
    const uncAtLock = contacts[0]!.uncertaintyRadiusM;

    // 5. Contact lost -> freezes lastKnownPositionM, expands uncertainty, decays confidence.
    contacts = updateContactRegistry(contacts, [], 'royalNavy', 9, 5);
    expect(contacts[0]?.status).toBe('lost');
    expect(contacts[0]?.active).toBe(false);
    expect(contacts[0]?.hasVisualLock).toBe(false);
    expect(contacts[0]?.lastKnownPositionM).toEqual(lastKnown);
    expect(contacts[0]?.estimatedPositionM).toEqual(lastKnown);
    expect(contacts[0]?.uncertaintyRadiusM ?? 0).toBeGreaterThan(uncAtLock);
  });

  it('never identifies submarine or marks hostile solely from a smoke plume', () => {
    const dd = createGClassDestroyer({ id: 'dd-1', positionM: { x: 0, z: 1500 }, headingDeg: 180 });
    const subDeep = makeSub({ positionM: { x: -4000, z: -4000 }, depthM: 60 });
    const stimuli = addSmokeStimulus(
      EMPTY_WORLD_STIMULI,
      { positionM: { x: 0, z: 0 }, sourceKind: 'explosion', intensity: 1, durationS: 60 },
      0,
    );

    let ships: readonly NavalShipState[] = [dd];
    for (let t = 1; t <= 12; t++) {
      const res = stepNavalDetection({
        ships,
        submarine: subDeep,
        torpedoes: [],
        stimuli,
        timeS: t * 0.5,
        dtS: 0.5,
        perceptionConfig: createPerceptionConfig({ enabled: true, visibilityFactor: 1 }),
      });
      ships = res.ships;
    }

    const updated = ships[0]!;
    expect(updated.contacts?.length).toBeGreaterThan(0);
    const smokeContact = updated.contacts?.find((c) => c.stimulusKind === 'smoke');
    expect(smokeContact).toBeDefined();
    expect(smokeContact?.entityId).toBeNull();
    expect(smokeContact?.hostility).toBe('unknown');
    expect(['clue', 'suspicious']).toContain(smokeContact?.status);
    expect(updated.targeting?.selectedTarget).toBeNull();
    expect(updated.targeting?.invalidReason).toBe('unidentified');
  });
});

describe('TargetingSystem — hostility validation, known vs estimated, and invalidation', () => {
  it('assesses faction hostility accurately (allied merchant is allied to Royal Navy, Kriegsmarine is hostile)', () => {
    expect(assessFactionHostility('royalNavy', 'alliedMerchant')).toBe('allied');
    expect(assessFactionHostility('royalNavy', 'royalNavy')).toBe('allied');
    expect(assessFactionHostility('royalNavy', 'neutral')).toBe('neutral');
    expect(assessFactionHostility('royalNavy', 'kriegsmarine')).toBe('hostile');
  });

  it('rejects allied, neutral, unidentified, lost and destroyed targets while selecting valid hostile contacts', () => {
    const dd = createGClassDestroyer({ id: 'dd-1', positionM: { x: 0, z: 500 }, headingDeg: 180 });
    const merchant = createMerchantShip({ id: 'merchant-1', positionM: { x: 200, z: 200 } });
    const subAlive = makeSub({ positionM: { x: 0, z: 0 } });
    const subDestroyed: SubmarineState = {
      ...subAlive,
      pressure: {
        ...createPressureState({ depthM: subAlive.depthM }),
        hullIntegrity: 0,
        stressLevel: 'imploded',
        flooding: 1,
        imploded: true,
        implosion: {
          timeS: 10,
          depthM: 4.74,
          pressureDifferentialPa: 0,
          positionM: { x: 0, z: 0 },
          cause: 'gunfire',
        },
      },
    };

    const alliedContact: NavalContact = {
      contactId: 'ship:merchant-1',
      entityId: 'merchant-1',
      entityKind: 'surfaceShip',
      stimulusKind: 'visual',
      activeStimuli: ['visual'],
      estimatedPositionM: { x: 200, z: 200 },
      lastKnownPositionM: { x: 200, z: 200 },
      estimatedDepthM: 0,
      uncertaintyRadiusM: 25,
      confidence: 0.95,
      status: 'identified',
      hostility: 'allied',
      hasVisualLock: true,
      hasSubmergedTrack: false,
      firstSeenTimeS: 1,
      lastUpdateTimeS: 5,
      active: true,
    };

    // Only allied merchant present -> rejected as alliedTarget!
    const onlyAllied = evaluateTargeting({
      observer: dd,
      contacts: [alliedContact],
      previous: undefined,
      ships: [dd, merchant],
      submarine: subAlive,
      timeS: 5,
    });
    expect(onlyAllied.selectedTarget).toBeNull();
    expect(onlyAllied.invalidReason).toBe('alliedTarget');

    // Hostile visual contact with tight fix -> selected as KNOWN position for guns.
    const hostileVisual: NavalContact = {
      contactId: TARGET_SUBMARINE_ENTITY_ID,
      entityId: TARGET_SUBMARINE_ENTITY_ID,
      entityKind: 'submarine',
      stimulusKind: 'visual',
      activeStimuli: ['visual'],
      estimatedPositionM: { x: 15, z: -10 },
      lastKnownPositionM: { x: 15, z: -10 },
      estimatedDepthM: 0,
      uncertaintyRadiusM: 40,
      confidence: 0.88,
      status: 'hostile',
      hostility: 'hostile',
      hasVisualLock: true,
      hasSubmergedTrack: false,
      firstSeenTimeS: 1,
      lastUpdateTimeS: 5,
      active: true,
    };
    const lockedSurface = evaluateTargeting({
      observer: dd,
      contacts: [alliedContact, hostileVisual],
      previous: undefined,
      ships: [dd, merchant],
      submarine: subAlive,
      timeS: 5,
    });
    expect(lockedSurface.selectedTarget?.entityId).toBe(TARGET_SUBMARINE_ENTITY_ID);
    expect(lockedSurface.selectedTarget?.positionKind).toBe('known');
    expect(lockedSurface.recommendedWeapon).toBe('guns');

    // Hostile submerged sonar contact -> selected as ESTIMATED position for depthCharges, guns blocked!
    const hostileSubmerged: NavalContact = {
      ...hostileVisual,
      stimulusKind: 'sonar',
      activeStimuli: ['sonar'],
      estimatedDepthM: 38,
      uncertaintyRadiusM: 80,
      hasVisualLock: false,
      hasSubmergedTrack: true,
    };
    const lockedSubmerged = evaluateTargeting({
      observer: dd,
      contacts: [hostileSubmerged],
      previous: lockedSurface,
      ships: [dd, merchant],
      submarine: makeSub({ depthM: 38 }),
      timeS: 6,
    });
    expect(lockedSubmerged.selectedTarget?.positionKind).toBe('estimated');
    expect(lockedSubmerged.recommendedWeapon).toBe('depthCharges');
    expect(lockedSubmerged.gunBlockReason).toBe('targetSubmergedForGuns');

    // Destroyed submarine -> immediately invalidated as targetDestroyed!
    const destroyedEval = evaluateTargeting({
      observer: dd,
      contacts: [hostileVisual],
      previous: lockedSurface,
      ships: [dd, merchant],
      submarine: subDestroyed,
      timeS: 11,
    });
    expect(destroyedEval.selectedTarget).toBeNull();
    expect(destroyedEval.invalidReason).toBe('targetDestroyed');
  });
});

describe('Six-state Destroyer FSM, Depth Charges & Naval AI Debug Formatter', () => {
  it('supports PATROL -> SUSPICIOUS -> INVESTIGATING -> ENGAGING -> SEARCHING -> RETURNING_TO_PATROL -> PATROL', () => {
    const cfg = DEFAULT_VESSEL_FSM_CONFIG;
    let snap = createInitialFsmSnapshot('PATROL');
    const step = (
      timeS: number,
      dtS: number,
      events: Parameters<typeof stepVesselFsm>[0]['events'],
      extra?: Partial<Parameters<typeof stepVesselFsm>[0]>,
    ) => {
      const res = stepVesselFsm({
        current: snap,
        positionM: { x: 0, z: 0 },
        damageState: 'intact',
        integrity: 1,
        disabledIntegrityThreshold: 0.35,
        hasPatrolRoute: true,
        patrolCompleted: false,
        searchCompleted: false,
        returnPointReached: false,
        timeS,
        dtS,
        events,
        config: cfg,
        ...extra,
      });
      snap = res.next;
      return res;
    };

    // Dwell past PATROL min dwell (2 s), then receive smoke sighting -> SUSPICIOUS
    step(2.5, 2.5, []);
    step(3.0, 0.5, [{ kind: 'smokeSighting', positionM: { x: 500, z: 500 }, confidence: 0.32 }]);
    expect(snap.state).toBe('SUSPICIOUS');

    // Dwell past SUSPICIOUS (4 s), escalate with explosion cue -> INVESTIGATING
    step(7.5, 4.5, []);
    step(8.0, 0.5, [{ kind: 'explosionCue', positionM: { x: 520, z: 480 }, confidence: 0.6 }]);
    expect(snap.state).toBe('INVESTIGATING');

    // Confirm hostile visual target -> ENGAGING
    step(9.0, 1.0, [{ kind: 'visualSighting', positionM: { x: 510, z: 490 }, confidence: 0.9 }], {
      hasValidHostileTarget: true,
    });
    expect(snap.state).toBe('ENGAGING');

    // Dwell past ENGAGING (8 s), lose contact -> SEARCHING
    step(18.0, 9.0, [], { hasValidHostileTarget: true });
    step(19.0, 1.0, [{ kind: 'contactLost' }], { hasValidHostileTarget: false });
    expect(snap.state).toBe('SEARCHING');

    // Finish search sweep -> RETURNING_TO_PATROL -> reach waypoint -> PATROL
    step(35.0, 16.0, [], { searchCompleted: true });
    expect(snap.state).toBe('RETURNING_TO_PATROL');
    step(41.0, 6.0, [], { returnPointReached: true });
    expect(snap.state).toBe('PATROL');

    expect(snap.transitionHistory.map((t) => `${t.from}->${t.to}`)).toEqual([
      'PATROL->SUSPICIOUS',
      'SUSPICIOUS->INVESTIGATING',
      'INVESTIGATING->ENGAGING',
      'ENGAGING->SEARCHING',
      'SEARCHING->RETURNING_TO_PATROL',
      'RETURNING_TO_PATROL->PATROL',
    ]);
  });

  it('drops depth charges on submerged hostile tracks, sinks them, detonates and damages nearby submarine', () => {
    const sub = makeSub({ positionM: { x: 0, z: 0 }, depthM: 32 });
    const baseDd = createGClassDestroyer({
      id: 'dd-asw',
      positionM: { x: 0, z: 46 }, // stern chute at localZ=-46.5 sits directly over (0, 0)!
      headingDeg: 0,
      speedMps: 8,
      initialAiState: 'ENGAGING',
    });
    const ddWithSubmergedTarget: NavalShipState = {
      ...baseDd,
      targeting: {
        selectedTarget: {
          contactId: TARGET_SUBMARINE_ENTITY_ID,
          entityId: TARGET_SUBMARINE_ENTITY_ID,
          stimulusKind: 'sonar',
          status: 'hostile',
          hostility: 'hostile',
          confidence: 0.85,
          positionKind: 'estimated',
          aimPositionM: { x: 0, z: 0 },
          lastKnownPositionM: { x: 0, z: 0 },
          uncertaintyRadiusM: 40,
          estimatedDepthM: 32,
          rangeM: 46,
          hasVisualLock: false,
          hasSubmergedTrack: true,
          recommendedWeapon: 'depthCharges',
          acquiredAtS: 0,
        },
        invalidReason: 'none',
        candidates: [],
        recommendedWeapon: 'depthCharges',
        gunBlockReason: 'targetSubmergedForGuns',
        depthChargeBlockReason: 'none',
      },
    };

    let racks = [createDepthChargeRack(ddWithSubmergedTarget)!];
    let charges: ReturnType<typeof stepDepthCharges>['charges'] = [];
    let events: ReturnType<typeof stepDepthCharges>['events'] = [];
    let nextChargeId = 1;
    let nextEventId = 1;
    let totalDamage = 0;
    let sawDrop = false;
    let sawDetonation = false;

    for (let step = 1; step <= 30 * 16; step++) {
      const res = stepDepthCharges({
        racks,
        charges,
        events,
        ships: [ddWithSubmergedTarget],
        submarine: sub,
        bathymetry: DEFAULT_BATHYMETRY_CONFIG,
        timeS: step * DT,
        dtS: DT,
        nextChargeId,
        nextEventId,
      });
      racks = [...res.racks];
      charges = res.charges;
      events = res.events;
      nextChargeId = res.nextChargeId;
      nextEventId = res.nextEventId;
      totalDamage += res.submarineDamage;
      if (events.some((e) => e.kind === 'drop')) sawDrop = true;
      if (events.some((e) => e.kind === 'detonation')) sawDetonation = true;
    }

    expect(sawDrop).toBe(true);
    expect(sawDetonation).toBe(true);
    expect(racks[0]!.ammoRemaining).toBeLessThan(racks[0]!.maxAmmo);
    expect(totalDamage).toBeGreaterThan(0);
  });

  it('formats all required Naval AI debug diagnostics clearly', () => {
    const sim = new Simulation(
      makeSub({ positionM: { x: 0, z: 0 }, speedMps: 5 }),
      CFG,
      [
        createGClassDestroyer({
          id: 'dd-1',
          positionM: { x: 0, z: 800 },
          headingDeg: 180,
          speedMps: 7,
          waypoints: [{ x: 0, z: -800 }],
        }),
      ],
      { perception: { enabled: true, lightingPreset: 'day', visibilityFactor: 1 } },
    );
    advance(sim, 12);
    const text = formatNavalAiDebugLines(sim.snapshot, 'dd-1').join('\n');
    expect(text).toContain('State');
    expect(text).toContain('Target');
    expect(text).toContain('Contacts');
    expect(text).toContain('Guns');
    expect(text).toContain('notFiring=');
    expect(text).toContain('DepthChg');
    expect(text).toContain('notDropping=');
    expect(text).toContain('Transitions');
  });
});
