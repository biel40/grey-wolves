import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import type { Effect } from '@babylonjs/core/Materials/effect';
import type { Material } from '@babylonjs/core/Materials/material';
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3, Vector4 } from '@babylonjs/core/Maths/math.vector';
import type { SubMesh } from '@babylonjs/core/Meshes/subMesh';
import type { Scene } from '@babylonjs/core/scene';
import { underwaterRefractionBackgroundToRef, type LightingConfig } from './lighting.ts';
import {
  computeExtinctionRGB,
  DEFAULT_OCEAN_OPTICAL_CONFIG,
  type OceanOpticalConfig,
} from './oceanOptics.ts';
import { OCEAN_OPTICS_GLSL, OCEAN_OPTICS_UNIFORM_NAMES } from './oceanOpticsGlsl.ts';

/**
 * Single shared, allocation-free GPU uniform state for the entire ocean & underwater
 * optical model. Updated once per frame by `GameRenderer` (or `MenuScene`) and bound by
 * `Ocean`, `SeabedRenderer`, and every material carrying `UnderwaterOpticsPlugin`.
 */
export class OceanOpticsUniforms {
  readonly cameraPos = new Vector3();
  readonly sunDir = new Vector3(0, -1, 0);
  readonly sunColor = new Color3(1, 1, 1);
  readonly extinction = new Vector3();
  readonly depthExt = new Vector3();
  readonly scatterShallow = new Color3(0.05, 0.13, 0.15);
  readonly scatterAbyss = new Color3(0.02, 0.045, 0.06);
  readonly airFogColor = new Color3(0.6, 0.65, 0.68);
  readonly paramsA = new Vector4();
  readonly paramsB = new Vector4();
  readonly paramsC = new Vector4();
  readonly surfaceY = new Vector4();
  /** Colour a bottomless water ray resolves to in the current pass (see `setFarField`). */
  readonly farField = new Color3();

  readonly #openWater = new Color3();
  readonly #extScratch = { r: 0, g: 0, b: 0 };
  #config: OceanOpticalConfig;
  #lighting: LightingConfig;

  constructor(lighting: LightingConfig, config: OceanOpticalConfig = DEFAULT_OCEAN_OPTICAL_CONFIG) {
    this.#lighting = lighting;
    this.#config = config;
    this.setLighting(lighting);
    this.setConfig(config);
  }

  get config(): OceanOpticalConfig {
    return this.#config;
  }

  get lighting(): LightingConfig {
    return this.#lighting;
  }

  /**
   * Controls per-fragment water surface clipping during refraction RTT passes:
   * - `0`: normal rendering (no clipping, full air + water optical path)
   * - `+1`: underwater refraction RTT (clips fragments above wave surface; skips air haze)
   * - `-1`: Snell's window above-water RTT (clips fragments below wave surface; skips water scatter)
   */
  setWaterClipMode(mode: -1 | 0 | 1): void {
    this.paramsC.w = mode;
  }

