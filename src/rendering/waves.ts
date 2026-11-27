/**
 * Shared North Atlantic Gerstner-style wave spectrum (pure TypeScript, no Babylon).
 * Used identically on the CPU (submarine heave/pitch/roll, bow foam and stern wake
 * elevation) and on the GPU (ocean vertex shader uniforms), so the boat floats on
 * the exact water surface that is rendered.
 */

export interface WaveComponent {
  /** Normalized propagation direction in XZ. */
  readonly dirX: number;
  readonly dirZ: number;
  /** Wavelength in metres. */
  readonly wavelengthM: number;
  /** Wave amplitude (half peak-to-trough) in metres. */
  readonly amplitudeM: number;
  /** Gerstner horizontal steepness (0 = pure sine, < 1 / (k*A*N) avoids loops). */
  readonly steepness: number;
  /** Phase speed multiplier relative to deep-water dispersion sqrt(g * k). */
  readonly speedScale: number;
  /** Initial phase offset in radians. */
  readonly phaseRad: number;
}

export interface WaveSample {
  /** Vertical displacement Y (m) at world (x, z, timeS). */
  y: number;
  /** Analytical surface normal (unit length). */
  normalX: number;
  normalY: number;
  normalZ: number;
  /** Crest factor in [0, 1] for whitecap foam. */
  crest: number;
}

const GRAVITY_MPS2 = 9.81;
const TWO_PI = Math.PI * 2;

function wave(
  angleDeg: number,
  wavelengthM: number,
  amplitudeM: number,
  steepness: number,
  speedScale = 1,
  phaseRad = 0,
): WaveComponent {
  const rad = (angleDeg * Math.PI) / 180;
  return Object.freeze({
    dirX: Math.cos(rad),
    dirZ: Math.sin(rad),
    wavelengthM,
    amplitudeM,
    steepness,
    speedScale,
    phaseRad,
  });
}

/**
 * Eight-component Beaufort 3–4 North Atlantic swell + wind chop.
 * Non-harmonic wavelengths and varied directions avoid visible tiling.
 * Fixed count (8) matches the GLSL uniform arrays in the ocean shader.
 */
export const WAVE_COUNT = 8;

export const DEFAULT_WAVE_COMPONENTS: readonly WaveComponent[] = Object.freeze([
  // Primary Atlantic swell (long wavelength, smooth rolling pitch/heave).
  wave(28, 88, 0.34, 0.32, 1.0, 0.0),
  // Secondary cross-swell giving natural gentle roll.
  wave(114, 53, 0.2, 0.28, 1.0, 1.3),
  // Mid wind-wave train.
  wave(58, 29, 0.12, 0.3, 1.04, 2.7),
  // Oblique wind-wave train.
  wave(342, 19.5, 0.08, 0.28, 1.06, 0.4),
  // Short chop.
  wave(163, 13.2, 0.05, 0.25, 1.1, 0.8),
  // Cross chop.
  wave(218, 8.7, 0.032, 0.22, 1.14, 4.1),
  // Steep wind ripple.
  wave(83, 5.9, 0.02, 0.2, 1.18, 2.1),
  // Fine surface chop.
  wave(296, 4.1, 0.012, 0.18, 1.22, 5.3),
]);

export function waveNumber(wavelengthM: number): number {
  return TWO_PI / wavelengthM;
}

export function angularSpeed(wavelengthM: number, speedScale: number): number {
  const k = waveNumber(wavelengthM);
  return Math.sqrt(GRAVITY_MPS2 * k) * speedScale;
}

export function createWaveSample(): WaveSample {
  return { y: 0, normalX: 0, normalY: 1, normalZ: 0, crest: 0 };
}

/**
 * Fast allocation-free vertical surface elevation at world (x, z, timeS).
 * Uses the exact same phase formula as the ocean vertex shader:
 *   phase = k * (dirX * x + dirZ * z) - omega * timeS + phaseRad
 *   y = sum(A * sin(phase))
 */
export function sampleWaveHeight(
  x: number,
  z: number,
  timeS: number,
  components: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
): number {
  let y = 0;
  for (let i = 0; i < components.length; i++) {
    const c = components[i];
    if (!c) continue;
    const k = TWO_PI / c.wavelengthM;
    const omega = Math.sqrt(GRAVITY_MPS2 * k) * c.speedScale;
    const phase = k * (c.dirX * x + c.dirZ * z) - omega * timeS + c.phaseRad;
    y += c.amplitudeM * Math.sin(phase);
  }
  return y;
}

/**
 * Allocation-free elevation, analytical normal and crest factor at world (x, z, timeS).
 */
export function sampleWave(
  x: number,
  z: number,
  timeS: number,
  out: WaveSample,
  components: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
): WaveSample {
  let y = 0;
  let dydx = 0;
  let dydz = 0;
  let maxAmp = 0;

  for (let i = 0; i < components.length; i++) {
    const c = components[i];
    if (!c) continue;
    const k = TWO_PI / c.wavelengthM;
    const omega = Math.sqrt(GRAVITY_MPS2 * k) * c.speedScale;
    const phase = k * (c.dirX * x + c.dirZ * z) - omega * timeS + c.phaseRad;
    const s = Math.sin(phase);
    const cs = Math.cos(phase);
    y += c.amplitudeM * s;
    const slope = k * c.amplitudeM * cs;
    dydx += c.dirX * slope;
    dydz += c.dirZ * slope;
    maxAmp += c.amplitudeM;
  }

  const invLen = 1 / Math.hypot(dydx, 1, dydz);
  out.y = y;
  out.normalX = -dydx * invLen;
  out.normalY = invLen;
  out.normalZ = -dydz * invLen;
  const normalizedHeight = maxAmp > 0 ? (y / maxAmp + 1) * 0.5 : 0.5;
  out.crest = Math.min(1, Math.max(0, (normalizedHeight - 0.62) / 0.38));
  return out;
}

/**
 * Packs wave components into two Float32Arrays (vec4 per wave) for GLSL uniforms:
 * - dirAmp:   [dirX, dirZ, amplitudeM, steepness]
 * - freqData: [k, omega, phaseRad, wavelengthM]
 */
export function packWaveUniforms(components: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS): {
  readonly dirAmp: Float32Array;
  readonly freqData: Float32Array;
} {
  const dirAmp = new Float32Array(WAVE_COUNT * 4);
  const freqData = new Float32Array(WAVE_COUNT * 4);
  for (let i = 0; i < WAVE_COUNT; i++) {
    const c = components[i];
    if (!c) continue;
    const k = waveNumber(c.wavelengthM);
    const omega = angularSpeed(c.wavelengthM, c.speedScale);
    const o = i * 4;
    dirAmp[o] = c.dirX;
    dirAmp[o + 1] = c.dirZ;
    dirAmp[o + 2] = c.amplitudeM;
    dirAmp[o + 3] = c.steepness;
    freqData[o] = k;
    freqData[o + 1] = omega;
    freqData[o + 2] = c.phaseRad;
    freqData[o + 3] = c.wavelengthM;
  }
  return { dirAmp, freqData };
}
