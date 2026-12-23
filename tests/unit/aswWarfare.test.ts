// @vitest-environment happy-dom

import { describe, expect, it, vi } from 'vitest';
import { AsdicAudioController } from '../../src/audio/asdicAudio.ts';
import { ASDIC_AUDIO_CONFIG, ASDIC_AUDIO_SLOTS } from '../../src/audio/audioConfig.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import {
  DEFAULT_DEPTH_CHARGE_PLUME_CONFIG,
  resolveDepthChargeExplosionProfile,
} from '../../src/rendering/naval/navalFxConfig.ts';
import { DEFAULT_BATHYMETRY_CONFIG } from '../../src/simulation/bathymetry.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import {
  createDeployedDepthCharge,
  evaluateDepthChargeRadialEffects,
  stepDepthCharges,
  type DepthChargeState,
} from '../../src/simulation/depthCharges.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import { shortestHeadingDeltaDeg } from '../../src/simulation/math.ts';
import {
  DEFAULT_DEPTH_CHARGE_CONFIG,
  DEFAULT_NAVAL_AI_CONFIG,
} from '../../src/simulation/navalAiConfig.ts';
import { stepNavalDetection, type AsdicPingEvent } from '../../src/simulation/navalDetection.ts';
import { EMPTY_WORLD_STIMULI } from '../../src/simulation/navalStimuli.ts';
import { createPressureState } from '../../src/simulation/pressure.ts';
import { createGClassDestroyer } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import {
  applySubmarineDepthChargeBlast,
  applyDirectSubsystemDamage,
  INTACT_SUBMARINE_DAMAGE,
} from '../../src/simulation/submarineDamage.ts';
import type { NavalShipState, SubmarineState } from '../../src/simulation/types.ts';
import { createPerceptionConfig } from '../../src/simulation/vesselPerception.ts';
import { formatNavalAiDebugLines } from '../../src/ui/navalAiDebug.ts';
import { ReportGenerator, type Report } from '../../src/ui/reports.ts';
import { stationAvailability } from '../../src/ui/stations.ts';
import { readUiPreferences, UiPreferenceStore } from '../../src/ui/uiPreferences.ts';

function submergedSub(depthM: number, x = 0, z = 0): SubmarineState {
  return {
    positionM: { x, z },
    headingDeg: 0,
    speedMps: 2.2,
    depthM,
    targetHeadingDeg: 0,
    targetSpeedMps: 2.2,
    targetDepthM: depthM,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'CLOSED',
    torpedoDoorProgress: 0,
    torpedoesRemaining: 8,
    sternTorpedoesRemaining: 2,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(depthM, DEFAULT_SUBMARINE_CONFIG.dive),
    pressure: createPressureState({ depthM }),
  };
}

