import { describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { getSubmarineColliderBoxes } from '../../src/simulation/artilleryProjectiles.ts';
import {
  EMPTY_TARGET_ACQUISITION,
  evaluateDynamicAccuracy,
  stepTargetAcquisition,
  type TargetAcquisitionState,
} from '../../src/simulation/combatAccuracy.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { createGClassDestroyer } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { applySubmarineShellHit } from '../../src/simulation/submarineDamage.ts';
import type { Command, NavalShipState, SubmarineState } from '../../src/simulation/types.ts';
import {
  createPerceptionConfig,
  type PerceptionDifficultyId,
} from '../../src/simulation/vesselPerception.ts';
import { formatNavalAiDebugLines } from '../../src/ui/navalAiDebug.ts';

const DT = 1 / 30;
const CFG = DEFAULT_SUBMARINE_CONFIG;

interface SandboxRunOptions {
  readonly rangeM: number;
  readonly seconds: number;
  readonly subSpeedMps?: number;
  readonly subHeadingDeg?: number;
  readonly evasive?: boolean;
  readonly alarmDive?: boolean;
  readonly ddIntegrity?: number;
  readonly lightingPreset?: string;
  readonly visibilityFactor?: number;
  readonly weather?: 'clear' | 'overcast' | 'haze' | 'fog' | 'squall';
  readonly difficulty?: PerceptionDifficultyId;
}

function runCombatSandbox(opts: SandboxRunOptions) {
  const sub: SubmarineState = {
    ...TRAINING_SCENARIO.initialSubmarine,
    headingDeg: opts.subHeadingDeg ?? 90,
    targetHeadingDeg: opts.subHeadingDeg ?? 90,
    speedMps: opts.subSpeedMps ?? 0,
    targetSpeedMps: opts.subSpeedMps ?? 0,
  };
  const dd = createGClassDestroyer({
    id: 'dd-1',
    positionM: { x: 0, z: opts.rangeM },
    headingDeg: 90,
    speedMps: 0,
    initialIntegrity: opts.ddIntegrity ?? 1,
    initialAiState: 'IDLE',
  });
  const sim = new Simulation(sub, CFG, [dd], {
    perception: {
      enabled: true,
      lightingPreset: opts.lightingPreset ?? 'day',
      visibilityFactor: opts.visibilityFactor ?? 1.0,
      weather: opts.weather ?? 'clear',
      difficulty: opts.difficulty ?? 'standard',
    },
  });

  const initCmds: Command[] = [];
  if (opts.subSpeedMps && opts.subSpeedMps > 0) {
    initCmds.push({ type: 'setSpeed', speedMps: opts.subSpeedMps });
  }
  if (opts.alarmDive) {
    initCmds.push({ type: 'setDepth', depthM: 45, emergency: true });
  }
  let snap = initCmds.length > 0 ? sim.step(DT, initCmds) : sim.snapshot;

  let sankAtS: number | null = null;
  let peakHitProb = 0;
  let hitsWhileSubmerged = 0;
  const seenStages = new Set<string>();
  const steps = Math.round(opts.seconds / DT);

  for (let i = 0; i < steps; i++) {
    const cmds: Command[] = [];
    if (opts.evasive && i % (30 * 7) === 0) {
      cmds.push({ type: 'setRudder', rudderDeg: (i / (30 * 7)) % 2 === 0 ? 30 : -30 });
    }
    snap = sim.step(DT, cmds);
    const bat = snap.artillery?.[0];
    if (bat?.acquisition) seenStages.add(bat.acquisition.stage);
    if (bat?.accuracy && bat.accuracy.hitProbability > peakHitProb) {
      peakHitProb = bat.accuracy.hitProbability;
    }
    if (snap.submarine.depthM > 7.0) {
      const subHitNow = (snap.artilleryEvents ?? []).some(
        (e) => e.kind === 'submarineHit' && e.timeS === snap.timeS,
      );
      if (subHitNow) hitsWhileSubmerged++;
    }
    if (snap.submarine.pressure?.imploded && sankAtS === null) {
      sankAtS = snap.timeS;
      break;
    }
  }

  const battery = snap.artillery?.[0];
  const stats = battery?.stats ?? {
    shotsFired: 0,
    directHits: 0,
    waterImpacts: 0,
    shipHits: 0,
    totalDamageDealt: 0,
  };
  const resolved = stats.directHits + stats.waterImpacts;
  const hitRate = resolved > 0 ? stats.directHits / resolved : 0;

  return {
    snap,
    battery,
    stats,
    hitRate,
    peakHitProb,
    sankAtS,
    hitsWhileSubmerged,
    seenStages,
  };
}

describe('Dynamic destroyer accuracy & progressive target acquisition model', () => {
  it('scales hit probability & dispersion monotonically across distance, visibility, sea state, motion, damage, exposure & difficulty', () => {
    const ddIntact = createGClassDestroyer({
      id: 'dd',
      positionM: { x: 0, z: 400 },
      headingDeg: 90,
      initialIntegrity: 1,
    });
    const ddDamaged: NavalShipState = {
      ...createGClassDestroyer({
        id: 'dd',
        positionM: { x: 0, z: 400 },
        headingDeg: 90,
        initialIntegrity: 0.45,
      }),
      damageListDeg: 11,
    };
    const subStill: SubmarineState = { ...TRAINING_SCENARIO.initialSubmarine, speedMps: 0 };
    const subEvading: SubmarineState = {
      ...TRAINING_SCENARIO.initialSubmarine,
      speedMps: 8.2,
      steering: {
        mode: 'manual',
        rudderOrderDeg: 30,
        rudderAngleDeg: 30,
        yawRateDegPerS: 2.3,
        swayMps: 0.8,
      },
    };
    const lockedAcq: TargetAcquisitionState = {
      stage: 'LOCKED',
      progress: 0.92,
      exposureTimeS: 35,
      timeSinceContactS: 0,
      lastTargetId: 'submarine',
      trackedVelocityMps: { x: 0, z: 0 },
      lastAimM: { x: 0, z: 0 },
    };
    const initialAcq: TargetAcquisitionState = {
      ...lockedAcq,
      stage: 'INITIAL_CONTACT',
      progress: 0.1,
      exposureTimeS: 2,
    };

    const clearDay = createPerceptionConfig({
      enabled: true,
      lightingPreset: 'day',
      visibilityFactor: 1,
      weather: 'clear',
      difficulty: 'standard',
    });
    const fogSquall = createPerceptionConfig({
      enabled: true,
      lightingPreset: 'night',
      visibilityFactor: 0.45,
      weather: 'squall',
      difficulty: 'standard',
    });

    const baseline = evaluateDynamicAccuracy({
      ship: ddIntact,
      submarine: subStill,
      rangeM: 400,
      acquisition: lockedAcq,
      positionKind: 'known',
      perception: clearDay,
    });
    const farRange = evaluateDynamicAccuracy({
      ship: ddIntact,
      submarine: subStill,
      rangeM: 1600,
      acquisition: lockedAcq,
      positionKind: 'known',
      perception: clearDay,
    });
    const initialContact = evaluateDynamicAccuracy({
      ship: ddIntact,
      submarine: subStill,
      rangeM: 400,
      acquisition: initialAcq,
      positionKind: 'known',
      perception: clearDay,
    });
    const poorWeather = evaluateDynamicAccuracy({
      ship: ddIntact,
      submarine: subStill,
      rangeM: 400,
      acquisition: lockedAcq,
      positionKind: 'known',
      perception: fogSquall,
    });
    const evading = evaluateDynamicAccuracy({
      ship: ddIntact,
      submarine: subEvading,
      rangeM: 400,
      acquisition: lockedAcq,
      positionKind: 'known',
      perception: clearDay,
    });
    const damagedAttacker = evaluateDynamicAccuracy({
      ship: ddDamaged,
      submarine: subStill,
      rangeM: 400,
      acquisition: lockedAcq,
      positionKind: 'known',
      perception: clearDay,
    });
    const forgiving = evaluateDynamicAccuracy({
      ship: ddIntact,
      submarine: subStill,
      rangeM: 400,
      acquisition: lockedAcq,
      positionKind: 'known',
      perception: createPerceptionConfig({ ...clearDay, difficulty: 'forgiving' }),
    });
    const intense = evaluateDynamicAccuracy({
      ship: ddIntact,
      submarine: subStill,
      rangeM: 400,
      acquisition: lockedAcq,
      positionKind: 'known',
      perception: createPerceptionConfig({ ...clearDay, difficulty: 'intense' }),
    });

    // High precision close-up on surfaced stationary target, never infallible (<= 0.82).
    expect(baseline.hitProbability).toBeGreaterThan(0.5);
    expect(baseline.hitProbability).toBeLessThanOrEqual(0.82);
    expect(intense.hitProbability).toBeLessThanOrEqual(0.82);

    // Every modeled factor moves dispersion / hit probability in the expected direction.
    expect(baseline.hitProbability).toBeGreaterThan(farRange.hitProbability);
    expect(baseline.sigmaVerticalM).toBeLessThan(farRange.sigmaVerticalM);
    expect(baseline.hitProbability).toBeGreaterThan(initialContact.hitProbability);
    expect(baseline.hitProbability).toBeGreaterThan(poorWeather.hitProbability);
    expect(baseline.hitProbability).toBeGreaterThan(evading.hitProbability);
    expect(baseline.hitProbability).toBeGreaterThan(damagedAttacker.hitProbability);
    expect(intense.sigmaLateralM).toBeLessThan(baseline.sigmaLateralM);
    expect(baseline.sigmaLateralM).toBeLessThan(forgiving.sigmaLateralM);
  });

  it('progresses target acquisition under visual lock and degrades progressively when contact is lost', () => {
    const dd = createGClassDestroyer({ id: 'dd', positionM: { x: 0, z: 420 }, headingDeg: 90 });
    const sub = TRAINING_SCENARIO.initialSubmarine;
    const clear = createPerceptionConfig({
      enabled: true,
      lightingPreset: 'day',
      visibilityFactor: 1,
      weather: 'clear',
    });

    let acq = EMPTY_TARGET_ACQUISITION;
    const stages = new Set<string>();
    for (let i = 0; i < 40; i++) {
      acq = stepTargetAcquisition({
        previous: acq,
        hasVisualLock: true,
        targetId: 'submarine',
        aimM: { x: 0, z: 0 },
        rangeM: 420,
        visualSignal: 0.9,
        ship: dd,
        submarine: sub,
        perception: clear,
        shotsFiredThisTick: i % 6 === 0 ? 1 : 0,
        retargetResetM: 160,
        dtS: 0.5,
      });
      stages.add(acq.stage);
    }

    expect(stages.has('INITIAL_CONTACT')).toBe(true);
    expect(stages.has('BRACKETING')).toBe(true);
    expect(stages.has('TRACKING')).toBe(true);
    expect(acq.stage).toBe('LOCKED');
    const lockedProgress = acq.progress;

    // Losing visual contact degrades acquisition smoothly over several seconds (not instant wipe).
    acq = stepTargetAcquisition({
      previous: acq,
      hasVisualLock: false,
      targetId: null,
      aimM: null,
      rangeM: 420,
      visualSignal: 0,
      ship: dd,
      submarine: sub,
      perception: clear,
      shotsFiredThisTick: 0,
      retargetResetM: 160,
      dtS: 3,
    });
    expect(acq.progress).toBeLessThan(lockedProgress);
    expect(acq.progress).toBeGreaterThan(0.2);

    // Prolonged loss decays all the way back to NONE.
    for (let i = 0; i < 20; i++) {
      acq = stepTargetAcquisition({
        previous: acq,
        hasVisualLock: false,
        targetId: null,
        aimM: null,
        rangeM: 420,
        visualSignal: 0,
        ship: dd,
        submarine: sub,
        perception: clear,
        shotsFiredThisTick: 0,
        retargetResetM: 160,
        dtS: 1,
      });
    }
    expect(acq.stage).toBe('NONE');
    expect(acq.progress).toBe(0);
  });
});

describe('Submarine combat damage consequences', () => {
  it('applies hull loss, flooding, system faults, speed/diving penalties, fires and underwater quenching', () => {
    const subStart: SubmarineState = {
      ...TRAINING_SCENARIO.initialSubmarine,
      speedMps: 0,
    };

    // Hit stern (engines + steering), waterline (heavy flooding + diving) and conning tower (fire + periscope).
    const hit1 = applySubmarineShellHit({
      damage: undefined,
      pressure: undefined,
      baseHullDamage: 0.12,
      shellPower: 1,
      localX: 0,
      localY: 1.0,
      localZ: -20,
      timeS: 1,
      depthM: 4.74,
      positionM: { x: 0, z: 0 },
    });
    expect(hit1.zone).toBe('stern');
    expect(hit1.damage.engines).toBeLessThan(1);
    expect(hit1.damage.steering).toBeLessThan(1);
    expect(hit1.floodingAdded).toBeGreaterThan(0);

    const hit2 = applySubmarineShellHit({
      damage: hit1.damage,
      pressure: undefined,
      baseHullDamage: 0.12,
      shellPower: 1,
      localX: 2.5,
      localY: 0.1,
      localZ: 2,
      timeS: 2,
      depthM: 4.74,
      positionM: { x: 0, z: 0 },
    });
    expect(hit2.zone).toBe('waterline');
    expect(hit2.floodingAdded).toBeGreaterThan(hit1.floodingAdded);
    expect(hit2.damage.diving).toBeLessThan(1);
    expect(hit2.damage.leakRatePerS).toBeGreaterThan(hit1.damage.leakRatePerS);

    const hit3 = applySubmarineShellHit({
      damage: hit2.damage,
      pressure: undefined,
      baseHullDamage: 0.12,
      shellPower: 1,
      localX: 0,
      localY: 3.4,
      localZ: 1.0,
      timeS: 3,
      depthM: 4.74,
      positionM: { x: 0, z: 0 },
    });
    expect(hit3.zone).toBe('conningTower');
    expect(hit3.damage.periscope).toBeLessThan(1);
    expect(hit3.damage.fireIntensity).toBeGreaterThan(0.4);
    expect(hit3.damage.scars).toHaveLength(3);

    // Compare steady surfaced speed & dive speed of intact boat vs combat-damaged boat.
    const intactSim = new Simulation(subStart, CFG);
    const damagedSub: SubmarineState = { ...subStart, damage: hit3.damage };
    const damagedSim = new Simulation(damagedSub, CFG);

    intactSim.step(DT, [{ type: 'setEngineOrder', order: 'aheadFlank' }]);
    damagedSim.step(DT, [{ type: 'setEngineOrder', order: 'aheadFlank' }]);
    for (let i = 0; i < 30 * 45; i++) {
      intactSim.step(DT);
      damagedSim.step(DT);
    }
    expect(damagedSim.snapshot.submarine.speedMps).toBeLessThan(
      intactSim.snapshot.submarine.speedMps * 0.9,
    );

    // Diving underwater quenches topside fires while breach leaks continue to load flooding.
    damagedSim.step(DT, [{ type: 'setDepth', depthM: 35, emergency: true }]);
    for (let i = 0; i < 30 * 28; i++) damagedSim.step(DT);
    expect(damagedSim.snapshot.submarine.depthM).toBeGreaterThan(15);
    expect(damagedSim.snapshot.submarine.damage?.fireIntensity).toBe(0);
    expect(damagedSim.snapshot.submarine.pressure?.flooding ?? 0).toBeGreaterThan(0);
  });
});

describe('Sandbox acceptance scenarios — destroyer combat realism & balance', () => {
  it('1. Stationary surfaced submarine at close range faces severe danger (high hit rate, real damage, sinks if lingering)', () => {
    const clear = runCombatSandbox({ rangeM: 380, seconds: 90, weather: 'clear' });
    expect(clear.stats.shotsFired).toBeGreaterThanOrEqual(8);
    expect(clear.stats.directHits).toBeGreaterThanOrEqual(6);
    expect(clear.hitRate).toBeGreaterThanOrEqual(0.35);
    expect(clear.hitRate).toBeLessThan(0.95);
    expect(clear.sankAtS).not.toBeNull();
    expect(clear.snap.submarine.pressure?.implosion?.cause).toBe('gunfire');
    expect(clear.snap.submarine.damage?.hitCount).toBe(clear.stats.directHits);
    expect(clear.seenStages.has('LOCKED')).toBe(true);

    // Default North Atlantic overcast weather is also genuinely lethal at close range.
    const overcast = runCombatSandbox({
      rangeM: 380,
      seconds: 90,
      lightingPreset: 'overcast',
      visibilityFactor: 0.82,
      weather: 'overcast',
    });
    expect(overcast.stats.directHits).toBeGreaterThanOrEqual(6);
    expect(overcast.sankAtS).not.toBeNull();
  });

  it('2 & 3. Surfaced submarine underway vs evasive manoeuvres: lead tracks movement while evasion delays destruction', () => {
    const stationary = runCombatSandbox({ rangeM: 450, seconds: 90, subSpeedMps: 0 });
    const underway = runCombatSandbox({ rangeM: 450, seconds: 90, subSpeedMps: 7.2 });
    const evasive = runCombatSandbox({
      rangeM: 450,
      seconds: 90,
      subSpeedMps: 7.2,
      evasive: true,
    });

    // Underway surfaced boat still takes serious hits (destroyer leads velocity).
    expect(underway.stats.directHits).toBeGreaterThanOrEqual(4);
    expect(underway.snap.submarine.pressure?.hullIntegrity ?? 1).toBeLessThan(0.5);

    // Stationary boat at 450 m suffers faster destruction than an evading boat.
    const statTime = stationary.sankAtS ?? 999;
    const evasiveTime = evasive.sankAtS ?? 999;
    expect(evasiveTime).toBeGreaterThan(statTime);
    expect(evasive.hitRate).toBeLessThan(stationary.hitRate);
  });

  it('4. Emergency alarm dive saves the submarine and breaks destroyer gunnery cleanly', () => {
    const dive = runCombatSandbox({
      rangeM: 400,
      seconds: 60,
      subSpeedMps: 5.0,
      alarmDive: true,
    });
    expect(dive.hitsWhileSubmerged).toBe(0);
    expect(dive.snap.submarine.pressure?.imploded).toBe(false);
    expect(dive.snap.submarine.depthM).toBeGreaterThan(25);
    expect(dive.battery?.engaged).toBe(false);
    expect(dive.battery?.acquisition?.stage).toBe('NONE');
  });

  it('5. Previously damaged destroyer exhibits noticeably degraded combat accuracy', () => {
    const intact = runCombatSandbox({ rangeM: 380, seconds: 90, ddIntegrity: 1.0 });
    const damaged = runCombatSandbox({ rangeM: 380, seconds: 90, ddIntegrity: 0.45 });

    expect(damaged.hitRate).toBeLessThan(intact.hitRate);
    expect(damaged.peakHitProb).toBeLessThan(intact.peakHitProb);
    expect(damaged.sankAtS ?? 999).toBeGreaterThan(intact.sankAtS ?? 0);
  });

  it('6. Engagements across ranges show coherent distance falloff (380 m > 900 m > 1600 m)', () => {
    const close = runCombatSandbox({ rangeM: 380, seconds: 90 });
    const mid = runCombatSandbox({ rangeM: 900, seconds: 90 });
    const far = runCombatSandbox({ rangeM: 1600, seconds: 90 });

    expect(close.hitRate).toBeGreaterThan(mid.hitRate);
    expect(mid.hitRate).toBeGreaterThan(far.hitRate);
    expect(far.stats.shotsFired).toBeGreaterThan(5);
  });

  it('7. Exposes full combat debug telemetry and consistent 3D submarine colliders', () => {
    const run = runCombatSandbox({ rangeM: 380, seconds: 25 });
    const col = getSubmarineColliderBoxes(run.snap.submarine);
    expect(col.active).toBe(true);
    expect(col.boxes.map((b) => b.part)).toEqual(['hull', 'conningTower', 'external']);

    const debugText = formatNavalAiDebugLines(run.snap, 'dd-1').join('\n');
    expect(debugText).toContain('Target');
    expect(debugText).toContain('Acquisit.');
    expect(debugText).toContain('Accuracy');
    expect(debugText).toContain('pHit=');
    expect(debugText).toContain('CombatStat');
    expect(debugText).toContain('shots=');
    expect(debugText).toContain('directHits=');
    expect(debugText).toContain('waterHits=');
    expect(debugText).toContain('hitRate=');
    expect(debugText).toContain('SubDamage');
    expect(debugText).toContain('collider=EXPOSED(3D)');
  });
});
