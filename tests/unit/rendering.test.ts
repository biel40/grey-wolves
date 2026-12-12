import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';
import { describe, expect, it } from 'vitest';
import {
  GRAPHICS_QUALITIES,
  isGraphicsQuality,
  isLightingPreset,
  LIGHTING_PRESETS,
} from '../../src/core/visualSettings.ts';
import { createPose, depthToWorldY, interpolatePose } from '../../src/rendering/coordinates.ts';
import {
  buildProceduralEnvironmentData,
  computeSkyHorizonDropSin,
  Environment,
  nightSkyWeight,
} from '../../src/rendering/environment.ts';
import {
  getLightingConfig,
  LightingBlend,
  TWILIGHT,
  underwaterRefractionBackgroundToRef,
} from '../../src/rendering/lighting.ts';
import {
  createRng,
  generateTileableHeightField,
  heightFieldToNormalMap,
} from '../../src/rendering/proceduralTextures.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import {
  createWaveSample,
  DEFAULT_WAVE_COMPONENTS,
  packWaveUniforms,
  sampleWave,
  sampleWaveHeight,
  WAVE_COUNT,
} from '../../src/rendering/waves.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import type { SubmarineState } from '../../src/simulation/types.ts';

function sub(overrides: Partial<SubmarineState>): SubmarineState {
  return {
    positionM: { x: 0, z: 0 },
    headingDeg: 0,
    speedMps: 0,
    depthM: 0,
    targetHeadingDeg: 0,
    targetSpeedMps: 0,
    targetDepthM: 0,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'CLOSED',
    torpedoDoorProgress: 0,
    torpedoesRemaining: 6,
    sternTorpedoesRemaining: 1,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(overrides.depthM ?? 0, DEFAULT_SUBMARINE_CONFIG.dive),
    ...overrides,
  };
}

describe('coordinates', () => {
  it('maps depth (positive down) to world Y (up)', () => {
    expect(depthToWorldY(30)).toBe(-30);
    expect(depthToWorldY(0)).toBe(-0);
  });

  it('interpolates position, depth, speed and heading along the shortest arc without allocating', () => {
    const out = createPose();
    const a = sub({
      positionM: { x: 0, z: 0 },
      depthM: 10,
      headingDeg: 350,
      speedMps: 2,
      periscopeExtension: 0.2,
      dive: {
        ...createDiveDynamics(10, DEFAULT_SUBMARINE_CONFIG.dive),
        verticalSpeedMps: 0.2,
        pitchDeg: 2,
        rollDeg: 1,
        ballast: 0.5,
        bowPlaneAngle: 0.2,
        sternPlaneAngle: -0.2,
      },
    });
    const b = sub({
      positionM: { x: 2, z: 4 },
      depthM: 11,
      headingDeg: 10,
      speedMps: 4,
      targetHeadingDeg: 25,
      targetDepthM: 20,
      periscopeRaised: true,
      periscopeExtension: 0.6,
      dive: {
        ...createDiveDynamics(11, DEFAULT_SUBMARINE_CONFIG.dive),
        verticalSpeedMps: 0.4,
        pitchDeg: 4,
        rollDeg: 3,
        ballast: 0.6,
        bowPlaneAngle: 0.6,
        sternPlaneAngle: 0.2,
      },
    });
    const result = interpolatePose(a, b, 0.5, 1 / 30, out);
    expect(result).toBe(out);
    expect(out.x).toBe(1);
    expect(out.z).toBe(2);
    expect(out.depthM).toBe(10.5);
    expect(out.speedMps).toBe(3);
    expect((out.headingRad * 180) / Math.PI).toBeCloseTo(360, 9); // 350 -> 10 passes through 360/0
    expect(out.verticalSpeedMps).toBeCloseTo(0.3, 9);
    expect(out.pitchRad).toBeCloseTo((3 * Math.PI) / 180, 9); // + = bow down
    expect(out.rollRad).toBeCloseTo((-2 * Math.PI) / 180, 9); // starboard down -> -rz
    expect(out.ballast).toBeCloseTo(0.55, 9);
    expect(out.ballastRatePerS).toBeCloseTo(1, 9); // clamped 0.1 / (1/30)
    expect(out.bowPlaneAngle).toBeCloseTo(0.4, 9);
    expect(out.sternPlaneAngle).toBeCloseTo(0, 9);
    // Without propulsion/steering state (old snapshots) the screws and rudders rest.
    expect(out.shaftRpm).toBe(0);
    expect(out.rudderAngleRad).toBe(0);
    expect(out.depthDeltaM).toBeCloseTo(9.5, 9);
    expect(out.periscopeExtension).toBeCloseTo(0.4, 9);
  });

  it('matches Babylon left-handed pitch (+rx bow down) and roll (+rz starboard up)', () => {
    const bow = Vector3.TransformCoordinates(new Vector3(0, 0, 1), Matrix.RotationX(0.25));
    expect(bow.y).toBeLessThan(0);
    const starboard = Vector3.TransformCoordinates(new Vector3(1, 0, 0), Matrix.RotationZ(0.25));
    expect(starboard.y).toBeGreaterThan(0);
  });
});

