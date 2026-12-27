import { Constants } from '@babylonjs/core/Engines/constants';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { Effect } from '@babylonjs/core/Materials/effect';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
// Side effect: attaches `sphericalPolynomial` to BaseTexture so PBRMaterials receive diffuse IBL.
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Materials/Textures/baseTexture.polynomial';
import { RawCubeTexture } from '@babylonjs/core/Materials/Textures/rawCubeTexture';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3, Vector4 } from '@babylonjs/core/Maths/math.vector';
import type { SphericalPolynomial } from '@babylonjs/core/Maths/sphericalPolynomial';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { CubeMapToSphericalPolynomialTools } from '@babylonjs/core/Misc/HighDynamicRange/cubemapToSphericalPolynomial';
import { Scene } from '@babylonjs/core/scene';
import { LIGHTING_CONFIGS, type LightingConfig } from './lighting.ts';
import { MOON_SIZE, moonPixels } from '../core/moon.ts';
import { NIGHT_SKY } from './nightSky.ts';
import {
  computeInScatterColor,
  DEFAULT_OCEAN_OPTICAL_CONFIG,
  type OceanOpticalConfig,
} from './oceanOptics.ts';

const ENV_CUBE_SIZE = 64;
const SKY_SHADER_NAME = 'greyWolvesSkyDome';
const DEFAULT_OCEAN_HALF_SIZE_M = 4500;

const SKY_VERTEX_SHADER = /* glsl */ `
precision highp float;

attribute vec3 position;

uniform mat4 worldViewProjection;

varying vec3 vLocalDir;

void main(void) {
  vLocalDir = position;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

varying vec3 vLocalDir;

uniform vec3 uSkyZenith;
uniform vec3 uSkyLowerBand;
uniform vec3 uHorizonHaze;
uniform vec3 uAbyss;
uniform vec3 uUnderwaterColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec4 uSkyParams; // (glowScale, horizonDropSin, waterBlend, timeS)
uniform vec3 uMoonDir;
uniform float uNight;
#ifdef MOONLIGHT
${NIGHT_SKY}
#endif

void main(void) {
  vec3 d = normalize(vLocalDir);
  float py = d.y;
  float glowScale = uSkyParams.x;
  float dropSin = uSkyParams.y;
  float waterBlend = uSkyParams.z;

  if (py >= 0.0) {
    #ifdef MOONLIGHT
    if (uNight >= 1.0) {
      gl_FragColor = vec4(nightSky(d), 1.0);
      return;
    }
    #endif
    float t1 = clamp(py / 0.14, 0.0, 1.0);
    float t2 = clamp((py - 0.14) / 0.58, 0.0, 1.0);
    vec3 skyCol = mix(mix(uHorizonHaze, uSkyLowerBand, t1), uSkyZenith, t2);
    float sunDot = max(0.0, dot(d, uSunDir));
    float halo = pow(sunDot, 14.0) * glowScale;
    vec3 col = min(vec3(1.0), skyCol + uSunColor * halo);
    #ifdef MOONLIGHT
    // Twilight: the moon, stars and cloud banks fade in over the darkening sky.
    col = mix(col, nightSky(d), uNight);
    #endif
    gl_FragColor = vec4(col, 1.0);
    return;
  }

  // Below the horizontal plane: preserve horizon haze only across the narrow dip angle behind
  // the finite ocean mesh when above water; otherwise immediately render the North Atlantic
  // underwater volume colour so straddling or grazing waves never expose a white horizon void.
  float down = -py;
  float abyssGrad = clamp(down / 0.55, 0.0, 1.0);
  vec3 uwCol = mix(uUnderwaterColor, uAbyss, abyssGrad * 0.65);

  float nearSurface = smoothstep(0.0, 0.25, waterBlend);
  float feather = mix(0.012, 0.003, nearSurface);
  float uwMix = smoothstep(dropSin, dropSin + feather, down);
  gl_FragColor = vec4(mix(uHorizonHaze, uwCol, uwMix), 1.0);
}
`;

