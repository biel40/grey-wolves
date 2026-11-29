import { Effect } from '@babylonjs/core/Materials/effect';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector2, Vector3, Vector4 } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import type { LightingConfig } from './lighting.ts';
import { NAVAL_FX_CONFIG } from './naval/navalFxConfig.ts';
import { OCEAN_BLAST_GLSL, OCEAN_WAVE_GLSL } from './oceanWaveGlsl.ts';
import { generateTileableHeightField, heightFieldToNormalMap } from './proceduralTextures.ts';
import type { QualityProfile } from './quality.ts';
import {
  DEFAULT_WAVE_COMPONENTS,
  packWaveUniforms,
  WAVE_COUNT,
  type WaveComponent,
} from './waves.ts';

export interface OceanOptions {
  /** Edge length of the ocean mesh; exponential fog hides its outer border. */
  readonly sizeM: number;
  /** Uniform high-detail half-extent around the boat before grid cells stretch toward the horizon. */
  readonly innerRadiusM: number;
  readonly textureSize: number;
  readonly seed: number;
  /** Base surface opacity at steep viewing angles so a submerged boat stays readable. */
  readonly baseAlpha: number;
}

export const DEFAULT_OCEAN_OPTIONS: OceanOptions = Object.freeze({
  sizeM: 9000,
  innerRadiusM: 120,
  textureSize: 256,
  seed: 1941,
  baseAlpha: 0.84,
});

const SHADER_NAME = 'greyWolvesOcean';
const NAVAL_PATCHES = NAVAL_FX_CONFIG.maxFoamPatches;

