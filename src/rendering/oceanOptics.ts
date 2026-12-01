import type { GraphicsQuality } from '../core/visualSettings.ts';
import { clamp } from '../simulation/math.ts';
import type { LightingConfig } from './lighting.ts';

/** Quality tier for the centralized ocean & underwater optical system. */
export type WaterQualityPreset = GraphicsQuality;

/** RGB triplet in linear/normalized [0..∞) units (allocation-free plain tuple). */
export type RgbTuple = readonly [number, number, number];

/** Mutable RGB target for allocation-free optical evaluations. */
export interface MutableRgb {
  r: number;
  g: number;
  b: number;
}

/** Smooth depth-dependent light attenuation parameters (all distances in metres). */
export interface DepthLightAttenuationConfig {
  /** Spectral extinction rates (1/m) for downwelling direct sunlight along the water column. */
  readonly sunColumnExtinctionRGB: RgbTuple;
  /** e-folding depth (m) for downwelling ambient diffuse skylight penetration. */
  readonly ambientDecayDepthM: number;
  /** Depth (m) over which ambient light shifts completely to cold deep Atlantic blue-green. */
  readonly chromaticShiftDepthM: number;
  /** Fraction of surface sunlight transmitted across the air-water interface (0..1). */
  readonly surfaceTransmission: number;
  /** Residual ambient floor at abyssal depth (scaled by surface skylight luminance). */
  readonly minAmbientFloor: number;
  /** Waterline vertical transition feather (m) to prevent hard seams on partially submerged hulls. */
  readonly waterlineFeatherM: number;
}

/**
 * Centralized, physically inspired optical configuration for the North Atlantic ocean
 * and underwater volume. Shared across the ocean surface/underside, all vessel PBR/Standard
 * materials, seabed, underwater particles, and atmosphere/sun-ray passes.
 */
export interface OceanOpticalConfig {
  /** Spectral absorption coefficients per metre (Beer-Lambert RGB; red absorbs fastest). */
  readonly absorptionRGB: RgbTuple;
  /** Volume scattering coefficients per metre (RGB; green-blue scatters furthest in North Atlantic). */
  readonly scatteringRGB: RgbTuple;
  /** Global turbidity multiplier (1.0 = standard North Atlantic, >1 = murkier, <1 = clearer). */
  readonly waterTurbidity: number;
  /** Progressive depth-dependent sunlight and ambient light decay profile. */
  readonly depthLightAttenuation: DepthLightAttenuationConfig;
  /** Multiplier for underwater ambient volume fill and diffuse scatter brightness. */
  readonly underwaterAmbientIntensity: number;
  /** Surface refraction distortion amplitude driven by live ocean wave normals. */
  readonly surfaceRefractionStrength: number;
  /** Analytical underwater sun-ray (god-ray) intensity (0 disables). */
  readonly sunRayIntensity: number;
  /** Shallow-water projected caustics intensity on submerged hulls and seabed (0 disables). */
  readonly causticsIntensity: number;
  /** Multiplier for suspended underwater particulate ("marine snow") density. */
  readonly particleDensity: number;
  /** Active optical quality tier ('low' | 'medium' | 'high'). */
  readonly waterQualityPreset: WaterQualityPreset;
}

/** Partial override bag for runtime tuning or dev optical inspection. */
export interface OceanOpticalOverrides {
  readonly absorptionRGB?: RgbTuple;
  readonly scatteringRGB?: RgbTuple;
  readonly waterTurbidity?: number;
  readonly depthLightAttenuation?: Partial<DepthLightAttenuationConfig>;
  readonly underwaterAmbientIntensity?: number;
  readonly surfaceRefractionStrength?: number;
  readonly sunRayIntensity?: number;
  readonly causticsIntensity?: number;
  readonly particleDensity?: number;
  readonly waterQualityPreset?: WaterQualityPreset;
}

/** Quality-derived feature gates (core Beer-Lambert visibility is identical on every tier). */
export interface OceanOpticalQualityFlags {
  readonly refractionTexture: boolean;
  readonly refractionResolutionScale: number;
  readonly sunRaysEnabled: boolean;
  readonly causticsEnabled: boolean;
  readonly waveDetailLevel: number;
}

