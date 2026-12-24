import { describe, expect, it } from 'vitest';
import {
  SHIP_CLASS_PROFILES,
  SHIP_PROFILE_IDS,
  SINKING_VARIANTS,
  profileForShipClass,
  type SinkingVariant,
} from '../../src/rendering/naval/shipProfiles.ts';
import {
  SinkingController,
  hashSeed,
  highestPointAboveWaterM,
  pivotRootOffset,
  type SinkingInput,
  type SinkingPhase,
} from '../../src/rendering/naval/sinkingController.ts';

const INTACT: SinkingInput = { damage: 'intact', listDeg: 0, sinkM: 0 };
const DAMAGED: SinkingInput = { damage: 'damaged', listDeg: 9.25, sinkM: 1.7 };
const FATAL: SinkingInput = { damage: 'heavilyDamaged', listDeg: 13, sinkM: 2.5 };
const merchant = SHIP_CLASS_PROFILES.merchantFreighter;
const RAD = 180 / Math.PI;

interface Frame {
  readonly t: number;
  readonly phase: SinkingPhase;
  readonly sink: number;
  readonly pitch: number;
  readonly roll: number;
  readonly progress: number;
}

function run(
  c: SinkingController,
  input: SinkingInput,
  seconds: number,
  dt = 1 / 60,
  frames?: Frame[],
): void {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    c.update(input, dt);
    frames?.push({
      t: i * dt,
      phase: c.phase,
      sink: c.sinkM,
      pitch: c.pitchRad,
      roll: c.rollRad,
      progress: c.progress,
    });
  }
}

/** Runs a fatal hit until the wreck is submerged (bounded). */
function sinkFully(variant: SinkingVariant, seed = 7, dt = 1 / 60): SinkingController {
  const c = new SinkingController(merchant, seed, variant);
  run(c, FATAL, 400, dt);
  return c;
}

describe('ship class presentation profiles', () => {
  it('defines eight valid, distinct profiles and maps every gameplay ship class', () => {
    expect(SHIP_PROFILE_IDS).toHaveLength(8);
    for (const id of SHIP_PROFILE_IDS) {
      const p = SHIP_CLASS_PROFILES[id];
      expect(p.id).toBe(id);
      for (const range of [
        p.sinking.unstableS,
        p.sinking.durationS,
        p.sinking.maxPitchDeg,
        p.sinking.maxRollDeg,
        p.sinking.capsizeRollDeg,
      ]) {
        expect(range[0]).toBeGreaterThan(0);
        expect(range[1]).toBeGreaterThanOrEqual(range[0]);
      }
      expect(p.hull.airDraftM).toBeGreaterThan(p.hull.deckM);
      expect(p.inertia.damping).toBeGreaterThan(0);
      expect(Object.values(p.sinking.variantWeights).some((w) => w > 0)).toBe(true);
    }
    expect(profileForShipClass('merchantCargo')).toBe(merchant);
    expect(profileForShipClass('gClassDestroyer')).toBe(SHIP_CLASS_PROFILES.destroyer);
    expect(profileForShipClass('tribalClassDestroyer')).toBe(SHIP_CLASS_PROFILES.tribalDestroyer);
    // Identity: small craft go down far faster and react harder than capital ships.
    const patrol = SHIP_CLASS_PROFILES.patrolBoat;
    const battleship = SHIP_CLASS_PROFILES.battleship;
    expect(patrol.sinking.durationS[1]).toBeLessThan(merchant.sinking.durationS[0]);
    expect(battleship.sinking.durationS[0]).toBeGreaterThan(merchant.sinking.durationS[1]);
    expect(patrol.inertia.attitudeOmega).toBeGreaterThan(battleship.inertia.attitudeOmega);
    expect(SHIP_CLASS_PROFILES.oilTanker.smoke.oily).toBe(true);
    expect(merchant.smoke.oily).toBe(false);
  });
});