const VERTEX_SHADER = /* glsl */ `
precision highp float;

attribute vec3 position;

uniform mat4 world;
uniform mat4 viewProjection;
uniform float uTime;
uniform vec2 uFocusPos;
uniform float uDetailLevel;
uniform vec4 uWaveDirAmp[${WAVE_COUNT}];
uniform vec4 uWaveFreq[${WAVE_COUNT}];
// Shared naval disturbance patches: A=(x, z, radius, foam), B=(ringR, ringW, rippleR, rippleAmp),
// D=(displaceM, turbulence, seed, enabled).
uniform vec4 uNavalA[${NAVAL_PATCHES}];
uniform vec4 uNavalB[${NAVAL_PATCHES}];
uniform vec4 uNavalD[${NAVAL_PATCHES}];

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCrest;

${OCEAN_WAVE_GLSL}
${OCEAN_BLAST_GLSL}

void main(void) {
  vec4 wp = world * vec4(position, 1.0);

  // World-space distance from focus point so snapping never shifts attenuation.
  float radialDist = length(wp.xz - uFocusPos);
  float globalAtten = oceanWaveGlobalFade(radialDist);

  vec3 displacement = vec3(0.0);
  float maxAmp = 0.0;

  // Gerstner tangent (Z) and binormal (X) accumulators for exact analytical normals.
  vec3 tangent = vec3(0.0, 0.0, 1.0);
  vec3 binormal = vec3(1.0, 0.0, 0.0);

  for (int i = 0; i < ${WAVE_COUNT}; i++) {
    OceanWaveSample wave = sampleOceanWave(
      uWaveDirAmp[i], uWaveFreq[i], wp.xz, radialDist, globalAtten
    );
    displacement += wave.displacement;
    maxAmp += wave.fadedAmplitude;

    vec2 dir = wave.direction;
    binormal.x -= dir.x * dir.x * wave.horizontalSlope;
    binormal.y += dir.x * wave.verticalSlope;
    binormal.z -= dir.x * dir.y * wave.horizontalSlope;

    tangent.x -= dir.x * dir.y * wave.horizontalSlope;
    tangent.y += dir.y * wave.verticalSlope;
    tangent.z -= dir.y * dir.y * wave.horizontalSlope;
  }

  OceanBlastSample blast = oceanBlastDisplacement(wp.xz);
  binormal.y += blast.slope.x;
  tangent.y += blast.slope.y;

  wp.xz += displacement.xz;
  wp.y = displacement.y + blast.height;
  vWorldPos = wp.xyz;

  // Left-handed Y-up cross(tangent, binormal) points upward (+Y).
  vNormal = normalize(cross(tangent, binormal));
  float normH = maxAmp > 0.001 ? (wp.y / maxAmp + 1.0) * 0.5 : 0.5;
  float slopeSteep = clamp(1.0 - vNormal.y, 0.0, 1.0);
  vCrest = clamp((normH - 0.55) / 0.45 + slopeSteep * 1.4 + blast.crest, 0.0, 1.0) * globalAtten;

  gl_Position = viewProjection * wp;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform sampler2D uRippleNormal;
uniform vec3 uCameraPos;
uniform float uTime;
uniform float uDetailLevel;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSeaDeep;
uniform vec3 uSeaShallow;
uniform vec3 uSeaSpecular;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyLowerBand;
uniform vec3 uSkyZenith;
uniform vec3 uFoamColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uBaseAlpha;
uniform float uUnderwater;
// Naval foam/ripple/displacement patches:
// A = (x, z, radius, foam), B = (ringR, ringW, rippleR, rippleAmp),
// C = (cosH, sinH, aspect, ringStrength), D = (displaceM, turbulence, seed, enabled).
uniform vec4 uNavalA[${NAVAL_PATCHES}];
uniform vec4 uNavalB[${NAVAL_PATCHES}];
uniform vec4 uNavalC[${NAVAL_PATCHES}];
uniform vec4 uNavalD[${NAVAL_PATCHES}];
// Explosion flash lighting the sea: (x, y, z, intensity).
uniform vec4 uNavalFlash;
uniform vec3 uFlashColor;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCrest;

vec2 rot2(vec2 p, float ca, float sa) {
  return vec2(ca * p.x - sa * p.y, sa * p.x + ca * p.y);
}

void main(void) {
  vec3 toCam = uCameraPos - vWorldPos;
  float dist = length(toCam);
  vec3 V = toCam / max(dist, 0.0001);

  // Quality-scalable multi-scale normal+height layers faded by distance to prevent sparkle/tiling.
  float midFade = 1.0 - smoothstep(180.0, 1400.0, dist);
  float nearFade = (1.0 - smoothstep(45.0, 320.0, dist)) * smoothstep(0.15, 0.85, uDetailLevel + 0.25);

  vec2 uv1 = vWorldPos.xz / 37.0 + vec2(uTime * 0.009, uTime * 0.005);
  vec2 uv2 = rot2(vWorldPos.xz / 14.5, 0.788, 0.616) + vec2(-uTime * 0.014, uTime * 0.011);
  vec4 s1 = texture2D(uRippleNormal, uv1);
  vec4 s2 = texture2D(uRippleNormal, uv2);
  vec2 n1 = s1.xy * 2.0 - 1.0;
  vec2 n2 = s2.xy * 2.0 - 1.0;

  vec4 s3 = s2;
  vec4 s4 = s1;
  vec2 n3 = vec2(0.0);
  vec2 n4 = vec2(0.0);
  if (nearFade > 0.01) {
    vec2 uv3 = rot2(vWorldPos.xz / 5.8, -0.292, 0.956) + vec2(uTime * 0.021, -uTime * 0.016);
    vec2 uv4 = rot2(vWorldPos.xz / 2.3, -0.927, 0.375) + vec2(-uTime * 0.026, -uTime * 0.019);
    s3 = texture2D(uRippleNormal, uv3);
    s4 = texture2D(uRippleNormal, uv4);
    n3 = s3.xy * 2.0 - 1.0;
    n4 = s4.xy * 2.0 - 1.0;
  }

  vec3 N = normalize(vNormal);
  vec2 rippleSlope = (n1 * 0.20 + n2 * 0.16) * midFade + (n3 * 0.12 + n4 * 0.08) * nearFade;
  N = normalize(vec3(N.x + rippleSlope.x, N.y, N.z + rippleSlope.y));

  // Explosion irregular foam, shockwave rings, concentric capillary ripples, and falling-water
  // turbulence drawn directly on the displaced sea surface.
  float navalFoam = 0.0;
  float navalTurb = 0.0;
  vec2 navalSlope = vec2(0.0);
  float warpNoise = (s1.a * 0.55 + s2.a * 0.45) - 0.5;
  for (int i = 0; i < ${NAVAL_PATCHES}; i++) {
    vec4 na = uNavalA[i];
    vec4 nb = uNavalB[i];
    vec4 nc = uNavalC[i];
    vec4 nd = uNavalD[i];
    if (nd.w < 0.5 || na.w + nb.w + nc.w + nd.y <= 0.001) continue;
    vec2 d = vWorldPos.xz - na.xy;
    vec2 lp = vec2(nc.x * d.x - nc.y * d.y, (nc.y * d.x + nc.x * d.y) / max(nc.z, 1.0));
    float r = length(lp);

    // Irregular angular + noise warping breaks symmetrical circular discs into jagged patches.
    float ang = atan(lp.y, lp.x);
    float lobe = sin(ang * 3.0 + nd.z) * 0.12 + cos(ang * 5.0 - nd.z * 1.7) * 0.08;
    float rWarped = r * (1.0 + lobe + warpNoise * 0.34);

    float body = (1.0 - smoothstep(na.z * 0.22, na.z, rWarped)) * na.w;
    // Frothy aerated outer rim where falling water curtains crash back onto the surface.
    float ringDist = (rWarped - nb.x) / max(nb.y, 0.5);
    float ring = exp(-ringDist * ringDist) * nc.w;
    navalFoam = max(navalFoam, max(body, ring));

    // Expanding multi-crest concentric ripple train + inner boil turbulence.
    float rr = r - nb.z;
    float env = exp(-rr * rr / 95.0) * nb.w;
    vec2 rDir = d / max(length(d), 0.5);
    navalSlope += rDir * (sin(rr * 1.35) * 0.3 + sin(rr * 2.7 - uTime * 2.0) * 0.1) * env;

    // Localized surface chop & aerated churn inside the active splashdown/falling-water zone.
    float turbZone = (1.0 - smoothstep(na.z * 0.15, na.z * 1.15, rWarped)) * nd.y;
    if (turbZone > 0.01) {
      navalTurb = max(navalTurb, turbZone);
      navalSlope += (n2 * 0.32 + n3 * 0.28) * turbZone;
    }
  }
  N = normalize(vec3(N.x + navalSlope.x, N.y, N.z + navalSlope.y));

  if (uUnderwater > 0.5) {
    N = -N;
  }

  float NdotV = max(dot(N, V), 0.001);
  // Schlick Fresnel for water (F0 = 0.02).
  float fresnel = 0.02 + 0.98 * pow(1.0 - NdotV, 5.0);

  // Three-band sky reflection matching the sky dome gradient.
  vec3 R = reflect(-V, N);
  float ry = clamp(R.y, 0.0, 1.0);
  vec3 skyRefl = ry < 0.25
    ? mix(uSkyHorizon, uSkyLowerBand, ry / 0.25)
    : mix(uSkyLowerBand, uSkyZenith, smoothstep(0.25, 0.85, ry));

  // Water body colour with depth absorption, subsurface scattering and turquoise aerated churn.
  vec3 L = normalize(-uSunDir);
  float NdotL = max(dot(N, L), 0.0);
  float sss = pow(max(dot(V, -L + N * 0.5), 0.0), 3.2) * vCrest * 0.45;
  float bodyMix = clamp(0.18 + vCrest * 0.52 + navalTurb * 0.42 + (1.0 - NdotV) * 0.12, 0.0, 1.0);
  vec3 body = mix(uSeaDeep, uSeaShallow, bodyMix);
  body += uSeaDeep * (0.35 * NdotL);
  body += uSeaShallow * uSunColor * (sss + navalTurb * 0.22);

  vec3 color = mix(body, skyRefl, clamp(fresnel * 0.9, 0.0, 0.95));

  // Dual-lobe sun/moon specular glitter across micro-wavelets.
  vec3 H = normalize(L + V);
  float NdotH = max(dot(N, H), 0.0);
  float sunVis = smoothstep(0.0, 0.12, NdotL);
  float specBroad = pow(NdotH, 36.0) * 0.12;
  float specTight = pow(NdotH, 420.0) * 1.4;
  float specGlint = pow(NdotH, 1600.0) * 2.2;
  color += uSeaSpecular * (specBroad + (specTight + specGlint) * midFade) * sunVis * (1.0 - uUnderwater * 0.75);

  // Organic lacy whitecaps on steep breaking crests using true heightfield noise in alpha.
  float foamHeight = s1.a * 0.42 + s2.a * 0.36 + s3.a * 0.22;
  float crestTrigger = smoothstep(0.38, 0.95, vCrest);
  float foamMask = smoothstep(0.52, 0.78, foamHeight * (0.42 + 0.76 * crestTrigger))
    * crestTrigger
    * midFade
    * 0.72;
  color = mix(color, uFoamColor, foamMask * (1.0 - uUnderwater));

  // Aerated naval foam: lacy streaked coverage + bubbly turbulence highlight (never a flat disc).
  float lace = s1.a * 0.46 + s3.a * 0.32 + s4.a * 0.22;
  float coverage = clamp(navalFoam * 0.86 + navalTurb * 0.25, 0.0, 0.95);
  float navalMask = smoothstep(1.0 - coverage, 1.18 - coverage, lace + 0.09) * min(1.0, (navalFoam + navalTurb * 0.45) * 1.6);
  color = mix(color, uFoamColor * 0.96, navalMask * 0.92 * (1.0 - uUnderwater * 0.45));

  // Intense orange-gold explosion fireball reflected and scattered across surrounding Atlantic waves.
  vec3 toFlash = uNavalFlash.xyz - vWorldPos;
  color += uFlashColor * uNavalFlash.w * 2.4 / (1.0 + dot(toFlash, toFlash) / 3200.0);

  // Exponential-squared fog matching Babylon Scene.FOGMODE_EXP2.
  float fogArg = dist * uFogDensity;
  float fogFactor = clamp(exp(-(fogArg * fogArg)), 0.0, 1.0);
  color = mix(uFogColor, color, fogFactor);

  float alpha = uUnderwater > 0.5
    ? 0.72
    : mix(uBaseAlpha, 0.98, clamp(fresnel * 0.85 + foamMask + navalMask, 0.0, 1.0));
  gl_FragColor = vec4(color, alpha);
}
`;

