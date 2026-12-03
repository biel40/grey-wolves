import { DEG_TO_RAD, clamp } from './math.ts';

/**
 * Shared North Atlantic Gerstner-style wave spectrum (pure TypeScript, no Babylon).
 * Used identically by simulation (submarine wave attitude, projectile-ocean collision)
 * and rendering (ocean vertex shader uniforms, vessel buoyancy, wake & splash height),
 * so projectiles, gun barrels, sights and ocean visuals agree on the exact sea surface.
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

/** Deterministic hull wave motion state (heave, pitch, roll) integrated in simulation. */
export interface SeaMotionState {
  /** Vertical wave heave displacement, metres (+ = upward). */
  readonly heaveM: number;
  /** Wave-induced hull pitch, radians (Babylon convention: + = bow down). */
  readonly pitchRad: number;
  /** Wave-induced hull roll, radians (Babylon convention: + = starboard up). */
  readonly rollRad: number;
  /** Rates of the three modes (the hull's momentum in the sea). */
  readonly heaveRateMps: number;
  readonly pitchRateRadPerS: number;
  readonly rollRateRadPerS: number;
}

export const ZERO_SEA_MOTION: SeaMotionState = Object.freeze({
  heaveM: 0,
  pitchRad: 0,
  rollRad: 0,
  heaveRateMps: 0,
  pitchRateRadPerS: 0,
  rollRateRadPerS: 0,
});

/** Configurable buoyancy coupling parameters shared between simulation and submarine rendering. */
export interface SubmarineWaveConfig {
  /** Half the span of the sampling stations along the hull, m. */
  readonly buoyancyHalfLengthM: number;
  /** Sampling stations from bow to stern (>= 2). */
  readonly hullStations: number;
  /** Athwartships offset of the side samples, m. */
  readonly waveRollArmM: number;
  readonly maxWavePitchDeg: number;
  readonly maxWaveRollDeg: number;
  /** Orbital decay of the longest wave below which the sea is no longer sampled. */
  readonly waveCouplingCutoff: number;
  /** Natural periods (s) and damping ratios of the hull modes while surfaced. */
  readonly heavePeriodS: number;
  readonly pitchPeriodS: number;
  readonly rollPeriodS: number;
  readonly heaveDampingRatio: number;
  readonly pitchDampingRatio: number;
  readonly rollDampingRatio: number;
  /** Damping ratio of every mode once fully submerged (no waterplane, steadier ride). */
  readonly submergedDampingRatio: number;
  /** Submergence over which damping blends from surfaced to submerged, m. */
  readonly submergedBlendDepthM: number;
  readonly surfacedDraughtM: number;
}