describe('hull geometry helpers', () => {
  it('measures the highest point of a level, trimmed or capsized hull', () => {
    expect(highestPointAboveWaterM(merchant.hull, 0, 0, 0, 0)).toBeCloseTo(merchant.hull.airDraftM);
    expect(highestPointAboveWaterM(merchant.hull, 0, 0, 0, 30)).toBeLessThan(0);
    // Bow down raises the stern well above the deck line.
    const trimmed = highestPointAboveWaterM(merchant.hull, 20 / RAD, 0, 0, 10);
    expect(trimmed).toBeGreaterThan(merchant.hull.deckM);
    // Keel up: the bottom becomes the highest point.
    const capsized = highestPointAboveWaterM(merchant.hull, 0, Math.PI, 0, 0);
    expect(capsized).toBeCloseTo(merchant.hull.draughtM, 5);
  });

  it('keeps the keel-line pivot in place while trimmed', () => {
    const out = { x: 1, y: 1, z: 1 };
    pivotRootOffset(0, 1.2, -20, out);
    expect(Math.abs(out.x) + Math.abs(out.y) + Math.abs(out.z)).toBe(0);
    pivotRootOffset(0.3, 0, -20, out);
    // Bow down about an aft pivot: model origin moves down and aft.
    expect(out.y).toBeLessThan(0);
    expect(out.z).toBeLessThan(0);
    expect(out.x).toBeCloseTo(0, 9);
  });

  it('derives stable seeds from ship ids', () => {
    expect(hashSeed('merchant-1')).toBe(hashSeed('merchant-1'));
    expect(hashSeed('merchant-1')).not.toBe(hashSeed('merchant-2'));
    expect(hashSeed('merchant-1', 1)).not.toBe(hashSeed('merchant-1'));
  });
});

