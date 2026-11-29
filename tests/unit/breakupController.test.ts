import { describe, expect, it } from 'vitest';
import {
  BREAKUP_CONFIG,
  BreakupController,
  type BreakupEvent,
  type BreakupInput,
} from '../../src/rendering/naval/breakupController.ts';
import {
  SHIP_CLASS_PROFILES,
  SINKING_VARIANTS,
  type SinkingVariant,
} from '../../src/rendering/naval/shipProfiles.ts';
import {
  SinkingController,
  type SinkingInput,
} from '../../src/rendering/naval/sinkingController.ts';

const merchant = SHIP_CLASS_PROFILES.merchantFreighter;
const INTACT: SinkingInput = { damage: 'intact', listDeg: 0, sinkM: 0 };
const FATAL: SinkingInput = { damage: 'heavilyDamaged', listDeg: 14, sinkM: 2.6 };

function makeInput(s: SinkingController): BreakupInput {
  return {
    phase: s.phase,
    progress: s.progress,
    sinkM: s.sinkM,
    pitchRad: s.pitchRad,
    rollRad: s.rollRad,
    sinkRateMps: s.sinkRateMps,
    variant: s.variant,
    immersion: s.immersion,
  };
}

function runTogether(
  variant: SinkingVariant,
  seed: number,
  impacts: ReadonlyArray<readonly [number, number]>,
  seconds: number,
  dt = 1 / 60,
): {
  sinking: SinkingController;
  breakup: BreakupController;
  events: BreakupEvent[];
  maxBowStepRad: number;
  maxSternStepRad: number;
} {
  const sinking = new SinkingController(merchant, seed, variant);
  const breakup = new BreakupController(seed, variant);
  const events: BreakupEvent[] = [];
  for (const [lx, lz] of impacts) {
    sinking.applyImpact(lx, lz, 1);
    breakup.recordImpact(lx, lz, 1);
  }
  const steps = Math.round(seconds / dt);
  let prevBowRx = 0;
  let prevSternRx = 0;
  let maxBowStepRad = 0;
  let maxSternStepRad = 0;
  for (let i = 0; i < steps; i++) {
    sinking.update(FATAL, dt);
    breakup.update(makeInput(sinking), dt);
    breakup.drainEvents((ev) => events.push({ ...ev }));
    maxBowStepRad = Math.max(maxBowStepRad, Math.abs(breakup.bowPose.rx - prevBowRx));
    maxSternStepRad = Math.max(maxSternStepRad, Math.abs(breakup.sternPose.rx - prevSternRx));
    prevBowRx = breakup.bowPose.rx;
    prevSternRx = breakup.sternPose.rx;
  }
  return { sinking, breakup, events, maxBowStepRad, maxSternStepRad };
}

