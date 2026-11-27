/**
 * Procedural naval sounds rendered to mono PCM at runtime (pure TypeScript, deterministic).
 * Project-owned synthesis: no recordings, samples or third-party material. Each sound is
 * layered from filtered noise, pitched thumps, resonant clicks and bubble chirps (rising
 * sinusoids, as air bubbles ring while they rise). Loops crossfade their ends seamlessly.
 */

export const NAVAL_SYNTH_RATE = 22_050;

export const NAVAL_SYNTH_SOUNDS = [
  'explosion',
  'waterFall',
  'splash',
  'plunge',
  'steam',
  'fireLoop',
  'bubbleLoop',
] as const;
export type NavalSynthSound = (typeof NAVAL_SYNTH_SOUNDS)[number];

/** Seconds per sound (loops are rendered for seamless repetition). */
export const NAVAL_SYNTH_SECONDS: Readonly<Record<NavalSynthSound, number>> = {
  explosion: 5.5,
  waterFall: 4.2,
  splash: 1.1,
  plunge: 6,
  steam: 2.4,
  fireLoop: 5,
  bubbleLoop: 6,
};

const PEAK = 0.9;
const TWO_PI = Math.PI * 2;

/** Deterministic PRNG (mulberry32) local to audio, returning [0, 1). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One-pole low-pass coefficient for cutoff `hz`. */
const onePole = (hz: number, rate: number): number => 1 - Math.exp((-TWO_PI * hz) / rate);

/** Adds a decaying resonant ping (a click or bubble) starting at `start` into `out`. */
function ping(
  out: Float32Array,
  rate: number,
  start: number,
  freqHz: number,
  chirp: number,
  decayS: number,
  amp: number,
): void {
  const n = Math.min(out.length - start, Math.ceil(decayS * 6 * rate));
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const f = freqHz * (1 + chirp * (t / decayS));
    phase += (TWO_PI * f) / rate;
    const env = Math.exp(-t / decayS) * Math.min(1, i / (rate * 0.0015));
    out[start + i] = (out[start + i] ?? 0) + Math.sin(phase) * env * amp;
  }
}

/** Filtered noise layer: band between `lowHz` and `highHz`, shaped by `env(t)`. */
function noise(
  out: Float32Array,
  rate: number,
  next: () => number,
  lowHz: number,
  highHz: number,
  amp: number,
  env: (t: number) => number,
): void {
  const aHigh = onePole(highHz, rate);
  const aLow = onePole(lowHz, rate);
  let lpHigh = 0;
  let lpLow = 0;
  for (let i = 0; i < out.length; i++) {
    const white = next() * 2 - 1;
    lpHigh += aHigh * (white - lpHigh);
    lpLow += aLow * (lpHigh - lpLow);
    // Band = (low-passed at highHz) minus (low-passed at lowHz); compensate the band loss.
    const band = (lpHigh - lpLow) * Math.sqrt(rate / Math.max(1, highHz - lowHz)) * 0.5;
    out[i] = (out[i] ?? 0) + band * amp * env(i / rate);
  }
}

function normalize(out: Float32Array): Float32Array {
  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i] ?? 0));
  const gain = peak > 0 ? PEAK / peak : 0;
  for (let i = 0; i < out.length; i++) out[i] = (out[i] ?? 0) * gain;
  return out;
}

/** Soft saturation for weight without hard clipping. */
function saturate(out: Float32Array, drive: number): void {
  for (let i = 0; i < out.length; i++) out[i] = Math.tanh((out[i] ?? 0) * drive);
}

/** Crossfades the tail into the head so the buffer loops without a click. */
function makeLoop(out: Float32Array, rate: number, fadeS: number): Float32Array {
  const n = Math.min(Math.floor(fadeS * rate), Math.floor(out.length / 2));
  const loop = out.slice(0, out.length - n);
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const head = Math.sin((t * Math.PI) / 2);
    const tail = Math.cos((t * Math.PI) / 2);
    loop[i] = (out[i] ?? 0) * head + (out[out.length - n + i] ?? 0) * tail;
  }
  return loop;
}

const decay =
  (tau: number, attackS = 0.004) =>
  (t: number) =>
    Math.min(1, t / attackS) * Math.exp(-t / tau);

/** Falling-water swell: a fast rise, a held crash, then a slow fade. */
const swell = (t: number): number => Math.min(1, t / 0.35) * Math.exp(-Math.max(0, t - 0.9) / 1.1);
/** Air-release roar envelope. */
const roar = (t: number): number => Math.min(1, t / 0.6) * Math.exp(-t / 2.2);

