// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { setLocale } from '../../src/i18n/index.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { stepDepthCharges, syncDepthChargeRacks } from '../../src/simulation/depthCharges.ts';
import { shipCanFight } from '../../src/simulation/navalArtillery.ts';
import { stepNavalDetection } from '../../src/simulation/navalDetection.ts';
import { EMPTY_WORLD_STIMULI } from '../../src/simulation/navalStimuli.ts';
import { createPerceptionConfig } from '../../src/simulation/vesselPerception.ts';
import {
  applyShipHit,
  createGClassDestroyer,
  createMerchantShip,
  stepShips,
  tallySinkings,
} from '../../src/simulation/ships.ts';
import { shipSurvivalStateOf, structureMetricsOf } from '../../src/simulation/shipStructure.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { NavalShipState } from '../../src/simulation/types.ts';
import { G_CLASS_DESTROYER_STRUCTURE } from '../../src/simulation/vesselClasses.ts';
import { jointZ } from '../../src/simulation/structuralDamage.ts';
import { NavalContactHud } from '../../src/ui/contactStatusHud.ts';
import { resolveObservedContact } from '../../src/ui/contactStatusModel.ts';
import { ReportGenerator, type Report } from '../../src/ui/reports.ts';
import type { HudView } from '../../src/ui/stationPanels.ts';

const DT = 1 / 30;
const BATHYMETRY = { preset: 'deep', worldSeed: 7, overrideDepthM: 120, reliefScale: 0 } as const;

function stepShip(ship: NavalShipState, seconds: number, t0 = 0): NavalShipState {
  let current = ship;
  const ticks = Math.round(seconds / DT);
  for (let i = 0; i < ticks; i++) {
    current = stepShips([current], DT, { timeS: t0 + i * DT, bathymetry: BATHYMETRY })[0]!;
  }
  return current;
}