  setConfig(config: OceanOpticalConfig): void {
    this.#config = config;
    const ext = computeExtinctionRGB(config, this.#extScratch);
    this.extinction.set(ext.r, ext.g, ext.b);
    const att = config.depthLightAttenuation;
    this.depthExt.set(
      att.sunColumnExtinctionRGB[0],
      att.sunColumnExtinctionRGB[1],
      att.sunColumnExtinctionRGB[2],
    );
    this.paramsA.set(
      config.waterTurbidity,
      att.ambientDecayDepthM,
      att.chromaticShiftDepthM,
      att.surfaceTransmission,
    );
    this.paramsB.set(
      att.minAmbientFloor,
      att.waterlineFeatherM,
      config.underwaterAmbientIntensity,
      this.#lighting.fogDensityAir,
    );
    this.paramsC.y = config.causticsIntensity;
  }

  setLighting(lighting: LightingConfig): void {
    this.#lighting = lighting;
    this.sunDir.copyFrom(lighting.sunDirection);
    this.sunColor.copyFrom(lighting.sunColor);
    this.scatterShallow.copyFrom(lighting.underwaterFog);
    this.scatterAbyss.copyFrom(lighting.abyss);
    this.airFogColor.copyFrom(lighting.horizonHaze);
    this.paramsB.w = lighting.fogDensityAir;
    this.paramsC.z = lighting.sunIntensity;
    underwaterRefractionBackgroundToRef(lighting, this.#openWater);
    this.farField.copyFrom(this.#openWater);
  }

  /**
   * Sets the far-field water colour from the camera's underwater blend: the open-water refraction
   * background above the surface, the scene's underwater clear colour once submerged. Distant or
   * deep geometry fades into it, so it never shows as a silhouette darker than empty water.
   */
  setFarField(underwaterBlend: number, underwaterClear: { r: number; g: number; b: number }): void {
    const w = Math.min(1, Math.max(0, underwaterBlend));
    const o = this.#openWater;
    this.farField.set(
      o.r + (underwaterClear.r - o.r) * w,
      o.g + (underwaterClear.g - o.g) * w,
      o.b + (underwaterClear.b - o.b) * w,
    );
  }

  /** Updates per-frame camera position, time and wave height at camera. Allocation-free. */
  updateFrame(
    cameraPos: Vector3,
    timeS: number,
    cameraSurfaceY: number,
    maxWaveHeightM = 1.4,
  ): void {
    this.cameraPos.copyFrom(cameraPos);
    this.paramsC.x = timeS;
    this.surfaceY.set(cameraSurfaceY, timeS, maxWaveHeightM, 0);
  }

  /** Binds all optical uniforms to a Babylon shader `Effect`. Allocation-free. */
  bindToEffect(effect: Effect): void {
    effect.setVector3('uOpticsCameraPos', this.cameraPos);
    effect.setVector3('uOpticsSunDir', this.sunDir);
    effect.setColor3('uOpticsSunColor', this.sunColor);
    effect.setVector3('uOpticsExtinction', this.extinction);
    effect.setVector3('uOpticsDepthExt', this.depthExt);
    effect.setColor3('uOpticsScatterShallow', this.scatterShallow);
    effect.setColor3('uOpticsScatterAbyss', this.scatterAbyss);
    effect.setColor3('uOpticsAirFogColor', this.airFogColor);
    effect.setVector4('uOpticsParamsA', this.paramsA);
    effect.setVector4('uOpticsParamsB', this.paramsB);
    effect.setVector4('uOpticsParamsC', this.paramsC);
    effect.setVector4('uOpticsSurfaceY', this.surfaceY);
    effect.setColor3('uOpticsFarField', this.farField);
  }
}

const PBR_BEFORE_FOG = /* glsl */ `
float opticsWaveY = opticsApproxWaveY(vPositionW.xz, uOpticsParamsC.x);
float opticsClip = uOpticsParamsC.w;
if (opticsClip > 0.5 && vPositionW.y > opticsWaveY + 0.14) {
  discard;
}
if (opticsClip < -0.5 && vPositionW.y < opticsWaveY - 0.14) {
  discard;
}
float opticsObjDepth = opticsWaveY - vPositionW.y;
if (opticsObjDepth > 0.0) {
  vec3 opticsN = normalize(normalW);
  float opticsSunFacing = clamp(dot(opticsN, normalize(-uOpticsSunDir)), 0.0, 1.0);
  vec3 opticsDepthAtten = opticsDepthLightMultiplier(opticsObjDepth, opticsSunFacing);
  finalColor.rgb *= opticsDepthAtten;
  float opticsDist = length(vPositionW - uOpticsCameraPos);
  finalColor.rgb += opticsShallowCaustics(vPositionW, opticsN, opticsObjDepth, opticsDist);
}
`;

const PBR_BEFORE_FRAGCOLOR = /* glsl */ `
if (uOpticsParamsC.w > 0.5) {
  // Underwater refraction RTT: apply only the underwater Beer-Lambert path (ocean applies air haze).
  vec3 opticsToFrag = vPositionW - uOpticsCameraPos;
  float opticsDist = length(opticsToFrag);
  vec3 opticsRayDir = opticsToFrag / max(opticsDist, 0.0001);
  vec4 opticsPaths = opticsPathDecomposition(uOpticsCameraPos, vPositionW, opticsWaveY);
  if (opticsPaths.y > 0.001) {
    vec3 opticsT = exp(-uOpticsExtinction * opticsPaths.y);
    float opticsEffDepth = mix(max(0.0, opticsPaths.z), max(0.0, opticsPaths.w), 0.42);
    vec3 opticsScatter = opticsInScatterColor(opticsEffDepth, opticsRayDir);
    finalColor.rgb = opticsCompositeWater(finalColor.rgb, opticsT, opticsScatter);
  }
} else if (uOpticsParamsC.w < -0.5) {
  // Above-water Snell window RTT: apply air haze only (ocean underside applies underwater path).
  vec4 opticsPaths = opticsPathDecomposition(uOpticsCameraPos, vPositionW, opticsWaveY);
  if (opticsPaths.x > 0.001) {
    float opticsAirArg = opticsPaths.x * uOpticsParamsB.w;
    float opticsAirFac = clamp(exp(-(opticsAirArg * opticsAirArg)), 0.0, 1.0);
    finalColor.rgb = mix(uOpticsAirFogColor, finalColor.rgb, opticsAirFac);
  }
} else {
  finalColor.rgb = opticsApplyMedium(finalColor.rgb, vPositionW, opticsWaveY);
}
`;

const STANDARD_BEFORE_FRAGCOLOR = /* glsl */ `
float opticsWaveY = opticsApproxWaveY(vPositionW.xz, uOpticsParamsC.x);
float opticsClip = uOpticsParamsC.w;
if (opticsClip > 0.5 && vPositionW.y > opticsWaveY + 0.14) {
  discard;
}
if (opticsClip < -0.5 && vPositionW.y < opticsWaveY - 0.14) {
  discard;
}
float opticsObjDepth = opticsWaveY - vPositionW.y;
if (opticsObjDepth > 0.0) {
  #ifdef NORMAL
  vec3 opticsN = normalize(normalW);
  #else
  vec3 opticsN = vec3(0.0, 1.0, 0.0);
  #endif
  float opticsSunFacing = clamp(dot(opticsN, normalize(-uOpticsSunDir)), 0.0, 1.0);
  // StandardMaterial outputs sRGB: match PBR perceptual attenuation (linear^(1/2.2)).
  vec3 opticsDepthLin = opticsDepthLightMultiplier(opticsObjDepth, opticsSunFacing);
  color.rgb *= pow(max(opticsDepthLin, vec3(0.0001)), vec3(0.4545));
}
if (opticsClip > 0.5) {
  vec3 opticsToFrag = vPositionW - uOpticsCameraPos;
  float opticsDist = length(opticsToFrag);
  vec3 opticsRayDir = opticsToFrag / max(opticsDist, 0.0001);
  vec4 opticsPaths = opticsPathDecomposition(uOpticsCameraPos, vPositionW, opticsWaveY);
  if (opticsPaths.y > 0.001) {
    vec3 opticsT = exp(-uOpticsExtinction * opticsPaths.y);
    float opticsEffDepth = mix(max(0.0, opticsPaths.z), max(0.0, opticsPaths.w), 0.42);
    vec3 opticsScatter = opticsInScatterColor(opticsEffDepth, opticsRayDir);
    color.rgb = opticsCompositeWater(color.rgb, opticsT, opticsScatter);
  }
} else if (opticsClip < -0.5) {
  vec4 opticsPaths = opticsPathDecomposition(uOpticsCameraPos, vPositionW, opticsWaveY);
  if (opticsPaths.x > 0.001) {
    float opticsAirArg = opticsPaths.x * uOpticsParamsB.w;
    float opticsAirFac = clamp(exp(-(opticsAirArg * opticsAirArg)), 0.0, 1.0);
    color.rgb = mix(uOpticsAirFogColor, color.rgb, opticsAirFac);
  }
} else {
  color.rgb = opticsApplyMedium(color.rgb, vPositionW, opticsWaveY);
}
`;

/**
 * Shared Babylon MaterialPlugin that brings physically inspired North Atlantic underwater
 * optics (Beer-Lambert spectral transmittance, directional in-scattering, depth-dependent
 * illumination, shallow caustics, and refraction-pass wave clipping) to any PBRMaterial or
 * StandardMaterial without duplicating optical logic.
 */
export class UnderwaterOpticsPlugin extends MaterialPluginBase {
  readonly #optics: OceanOpticsUniforms;

  constructor(material: Material, optics: OceanOpticsUniforms) {
    super(material, 'UnderwaterOptics', 220);
    this.#optics = optics;
  }

  enable(): void {
    this._enable(true);
  }

  override getUniforms(): { externalUniforms: string[] } {
    return {
      externalUniforms: [...OCEAN_OPTICS_UNIFORM_NAMES],
    };
  }

  override getCustomCode(shaderType: string): Record<string, string> | null {
    if (shaderType !== 'fragment') return null;
    // MaterialPluginBase invokes getCustomCode inside super() before subclass fields initialize.
    if (this._material instanceof PBRMaterial) {
      return {
        CUSTOM_FRAGMENT_DEFINITIONS: OCEAN_OPTICS_GLSL,
        CUSTOM_FRAGMENT_BEFORE_FOG: PBR_BEFORE_FOG,
        CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: PBR_BEFORE_FRAGCOLOR,
      };
    }
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: OCEAN_OPTICS_GLSL,
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: STANDARD_BEFORE_FRAGCOLOR,
    };
  }

  override bindForSubMesh(
    _buffer: UniformBuffer,
    _scene: Scene,
    _engine: AbstractEngine,
    subMesh: SubMesh,
  ): void {
    const effect = subMesh.effect;
    if (effect) this.#optics.bindToEffect(effect);
  }
}

/**
 * Attaches and enables `UnderwaterOpticsPlugin` on a material and disables Babylon's uniform
 * global fog on it so zero double-fogging or air/water fog discontinuities can occur.
 */
export function attachUnderwaterOptics(
  material: Material,
  optics: OceanOpticsUniforms | undefined,
): UnderwaterOpticsPlugin | null {
  if (!optics) return null;
  material.fogEnabled = false;
  const plugin = new UnderwaterOpticsPlugin(material, optics);
  plugin.enable();
  return plugin;
}