/**
 * Baseline North Atlantic optical parameters (Jerlov Type II/III sober blue-green water).
 * Tuned so:
 * - 0–10 m: crisp daylight detail, warm hues gently receding with path length.
 * - 10–30 m: cool slate blue-green dominance, gradual dimming, sharp close-range contrast.
 * - 30–75 m: darker Atlantic mood while nearby hulls retain clear geometric/material detail.
 * - 75–150 m: substantial loss of natural light; dramatic silhouettes at range.
 * - 150–200 m: very dark abyssal volume governed by clarity and surface illumination.
 */
export const DEFAULT_OCEAN_OPTICAL_CONFIG: OceanOpticalConfig = Object.freeze({
  absorptionRGB: Object.freeze([0.036, 0.0115, 0.0138] as const),
  scatteringRGB: Object.freeze([0.0052, 0.0078, 0.0085] as const),
  waterTurbidity: 1.0,
  depthLightAttenuation: Object.freeze({
    sunColumnExtinctionRGB: Object.freeze([0.068, 0.0235, 0.0275] as const),
    ambientDecayDepthM: 64,
    chromaticShiftDepthM: 42,
    surfaceTransmission: 0.9,
    minAmbientFloor: 0.014,
    waterlineFeatherM: 0.35,
  }),
  underwaterAmbientIntensity: 1.0,
  surfaceRefractionStrength: 0.045,
  sunRayIntensity: 0.32,
  causticsIntensity: 0.42,
  particleDensity: 1.0,
  waterQualityPreset: 'medium',
});

/** Quality-tier optical multipliers (visibility & Beer-Lambert remain coherent across all 3 tiers). */
const QUALITY_OPTICS: Readonly<
  Record<
    WaterQualityPreset,
    {
      readonly refractionScale: number;
      readonly sunRayScale: number;
      readonly causticsScale: number;
      readonly particleScale: number;
      readonly flags: OceanOpticalQualityFlags;
    }
  >
> = Object.freeze({
  low: Object.freeze({
    refractionScale: 0,
    sunRayScale: 0,
    causticsScale: 0,
    particleScale: 0.4,
    flags: Object.freeze({
      refractionTexture: false,
      refractionResolutionScale: 0,
      sunRaysEnabled: false,
      causticsEnabled: false,
      waveDetailLevel: 0,
    }),
  }),
  medium: Object.freeze({
    refractionScale: 0.85,
    sunRayScale: 0.55,
    causticsScale: 0.55,
    particleScale: 0.72,
    flags: Object.freeze({
      refractionTexture: true,
      refractionResolutionScale: 0.5,
      sunRaysEnabled: true,
      causticsEnabled: true,
      waveDetailLevel: 0.55,
    }),
  }),
  high: Object.freeze({
    refractionScale: 1.0,
    sunRayScale: 1.0,
    causticsScale: 1.0,
    particleScale: 1.0,
    flags: Object.freeze({
      refractionTexture: true,
      refractionResolutionScale: 0.75,
      sunRaysEnabled: true,
      causticsEnabled: true,
      waveDetailLevel: 1.0,
    }),
  }),
});

/** Returns GPU feature flags for a water quality preset. */
export function getOceanOpticalQualityFlags(preset: WaterQualityPreset): OceanOpticalQualityFlags {
  return QUALITY_OPTICS[preset].flags;
}

/**
 * Resolves a complete `OceanOpticalConfig` for `quality` with optional overrides.
 * Core absorption, scattering and depth light attenuation stay consistent across all tiers
 * so underwater visibility never depends on selecting High.
 */