export const DEFAULT_SUBMARINE_WAVE_CONFIG: SubmarineWaveConfig = Object.freeze({
  buoyancyHalfLengthM: 25,
  hullStations: 5,
  waveRollArmM: 8.5,
  maxWavePitchDeg: 3.4,
  maxWaveRollDeg: 5.8,
  waveCouplingCutoff: 0.01,
  heavePeriodS: 4.3,
  pitchPeriodS: 4,
  rollPeriodS: 8,
  heaveDampingRatio: 0.35,
  pitchDampingRatio: 0.4,
  rollDampingRatio: 0.12,
  submergedDampingRatio: 0.8,
  submergedBlendDepthM: 5,
  surfacedDraughtM: 4.74,
});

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
  /** Below the surface each component's orbital motion decays as exp(-k * depth). */
  depthM = 0,
): number {
  let y = 0;
  for (let i = 0; i < components.length; i++) {
    const c = components[i];
    if (!c) continue;
    const k = TWO_PI / c.wavelengthM;
    const omega = Math.sqrt(GRAVITY_MPS2 * k) * c.speedScale;
    const phase = k * (c.dirX * x + c.dirZ * z) - omega * timeS + c.phaseRad;
    const decay = depthM > 0 ? Math.exp(-k * depthM) : 1;
    y += c.amplitudeM * decay * Math.sin(phase);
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
 * Deterministic hull response to the sea (heave, pitch, roll), authoritative in simulation so
 * rendering, deck gun, gunner camera and ballistic muzzles agree.
 *
 * The same wave field as the ocean is sampled at `hullStations` stations from bow to stern, on
 * both sides. Heave follows the mean elevation, pitch the least-squares slope along the hull and
 * roll the athwartships slope, so waves shorter than the hull average out. Each mode is a damped
 * mass-spring oscillator (natural period and damping ratio per mode) integrated implicitly, so
 * the boat lags, overshoots a little and carries its motion through the surface instead of
 * snapping to the waves. Below the surface each component's orbital motion decays with
 * exp(-k·depth): short chop dies within metres, the long swell is still felt at periscope depth.
 */
export function stepSubmarineSeaMotion(
  prev: SeaMotionState,
  x: number,
  z: number,
  headingDeg: number,
  keelDepthM: number,
  timeS: number,
  dtS: number,
  cfg: SubmarineWaveConfig = DEFAULT_SUBMARINE_WAVE_CONFIG,
  components: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
): SeaMotionState {
  const submergenceM = Math.max(0, keelDepthM - cfg.surfacedDraughtM);
  const target = hullWaveTarget(x, z, headingDeg, submergenceM, timeS, cfg, components);
  const blend = clamp(submergenceM / cfg.submergedBlendDepthM, 0, 1);
  const damping = (surfaced: number): number =>
    surfaced + (cfg.submergedDampingRatio - surfaced) * blend;

  const heave = spring(
    prev.heaveM,
    prev.heaveRateMps,
    target.heaveM,
    cfg.heavePeriodS,
    damping(cfg.heaveDampingRatio),
    dtS,
  );
  const pitch = spring(
    prev.pitchRad,
    prev.pitchRateRadPerS,
    target.pitchRad,
    cfg.pitchPeriodS,
    damping(cfg.pitchDampingRatio),
    dtS,
  );
  const roll = spring(
    prev.rollRad,
    prev.rollRateRadPerS,
    target.rollRad,
    cfg.rollPeriodS,
    damping(cfg.rollDampingRatio),
    dtS,
  );

  return Object.freeze({
    heaveM: heave.value,
    pitchRad: pitch.value,
    rollRad: roll.value,
    heaveRateMps: heave.rate,
    pitchRateRadPerS: pitch.rate,
    rollRateRadPerS: roll.rate,
  });
}

interface HullWaveTarget {
  readonly heaveM: number;
  readonly pitchRad: number;
  readonly rollRad: number;
}

const CALM: HullWaveTarget = Object.freeze({ heaveM: 0, pitchRad: 0, rollRad: 0 });

/** Number of hull stations sampled along the keel (at least bow and stern). */
export function hullStationCount(cfg: SubmarineWaveConfig): number {
  return Math.max(2, Math.round(cfg.hullStations));
}

/** Distance of station `index` from amidships along the keel, m (+ = toward the bow). */
export function hullStationOffsetM(index: number, cfg: SubmarineWaveConfig): number {
  return cfg.buoyancyHalfLengthM * (-1 + (2 * index) / (hullStationCount(cfg) - 1));
}

/**
 * Quasi-static attitude the sea would impose on the hull right now (spring targets), from the
 * surface sampled at each station and `waveRollArmM` to either side.
 */
export function hullWaveTarget(
  x: number,
  z: number,
  headingDeg: number,
  submergenceM: number,
  timeS: number,
  cfg: SubmarineWaveConfig = DEFAULT_SUBMARINE_WAVE_CONFIG,
  components: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
): HullWaveTarget {
  if (longestWaveDecay(submergenceM, components) < cfg.waveCouplingCutoff) return CALM;
  const headingRad = headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(headingRad);
  const cosH = Math.cos(headingRad);
  const arm = cfg.waveRollArmM;
  const stations = hullStationCount(cfg);
  let sum = 0;
  let slopeNum = 0;
  let slopeDen = 0;
  let side = 0;
  for (let i = 0; i < stations; i++) {
    const s = hullStationOffsetM(i, cfg);
    const sx = x + sinH * s;
    const sz = z + cosH * s;
    const stbd = sampleWaveHeight(
      sx + cosH * arm,
      sz - sinH * arm,
      timeS,
      components,
      submergenceM,
    );
    const port = sampleWaveHeight(
      sx - cosH * arm,
      sz + sinH * arm,
      timeS,
      components,
      submergenceM,
    );
    const mid = (stbd + port) * 0.5;
    sum += mid;
    slopeNum += s * mid;
    slopeDen += s * s;
    side += stbd - port;
  }
  const maxPitch = cfg.maxWavePitchDeg * DEG_TO_RAD;
  const maxRoll = cfg.maxWaveRollDeg * DEG_TO_RAD;
  return {
    heaveM: sum / stations,
    // Positive rx pitches the bow (+Z) down in Babylon: a sea rising toward the bow lifts it.
    pitchRad: clamp(-Math.atan(slopeNum / slopeDen), -maxPitch, maxPitch),
    // Positive rz lifts starboard (+X).
    rollRad: clamp(Math.atan(side / stations / (2 * arm)), -maxRoll, maxRoll),
  };
}

/** Orbital decay of the longest component at `depthM` (the strongest motion left there). */
function longestWaveDecay(depthM: number, components: readonly WaveComponent[]): number {
  let longest = 0;
  for (const c of components) longest = Math.max(longest, c.wavelengthM);
  return longest > 0 ? Math.exp(-waveNumber(longest) * depthM) : 0;
}

/** Damped oscillator toward `target`, backward Euler (stable for any step). */
function spring(
  value: number,
  rate: number,
  target: number,
  periodS: number,
  dampingRatio: number,
  dtS: number,
): { readonly value: number; readonly rate: number } {
  if (!(dtS > 0)) return { value, rate };
  const w = TWO_PI / periodS;
  const nextRate =
    (rate + dtS * w * w * (target - value)) / (1 + 2 * dampingRatio * w * dtS + w * w * dtS * dtS);
  return { value: value + nextRate * dtS, rate: nextRate };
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
