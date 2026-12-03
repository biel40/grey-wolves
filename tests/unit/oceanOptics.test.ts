import { describe, expect, it } from 'vitest';
import {
  getLightingConfig,
  underwaterRefractionBackgroundToRef,
} from '../../src/rendering/lighting.ts';
import {
  computeDepthLighting,
  computeExtinctionRGB,
  computeInScatterColor,
  computeOpticalPathLengths,
  computeTransmittanceRGB,
  createDepthLightSample,
  createOpticalPathLengths,
  DEFAULT_OCEAN_OPTICAL_CONFIG,
  getOceanOpticalQualityFlags,
  refractedSunCosine,
  resolveOceanOpticalConfig,
} from '../../src/rendering/oceanOptics.ts';
import {
  buildWaveHeightGlsl,
  OCEAN_OPTICS_GLSL,
  OCEAN_OPTICS_UNIFORM_NAMES,
} from '../../src/rendering/oceanOpticsGlsl.ts';
import { OceanOpticsUniforms } from '../../src/rendering/underwaterOpticsPlugin.ts';
import { DEFAULT_WAVE_COMPONENTS } from '../../src/rendering/waves.ts';

describe('oceanOptics — Beer-Lambert transmittance and optical path decomposition', () => {
  it('computes Beer-Lambert spectral transmittance where red attenuates faster than green/blue', () => {
    const t0 = { r: 0, g: 0, b: 0 };
    computeTransmittanceRGB(0, DEFAULT_OCEAN_OPTICAL_CONFIG, t0);
    expect(t0).toEqual({ r: 1, g: 1, b: 1 });

    const t10 = { r: 0, g: 0, b: 0 };
    const t30 = { r: 0, g: 0, b: 0 };
    const t100 = { r: 0, g: 0, b: 0 };
    computeTransmittanceRGB(10, DEFAULT_OCEAN_OPTICAL_CONFIG, t10);
    computeTransmittanceRGB(30, DEFAULT_OCEAN_OPTICAL_CONFIG, t30);
    computeTransmittanceRGB(100, DEFAULT_OCEAN_OPTICAL_CONFIG, t100);

    // Close range (10 m) retains high visibility and detail contrast.
    expect(t10.g).toBeGreaterThan(0.75);
    expect(t10.b).toBeGreaterThan(0.72);
    expect(t10.r).toBeLessThan(t10.g);

    // Spectral selectivity: green penetrates furthest in North Atlantic water, red least.
    expect(t30.g).toBeGreaterThan(t30.b);
    expect(t30.b).toBeGreaterThan(t30.r);

    // Monotonic exponential decay with optical path length.
    expect(t100.g).toBeLessThan(t30.g);
    expect(t30.g).toBeLessThan(t10.g);
    expect(t100.g).toBeGreaterThan(0.08); // silhouette still perceptible at 100 m
  });

  it('scales extinction linearly with waterTurbidity', () => {
    const clear = resolveOceanOpticalConfig('high', { waterTurbidity: 0.6 });
    const murky = resolveOceanOpticalConfig('high', { waterTurbidity: 1.8 });
    const extClear = { r: 0, g: 0, b: 0 };
    const extMurky = { r: 0, g: 0, b: 0 };
    computeExtinctionRGB(clear, extClear);
    computeExtinctionRGB(murky, extMurky);
    expect(extMurky.g / extClear.g).toBeCloseTo(3, 6);
  });

  it('separates air and underwater ray path lengths accurately across all four air/water cases', () => {
    const out = createOpticalPathLengths();

    // Both above water -> 100% air path.
    computeOpticalPathLengths(10, 5, 0, 50, out);
    expect(out.airPathM).toBeCloseTo(50, 6);
    expect(out.underwaterPathM).toBe(0);

    // Both underwater -> 100% underwater path.
    computeOpticalPathLengths(-10, -25, 0, 40, out);
    expect(out.airPathM).toBe(0);
    expect(out.underwaterPathM).toBeCloseTo(40, 6);

    // Camera above water (+10 m), ship hull below (-10 m): 50/50 split.
    computeOpticalPathLengths(10, -10, 0, 100, out);
    expect(out.airPathM).toBeCloseTo(50, 6);
    expect(out.underwaterPathM).toBeCloseTo(50, 6);
    expect(out.cameraDepthM).toBe(-10);
    expect(out.objectDepthM).toBe(10);

    // Camera underwater (-5 m), ship bridge above (+15 m): 25% water, 75% air.
    computeOpticalPathLengths(-5, 15, 0, 80, out);
    expect(out.underwaterPathM).toBeCloseTo(20, 6);
    expect(out.airPathM).toBeCloseTo(60, 6);

    // Optical coherence: observing a hull at -15 m from 15 m away underwater has LESS
    // underwater path attenuation than observing the same hull from 40 m away at +10 m altitude
    // when looking at steep-to-oblique angle with longer underwater leg.
    const fromUnderClose = createOpticalPathLengths();
    const fromAboveOblique = createOpticalPathLengths();
    computeOpticalPathLengths(-15, -15, 0, 15, fromUnderClose);
    computeOpticalPathLengths(10, -15, 0, 60, fromAboveOblique);
    expect(fromUnderClose.underwaterPathM).toBeLessThan(fromAboveOblique.underwaterPathM);
  });
});

