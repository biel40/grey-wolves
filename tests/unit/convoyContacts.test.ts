import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONVOY_CONTACT_CONFIG,
  DEFAULT_SUBMARINE_CONFIG,
} from '../../src/simulation/config.ts';
import {
  EMPTY_CONVOY_CONTACTS,
  applyRadioConvoyReport,
  deadReckonConvoyPosition,
  stepConvoyContacts,
} from '../../src/simulation/convoyContacts.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import { spawnNavalGroup } from '../../src/simulation/navalGroups.ts';
import type { SubmarineState } from '../../src/simulation/types.ts';

const CFG = DEFAULT_SUBMARINE_CONFIG;
const CCFG = DEFAULT_CONVOY_CONTACT_CONFIG;

function makeSub(overrides: Partial<SubmarineState> = {}): SubmarineState {
  const depthM = overrides.depthM ?? CFG.dive.surfacedDraughtM;
  return {
    positionM: { x: 0, z: 0 },
    headingDeg: 0,
    speedMps: 4,
    depthM,
    targetHeadingDeg: 0,
    targetSpeedMps: 4,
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

function makeConvoy(originX: number, originZ: number) {
  return spawnNavalGroup({
    id: 'convoy-test',
    name: 'HX-99',
    originM: { x: originX, z: originZ },
    headingDeg: 90,
    cruiseSpeedMps: 4,
    route: [{ x: originX + 20000, z: originZ }],
    loop: false,
    startFormed: true,
    members: [
      {
        id: 'm1',
        name: 'SS Freight',
        shipClass: 'merchantCargo',
        role: 'merchant',
        slot: { rightM: 0, forwardM: 0 },
      },
      {
        id: 'e1',
        name: 'HMS Escort',
        shipClass: 'gClassDestroyer',
        role: 'escort',
        slot: { rightM: 400, forwardM: 300 },
      },
    ],
  });
}

describe('convoy contacts (non-omniscient player detection)', () => {
  it('never reveals convoys outside visual sighting range when no radio report exists', () => {
    const { group, ships } = makeConvoy(12000, 0);
    const sub = makeSub();
    const contacts = stepConvoyContacts(
      {
        contacts: EMPTY_CONVOY_CONTACTS,
        groups: [group],
        ships,
        submarine: sub,
        periscopeDepthMaxM: CFG.periscopeDepthMaxM,
        perception: undefined,
        timeS: 10,
      },
      CCFG,
    );
    expect(contacts).toHaveLength(0);
  });

  it('detects a convoy visually when surfaced or at periscope depth with scope raised, never when deep submerged', () => {
    const { group, ships } = makeConvoy(2200, 0);

    // Deep submerged: cannot see surface convoy.
    const deepSub = makeSub({ depthM: 45, periscopeRaised: false, periscopeExtension: 0 });
    const deepContacts = stepConvoyContacts(
      {
        contacts: EMPTY_CONVOY_CONTACTS,
        groups: [group],
        ships,
        submarine: deepSub,
        periscopeDepthMaxM: CFG.periscopeDepthMaxM,
        perception: undefined,
        timeS: 10,
      },
      CCFG,
    );
    expect(deepContacts).toHaveLength(0);

    // Periscope depth with raised periscope: sees the convoy.
    const scopeSub = makeSub({ depthM: 13, periscopeRaised: true, periscopeExtension: 1 });
    const scopeContacts = stepConvoyContacts(
      {
        contacts: EMPTY_CONVOY_CONTACTS,
        groups: [group],
        ships,
        submarine: scopeSub,
        periscopeDepthMaxM: CFG.periscopeDepthMaxM,
        perception: undefined,
        timeS: 15,
      },
      CCFG,
    );
    expect(scopeContacts).toHaveLength(1);
    expect(scopeContacts[0]).toMatchObject({
      id: 'convoy-test',
      name: 'HX-99',
      status: 'detected',
      source: 'visual',
      sightedVesselCount: 2,
      escortsSighted: true,
      uncertaintyRadiusM: CCFG.visualBaseUncertaintyM,
    });
    expect(scopeContacts[0]!.nearestSightedShipDistanceM).toBeGreaterThan(1500);
  });

  it('transitions to lost when visual contact breaks, dead-reckons, grows uncertainty, and recovers on re-sighting', () => {
    const { group, ships } = makeConvoy(2000, 0);
    const surfaced = makeSub();

    // 1. Initial visual sighting at t = 10 s.
    const detected = stepConvoyContacts(
      {
        contacts: EMPTY_CONVOY_CONTACTS,
        groups: [group],
        ships,
        submarine: surfaced,
        periscopeDepthMaxM: CFG.periscopeDepthMaxM,
        perception: undefined,
        timeS: 10,
      },
      CCFG,
    );
    expect(detected[0]?.status).toBe('detected');
    const lastKnown = detected[0]!.lastKnownPositionM;

    // 2. Submarine dives deep: contact becomes lost at t = 20 s and uncertainty expands at t = 120 s.
    // Even if the real convoy secretly turned south, the lost estimate must NOT cheat!
    const turnedShips = ships.map((s) => ({
      ...s,
      positionM: { x: s.positionM.x, z: s.positionM.z - 5000 },
      headingDeg: 180,
    }));
    const deep = makeSub({ depthM: 50 });
    const lostEarly = stepConvoyContacts(
      {
        contacts: detected,
        groups: [group],
        ships: turnedShips,
        submarine: deep,
        periscopeDepthMaxM: CFG.periscopeDepthMaxM,
        perception: undefined,
        timeS: 20,
      },
      CCFG,
    );
    const lostLater = stepConvoyContacts(
      {
        contacts: lostEarly,
        groups: [group],
        ships: turnedShips,
        submarine: deep,
        periscopeDepthMaxM: CFG.periscopeDepthMaxM,
        perception: undefined,
        timeS: 120,
      },
      CCFG,
    );
    expect(lostLater[0]?.status).toBe('lost');
    // Dead-reckoned strictly east (90 deg) from lastKnown, ignoring the unseen southern turn.
    expect(lostLater[0]!.estimatedPositionM.x).toBeGreaterThan(lastKnown.x + 300);
    expect(lostLater[0]!.estimatedPositionM.z).toBeCloseTo(lastKnown.z, 2);
    expect(lostLater[0]!.uncertaintyRadiusM).toBeGreaterThan(lostEarly[0]!.uncertaintyRadiusM);
    expect(lostLater[0]!.nearestSightedShipDistanceM).toBeNull();

    // 3. Submarine resurfaces within visual range of the convoy: contact is recovered!
    const recovered = stepConvoyContacts(
      {
        contacts: lostLater,
        groups: [group],
        ships,
        submarine: surfaced,
        periscopeDepthMaxM: CFG.periscopeDepthMaxM,
        perception: undefined,
        timeS: 130,
      },
      CCFG,
    );
    expect(recovered[0]?.status).toBe('detected');
    expect(recovered[0]?.uncertaintyRadiusM).toBe(CCFG.visualBaseUncertaintyM);
    expect(recovered[0]!.intelVersion).toBeGreaterThan(lostLater[0]!.intelVersion);
  });

  it('registers BdU radio reports without leaking vessel counts or overwriting active visual tracks', () => {
    const afterRadio = applyRadioConvoyReport(
      EMPTY_CONVOY_CONTACTS,
      {
        contactId: 'rockall-convoy',
        name: 'HX 114',
        positionM: { x: 1500, z: -500 },
        courseDeg: 0,
        speedMps: 3.6,
        timeS: 0,
      },
      100,
      CCFG,
    );
    expect(afterRadio).toHaveLength(1);
    expect(afterRadio[0]).toMatchObject({
      id: 'rockall-convoy',
      name: 'HX 114',
      status: 'radio',
      source: 'radio',
      sightedVesselCount: null,
      escortsSighted: null,
    });
    expect(afterRadio[0]!.estimatedPositionM.z).toBeCloseTo(-500 + 360, 1);
    expect(afterRadio[0]!.uncertaintyRadiusM).toBeGreaterThan(CCFG.radioBaseUncertaintyM);

    // Dead reckoning caps at maxDeadReckonAgeS.
    const capped = deadReckonConvoyPosition({ x: 0, z: 0 }, 0, 5, 99999, 600);
    expect(capped.z).toBeCloseTo(3000, 6);
  });
});