/** Night-sky weight over a twilight blend: no stars while the sun is up, full sky once dark. */
export function nightSkyWeight(night: number): number {
  const t = Math.min(1, Math.max(0, (night - 0.2) / 0.6));
  return t * t * (3 - 2 * t);
}

let skyShaderRegistered = false;
function registerSkyShader(): void {
  if (skyShaderRegistered) return;
  Effect.ShadersStore[`${SKY_SHADER_NAME}VertexShader`] = SKY_VERTEX_SHADER;
  Effect.ShadersStore[`${SKY_SHADER_NAME}FragmentShader`] = SKY_FRAGMENT_SHADER;
  skyShaderRegistered = true;
}

/**
 * Downward angle sine below horizontal (`py = 0`) where the sky dome retains `horizonHaze`
 * so the finite ocean mesh's far edge dissolves cleanly into air haze from elevated cameras.
 * Collapses to 0 as soon as the camera approaches or crosses the waterline so underwater
 * background rays below a clipped wave never reveal white horizon haze.
 */
export function computeSkyHorizonDropSin(
  cameraDepthM: number,
  waterBlend: number,
  oceanHalfSizeM = DEFAULT_OCEAN_HALF_SIZE_M,
): number {
  if (cameraDepthM >= 0 || waterBlend >= 0.25) return 0;
  const altM = -cameraDepthM;
  const rawDrop = Math.min(0.18, Math.max(0.002, altM / (oceanHalfSizeM * 0.9)));
  const t = Math.min(1, Math.max(0, waterBlend / 0.25));
  const fade = 1 - t * t * (3 - 2 * t);
  return rawDrop * fade;
}

/**
 * Sky dome, directional/hemispheric lights, offline procedural PBR environment
 * cubemap and air/underwater fog. Supports live switching across lighting presets
 * (day, overcast, sunset, night) with zero network requests.
 */
export class Environment {
  readonly #scene: Scene;
  readonly #sky: Mesh;
  readonly #skyMaterial: ShaderMaterial;
  #moon: RawTexture | null = null;
  readonly #sun: DirectionalLight;
  readonly #skylight: HemisphericLight;
  readonly #clearAir = new Color4(0, 0, 0, 1);
  readonly #clearWater = new Color4(0, 0, 0, 1);
  readonly #clearColor = new Color4(0, 0, 0, 1);
  readonly #underwaterColor = new Color4(0, 0, 0, 1);
  readonly #skySunDir = new Vector3();
  readonly #skyMoonDir = new Vector3();
  readonly #skyUwColor = new Color3();
  readonly #skyParams = new Vector4(0, 0, 0, 0);
  readonly #scatterScratch = { r: 0, g: 0, b: 0 };
  /** Last applied atmosphere: water blend [0, 1], signed camera depth (m), turbidity. */
  #water = -1;
  #light = 1;
  #extraFog = 0;
  #cameraDepthM = 0;
  #cameraSignedDepthM = 0;
  #horizonDropSin = -1;
  #optics: OceanOpticalConfig = DEFAULT_OCEAN_OPTICAL_CONFIG;
  #envTexture: RawCubeTexture | null = null;
  #lighting: LightingConfig;

  constructor(scene: Scene, skyRadiusM: number, lighting: LightingConfig) {
    this.#scene = scene;
    this.#lighting = lighting;

    scene.fogMode = Scene.FOGMODE_EXP2;

    this.#skylight = new HemisphericLight('skylight', new Vector3(0, 1, 0), scene);
    this.#skylight.specular = Color3.Black();

    this.#sun = new DirectionalLight('sun', lighting.sunDirection.clone(), scene);

    const { dome, material } = createSkyDome(scene, skyRadiusM);
    this.#sky = dome;
    this.#skyMaterial = material;

    this.applyLighting(lighting);
  }

  get lighting(): LightingConfig {
    return this.#lighting;
  }