/** Renders one naval sound as mono samples in [-1, 1]. */
export function synthesizeNaval(
  sound: NavalSynthSound,
  seed = 1,
  rate = NAVAL_SYNTH_RATE,
): Float32Array {
  const next = rng(seed * 7919 + sound.length * 104729);
  const out = new Float32Array(Math.round(NAVAL_SYNTH_SECONDS[sound] * rate));
  switch (sound) {
    case 'explosion': {
      // Pressure thump sweeping down, a sharp crack, a broad roar, a long rumble and debris.
      let phase = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        const f = 32 + 70 * Math.exp(-t / 0.18);
        phase += (TWO_PI * f) / rate;
        out[i] = Math.sin(phase) * decay(0.55, 0.003)(t) * 1.1;
      }
      noise(out, rate, next, 900, 9000, 1.1, decay(0.03, 0.001));
      noise(out, rate, next, 40, 900, 1.3, decay(0.9, 0.012));
      noise(out, rate, next, 20, 140, 1.6, (t) => Math.min(1, t / 0.08) * Math.exp(-t / 2.1));
      for (let k = 0; k < 26; k++) {
        const at = 0.35 + next() * 3.2;
        ping(
          out,
          rate,
          Math.floor(at * rate),
          1600 + next() * 3200,
          0.1,
          0.006,
          0.08 * Math.exp(-at / 1.6),
        );
      }
      saturate(out, 1.6);
      break;
    }
    case 'waterFall': {
      // Tons of water crashing back: rushing noise swell plus a dense rain of droplet plinks.
      noise(out, rate, next, 180, 5200, 1, swell);
      noise(out, rate, next, 40, 380, 0.9, swell);
      for (let k = 0; k < 420; k++) {
        const at = next() ** 1.4 * 3.6;
        ping(
          out,
          rate,
          Math.floor(at * rate),
          900 + next() * 3600,
          0.8,
          0.012 + next() * 0.02,
          0.05 * swell(at),
        );
      }
      break;
    }
    case 'splash': {
      noise(out, rate, next, 500, 6000, 1, decay(0.16, 0.006));
      for (let k = 0; k < 24; k++) {
        const at = next() * 0.6;
        ping(
          out,
          rate,
          Math.floor(at * rate),
          1200 + next() * 3000,
          0.7,
          0.015,
          0.12 * Math.exp(-at / 0.3),
        );
      }
      break;
    }
    case 'plunge': {
      // The hull's air bursting free: a low roar and big, deep glugs that thin out.
      noise(out, rate, next, 30, 600, 1.2, roar);
      for (let k = 0; k < 140; k++) {
        const at = next() ** 1.8 * 5.2;
        ping(
          out,
          rate,
          Math.floor(at * rate),
          110 + next() * 420,
          1.5,
          0.05 + next() * 0.07,
          0.25 * roar(at + 0.3),
        );
      }
      saturate(out, 1.3);
      break;
    }
    case 'steam': {
      noise(out, rate, next, 2500, 10000, 1, (t) => Math.min(1, t / 0.05) * Math.exp(-t / 0.75));
      noise(out, rate, next, 200, 1200, 0.4, decay(0.3, 0.02));
      break;
    }
    case 'fireLoop': {
      // Low furnace roar with irregular crackles and the odd pop of burning timber.
      noise(out, rate, next, 25, 260, 1.4, () => 1);
      noise(out, rate, next, 300, 2200, 0.25, (t) => 0.7 + 0.3 * Math.sin(t * 2.3));
      for (let k = 0; k < 260; k++) {
        const at = next() * (NAVAL_SYNTH_SECONDS.fireLoop - 0.05);
        ping(
          out,
          rate,
          Math.floor(at * rate),
          1800 + next() * 5000,
          -0.2,
          0.002 + next() * 0.004,
          0.15 + next() * 0.25,
        );
      }
      return normalize(makeLoop(out, rate, 0.3));
    }
    case 'bubbleLoop': {
      // Escaping air: many small bubbles ringing upward in pitch over a soft gurgle.
      noise(out, rate, next, 30, 320, 0.5, () => 1);
      for (let k = 0; k < 190; k++) {
        const at = next() * (NAVAL_SYNTH_SECONDS.bubbleLoop - 0.1);
        ping(
          out,
          rate,
          Math.floor(at * rate),
          260 + next() * 1100,
          1.4,
          0.02 + next() * 0.05,
          0.25 + next() * 0.3,
        );
      }
      return normalize(makeLoop(out, rate, 0.4));
    }
  }
  return normalize(out);
}
