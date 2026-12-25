import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONVOY_AUTOPILOT_CONFIG,
  DEFAULT_SUBMARINE_CONFIG,
} from '../../src/simulation/config.ts';
import {
  computeConvoyInterceptDestination,
  engageConvoyAutopilot,
  stepConvoyAutopilot,
} from '../../src/simulation/convoyAutopilot.ts';
import type { ConvoyContactRecord } from '../../src/simulation/convoyContacts.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import { shortestHeadingDeltaDeg } from '../../src/simulation/math.ts';
import { spawnNavalGroup } from '../../src/simulation/navalGroups.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { SubmarineState } from '../../src/simulation/types.ts';

const CFG = DEFAULT_SUBMARINE_CONFIG;
const ACFG = DEFAULT_CONVOY_AUTOPILOT_CONFIG;
const DT = 1 / 30;

function makeSub(overrides: Partial<SubmarineState> = {}): SubmarineState {
  const depthM = overrides.depthM ?? CFG.dive.surfacedDraughtM;
  return {
    positionM: { x: 0, z: 0 },
    headingDeg: 0,
    speedMps: 6,
    depthM,
    targetHeadingDeg: 0,
    targetSpeedMps: 6,
    targetDepthM: depthM > CFG.dive.surfacedDraughtM ? depthM : 0,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'CLOSED',
    torpedoDoorProgress: 0,
    torpedoesRemaining: CFG.initialTorpedoes,
    sternTorpedoesRemaining: CFG.initialSternTorpedoes,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(depthM, CFG.dive),
    ...overrides,
  };
}

function makeContact(overrides: Partial<ConvoyContactRecord> = {}): ConvoyContactRecord {
  return {
    id: 'convoy-1',
    name: 'HX-42',
    status: 'detected',
    source: 'visual',
    lastKnownPositionM: { x: 4000, z: 0 },
    estimatedCourseDeg: 0,
    estimatedSpeedMps: 3.5,
    lastDetectedTimeS: 0,
    estimatedPositionM: { x: 4000, z: 0 },
    uncertaintyRadiusM: 180,
    sightedVesselCount: 3,
    escortsSighted: true,
    nearestSightedShipDistanceM: 3800,
    intelVersion: 1,
    ...overrides,
  };
}