describe('SinkingController', () => {
  it('stays at rest while intact', () => {
    const c = new SinkingController(merchant, 1);
    run(c, INTACT, 30);
    expect(c.phase).toBe('AFLOAT');
    expect(c.sinkM).toBeCloseTo(0, 6);
    expect(c.rollRad).toBeCloseTo(0, 6);
    expect(c.lightsOn).toBe(true);
    expect(c.smoke).toBe(0);
  });

  it('keeps a damaged ship afloat with its gameplay list and sinkage', () => {
    const c = new SinkingController(merchant, 2);
    run(c, DAMAGED, 600);
    expect(c.phase).toBe('DAMAGED');
    expect(c.progress).toBe(0);
    expect(c.sinkM).toBeCloseTo(DAMAGED.sinkM, 2);
    expect(c.rollRad * RAD).toBeCloseTo(DAMAGED.listDeg, 1);
    expect(
      highestPointAboveWaterM(merchant.hull, c.pitchRad, c.rollRad, 0, c.sinkM),
    ).toBeGreaterThan(10);
    expect(c.smoke).toBeGreaterThan(0.3);
    expect(c.waveCoupling).toBeGreaterThan(0.7);
  });

  it('goes AFLOAT -> DAMAGED -> UNSTABLE -> SINKING -> SUBMERGED in order and in time', () => {
    const c = new SinkingController(merchant, 3);
    const phases: SinkingPhase[] = [];
    const note = (): void => {
      if (phases.at(-1) !== c.phase) phases.push(c.phase);
    };
    note();
    for (let i = 0; i < 60 * 20; i++) {
      c.update(DAMAGED, 1 / 60);
      note();
    }
    const limitS = merchant.sinking.unstableS[1] + merchant.sinking.durationS[1] + 60;
    for (let i = 0; i < 60 * limitS && c.phase !== 'SUBMERGED'; i++) {
      c.update(FATAL, 1 / 60);
      note();
    }
    expect(phases).toEqual(['AFLOAT', 'DAMAGED', 'UNSTABLE', 'SINKING', 'SUBMERGED']);
    expect(c.plungeCount).toBe(1);
    expect(c.creakCount).toBeGreaterThan(3);
    expect(c.lightsOn).toBe(false);
  });

  it('animates continuously: no snaps between frames or phases', () => {
    for (const variant of SINKING_VARIANTS) {
      const c = new SinkingController(merchant, 11, variant);
      const frames: Frame[] = [];
      run(c, DAMAGED, 10, 1 / 60, frames);
      run(c, FATAL, 380, 1 / 60, frames);
      let sink = 0;
      let pitch = 0;
      let roll = 0;
      let monotonic = true;
      for (let i = 1; i < frames.length; i++) {
        const a = frames[i - 1]!;
        const b = frames[i]!;
        sink = Math.max(sink, Math.abs(b.sink - a.sink));
        pitch = Math.max(pitch, Math.abs(b.pitch - a.pitch) * RAD);
        roll = Math.max(roll, Math.abs(b.roll - a.roll) * RAD);
        monotonic &&= b.progress >= a.progress;
      }
      // Largest per-frame change (m, degrees) at 60 fps across every phase transition.
      expect({
        variant,
        phase: c.phase,
        sink: sink < 0.12,
        pitch: pitch < 0.8,
        roll: roll < 1.2,
      }).toEqual({
        variant,
        phase: 'SUBMERGED',
        sink: true,
        pitch: true,
        roll: true,
      });
      expect(monotonic).toBe(true);
    }
  });

  it('keeps listing (never rights itself) while it floods', () => {
    for (const variant of ['horizontal', 'capsize'] as const) {
      const c = new SinkingController(merchant, 8, variant);
      run(c, FATAL, merchant.sinking.unstableS[1] + 2);
      const listAtStart = Math.abs(c.rollRad);
      run(c, FATAL, 400);
      expect({ variant, deeper: Math.abs(c.rollRad) > listAtStart }).toEqual({
        variant,
        deeper: true,
      });
    }
  });

  it('does not sink at a constant speed', () => {
    const c = new SinkingController(merchant, 5, 'horizontal');
    run(c, FATAL, merchant.sinking.unstableS[1] + 1);
    const rates: number[] = [];
    while (c.phase === 'SINKING') {
      c.update(FATAL, 1 / 60);
      rates.push(c.sinkRateMps);
    }
    const early = rates.slice(0, Math.floor(rates.length * 0.2));
    const late = rates.slice(Math.floor(rates.length * 0.8));
    const mean = (xs: number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length;
    expect(mean(late)).toBeGreaterThan(mean(early) * 2);
  });

  it('repeated impacts shudder the hull but never reset sinking progress', () => {
    const c = new SinkingController(merchant, 4, 'bowFirst');
    run(c, FATAL, merchant.sinking.unstableS[1] + 30);
    expect(c.phase).toBe('SINKING');
    const before = c.progress;
    const rollBefore = c.rollRad;
    c.applyImpact(5, 20);
    c.update(FATAL, 1 / 60);
    c.applyImpact(-5, -30);
    c.update(FATAL, 1 / 60);
    expect(c.progress).toBeGreaterThanOrEqual(before);
    expect(c.phase).toBe('SINKING');
    run(c, FATAL, 1);
    expect(Math.abs(c.rollRad - rollBefore)).toBeGreaterThan(0);
    // Hits hurry the flooding: a twin hull hit fewer times lags behind.
    const twin = new SinkingController(merchant, 4, 'bowFirst');
    run(twin, FATAL, merchant.sinking.unstableS[1] + 30 + 2 / 60 + 1);
    expect(c.progress).toBeGreaterThan(twin.progress);
  });

  it('gives each variant its own attitude', () => {
    const mid = (variant: SinkingVariant): SinkingController => {
      const c = new SinkingController(merchant, 9, variant);
      run(c, FATAL, 400);
      return c;
    };
    expect(mid('bowFirst').pitchRad * RAD).toBeGreaterThan(8);
    expect(mid('sternFirst').pitchRad * RAD).toBeLessThan(-8);
    expect(Math.abs(mid('capsize').rollRad * RAD)).toBeGreaterThan(100);
    const flat = mid('horizontal');
    expect(Math.abs(flat.pitchRad * RAD)).toBeLessThan(5);
    expect(Math.abs(flat.rollRad * RAD)).toBeGreaterThan(8);
  });

  it('is deterministic per seed and varies within the profile bounds across seeds', () => {
    const a = sinkFully('bowFirst', 21);
    const b = sinkFully('bowFirst', 21);
    expect(a.sinkM).toBe(b.sinkM);
    expect(a.pitchRad).toBe(b.pitchRad);
    const pitches = [1, 2, 3, 4, 5].map((seed) => sinkFully('bowFirst', seed * 101).pitchRad * RAD);
    expect(new Set(pitches.map((p) => p.toFixed(3))).size).toBeGreaterThan(1);
    for (const p of pitches) {
      expect(p).toBeGreaterThan(merchant.sinking.maxPitchDeg[0] * 0.3);
      expect(p).toBeLessThan(merchant.sinking.maxPitchDeg[1] * 1.5);
    }
    // Unforced variants follow the profile weights deterministically.
    expect(new SinkingController(merchant, 77).variant).toBe(
      new SinkingController(merchant, 77).variant,
    );
  });

  it('does not depend on the frame rate', () => {
    const coarse = new SinkingController(merchant, 31, 'sternFirst');
    const fine = new SinkingController(merchant, 31, 'sternFirst');
    run(coarse, FATAL, 120, 1 / 30);
    run(fine, FATAL, 120, 1 / 144);
    expect(coarse.phase).toBe(fine.phase);
    expect(coarse.sinkM).toBeCloseTo(fine.sinkM, 1);
    expect(coarse.pitchRad * RAD).toBeCloseTo(fine.pitchRad * RAD, 0);
  });

  it('lets small craft founder sooner than capital ships', () => {
    const timeToSubmerge = (profileId: 'patrolBoat' | 'battleship'): number => {
      const c = new SinkingController(SHIP_CLASS_PROFILES[profileId], 5, 'horizontal');
      let t = 0;
      while (c.phase !== 'SUBMERGED' && t < 900) {
        c.update(FATAL, 1 / 30);
        t += 1 / 30;
      }
      return t;
    };
    expect(timeToSubmerge('patrolBoat')).toBeLessThan(60);
    expect(timeToSubmerge('battleship')).toBeGreaterThan(200);
  });

  it('lets the wreck settle smoothly below the surface instead of vanishing', () => {
    const c = sinkFully('bowFirst', 13);
    expect(c.phase).toBe('SUBMERGED');
    const sinkAtPlunge = c.sinkM;
    run(c, FATAL, 600);
    expect(c.sinkM).toBeGreaterThan(sinkAtPlunge);
    expect(c.sinkM).toBeLessThan(sinkAtPlunge + merchant.sinking.restDepthM + 5);
    expect(c.waveCoupling).toBe(0);
    expect(c.smoke).toBeLessThan(0.01);
    expect(c.fire).toBeLessThan(0.01);
    // Bubbles and foam linger, then fade.
    expect(c.bubbles).toBeLessThan(0.05);
  });

  it('carries way off gradually once mortally hit', () => {
    const c = new SinkingController(merchant, 6);
    run(c, DAMAGED, 5);
    expect(c.speedFactor).toBe(1);
    run(c, FATAL, merchant.inertia.coastS);
    expect(c.speedFactor).toBeGreaterThan(0.3);
    expect(c.speedFactor).toBeLessThan(0.4);
  });

  it('excites a class-scaled damped structural hull vibration on impact that decays cleanly to zero', () => {
    const patrol = new SinkingController(SHIP_CLASS_PROFILES.patrolBoat, 17);
    const battleship = new SinkingController(SHIP_CLASS_PROFILES.battleship, 17);
    patrol.applyImpact(2.8, 8, 1);
    battleship.applyImpact(16, 40, 1);

    let patrolPeakY = 0;
    let battleshipPeakY = 0;
    let patrolPeakRoll = 0;
    for (let i = 0; i < 60 * 2; i++) {
      patrol.update(DAMAGED, 1 / 60);
      battleship.update(DAMAGED, 1 / 60);
      patrolPeakY = Math.max(patrolPeakY, Math.abs(patrol.vibrationY));
      battleshipPeakY = Math.max(battleshipPeakY, Math.abs(battleship.vibrationY));
      patrolPeakRoll = Math.max(patrolPeakRoll, Math.abs(patrol.vibrationRollRad));
    }
    expect(patrolPeakY).toBeGreaterThan(battleshipPeakY * 2);
    expect(patrolPeakRoll).toBeGreaterThan(0.01);

    // After sufficient time the vibration settles completely to zero (no endless jitter).
    run(patrol, DAMAGED, 8);
    run(battleship, DAMAGED, 10);
    expect(patrol.vibrationY).toBe(0);
    expect(patrol.vibrationRollRad).toBe(0);
    expect(patrol.vibrationPitchRad).toBe(0);
    expect(battleship.vibrationY).toBe(0);
  });
});

/**
 * Plays the gameplay foundering countdown (mortal at t = 0, sunk at `founderS`, optionally
 * hurried by a further hit) and returns when the presentation went under, plus the largest
 * per-frame pose change.
 */
function sinkOnDeadline(
  variant: SinkingVariant,
  seed: number,
  founderS: number,
  cutAtS?: number,
): { submergedAtS: number; sink: number; pitch: number; roll: number } {
  const c = new SinkingController(merchant, seed, variant);
  const dt = 1 / 60;
  let deadline = founderS;
  let submergedAtS = Infinity;
  let sink = 0;
  let pitch = 0;
  let roll = 0;
  for (let t = 0; t < founderS + 120; t += dt) {
    if (cutAtS !== undefined && t >= cutAtS && deadline === founderS) {
      deadline = t + (founderS - t) * 0.7; // a further hit cuts 30% of the remaining time
    }
    const remaining = Math.max(0, deadline - t);
    const before = { s: c.sinkM, p: c.pitchRad, r: c.rollRad };
    c.update(
      { ...FATAL, damage: remaining > 0 ? FATAL.damage : 'sunk', founderRemainingS: remaining },
      dt,
    );
    sink = Math.max(sink, Math.abs(c.sinkM - before.s));
    pitch = Math.max(pitch, Math.abs(c.pitchRad - before.p) * RAD);
    roll = Math.max(roll, Math.abs(c.rollRad - before.r) * RAD);
    if (c.phase === 'SUBMERGED' && submergedAtS === Infinity) submergedAtS = t;
  }
  return { submergedAtS, sink, pitch, roll };
}

describe('SinkingController on a gameplay deadline', () => {
  it('goes under just before the ship founders in gameplay, whatever its seeded pace', () => {
    for (const variant of SINKING_VARIANTS) {
      for (const founderS of [90, 130, 200]) {
        const { submergedAtS } = sinkOnDeadline(variant, founderS, founderS);
        // Under within 15 s before the gameplay sinking and never more than 3 s after it.
        const early = submergedAtS <= founderS - 15;
        const late = submergedAtS >= founderS + 3;
        expect({ variant, founderS, early, late }).toEqual({
          variant,
          founderS,
          early: false,
          late: false,
        });
      }
    }
  });

  it('hurries smoothly when a further hit shortens the gameplay deadline', () => {
    const founderS = 130;
    const hit = sinkOnDeadline('bowFirst', 3, founderS, 60);
    const deadline = 60 + (founderS - 60) * 0.7;
    expect(hit.submergedAtS).toBeLessThan(deadline + 3);
    expect(hit.submergedAtS).toBeGreaterThan(deadline - 15);
    // Still no snaps (paced up, but every channel moves continuously).
    expect(hit.sink).toBeLessThan(0.25);
    expect(hit.pitch).toBeLessThan(1.5);
    expect(hit.roll).toBeLessThan(2);
  });

  it('finishes quickly but continuously when gameplay says the ship already sank', () => {
    const c = new SinkingController(merchant, 12, 'horizontal');
    let t = 0;
    let previous = c.sinkM;
    let biggest = 0;
    while (c.phase !== 'SUBMERGED' && t < 200) {
      c.update({ ...FATAL, damage: 'sunk', founderRemainingS: 0 }, 1 / 60);
      biggest = Math.max(biggest, Math.abs(c.sinkM - previous));
      previous = c.sinkM;
      t += 1 / 60;
    }
    expect(c.phase).toBe('SUBMERGED');
    expect(t).toBeLessThan(80);
    expect(biggest).toBeLessThan(0.3);
  });
});
