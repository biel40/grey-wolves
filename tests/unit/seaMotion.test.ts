import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SUBMARINE_WAVE_CONFIG as CFG,
  DEFAULT_WAVE_COMPONENTS,
  hullWaveTarget,
  sampleWaveHeight,
  stepSubmarineSeaMotion,
  type SeaMotionState,
  type WaveComponent,
  ZERO_SEA_MOTION,
} from '../../src/simulation/waves.ts';

const DT = 1 / 30;
const DRAUGHT = CFG.surfacedDraughtM;

/** Single long-crested wave travelling toward `angleDeg` (sim heading convention: 0 = +Z). */
function swell(angleDeg: number, wavelengthM: number, amplitudeM: number): WaveComponent[] {
  const rad = (angleDeg * Math.PI) / 180;
  return [
    {
      dirX: Math.sin(rad),
      dirZ: Math.cos(rad),
      wavelengthM,
      amplitudeM,
      steepness: 0,
      speedScale: 1,
      phaseRad: 0,
    },
  ];
}

interface Run {
  readonly states: SeaMotionState[];
  readonly last: SeaMotionState;
}

function run(
  seconds: number,
  options: {
    dtS?: number;
    keelDepthM?: (t: number) => number;
    speedMps?: number;
    headingDeg?: number;
    waves?: readonly WaveComponent[];
    start?: SeaMotionState;
  } = {},
): Run {
  const dtS = options.dtS ?? DT;
  const heading = options.headingDeg ?? 0;
  const waves = options.waves ?? DEFAULT_WAVE_COMPONENTS;
  const rad = (heading * Math.PI) / 180;
  let state = options.start ?? ZERO_SEA_MOTION;
  const states: SeaMotionState[] = [];
  const steps = Math.round(seconds / dtS);
  for (let i = 1; i <= steps; i++) {
    const t = i * dtS;
    const travelled = (options.speedMps ?? 0) * t;
    const depth = options.keelDepthM?.(t) ?? DRAUGHT;
    state = stepSubmarineSeaMotion(
      state,
      Math.sin(rad) * travelled,
      Math.cos(rad) * travelled,
      heading,
      depth,
      t,
      dtS,
      CFG,
      waves,
    );
    states.push(state);
  }
  return { states, last: state };
}

const rms = (values: readonly number[]): number =>
  Math.sqrt(values.reduce((s, v) => s + v * v, 0) / Math.max(1, values.length));
const tail = (r: Run, from: number): SeaMotionState[] => r.states.slice(Math.round(from / DT));

describe('hull wave target (same wave field as the ocean)', () => {
  it('a head sea pitches the hull and leaves roll alone; a beam sea rolls it', () => {
    const head = swell(0, 160, 1);
    let maxPitch = 0;
    let maxRoll = 0;
    for (let t = 0; t < 12; t += 0.25) {
      const target = hullWaveTarget(0, 0, 0, 0, t, CFG, head);
      maxPitch = Math.max(maxPitch, Math.abs(target.pitchRad));
      maxRoll = Math.max(maxRoll, Math.abs(target.rollRad));
    }
    expect(maxPitch).toBeGreaterThan(0.01);
    expect(maxRoll).toBeLessThan(1e-9);

    const beam = swell(90, 160, 1);
    maxPitch = 0;
    maxRoll = 0;
    for (let t = 0; t < 12; t += 0.25) {
      const target = hullWaveTarget(0, 0, 0, 0, t, CFG, beam);
      maxPitch = Math.max(maxPitch, Math.abs(target.pitchRad));
      maxRoll = Math.max(maxRoll, Math.abs(target.rollRad));
    }
    expect(maxRoll).toBeGreaterThan(0.01);
    expect(maxPitch).toBeLessThan(1e-9);
  });

  it('lifts the bow (negative pitch) when the sea rises toward it', () => {
    const head = swell(0, 160, 1);
    // At t = 0 the surface is sin(k z): rising toward +Z (the bow) around the hull's middle.
    const target = hullWaveTarget(0, 0, 0, 0, 0, CFG, head);
    expect(sampleWaveHeight(0, 10, 0, head)).toBeGreaterThan(sampleWaveHeight(0, -10, 0, head));
    expect(target.pitchRad).toBeLessThan(0);
  });

  it('averages out waves much shorter than the hull', () => {
    // Same maximum surface slope (k * A) for both waves.
    const pitchAmplitude = (wavelengthM: number): number => {
      const waves = swell(0, wavelengthM, (0.02 * wavelengthM) / (2 * Math.PI));
      let max = 0;
      for (let t = 0; t < 20; t += 0.1) {
        max = Math.max(max, Math.abs(hullWaveTarget(0, 0, 0, 0, t, CFG, waves).pitchRad));
      }
      return max;
    };
    expect(pitchAmplitude(12)).toBeLessThan(pitchAmplitude(180) * 0.25);
  });

  it('decays each component with depth, short chop first', () => {
    const chop = swell(0, 13, 0.3);
    const long = swell(0, 88, 0.3);
    const ratio = (waves: WaveComponent[]): number =>
      Math.abs(sampleWaveHeight(0, 3, 0, waves, 8)) / Math.abs(sampleWaveHeight(0, 3, 0, waves));
    expect(ratio(long)).toBeGreaterThan(0.5);
    expect(ratio(chop)).toBeLessThan(0.05);
    expect(hullWaveTarget(0, 0, 0, 80, 3, CFG)).toEqual({ heaveM: 0, pitchRad: 0, rollRad: 0 });
  });
});

