import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { LightingPreset } from '../core/visualSettings.ts';

/**
 * Sober North Atlantic lighting presets: day, overcast, sunset and night.
 * Each preset coordinates sky dome colours, exponential fog, directional sun/moon,
 * hemispheric fill, ocean shading, PBR environment reflection and nav-light glow.
 */
export interface LightingConfig {
  readonly blackout?: boolean;
  readonly id: LightingPreset;
  /** Direction the sun or moon rays travel (pointing downward into the scene). */
  readonly sunDirection: Vector3;
  readonly sunColor: Color3;
  readonly sunIntensity: number;
  readonly skyLightColor: Color3;
  readonly groundBounceColor: Color3;
  readonly skyLightIntensity: number;
  readonly ambientColor: Color3;
  readonly environmentIntensity: number;
  readonly skyZenith: Color3;
  readonly skyLowerBand: Color3;
  readonly horizonHaze: Color3;
  readonly abyss: Color3;
  readonly fogDensityAir: number;
  readonly underwaterFog: Color3;
  readonly fogDensityUnderwater: number;
  readonly seaDeep: Color3;
  readonly seaShallow: Color3;
  readonly seaSpecular: Color3;
  readonly foamColor: Color3;
  /** 0 by day; >0 makes bridge navigation lenses softly emissive at dusk/night. */
  readonly navLightIntensity: number;
  /** Night sky weight: 0 sun-lit presets, 1 moonlit night (moon, stars and cloud banks). */
  readonly night: number;
}

const dir = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z).normalize();

export const LIGHTING_CONFIGS: Readonly<Record<LightingPreset, LightingConfig>> = Object.freeze({
  day: Object.freeze({
    id: 'day',
    sunDirection: dir(-0.35, -0.58, 0.73),
    sunColor: new Color3(1.0, 0.96, 0.88),
    sunIntensity: 1.5,
    skyLightColor: new Color3(0.72, 0.79, 0.85),
    groundBounceColor: new Color3(0.22, 0.28, 0.32),
    skyLightIntensity: 0.58,
    ambientColor: new Color3(0.24, 0.27, 0.29),
    environmentIntensity: 0.95,
    skyZenith: new Color3(0.32, 0.43, 0.54),
    skyLowerBand: new Color3(0.54, 0.61, 0.66),
    horizonHaze: new Color3(0.64, 0.7, 0.73),
    abyss: new Color3(0.03, 0.065, 0.08),
    fogDensityAir: 0.00038,
    underwaterFog: new Color3(0.05, 0.13, 0.15),
    fogDensityUnderwater: 0.0065,
    seaDeep: new Color3(0.04, 0.09, 0.12),
    seaShallow: new Color3(0.12, 0.21, 0.25),
    seaSpecular: new Color3(0.85, 0.82, 0.74),
    foamColor: new Color3(0.84, 0.88, 0.9),
    navLightIntensity: 0,
    night: 0,
  }),
  overcast: Object.freeze({
    id: 'overcast',
    // Angled overcast cloud break gives subtle sculptural modeling on vertical hull flanks & tower.
    sunDirection: dir(-0.36, -0.68, 0.64),
    sunColor: new Color3(0.82, 0.86, 0.9),
    sunIntensity: 0.78,
    skyLightColor: new Color3(0.68, 0.72, 0.76),
    groundBounceColor: new Color3(0.24, 0.28, 0.31),
    skyLightIntensity: 0.82,
    ambientColor: new Color3(0.26, 0.28, 0.29),
    environmentIntensity: 0.92,
    skyZenith: new Color3(0.4, 0.44, 0.47),
    skyLowerBand: new Color3(0.52, 0.55, 0.57),
    horizonHaze: new Color3(0.57, 0.6, 0.62),
    abyss: new Color3(0.03, 0.05, 0.06),
    fogDensityAir: 0.00062,
    underwaterFog: new Color3(0.04, 0.095, 0.11),
    fogDensityUnderwater: 0.0072,
    seaDeep: new Color3(0.055, 0.085, 0.1),
    seaShallow: new Color3(0.13, 0.175, 0.195),
    seaSpecular: new Color3(0.42, 0.45, 0.47),
    foamColor: new Color3(0.76, 0.79, 0.81),
    navLightIntensity: 0.15,
    night: 0,
  }),
  sunset: Object.freeze({
    id: 'sunset',
    sunDirection: dir(-0.82, -0.19, 0.54),
    sunColor: new Color3(1.0, 0.64, 0.36),
    sunIntensity: 1.7,
    skyLightColor: new Color3(0.56, 0.52, 0.6),
    groundBounceColor: new Color3(0.2, 0.18, 0.21),
    skyLightIntensity: 0.5,
    ambientColor: new Color3(0.22, 0.18, 0.2),
    environmentIntensity: 0.88,
    skyZenith: new Color3(0.19, 0.24, 0.36),
    skyLowerBand: new Color3(0.56, 0.45, 0.43),
    horizonHaze: new Color3(0.76, 0.54, 0.4),
    abyss: new Color3(0.03, 0.04, 0.06),
    fogDensityAir: 0.00046,
    underwaterFog: new Color3(0.045, 0.085, 0.11),
    fogDensityUnderwater: 0.007,
    seaDeep: new Color3(0.035, 0.06, 0.09),
    seaShallow: new Color3(0.13, 0.15, 0.18),
    seaSpecular: new Color3(1.0, 0.62, 0.34),
    foamColor: new Color3(0.82, 0.72, 0.66),
    navLightIntensity: 0.55,
    night: 0,
  }),
  night: Object.freeze({
    id: 'night',
    sunDirection: dir(-0.74, -0.11, -0.67),
    sunColor: new Color3(0.61, 0.8, 1),
    sunIntensity: 1.24,
    skyLightColor: new Color3(0.16, 0.22, 0.3),
    groundBounceColor: new Color3(0.05, 0.08, 0.11),
    skyLightIntensity: 0.38,
    ambientColor: new Color3(0.06, 0.08, 0.11),
    environmentIntensity: 0.48,
    skyZenith: new Color3(0.008, 0.025, 0.061),
    skyLowerBand: new Color3(0.078, 0.139, 0.209),
    horizonHaze: new Color3(0.145, 0.212, 0.274),
    abyss: new Color3(0.01, 0.02, 0.03),
    fogDensityAir: 0.00052,
    underwaterFog: new Color3(0.015, 0.04, 0.055),
    fogDensityUnderwater: 0.0085,
    seaDeep: new Color3(0.012, 0.025, 0.04),
    seaShallow: new Color3(0.035, 0.065, 0.09),
    seaSpecular: new Color3(0.44, 0.59, 0.72),
    foamColor: new Color3(0.35, 0.48, 0.58),
    navLightIntensity: 1.0,
    night: 1,
  }),
});