describe('naval damage, buoyancy and survival state machine (SH III/IV overhaul)', () => {
  afterEach(() => {
    document.body.replaceChildren();
    setLocale('es');
  });

  it('AC-1: a vessel taking light localized damage enters DAMAGED and survives afloat', () => {
    const merchant = createMerchantShip({
      id: 'm-light',
      positionM: { x: 400, z: 0 },
      headingDeg: 0,
      speedMps: 4.5,
    });
    expect(shipSurvivalStateOf(merchant)).toBe('OPERATIONAL');

    // Bow hit (localized compartment, modest buoyancy share).
    const struck = applyShipHit(merchant, 6, undefined, 0.75, 0, 48, 3.2);
    expect(shipSurvivalStateOf(struck)).toBe('DAMAGED');
    expect(struck.damageState).toBe('damaged');

    const settled = stepShip(struck, 180);
    expect(shipSurvivalStateOf(settled)).toBe('DAMAGED');
    expect(settled.damageState).toBe('damaged');
    expect(structureMetricsOf(settled)!.buoyancyMargin).toBeGreaterThan(0.5);
    expect(settled.hullMotion!.aft.submerged).toBe(false);
  });

  it('AC-2: a vessel with critical damage or lost propulsion stabilizes when reserve buoyancy holds', () => {
    // Destroyer struck squarely in boiler rooms: engines lost (DISABLED), critical damage,
    // yet surviving bulkheads keep positive reserve buoyancy -> never falsely marked DOOMED.
    const dd = createGClassDestroyer({
      id: 'dd-crit',
      positionM: { x: 450, z: 0 },
      headingDeg: 0,
      speedMps: 10,
      waypoints: [{ x: 450, z: 2000 }],
    });
    const struck = applyShipHit(dd, 5, undefined, 1.0, 0, 6.75, 3.2);
    expect(struck.ai?.state).toBe('DISABLED');
    expect(shipSurvivalStateOf(struck)).toBe('CRITICAL');

    const settled = stepShip(struck, 180);
    expect(shipSurvivalStateOf(settled)).toBe('CRITICAL');
    expect(settled.damageState).toBe('damaged');
    expect(settled.speedMps).toBe(0);
    expect(structureMetricsOf(settled)!.immobilized).toBe(true);
    expect(structureMetricsOf(settled)!.buoyancyMargin).toBeGreaterThan(0.15);
    expect(settled.hullMotion!.allSubmerged).toBe(false);

    // Merchant hit in an isolated forward hold (z = 26): heavy list & bow trim (CRITICAL), stabilizes.
    const merchant = createMerchantShip({
      id: 'm-crit',
      positionM: { x: 400, z: 0 },
      headingDeg: 0,
      speedMps: 4.5,
    });
    const mHit = applyShipHit(merchant, 8, undefined, 1.0, 0, 26, 3.2);
    const mSettled = stepShip(mHit, 180);
    expect(shipSurvivalStateOf(mSettled)).toBe('CRITICAL');
    expect(mSettled.damageState).toBe('damaged');
    expect(structureMetricsOf(mSettled)!.buoyancyMargin).toBeGreaterThan(0.3);
    expect(mSettled.hullMotion!.aft.pitchRad).toBeGreaterThan(0.03);
    expect(mSettled.hullMotion!.aft.rollRad).toBeGreaterThan(0.05);
  });

  it('AC-3: a cargo freighter struck by a single devastating amidships torpedo sinks without extra torpedoes', () => {
    const merchant = createMerchantShip({
      id: 'm-doomed',
      positionM: { x: 400, z: 0 },
      headingDeg: 0,
      speedMps: 4.6,
    });
    // Single full-power torpedo right on the engine/boiler bulkhead seam (z = 1.2).
    let current = applyShipHit(merchant, 8, undefined, 1.0, 0, 1.2, 3.2);
    expect(current.hitCount).toBe(1);
    expect(shipSurvivalStateOf(current)).toBe('CRITICAL');

    let sawDoomed = false;
    let t = 0;
    for (let i = 0; i < 30 * 240 && shipSurvivalStateOf(current) !== 'SUNK'; i++) {
      t += DT;
      current = stepShips([current], DT, { timeS: t, bathymetry: BATHYMETRY })[0]!;
      if (shipSurvivalStateOf(current) === 'DOOMED') sawDoomed = true;
    }

    expect(sawDoomed).toBe(true);
    expect(current.hitCount).toBe(1);
    expect(shipSurvivalStateOf(current)).toBe('SUNK');
    expect(current.damageState).toBe('sunk');
    expect(current.speedMps).toBe(0);
    expect(current.hullMotion!.allSubmerged).toBe(true);
  });

  it('AC-4: a destroyer with catastrophic structural damage progressively loses buoyancy and sinks', () => {
    const dd = createGClassDestroyer({
      id: 'dd-catastrophic',
      positionM: { x: 350, z: 0 },
      headingDeg: 0,
      speedMps: 12,
    });
    // Single devastating under-keel torpedo beneath the amidships machinery girder.
    let current = applyShipHit(
      dd,
      0.5,
      undefined,
      1.0,
      0,
      jointZ(G_CLASS_DESTROYER_STRUCTURE, 2),
      4.5,
    );
    expect(shipSurvivalStateOf(current)).toBe('DOOMED');
    expect(current.structure!.brokenJoint).toBe(2);

    const sinkSamples: number[] = [];
    for (let sec = 0; sec < 120 && shipSurvivalStateOf(current) !== 'SUNK'; sec++) {
      current = stepShip(current, 1, sec);
      if (sec % 10 === 0) sinkSamples.push(current.hullMotion!.aft.sinkM);
    }

    expect(sinkSamples.length).toBeGreaterThanOrEqual(2);
    expect(sinkSamples.at(-1)!).toBeGreaterThan(sinkSamples[0]!);
    expect(shipSurvivalStateOf(current)).toBe('SUNK');
    expect(current.hullMotion!.allSubmerged).toBe(true);
  });

  it('AC-5: flooding continues uninterrupted even when the player moves kilometers away with no camera observing', () => {
    const merchant = createMerchantShip({
      id: 'm-distant',
      positionM: { x: 12000, z: 15000 },
      headingDeg: 90,
      speedMps: 4.5,
    });
    const sim = new Simulation(
      TRAINING_SCENARIO.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      [merchant],
      { bathymetry: BATHYMETRY, wreckRetentionS: 300 },
    );
    sim.step(DT, [
      { type: 'debugDamageVessel', shipId: 'm-distant', localX: 8, localZ: 1.2, powerFraction: 1 },
    ]);

    for (let i = 0; i < 30 * 240; i++) {
      sim.step(DT);
      if (sim.snapshot.ships[0]?.damageState === 'sunk') break;
    }

    const finalShip = sim.snapshot.ships[0]!;
    expect(finalShip.damageState).toBe('sunk');
    expect(shipSurvivalStateOf(finalShip)).toBe('SUNK');
    expect(finalShip.hullMotion!.allSubmerged).toBe(true);
  });

  it('AC-6: contextual HUD differentiates Operational/Damaged/Critical/Doomed/Sunk from simulation and comms report transitions without spam', () => {
    setLocale('es');
    const merchant = createMerchantShip({
      id: 'm-hud',
      positionM: { x: 0, z: 600 },
      headingDeg: 90,
      speedMps: 4.2,
    });
    const sim = new Simulation(
      { ...TRAINING_SCENARIO.initialSubmarine, positionM: { x: 0, z: 0 }, headingDeg: 0 },
      DEFAULT_SUBMARINE_CONFIG,
      [merchant],
      { bathymetry: BATHYMETRY, wreckRetentionS: 300 },
    );

    const controller = new AbortController();
    const hud = new NavalContactHud(controller.signal);
    document.body.append(hud.element);
    const view: HudView = {
      cameraMode: 'periscope',
      freeRoamSpeedMps: 0,
      station: 'bridge',
      opticBearingDeg: 0,
      opticPitchDeg: 0,
      magnification: 2,
      binoculars: true,
      quality: 'medium',
      stripInsetPx: 0,
      timeScale: 1,
      cameraPose: { x: 0, y: 6, z: 0, forwardX: 0, forwardY: 0, forwardZ: 1 },
    };

    const reports: Report[] = [];
    const generator = new ReportGenerator(DEFAULT_SUBMARINE_CONFIG);
    generator.observe(sim.snapshot, (r) => reports.push(r));

    // 1. Operational
    hud.update(sim.snapshot, view, false);
    expect(hud.element.hidden).toBe(false);
    expect(hud.element.querySelector('[data-contact="status"]')!.textContent).toBe('Operativo');

    // 2. Light bow hit -> Damaged (no premature critical/sinking reports)
    sim.step(DT, [
      { type: 'debugDamageVessel', shipId: 'm-hud', localX: 8, localZ: 48, powerFraction: 0.7 },
    ]);
    generator.observe(sim.snapshot, (r) => reports.push(r));
    hud.update(sim.snapshot, view, false);
    expect(hud.element.querySelector('[data-contact="status"]')!.textContent).toBe('Dañado');
    expect(reports.map((r) => r.message)).toContain('Impacto confirmado.');
    expect(reports.map((r) => r.message)).not.toContain('El objetivo se está hundiendo.');

    // 3. Devastating amidships hit -> Critical -> Doomed -> Sunk
    sim.step(DT, [
      { type: 'debugDamageVessel', shipId: 'm-hud', localX: 8, localZ: 1.2, powerFraction: 1 },
    ]);
    generator.observe(sim.snapshot, (r) => reports.push(r));

    const seenLabels = new Set<string>();
    for (let i = 0; i < 30 * 220; i++) {
      sim.step(DT);
      generator.observe(sim.snapshot, (r) => reports.push(r));
      hud.update(sim.snapshot, view, false);
      const label = hud.element.querySelector('[data-contact="status"]')!.textContent!;
      seenLabels.add(label);
      if (sim.snapshot.ships[0]?.damageState === 'sunk') break;
    }

    expect(seenLabels.has('Hundimiento irreversible')).toBe(true);
    expect(seenLabels.has('Hundido')).toBe(true);

    // Verify exact required comms messages, each emitted at most once (no spam).
    const msgs = reports.map((r) => r.message);
    expect(msgs.filter((m) => m === 'El objetivo se está hundiendo.')).toHaveLength(1);
    expect(msgs.filter((m) => m === 'Hundimiento confirmado.')).toHaveLength(1);

    // Looking away hides the indicator cleanly.
    const lookingAway = resolveObservedContact({
      ships: sim.snapshot.ships,
      submarine: sim.snapshot.submarine,
      cameraPose: { x: 0, y: 6, z: 0, forwardX: 0, forwardY: 0, forwardZ: -1 },
      station: 'bridge',
      opticsUp: true,
      magnification: 2,
    });
    expect(lookingAway).toBeNull();

    controller.abort();
  });

  it('AC-7: an additional torpedo hit accelerates sinking of an already doomed ship', () => {
    const base = createMerchantShip({
      id: 'm-accel',
      positionM: { x: 400, z: 0 },
      headingDeg: 0,
      speedMps: 4.5,
    });

    // Baseline: 1 devastating torpedo amidships -> measure time to SUNK.
    let single = applyShipHit(base, 8, undefined, 1.0, 0, 1.2, 3.2);
    let singleTimeS = 0;
    for (let i = 0; i < 30 * 240 && single.damageState !== 'sunk'; i++) {
      singleTimeS += DT;
      single = stepShips([single], DT, { timeS: singleTimeS, bathymetry: BATHYMETRY })[0]!;
    }

    // Accelerated: same hit + a 2nd torpedo 15 seconds later.
    let double = applyShipHit(base, 8, undefined, 1.0, 0, 1.2, 3.2);
    double = stepShip(double, 15, 0);
    double = applyShipHit(double, 8, undefined, 1.0, 15, -20, 3.2);
    let doubleTimeS = 15;
    for (let i = 0; i < 30 * 240 && double.damageState !== 'sunk'; i++) {
      doubleTimeS += DT;
      double = stepShips([double], DT, { timeS: doubleTimeS, bathymetry: BATHYMETRY })[0]!;
    }

    expect(single.damageState).toBe('sunk');
    expect(double.damageState).toBe('sunk');
    expect(doubleTimeS).toBeLessThan(singleTimeS - 5);
  });

  it('AC-8: sinking is counted exactly once across afloat->sunk->retired wreck lifecycle', () => {
    const merchant = createMerchantShip({
      id: 'm-tally',
      positionM: { x: 400, z: 0 },
      headingDeg: 0,
    });
    const sim = new Simulation(
      TRAINING_SCENARIO.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      [merchant],
      { bathymetry: { ...BATHYMETRY, overrideDepthM: 55 }, wreckRetentionS: 2 },
    );
    sim.step(DT, [
      { type: 'debugDamageVessel', shipId: 'm-tally', localX: 8, localZ: 1.2, powerFraction: 1 },
      { type: 'debugDamageVessel', shipId: 'm-tally', localX: 8, localZ: 1.2, powerFraction: 1 },
    ]);

    let tallyWhileSunk: ReturnType<typeof tallySinkings> | null = null;
    let tallyAfterRetirement: ReturnType<typeof tallySinkings> | null = null;
    for (let i = 0; i < 30 * 240; i++) {
      sim.step(DT);
      const tally = tallySinkings(sim.snapshot.ships, sim.snapshot.wrecks);
      if (sim.snapshot.ships[0]?.damageState === 'sunk') {
        tallyWhileSunk = tally;
      }
      if ((sim.snapshot.wrecks?.length ?? 0) > 0) {
        tallyAfterRetirement = tally;
        break;
      }
    }

    expect(tallyWhileSunk).toEqual(expect.objectContaining({ sunk: 1, tonnageGrt: 5500 }));
    expect(tallyAfterRetirement).toEqual(expect.objectContaining({ sunk: 1, tonnageGrt: 5500 }));
    const founderingEvents = (sim.snapshot.gameplayEvents ?? []).filter(
      (ev) => ev.kind === 'shipFoundering' && ev.shipId === 'm-tally',
    );
    expect(founderingEvents).toHaveLength(1);
  });

  it('AC-9: sunk vessels stop executing AI, perception, artillery and depth-charge combat logic', () => {
    const dd = createGClassDestroyer({
      id: 'dd-sunk',
      positionM: { x: 300, z: 0 },
      headingDeg: 0,
      speedMps: 10,
      waypoints: [{ x: 300, z: 1200 }],
    });
    let current = applyShipHit(
      dd,
      0.5,
      undefined,
      1.0,
      0,
      jointZ(G_CLASS_DESTROYER_STRUCTURE, 2),
      4.5,
    );
    for (let i = 0; i < 30 * 150 && current.damageState !== 'sunk'; i++) {
      current = stepShips([current], DT, { timeS: i * DT, bathymetry: BATHYMETRY })[0]!;
    }
    expect(current.damageState).toBe('sunk');
    expect(current.ai?.state).toBe('DESTROYED');
    expect(shipCanFight(current)).toBe(false);

    // Advance further: position, heading and AI transition history stay completely frozen.
    const posBefore = current.positionM;
    const transitionsBefore = current.ai!.transitionHistory.length;
    const later = stepShips([current], 1, {
      timeS: 200,
      bathymetry: BATHYMETRY,
      eventsByShipId: new Map([
        ['dd-sunk', [{ kind: 'visualSighting', datumPositionM: { x: 0, z: 0 }, confidence: 1 }]],
      ]),
    })[0]!;
    expect(later.positionM).toEqual(posBefore);
    expect(later.speedMps).toBe(0);
    expect(later.ai!.state).toBe('DESTROYED');
    expect(later.ai!.transitionHistory.length).toBe(transitionsBefore);

    // Detection does not process sensors on sunk vessels.
    const det = stepNavalDetection({
      ships: [later],
      submarine: TRAINING_SCENARIO.initialSubmarine,
      torpedoes: [],
      stimuli: EMPTY_WORLD_STIMULI,
      perceptionConfig: createPerceptionConfig({ enabled: true }),
      timeS: 201,
      dtS: 1,
    });
    expect(det.eventsByShipId.size).toBe(0);

    // Depth-charge racks remain disabled for sunk vessels.
    const racks = syncDepthChargeRacks([], [later]);
    const dc = stepDepthCharges({
      racks,
      charges: [],
      events: [],
      ships: [later],
      submarine: { ...TRAINING_SCENARIO.initialSubmarine, depthM: 30 },
      bathymetry: BATHYMETRY,
      timeS: 202,
      dtS: 1,
      nextChargeId: 1,
      nextEventId: 1,
    });
    expect(dc.charges).toHaveLength(0);
  });

  it('AC-10: intact vessels stay allocation-free and flooding simulation is framerate-independent', () => {
    const intact = [
      createMerchantShip({ id: 'm-intact', positionM: { x: 300, z: 0 }, speedMps: 0 }),
    ];
    expect(stepShips(intact, DT, { timeS: 1, bathymetry: BATHYMETRY })).toBe(intact);

    const runWithDt = (dt: number) => {
      let s = applyShipHit(
        createMerchantShip({ id: 'm-det', positionM: { x: 400, z: 0 }, headingDeg: 0 }),
        8,
        undefined,
        1.0,
        0,
        1.2,
        3.2,
      );
      const steps = Math.round(45 / dt);
      for (let i = 0; i < steps; i++) {
        s = stepShips([s], dt, { timeS: (i + 1) * dt, bathymetry: BATHYMETRY })[0]!;
      }
      return s;
    };

    const at30 = runWithDt(1 / 30);
    const at60 = runWithDt(1 / 60);
    expect(shipSurvivalStateOf(at30)).toBe(shipSurvivalStateOf(at60));
    expect(Math.abs(at30.hullMotion!.aft.sinkM - at60.hullMotion!.aft.sinkM)).toBeLessThan(0.2);
    expect(Math.abs(at30.hullMotion!.aft.rollRad - at60.hullMotion!.aft.rollRad)).toBeLessThan(
      0.02,
    );
  });
});