describe('Phase 1 & 2 — ASDIC active sonar, contact memory & ASW pursuit', () => {
  it('emits discrete spatial ASDIC ping events, builds consecutive-hit confidence and freezes datum on loss', () => {
    const dd: NavalShipState = createGClassDestroyer({
      id: 'dd-asdic',
      positionM: { x: 0, z: -320 },
      headingDeg: 0,
      speedMps: 7.0,
      founderS: 20,
      waypoints: [
        { x: 0, z: 600, speedMps: 7.0 },
        { x: 400, z: 600, speedMps: 7.0 },
      ],
    });
    const percCfg = createPerceptionConfig({ enabled: true, difficulty: 'standard' });
    let ships: readonly NavalShipState[] = [dd];
    let nextPingId = 1;
    const allPings: AsdicPingEvent[] = [];

    // Submarine submerged ahead inside ASDIC forward cone (320 m range, 28 m depth).
    let sub = submergedSub(28, 0, 0);
    for (let step = 1; step <= 85; step++) {
      const res = stepNavalDetection({
        ships,
        submarine: sub,
        torpedoes: [],
        stimuli: EMPTY_WORLD_STIMULI,
        timeS: step * 0.25,
        dtS: 0.25,
        perceptionConfig: percCfg,
        aiConfig: DEFAULT_NAVAL_AI_CONFIG,
        nextAsdicPingId: nextPingId,
      });
      ships = res.ships;
      nextPingId = res.nextAsdicPingId;
      allPings.push(...res.asdicPings);
    }

    expect(allPings.length).toBeGreaterThanOrEqual(2);
    expect(allPings.some((p) => p.hitTarget && p.echoStrength > 0.2)).toBe(true);
    const contactBeforeLoss = ships[0]!.contacts?.find((c) => c.contactId === 'submarine');
    expect(contactBeforeLoss).toBeDefined();
    expect(contactBeforeLoss!.consecutiveHits).toBeGreaterThan(1);
    expect(contactBeforeLoss!.confidence).toBeGreaterThan(0.5);
    expect(contactBeforeLoss!.ageS).toBe(0);

    const frozenLastKnown = { ...contactBeforeLoss!.lastKnownPositionM };
    const uncBeforeLoss = contactBeforeLoss!.uncertaintyRadiusM;

    // Move submarine far out of ASDIC cone/range -> contact must freeze lastKnownPositionM (no omniscience!).
    sub = submergedSub(120, 2600, -2400);
    for (let step = 86; step <= 130; step++) {
      const res = stepNavalDetection({
        ships,
        submarine: sub,
        torpedoes: [],
        stimuli: EMPTY_WORLD_STIMULI,
        timeS: step * 0.25,
        dtS: 0.25,
        perceptionConfig: percCfg,
        aiConfig: DEFAULT_NAVAL_AI_CONFIG,
        nextAsdicPingId: nextPingId,
      });
      ships = res.ships;
      nextPingId = res.nextAsdicPingId;
    }

    const lostContact = ships[0]!.contacts?.find((c) => c.contactId === 'submarine');
    expect(lostContact).toBeDefined();
    expect(lostContact!.status).toBe('lost');
    expect(lostContact!.ageS).toBeGreaterThan(3);
    expect(lostContact!.consecutiveHits).toBe(0);
    expect(lostContact!.lastKnownPositionM).toEqual(frozenLastKnown);
    expect(lostContact!.uncertaintyRadiusM).toBeGreaterThan(uncBeforeLoss);
    expect(lostContact!.confidence).toBeLessThan(contactBeforeLoss!.confidence);
  });

  it('tracks smooth ASW states (TRACKING -> ATTACK -> CONTACT_LOST -> REACQUIRE) without 180-deg flip over datum', () => {
    const dd = createGClassDestroyer({
      id: 'dd-hunt',
      positionM: { x: 0, z: -260 },
      headingDeg: 0,
      speedMps: 8.5,
      founderS: 20,
      waypoints: [
        { x: 0, z: 1200, speedMps: 7.5 },
        { x: 800, z: 1200, speedMps: 7.5 },
      ],
    });
    const sim = new Simulation(submergedSub(32, 0, 0), DEFAULT_SUBMARINE_CONFIG, [dd], {
      perception: { enabled: true, difficulty: 'intense' },
    });

    const seenAswStates = new Set<string>();
    let prevHeading = dd.headingDeg;
    let maxHeadingStepDeg = 0;

    for (let i = 0; i < 900; i++) {
      const snap = sim.step(1 / 15);
      const s = snap.ships[0]!;
      if (s.ai?.aswState) seenAswStates.add(s.ai.aswState);
      const delta = Math.abs(shortestHeadingDeltaDeg(prevHeading, s.headingDeg));
      if (delta > maxHeadingStepDeg) maxHeadingStepDeg = delta;
      prevHeading = s.headingDeg;
      if (seenAswStates.has('ATTACK') && i > 260) break;
    }

    // Never instantaneous rotation: angular change per tick respects naval inertia.
    expect(maxHeadingStepDeg).toBeLessThan(2.5);
    expect(seenAswStates.has('ATTACK') || seenAswStates.has('TRACKING')).toBe(true);

    // Force contact loss -> enters CONTACT_LOST first, then transitions to REACQUIRE after dwell.
    sim.step(1 / 15, [{ type: 'debugForceContactLost', shipId: 'dd-hunt' }]);
    expect(sim.snapshot.ships[0]?.ai?.aswState).toBe('CONTACT_LOST');

    for (let i = 0; i < 120; i++) sim.step(1 / 15);
    expect(['REACQUIRE', 'TRACKING', 'ATTACK']).toContain(sim.snapshot.ships[0]?.ai?.aswState);
  });

  it('keeps ASDIC datum ping-gated without peeking live submarine coordinates between pings', () => {
    const dd: NavalShipState = createGClassDestroyer({
      id: 'dd-ping-gate',
      positionM: { x: 0, z: -260 },
      headingDeg: 0,
      speedMps: 6.0,
      founderS: 20,
    });
    const percCfg = createPerceptionConfig({ enabled: true, difficulty: 'standard' });
    let ships: readonly NavalShipState[] = [dd];
    let nextPingId = 1;
    let firstHitStep = -1;
    let datumAfterFirstPing: { x: number; z: number } | null = null;
    let datumBetweenPings: { x: number; z: number } | null = null;
    let trackBetweenPings = false;
    let silentSub = { ...submergedSub(32, 0, 0), speedMps: 0.4, targetSpeedMps: 0.4 };

    for (let step = 1; step <= 60; step++) {
      // Once we get our first ASDIC echo, shift the silent submarine laterally by 35 m
      // between pings to verify the destroyer does NOT track live coordinates until the next ping.
      if (firstHitStep > 0 && step === firstHitStep + 1) {
        silentSub = { ...silentSub, positionM: { x: 35, z: 0 } };
      }
      const res = stepNavalDetection({
        ships,
        submarine: silentSub,
        torpedoes: [],
        stimuli: EMPTY_WORLD_STIMULI,
        timeS: step * 0.25,
        dtS: 0.25,
        perceptionConfig: percCfg,
        aiConfig: DEFAULT_NAVAL_AI_CONFIG,
        nextAsdicPingId: nextPingId,
      });
      ships = res.ships;
      nextPingId = res.nextAsdicPingId;
      const contact = ships[0]!.contacts?.find((c) => c.contactId === 'submarine');
      if (firstHitStep < 0 && res.asdicPings.some((p) => p.hitTarget) && contact) {
        firstHitStep = step;
        datumAfterFirstPing = { ...contact.lastKnownPositionM };
      } else if (
        firstHitStep > 0 &&
        step === firstHitStep + 2 &&
        res.asdicPings.length === 0 &&
        contact
      ) {
        datumBetweenPings = { ...contact.lastKnownPositionM };
        trackBetweenPings = contact.hasSubmergedTrack;
        break;
      }
    }
    expect(firstHitStep).toBeGreaterThan(0);
    expect(datumAfterFirstPing).not.toBeNull();
    expect(datumBetweenPings).toEqual(datumAfterFirstPing);
    expect(trackBetweenPings).toBe(true);
  });

  it('forces a critically propulsion-damaged destroyer to DISENGAGE instead of chasing at full speed', () => {
    const damagedDd: NavalShipState = {
      ...createGClassDestroyer({
        id: 'dd-crippled',
        positionM: { x: 0, z: -260 },
        headingDeg: 0,
        speedMps: 7.0,
        founderS: 20,
      }),
      artilleryDamage: {
        zoneIntegrity: {
          waterline: 0.7,
          machinery: 0.2,
          deck: 0.8,
          superstructure: 0.8,
          bow: 0.9,
          stern: 0.9,
        },
        shellHits: 4,
        fireIntensity: 0.4,
        floodingRateMps: 0.02,
        floodingSide: 0.2,
        propulsionFactor: 0.22,
        lastZone: 'machinery',
      },
    };
    const sim = new Simulation(submergedSub(30, 0, 0), DEFAULT_SUBMARINE_CONFIG, [damagedDd], {
      perception: { enabled: true, difficulty: 'intense' },
    });
    for (let i = 0; i < 60; i++) sim.step(0.2);
    const ship = sim.snapshot.ships[0]!;
    expect(ship.ai?.aswState).toBe('DISENGAGE');
    expect(ship.speedMps).toBeLessThan(6.5);
  });
});

