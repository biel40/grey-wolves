import { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
import { Constants } from '@babylonjs/core/Engines/constants';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
// Side effect: attaches `sphericalPolynomial` to BaseTexture so PBRMaterials receive diffuse IBL.
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Materials/Textures/baseTexture.polynomial';
import { RawCubeTexture } from '@babylonjs/core/Materials/Textures/rawCubeTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { SphericalPolynomial } from '@babylonjs/core/Maths/sphericalPolynomial';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { CubeMapToSphericalPolynomialTools } from '@babylonjs/core/Misc/HighDynamicRange/cubemapToSphericalPolynomial';
import { Scene } from '@babylonjs/core/scene';
import type { LightingConfig } from './lighting.ts';
import {
  computeInScatterColor,
  DEFAULT_OCEAN_OPTICAL_CONFIG,
  type OceanOpticalConfig,
} from './oceanOptics.ts';

const ENV_CUBE_SIZE = 64;

/**
 * Sky dome, directional/hemispheric lights, offline procedural PBR environment
 * cubemap and air/underwater fog. Supports live switching across lighting presets
 * (day, overcast, sunset, night) with zero network requests.
 */
export class Environment {
  readonly #scene: Scene;
  readonly #sky: Mesh;
  readonly #skyRadiusM: number;
  readonly #skyColors: Float32Array;
  readonly #sun: DirectionalLight;
  readonly #skylight: HemisphericLight;
  readonly #clearAir = new Color4(0, 0, 0, 1);
  readonly #clearWater = new Color4(0, 0, 0, 1);
  readonly #clearColor = new Color4(0, 0, 0, 1);
  readonly #scatterScratch = { r: 0, g: 0, b: 0 };
  /** Last applied atmosphere: water blend [0, 1], camera depth (m), turbidity. */
  #water = -1;
  #light = 1;
  #extraFog = 0;
  #cameraDepthM = 0;
  #optics: OceanOpticalConfig = DEFAULT_OCEAN_OPTICAL_CONFIG;
  #envTexture: RawCubeTexture | null = null;
  #lighting: LightingConfig;

  constructor(scene: Scene, skyRadiusM: number, lighting: LightingConfig) {
    this.#scene = scene;
    this.#skyRadiusM = skyRadiusM;
    this.#lighting = lighting;

    scene.fogMode = Scene.FOGMODE_EXP2;

    this.#skylight = new HemisphericLight('skylight', new Vector3(0, 1, 0), scene);
    this.#skylight.specular = Color3.Black();

    this.#sun = new DirectionalLight('sun', lighting.sunDirection.clone(), scene);

    const { dome, colors } = createSkyDome(scene, skyRadiusM);
    this.#sky = dome;
    this.#skyColors = colors;

    this.applyLighting(lighting);
  }

  get lighting(): LightingConfig {
    return this.#lighting;
  }

  /** Applies a lighting preset (sky, sun/moon, skylight, fog, PBR IBL cubemap). */
  applyLighting(lighting: LightingConfig): void {
    this.#lighting = lighting;
    const scene = this.#scene;

    scene.ambientColor.copyFrom(lighting.ambientColor);
    scene.environmentIntensity = lighting.environmentIntensity;

    this.#skylight.diffuse.copyFrom(lighting.skyLightColor);
    this.#skylight.groundColor.copyFrom(lighting.groundBounceColor);
    this.#skylight.intensity = lighting.skyLightIntensity;

    this.#sun.direction.copyFrom(lighting.sunDirection);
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

    updateSkyDomeColors(this.#sky, this.#skyRadiusM, this.#skyColors, lighting);

    const prevEnv = this.#envTexture;
    if (scene.getEngine().getRenderingCanvas()) {
      this.#envTexture = createProceduralEnvironmentCube(scene, lighting);
      scene.environmentTexture = this.#envTexture;
    } else {
      this.#envTexture = null;
      scene.environmentTexture = null;
    }
    prevEnv?.dispose();

    // Re-apply the active atmosphere immediately.
    const water = Math.max(0, this.#water);
    this.#water = -1;
    this.setAtmosphere(water, this.#light, this.#extraFog, 0, this.#cameraDepthM, this.#optics);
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
    if (
      Math.abs(water - this.#water) < 1e-3 &&
      Math.abs(light - this.#light) < 1e-3 &&
      Math.abs(extraFog - this.#extraFog) < 1e-6 &&
      Math.abs(depth - this.#cameraDepthM) < 0.05 &&
      optics === this.#optics
    ) {
      return;
    }
    this.#water = water;
    this.#light = light;
    this.#extraFog = extraFog;
    this.#cameraDepthM = depth;
    this.#optics = optics;
    const scene = this.#scene;
    const l = this.#lighting;
    const air = 1 - water;

    // Far-field underwater background & particle fog colour matched to the Beer-Lambert volume scatter.
    const scatter = computeInScatterColor(depth, 0, l, optics, this.#scatterScratch);
    const uwR = scatter.r;
    const uwG = scatter.g;
    const uwB = scatter.b;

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
    this.#clearColor.set(
      this.#clearAir.r * air + uwR * water,
      this.#clearAir.g * air + uwG * water,
      this.#clearAir.b * air + uwB * water,
      1,
    );
    scene.clearColor = this.#clearColor;

    // Keep global lights at surface values so above-water parts and submerged hulls are lit
    // coherently by their own physical depth rather than camera submersion.
    this.#sun.intensity = l.sunIntensity;
    this.#skylight.intensity = l.skyLightIntensity;
    scene.environmentIntensity = l.environmentIntensity;
    scene.ambientColor.copyFrom(l.ambientColor);

    // Keep sky dome active while straddling the waterline; disable once fully beneath the waves.
    this.#sky.setEnabled(water < 0.95);
  }

  /** Hard switch kept for callers without a camera depth (equivalent to a full blend). */
  setUnderwater(underwater: boolean): void {
    this.setAtmosphere(underwater ? 1 : 0, 1);
  }

  dispose(): void {
    this.#envTexture?.dispose();
    this.#envTexture = null;
  }
}

function createSkyDome(scene: Scene, radiusM: number): { dome: Mesh; colors: Float32Array } {
  const dome = CreateSphere(
    'skyDome',
    { diameter: radiusM * 2, segments: 24, sideOrientation: Mesh.BACKSIDE },
    scene,
  );
  const positions = dome.getVerticesData(VertexBuffer.PositionKind) ?? [];
  const colors = new Float32Array((positions.length / 3) * 4);
  dome.setVerticesData(VertexBuffer.ColorKind, colors, true);

  const material = new StandardMaterial('skyMaterial', scene);
  material.disableLighting = true;
  material.diffuseColor = Color3.Black();
  material.specularColor = Color3.Black();
  material.emissiveColor = Color3.White();
  material.fogEnabled = false;
  material.backFaceCulling = false;
  material.freeze();

  dome.material = material;
  dome.infiniteDistance = true;
  dome.applyFog = false;
  dome.isPickable = false;
  dome.alwaysSelectAsActiveMesh = true;
  return { dome, colors };
}

function updateSkyDomeColors(
  dome: Mesh,
  radiusM: number,
  colors: Float32Array,
  lighting: LightingConfig,
): void {
  const positions = dome.getVerticesData(VertexBuffer.PositionKind);
  if (!positions) return;
  const { horizonHaze, skyLowerBand, skyZenith, abyss, sunDirection, sunColor, sunIntensity } =
    lighting;
  // Direction toward the sun/moon in the sky (opposite of light travel direction).
  const sunX = -sunDirection.x;
  const sunY = -sunDirection.y;
  const sunZ = -sunDirection.z;
  const glowScale = Math.min(0.65, sunIntensity * 0.25);

  const count = positions.length / 3;
  for (let v = 0; v < count; v++) {
    const px = (positions[v * 3] ?? 0) / radiusM;
    const py = (positions[v * 3 + 1] ?? 0) / radiusM;
    const pz = (positions[v * 3 + 2] ?? 0) / radiusM;

    let r: number;
    let g: number;
    let b: number;
    if (py >= 0) {
      const t1 = Math.min(1, py / 0.14);
      const t2 = Math.min(1, Math.max(0, (py - 0.14) / 0.58));
      r = lerp(lerp(horizonHaze.r, skyLowerBand.r, t1), skyZenith.r, t2);
      g = lerp(lerp(horizonHaze.g, skyLowerBand.g, t1), skyZenith.g, t2);
      b = lerp(lerp(horizonHaze.b, skyLowerBand.b, t1), skyZenith.b, t2);

      // Soft atmospheric sun/moon glow around the light azimuth.
      const sunDot = Math.max(0, px * sunX + py * sunY + pz * sunZ);
      const halo = Math.pow(sunDot, 14) * glowScale;
      r = Math.min(1, r + sunColor.r * halo);
      g = Math.min(1, g + sunColor.g * halo);
      b = Math.min(1, b + sunColor.b * halo);
    } else {
      const t = Math.min(1, Math.max(0, (-py - 0.15) / 0.25));
      r = lerp(horizonHaze.r, abyss.r, t);
      g = lerp(horizonHaze.g, abyss.g, t);
      b = lerp(horizonHaze.b, abyss.b, t);
    }
    const o = v * 4;
    colors[o] = r;
    colors[o + 1] = g;
    colors[o + 2] = b;
    colors[o + 3] = 1;
  }
  dome.updateVerticesData(VertexBuffer.ColorKind, colors);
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