describe('convoy autopilot (pure service)', () => {
  it('computes a leading intercept destination with safe standoff outside a moving convoy', () => {
    const contact = makeContact({
      estimatedPositionM: { x: 4000, z: 0 },
      estimatedCourseDeg: 0, // sailing north (+Z)
      estimatedSpeedMps: 3.5,
    });
    const dest = computeConvoyInterceptDestination({ x: 0, z: 0 }, 7, contact, ACFG);
    // Leads north of the convoy's current Z=0 position and stays short of X=4000 by standoff.
    expect(dest.z).toBeGreaterThan(200);
    const distFromPredictedCenter = Math.hypot(dest.x - 4000, dest.z - 0);
    expect(distFromPredictedCenter).toBeGreaterThan(0);
    expect(dest.x).toBeLessThan(4000);
  });

  it('throttles periodic recalculations instead of recomputing on every tick unless intel changes', () => {
    const contact = makeContact();
    const state = engageConvoyAutopilot(contact, { x: 0, z: 0 }, 6, 0, ACFG);
    expect(state.lastRecalcTimeS).toBe(0);

    // Next tick (t = 1 s < recalculateIntervalS): does not recalculate.
    const movedContact = makeContact({ estimatedPositionM: { x: 4000, z: 3.5 } });
    const step1 = stepConvoyAutopilot(
      {
        state,
        contacts: [movedContact],
        submarinePosM: { x: 6, z: 0 },
        submarineSpeedMps: 6,
        submarineImploded: false,
        timeS: 1.0,
      },
      ACFG,
    );
    expect(step1.state.lastRecalcTimeS).toBe(0);

    // After recalculateIntervalS (t = 3.5 s): recalculates.
    const step2 = stepConvoyAutopilot(
      {
        state: step1.state,
        contacts: [makeContact({ estimatedPositionM: { x: 4000, z: 500 } })],
        submarinePosM: { x: 20, z: 0 },
        submarineSpeedMps: 6,
        submarineImploded: false,
        timeS: ACFG.recalculateIntervalS + 0.5,
      },
      ACFG,
    );
    expect(step2.state.lastRecalcTimeS).toBe(ACFG.recalculateIntervalS + 0.5);

    // Fresh intel version triggers immediate recalculation even before interval expires.
    const step3 = stepConvoyAutopilot(
      {
        state: step2.state,
        contacts: [makeContact({ estimatedPositionM: { x: 3500, z: 900 }, intelVersion: 2 })],
        submarinePosM: { x: 25, z: 0 },
        submarineSpeedMps: 6,
        submarineImploded: false,
        timeS: step2.state.lastRecalcTimeS + 0.2,
      },
      ACFG,
    );
    expect(step3.state.lastRecalcTimeS).toBeCloseTo(step2.state.lastRecalcTimeS + 0.2, 6);
  });

  it('disengages safely at vesselSafetyClearanceM so it never drives into convoy ships', () => {
    const contact = makeContact({
      status: 'detected',
      estimatedPositionM: { x: 1500, z: 0 },
      nearestSightedShipDistanceM: ACFG.vesselSafetyClearanceM - 10,
    });
    const state = engageConvoyAutopilot(contact, { x: 0, z: 0 }, 6, 0, ACFG);
    const res = stepConvoyAutopilot(
      {
        state,
        contacts: [contact],
        submarinePosM: { x: 0, z: 0 },
        submarineSpeedMps: 6,
        submarineImploded: false,
        timeS: 1,
      },
      ACFG,
    );
    expect(res.state.status).toBe('arrived');
    expect(res.headingDeg).toBeNull();
  });

  it('reports reachedEstimateNoContact when reaching a lost convoy datum without regaining contact', () => {
    const lost = makeContact({
      status: 'lost',
      estimatedPositionM: { x: 300, z: 0 },
      nearestSightedShipDistanceM: null,
    });
    const state = engageConvoyAutopilot(lost, { x: 0, z: 0 }, 6, 0, ACFG);
    const res = stepConvoyAutopilot(
      {
        state,
        contacts: [lost],
        submarinePosM: { x: 0, z: 0 },
        submarineSpeedMps: 6,
        submarineImploded: false,
        timeS: 1,
      },
      ACFG,
    );
    expect(res.state.status).toBe('reachedEstimateNoContact');
    expect(res.headingDeg).toBeNull();
  });
});