describe('Phase 3 & 4 — Continuous radial damage, selective faults, deduplication & depth plumes', () => {
  it('evaluates smooth monotonic radial curves separating structural, component, physical and audiovisual zones', () => {
    const d5 = evaluateDepthChargeRadialEffects({ distance3DM: 5 });
    const d18 = evaluateDepthChargeRadialEffects({ distance3DM: 18 });
    const d35 = evaluateDepthChargeRadialEffects({ distance3DM: 35 });
    const d50 = evaluateDepthChargeRadialEffects({ distance3DM: 50 });
    const d80 = evaluateDepthChargeRadialEffects({ distance3DM: 80 });
    const d150 = evaluateDepthChargeRadialEffects({ distance3DM: 150 });

    // Monotonic decrease with distance (no step jumps).
    expect(d5.structuralDamage).toBeGreaterThan(d18.structuralDamage);
    expect(d18.structuralDamage).toBeGreaterThan(d35.structuralDamage);
    expect(d35.structuralDamage).toBeGreaterThan(0);
    expect(d50.structuralDamage).toBe(0);

    // Beyond structural zone, component shock still reaches moderately close blasts.
    expect(d50.componentShock).toBeGreaterThan(0);
    expect(d80.componentShock).toBe(0);

    // Beyond component zone, physical impulse still rocks the submarine.
    expect(d80.physicalImpulse).toBeGreaterThan(0);

    // Farther out, detonation is audible/felt visually with zero hull or subsystem damage.
    expect(d150.structuralDamage).toBe(0);
    expect(d150.componentShock).toBe(0);
    expect(d150.physicalImpulse).toBe(0);
    expect(d150.audiovisualIntensity).toBeGreaterThan(0.05);

    // Previously damaged hull & worn affected systems exhibit higher shock vulnerability.
    const damaged = evaluateDepthChargeRadialEffects({
      distance3DM: 18,
      hullIntegrity: 0.45,
      accumulatedCombatDamage: 0.4,
    });
    const wornSystems = evaluateDepthChargeRadialEffects({
      distance3DM: 18,
      hullIntegrity: 0.45,
      accumulatedCombatDamage: 0.4,
      affectedSystemWear: 0.8,
    });
    expect(damaged.structuralDamage).toBeGreaterThan(d18.structuralDamage);
    expect(wornSystems.structuralDamage).toBeGreaterThan(damaged.structuralDamage);
    expect(wornSystems.componentShock).toBeGreaterThan(damaged.componentShock);
  });

  it('routes physical blast yaw/sway smoothly through steering inertia and applies flooding stability & periscope lockout', () => {
    const sim = new Simulation(
      { ...submergedSub(32, 0, 0), periscopeRaised: true, periscopeExtension: 1 },
      DEFAULT_SUBMARINE_CONFIG,
      [],
    );
    const headingBefore = sim.snapshot.submarine.headingDeg;
    // Detonate close to starboard -> physical impulse enters steering yawRate/sway without instant heading jump.
    sim.step(1 / 15, [
      { type: 'debugDepthCharge', action: 'detonateNear', triggerDepthM: 32, offsetM: 18 },
    ]);
    let detSnap = sim.snapshot;
    for (let i = 0; i < 6; i++) {
      detSnap = sim.step(1 / 15);
      if (detSnap.depthChargeEvents?.some((e) => e.kind === 'detonation')) break;
    }
    expect(detSnap.depthChargeEvents?.some((e) => e.kind === 'detonation')).toBe(true);
    expect(
      Math.abs(shortestHeadingDeltaDeg(headingBefore, detSnap.submarine.headingDeg)),
    ).toBeLessThan(0.5);
    expect(Math.abs(detSnap.submarine.steering?.swayMps ?? 0)).toBeGreaterThan(0.05);
    expect(Math.abs(detSnap.submarine.dive.rollRateDegPerS)).toBeGreaterThan(0.4);

    // Critical flooding/hull state induces restrained observable list/trim bias while keeping control finite.
    sim.step(1 / 15, [{ type: 'debugSubmarineDamage', action: 'critical' }]);
    for (let i = 0; i < 60; i++) sim.step(1 / 15);
    expect(Math.abs(sim.snapshot.submarine.dive.rollDeg)).toBeGreaterThan(1.5);
    expect(Math.abs(sim.snapshot.submarine.dive.rollDeg)).toBeLessThan(16);
    expect(sim.snapshot.submarine.dive.pitchDeg).toBeGreaterThan(1.0);

    // Knocking out periscopes blocks periscope station access and retracts the raised mast automatically.
    sim.step(1 / 15, [
      { type: 'debugSubmarineDamage', action: 'subsystem', subsystem: 'periscopes', delta: 0.95 },
    ]);
    expect(stationAvailability('periscope', sim.snapshot).available).toBe(false);
    expect(sim.snapshot.submarine.periscopeRaised).toBe(false);
    const extBefore = sim.snapshot.submarine.periscopeExtension;
    for (let i = 0; i < 15; i++) sim.step(1 / 15);
    expect(sim.snapshot.submarine.periscopeExtension).toBeLessThan(extBefore);
    expect(
      applyDirectSubsystemDamage(INTACT_SUBMARINE_DAMAGE, 'periscopes', 0.95, 1).subsystems
        .periscopes.status,
    ).toBe('inoperative');
  });

  it('applies tiered localized faults without indiscriminately breaking all subsystems on minor blasts', () => {
    // Minor shock: should NOT cause flooding or knock out engines/rudders/periscopes.
    const minor = applySubmarineDepthChargeBlast({
      damage: undefined,
      pressure: createPressureState({ depthM: 35 }),
      shockFactor: 0.18,
      hullDamage: 0,
      localZ: 0,
      timeS: 10,
    });
    expect(minor.floodingAdded).toBe(0);
    expect(minor.damage.subsystems.dieselEngines.health).toBe(1);
    expect(minor.damage.subsystems.rudders.health).toBe(1);
    expect(minor.damage.subsystems.periscopes.health).toBe(1);
    expect(minor.damage.instrumentFlickerS ?? 0).toBeGreaterThan(0);

    // Moderate stern blast: affects stern rudders/motors rather than bow torpedo tubes.
    const sternMod = applySubmarineDepthChargeBlast({
      damage: undefined,
      pressure: createPressureState({ depthM: 35 }),
      shockFactor: 0.42,
      hullDamage: 0.04,
      localZ: -18,
      timeS: 12,
    });
    expect(sternMod.damage.subsystems.rudders.health).toBeLessThan(1);
    expect(sternMod.damage.subsystems.torpedoTubes.health).toBe(1);
  });

  it('never duplicates damage across simultaneous or already-detonated depth charges', () => {
    const sub = submergedSub(30, 0, 0);
    const charge: DepthChargeState = {
      ...createDeployedDepthCharge({
        id: 77,
        shipId: 'dd-1',
        positionM: { x: 8, z: 0 },
        headingDeg: 0,
        shipSpeedMps: 0,
        triggerDepthM: 30,
        launchMode: 'sternRail',
        timeS: 0,
      }),
      state: 'ACTIVE',
      depthM: 29.9,
      velocityMps: { x: 0, y: 3.2, z: 0 },
    };

    // Pass the same charge id twice to verify deduplication guard.
    const res1 = stepDepthCharges(
      {
        racks: [],
        charges: [charge, charge],
        events: [],
        ships: [],
        submarine: sub,
        bathymetry: DEFAULT_BATHYMETRY_CONFIG,
        timeS: 5,
        dtS: 0.1,
        nextChargeId: 80,
        nextEventId: 1,
      },
      DEFAULT_DEPTH_CHARGE_CONFIG,
    );

    const singleRef = evaluateDepthChargeRadialEffects({ distance3DM: 8 });
    expect(res1.submarineDamage).toBeCloseTo(singleRef.structuralDamage, 5);
    expect(res1.submarineBlastImpulses).toHaveLength(1);

    // Stepping again purges DETONATED charges with zero further damage.
    const res2 = stepDepthCharges(
      {
        racks: [],
        charges: res1.charges,
        events: res1.events,
        ships: [],
        submarine: sub,
        bathymetry: DEFAULT_BATHYMETRY_CONFIG,
        timeS: 5.1,
        dtS: 0.1,
        nextChargeId: res1.nextChargeId,
        nextEventId: res1.nextEventId,
      },
      DEFAULT_DEPTH_CHARGE_CONFIG,
    );
    expect(res2.submarineDamage).toBe(0);
    expect(res2.charges).toHaveLength(0);
  });

  it('scales water column height, jets, delay and foam smoothly by detonation depth and seed', () => {
    const shallow = resolveDepthChargeExplosionProfile(
      18,
      1,
      101,
      DEFAULT_DEPTH_CHARGE_PLUME_CONFIG,
    );
    const medium = resolveDepthChargeExplosionProfile(
      44,
      1,
      101,
      DEFAULT_DEPTH_CHARGE_PLUME_CONFIG,
    );
    const deep = resolveDepthChargeExplosionProfile(90, 1, 101, DEFAULT_DEPTH_CHARGE_PLUME_CONFIG);
    const altSeed = resolveDepthChargeExplosionProfile(
      18,
      1,
      419,
      DEFAULT_DEPTH_CHARGE_PLUME_CONFIG,
    );

    // Shallow has towering column + branching jets + rapid surface emergence.
    expect(shallow.columnApexM).toBeGreaterThan(22);
    expect(shallow.jetCount).toBeGreaterThanOrEqual(2);
    expect(shallow.vaporSkirtScale).toBeGreaterThan(0.5);

    // Medium has longer rise delay & shorter column than shallow.
    expect(medium.surfaceDelayS).toBeGreaterThan(shallow.surfaceDelayS);
    expect(medium.columnApexM).toBeLessThan(shallow.columnApexM);

    // Deep does NOT create a giant column; produces delayed boil/foam & intense underwater gas cloud.
    expect(deep.surfaceDelayS).toBeGreaterThan(medium.surfaceDelayS);
    expect(deep.columnApexM).toBe(0);
    expect(deep.domeApexM).toBeGreaterThan(0);
    expect(deep.underwaterGasScale).toBeGreaterThan(shallow.underwaterGasScale);

    // Distinct seeds produce distinct silhouettes (no identical columns).
    expect(altSeed.columnApexM).not.toBeCloseTo(shallow.columnApexM, 3);
    expect(altSeed.coreLeanX).not.toBeCloseTo(shallow.coreLeanX, 3);
  });
});