describe('oceanOptics — depth-dependent lighting and North Atlantic in-scattering', () => {
  it('progressively darkens illumination smoothly across 5, 15, 30, 50, 100, 150 and 200 m', () => {
    const day = getLightingConfig('day');
    const depths = [0, 5, 15, 30, 50, 100, 150, 200];
    const samples = depths.map((d) => {
      const s = createDepthLightSample();
      computeDepthLighting(d, day.sunDirection.y, DEFAULT_OCEAN_OPTICAL_CONFIG, s);
      return { d, ...s };
    });

    // Strict monotonic decrease of natural light with depth.
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]!.scalar).toBeLessThan(samples[i - 1]!.scalar);
      expect(samples[i]!.sunG).toBeLessThan(samples[i - 1]!.sunG);
    }

    // 0-10 m: bright daytime illumination.
    expect(samples[1]!.scalar).toBeGreaterThan(0.75);
    // 10-30 m: cool tones dominate (red drops far below green/blue).
    expect(samples[3]!.sunR).toBeLessThan(samples[3]!.sunG * 0.4);
    // 30-75 m: noticeably darker yet non-zero ambient for close detail.
    expect(samples[4]!.scalar).toBeGreaterThan(0.25);
    expect(samples[4]!.scalar).toBeLessThan(0.55);
    // 150-200 m: very dark abyssal environment.
    expect(samples[7]!.scalar).toBeLessThan(0.08);
    expect(samples[7]!.ambientB).toBeGreaterThan(0);
  });

  it('refracts grazing sunset light via Snell law and reacts to day vs night presets', () => {
    const day = getLightingConfig('day');
    const sunset = getLightingConfig('sunset');
    const night = getLightingConfig('night');

    // Even grazing sunset rays refract inside the 48.6° underwater cone (cos >= 0.65).
    expect(refractedSunCosine(sunset.sunDirection.y)).toBeGreaterThan(0.65);
    expect(refractedSunCosine(day.sunDirection.y)).toBeGreaterThan(
      refractedSunCosine(sunset.sunDirection.y),
    );

    const dayScatter = { r: 0, g: 0, b: 0 };
    const nightScatter = { r: 0, g: 0, b: 0 };
    computeInScatterColor(15, 0, day, DEFAULT_OCEAN_OPTICAL_CONFIG, dayScatter);
    computeInScatterColor(15, 0, night, DEFAULT_OCEAN_OPTICAL_CONFIG, nightScatter);
    expect(dayScatter.g).toBeGreaterThan(nightScatter.g * 2);

    // Directional vertical gradient: brighter looking up than down.
    const up = { r: 0, g: 0, b: 0 };
    const down = { r: 0, g: 0, b: 0 };
    computeInScatterColor(20, 0.9, day, DEFAULT_OCEAN_OPTICAL_CONFIG, up);
    computeInScatterColor(20, -0.9, day, DEFAULT_OCEAN_OPTICAL_CONFIG, down);
    expect(up.g).toBeGreaterThan(down.g);
    // Sober North Atlantic blue-green: red stays well below green and blue.
    expect(up.r).toBeLessThan(up.g * 0.7);
  });

  it('keeps core absorption/scattering consistent across low, medium and high quality presets', () => {
    const low = resolveOceanOpticalConfig('low');
    const med = resolveOceanOpticalConfig('medium');
    const high = resolveOceanOpticalConfig('high');

    // Beer-Lambert clarity does NOT depend on enabling High quality.
    expect(low.absorptionRGB).toEqual(high.absorptionRGB);
    expect(low.scatteringRGB).toEqual(high.scatteringRGB);
    expect(med.waterTurbidity).toEqual(high.waterTurbidity);

    // Quality features scale cleanly across tiers.
    expect(getOceanOpticalQualityFlags('low').refractionTexture).toBe(false);
    expect(getOceanOpticalQualityFlags('medium').refractionTexture).toBe(true);
    expect(getOceanOpticalQualityFlags('high').refractionResolutionScale).toBeGreaterThan(
      getOceanOpticalQualityFlags('medium').refractionResolutionScale,
    );
    expect(low.sunRayIntensity).toBe(0);
    expect(med.sunRayIntensity).toBeGreaterThan(0);
    expect(high.sunRayIntensity).toBeGreaterThan(med.sunRayIntensity);
    expect(low.causticsIntensity).toBe(0);
    expect(high.causticsIntensity).toBeGreaterThan(med.causticsIntensity);
  });
});

