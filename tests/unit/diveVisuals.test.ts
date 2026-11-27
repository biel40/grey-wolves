import { describe, expect, it } from 'vitest';
import { GameLoop } from '../../src/core/gameLoop.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { createPose } from '../../src/rendering/coordinates.ts';
import {
  computeDiveEffectLevels,
  computeUnderwaterBlend,
  createDiveEffectLevels,
  DEFAULT_DIVE_VISUAL_CONFIG as VIS,
  hullSubmergenceM,
  stepCasingWater,
  wakeFactor,
  waterlineCrossing,
  waveCoupling,
} from '../../src/rendering/diveVisuals.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import { KEEL_Y, TYPE_VIIC_DIMENSIONS } from '../../src/rendering/uboat/typeVIIC.ts';
import { sampleWaveHeight } from '../../src/rendering/waves.ts';
import { DEFAULT_SUBMARINE_CONFIG as CFG } from '../../src/simulation/config.ts';
import { RAD_TO_DEG } from '../../src/simulation/math.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { SimulationSnapshot } from '../../src/simulation/types.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

const DRAUGHT = CFG.dive.surfacedDraughtM;
const NONE = { foam: 0, bubbles: 0, spray: 0, runoff: 0 };

describe('depth reference', () => {
  it('the simulation draught is the model draught (keel depth reference)', () => {
    expect(DRAUGHT).toBe(TYPE_VIIC_DIMENSIONS.draughtM);
    expect(hullSubmergenceM(DRAUGHT)).toBe(0);
    expect(hullSubmergenceM(13)).toBeCloseTo(13 + KEEL_Y, 9);
  });
});

describe('surface wave interaction', () => {
  it('is full on the surface and decays monotonically with depth', () => {
    expect(waveCoupling(-0.5)).toBe(1);
    expect(waveCoupling(0)).toBe(1);
    let previous = 1;
    for (let h = 0.5; h < 80; h += 0.5) {
      const k = waveCoupling(h);
      expect(k).toBeLessThanOrEqual(previous);
      previous = k;
    }
    expect(waveCoupling(13 - DRAUGHT)).toBeGreaterThan(0.4); // periscope depth still feels swell
    expect(waveCoupling(100)).toBe(0);
  });

  it('a calm-sea wave roll target stays within ±3° and is visibly non-zero', () => {
    let maxRollDeg = 0;
    const arm = VIS.waveRollArmM;
    for (let t = 0; t < 180; t += 0.25) {
      const port = sampleWaveHeight(-arm, 0, t);
      const stbd = sampleWaveHeight(arm, 0, t);
      const roll = Math.atan2(stbd - port, arm * 2) * RAD_TO_DEG;
      maxRollDeg = Math.max(maxRollDeg, Math.min(Math.abs(roll), VIS.maxWaveRollDeg));
    }
    expect(maxRollDeg).toBeGreaterThanOrEqual(1);
    expect(maxRollDeg).toBeLessThanOrEqual(3);
  });

  it('the surface wake fades progressively as the casing and tower go under', () => {
    expect(wakeFactor(0)).toBe(1);
    expect(wakeFactor(2)).toBeGreaterThan(0);
    expect(wakeFactor(2)).toBeLessThan(1);
    expect(wakeFactor(8)).toBe(0);
  });
});