describe('shared ocean wave spectrum', () => {
  it('is deterministic, bounded, and produces unit upward-facing normals without allocating', () => {
    const maxAmp = DEFAULT_WAVE_COMPONENTS.reduce((sum, c) => sum + c.amplitudeM, 0);
    const out = createWaveSample();
    const res = sampleWave(42.5, -18.2, 12.75, out);
    expect(res).toBe(out);
    expect(out.y).toBeCloseTo(sampleWaveHeight(42.5, -18.2, 12.75), 12);
    expect(Math.abs(out.y)).toBeLessThanOrEqual(maxAmp + 1e-9);
    expect(Math.hypot(out.normalX, out.normalY, out.normalZ)).toBeCloseTo(1, 9);
    expect(out.normalY).toBeGreaterThan(0.5);
    expect(out.crest).toBeGreaterThanOrEqual(0);
    expect(out.crest).toBeLessThanOrEqual(1);
  });

  it('packs exact uniform arrays for the ocean vertex shader', () => {
    const packed = packWaveUniforms();
    expect(packed.dirAmp.length).toBe(WAVE_COUNT * 4);
    expect(packed.freqData.length).toBe(WAVE_COUNT * 4);
    expect(packed.dirAmp[2]).toBeCloseTo(DEFAULT_WAVE_COMPONENTS[0]!.amplitudeM, 6);
    expect(packed.freqData[0]).toBeGreaterThan(0);
    expect(packed.freqData[3]).toBeCloseTo(DEFAULT_WAVE_COMPONENTS[0]!.wavelengthM, 6);
  });
});