describe('OceanOpticsUniforms — far-field water colour', () => {
  it('starts at the open-water refraction background and blends to the underwater clear colour', () => {
    const lighting = getLightingConfig('day');
    const optics = new OceanOpticsUniforms(lighting);
    const open = underwaterRefractionBackgroundToRef(lighting, { r: 0, g: 0, b: 0 });
    expect(OCEAN_OPTICS_UNIFORM_NAMES).toContain('uOpticsFarField');
    expect(optics.farField.r).toBeCloseTo(open.r, 6);
    expect(optics.farField.g).toBeCloseTo(open.g, 6);
    expect(optics.farField.b).toBeCloseTo(open.b, 6);

    const underwaterClear = { r: 0.02, g: 0.2, b: 0.3 };
    optics.setFarField(1, underwaterClear);
    expect(optics.farField.r).toBeCloseTo(0.02, 6);
    expect(optics.farField.g).toBeCloseTo(0.2, 6);
    expect(optics.farField.b).toBeCloseTo(0.3, 6);

    optics.setFarField(0.5, underwaterClear);
    expect(optics.farField.g).toBeCloseTo((open.g + 0.2) / 2, 6);

    // A lighting preset change resets the open-water reference used above the surface.
    const night = getLightingConfig('night');
    optics.setLighting(night);
    optics.setFarField(0, underwaterClear);
    expect(optics.farField.b).toBeCloseTo(
      underwaterRefractionBackgroundToRef(night, { r: 0, g: 0, b: 0 }).b,
      6,
    );
  });

  it('derives shared GLSL wave height directly from DEFAULT_WAVE_COMPONENTS (zero drift)', () => {
    const fn = buildWaveHeightGlsl('testWaveY');
    expect(fn).toContain('float testWaveY(vec2 xz, float t)');
    for (const c of DEFAULT_WAVE_COMPONENTS) {
      expect(fn).toContain(c.amplitudeM.toFixed(4));
    }
    expect(OCEAN_OPTICS_GLSL).toContain('float opticsApproxWaveY(vec2 xz, float t)');
    expect(OCEAN_OPTICS_GLSL).toContain(DEFAULT_WAVE_COMPONENTS[0]!.amplitudeM.toFixed(4));
  });
});
