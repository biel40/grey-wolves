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
uniform vec4 uWaveDirAmp[${WAVE_COUNT}];
uniform vec4 uWaveFreq[${WAVE_COUNT}];

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCrest;

void main(void) {
  vec4 wp = world * vec4(position, 1.0);
  float wx = wp.x;
  float wz = wp.z;

  // World-space distance from focus point so snapping never shifts attenuation.
  float radialDist = length(wp.xz - uFocusPos);
  float globalAtten = 1.0 - smoothstep(1400.0, 3800.0, radialDist);

  float dispX = 0.0;
  float dispY = 0.0;
  float dispZ = 0.0;
  float maxAmp = 0.0;

  // Gerstner tangent (Z) and binormal (X) accumulators for exact analytical normals.
  vec3 tangent = vec3(0.0, 0.0, 1.0);
  vec3 binormal = vec3(1.0, 0.0, 0.0);

  for (int i = 0; i < ${WAVE_COUNT}; i++) {
    vec4 da = uWaveDirAmp[i];
    vec4 fr = uWaveFreq[i];
    float waveLen = fr.w;
    // Attenuate short waves before triangle size exceeds half-wavelength (Nyquist).
    float waveFade = 1.0 - smoothstep(waveLen * 10.0, waveLen * 26.0, radialDist);
    float atten = waveFade * globalAtten;

    float amp = da.z * atten;
    float steep = da.w;
    float horiz = steep * amp;
    float k = fr.x;
    float phase = k * (da.x * wx + da.y * wz) - fr.y * uTime + fr.z;
    float s = sin(phase);
    float c = cos(phase);

    dispX += da.x * horiz * c;
    dispY += amp * s;
    dispZ += da.y * horiz * c;
    maxAmp += da.z * waveFade;

    float wa = k * amp;
    float qwa = k * horiz;
    binormal.x -= da.x * da.x * qwa * s;
    binormal.y += da.x * wa * c;
    binormal.z -= da.x * da.y * qwa * s;

    tangent.x -= da.x * da.y * qwa * s;
    tangent.y += da.y * wa * c;
    tangent.z -= da.y * da.y * qwa * s;
  }

  wp.x += dispX;
  wp.y = dispY;
  wp.z += dispZ;
  vWorldPos = wp.xyz;

  // Left-handed Y-up cross(tangent, binormal) points upward (+Y).
  vNormal = normalize(cross(tangent, binormal));
  float normH = maxAmp > 0.001 ? (dispY / maxAmp + 1.0) * 0.5 : 0.5;
  float slopeSteep = clamp(1.0 - vNormal.y, 0.0, 1.0);
  vCrest = clamp((normH - 0.55) / 0.45 + slopeSteep * 1.4, 0.0, 1.0) * globalAtten;

  gl_Position = viewProjection * wp;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform sampler2D uRippleNormal;
uniform vec3 uCameraPos;
uniform float uTime;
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
// Naval foam/ripple patches: A = (x, z, radius, foam), B = (ring radius, ring width,
// ripple radius, ripple amplitude), C = (cos heading, sin heading, aspect, ring strength).
uniform vec4 uNavalA[${NAVAL_PATCHES}];
uniform vec4 uNavalB[${NAVAL_PATCHES}];
uniform vec4 uNavalC[${NAVAL_PATCHES}];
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

  // Four rotated, multi-scale normal+height layers faded by distance to prevent sparkle/tiling.
  float midFade = 1.0 - smoothstep(180.0, 1400.0, dist);
  float nearFade = 1.0 - smoothstep(45.0, 320.0, dist);

  vec2 uv1 = vWorldPos.xz / 37.0 + vec2(uTime * 0.009, uTime * 0.005);
  vec2 uv2 = rot2(vWorldPos.xz / 14.5, 0.788, 0.616) + vec2(-uTime * 0.014, uTime * 0.011);
  vec2 uv3 = rot2(vWorldPos.xz / 5.8, -0.292, 0.956) + vec2(uTime * 0.021, -uTime * 0.016);
  vec2 uv4 = rot2(vWorldPos.xz / 2.3, -0.927, 0.375) + vec2(-uTime * 0.026, -uTime * 0.019);

  vec4 s1 = texture2D(uRippleNormal, uv1);
  vec4 s2 = texture2D(uRippleNormal, uv2);
  vec4 s3 = texture2D(uRippleNormal, uv3);
  vec4 s4 = texture2D(uRippleNormal, uv4);

  vec2 n1 = s1.xy * 2.0 - 1.0;
  vec2 n2 = s2.xy * 2.0 - 1.0;
  vec2 n3 = s3.xy * 2.0 - 1.0;
  vec2 n4 = s4.xy * 2.0 - 1.0;

  vec3 N = normalize(vNormal);
  vec2 rippleSlope = (n1 * 0.20 + n2 * 0.16) * midFade + (n3 * 0.12 + n4 * 0.08) * nearFade;
  N = normalize(vec3(N.x + rippleSlope.x, N.y, N.z + rippleSlope.y));

  // Explosion foam, shock rings and capillary ripples, and foam around flooding hulls,
  // drawn on the displaced surface itself so they always follow the waves.
  float navalFoam = 0.0;
  vec2 navalSlope = vec2(0.0);
  for (int i = 0; i < ${NAVAL_PATCHES}; i++) {
    vec4 na = uNavalA[i];
    vec4 nb = uNavalB[i];
    vec4 nc = uNavalC[i];
    if (na.w + nb.w + nc.w <= 0.001) continue;
    vec2 d = vWorldPos.xz - na.xy;
    vec2 lp = vec2(nc.x * d.x - nc.y * d.y, (nc.y * d.x + nc.x * d.y) / max(nc.z, 1.0));
    float r = length(lp);
    float body = (1.0 - smoothstep(na.z * 0.3, na.z, r)) * na.w;
    float ringDist = (r - nb.x) / max(nb.y, 0.5);
    float ring = exp(-ringDist * ringDist) * nc.w;
    navalFoam = max(navalFoam, max(body, ring));
    float rr = r - nb.z;
    float envelope = exp(-rr * rr / 70.0) * nb.w;
    navalSlope += d / max(length(d), 0.5) * sin(rr * 1.25) * envelope * 0.32;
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

  // Water body colour with depth absorption and subsurface scattering through sunlit crests.
  vec3 L = normalize(-uSunDir);
  float NdotL = max(dot(N, L), 0.0);
  float sss = pow(max(dot(V, -L + N * 0.5), 0.0), 3.2) * vCrest * 0.45;
  float bodyMix = clamp(0.18 + vCrest * 0.52 + (1.0 - NdotV) * 0.12, 0.0, 1.0);
  vec3 body = mix(uSeaDeep, uSeaShallow, bodyMix);
  body += uSeaDeep * (0.35 * NdotL);
  body += uSeaShallow * uSunColor * sss;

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

  // Aerated naval foam: strength is coverage, thresholded against the ripple heightfield so
  // it tears into lace and streaks instead of a flat disc (never fully solid).
  float lace = s1.a * 0.5 + s3.a * 0.3 + s4.a * 0.2;
  float coverage = navalFoam * 0.82;
  float navalMask = smoothstep(1.0 - coverage, 1.18 - coverage, lace + 0.08) * min(1.0, navalFoam * 1.6);
  color = mix(color, uFoamColor * 0.95, navalMask * 0.9 * (1.0 - uUnderwater * 0.45));

  // Explosion flash reflected and scattered by the surrounding sea.
  vec3 toFlash = uNavalFlash.xyz - vWorldPos;
  color += uFlashColor * uNavalFlash.w * 1.6 / (1.0 + dot(toFlash, toFlash) / 1600.0);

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
 * Displaced North Atlantic ocean driven by the exact shared wave spectrum in waves.ts.
 * Uses a single non-uniform square grid (high density around the boat, stretching to
 * the horizon) and one GPU ShaderMaterial => 1 draw call.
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
  #subdivisions: number;
  #snapStepM = 4;
  #lighting: LightingConfig;
  #underwater = false;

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

    const packed = packWaveUniforms(waves);
    mat.setArray4('uWaveDirAmp', Array.from(packed.dirAmp));
    mat.setArray4('uWaveFreq', Array.from(packed.freqData));
    const noPatches = Array.from({ length: NAVAL_PATCHES * 4 }, () => 0);
    this.#material = mat;
    this.bindNavalPatches(noPatches, noPatches, noPatches);
    mat.setVector4('uNavalFlash', this.#flash);
    mat.setColor3('uFlashColor', new Color3(1, 0.58, 0.26));

    this.mesh = this.#buildGrid(this.#subdivisions);
    this.applyLighting(lighting);
  }

  setQuality(profile: QualityProfile): void {
    this.#ripples.anisotropicFilteringLevel = profile.anisotropy;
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
   * Binds the naval foam/ripple patch tables (`NAVAL_PATCHES` vec4 each, see the fragment
   * shader). The arrays are read by reference every frame, so callers mutate them in place.
   */
  bindNavalPatches(a: number[], b: number[], c: number[]): void {
    this.#material.setArray4('uNavalA', a);
    this.#material.setArray4('uNavalB', b);
    this.#material.setArray4('uNavalC', c);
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
  update(focusX: number, focusZ: number, timeS: number, cameraPos?: Vector3): void {
    const snap = this.#snapStepM;
    this.mesh.position.x = Math.round(focusX / snap) * snap;
    this.mesh.position.z = Math.round(focusZ / snap) * snap;
    this.#focusPos.set(focusX, focusZ);
    this.#material.setVector2('uFocusPos', this.#focusPos);
    this.#material.setFloat('uTime', timeS);
    if (cameraPos) {
      this.#cameraPos.copyFrom(cameraPos);
      this.#material.setVector3('uCameraPos', this.#cameraPos);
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
