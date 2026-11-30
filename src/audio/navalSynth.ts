/**
 * Procedural naval sounds rendered to mono PCM at runtime (pure TypeScript, deterministic).
 * Project-owned synthesis: no recordings, samples or third-party material. Each sound is
 * layered from filtered noise, pitched thumps, resonant clicks and bubble chirps (rising
 * sinusoids, as air bubbles ring while they rise). Loops crossfade their ends seamlessly.
 */

export const NAVAL_SYNTH_RATE = 22_050;

export const NAVAL_SYNTH_SOUNDS = [
  'explosion',
  'explosionRumble',
  'explosionMetal',
  'waterDisplacement',
  'waterFall',
  'splash',
  'plunge',
  'steam',
  'fireLoop',
  'bubbleLoop',
  'torpedoDoorOpen',
  'torpedoDoorClose',
  'torpedoLaunch',
  'hullStressDeform',
  'seabedImpact',
  'hullImplosion',
] as const;
export type NavalSynthSound = (typeof NAVAL_SYNTH_SOUNDS)[number];

/** Seconds per sound (loops are rendered for seamless repetition). */
export const NAVAL_SYNTH_SECONDS: Readonly<Record<NavalSynthSound, number>> = {
  explosion: 1.8,
  explosionRumble: 4.5,
  explosionMetal: 2.2,
  waterDisplacement: 2.6,
  waterFall: 4.2,
  splash: 1.1,
  plunge: 6,
  steam: 2.4,
  fireLoop: 5,
  bubbleLoop: 6,
  torpedoDoorOpen: 3,
  torpedoDoorClose: 2.7,
  torpedoLaunch: 3.8,
  hullStressDeform: 1.5,
  seabedImpact: 1.5,
  hullImplosion: 2.5,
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
    case 'explosionRumble': {
      // Deep seismic sub-bass ocean pressure wave and long rolling thunder tail.
      let phase = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        const f = 26 + 38 * Math.exp(-t / 0.45);
        phase += (TWO_PI * f) / rate;
        out[i] = Math.sin(phase) * Math.min(1, t / 0.05) * Math.exp(-t / 1.4) * 1.15;
      }
      noise(out, rate, next, 18, 160, 1.8, (t) => Math.min(1, t / 0.08) * Math.exp(-t / 1.9));
      noise(out, rate, next, 60, 320, 0.85, (t) => Math.min(1, t / 0.14) * Math.exp(-t / 1.3));
      saturate(out, 1.4);
      break;
    }
    case 'explosionMetal': {
      // Tearing steel hull plates, rivet snaps and low structural bulkhead resonance.
      noise(out, rate, next, 180, 2600, 1.0, decay(0.45, 0.01));
      noise(out, rate, next, 65, 420, 0.9, decay(0.85, 0.02));
      for (let k = 0; k < 18; k++) {
        const at = next() * 0.95;
        ping(
          out,
          rate,
          Math.floor(at * rate),
          140 + next() * 780,
          -0.08,
          0.08 + next() * 0.16,
          0.32 * Math.exp(-at / 0.8),
        );
      }
      saturate(out, 1.5);
      break;
    }
    case 'waterDisplacement': {
      // Surging column of displaced seawater erupting from the hull side.
      noise(
        out,
        rate,
        next,
        45,
        1400,
        1.2,
        (t) => Math.min(1, t / 0.12) * Math.exp(-Math.max(0, t - 0.35) / 0.85),
      );
      noise(out, rate, next, 240, 3400, 0.75, decay(0.65, 0.06));
      for (let k = 0; k < 95; k++) {
        const at = next() ** 1.3 * 2.1;
        ping(
          out,
          rate,
          Math.floor(at * rate),
          180 + next() * 900,
          1.2,
          0.02 + next() * 0.04,
          0.14 * Math.exp(-at / 1.1),
        );
      }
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
    case 'torpedoDoorOpen': {
      // Heavy Type VIIC Mündungsklappe hydraulic/worm-gear opening:
      // 1) Cast-iron interlock unlatch clank & hull thud + brief pressure-equalizing hiss;
      // 2) Weighty submerged gear groan & seawater flooding into the bow trough + escaping bubbles;
      // 3) Heavy steel end-stop bump as shutters settle fully open.
      ping(out, rate, 0, 58, -0.25, 0.14, 0.85);
      ping(out, rate, Math.floor(0.012 * rate), 192, -0.04, 0.085, 0.55);
      ping(out, rate, Math.floor(0.015 * rate), 420, -0.03, 0.048, 0.35);
      ping(out, rate, Math.floor(0.02 * rate), 780, -0.02, 0.025, 0.22);
      noise(out, rate, next, 700, 3200, 0.55, (t) =>
        t < 0.35 ? Math.min(1, t / 0.025) * Math.exp(-t / 0.14) : 0,
      );

      // Modulated hydraulic / worm-gear mechanical grind (0.14..2.32 s).
      let gearPhase = 0;
      let whinePhase = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        if (t < 0.12 || t > 2.38) continue;
        const rampIn = Math.min(1, (t - 0.12) / 0.22);
        const rampOut = Math.min(1, (2.38 - t) / 0.2);
        const env = rampIn * rampOut;
        const chug = 0.72 + 0.28 * Math.sin(TWO_PI * 10.5 * t);
        const fBase = 78 + 38 * Math.sin(((t - 0.12) / 2.26) * Math.PI);
        gearPhase += (TWO_PI * fBase) / rate;
        whinePhase += (TWO_PI * (fBase * 2.52)) / rate;
        const mech =
          (Math.sin(gearPhase) * 0.55 +
            Math.sin(gearPhase * 2.01) * 0.25 +
            Math.sin(whinePhase) * 0.16) *
          chug;
        out[i] = (out[i] ?? 0) + mech * env * 0.48;
      }
      // Submerged metal scrape & water surging into the opened bow recess.
      noise(out, rate, next, 110, 620, 0.72, (t) => {
        if (t < 0.14 || t > 2.42) return 0;
        const a = Math.min(1, (t - 0.14) / 0.24);
        const b = Math.min(1, (2.42 - t) / 0.28);
        return a * b * (0.78 + 0.22 * Math.sin(TWO_PI * 8.2 * t));
      });
      noise(out, rate, next, 38, 190, 0.65, (t) => {
        if (t < 0.18 || t > 2.45) return 0;
        return Math.min(1, (t - 0.18) / 0.3) * Math.min(1, (2.45 - t) / 0.3);
      });
      // Rising trapped air bubbles escaping from the opening shutter seams.
      for (let k = 0; k < 42; k++) {
        const at = 0.22 + next() * 2.15;
        ping(
          out,
          rate,
          Math.floor(at * rate),
          220 + next() * 780,
          1.35,
          0.022 + next() * 0.04,
          0.14 + next() * 0.14,
        );
      }
      // Heavy steel end-stop bump & hull resonance when shutters hit full travel.
      const stopAt = Math.floor(2.34 * rate);
      ping(out, rate, stopAt, 48, -0.22, 0.22, 0.95);
      ping(out, rate, stopAt + Math.floor(0.008 * rate), 175, -0.05, 0.11, 0.58);
      ping(out, rate, stopAt + Math.floor(0.012 * rate), 360, -0.03, 0.06, 0.32);
      noise(out, rate, next, 60, 480, 0.55, (t) => (t >= 2.33 ? decay(0.11, 0.004)(t - 2.33) : 0));
      saturate(out, 1.35);
      break;
    }
    case 'torpedoDoorClose': {
      // Hydraulic retraction & firm watertight steel seat slam + interlock dog lock:
      ping(out, rate, 0, 260, -0.05, 0.05, 0.36);
      ping(out, rate, Math.floor(0.015 * rate), 620, -0.03, 0.028, 0.24);
      let gearPhase = 0;
      let whinePhase = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        if (t < 0.1 || t > 2.26) continue;
        const env = Math.min(1, (t - 0.1) / 0.18) * Math.min(1, (2.26 - t) / 0.16);
        const chug = 0.74 + 0.26 * Math.sin(TWO_PI * 9.8 * t);
        const fBase = 112 - 34 * ((t - 0.1) / 2.16);
        gearPhase += (TWO_PI * fBase) / rate;
        whinePhase += (TWO_PI * (fBase * 2.48)) / rate;
        const mech =
          (Math.sin(gearPhase) * 0.55 +
            Math.sin(gearPhase * 1.99) * 0.26 +
            Math.sin(whinePhase) * 0.15) *
          chug;
        out[i] = (out[i] ?? 0) + mech * env * 0.46;
      }
      noise(out, rate, next, 95, 560, 0.68, (t) => {
        if (t < 0.12 || t > 2.28) return 0;
        return Math.min(1, (t - 0.12) / 0.2) * Math.min(1, (2.28 - t) / 0.18);
      });
      for (let k = 0; k < 24; k++) {
        const at = 0.2 + next() * 1.95;
        ping(
          out,
          rate,
          Math.floor(at * rate),
          190 + next() * 680,
          1.2,
          0.02 + next() * 0.035,
          0.12 + next() * 0.12,
        );
      }
      // Heavy steel-on-steel seat slam ("KLONK!") + double interlock latch clicks.
      const slamAt = Math.floor(2.26 * rate);
      ping(out, rate, slamAt, 45, -0.26, 0.24, 1.15);
      ping(out, rate, slamAt + Math.floor(0.005 * rate), 158, -0.06, 0.12, 0.72);
      ping(out, rate, slamAt + Math.floor(0.009 * rate), 385, -0.04, 0.065, 0.44);
      noise(out, rate, next, 80, 900, 0.8, (t) => (t >= 2.25 ? decay(0.09, 0.003)(t - 2.25) : 0));
      const dog1 = Math.floor(2.39 * rate);
      const dog2 = Math.floor(2.47 * rate);
      ping(out, rate, dog1, 680, -0.03, 0.03, 0.34);
      ping(out, rate, dog2, 540, -0.04, 0.04, 0.38);
      saturate(out, 1.45);
      break;
    }
    case 'torpedoLaunch': {
      // Iconic WWII compressed-air U-boat torpedo launch ("Ausstoßluft"):
      // 1) Pneumatic firing-valve snap & chest-thumping pressure impulse wave;
      // 2) Pressurized air ejection blast + brass guide-rail slide resonance as the eel exits;
      // 3) Churning underwater air-slug boil, cascading rising bubbles & receding twin-screw hum.
      let thumpPhase = 0;
      let railPhase = 0;
      let propPhase = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        // Pneumatic impulse piston thump sweeping down from 105 Hz -> 32 Hz.
        const fThump = 32 + 73 * Math.exp(-t / 0.11);
        thumpPhase += (TWO_PI * fThump) / rate;
        let s = Math.sin(thumpPhase) * decay(0.32, 0.002)(t) * 1.15;

        // Metallic tube-bore / brass rail resonance during the 0.55 s ejection slide.
        if (t < 0.65) {
          const fRail = 340 + 180 * (t / 0.65);
          railPhase += (TWO_PI * fRail) / rate;
          const slideEnv = Math.min(1, t / 0.03) * Math.exp(-Math.max(0, t - 0.18) / 0.16);
          s += (Math.sin(railPhase) * 0.2 + Math.sin(railPhase * 1.52) * 0.12) * slideEnv;
        }
        // Receding high-RPM twin-propeller cavitation buzz once the tail clears the muzzle.
        if (t > 0.25) {
          const tp = t - 0.25;
          const fProp = 165 - 35 * Math.min(1, tp / 2.8);
          propPhase += (TWO_PI * fProp) / rate;
          const propEnv = Math.min(1, tp / 0.22) * Math.exp(-tp / 1.45);
          s += (Math.sin(propPhase) * 0.12 + Math.sin(propPhase * 2.02) * 0.07) * propEnv;
        }
        out[i] = s;
      }
      // Sharp pneumatic firing-valve crack.
      ping(out, rate, 0, 520, -0.18, 0.035, 0.55);
      noise(out, rate, next, 1200, 6200, 0.85, decay(0.045, 0.001));
      // Violent compressed-air blast roaring out of the 533 mm tube mouth.
      noise(
        out,
        rate,
        next,
        240,
        3200,
        1.25,
        (t) => Math.min(1, t / 0.025) * Math.exp(-Math.max(0, t - 0.12) / 0.38),
      );
      // Deep turbulent underwater air-slug roar & cavitation boil.
      noise(
        out,
        rate,
        next,
        38,
        480,
        1.35,
        (t) => Math.min(1, t / 0.06) * Math.exp(-Math.max(0, t - 0.25) / 1.15),
      );
      // Dense cascading rising bubbles from the expanding air slug (big low glugs + fine chirps).
      for (let k = 0; k < 165; k++) {
        const at = 0.06 + next() ** 1.55 * 3.35;
        const big = k < 45;
        ping(
          out,
          rate,
          Math.floor(at * rate),
          big ? 115 + next() * 260 : 340 + next() * 1050,
          big ? 1.55 : 1.35,
          big ? 0.045 + next() * 0.055 : 0.018 + next() * 0.032,
          (big ? 0.24 : 0.16) * Math.exp(-at / 1.65),
        );
      }
      saturate(out, 1.5);
      break;
    }
    case 'hullStressDeform': {
      // Groaning steel pressure-hull ribs flexing + sharp popping rivet snaps.
      let groanPhase = 0;
      let overtonePhase = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        const env = Math.min(1, t / 0.16) * Math.exp(-Math.max(0, t - 0.35) / 0.55);
        const f = 92 - 28 * Math.min(1, t / 1.3) + 7 * Math.sin(TWO_PI * 3.1 * t);
        groanPhase += (TWO_PI * f) / rate;
        overtonePhase += (TWO_PI * (f * 2.74)) / rate;
        const metal =
          Math.sin(groanPhase) * 0.65 +
          Math.sin(groanPhase * 1.98) * 0.3 +
          Math.sin(overtonePhase) * 0.22;
        out[i] = metal * env * 0.72;
      }
      noise(out, rate, next, 120, 950, 0.52, (t) => Math.min(1, t / 0.12) * Math.exp(-t / 0.65));
      // Sharp steel rivet pings / weld cracks.
      for (let k = 0; k < 5; k++) {
        const at = 0.08 + next() * 0.95;
        ping(
          out,
          rate,
          Math.floor(at * rate),
          620 + next() * 1450,
          -0.14,
          0.025 + next() * 0.04,
          0.42 + next() * 0.25,
        );
      }
      saturate(out, 1.4);
      break;
    }
    case 'seabedImpact': {
      // Heavy muffled steel-keel impact against ocean floor + grinding rock/sediment scrape.
      let thudPhase = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        const f = 34 + 54 * Math.exp(-t / 0.09);
        thudPhase += (TWO_PI * f) / rate;
        out[i] = Math.sin(thudPhase) * decay(0.28, 0.003)(t) * 1.15;
      }
      noise(out, rate, next, 32, 240, 1.2, decay(0.36, 0.008));
      noise(out, rate, next, 160, 1100, 0.68, (t) => Math.min(1, t / 0.06) * Math.exp(-t / 0.58));
      for (let k = 0; k < 7; k++) {
        const at = 0.03 + next() * 0.45;
        ping(
          out,
          rate,
          Math.floor(at * rate),
          120 + next() * 320,
          -0.1,
          0.06 + next() * 0.09,
          0.26 * Math.exp(-at / 0.4),
        );
      }
      saturate(out, 1.45);
      break;
    }
    case 'hullImplosion': {
      // Short, brutally violent hydrostatic pressure-hull collapse:
      // 1) Instantaneous inward steel crunch + buckling bulkhead snap (0..0.28 s);
      // 2) Massive sub-bass underwater cavitation/implosion pressure pulse;
      // 3) Compact violent rushing-water & trapped-air collapse tail (no surface splash).
      let subPhase = 0;
      let crunchPhase = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        // Sharp implosive sub-bass pressure spike dropping 118 Hz -> 22 Hz in 90 ms.
        const fSub = 22 + 96 * Math.exp(-t / 0.085);
        subPhase += (TWO_PI * fSub) / rate;
        const subEnv = Math.min(1, t / 0.003) * Math.exp(-t / 0.42);
        // Harsh inharmonic buckling steel roar.
        const fCrunch = 165 - 75 * Math.min(1, t / 0.25);
        crunchPhase += (TWO_PI * fCrunch) / rate;
        const crunchEnv = Math.min(1, t / 0.004) * Math.exp(-t / 0.2);
        out[i] =
          Math.sin(subPhase) * subEnv * 1.45 +
          (Math.sin(crunchPhase) * 0.55 + Math.sin(crunchPhase * 2.41) * 0.35) * crunchEnv;
      }
      // Violent metallic shearing burst (very fast collapse window).
      noise(out, rate, next, 380, 4200, 1.45, decay(0.14, 0.001));
      noise(out, rate, next, 45, 540, 1.65, decay(0.42, 0.005));
      noise(out, rate, next, 18, 120, 1.85, (t) => Math.min(1, t / 0.025) * Math.exp(-t / 0.95));
      // Rapid cluster of snapping ribs / collapsing bulkheads during the first 280 ms.
      for (let k = 0; k < 22; k++) {
        const at = next() ** 1.4 * 0.28;
        ping(
          out,
          rate,
          Math.floor(at * rate),
          210 + next() * 1350,
          -0.22,
          0.03 + next() * 0.075,
          0.45 * Math.exp(-at / 0.22),
        );
      }
      // Compact pressurized air-pocket collapse glugs following the crunch.
      for (let k = 0; k < 48; k++) {
        const at = 0.12 + next() ** 1.5 * 1.9;
        ping(
          out,
          rate,
          Math.floor(at * rate),
          95 + next() * 340,
          1.45,
          0.035 + next() * 0.055,
          0.18 * Math.exp(-at / 0.95),
        );
      }
      saturate(out, 1.75);
      break;
    }
  }
  return normalize(out);
}