export function resolveOceanOpticalConfig(
  quality: WaterQualityPreset,
  overrides?: OceanOpticalOverrides,
): OceanOpticalConfig {
  const tier = QUALITY_OPTICS[quality];
  const base = DEFAULT_OCEAN_OPTICAL_CONFIG;
  const depthBase = base.depthLightAttenuation;
  const depthOv = overrides?.depthLightAttenuation;

  const baseRefraction = overrides?.surfaceRefractionStrength ?? base.surfaceRefractionStrength;
  const baseSunRays = overrides?.sunRayIntensity ?? base.sunRayIntensity;
  const baseCaustics = overrides?.causticsIntensity ?? base.causticsIntensity;
  const baseParticles = overrides?.particleDensity ?? base.particleDensity;

  return Object.freeze({
    absorptionRGB: overrides?.absorptionRGB ?? base.absorptionRGB,
    scatteringRGB: overrides?.scatteringRGB ?? base.scatteringRGB,
    waterTurbidity: clamp(overrides?.waterTurbidity ?? base.waterTurbidity, 0.3, 3.0),
    depthLightAttenuation: Object.freeze({
      sunColumnExtinctionRGB: depthOv?.sunColumnExtinctionRGB ?? depthBase.sunColumnExtinctionRGB,
      ambientDecayDepthM: Math.max(8, depthOv?.ambientDecayDepthM ?? depthBase.ambientDecayDepthM),
      chromaticShiftDepthM: Math.max(
        5,
        depthOv?.chromaticShiftDepthM ?? depthBase.chromaticShiftDepthM,
      ),
      surfaceTransmission: clamp(
        depthOv?.surfaceTransmission ?? depthBase.surfaceTransmission,
        0.2,
        1.0,
      ),
      minAmbientFloor: clamp(depthOv?.minAmbientFloor ?? depthBase.minAmbientFloor, 0, 0.15),
      waterlineFeatherM: clamp(depthOv?.waterlineFeatherM ?? depthBase.waterlineFeatherM, 0.05, 2),
    }),
    underwaterAmbientIntensity: clamp(
      overrides?.underwaterAmbientIntensity ?? base.underwaterAmbientIntensity,
      0.1,
      2.5,
    ),
    surfaceRefractionStrength: clamp(baseRefraction * tier.refractionScale, 0, 0.2),
    sunRayIntensity: clamp(baseSunRays * tier.sunRayScale, 0, 1.5),
    causticsIntensity: clamp(baseCaustics * tier.causticsScale, 0, 1.5),
    particleDensity: clamp(baseParticles * tier.particleScale, 0, 2.0),
    waterQualityPreset: quality,
  });
}

/** Exact ray decomposition across the local air-water boundary. */
export interface OpticalPathLengths {
  /** Camera depth below the local sea surface (m; negative when above water). */
  cameraDepthM: number;
  /** Observed point depth below the local sea surface (m; negative when above water). */
  objectDepthM: number;
  /** Total Euclidean distance between camera and observed point (m). */
  totalDistanceM: number;
  /** Length of the ray segment travelling through air (m). */
  airPathM: number;
  /** Length of the ray segment travelling through water (m). */
  underwaterPathM: number;
}

export function createOpticalPathLengths(): OpticalPathLengths {
  return {
    cameraDepthM: 0,
    objectDepthM: 0,
    totalDistanceM: 0,
    airPathM: 0,
    underwaterPathM: 0,
  };
}

/**
 * Differentiates camera depth, object depth, total distance, air segment and underwater
 * optical path length (allocation-free). Matches the GPU GLSL formulation bit-for-bit.
 */
export function computeOpticalPathLengths(
  cameraY: number,
  objectY: number,
  surfaceY: number,
  distanceM: number,
  out: OpticalPathLengths,
): OpticalPathLengths {
  const dist = Math.max(0, distanceM);
  const camDepth = surfaceY - cameraY;
  const objDepth = surfaceY - objectY;

  out.cameraDepthM = camDepth;
  out.objectDepthM = objDepth;
  out.totalDistanceM = dist;

  if (camDepth <= 0 && objDepth <= 0) {
    out.airPathM = dist;
    out.underwaterPathM = 0;
  } else if (camDepth > 0 && objDepth > 0) {
    out.airPathM = 0;
    out.underwaterPathM = dist;
  } else if (camDepth <= 0 && objDepth > 0) {
    const airFrac = -camDepth / Math.max(1e-4, objDepth - camDepth);
    out.airPathM = dist * airFrac;
    out.underwaterPathM = dist * (1 - airFrac);
  } else {
    const waterFrac = camDepth / Math.max(1e-4, camDepth - objDepth);
    out.underwaterPathM = dist * waterFrac;
    out.airPathM = dist * (1 - waterFrac);
  }
  return out;
}