describe('Phase 4 & 5 — ASDIC spatial audio, accessibility reduced motion & debug telemetry', () => {
  it('spatializes ASDIC pings on dedicated bus, distinguishes perspectives, caps voices and exposes slots', () => {
    class FakeParam {
      value = 0;
    }
    class FakeNode {
      connect = vi.fn<(target: unknown) => void>();
      disconnect = vi.fn<() => void>();
    }
    class FakeSource extends FakeNode {
      buffer: unknown = null;
      readonly playbackRate = new FakeParam();
      readonly listeners = new EventTarget();
      start = vi.fn<(when?: number) => void>();
      stop = vi.fn<() => void>();
      addEventListener(type: string, cb: () => void) {
        this.listeners.addEventListener(type, cb);
      }
      removeEventListener(type: string, cb: () => void) {
        this.listeners.removeEventListener(type, cb);
      }
    }
    class FakePanner extends FakeNode {
      panningModel = '';
      distanceModel = '';
      refDistance = 1;
      rolloffFactor = 1;
      maxDistance = 0;
      readonly positionX = new FakeParam();
      readonly positionY = new FakeParam();
      readonly positionZ = new FakeParam();
    }
    class FakeFilter extends FakeNode {
      type = '';
      readonly frequency = new FakeParam();
      readonly Q = new FakeParam();
      readonly gain = new FakeParam();
    }
    class FakeGain extends FakeNode {
      readonly gain = new FakeParam();
    }

    const sources: FakeSource[] = [];
    const panners: FakePanner[] = [];
    const filters: FakeFilter[] = [];
    const gains: FakeGain[] = [];
    const fakeCtx = {
      currentTime: 10,
      state: 'running',
      createGain: () => {
        const g = new FakeGain();
        gains.push(g);
        return g;
      },
      createBiquadFilter: () => {
        const f = new FakeFilter();
        filters.push(f);
        return f;
      },
      createPanner: () => {
        const p = new FakePanner();
        panners.push(p);
        return p;
      },
      createBufferSource: () => {
        const s = new FakeSource();
        sources.push(s);
        return s;
      },
      createBuffer: (_c: number, length: number, sampleRate: number) => {
        const data = new Float32Array(length);
        return { length, sampleRate, getChannelData: () => data };
      },
    } as unknown as AudioContext;

    const dest = new FakeNode() as unknown as AudioNode;
    const asdic = new AsdicAudioController(fakeCtx, dest);

    // Slots documented and visible in status; preloadSlots performs zero network requests when null (AC-06).
    expect(ASDIC_AUDIO_SLOTS.pingPrimary).toBeNull();
    expect(asdic.getStatus().every((s) => s.usingMetallicFallback)).toBe(true);
    const xhrSpy = vi.spyOn(window, 'XMLHttpRequest');
    asdic.preloadSlots('/');
    expect(xhrSpy).not.toHaveBeenCalled();
    xhrSpy.mockRestore();

    const ping: AsdicPingEvent = {
      id: 1,
      timeS: 10,
      shipId: 'dd-1',
      positionM: { x: 296, z: 0 },
      headingDeg: 270,
      sweepBearingDeg: 270,
      rangeM: 940,
      cadenceS: 3.2,
      hitTarget: true,
      echoStrength: 0.72,
      pingIntensity: 0.9,
      inActiveHunt: true,
    };

    // Underwater perspective: spatialized at destroyer, delayed by water speed of sound (296/1480 = 0.2s).
    expect(asdic.playPing(ping, { x: 0, y: -25, z: 0, perspective: 'underwater' })).toBe(true);
    const uwGain = gains.at(-1)!.gain.value;
    const uwCut = filters.at(-1)!.frequency.value;
    expect(panners.at(-1)!.positionX.value).toBe(296);
    expect(sources.at(-1)!.start).toHaveBeenCalledWith(expect.closeTo(10 + 296 / 1480, 2));

    // Interior perspective adds a resonant pressure-hull peaking filter (~1340 Hz) and supports external reverb tail.
    const filterCountBeforeInterior = filters.length;
    const fakeReverbBuf = {
      length: 1000,
      sampleRate: 24000,
      getChannelData: () => new Float32Array(1000),
    } as unknown as AudioBuffer;
    asdic.registerBuffer('pingReverbTail', fakeReverbBuf);
    const srcCountBeforeInterior = sources.length;
    expect(
      asdic.playPing({ ...ping, id: 20 }, { x: 0, y: -25, z: 0, perspective: 'interior' }),
    ).toBe(true);
    expect(filters.length).toBe(filterCountBeforeInterior + 2);
    expect(filters.at(-1)!.type).toBe('peaking');
    expect(filters.at(-1)!.frequency.value).toBeCloseTo(1340, 0);
    // Primary + external reverb-tail companion source scheduled at +0.12 s.
    expect(sources.length).toBe(srcCountBeforeInterior + 2);
    expect(sources.at(-1)!.start).toHaveBeenCalledWith(expect.closeTo(10 + 296 / 1480 + 0.12, 2));

    // Above-water perspective: heavily attenuated & muffled compared to underwater.
    expect(
      asdic.playPing({ ...ping, id: 2 }, { x: 0, y: 5, z: 0, perspective: 'aboveWater' }),
    ).toBe(true);
    expect(gains.at(-2)!.gain.value).toBeLessThan(uwGain * 0.25);
    expect(filters.at(-1)!.frequency.value).toBeLessThan(uwCut);

    // Out-of-range ping skipped.
    expect(
      asdic.playPing(
        { ...ping, id: 3, positionM: { x: 5000, z: 0 } },
        { x: 0, y: -20, z: 0, perspective: 'underwater' },
      ),
    ).toBe(false);

    // Voice cap respected.
    for (let i = 4; i < 12; i++) {
      asdic.playPing({ ...ping, id: i }, { x: 0, y: -20, z: 0, perspective: 'underwater' });
    }
    expect(asdic.activeVoices).toBeLessThanOrEqual(ASDIC_AUDIO_CONFIG.maxVoices);

    asdic.dispose();
    expect(asdic.activeVoices).toBe(0);
  });

  it('persists reducedCameraMotion accessibility preference and formats full ASW debug telemetry', () => {
    window.localStorage.clear();
    const store = new UiPreferenceStore(window.localStorage);
    expect(store.value.reducedCameraMotion).toBe(false);
    store.update({ reducedCameraMotion: true });
    expect(readUiPreferences(window.localStorage).reducedCameraMotion).toBe(true);

    const dd = createGClassDestroyer({
      id: 'dd-dbg',
      positionM: { x: 0, z: -300 },
      headingDeg: 0,
      speedMps: 7,
      founderS: 20,
    });
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [dd]);
    sim.step(0.1, [
      { type: 'debugAsdicPing', shipId: 'dd-dbg', hitTarget: true },
      { type: 'debugDepthCharge', action: 'detonateNear', triggerDepthM: 25, offsetM: 12 },
    ]);
    sim.step(0.2);

    const lines = formatNavalAiDebugLines(sim.snapshot, 'dd-dbg', {
      activeParticles: 142,
      simUpdateMs: 0.48,
      renderFrameMs: 4.12,
      fps: 60,
    }).join('\n');

    expect(lines).toContain('ASW:');
    expect(lines).toContain('ASDIC');
    expect(lines).toContain('LastBlast');
    expect(lines).toContain('particles=142');
    expect(lines).toContain('sim=0.48ms');

    // ReportGenerator announces active ASDIC hull-painting pings (throttled after initial prime).
    const gen = new ReportGenerator(DEFAULT_SUBMARINE_CONFIG);
    const reports: Report[] = [];
    const sim2 = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [dd]);
    gen.observe(sim2.snapshot, (r) => reports.push(r));
    sim2.step(0.5, [{ type: 'debugAsdicPing', shipId: 'dd-dbg', hitTarget: true }]);
    gen.observe(sim2.snapshot, (r) => reports.push(r));
    expect(reports.some((r) => r.category === 'alert' && r.message.includes('ASDIC'))).toBe(true);
  });
});