describe('quality profiles and lighting presets', () => {
  it('validates visual setting strings and scales texture/ocean budgets across qualities', () => {
    for (const q of GRAPHICS_QUALITIES) expect(isGraphicsQuality(q)).toBe(true);
    expect(isGraphicsQuality('ultra')).toBe(false);
    for (const l of LIGHTING_PRESETS) expect(isLightingPreset(l)).toBe(true);
    expect(isLightingPreset('noon')).toBe(false);

    const low = getQualityProfile('low');
    const med = getQualityProfile('medium');
    const high = getQualityProfile('high');
    expect(low.uboatTextureSize).toBeLessThan(med.uboatTextureSize);
    expect(med.uboatTextureSize).toBeLessThan(high.uboatTextureSize);
    expect(low.oceanSubdivisions).toBeLessThan(med.oceanSubdivisions);
    expect(med.oceanSubdivisions).toBeLessThan(high.oceanSubdivisions);
  });

  it('defines normalized sun directions and dusk/night navigation light intensities', () => {
    for (const preset of LIGHTING_PRESETS) {
      const cfg = getLightingConfig(preset);
      expect(cfg.sunDirection.length()).toBeCloseTo(1, 6);
      expect(cfg.sunDirection.y).toBeLessThan(0);
      expect(cfg.fogDensityAir).toBeGreaterThan(0);
      expect(cfg.fogDensityUnderwater).toBeGreaterThan(cfg.fogDensityAir);
    }
    const blend = new LightingBlend();
    const mid = blend.between('day', 'sunset', 0.5);
    expect(mid.sunDirection.length()).toBeCloseTo(1);
    expect(mid.navLightIntensity).toBeCloseTo(0.275);
    expect(mid.horizonHaze.r).toBeCloseTo(0.7);
    expect(blend.between('sunset', 'night', 0.5)).toBe(mid);
    expect(getLightingConfig('day').horizonHaze.r).toBe(0.64);
    expect(getLightingConfig('day').navLightIntensity).toBe(0);
    expect(getLightingConfig('night').navLightIntensity).toBeGreaterThan(0.5);
  });

  it('sets the sun and raises the moon across a dusk blend instead of sliding the light', () => {
    const blend = new LightingBlend();
    const sunset = getLightingConfig('sunset');
    const night = getLightingConfig('night');
    const elevation = (cfg: { sunDirection: { y: number } }) => Math.asin(-cfg.sunDirection.y);
    const bearing = (cfg: { sunDirection: { x: number; z: number } }) =>
      Math.atan2(cfg.sunDirection.x, cfg.sunDirection.z);
    let previous = elevation(sunset);
    let previousIntensity = sunset.sunIntensity;
    for (const amount of [0.1, 0.2, 0.3, 0.4]) {
      const cfg = blend.between('sunset', 'night', amount);
      expect(cfg.id).toBe('sunset');
      expect(bearing(cfg)).toBeCloseTo(bearing(sunset), 6);
      expect(elevation(cfg)).toBeLessThan(previous);
      expect(cfg.sunIntensity).toBeLessThan(previousIntensity);
      expect(cfg.night).toBeCloseTo(amount);
      previous = elevation(cfg);
      previousIntensity = cfg.sunIntensity;
    }
    const set = blend.between('sunset', 'night', TWILIGHT.sunsetAt - 0.03);
    expect(set.id).toBe('sunset');
    expect(elevation(set)).toBeLessThan(0);
    expect(set.sunIntensity).toBeLessThan(0.15);
    const moonlit = blend.between('sunset', 'night', 0.8);
    expect(moonlit.id).toBe('night');
    expect(moonlit.sunDirection.equalsWithEpsilon(night.sunDirection)).toBe(true);
    expect(moonlit.sunIntensity).toBeLessThan(night.sunIntensity);
    expect(blend.between('sunset', 'night', 1).sunIntensity).toBeCloseTo(night.sunIntensity);
    expect(blend.between('night', 'sunset', 0.2).id).toBe('night');
    expect(nightSkyWeight(0)).toBe(0);
    expect(nightSkyWeight(0.2)).toBe(0);
    expect(nightSkyWeight(0.5)).toBeCloseTo(0.5);
    expect(nightSkyWeight(1)).toBe(1);
  });

  it('derives one open-water refraction background per preset, between deep sea and underwater fog', () => {
    for (const preset of LIGHTING_PRESETS) {
      const cfg = getLightingConfig(preset);
      const out = { r: -1, g: -1, b: -1 };
      expect(underwaterRefractionBackgroundToRef(cfg, out)).toBe(out);
      for (const ch of ['r', 'g', 'b'] as const) {
        const lo = Math.min(cfg.seaDeep[ch], cfg.underwaterFog[ch]);
        const hi = Math.max(cfg.seaDeep[ch], cfg.underwaterFog[ch]);
        expect(out[ch]).toBeGreaterThanOrEqual(lo - 1e-9);
        expect(out[ch]).toBeLessThanOrEqual(hi + 1e-9);
      }
    }
  });

  it('computes non-zero spherical polynomial IBL irradiance for every lighting preset', () => {
    const luma = (v: Vector3): number => 0.2126 * v.x + 0.7152 * v.y + 0.0722 * v.z;
    const sideIrradiance: Record<string, number> = {};

    for (const preset of LIGHTING_PRESETS) {
      const cfg = getLightingConfig(preset);
      const { faces, sphericalPolynomial: sp } = buildProceduralEnvironmentData(cfg, 16);
      expect(faces.length).toBe(6);
      // Spherical polynomial evaluated at +Y (sky), +X (vertical hull flank), and -Y (sea bounce).
      const upL = luma(sp.yy.add(sp.y));
      const sideL = luma(sp.xx.add(sp.x));
      const downL = luma(sp.yy.subtract(sp.y));
      expect(upL).toBeGreaterThan(0);
      expect(sideL).toBeGreaterThan(0);
      expect(upL).toBeGreaterThan(downL);
      sideIrradiance[preset] = sideL;
    }
    expect(sideIrradiance.day).toBeGreaterThan(sideIrradiance.night!);
    expect(sideIrradiance.overcast).toBeGreaterThan(sideIrradiance.night!);
    // Overcast vertical flank irradiance must be substantial so naval hulls never crush to black.
    expect(sideIrradiance.overcast).toBeGreaterThan(0.08);
  });

  it('collapses the sky dome horizon haze skirt near the waterline and keeps underwater background pure', () => {
    // High altitude keeps enough horizon haze dip to seal the finite 4500 m ocean far edge.
    expect(computeSkyHorizonDropSin(-500, 0)).toBeGreaterThan(500 / 4500);
    expect(computeSkyHorizonDropSin(-50, 0)).toBeGreaterThan(50 / 4500);
    expect(computeSkyHorizonDropSin(-50, 0)).toBeLessThan(0.02);
    // Low above waves: tiny dip (never a wide 0.15 white band below the horizon).
    expect(computeSkyHorizonDropSin(-1, 0)).toBeLessThan(0.005);
    // Straddling or underwater: zero horizon haze skirt below py = 0.
    expect(computeSkyHorizonDropSin(0, 0.5)).toBe(0);
    expect(computeSkyHorizonDropSin(0.08, 0.67)).toBe(0);
    expect(computeSkyHorizonDropSin(-0.05, 0.35)).toBe(0);

    const engine = new NullEngine();
    const scene = new Scene(engine);
    const day = getLightingConfig('day');
    const env = new Environment(scene, 4000, day);
    try {
      // Straddling just below the wave surface: skyDome stays enabled for the air half,
      // while scene.clearColor and underwaterColor stay pure underwater (no white horizonHaze leak).
      env.setAtmosphere(0.67, 0.99, 0, 0, 0.08);
      expect(scene.getMeshByName('skyDome')?.isEnabled()).toBe(true);
      expect(env.underwaterColor.r).toBeLessThan(0.15);
      expect(scene.clearColor.r).toBeCloseTo(env.underwaterColor.r, 5);
      expect(scene.clearColor.g).toBeCloseTo(env.underwaterColor.g, 5);
      expect(scene.clearColor.b).toBeCloseTo(env.underwaterColor.b, 5);

      // Fully submerged: skyDome disables with zero clearColor discontinuity.
      const clearBefore = scene.clearColor.clone();
      env.setAtmosphere(1, 0.98, 0, 0, 0.4);
      expect(scene.getMeshByName('skyDome')?.isEnabled()).toBe(false);
      expect(Math.abs(scene.clearColor.r - clearBefore.r)).toBeLessThan(0.02);
      expect(Math.abs(scene.clearColor.g - clearBefore.g)).toBeLessThan(0.02);
      expect(Math.abs(scene.clearColor.b - clearBefore.b)).toBeLessThan(0.02);
    } finally {
      env.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

describe('procedural textures', () => {
  it('is deterministic for a seed', () => {
    const a = createRng(42);
    const b = createRng(42);
    for (let i = 0; i < 10; i++) expect(a()).toBe(b());
  });

  it('produces a seamless (tileable) height field in [0, 1]', () => {
    const size = 64;
    const field = generateTileableHeightField(size, 7, 3, 4);
    let min = Infinity;
    let max = -Infinity;
    for (const v of field) {
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    expect(min).toBeGreaterThanOrEqual(0);
    expect(max).toBeLessThanOrEqual(1);
    // Neighbouring texels across the wrap edge differ about as much as interior neighbours.
    let edge = 0;
    let interior = 0;
    for (let y = 0; y < size; y++) {
      edge += Math.abs((field[y * size + size - 1] ?? 0) - (field[y * size] ?? 0));
      interior += Math.abs((field[y * size + 10] ?? 0) - (field[y * size + 11] ?? 0));
    }
    expect(edge).toBeLessThan(interior * 3 + 1e-6);
  });

  it('encodes a flat field as an up-facing normal map', () => {
    const size = 4;
    const map = heightFieldToNormalMap(new Float32Array(size * size).fill(0.5), size, 5);
    expect(map.length).toBe(size * size * 4);
    expect([map[0], map[1], map[2], map[3]]).toEqual([128, 128, 255, 255]);

    const withHeight = heightFieldToNormalMap(
      new Float32Array(size * size).fill(0.5),
      size,
      5,
      true,
    );
    expect([withHeight[0], withHeight[1], withHeight[2], withHeight[3]]).toEqual([
      128, 128, 255, 128,
    ]);
  });
});