  /** Pure far-field underwater volume background colour (never blended with air haze). */
  get underwaterColor(): Color4 {
    return this.#underwaterColor;
  }

  /** Reorient the key and sky at a camera cut without rebuilding the ambient cubemap. */
  setLightDirection(rays: Vector3): void {
    this.#sun.direction.copyFrom(rays);
    rays.negateToRef(this.#skySunDir);
    this.#skyMaterial.setVector3('uSunDir', this.#skySunDir);
    // The moon is the key light at night; before moonrise it waits at the night preset's bearing.
    (this.#lighting.id === 'night' ? rays : LIGHTING_CONFIGS.night.sunDirection).negateToRef(
      this.#skyMoonDir,
    );
    this.#skyMaterial.setVector3('uMoonDir', this.#skyMoonDir);
  }

  setSkyTime(timeS: number): void {
    this.#skyParams.w = timeS;
  }

  /** Applies a lighting preset (sky, sun/moon, skylight, fog, PBR IBL cubemap). */
  applyLighting(lighting: LightingConfig, refreshCube = true): void {
    this.#lighting = lighting;
    const scene = this.#scene;

    scene.ambientColor.copyFrom(lighting.ambientColor);
    scene.environmentIntensity = lighting.environmentIntensity;

    this.#skylight.diffuse.copyFrom(lighting.skyLightColor);
    this.#skylight.groundColor.copyFrom(lighting.groundBounceColor);
    this.#skylight.intensity = lighting.skyLightIntensity;

    const nightSky = nightSkyWeight(lighting.night);
    if (nightSky > 0 && !this.#moon) {
      this.#moon = RawTexture.CreateRGBATexture(
        moonPixels(),
        MOON_SIZE,
        MOON_SIZE,
        scene,
        true,
        false,
        Texture.TRILINEAR_SAMPLINGMODE,
      );
      this.#moon.wrapU = this.#moon.wrapV = Texture.CLAMP_ADDRESSMODE;
      this.#skyMaterial.setTexture('uMoon', this.#moon);
    }
    this.#skyMaterial.setDefine('MOONLIGHT', nightSky > 0);
    this.#skyMaterial.setDefine('ATLANTIC_NIGHT', lighting.blackout === true);
    this.#skyMaterial.setFloat('uNight', nightSky);
    this.setLightDirection(lighting.sunDirection);
    this.#sun.diffuse.copyFrom(lighting.sunColor);
    this.#sun.specular.copyFrom(lighting.sunColor);
    this.#sun.intensity = lighting.sunIntensity;

    this.#clearAir.set(lighting.horizonHaze.r, lighting.horizonHaze.g, lighting.horizonHaze.b, 1);
    this.#clearWater.set(
      lighting.underwaterFog.r,
      lighting.underwaterFog.g,
      lighting.underwaterFog.b,
      1,
    );

    this.#skyParams.x = Math.min(0.65, lighting.sunIntensity * 0.25);
    this.#skyMaterial.setColor3('uSkyZenith', lighting.skyZenith);
    this.#skyMaterial.setColor3('uSkyLowerBand', lighting.skyLowerBand);
    this.#skyMaterial.setColor3('uHorizonHaze', lighting.horizonHaze);
    this.#skyMaterial.setColor3('uAbyss', lighting.abyss);
    this.#skyMaterial.setColor3('uSunColor', lighting.sunColor);

    // Intermediate sky samples reuse the current keyframe's cubemap.
    if (refreshCube) {
      const prevEnv = this.#envTexture;
      if (scene.getEngine().getRenderingCanvas()) {
        this.#envTexture = createProceduralEnvironmentCube(scene, lighting);
        scene.environmentTexture = this.#envTexture;
      } else {
        this.#envTexture = null;
        scene.environmentTexture = null;
      }
      prevEnv?.dispose();
    }