describe('hull response to the sea', () => {
  it('moves the surfaced hull with the default sea within the configured limits', () => {
    const r = tail(run(180), 30);
    expect(rms(r.map((s) => s.heaveM))).toBeGreaterThan(0.05);
    expect(rms(r.map((s) => s.pitchRad))).toBeGreaterThan(0.002);
    expect(rms(r.map((s) => s.rollRad))).toBeGreaterThan(0.002);
    for (const s of r) {
      expect(Math.abs(s.pitchRad)).toBeLessThan(CFG.maxWavePitchDeg * 1.5 * (Math.PI / 180));
      expect(Math.abs(s.rollRad)).toBeLessThan(CFG.maxWaveRollDeg * 1.5 * (Math.PI / 180));
    }
  });

  it('rides steadier at periscope depth and is still once deep', () => {
    const surfaced = tail(run(180), 30);
    const periscope = tail(run(180, { keelDepthM: () => 13 }), 30);
    const deep = tail(run(120, { keelDepthM: () => 80 }), 30);
    const heave = (r: SeaMotionState[]): number => rms(r.map((s) => s.heaveM));
    const roll = (r: SeaMotionState[]): number => rms(r.map((s) => s.rollRad));
    expect(heave(periscope)).toBeLessThan(heave(surfaced) * 0.8);
    expect(heave(periscope)).toBeGreaterThan(0.01);
    expect(roll(periscope)).toBeLessThan(roll(surfaced) * 0.6);
    expect(heave(deep)).toBe(0);
    expect(roll(deep)).toBe(0);
  });

  it('keeps its momentum: no snap when diving through the surface, motion dies out gradually', () => {
    const rolling = { ...ZERO_SEA_MOTION, rollRad: 0.06, heaveM: 0.3 };
    const r = run(30, { start: rolling, keelDepthM: () => 80 });
    expect(Math.abs(r.states[0]!.rollRad - 0.06)).toBeLessThan(0.002);
    expect(Math.abs(r.states[Math.round(1 / DT)]!.rollRad)).toBeGreaterThan(0.02);
    expect(Math.abs(r.last.rollRad)).toBeLessThan(0.002);
    expect(Math.abs(r.last.heaveM)).toBeLessThan(0.01);
  });

  it('changes smoothly from tick to tick (weight, not jitter)', () => {
    const r = run(120, { speedMps: 9 });
    let worstRollStep = 0;
    let worstHeaveStep = 0;
    for (let i = 1; i < r.states.length; i++) {
      worstRollStep = Math.max(
        worstRollStep,
        Math.abs(r.states[i]!.rollRad - r.states[i - 1]!.rollRad),
      );
      worstHeaveStep = Math.max(
        worstHeaveStep,
        Math.abs(r.states[i]!.heaveM - r.states[i - 1]!.heaveM),
      );
    }
    expect(worstRollStep).toBeLessThan(0.004);
    expect(worstHeaveStep).toBeLessThan(0.03);
  });

  it('meets the sea differently under way (encounter frequency follows speed and heading)', () => {
    const stopped = run(60, { headingDeg: 208 });
    const underWay = run(60, { headingDeg: 208, speedMps: 9 });
    let diff = 0;
    for (let i = 0; i < stopped.states.length; i++) {
      diff = Math.max(diff, Math.abs(stopped.states[i]!.pitchRad - underWay.states[i]!.pitchRad));
    }
    expect(diff).toBeGreaterThan(0.002);
  });

  it.each([1 / 60, 1 / 120])('matches the 1/30 s reference at dt = %f', (dtS) => {
    const reference = run(60, { speedMps: 6 }).last;
    const fine = run(60, { speedMps: 6, dtS }).last;
    expect(fine.heaveM).toBeCloseTo(reference.heaveM, 1);
    expect(Math.abs(fine.pitchRad - reference.pitchRad)).toBeLessThan(0.003);
    expect(Math.abs(fine.rollRad - reference.rollRad)).toBeLessThan(0.003);
  });

  it('stays stable with coarse steps (time compression): dt = 0.25 s', () => {
    const coarse = run(120, { dtS: 0.25 });
    for (const s of coarse.states) {
      expect(Number.isFinite(s.heaveM)).toBe(true);
      expect(Math.abs(s.heaveM)).toBeLessThan(1.5);
    }
  });
});