type MutableLighting = { -readonly [K in keyof LightingConfig]: LightingConfig[K] };

/** March Atlantic. Key light points towards the boat from just above the convoy. */
export function atlanticNight(fogDensityAir: number): LightingConfig {
  return {
    ...LIGHTING_CONFIGS.night,
    blackout: true,
    navLightIntensity: 0,
    fogDensityAir,
    sunDirection: dir(0.046, -0.146, 1),
    sunColor: new Color3(0.72, 0.81, 0.88),
    sunIntensity: 0.46,
    skyLightColor: new Color3(0.28, 0.36, 0.45),
    skyLightIntensity: 0.41,
    groundBounceColor: new Color3(0.06, 0.095, 0.12),
    ambientColor: new Color3(0.095, 0.135, 0.17),
    environmentIntensity: 0.36,
    skyZenith: new Color3(0.019, 0.043, 0.079),
    skyLowerBand: new Color3(0.075, 0.124, 0.184),
    horizonHaze: new Color3(0.17, 0.238, 0.304),
    seaDeep: new Color3(0.023, 0.07, 0.11),
    seaShallow: new Color3(0.048, 0.108, 0.154),
    seaSpecular: new Color3(0.51, 0.6, 0.68),
    foamColor: new Color3(0.5, 0.59, 0.64),
    underwaterFog: new Color3(0.036, 0.103, 0.155),
    abyss: new Color3(0.005, 0.017, 0.031),
  };
}
const channels = Object.keys(LIGHTING_CONFIGS.day) as (keyof LightingConfig)[];