    // Re-apply the active atmosphere immediately.
    const water = Math.max(0, this.#water);
    this.#water = -1;
    this.#horizonDropSin = -1;
    this.setAtmosphere(
      water,
      this.#light,
      this.#extraFog,
      0,
      this.#cameraSignedDepthM,
      this.#optics,
    );
  }

  /** True while the camera sees the underwater atmosphere (more water than air). */
  get underwater(): boolean {
    return this.#water >= 0.5;
  }

  /**
   * Blends air and underwater background/particle atmosphere for the active camera (allocation-free).
   *
   * Note: Scene lights (sun, skylight, PBR IBL) stay at true surface intensity so submerged
   * geometry receives exact per-fragment depth attenuation from `UnderwaterOpticsPlugin` and
   * `SeabedRenderer` regardless of whether the camera is above or below water.
   */
  setAtmosphere(
    water: number,
    light: number,
    extraFog = 0,
    _deepFactor = 0,
    cameraDepthM = 0,
    optics: OceanOpticalConfig = this.#optics,
  ): void {
    const depth = Math.max(0, cameraDepthM);
    const dropSin = computeSkyHorizonDropSin(cameraDepthM, water);
    if (
      Math.abs(water - this.#water) < 1e-3 &&
      Math.abs(light - this.#light) < 1e-3 &&
      Math.abs(extraFog - this.#extraFog) < 1e-6 &&
      Math.abs(depth - this.#cameraDepthM) < 0.05 &&
      Math.abs(dropSin - this.#horizonDropSin) < 5e-4 &&
      optics === this.#optics
    ) {
      return;
    }
    this.#water = water;
    this.#light = light;
    this.#extraFog = extraFog;
    this.#cameraDepthM = depth;
    this.#cameraSignedDepthM = cameraDepthM;
    this.#horizonDropSin = dropSin;
    this.#optics = optics;
    const scene = this.#scene;
    const l = this.#lighting;
    const air = 1 - water;

    // Far-field underwater background & particle fog colour matched to the Beer-Lambert volume scatter.
    const scatter = computeInScatterColor(depth, 0, l, optics, this.#scatterScratch);
    const uwR = scatter.r;
    const uwG = scatter.g;
    const uwB = scatter.b;
    this.#underwaterColor.set(uwR, uwG, uwB, 1);

    this.#skyUwColor.set(uwR, uwG, uwB);
    this.#skyParams.y = dropSin;
    this.#skyParams.z = water;
    this.#skyMaterial.setColor3('uUnderwaterColor', this.#skyUwColor);
    this.#skyMaterial.setVector4('uSkyParams', this.#skyParams);

    scene.fogColor.set(
      l.horizonHaze.r * air + uwR * water,
      l.horizonHaze.g * air + uwG * water,
      l.horizonHaze.b * air + uwB * water,
    );
    // Gentler matched density for non-plugged particles (vessels & seabed use exact Beer-Lambert).
    const uwParticleFog = Math.min(
      0.01,
      0.0038 * optics.waterTurbidity + Math.min(0.004, depth * 0.00002),
    );
    scene.fogDensity = l.fogDensityAir * air + (uwParticleFog + extraFog * 0.25) * water;

    // Keep scene.clearColor purely underwater once the camera eye crosses below the surface
    // (water >= 0.5) so there is zero white horizonHaze contamination or pop when skyDome disables.
    const clearAirMix = Math.max(0, 1 - water * 2);
    const clearWaterMix = 1 - clearAirMix;
    this.#clearColor.set(
      this.#clearAir.r * clearAirMix + uwR * clearWaterMix,
      this.#clearAir.g * clearAirMix + uwG * clearWaterMix,
      this.#clearAir.b * clearAirMix + uwB * clearWaterMix,
      1,
    );
    scene.clearColor = this.#clearColor;

    // Keep global lights at surface values so above-water parts and submerged hulls are lit
    // coherently by their own physical depth rather than camera submersion.
    this.#sun.intensity = l.sunIntensity;
    this.#skylight.intensity = l.skyLightIntensity;
    scene.environmentIntensity = l.environmentIntensity;
    scene.ambientColor.copyFrom(l.ambientColor);

    // Keep sky dome active while the camera near plane can still straddle the wave surface;
    // disable once fully beneath the waves.
    this.#sky.setEnabled(water < 0.99);
  }

  /** Hard switch kept for callers without a camera depth (equivalent to a full blend). */
  setUnderwater(underwater: boolean): void {
    this.setAtmosphere(underwater ? 1 : 0, 1);
  }

  dispose(): void {
    this.#skyMaterial.dispose(true, false);
    this.#moon?.dispose();
    this.#envTexture?.dispose();
    this.#envTexture = null;
  }
}

function createSkyDome(scene: Scene, radiusM: number): { dome: Mesh; material: ShaderMaterial } {
  registerSkyShader();
  const dome = CreateSphere(
    'skyDome',
    { diameter: radiusM * 2, segments: 24, sideOrientation: Mesh.BACKSIDE },
    scene,
  );

  const material = new ShaderMaterial(
    'skyMaterial',
    scene,
    { vertex: SKY_SHADER_NAME, fragment: SKY_SHADER_NAME },
    {
      attributes: ['position'],
      uniforms: [
        'worldViewProjection',
        'uSkyZenith',
        'uSkyLowerBand',
        'uHorizonHaze',
        'uAbyss',
        'uUnderwaterColor',
        'uSunDir',
        'uSunColor',
        'uSkyParams',
        'uMoonDir',
        'uNight',
      ],
      needAlphaBlending: false,
    },
  );
  material.backFaceCulling = false;

  dome.material = material;
  dome.infiniteDistance = true;
  dome.applyFog = false;
  dome.isPickable = false;
  dome.alwaysSelectAsActiveMesh = true;
  return { dome, material };
}

/**
 * Generates the 6 RGBA cubemap faces and linear-space spherical polynomial irradiance
 * matching the active North Atlantic sky/sea lighting (100% offline, deterministic).
 */
export function buildProceduralEnvironmentData(
  lighting: LightingConfig,
  size = ENV_CUBE_SIZE,
): { readonly faces: Uint8Array[]; readonly sphericalPolynomial: SphericalPolynomial } {
  const faces: Uint8Array[] = [];
  const {
    horizonHaze,
    skyLowerBand,
    skyZenith,
    seaShallow,
    seaDeep,
    sunDirection,
    sunColor,
    sunIntensity,
  } = lighting;
  const sunX = -sunDirection.x;
  const sunY = -sunDirection.y;
  const sunZ = -sunDirection.z;

  for (let face = 0; face < 6; face++) {
    const data = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
      const v = ((y + 0.5) / size) * 2 - 1;
      for (let x = 0; x < size; x++) {
        const u = ((x + 0.5) / size) * 2 - 1;
        const [dx, dy, dz] = cubeFaceDir(face, u, v);
        let r: number;
        let g: number;
        let b: number;
        if (dy >= 0) {
          const t1 = Math.min(1, dy / 0.2);
          const t2 = Math.min(1, Math.max(0, (dy - 0.2) / 0.65));
          r = lerp(lerp(horizonHaze.r, skyLowerBand.r, t1), skyZenith.r, t2);
          g = lerp(lerp(horizonHaze.g, skyLowerBand.g, t1), skyZenith.g, t2);
          b = lerp(lerp(horizonHaze.b, skyLowerBand.b, t1), skyZenith.b, t2);
          const sunDot = Math.max(0, dx * sunX + dy * sunY + dz * sunZ);
          const lobe = Math.pow(sunDot, 14) * sunIntensity * 0.42;
          const glint = Math.pow(sunDot, 84) * sunIntensity * 0.62;
          // Subtle Atlantic cloud-band variation so metallic reflections feel organic.
          const cloud =
            (Math.sin(dx * 5.2 + dz * 3.7) * Math.cos(dz * 4.1 - dy * 7.3) * 0.5 + 0.5) *
            (1 - Math.min(1, dy * 1.35)) *
            0.08;
          r += sunColor.r * (lobe + glint) + cloud;
          g += sunColor.g * (lobe + glint) + cloud;
          b += sunColor.b * (lobe + glint) + cloud * 1.04;
        } else {
          // Real Atlantic water reflects grazing sky light upward onto curved lower hull flanks.
          const t = Math.min(1, -dy / 0.42);
          const horizonBounceR = horizonHaze.r * 0.68;
          const horizonBounceG = horizonHaze.g * 0.68;
          const horizonBounceB = horizonHaze.b * 0.68;
          const nadirR = lerp(seaShallow.r, seaDeep.r, 0.5) * 1.25;
          const nadirG = lerp(seaShallow.g, seaDeep.g, 0.5) * 1.25;
          const nadirB = lerp(seaShallow.b, seaDeep.b, 0.5) * 1.25;
          r = lerp(horizonBounceR, nadirR, t);
          g = lerp(horizonBounceG, nadirG, t);
          b = lerp(horizonBounceB, nadirB, t);
        }
        const i = (y * size + x) * 4;
        data[i] = byte(r);
        data[i + 1] = byte(g);
        data[i + 2] = byte(b);
        data[i + 3] = 255;
      }
    }
    faces.push(data);
  }

  // Extract linear-space spherical polynomial irradiance directly from the 6 cubemap faces.
  // Without this, Babylon PBR shaders skip diffuse IBL entirely (environmentIrradiance = 0).
  const sphericalPolynomial = CubeMapToSphericalPolynomialTools.ConvertCubeMapToSphericalPolynomial(
    {
      size,
      right: faces[0]!,
      left: faces[1]!,
      up: faces[2]!,
      down: faces[3]!,
      front: faces[4]!,
      back: faces[5]!,
      format: Constants.TEXTUREFORMAT_RGBA,
      type: Constants.TEXTURETYPE_UNSIGNED_BYTE,
      gammaSpace: true,
    },
    Math.min(16, size),
  );

  return { faces, sphericalPolynomial };
}

/**
 * Generates an offline 64x64x6 RGBA cubemap with precomputed spherical polynomial
 * irradiance matching the active Atlantic sky/sea lighting so Babylon PBRMaterials get
 * physically grounded diffuse sky fill and specular reflections with zero external files.
 */
function createProceduralEnvironmentCube(scene: Scene, lighting: LightingConfig): RawCubeTexture {
  const size = ENV_CUBE_SIZE;
  const { faces, sphericalPolynomial } = buildProceduralEnvironmentData(lighting, size);

  const cube = new RawCubeTexture(
    scene,
    faces,
    size,
    Constants.TEXTUREFORMAT_RGBA,
    Constants.TEXTURETYPE_UNSIGNED_BYTE,
    true,
    false,
    Texture.TRILINEAR_SAMPLINGMODE,
  );
  cube.name = `envCube_${lighting.id}`;
  cube.gammaSpace = true;
  cube.sphericalPolynomial = sphericalPolynomial;
  return cube;
}

function cubeFaceDir(face: number, u: number, v: number): [number, number, number] {
  let x = 0;
  let y = 0;
  let z = 0;
  switch (face) {
    case 0: // +X
      x = 1;
      y = -v;
      z = -u;
      break;
    case 1: // -X
      x = -1;
      y = -v;
      z = u;
      break;
    case 2: // +Y
      x = u;
      y = 1;
      z = v;
      break;
    case 3: // -Y
      x = u;
      y = -1;
      z = -v;
      break;
    case 4: // +Z
      x = u;
      y = -v;
      z = 1;
      break;
    default: // -Z
      x = -u;
      y = -v;
      z = -1;
      break;
  }
  const invLen = 1 / Math.hypot(x, y, z);
  return [x * invLen, y * invLen, z * invLen];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function byte(v: number): number {
  return Math.round(Math.min(1, Math.max(0, v)) * 255);
}