let shaderRegistered = false;
function registerOceanShader(): void {
  if (shaderRegistered) return;
  Effect.ShadersStore[`${SHADER_NAME}VertexShader`] = VERTEX_SHADER;
  Effect.ShadersStore[`${SHADER_NAME}FragmentShader`] = FRAGMENT_SHADER;
  shaderRegistered = true;
}

/**
 * Displaced North Atlantic ocean driven by the exact shared wave spectrum in waves.ts
 * plus localized naval blast displacement, shock rings, ripples and irregular foam.
 * Uses a single non-uniform square grid and one GPU ShaderMaterial => 1 draw call.
 */
export class Ocean {
  mesh: Mesh;
  readonly #scene: Scene;
  readonly #options: OceanOptions;
  readonly #material: ShaderMaterial;
  readonly #ripples: RawTexture;
  readonly #cameraPos = new Vector3();
  readonly #focusPos = new Vector2();
  readonly #flash = new Vector4(0, 0, 0, 0);
  readonly #waveDirAmp: number[];
  readonly #waveFreq: number[];
  readonly #maxWaveHeight: number;
  #navalA: number[];
  #navalB: number[];
  #navalD: number[];
  #detailLevel: number;
  #subdivisions: number;
  #snapStepM = 4;
  #lighting: LightingConfig;
  #underwater = false;
  #timeS = 0;
  #cameraDepthM = 0;