describe('dive effect levels', () => {
  it('are all zero for a boat at rest on the surface or holding depth', () => {
    const pose = createPose();
    const levels = createDiveEffectLevels();
    pose.depthM = DRAUGHT;
    expect(computeDiveEffectLevels(pose, 0, levels)).toEqual(NONE);
    pose.depthM = 60;
    expect(computeDiveEffectLevels(pose, 0, levels)).toEqual(NONE);
  });

  it('vent spray while flooding near the surface, then bubbles once the vents are under', () => {
    const pose = createPose();
    const levels = createDiveEffectLevels();
    pose.ballastRatePerS = VIS.fullVentRatePerS;
    pose.verticalSpeedMps = 0.2;
    pose.depthM = DRAUGHT + 0.3;
    computeDiveEffectLevels(pose, 0, levels);
    expect(levels.spray).toBeGreaterThan(0.5);
    pose.depthM = DRAUGHT + 3;
    computeDiveEffectLevels(pose, 0, levels);
    expect(levels.spray).toBe(0);
    expect(levels.bubbles).toBeGreaterThan(0.5);
    expect(levels.foam).toBeGreaterThan(0); // the tower still cuts the surface
  });

  it('foam follows the actual waterline crossing, not time', () => {
    expect(waterlineCrossing(-1)).toBe(0);
    expect(waterlineCrossing(1.2)).toBeGreaterThan(0.8); // casing awash
    expect(waterlineCrossing(4)).toBeGreaterThan(0); // tower crossing
    expect(waterlineCrossing(7)).toBe(0); // bridge under
  });

  it('casing water fills while awash and drains as runoff once clear', () => {
    const pose = createPose();
    const levels = createDiveEffectLevels();
    let water = 0;
    for (let i = 0; i < 90; i++) water = stepCasingWater(water, 3, 1 / 30);
    expect(water).toBe(1);
    pose.depthM = DRAUGHT - 0.2;
    pose.ballastRatePerS = -0.02;
    pose.verticalSpeedMps = -0.2;
    expect(computeDiveEffectLevels(pose, water, levels).runoff).toBeGreaterThan(0.5);
    for (let i = 0; i < 30 * 60; i++) water = stepCasingWater(water, -0.2, 1 / 30);
    expect(water).toBeLessThan(0.01);
  });

  it('effects scale with graphics quality', () => {
    expect(getQualityProfile('low').diveEffectsScale).toBeLessThan(
      getQualityProfile('medium').diveEffectsScale,
    );
    expect(getQualityProfile('medium').diveEffectsScale).toBeLessThan(
      getQualityProfile('high').diveEffectsScale,
    );
  });
});

describe('camera waterline transition', () => {
  it('blends smoothly across the surface band and darkens with camera depth', () => {
    const out = { water: 0, light: 1 };
    expect(computeUnderwaterBlend(-1, out).water).toBe(0);
    expect(computeUnderwaterBlend(0, out).water).toBeCloseTo(0.5, 9);
    expect(computeUnderwaterBlend(1, out).water).toBe(1);
    const shallow = computeUnderwaterBlend(2, out).light;
    const deep = computeUnderwaterBlend(120, out).light;
    expect(deep).toBeLessThan(shallow);
    expect(deep).toBeGreaterThanOrEqual(VIS.minUnderwaterLight);
  });
});

describe('frame-rate independence through the game loop', () => {
  /** Drives an alarm dive with the real fixed-step loop at a given display frame rate. */
  function diveAt(fps: number): SimulationSnapshot[] {
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, CFG);
    const scheduler = new FakeScheduler();
    const ticks: SimulationSnapshot[] = [];
    const loop = new GameLoop(
      {
        tick: (dt) => {
          const first = sim.snapshot.tick === 0;
          const orders = first
            ? ([
                { type: 'setSpeed', speedMps: 3 },
                { type: 'setDepth', depthM: 40, emergency: true },
              ] as const)
            : [];
          ticks.push(sim.step(dt, orders));
          if (sim.snapshot.tick === 30 * 120) loop.stop();
        },
        frame: () => {},
      },
      scheduler,
      { fixedDtS: 1 / 30 },
    );
    loop.start();
    scheduler.frame(0);
    while (loop.running) scheduler.frame(1000 / fps);
    return ticks;
  }

  it('30, 60 and 120 FPS produce identical dive states tick for tick', () => {
    const a = diveAt(30);
    expect(a.length).toBe(30 * 120);
    for (const other of [diveAt(60), diveAt(120)]) {
      expect(other.length).toBe(a.length);
      for (let i = 0; i < a.length; i += 15) {
        expect(other[i]!.submarine.depthM).toBe(a[i]!.submarine.depthM);
        expect(other[i]!.submarine.dive).toEqual(a[i]!.submarine.dive);
      }
    }
  });
});