describe('convoy autopilot integrated in Simulation', () => {
  it('steers physically toward a moving convoy, preserves player depth/speed, and disengages safely on arrival', () => {
    const { group, ships } = spawnNavalGroup({
      id: 'any-mission-convoy',
      name: 'SC 22',
      originM: { x: 2600, z: -300 },
      headingDeg: 0,
      cruiseSpeedMps: 3.2,
      route: [{ x: 2600, z: 20000 }],
      loop: false,
      startFormed: true,
      members: [
        {
          id: 'm1',
          name: 'SS Cargo',
          shipClass: 'merchantCargo',
          role: 'merchant',
          slot: { rightM: 0, forwardM: 0 },
        },
        {
          id: 'e1',
          name: 'HMS Screen',
          shipClass: 'gClassDestroyer',
          role: 'escort',
          slot: { rightM: 400, forwardM: 250 },
        },
      ],
    });

    const sub = makeSub({
      positionM: { x: 0, z: 1200 },
      headingDeg: 90,
      depthM: 13,
      targetDepthM: 13,
      periscopeRaised: true,
      periscopeExtension: 1,
    });
    const sim = new Simulation(sub, CFG, ships, { groups: [group] });
    // Set player engine order and target depth before engaging autopilot.
    sim.step(DT, [
      { type: 'setEngineOrder', order: 'aheadFlank' },
      { type: 'setDepth', depthM: 13 },
    ]);
    // Convoy is within visual periscope range -> detected!
    expect(sim.snapshot.convoyContacts?.some((c) => c.id === 'any-mission-convoy')).toBe(true);

    // Engage convoy autopilot.
    sim.step(DT, [{ type: 'engageConvoyAutopilot', contactId: 'any-mission-convoy' }]);
    expect(sim.snapshot.submarine.convoyAutopilot?.status).toBe('active');

    let arrived = false;
    let maxStepDist = 0;
    let maxYawStep = 0;
    let minShipDist = Infinity;
    let prev = sim.snapshot.submarine;

    for (let i = 0; i < 600 * 30; i++) {
      const snap = sim.step(DT);
      const cur = snap.submarine;
      // Autopilot must NEVER alter player's engine order or depth order!
      expect(cur.propulsion?.engineOrder).toBe('aheadFlank');
      expect(cur.targetDepthM).toBe(13);

      maxStepDist = Math.max(
        maxStepDist,
        Math.hypot(cur.positionM.x - prev.positionM.x, cur.positionM.z - prev.positionM.z),
      );
      maxYawStep = Math.max(
        maxYawStep,
        Math.abs(shortestHeadingDeltaDeg(prev.headingDeg, cur.headingDeg)),
      );
      for (const ship of snap.ships) {
        const d = Math.hypot(
          ship.positionM.x - cur.positionM.x,
          ship.positionM.z - cur.positionM.z,
        );
        if (d < minShipDist) minShipDist = d;
      }
      prev = cur;
      if (cur.convoyAutopilot?.status === 'arrived') {
        arrived = true;
        break;
      }
    }

    expect(arrived).toBe(true);
    // Physical navigation bounds: no teleportation, realistic turning rate, zero collision with ships!
    expect(maxStepDist).toBeLessThanOrEqual(CFG.maxSpeedSurfacedMps * DT * 1.05);
    expect(maxYawStep).toBeLessThan(5 * DT);
    expect(minShipDist).toBeGreaterThanOrEqual(ACFG.vesselSafetyClearanceM - 30);
    // Course held after arrival.
    expect(sim.snapshot.submarine.targetHeadingDeg).toBeCloseTo(
      sim.snapshot.submarine.headingDeg,
      1,
    );
  });

  it('cancels convoy autopilot immediately on manual heading or manual rudder intervention', () => {
    const sim = new Simulation(makeSub(), CFG, []);
    sim.step(DT, [
      {
        type: 'reportConvoyContact',
        contactId: 'c-radio',
        name: 'ON 18',
        positionM: { x: 4000, z: 3000 },
        courseDeg: 270,
        speedMps: 3.5,
        timeS: 0,
      },
      { type: 'engageConvoyAutopilot', contactId: 'c-radio' },
    ]);
    expect(sim.snapshot.submarine.convoyAutopilot?.status).toBe('active');

    // Manual course change cancels autopilot immediately.
    sim.step(DT, [{ type: 'setHeading', headingDeg: 215 }]);
    expect(sim.snapshot.submarine.convoyAutopilot?.status).toBe('cancelled');
    expect(sim.snapshot.submarine.targetHeadingDeg).toBe(215);

    // Re-engage, then test direct manual rudder override.
    sim.step(DT, [{ type: 'engageConvoyAutopilot', contactId: 'c-radio' }]);
    expect(sim.snapshot.submarine.convoyAutopilot?.status).toBe('active');
    sim.step(DT, [{ type: 'setRudder', rudderDeg: -15 }]);
    expect(sim.snapshot.submarine.convoyAutopilot?.status).toBe('cancelled');
    expect(sim.snapshot.submarine.steering?.mode).toBe('manual');

    // Ignores attempts to engage autopilot on an unknown / undetected convoy id.
    sim.step(DT, [{ type: 'engageConvoyAutopilot', contactId: 'secret-hidden-convoy' }]);
    expect(sim.snapshot.submarine.convoyAutopilot?.status).toBe('cancelled');
  });

  it('keeps speed/depth manual changes compatible without cancelling convoy autopilot', () => {
    const sim = new Simulation(makeSub(), CFG, []);
    sim.step(DT, [
      {
        type: 'reportConvoyContact',
        contactId: 'c-radio',
        name: 'ON 18',
        positionM: { x: 5000, z: 5000 },
        courseDeg: 0,
        speedMps: 3.5,
        timeS: 0,
      },
      { type: 'engageConvoyAutopilot', contactId: 'c-radio' },
    ]);
    sim.step(DT, [
      { type: 'setEngineOrder', order: 'aheadSlow' },
      { type: 'setDepth', depthM: 25 },
    ]);
    expect(sim.snapshot.submarine.convoyAutopilot?.status).toBe('active');
    expect(sim.snapshot.submarine.propulsion?.engineOrder).toBe('aheadSlow');
    expect(sim.snapshot.submarine.targetDepthM).toBe(25);
  });

  it('handles loss and recovery of contact mid-transit, updating the route on reacquisition', () => {
    const { group, ships } = spawnNavalGroup({
      id: 'loss-recover-convoy',
      name: 'HX 88',
      originM: { x: 2400, z: -200 },
      headingDeg: 0,
      cruiseSpeedMps: 3.0,
      route: [{ x: 2400, z: 18000 }],
      loop: false,
      startFormed: true,
      members: [
        {
          id: 'm1',
          name: 'SS Liner',
          shipClass: 'merchantCargo',
          role: 'merchant',
          slot: { rightM: 0, forwardM: 0 },
        },
      ],
    });
    const sub = makeSub({
      positionM: { x: 0, z: 600 },
      headingDeg: 90,
      depthM: CFG.dive.surfacedDraughtM,
      targetDepthM: 0,
    });
    const sim = new Simulation(sub, CFG, ships, { groups: [group] });
    sim.step(DT, [
      { type: 'setEngineOrder', order: 'aheadFull' },
      { type: 'engageConvoyAutopilot', contactId: 'loss-recover-convoy' },
    ]);
    expect(sim.snapshot.submarine.convoyAutopilot?.contactStatus).toBe('detected');

    // Dive deep -> visual contact is lost while autopilot continues on dead-reckoned estimate.
    sim.step(DT, [{ type: 'setDepth', depthM: 45, emergency: true }]);
    for (let i = 0; i < 40 * 30; i++) sim.step(DT);
    const lostContact = sim.snapshot.convoyContacts?.find((c) => c.id === 'loss-recover-convoy');
    expect(lostContact?.status).toBe('lost');
    expect(lostContact!.uncertaintyRadiusM).toBeGreaterThan(ACFG.contacts.lostBaseUncertaintyM);
    expect(sim.snapshot.submarine.convoyAutopilot?.status).toBe('active');
    expect(sim.snapshot.submarine.convoyAutopilot?.contactWasLost).toBe(true);

    // Return to periscope depth and raise periscope -> contact recovered & route refreshed!
    sim.step(DT, [
      { type: 'setDepth', depthM: 13 },
      { type: 'setPeriscope', raised: true },
    ]);
    let recovered = false;
    for (let i = 0; i < 120 * 30; i++) {
      const snap = sim.step(DT);
      if ((snap.submarine.convoyAutopilot?.lastRecoveredTimeS ?? 0) > 0) {
        recovered = true;
        break;
      }
    }
    expect(recovered).toBe(true);
    expect(sim.snapshot.convoyContacts?.find((c) => c.id === 'loss-recover-convoy')?.status).toBe(
      'detected',
    );
  });

  it('notifies and disengages when reaching last estimated datum without recovering contact', () => {
    // Radio report at (1200, 0) stationary, while no actual convoy ships are present there.
    const sub = makeSub({
      positionM: { x: 0, z: 0 },
      headingDeg: 90,
      speedMps: 6,
    });
    const sim = new Simulation(sub, CFG, []);
    sim.step(DT, [
      { type: 'setEngineOrder', order: 'aheadFull' },
      {
        type: 'reportConvoyContact',
        contactId: 'ghost-convoy',
        name: 'HX 00',
        positionM: { x: 1400, z: 0 },
        courseDeg: 0,
        speedMps: 0,
        timeS: 0,
      },
      { type: 'engageConvoyAutopilot', contactId: 'ghost-convoy' },
    ]);
    let reachedNoContact = false;
    for (let i = 0; i < 300 * 30; i++) {
      const snap = sim.step(DT);
      if (snap.submarine.convoyAutopilot?.status === 'reachedEstimateNoContact') {
        reachedNoContact = true;
        break;
      }
    }
    expect(reachedNoContact).toBe(true);
  });
});