/** Computes total spectral extinction `(absorptionRGB + scatteringRGB) * waterTurbidity`. */
export function computeExtinctionRGB(config: OceanOpticalConfig, out: MutableRgb): MutableRgb {
  const t = config.waterTurbidity;
  out.r = (config.absorptionRGB[0] + config.scatteringRGB[0]) * t;
  out.g = (config.absorptionRGB[1] + config.scatteringRGB[1]) * t;
  out.b = (config.absorptionRGB[2] + config.scatteringRGB[2]) * t;
  return out;
}

/**
 * Beer-Lambert spectral transmittance along an underwater optical path:
 * `transmittance = exp(-extinctionRGB * underwaterPathLength)`.
 */
export function computeTransmittanceRGB(
  underwaterPathLengthM: number,
  config: OceanOpticalConfig,
  out: MutableRgb,
): MutableRgb {
  const path = Math.max(0, underwaterPathLengthM);
  if (path <= 0) {
    out.r = 1;
    out.g = 1;
    out.b = 1;
    return out;
  }
  const t = config.waterTurbidity;
  const extR = (config.absorptionRGB[0] + config.scatteringRGB[0]) * t;
  const extG = (config.absorptionRGB[1] + config.scatteringRGB[1]) * t;
  const extB = (config.absorptionRGB[2] + config.scatteringRGB[2]) * t;
  out.r = Math.exp(-extR * path);
  out.g = Math.exp(-extG * path);
  out.b = Math.exp(-extB * path);
  return out;
}

/** Depth-dependent underwater illumination state for a given object depth & lighting preset. */
export interface DepthLightSample {
  /** Spectral direct sunlight transmission reaching `depthM` (RGB in [0..1]). */
  sunR: number;
  sunG: number;
  sunB: number;
  /** Ambient downwelling diffuse light reaching `depthM` (RGB in [0..1]). */
  ambientR: number;
  ambientG: number;
  ambientB: number;
  /** Combined scalar luminance multiplier for particles / diagnostics in [0..1]. */
  scalar: number;
}

export function createDepthLightSample(): DepthLightSample {
  return { sunR: 1, sunG: 1, sunB: 1, ambientR: 1, ambientG: 1, ambientB: 1, scalar: 1 };
}

/**
 * Refracted cosine of sunlight inside water via Snell's law (`n = 1.333`).
 * Even at grazing sunset angles, water refracts sunlight into a 48.6° half-angle cone.
 */
export function refractedSunCosine(sunDirectionY: number): number {
  const sunElev = clamp(-sunDirectionY, 0, 1);
  const sinAirSq = Math.max(0, 1 - sunElev * sunElev);
  return Math.sqrt(Math.max(0.43, 1 - sinAirSq / 1.777));
}

/**
 * Evaluates progressive depth-dependent sunlight and ambient light attenuation.
 * Independent of camera distance; reacts smoothly to sun elevation, turbidity, and time of day.
 */