  constructor(
    scene: Scene,
    profile: QualityProfile,
    lighting: LightingConfig,
    options: OceanOptions = DEFAULT_OCEAN_OPTIONS,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
  ) {
    this.#scene = scene;
    this.#options = options;
    this.#subdivisions = profile.oceanSubdivisions;
    this.#lighting = lighting;
    this.#detailLevel = detailLevelFor(profile);

    registerOceanShader();

    const rippleField = generateTileableHeightField(options.textureSize, options.seed, 5, 6);
    this.#ripples = RawTexture.CreateRGBATexture(
      heightFieldToNormalMap(rippleField, options.textureSize, 7, true),
      options.textureSize,
      options.textureSize,
      scene,
      true,
      false,
      Texture.TRILINEAR_SAMPLINGMODE,
    );
    this.#ripples.name = 'oceanRipples';
    this.#ripples.gammaSpace = false;
    this.#ripples.wrapU = Texture.WRAP_ADDRESSMODE;
    this.#ripples.wrapV = Texture.WRAP_ADDRESSMODE;
    this.#ripples.anisotropicFilteringLevel = profile.anisotropy;

    const mat = new ShaderMaterial(
      'oceanMaterial',
      scene,
      { vertex: SHADER_NAME, fragment: SHADER_NAME },
      {
        attributes: ['position'],
        uniforms: [
          'world',
          'viewProjection',
          'uTime',
          'uFocusPos',
          'uDetailLevel',
          'uWaveDirAmp',
          'uWaveFreq',
          'uCameraPos',
          'uSunDir',
          'uSunColor',
          'uSeaDeep',
          'uSeaShallow',
          'uSeaSpecular',
          'uSkyHorizon',
          'uSkyLowerBand',
          'uSkyZenith',
          'uFoamColor',
          'uFogColor',
          'uFogDensity',
          'uBaseAlpha',
          'uUnderwater',
          'uNavalA',
          'uNavalB',
          'uNavalC',
          'uNavalD',
          'uNavalFlash',
          'uFlashColor',
        ],
        samplers: ['uRippleNormal'],
        needAlphaBlending: true,
      },
    );
    mat.backFaceCulling = false;
    mat.setTexture('uRippleNormal', this.#ripples);
    mat.setFloat('uBaseAlpha', options.baseAlpha);
    mat.setFloat('uUnderwater', 0);
    mat.setFloat('uDetailLevel', this.#detailLevel);

    const packed = packWaveUniforms(waves);
    this.#waveDirAmp = Array.from(packed.dirAmp);
    this.#waveFreq = Array.from(packed.freqData);
    let maxWaveHeight = 0;
    for (let i = 2; i < this.#waveDirAmp.length; i += 4) {
      maxWaveHeight += Math.abs(this.#waveDirAmp[i] ?? 0);
    }
    this.#maxWaveHeight = maxWaveHeight;
    mat.setArray4('uWaveDirAmp', this.#waveDirAmp);
    mat.setArray4('uWaveFreq', this.#waveFreq);
    const noPatches = Array.from({ length: NAVAL_PATCHES * 4 }, () => 0);
    this.#navalA = noPatches;
    this.#navalB = noPatches;
    this.#navalD = noPatches;
    this.#material = mat;
    this.bindNavalPatches(noPatches, noPatches, noPatches, noPatches);
    mat.setVector4('uNavalFlash', this.#flash);
    mat.setColor3('uFlashColor', new Color3(1, 0.56, 0.24));

    this.mesh = this.#buildGrid(this.#subdivisions);
    this.applyLighting(lighting);
  }

  setQuality(profile: QualityProfile): void {
    this.#ripples.anisotropicFilteringLevel = profile.anisotropy;
    this.#detailLevel = detailLevelFor(profile);
    this.#material.setFloat('uDetailLevel', this.#detailLevel);
    if (profile.oceanSubdivisions !== this.#subdivisions) {
      const prevX = this.mesh.position.x;
      const prevZ = this.mesh.position.z;
      this.mesh.dispose();
      this.#subdivisions = profile.oceanSubdivisions;
      this.mesh = this.#buildGrid(this.#subdivisions);
      this.mesh.position.set(prevX, 0, prevZ);
    }
  }

  applyLighting(lighting: LightingConfig): void {
    this.#lighting = lighting;
    const mat = this.#material;
    mat.setVector3('uSunDir', lighting.sunDirection);
    mat.setColor3('uSunColor', lighting.sunColor);
    mat.setColor3('uSeaDeep', lighting.seaDeep);
    mat.setColor3('uSeaShallow', lighting.seaShallow);
    mat.setColor3('uSeaSpecular', lighting.seaSpecular);
    mat.setColor3('uSkyHorizon', lighting.horizonHaze);
    mat.setColor3('uSkyLowerBand', lighting.skyLowerBand);
    mat.setColor3('uSkyZenith', lighting.skyZenith);
    mat.setColor3('uFoamColor', lighting.foamColor);
    this.#applyFogUniforms();
  }

  /**
   * Binds the naval foam/ripple/displacement patch tables (`NAVAL_PATCHES` vec4 each).
   * The arrays are read by reference every frame, so callers mutate them in place.
   */
  bindNavalPatches(a: number[], b: number[], c: number[], d?: number[]): void {
    this.#navalA = a;
    this.#navalB = b;
    this.#material.setArray4('uNavalA', a);
    this.#material.setArray4('uNavalB', b);
    this.#material.setArray4('uNavalC', c);
    if (d) {
      this.#navalD = d;
      this.#material.setArray4('uNavalD', d);
    }
  }

  /** Lights the sea around an explosion flash (intensity 0 = off). Allocation-free. */
  setNavalFlash(x: number, y: number, z: number, intensity: number): void {
    this.#flash.set(x, y, z, intensity);
  }

  setUnderwater(underwater: boolean): void {
    if (this.#underwater === underwater) return;
    this.#underwater = underwater;
    this.#material.setFloat('uUnderwater', underwater ? 1 : 0);
    this.#applyFogUniforms();
  }

  /** Re-centres the grid under the focus point and advances shader time. Allocation-free. */
  update(
    focusX: number,
    focusZ: number,
    timeS: number,
    cameraPos?: Vector3,
    cameraDepthM = 0,
  ): void {
    const snap = this.#snapStepM;
    this.mesh.position.x = Math.round(focusX / snap) * snap;
    this.mesh.position.z = Math.round(focusZ / snap) * snap;
    this.#focusPos.set(focusX, focusZ);
    this.#timeS = timeS;
    this.#cameraDepthM = cameraDepthM;
    this.#material.setVector2('uFocusPos', this.#focusPos);
    this.#material.setFloat('uTime', timeS);
    if (cameraPos) {
      this.#cameraPos.copyFrom(cameraPos);
      this.#material.setVector3('uCameraPos', this.#cameraPos);
    }
  }

  /** Supplies the same frame, wave spectrum and disturbances used to draw the surface. */
  bindScorchWaterline(effect: Effect): void {
    effect.setFloat('uTime', this.#timeS);
    effect.setVector2('uFocusPos', this.#focusPos);
    effect.setArray4('uWaveDirAmp', this.#waveDirAmp);
    effect.setArray4('uWaveFreq', this.#waveFreq);

    // Conservative bound for fast rejection outside the wave band. Live patch tables are
    // updated by NavalEffects after Ocean.update and before the scene draws.
    let blastHeight = 0;
    for (let i = 0; i < this.#navalD.length; i += 4) {
      const displacement = this.#navalD[i] ?? 0;
      if (displacement > 0 && (this.#navalD[i + 3] ?? 0) >= 0.5) {
        blastHeight += displacement * (1 + Math.abs(this.#navalB[i + 3] ?? 0));
      }
    }
    effect.setFloat2('uScorchWaterline', this.#cameraDepthM, this.#maxWaveHeight + blastHeight);
    effect.setFloat('uMaxBlastDisplacement', blastHeight);
    if (blastHeight > 0) {
      effect.setFloat('uDetailLevel', this.#detailLevel);
      effect.setArray4('uNavalA', this.#navalA);
      effect.setArray4('uNavalB', this.#navalB);
      effect.setArray4('uNavalD', this.#navalD);
    }
  }

  #applyFogUniforms(): void {
    const lighting = this.#lighting;
    if (this.#underwater) {
      this.#material.setColor3('uFogColor', lighting.underwaterFog);
      this.#material.setFloat('uFogDensity', lighting.fogDensityUnderwater);
    } else {
      this.#material.setColor3('uFogColor', lighting.horizonHaze);
      this.#material.setFloat('uFogDensity', lighting.fogDensityAir);
    }
  }

  #buildGrid(subdivisions: number): Mesh {
    const mesh = new Mesh('ocean', this.#scene);
    const n = subdivisions + 1;
    const halfSize = this.#options.sizeM * 0.5;
    const inner = this.#options.innerRadiusM;
    const outerSpan = Math.max(0, halfSize - inner);

    const positions = new Float32Array(n * n * 3);
    const indices = new Uint32Array(subdivisions * subdivisions * 6);

    const halfSubdivs = subdivisions / 2;
    const innerSteps = Math.max(8, Math.round(halfSubdivs * 0.72));
    const outerSteps = Math.max(1, halfSubdivs - innerSteps);
    const cellSizeM = inner / innerSteps;
    // Snapping by the exact inner cell size guarantees zero vertex movement in the inner zone.
    this.#snapStepM = cellSizeM;

    const linearOuter = outerSteps * cellSizeM;
    const extraOuter = Math.max(0, outerSpan - linearOuter);

    const mapAxis = (stepFromCenter: number): number => {
      const a = Math.abs(stepFromCenter);
      if (a <= innerSteps) {
        return stepFromCenter * cellSizeM;
      }
      const u = (a - innerSteps) / outerSteps;
      return Math.sign(stepFromCenter) * (inner + u * linearOuter + extraOuter * Math.pow(u, 3.2));
    };

    let p = 0;
    for (let j = 0; j < n; j++) {
      const z = mapAxis(j - halfSubdivs);
      for (let i = 0; i < n; i++) {
        positions[p++] = mapAxis(i - halfSubdivs);
        positions[p++] = 0;
        positions[p++] = z;
      }
    }

    let idx = 0;
    for (let j = 0; j < subdivisions; j++) {
      for (let i = 0; i < subdivisions; i++) {
        const a = j * n + i;
        const b = a + 1;
        const c = a + n;
        const d = c + 1;
        // Front-facing upward (+Y) in Babylon's left-handed winding.
        indices[idx++] = a;
        indices[idx++] = b;
        indices[idx++] = d;
        indices[idx++] = a;
        indices[idx++] = d;
        indices[idx++] = c;
      }
    }

    const vd = new VertexData();
    vd.positions = positions;
    vd.indices = indices;
    vd.applyToMesh(mesh, false);

    mesh.material = this.#material;
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.doNotSyncBoundingInfo = true;
    return mesh;
  }
}

function detailLevelFor(profile: QualityProfile): number {
  if (profile.id === 'low') return 0;
  if (profile.id === 'medium') return 0.55;
  return 1;
}