/**
 * Twilight path used when a blend crosses between a sun-lit preset and night: the sun sinks on its
 * own bearing and fades (reddening) until `sunsetAt`, the key light stays dark through nautical
 * twilight, then the moon brightens from `moonriseAt` while the night sky fades in. Fractions of
 * the blend; presentation only.
 */
export const TWILIGHT = Object.freeze({
  sunsetAt: 0.5,
  moonriseAt: 0.45,
  /** Sun elevation once set, radians (below the horizon). */
  setElevationRad: -0.06,
  duskSunColor: new Color3(0.86, 0.3, 0.16),
});

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** A renderer owns its own scratch palette. Presets and other scenes remain untouched. */
export class LightingBlend {
  readonly #out: MutableLighting = { ...LIGHTING_CONFIGS.day };
  readonly #night: LightingConfig;
  constructor(night = LIGHTING_CONFIGS.night) {
    this.#night = night;
    for (const key of channels) {
      const value = this.#out[key];
      if (value instanceof Color3) Object.assign(this.#out, { [key]: value.clone() });
    }
    this.#out.sunDirection = LIGHTING_CONFIGS.day.sunDirection.clone();
  }
  between(from: LightingPreset, to: LightingPreset, amount: number): LightingConfig {
    const a = from === 'night' ? this.#night : LIGHTING_CONFIGS[from],
      b = to === 'night' ? this.#night : LIGHTING_CONFIGS[to],
      out = this.#out;
    out.id = from;
    for (let i = 0; i < channels.length; i++) {
      const key = channels[i]!;
      const x = a[key],
        y = b[key];
      if (typeof x === 'number' && typeof y === 'number') {
        (out as Record<typeof key, unknown>)[key] = x + (y - x) * amount;
      } else if (x instanceof Color3 && y instanceof Color3)
        Color3.LerpToRef(x, y, amount, out[key] as Color3);
    }
    if (a.night === b.night) {
      Vector3.LerpToRef(a.sunDirection, b.sunDirection, amount, out.sunDirection);
      out.sunDirection.normalize();
      return out;
    }
    // Crossing into or out of night: the sun sets and the moon rises instead of sliding across.
    const sun = a.night < b.night ? a : b;
    const moon = a.night < b.night ? b : a;
    const n = (out.night - sun.night) / (moon.night - sun.night);
    const sunW = clamp01(1 - n / TWILIGHT.sunsetAt);
    const moonW = clamp01((n - TWILIGHT.moonriseAt) / (1 - TWILIGHT.moonriseAt));
    if (sunW >= moonW) {
      const d = sun.sunDirection;
      const rise = Math.asin(-d.y);
      const elevation = TWILIGHT.setElevationRad + (rise - TWILIGHT.setElevationRad) * sunW;
      const flat = Math.hypot(d.x, d.z);
      const c = Math.cos(elevation) / flat;
      out.sunDirection.set(d.x * c, -Math.sin(elevation), d.z * c);
      Color3.LerpToRef(TWILIGHT.duskSunColor, sun.sunColor, sunW, out.sunColor);
      out.sunIntensity = sun.sunIntensity * sunW * Math.sqrt(sunW);
      out.id = sun.id;
    } else {
      out.sunDirection.copyFrom(moon.sunDirection);
      out.sunColor.copyFrom(moon.sunColor);
      out.sunIntensity = moon.sunIntensity * moonW;
      out.id = moon.id;
    }
    return out;
  }
}

export function getLightingConfig(preset: LightingPreset): LightingConfig {
  return LIGHTING_CONFIGS[preset];
}

/**
 * Colour of open, bottomless water seen from above through the ocean refraction pass. The ocean
 * clears its refraction target with it and the seabed fades into it with distance, so deep seabed
 * chunks never show as a darker patch against the surrounding water.
 */
export function underwaterRefractionBackgroundToRef<T extends { r: number; g: number; b: number }>(
  lighting: LightingConfig,
  out: T,
): T {
  const d = lighting.seaDeep;
  const u = lighting.underwaterFog;
  out.r = d.r * 0.65 + u.r * 0.35;
  out.g = d.g * 0.65 + u.g * 0.35;
  out.b = d.b * 0.65 + u.b * 0.35;
  return out;
}