export function computeDepthLighting(
  depthM: number,
  sunDirectionY: number,
  config: OceanOpticalConfig,
  out: DepthLightSample,
): DepthLightSample {
  const d = Math.max(0, depthM);
  const att = config.depthLightAttenuation;
  if (d <= 0) {
    out.sunR = 1;
    out.sunG = 1;
    out.sunB = 1;
    out.ambientR = 1;
    out.ambientG = 1;
    out.ambientB = 1;
    out.scalar = 1;
    return out;
  }

  const turbScale = 0.65 + 0.35 * config.waterTurbidity;
  const cosSunW = refractedSunCosine(sunDirectionY);
  const sunColM = (d / cosSunW) * turbScale;

  // Smooth entry across the first ~35 cm below the wave surface so hulls never show a hard cut.
  const u = clamp(d / att.waterlineFeatherM, 0, 1);
  const submerge = u * u * (3 - 2 * u);

  const trans = att.surfaceTransmission;
  const rawSunR = trans * Math.exp(-att.sunColumnExtinctionRGB[0] * sunColM);
  const rawSunG = trans * Math.exp(-att.sunColumnExtinctionRGB[1] * sunColM);
  const rawSunB = trans * Math.exp(-att.sunColumnExtinctionRGB[2] * sunColM);

  const ambDecay = Math.exp(-(d * turbScale) / att.ambientDecayDepthM);
  const ambBase =
    (att.minAmbientFloor + (1 - att.minAmbientFloor) * ambDecay) *
    config.underwaterAmbientIntensity;
  const shift = clamp(d / att.chromaticShiftDepthM, 0, 1);
  // Cold North Atlantic blue-green ambient chromaticity shift with depth.
  const rawAmbR = ambBase * (1 - shift * 0.62);
  const rawAmbG = ambBase * (1 - shift * 0.1);
  const rawAmbB = ambBase * (1 - shift * 0.04);

  out.sunR = 1 + (rawSunR - 1) * submerge;
  out.sunG = 1 + (rawSunG - 1) * submerge;
  out.sunB = 1 + (rawSunB - 1) * submerge;
  out.ambientR = 1 + (rawAmbR - 1) * submerge;
  out.ambientG = 1 + (rawAmbG - 1) * submerge;
  out.ambientB = 1 + (rawAmbB - 1) * submerge;
  out.scalar = clamp(
    0.55 * (out.sunR * 0.21 + out.sunG * 0.72 + out.sunB * 0.07) +
      0.45 * (out.ambientR * 0.21 + out.ambientG * 0.72 + out.ambientB * 0.07),
    0,
    1,
  );
  return out;
}

/**
 * Computes the North Atlantic volume in-scattering colour for a ray at effective depth `depthM`
 * and normalized view vertical component `viewDirY` (-1 down into abyss, +1 up toward surface).
 * Reacts naturally to time of day / weather (`LightingConfig`) and water clarity.
 */
export function computeInScatterColor(
  depthM: number,
  viewDirY: number,
  lighting: LightingConfig,
  config: OceanOpticalConfig,
  out: MutableRgb,
): MutableRgb {
  const d = Math.max(0, depthM);
  const att = config.depthLightAttenuation;
  const turbScale = 0.65 + 0.35 * config.waterTurbidity;
  const cosSunW = refractedSunCosine(lighting.sunDirection.y);

  // Downwelling irradiance powering the in-scattered water volume at depth d.
  const sunDrive = Math.exp(-0.022 * (d / cosSunW) * turbScale);
  const ambDrive =
    att.minAmbientFloor + (1 - att.minAmbientFloor) * Math.exp(-(d * turbScale) / 68);
  const lightDrive = clamp(0.35 * sunDrive + 0.65 * ambDrive, att.minAmbientFloor, 1);

  // Subtle vertical radiance gradient: brighter looking upward toward the surface, darker downward.
  const upFrac = clamp(viewDirY * 0.5 + 0.5, 0, 1);
  const verticalGrad = 0.48 + 0.84 * Math.pow(upFrac, 1.35);

  // Shift shallow blue-green scatter smoothly toward cold deep abyss colour with depth.
  const deepShift = clamp(d / 120, 0, 1);
  const baseR = lighting.underwaterFog.r * (1 - deepShift * 0.68) + lighting.abyss.r * deepShift;
  const baseG = lighting.underwaterFog.g * (1 - deepShift * 0.62) + lighting.abyss.g * deepShift;
  const baseB = lighting.underwaterFog.b * (1 - deepShift * 0.55) + lighting.abyss.b * deepShift;

  // Modulate slightly by sun/sky warmth in very shallow water (e.g. subtle amber near surface at sunset).
  const surfaceTint = Math.exp(-d / 14) * 0.16;
  const scale = lightDrive * verticalGrad * config.underwaterAmbientIntensity;

  out.r = clamp(
    (baseR + lighting.sunColor.r * lighting.sunIntensity * 0.025 * surfaceTint) * scale,
    0,
    1,
  );
  out.g = clamp(
    (baseG + lighting.sunColor.g * lighting.sunIntensity * 0.035 * surfaceTint) * scale,
    0,
    1,
  );
  out.b = clamp(
    (baseB + lighting.sunColor.b * lighting.sunIntensity * 0.03 * surfaceTint) * scale,
    0,
    1,
  );
  return out;
}
