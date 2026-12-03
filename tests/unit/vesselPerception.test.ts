import { describe, expect, it } from 'vitest';
import { createPerceptionScenario } from '../../src/gameplay/perceptionScenarios.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { Scenario } from '../../src/gameplay/trainingScenario.ts';
import {
  PERCEPTION_DIFFICULTY_PRESETS,
  visibilityForLightingPreset,
} from '../../src/simulation/vesselPerception.ts';

const DT = 1 / 30;

function startScenario(scenario: Scenario): Simulation {
  return new Simulation(
    scenario.initialSubmarine,
    DEFAULT_SUBMARINE_CONFIG,
    scenario.initialShips,
    {
      ...(scenario.bathymetry ? { bathymetry: scenario.bathymetry } : {}),
      ...(scenario.perception ? { perception: scenario.perception } : {}),
    },
  );
}

function advance(sim: Simulation, seconds: number, dt = DT): void {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) sim.step(dt);
}

describe('abstract enemy perception — awareness buildup, uncertainty & FSM integration', () => {
  it('builds awareness gradually on a surfaced approach, emits uncertain contact, and escalates FSM', () => {
    const scenario = createPerceptionScenario('surfacedApproach', {
      difficulty: 'standard',
      visibilityFactor: visibilityForLightingPreset('day'),
    });
    const sim = startScenario(scenario);

    // Tick 1 must NOT instantaneously snap to TRACKING or ENCOUNTER (no omniscient jump).
    sim.step(DT);
    const first = sim.snapshot.ships[0]!;
    expect(first.perception?.level).toBe('UNAWARE');
    expect(first.perception?.awareness).toBeLessThan(0.05);
    expect(first.ai?.state).toBe('PATROL');

    // Over several seconds, awareness builds through SUSPICIOUS -> ALERTED -> TRACKING.
    const seenLevels = new Set<string>();
    const seenStates = new Set<string>();
    let uncertaintyObserved = false;

    for (let i = 0; i < 30 * 24; i++) {
      sim.step(DT);
      const dd = sim.snapshot.ships[0]!;
      const p = dd.perception;
      if (p) {
        seenLevels.add(p.level);
        if (p.estimatedDatumM && p.uncertaintyRadiusM > 0) {
          // Uncertain contact is never identical to raw true submarine position.
          const errM = Math.hypot(
            p.estimatedDatumM.x - sim.snapshot.submarine.positionM.x,
            p.estimatedDatumM.z - sim.snapshot.submarine.positionM.z,
          );
          if (errM > 5 && errM <= p.uncertaintyRadiusM * 1.15) {
            uncertaintyObserved = true;
          }
        }
      }
      if (dd.ai) seenStates.add(dd.ai.state);
    }

    expect(seenLevels.has('SUSPICIOUS')).toBe(true);
    expect(seenLevels.has('ALERTED')).toBe(true);
    expect(seenLevels.has('TRACKING')).toBe(true);
    expect(seenStates.has('SUSPICIOUS') || seenStates.has('INVESTIGATING')).toBe(true);
    expect(seenStates.has('ENGAGING')).toBe(true);
    expect(uncertaintyObserved).toBe(true);
  });

  it('preserves fairness: deep silent submarine is not omnisciently detected', () => {
    const scenario = createPerceptionScenario('deepSilentEvasion', {
      difficulty: 'standard',
      visibilityFactor: visibilityForLightingPreset('day'),
    });
    const sim = startScenario(scenario);
    advance(sim, 35);

    const dd = sim.snapshot.ships[0]!;
    expect(dd.perception?.visualSignal).toBe(0);
    expect(dd.perception?.level).toBe('UNAWARE');
    expect(dd.perception?.awareness).toBeLessThan(0.15);
    expect(dd.ai?.state).toBe('PATROL');
  });

  it('rewards player evasion: cutting speed & diving breaks contact, freezes datum, expands uncertainty, and loses awareness', () => {
    const scenario = createPerceptionScenario('noisySprintBreak', {
      difficulty: 'standard',
      visibilityFactor: visibilityForLightingPreset('overcast'),
    });
    const sim = startScenario(scenario);

    // Run loud & fast until acoustic cue builds into ALERTED / ALERT.
    advance(sim, 16);
    const alerted = sim.snapshot.ships[0]!;
    expect(alerted.perception?.awareness ?? 0).toBeGreaterThan(0.45);
    expect(['SUSPICIOUS', 'INVESTIGATING', 'ENGAGING']).toContain(alerted.ai?.state);

    // Player reverses course away from the escort, cuts speed to silent stop, and dives deep to 95 m.
    sim.step(DT, [
      { type: 'setHeading', headingDeg: 270 },
      { type: 'setSpeed', speedMps: 0 },
      { type: 'setDepth', depthM: 95 },
    ]);

    // Advance until active signal breaks (`activeChannel === 'none'`) while datum is still remembered.
    // The boat carries its way after the stop order, so silence takes a couple of minutes.
    let brokenSnap = sim.snapshot.ships[0]!;
    for (let i = 0; i < 30 * 180; i++) {
      sim.step(DT);
      brokenSnap = sim.snapshot.ships[0]!;
      if (
        brokenSnap.perception?.activeChannel === 'none' &&
        brokenSnap.perception.estimatedDatumM !== null
      ) {
        break;
      }
    }
    expect(brokenSnap.perception?.activeChannel).toBe('none');
    const frozenDatum = brokenSnap.perception?.estimatedDatumM;
    const uncertaintyAtBreak = brokenSnap.perception?.uncertaintyRadiusM ?? 0;
    const awarenessAtBreak = brokenSnap.perception?.awareness ?? 0;
    expect(frozenDatum).not.toBeNull();

    // Wait past signalHoldGraceS and verify datum stays strictly frozen while uncertainty expands and awareness decays.
    advance(sim, 6);
    const decaying = sim.snapshot.ships[0]!;
    expect(decaying.perception?.activeChannel).toBe('none');
    expect(decaying.perception?.estimatedDatumM).toEqual(frozenDatum);
    expect(decaying.perception?.uncertaintyRadiusM ?? 0).toBeGreaterThan(uncertaintyAtBreak);
    expect(decaying.perception?.awareness ?? 1).toBeLessThan(awarenessAtBreak);

    // Continue silent evasion until awareness dissipates fully -> UNAWARE and FSM stands down.
    advance(sim, 65);
    const cleared = sim.snapshot.ships[0]!;
    expect(cleared.perception?.level).toBe('UNAWARE');
    expect(cleared.perception?.awareness).toBe(0);
    expect(cleared.perception?.estimatedDatumM).toBeNull();
    expect(['SEARCHING', 'RETURNING_TO_PATROL', 'PATROL']).toContain(cleared.ai?.state);
  });

  it('respects configurable difficulty presets and environmental visibility (day vs night)', () => {
    const runAwarenessAt = (
      difficulty: 'forgiving' | 'standard' | 'intense',
      lighting: 'day' | 'night',
      seconds: number,
    ) => {
      const sim = startScenario(
        createPerceptionScenario('surfacedApproach', {
          difficulty,
          visibilityFactor: visibilityForLightingPreset(lighting),
        }),
      );
      advance(sim, seconds);
      return sim.snapshot.ships[0]!.perception!;
    };

    const forgivingDay = runAwarenessAt('forgiving', 'day', 8);
    const standardDay = runAwarenessAt('standard', 'day', 8);
    const intenseDay = runAwarenessAt('intense', 'day', 8);
    const standardNight = runAwarenessAt('standard', 'night', 8);

    expect(PERCEPTION_DIFFICULTY_PRESETS.intense.rangeScale).toBeGreaterThan(
      PERCEPTION_DIFFICULTY_PRESETS.forgiving.rangeScale,
    );
    expect(intenseDay.awareness).toBeGreaterThan(standardDay.awareness);
    expect(standardDay.awareness).toBeGreaterThan(forgivingDay.awareness);
    expect(standardDay.effectiveVisualRangeM).toBeGreaterThan(
      standardNight.effectiveVisualRangeM * 1.8,
    );
    expect(standardDay.awareness).toBeGreaterThan(standardNight.awareness);
  });

  it('is strictly deterministic, supports runtime difficulty changes, and clears perception when disabled', () => {
    const run = () => {
      const sim = startScenario(createPerceptionScenario('periscopeStealth'));
      advance(sim, 12);
      return sim.snapshot.ships[0]!.perception!;
    };
    expect(run()).toEqual(run());

    const sim = startScenario(createPerceptionScenario('surfacedApproach'));
    sim.step(DT, [{ type: 'setPerceptionConfig', difficulty: 'intense' }]);
    expect(sim.snapshot.perception?.difficulty).toBe('intense');
    advance(sim, 10);
    expect(sim.snapshot.ships[0]?.perception?.awareness ?? 0).toBeGreaterThan(0.5);

    // Disabling the destroyer stops perception cleanly.
    sim.step(DT, [{ type: 'debugDamageVessel', shipId: 'destroyer-1', localX: 5, localZ: 0 }]);
    sim.step(DT);
    expect(sim.snapshot.ships[0]?.ai?.state).toBe('DISABLED');
    expect(sim.snapshot.ships[0]?.perception?.awareness).toBe(0);
    expect(sim.snapshot.ships[0]?.perception?.level).toBe('UNAWARE');
  });
});