describe('BreakupController (deterministic structural breakup)', () => {
  it('stays completely intact while the ship is afloat with no impacts', () => {
    const sinking = new SinkingController(merchant, 42, 'bowFirst');
    const breakup = new BreakupController(42, 'bowFirst');
    const events: BreakupEvent[] = [];
    for (let i = 0; i < 60 * 15; i++) {
      sinking.update(INTACT, 1 / 60);
      breakup.update(makeInput(sinking), 1 / 60);
      breakup.drainEvents((ev) => events.push({ ...ev }));
    }
    expect(breakup.breakState).toBe('intact');
    expect(breakup.riggingIntact).toBe(true);
    expect(breakup.showForeFracture).toBe(false);
    expect(breakup.showAftFracture).toBe(false);
    expect(breakup.bowPose.rx).toBe(0);
    expect(breakup.sternPose.rx).toBe(0);
    expect(breakup.funnelPose.detached).toBe(false);
    expect(breakup.foremastPose.rx).toBe(0);
    expect(breakup.mainmastPose.rx).toBe(0);
    expect(breakup.hatchPoses.every((h) => !h.detached)).toBe(true);
    expect(breakup.lifeboatPoses.every((b) => !b.detached)).toBe(true);
    expect(events).toHaveLength(0);
  });

  it('blasts open the nearest cargo hatch cover immediately upon a nearby torpedo impact', () => {
    const sinking = new SinkingController(merchant, 10, 'bowFirst');
    const breakup = new BreakupController(10, 'bowFirst');
    const events: BreakupEvent[] = [];

    // Torpedo strikes near Hold #2 (z ~= 20.8).
    breakup.recordImpact(8.4, 21.5, 1);
    breakup.update(makeInput(sinking), 1 / 60);
    breakup.drainEvents((ev) => events.push({ ...ev }));

    expect(breakup.hatchPoses[1]!.detached).toBe(true);
    expect(breakup.hatchPoses[3]!.detached).toBe(false);
    expect(events.some((e) => e.kind === 'hatchBlast')).toBe(true);
  });

  it('breaks the hull cleanly at the forward seam on bow-first sinking and separates both halves smoothly', () => {
    const { breakup, events, maxBowStepRad } = runTogether('bowFirst', 77, [[8.4, 20]], 260);
    expect(breakup.breakSeam).toBe('fore');
    expect(breakup.breakState).toBe('broken');
    expect(breakup.showForeFracture).toBe(true);
    expect(breakup.showAftFracture).toBe(false);
    expect(breakup.riggingIntact).toBe(false);
    // Detached bow pitched nose-down, moved forward and sank deeper.
    expect(breakup.bowPose.rx).toBeGreaterThan(0.35);
    expect(breakup.bowPose.z).toBeGreaterThan(4);
    expect(breakup.bowPose.y).toBeLessThan(-2);
    // Motion stays continuous (no large angular jump in one 60 fps frame).
    expect(maxBowStepRad).toBeLessThan(0.08);
    expect(events.some((e) => e.kind === 'crack')).toBe(true);
    expect(events.some((e) => e.kind === 'snap')).toBe(true);
  });

  it('breaks the hull at the aft seam on stern-first sinking', () => {
    const { breakup, events, maxSternStepRad } = runTogether('sternFirst', 88, [[-8.4, -22]], 260);
    expect(breakup.breakSeam).toBe('aft');
    expect(breakup.breakState).toBe('broken');
    expect(breakup.showAftFracture).toBe(true);
    expect(breakup.showForeFracture).toBe(false);
    // Detached stern pitched stern-down (negative rx) and separated aft (-Z).
    expect(breakup.sternPose.rx).toBeLessThan(-0.35);
    expect(breakup.sternPose.z).toBeLessThan(-4);
    expect(breakup.sternPose.y).toBeLessThan(-2);
    expect(maxSternStepRad).toBeLessThan(0.08);
    expect(events.some((e) => e.kind === 'snap')).toBe(true);
  });

  it('collapses the funnel, topples masts, releases lifeboats and fires boiler steam while sinking', () => {
    const { breakup, events } = runTogether(
      'bowFirst',
      19,
      [
        [8.4, 15],
        [8.4, 5],
      ],
      260,
    );
    expect(breakup.funnelPose.detached).toBe(true);
    expect(Math.abs(breakup.funnelPose.rz) + Math.abs(breakup.funnelPose.rx)).toBeGreaterThan(0.8);
    expect(
      Math.hypot(breakup.foremastPose.rx, breakup.foremastPose.rz) > 0.7 ||
        Math.hypot(breakup.mainmastPose.rx, breakup.mainmastPose.rz) > 0.7,
    ).toBe(true);
    expect(breakup.lifeboatPoses.some((b) => b.detached)).toBe(true);
    expect(events.some((e) => e.kind === 'funnelFall')).toBe(true);
    expect(events.some((e) => e.kind === 'boilerSteam')).toBe(true);
  });

  it('is strictly deterministic for identical seeds and stays finite across all sinking variants', () => {
    for (const variant of SINKING_VARIANTS) {
      const a = runTogether(variant, 123, [[8.4, 10]], 240);
      const b = runTogether(variant, 123, [[8.4, 10]], 240);
      expect(a.breakup.breakState).toBe(b.breakup.breakState);
      expect(a.breakup.bowPose).toEqual(b.breakup.bowPose);
      expect(a.breakup.sternPose).toEqual(b.breakup.sternPose);
      expect(a.breakup.funnelPose).toEqual(b.breakup.funnelPose);
      expect(a.events.length).toBe(b.events.length);
      for (const pose of [
        a.breakup.bowPose,
        a.breakup.sternPose,
        a.breakup.midshipsPose,
        a.breakup.funnelPose,
        a.breakup.foremastPose,
        a.breakup.mainmastPose,
      ]) {
        expect(Number.isFinite(pose.x)).toBe(true);
        expect(Number.isFinite(pose.y)).toBe(true);
        expect(Number.isFinite(pose.z)).toBe(true);
        expect(Number.isFinite(pose.rx)).toBe(true);
        expect(Number.isFinite(pose.ry)).toBe(true);
        expect(Number.isFinite(pose.rz)).toBe(true);
      }
    }
    expect(BREAKUP_CONFIG.crackProgressRange[0]).toBeGreaterThan(0);
    expect(BREAKUP_CONFIG.snapProgressRange[0]).toBeGreaterThan(
      BREAKUP_CONFIG.crackProgressRange[0],
    );
  });

  it('resets every part and event back to pristine intact state', () => {
    const { breakup } = runTogether('bowFirst', 55, [[8.4, 21]], 260);
    expect(breakup.breakState).toBe('broken');
    breakup.reset(55, 'bowFirst');
    expect(breakup.breakState).toBe('intact');
    expect(breakup.riggingIntact).toBe(true);
    expect(breakup.showForeFracture).toBe(false);
    expect(breakup.showAftFracture).toBe(false);
    expect(breakup.bowPose.z).toBe(0);
    expect(breakup.funnelPose.detached).toBe(false);
    expect(breakup.hatchPoses.every((h) => !h.detached)).toBe(true);
    expect(breakup.lifeboatPoses.every((b) => !b.detached)).toBe(true);
  });
});
