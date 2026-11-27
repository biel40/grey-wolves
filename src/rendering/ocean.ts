import { Effect } from '@babylonjs/core/Materials/effect';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import type { LightingConfig } from './lighting.ts';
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
  /** High-detail radius around the boat before grid cells stretch toward the horizon. */
  readonly innerRadiusM: number;
  /** World grid snap step (m) to reduce vertex crawl while following the boat. */
  readonly snapStepM: number;
  readonly textureSize: number;
  readonly seed: number;
  /** Base surface opacity at steep viewing angles so a submerged boat stays readable. */
  readonly baseAlpha: number;
}

export const DEFAULT_OCEAN_OPTIONS: OceanOptions = Object.freeze({
  sizeM: 9000,
  innerRadiusM: 220,
  snapStepM: 4,
  textureSize: 256,
  seed: 1941,
  baseAlpha: 0.84,
});

const SHADER_NAME = 'greyWolvesOcean';

const VERTEX_SHADER = /* glsl */ `
precision highp float;

attribute vec3 position;

uniform mat4 world;
uniform mat4 viewProjection;
uniform float uTime;
uniform vec4 uWaveDirAmp[${WAVE_COUNT}];
uniform vec4 uWaveFreq[${WAVE_COUNT}];

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCrest;

void main(void) {
  vec4 wp = world * vec4(position, 1.0);
  float wx = wp.x;
  float wz = wp.z;

  // Fade displacement smoothly near the far horizon so the horizon line stays crisp.
  float radialDist = length(position.xz);
  float atten = 1.0 - smoothstep(1400.0, 3800.0, radialDist);

  float y = 0.0;
  float dydx = 0.0;
  float dydz = 0.0;
  float maxAmp = 0.0;

  for (int i = 0; i < ${WAVE_COUNT}; i++) {
    vec4 da = uWaveDirAmp[i];
    vec4 fr = uWaveFreq[i];
    float phase = fr.x * (da.x * wx + da.y * wz) - fr.y * uTime + fr.z;
    float s = sin(phase);
    float c = cos(phase);
    float amp = da.z * atten;
    y += amp * s;
    float slope = fr.x * amp * c;
    dydx += da.x * slope;
    dydz += da.y * slope;
    maxAmp += da.z;
  }

  wp.y = y;
  vWorldPos = wp.xyz;
  vNormal = normalize(vec3(-dydx, 1.0, -dydz));
  float normH = maxAmp > 0.0 ? (y / maxAmp + 1.0) * 0.5 : 0.5;
  vCrest = clamp((normH - 0.6) / 0.4, 0.0, 1.0) * atten;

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
uniform vec3 uSkyZenith;
uniform vec3 uFoamColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uBaseAlpha;
uniform float uUnderwater;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCrest;

void main(void) {
  vec3 toCam = uCameraPos - vWorldPos;
  float dist = length(toCam);
  vec3 V = toCam / max(dist, 0.0001);

  // Two scrolling layers of procedural detail normals, faded at distance to avoid sparkle.
  float detailFade = 1.0 - smoothstep(140.0, 1200.0, dist);
  vec2 uv1 = vWorldPos.xz / 22.0 + vec2(uTime * 0.013, uTime * 0.008);
  vec2 uv2 = vWorldPos.xz / 9.5 + vec2(-uTime * 0.017, uTime * 0.014);
  vec3 n1 = texture2D(uRippleNormal, uv1).xyz * 2.0 - 1.0;
  vec3 n2 = texture2D(uRippleNormal, uv2).xyz * 2.0 - 1.0;

  vec3 N = normalize(vNormal);
  vec2 rippleSlope = (n1.xy * 0.24 + n2.xy * 0.16) * detailFade;
  N = normalize(vec3(N.x + rippleSlope.x, N.y, N.z + rippleSlope.y));

  // Flip normal when viewed from below the surface.
  if (uUnderwater > 0.5) {
    N = -N;
  }

  float NdotV = max(dot(N, V), 0.001);
  float fresnel = 0.03 + 0.97 * pow(1.0 - NdotV, 4.2);

  // Sky reflection colour.
  vec3 R = reflect(-V, N);
  float skyT = clamp(R.y * 1.4, 0.0, 1.0);
  vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, skyT);

  // Water body colour with subtle subsurface scattering through sunlit crests.
  vec3 L = normalize(-uSunDir);
  float sss = pow(max(dot(V, -L + N * 0.45), 0.0), 3.0) * vCrest * 0.35;
  vec3 body = mix(uSeaDeep, uSeaShallow, clamp(0.25 + vCrest * 0.55 + NdotV * 0.2, 0.0, 1.0));
  body += uSeaShallow * uSunColor * sss;

  vec3 color = mix(body, skyRefl, fresnel * 0.85);

  // Crisp sun/moon specular glitter across wavelets.
  vec3 H = normalize(L + V);
  float NdotH = max(dot(N, H), 0.0);
  float specBroad = pow(NdotH, 48.0) * 0.18;
  float specTight = pow(NdotH, 320.0) * 1.25;
  color += uSeaSpecular * (specBroad + specTight) * (1.0 - uUnderwater * 0.7);

  // Restrained Atlantic whitecaps on the steepest wave crests.
  float foamNoise = clamp((n1.z + n2.z) * 0.5, 0.0, 1.0);
  float foamMask = smoothstep(0.45, 0.92, vCrest * (0.65 + 0.65 * foamNoise)) * detailFade * 0.45;
  color = mix(color, uFoamColor, foamMask * (1.0 - uUnderwater));

  // Exponential-squared fog matching Babylon Scene.FOGMODE_EXP2.
  float fogArg = dist * uFogDensity;
  float fogFactor = clamp(exp(-(fogArg * fogArg)), 0.0, 1.0);
  color = mix(uFogColor, color, fogFactor);

  float alpha = uUnderwater > 0.5
    ? 0.72
    : mix(uBaseAlpha, 0.98, clamp(fresnel * 0.8 + foamMask, 0.0, 1.0));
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
  #subdivisions: number;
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

    const rippleField = generateTileableHeightField(options.textureSize, options.seed, 4, 6);
    this.#ripples = RawTexture.CreateRGBATexture(
      heightFieldToNormalMap(rippleField, options.textureSize, 6),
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
          'uWaveDirAmp',
          'uWaveFreq',
          'uCameraPos',
          'uSunDir',
          'uSunColor',
          'uSeaDeep',
          'uSeaShallow',
          'uSeaSpecular',
          'uSkyHorizon',
          'uSkyZenith',
          'uFoamColor',
          'uFogColor',
          'uFogDensity',
          'uBaseAlpha',
          'uUnderwater',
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

    this.#material = mat;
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
    mat.setColor3('uSkyZenith', lighting.skyZenith);
    mat.setColor3('uFoamColor', lighting.foamColor);
    this.#applyFogUniforms();
  }

  setUnderwater(underwater: boolean): void {
    if (this.#underwater === underwater) return;
    this.#underwater = underwater;
    this.#material.setFloat('uUnderwater', underwater ? 1 : 0);
    this.#applyFogUniforms();
  }

  /** Re-centres the grid under the focus point and advances shader time. Allocation-free. */
  update(focusX: number, focusZ: number, timeS: number, cameraPos?: Vector3): void {
    const snap = this.#options.snapStepM;
    this.mesh.position.x = Math.round(focusX / snap) * snap;
    this.mesh.position.z = Math.round(focusZ / snap) * snap;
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

    const mapAxis = (t: number): number => {
      const a = Math.abs(t);
      return Math.sign(t) * (inner * a + outerSpan * Math.pow(a, 3.6));
    };

    let p = 0;
    for (let j = 0; j < n; j++) {
      const tz = (j / subdivisions) * 2 - 1;
      const z = mapAxis(tz);
      for (let i = 0; i < n; i++) {
        const tx = (i / subdivisions) * 2 - 1;
        positions[p++] = mapAxis(tx);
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
