import { Constants } from '@babylonjs/core/Engines/constants';
import { Effect } from '@babylonjs/core/Materials/effect';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateIcoSphere } from '@babylonjs/core/Meshes/Builders/icoSphereBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Meshes/thinInstanceMesh';
import type { Particle } from '@babylonjs/core/Particles/particle';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Particles/particleSystemComponent';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../../core/lifecycle.ts';
import {
  IMPACT_PERFORMANCE_CONFIG,
  IMPACT_PROFILES,
  type ImpactProfileId,
} from '../../core/navalImpactRegistry.ts';
import { clamp } from '../../simulation/math.ts';
import type { LightingConfig } from '../lighting.ts';
import type { QualityProfile } from '../quality.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from '../waves.ts';
import { ImpactTextureLoader, type ImpactTextureCategoryStatus } from './impactTextureLoader.ts';
import {
  NAVAL_FX_CONFIG,
  ballisticLandingS,
  navalLodScale,
  resolveDepthChargeExplosionProfile,
} from './navalFxConfig.ts';
import { sparkTexture, type TextureData } from './navalTextures.ts';
import {
  PLUME_SHELL_CORE,
  PLUME_SHELL_CURTAIN,
  PLUME_SHELL_DOME,
  PLUME_SHELL_JET,
  PLUME_SHELL_VAPOR,
  type WaterPlumes,
} from './waterPlume.ts';

export interface SurfaceImpactOptions {
  readonly profileId: ImpactProfileId;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Outward surface normal (defaults to +Y). */
  readonly nx?: number;
  readonly ny?: number;
  readonly nz?: number;
  /** Damage/caliber severity multiplier (default 1). */
  readonly severity?: number;
  /** True if hit occurred at or near the waterline (adds directional sea spray). */
  readonly waterline?: boolean;
  readonly seed?: number;
}

export interface WaterColumnOptions {
  readonly profileId?: 'shell-water' | 'near-miss-water';
  readonly x: number;
  readonly z: number;
  /** Caliber / blast scale multiplier (default 1). */
  readonly scale?: number;
  readonly seed?: number;
}

export interface UnderwaterExplosionOptions {
  readonly x: number;
  /** Detonation depth below sea level (positive metres). */
  readonly depthM: number;
  readonly z: number;
  readonly scale?: number;
  readonly seed?: number;
}

export interface ImpactSharedTextures {
  readonly flame: Texture;
  readonly smoke: Texture;
  readonly spray: Texture;
  readonly bubble: Texture;
}

export interface ImpactHostCallbacks {
  readonly pushPlume: (
    x: number,
    y: number,
    z: number,
    ageS: number,
    apexM: number,
    radiusM: number,
    seed: number,
    shell: number,
    flash: number,
    leanX: number,
    leanZ: number,
  ) => void;
  readonly claimOceanFoam: (x: number, z: number, scale: number, seed: number) => void;
  readonly scheduleSplash: (x: number, z: number, delayS: number, size: number) => void;
  readonly setOceanFlash: (x: number, y: number, z: number, intensity: number) => void;
  readonly setDynamicLight: (
    x: number,
    y: number,
    z: number,
    intensity: number,
    rangeM: number,
    r: number,
    g: number,
    b: number,
  ) => void;
  readonly emitMist?: (x: number, y: number, z: number, count: number, scale: number) => void;
  readonly emitAudioCue?: (
    kind: 'waterDisplacement' | 'waterFall',
    x: number,
    y: number,
    z: number,
    intensity: number,
  ) => void;
}

interface SurfaceImpactSlot {
  active: boolean;
  serial: number;
  profileId: ImpactProfileId;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  severity: number;
  waterline: boolean;
  seed: number;
  ageS: number;
  lifeS: number;
  lod: number;
  sparksDone: number;
  fireDone: number;
  smokeDone: number;
  sprayDone: number;
  suppressProfileEmission: boolean;
  customFlashScale: number;
  customFlashDurationS: number;
  customSparkCount: number;
}

interface WaterColumnSlot {
  active: boolean;
  serial: number;
  profileId: 'shell-water' | 'near-miss-water';
  x: number;
  y: number;
  z: number;
  scale: number;
  seed: number;
  ageS: number;
  lifeS: number;
  apexM: number;
  radiusM: number;
  lod: number;
  dropletsDone: number;
  curtainDone: number;
  bubblesDone: number;
}

interface UnderwaterExplosionSlot {
  active: boolean;
  serial: number;
  x: number;
  y: number;
  z: number;
  depthM: number;
  scale: number;
  seed: number;
  ageS: number;
  lifeS: number;
  lod: number;
  bubblesDone: number;
  turbulenceDone: number;
  sedimentDone: number;
  dropletsDone: number;
  curtainDone: number;
  mistDone: number;
  surfaceDelayS: number;
  columnApexM: number;
  columnRadiusM: number;
  domeApexM: number;
  domeRadiusM: number;
  jetCount: number;
  vaporSkirtScale: number;
  curtainScale: number;
  oceanFoamScale: number;
  dropletScale: number;
  mistScale: number;
  secondarySplashCount: number;
  underwaterGasScale: number;
  shockShellRadiusM: number;
  coreLeanX: number;
  coreLeanZ: number;
  surfaceTriggered: boolean;
  fallAudioTriggered: boolean;
  suppressSurfaceDome: boolean;
}

interface MetalFragment {
  active: boolean;
  ageS: number;
  lifeS: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  vrz: number;
  sx: number;
  sy: number;
  sz: number;
}

interface BurstQueueEntry {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  scale: number;
  speedMin: number;
  speedMax: number;
  lifeMin: number;
  lifeMax: number;
  count: number;
  kind: number;
}

const GRAVITY = 9.81;
const PARTICLE_STEP_S = 1 / 60;
const BURST_SLOTS = 32;
const SHOCK_SHADER = 'greyWolvesUnderwaterShock';
const GAS_SHADER = 'greyWolvesUnderwaterGas';

let cachedSparkTex: TextureData | null = null;
let cachedBurstGeo: VertexData | null = null;
let cachedShardGeo: VertexData | null = null;

const SHOCK_VERTEX = /* glsl */ `
precision highp float;
attribute vec3 position;
attribute vec3 normal;
attribute vec4 shockA;
#ifdef INSTANCES
attribute vec4 world0;
attribute vec4 world1;
attribute vec4 world2;
attribute vec4 world3;
#endif
uniform mat4 world;
uniform mat4 viewProjection;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vLocalDir;
varying vec4 vShock;
void main(void) {
#ifdef INSTANCES
  mat4 finalWorld = world * mat4(world0, world1, world2, world3);
#else
  mat4 finalWorld = world;
#endif
  vec4 wp = finalWorld * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(finalWorld) * normal);
  vLocalDir = normalize(position);
  vShock = shockA;
  gl_Position = viewProjection * wp;
}
`;

const SHOCK_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec3 uCameraPos;
uniform vec3 uTint;
uniform float uTime;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vLocalDir;
varying vec4 vShock;
void main(void) {
  float alpha = vShock.x;
  float progress = vShock.y;
  float seed = vShock.z;
  if (alpha <= 0.004) discard;
  vec3 toCam = uCameraPos - vWorldPos;
  float dist = length(toCam);
  vec3 V = toCam / max(dist, 0.001);
  vec3 N = normalize(vWorldNormal);
  float ndotv = abs(dot(N, V));
  // Sharp acoustic leading wavefront rim + trailing refractive pressure bands.
  float leadRim = pow(1.0 - ndotv, 2.8);
  float waveBands = 0.55 + 0.45 * sin(ndotv * 18.0 - progress * 22.0 + seed);
  float causticShimmer = 0.72 + 0.28 * sin(
    vLocalDir.y * 14.0 + vLocalDir.x * 11.0 + uTime * 16.0 + seed * 3.1
  );
  float atten = clamp(exp(-dist * 0.014), 0.15, 1.0);
  float a = clamp((leadRim * 0.88 + 0.12 * waveBands) * alpha * causticShimmer * atten, 0.0, 0.78);
  if (a <= 0.004) discard;
  vec3 col = mix(uTint, vec3(0.84, 0.96, 1.0), clamp(leadRim * 0.72 + (1.0 - progress) * 0.22, 0.0, 1.0));
  gl_FragColor = vec4(col, a);
}
`;

/**
 * Procedural 3D underwater pressurized gas-expansion & cavitation globe shader.
 * Anchored strictly at detonation world origin: expands rapidly with a brief cool hydro-flash
 * (no persistent orange fireballs), then boils into aerated turbulent gas lobes that fracture
 * and dissolve cleanly into North Atlantic underwater fog.
 */
const GAS_VERTEX = /* glsl */ `
precision highp float;
attribute vec3 position;
attribute vec3 normal;
attribute vec4 gasA; // (progress 0..1, flash 0..1, alpha 0..1, seed)
#ifdef INSTANCES
attribute vec4 world0;
attribute vec4 world1;
attribute vec4 world2;
attribute vec4 world3;
#endif
uniform mat4 world;
uniform mat4 viewProjection;
uniform float uTime;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vDir;
varying float vLump;
varying vec4 vGas;

float gasHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float gasNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(gasHash(i), gasHash(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(gasHash(i + vec3(0.0, 1.0, 0.0)), gasHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(gasHash(i + vec3(0.0, 0.0, 1.0)), gasHash(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(gasHash(i + vec3(0.0, 1.0, 1.0)), gasHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}

void main(void) {
#ifdef INSTANCES
  mat4 finalWorld = world * mat4(world0, world1, world2, world3);
#else
  mat4 finalWorld = world;
#endif
  float prog = gasA.x;
  float seed = gasA.w;
  vec3 dir = normalize(position);
  float n1 = gasNoise(dir * 2.8 + vec3(seed, -uTime * 1.4, seed * 0.7));
  float n2 = gasNoise(dir * 6.2 - vec3(seed * 1.3, uTime * 2.1, seed * 0.4));
  float lobe = 0.72 + 0.38 * n1 + 0.18 * n2;
  // Slight upward buoyancy elongation as the gas bubble matures.
  vec3 displaced = position * lobe;
  displaced.y += prog * 0.36 * (0.4 + 0.6 * n1);
  vec4 wp = finalWorld * vec4(displaced, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(finalWorld) * normalize(normal + dir * (n2 - 0.5) * 0.65));
  vDir = dir;
  vLump = clamp(n1 * 0.65 + n2 * 0.35, 0.0, 1.0);
  vGas = gasA;
  gl_Position = viewProjection * wp;
}
`;

const GAS_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec3 uCameraPos;
uniform vec3 uUnderwaterFog;
uniform vec3 uGasTint;
uniform float uTime;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vDir;
varying float vLump;
varying vec4 vGas;

float gasHashF(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float gasNoiseF(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(gasHashF(i), gasHashF(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(gasHashF(i + vec3(0.0, 1.0, 0.0)), gasHashF(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(gasHashF(i + vec3(0.0, 0.0, 1.0)), gasHashF(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(gasHashF(i + vec3(0.0, 1.0, 1.0)), gasHashF(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}

void main(void) {
  float prog = vGas.x;
  float flash = vGas.y;
  float baseAlpha = vGas.z;
  float seed = vGas.w;
  if (baseAlpha <= 0.004) discard;
  vec3 toCam = uCameraPos - vWorldPos;
  float dist = length(toCam);
  vec3 V = toCam / max(dist, 0.001);
  vec3 N = normalize(vWorldNormal);
  float facing = abs(dot(N, V));

  // Turbulent cavitation breakup: dense expanding gas core early, fracturing into aerated foam pockets.
  float turb = gasNoiseF(vWorldPos * 0.42 + vec3(seed, -uTime * 1.15, seed * 0.6));
  float fine = gasNoiseF(vWorldPos * 1.15 - vec3(seed * 0.7, uTime * 1.9, seed));
  float density = turb * 0.62 + fine * 0.38;
  float erosion = clamp(prog * 0.74 - 0.06, 0.0, 0.84);
  float breakup = smoothstep(erosion - 0.12, erosion + 0.28, density + 0.18 * vLump);
  float softRim = smoothstep(0.04, 0.46, facing);
  float alpha = clamp(baseAlpha * softRim * breakup * 0.88, 0.0, 0.86);
  if (alpha <= 0.004) discard;

  // Aerated dark-teal to pale sea-foam cavitation volume + brief cool hydro-luminescent core flash.
  float topShade = clamp(N.y * 0.45 + 0.55, 0.2, 1.0);
  vec3 aerated = mix(uUnderwaterFog * 1.4, uGasTint, clamp(0.32 + 0.58 * density, 0.0, 1.0)) * topShade;
  vec3 coreFlash = mix(vec3(0.68, 0.94, 0.98), vec3(0.96, 0.94, 0.82), flash) * flash * (0.45 + 0.55 * facing);
  vec3 col = aerated + coreFlash * 1.35;

  // Smooth underwater Beer-Lambert distance extinction into North Atlantic water volume.
  float uwAtten = clamp(exp(-dist * 0.024), 0.0, 1.0);
  col = mix(uUnderwaterFog, col, uwAtten);
  alpha *= mix(0.22, 1.0, uwAtten);
  gl_FragColor = vec4(col, alpha);
}
`;

function registerShockShader(): void {
  if (!Effect.ShadersStore[`${SHOCK_SHADER}VertexShader`]) {
    Effect.ShadersStore[`${SHOCK_SHADER}VertexShader`] = SHOCK_VERTEX;
    Effect.ShadersStore[`${SHOCK_SHADER}FragmentShader`] = SHOCK_FRAGMENT;
  }
  if (!Effect.ShadersStore[`${GAS_SHADER}VertexShader`]) {
    Effect.ShadersStore[`${GAS_SHADER}VertexShader`] = GAS_VERTEX;
    Effect.ShadersStore[`${GAS_SHADER}FragmentShader`] = GAS_FRAGMENT;
  }
}

class BurstQueue {
  readonly #entries: BurstQueueEntry[] = [];
  #len = 0;
  #head = 0;
  total = 0;

  constructor() {
    for (let i = 0; i < BURST_SLOTS; i++) {
      this.#entries.push({
        x: 0,
        y: 0,
        z: 0,
        nx: 0,
        ny: 1,
        nz: 0,
        scale: 1,
        speedMin: 1,
        speedMax: 2,
        lifeMin: 0.5,
        lifeMax: 1,
        count: 0,
        kind: 0,
      });
    }
  }

  clear(): void {
    this.#len = 0;
    this.#head = 0;
    this.total = 0;
  }

  push(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    scale: number,
    speedMin: number,
    speedMax: number,
    lifeMin: number,
    lifeMax: number,
    count: number,
    kind = 0,
  ): void {
    const n = Math.floor(count);
    if (n <= 0 || this.#len >= BURST_SLOTS) return;
    const e = this.#entries[this.#len++]!;
    e.x = x;
    e.y = y;
    e.z = z;
    e.nx = nx;
    e.ny = ny;
    e.nz = nz;
    e.scale = scale;
    e.speedMin = speedMin;
    e.speedMax = speedMax;
    e.lifeMin = lifeMin;
    e.lifeMax = lifeMax;
    e.count = n;
    e.kind = kind;
    this.total += n;
  }

  take(): BurstQueueEntry | null {
    while (this.#head < this.#len && (this.#entries[this.#head]?.count ?? 0) <= 0) {
      this.#head++;
    }
    const e = this.#head < this.#len ? this.#entries[this.#head] : undefined;
    if (!e) return null;
    e.count--;
    return e;
  }
}

/**
 * Pooled multi-phase audiovisual impact VFX subsystem:
 * - Direct surface hull/deck/superstructure hits (flash + dynamic light + stretched metal sparks +
 *   3D tumbling steel shards + irregular blast fireball + dark charcoal smoke)
 * - Volumetric 3D shell water columns (reusing `WaterPlumes` + ocean shader ripples/foam +
 *   multi-size ragged water droplets + gravity collapse + secondary splashes)
 * - Dedicated underwater explosions (expanding Fresnel shockwave distortion shell + dense rising
 *   bubble clouds + dark cavitation turbulence + suspended sediment particles)
 *
 * Allocation-free per frame, LOD & quality scaled, and ready for Phase 2 external textures.
 */
export class ImpactEffects implements Disposable {
  readonly #scene: Scene;
  readonly #host: ImpactHostCallbacks;
  readonly #waves: readonly WaveComponent[];
  readonly #textureLoader: ImpactTextureLoader;
  readonly #textures: Texture[] = [];
  readonly #systems: ParticleSystem[] = [];
  readonly #sparks: ParticleSystem;
  readonly #blastFire: ParticleSystem;
  readonly #blastSmoke: ParticleSystem;
  readonly #waterDroplets: ParticleSystem;
  readonly #uwBubbles: ParticleSystem;
  readonly #uwCloud: ParticleSystem;
  readonly #sparkQueue = new BurstQueue();
  readonly #fireQueue = new BurstQueue();
  readonly #smokeQueue = new BurstQueue();
  readonly #dropletQueue = new BurstQueue();
  readonly #bubbleQueue = new BurstQueue();
  readonly #uwCloudQueue = new BurstQueue();
  readonly #surfaceSlots: SurfaceImpactSlot[] = [];
  readonly #waterSlots: WaterColumnSlot[] = [];
  readonly #underwaterSlots: UnderwaterExplosionSlot[] = [];
  readonly #fragments: MetalFragment[] = [];
  readonly #fragmentMesh: Mesh;
  readonly #fragmentMat: PBRMaterial;
  readonly #fragmentMatrices: Float32Array;
  readonly #flashMesh: Mesh;
  readonly #flashMat: StandardMaterial;
  readonly #flashMatrices: Float32Array;
  readonly #shockMesh: Mesh;
  readonly #shockMat: ShaderMaterial;
  readonly #shockMatrices: Float32Array;
  readonly #shockParams: Float32Array;
  readonly #gasMesh: Mesh;
  readonly #gasMat: ShaderMaterial;
  readonly #gasMatrices: Float32Array;
  readonly #gasParams: Float32Array;
  readonly #tmpScale = new Vector3();
  readonly #tmpPos = new Vector3();
  readonly #tmpQuat = new Quaternion();
  readonly #tmpMat = new Matrix();
  readonly #smokeTint = [new Color4(), new Color4(), new Color4(), new Color4()];
  readonly #dropletTint = [new Color4(), new Color4(), new Color4()];
  readonly #uwCloudTint = [new Color4(), new Color4(), new Color4()];
  readonly #uwBubbleTint = [new Color4(), new Color4(), new Color4()];
  readonly #shockTint = new Color3(0.42, 0.78, 0.85);
  readonly #gasTint = new Color3(0.56, 0.76, 0.8);
  readonly #uwFogTint = new Color3(0.05, 0.13, 0.15);
  #serial = 0;
  #fragmentCursor = 0;
  #dropletSplashCounter = 0;
  #fragmentsDirty = false;
  #flashDirty = false;
  #shockDirty = false;
  #gasDirty = false;
  #activeSurfaceCount = 0;
  #activeWaterCount = 0;
  #activeUnderwaterCount = 0;
  #particlesRunning = false;
  #lightAgeS = Number.POSITIVE_INFINITY;
  #lightLifeS = 0.2;
  #lightPeak = 0;
  #lightRangeM = 85;
  #lightX = 0;
  #lightY = 0;
  #lightZ = 0;
  #lightUnderwater = false;
  #quality = 1;
  #lodDistanceScale = 1;
  #opticMagnification = 1;
  #cameraX = 0;
  #cameraY = 0;
  #cameraZ = 0;
  #timeS = 0;
  #disposed = false;

  constructor(
    scene: Scene,
    host: ImpactHostCallbacks,
    sharedTextures: ImpactSharedTextures,
    profile: QualityProfile,
    lighting: LightingConfig,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
  ) {
    this.#scene = scene;
    this.#host = host;
    this.#waves = waves;
    this.#textureLoader = new ImpactTextureLoader(scene);
    registerShockShader();

    const caps = IMPACT_PERFORMANCE_CONFIG.capacities;
    cachedSparkTex ??= sparkTexture(64);
    const sparkTex = this.#createTexture('impactSparkTex', cachedSparkTex);
    const fireTex = sharedTextures.flame;
    const smokeTex = sharedTextures.smoke;
    const sprayTex = sharedTextures.spray;
    const bubbleTex = sharedTextures.bubble;

    // 1. Stretched additive hot steel sparks (oriented along ballistic velocity vector).
    this.#sparks = this.#createSystem('impactSparks', caps.sparks, sparkTex, 0, true);
    this.#sparks.billboardMode = ParticleSystem.BILLBOARDMODE_STRETCHED;
    this.#sparks.gravity.set(0, -GRAVITY * 1.15, 0);
    this.#sparks.addSizeGradient(0, 0.14, 0.28);
    this.#sparks.addSizeGradient(0.4, 0.12, 0.22);
    this.#sparks.addSizeGradient(1, 0.03, 0.06);
    this.#sparks.addColorGradient(0, new Color4(1.0, 0.96, 0.78, 1));
    this.#sparks.addColorGradient(0.35, new Color4(1.0, 0.68, 0.24, 0.95));
    this.#sparks.addColorGradient(0.8, new Color4(0.95, 0.26, 0.05, 0.55));
    this.#sparks.addColorGradient(1, new Color4(0.35, 0.06, 0.01, 0));
    this.#sparks.startPositionFunction = this.#spawnSpark;

    // 2. Irregular localized blast fireball (expansion core on direct hits).
    this.#blastFire = this.#createSystem('impactBlastFire', caps.blastFire, fireTex, 64, true);
    this.#blastFire.gravity.set(0, 2.2, 0);
    this.#blastFire.minAngularSpeed = -1.6;
    this.#blastFire.maxAngularSpeed = 1.6;
    this.#blastFire.addSizeGradient(0, 0.55, 0.95);
    this.#blastFire.addSizeGradient(0.25, 1.45, 2.1);
    this.#blastFire.addSizeGradient(0.75, 1.8, 2.5);
    this.#blastFire.addSizeGradient(1, 0.6, 0.9);
    this.#blastFire.addColorGradient(0, new Color4(1.0, 0.96, 0.8, 0.95));
    this.#blastFire.addColorGradient(0.18, new Color4(1.0, 0.72, 0.22, 0.98));
    this.#blastFire.addColorGradient(0.55, new Color4(0.92, 0.28, 0.05, 0.62));
    this.#blastFire.addColorGradient(1, new Color4(0.18, 0.03, 0.01, 0));
    this.#blastFire.startPositionFunction = this.#spawnBlastFire;

    // 3. Dark charcoal / black irregular blast smoke (distinct from gun cordite smoke).
    this.#blastSmoke = this.#createSystem('impactBlastSmoke', caps.blastSmoke, smokeTex, 64, false);
    this.#blastSmoke.gravity.set(
      NAVAL_FX_CONFIG.windXMps * 0.22,
      0.85,
      NAVAL_FX_CONFIG.windZMps * 0.22,
    );
    this.#blastSmoke.minAngularSpeed = -0.55;
    this.#blastSmoke.maxAngularSpeed = 0.55;
    this.#blastSmoke.addDragGradient(0, 0.08);
    this.#blastSmoke.addDragGradient(0.38, 0.34);
    this.#blastSmoke.addDragGradient(1, 0.56);
    this.#blastSmoke.addSizeGradient(0, 0.75, 1.25);
    this.#blastSmoke.addSizeGradient(0.3, 2.1, 3.1);
    this.#blastSmoke.addSizeGradient(1, 4.6, 6.4);
    this.#fade(this.#blastSmoke, this.#smokeTint, [0, 0.09, 0.52, 1], [0, 0.88, 0.54, 0]);
    this.#blastSmoke.startPositionFunction = this.#spawnBlastSmoke;

    // 4. Ragged multi-size gravity-falling water droplets & spray clumps (NEVER white smoke balls).
    this.#waterDroplets = this.#createSystem(
      'impactWaterDroplets',
      caps.waterDroplets,
      sprayTex,
      64,
      false,
    );
    this.#waterDroplets.gravity.set(0, -GRAVITY * NAVAL_FX_CONFIG.waterGravityScale, 0);
    this.#waterDroplets.minAngularSpeed = -1.8;
    this.#waterDroplets.maxAngularSpeed = 1.8;
    this.#waterDroplets.addSizeGradient(0, 0.45, 1.35);
    this.#waterDroplets.addSizeGradient(0.45, 0.95, 2.1);
    this.#waterDroplets.addSizeGradient(1, 1.3, 2.6);
    this.#fade(this.#waterDroplets, this.#dropletTint, [0, 0.72, 1], [0.92, 0.68, 0]);
    this.#waterDroplets.startPositionFunction = this.#spawnWaterDroplet;

    // 5. Dedicated underwater explosion bubbles, cavitation turbulence & suspended sediment.
    this.#uwBubbles = this.#createSystem(
      'impactUwBubbles',
      caps.underwaterBubbles,
      bubbleTex,
      32,
      false,
    );
    this.#uwBubbles.gravity.set(0, 1.4, 0);
    this.#uwBubbles.addSizeGradient(0, 0.25, 0.85);
    this.#uwBubbles.addSizeGradient(1, 0.65, 1.65);
    this.#fade(this.#uwBubbles, this.#uwBubbleTint, [0, 0.15, 1], [0, 0.82, 0.25]);
    this.#uwBubbles.startPositionFunction = this.#spawnUwBubble;

    this.#uwCloud = this.#createSystem(
      'impactUwCloud',
      caps.underwaterTurbulence + caps.underwaterSediment,
      smokeTex,
      64,
      false,
    );
    this.#uwCloud.gravity.set(0, 0.18, 0);
    this.#uwCloud.minAngularSpeed = -0.8;
    this.#uwCloud.maxAngularSpeed = 0.8;
    this.#uwCloud.addDragGradient(0, 0.16);
    this.#uwCloud.addDragGradient(0.42, 0.44);
    this.#uwCloud.addDragGradient(1, 0.68);
    this.#uwCloud.addSizeGradient(0, 0.8, 1.5);
    this.#uwCloud.addSizeGradient(0.35, 2.6, 4.2);
    this.#uwCloud.addSizeGradient(1, 4.8, 7.2);
    this.#fade(this.#uwCloud, this.#uwCloudTint, [0, 0.18, 1], [0, 0.56, 0]);
    this.#uwCloud.startPositionFunction = this.#spawnUwCloud;

    // Optional Phase 2 external texture hooks (zero requests when registry arrays are empty).
    this.#textureLoader.tryLoadExternal('metal-sparks', (t) => {
      this.#sparks.particleTexture = t;
    });
    this.#textureLoader.tryLoadExternal('impact-flash', (t) => {
      this.#blastFire.particleTexture = t;
    });
    this.#textureLoader.tryLoadExternal('explosion-smoke', (t) => {
      this.#blastSmoke.particleTexture = t;
    });
    this.#textureLoader.tryLoadExternal('water-splash', (t) => {
      this.#waterDroplets.particleTexture = t;
    });

    // Pooled 3D tumbling steel shard mesh (1 thin-instanced draw call for all fragments).
    const fragMat = new PBRMaterial('impactFragmentMat', scene);
    fragMat.albedoColor = new Color3(0.14, 0.135, 0.13);
    fragMat.metallic = 0.82;
    fragMat.roughness = 0.58;
    fragMat.maxSimultaneousLights = 4;
    this.#fragmentMat = fragMat;

    cachedShardGeo ??= buildSteelShardGeometry();
    const fragMesh = new Mesh('impactMetalFragments', scene);
    cachedShardGeo.applyToMesh(fragMesh, false);
    fragMesh.material = fragMat;
    fragMesh.isPickable = false;
    fragMesh.alwaysSelectAsActiveMesh = true;
    fragMesh.doNotSyncBoundingInfo = true;
    fragMesh.renderingGroupId = 1;
    fragMesh.setEnabled(false);
    this.#fragmentMesh = fragMesh;

    const maxFrags = IMPACT_PERFORMANCE_CONFIG.maxMetalFragments;
    this.#fragmentMatrices = new Float32Array(maxFrags * 16);
    fragMesh.thinInstanceSetBuffer('matrix', this.#fragmentMatrices, 16, false);
    fragMesh.thinInstanceCount = 1;
    for (let i = 0; i < maxFrags; i++) {
      this.#fragments.push({
        active: false,
        ageS: 0,
        lifeS: 0,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        vrx: 0,
        vry: 0,
        vrz: 0,
        sx: 0.3,
        sy: 0.1,
        sz: 0.4,
      });
    }

    // Localized additive impact flash burst material & pooled star-flare meshes.
    const flashMat = new StandardMaterial('impactFlashMat', scene);
    flashMat.diffuseTexture = fireTex;
    flashMat.opacityTexture = fireTex;
    flashMat.emissiveColor = new Color3(1.0, 0.82, 0.44);
    flashMat.diffuseColor = Color3.Black();
    flashMat.specularColor = Color3.Black();
    flashMat.disableLighting = true;
    flashMat.backFaceCulling = false;
    flashMat.alphaMode = Constants.ALPHA_ADD;
    flashMat.useAlphaFromDiffuseTexture = false;
    flashMat.fogEnabled = true;
    this.#flashMat = flashMat;

    // Pooled thin-instanced impact flash burst mesh (1 mesh, 1 draw call for all active flashes).
    const maxSurf = IMPACT_PERFORMANCE_CONFIG.maxSurfaceImpacts;
    cachedBurstGeo ??= buildCrossedBurstGeometry();
    const flashMesh = new Mesh('impactFlashBursts', scene);
    cachedBurstGeo.applyToMesh(flashMesh, false);
    flashMesh.material = flashMat;
    flashMesh.isPickable = false;
    flashMesh.alwaysSelectAsActiveMesh = true;
    flashMesh.doNotSyncBoundingInfo = true;
    flashMesh.renderingGroupId = 1;
    flashMesh.setEnabled(false);
    this.#flashMesh = flashMesh;
    this.#flashMatrices = new Float32Array(maxSurf * 16);
    flashMesh.thinInstanceSetBuffer('matrix', this.#flashMatrices, 16, false);
    flashMesh.thinInstanceCount = 1;

    for (let i = 0; i < maxSurf; i++) {
      this.#surfaceSlots.push({
        active: false,
        serial: 0,
        profileId: 'shell-hull-heavy',
        x: 0,
        y: 0,
        z: 0,
        nx: 0,
        ny: 1,
        nz: 0,
        severity: 1,
        waterline: false,
        seed: i + 1,
        ageS: 0,
        lifeS: 1,
        lod: 1,
        sparksDone: 0,
        fireDone: 0,
        smokeDone: 0,
        sprayDone: 0,
        suppressProfileEmission: false,
        customFlashScale: 0,
        customFlashDurationS: 0,
        customSparkCount: 0,
      });
    }

    for (let i = 0; i < IMPACT_PERFORMANCE_CONFIG.maxWaterColumns; i++) {
      this.#waterSlots.push({
        active: false,
        serial: 0,
        profileId: 'shell-water',
        x: 0,
        y: 0,
        z: 0,
        scale: 1,
        seed: i + 1,
        ageS: 0,
        lifeS: 1,
        apexM: 18,
        radiusM: 2.1,
        lod: 1,
        dropletsDone: 0,
        curtainDone: 0,
        bubblesDone: 0,
      });
    }

    // Pooled thin-instanced underwater Fresnel pressure-wave distortion shell (1 mesh, 1 draw call).
    const maxUw = IMPACT_PERFORMANCE_CONFIG.maxUnderwaterExplosions;
    const shockMat = new ShaderMaterial(
      'impactUwShockMat',
      scene,
      { vertex: SHOCK_SHADER, fragment: SHOCK_SHADER },
      {
        attributes: ['position', 'normal', 'shockA'],
        uniforms: ['world', 'viewProjection', 'uCameraPos', 'uTint', 'uTime'],
        needAlphaBlending: true,
      },
    );
    shockMat.backFaceCulling = false;
    shockMat.disableDepthWrite = true;
    shockMat.setColor3('uTint', this.#shockTint);
    this.#shockMat = shockMat;

    const shockMesh = CreateIcoSphere('impactUwShockShells', { radius: 1, subdivisions: 3 }, scene);
    shockMesh.material = shockMat;
    shockMesh.isPickable = false;
    shockMesh.alwaysSelectAsActiveMesh = true;
    shockMesh.doNotSyncBoundingInfo = true;
    shockMesh.renderingGroupId = 1;
    shockMesh.setEnabled(false);
    this.#shockMesh = shockMesh;

    this.#shockMatrices = new Float32Array(maxUw * 16);
    this.#shockParams = new Float32Array(maxUw * 4);
    shockMesh.thinInstanceSetBuffer('matrix', this.#shockMatrices, 16, false);
    shockMesh.thinInstanceRegisterAttribute('shockA', 4);
    shockMesh.thinInstanceSetBuffer('shockA', this.#shockParams, 4, false);
    shockMesh.thinInstanceCount = 1;

    // Pooled thin-instanced 3D volumetric underwater gas-expansion & cavitation globe (1 draw call).
    const gasMat = new ShaderMaterial(
      'impactUwGasMat',
      scene,
      { vertex: GAS_SHADER, fragment: GAS_SHADER },
      {
        attributes: ['position', 'normal', 'gasA'],
        uniforms: ['world', 'viewProjection', 'uCameraPos', 'uUnderwaterFog', 'uGasTint', 'uTime'],
        needAlphaBlending: true,
      },
    );
    gasMat.backFaceCulling = false;
    gasMat.disableDepthWrite = true;
    gasMat.setColor3('uGasTint', this.#gasTint);
    gasMat.setColor3('uUnderwaterFog', this.#uwFogTint);
    this.#gasMat = gasMat;

    const gasMesh = CreateIcoSphere('impactUwGasGlobes', { radius: 1, subdivisions: 3 }, scene);
    gasMesh.material = gasMat;
    gasMesh.isPickable = false;
    gasMesh.alwaysSelectAsActiveMesh = true;
    gasMesh.doNotSyncBoundingInfo = true;
    gasMesh.renderingGroupId = 1;
    gasMesh.setEnabled(false);
    this.#gasMesh = gasMesh;

    this.#gasMatrices = new Float32Array(maxUw * 16);
    this.#gasParams = new Float32Array(maxUw * 4);
    gasMesh.thinInstanceSetBuffer('matrix', this.#gasMatrices, 16, false);
    gasMesh.thinInstanceRegisterAttribute('gasA', 4);
    gasMesh.thinInstanceSetBuffer('gasA', this.#gasParams, 4, false);
    gasMesh.thinInstanceCount = 1;

    for (let i = 0; i < maxUw; i++) {
      this.#underwaterSlots.push({
        active: false,
        serial: 0,
        x: 0,
        y: -15,
        z: 0,
        depthM: 15,
        scale: 1,
        seed: i + 1,
        ageS: 0,
        lifeS: 6,
        lod: 1,
        bubblesDone: 0,
        turbulenceDone: 0,
        sedimentDone: 0,
        dropletsDone: 0,
        curtainDone: 0,
        mistDone: 0,
        surfaceDelayS: 0.4,
        columnApexM: 0,
        columnRadiusM: 0,
        domeApexM: 0,
        domeRadiusM: 0,
        jetCount: 0,
        vaporSkirtScale: 0,
        curtainScale: 0,
        oceanFoamScale: 0,
        dropletScale: 0,
        mistScale: 0,
        secondarySplashCount: 0,
        underwaterGasScale: 1,
        shockShellRadiusM: 18.5,
        coreLeanX: 0,
        coreLeanZ: 0,
        surfaceTriggered: false,
        fallAudioTriggered: false,
        suppressSurfaceDome: false,
      });
    }

    this.setQuality(profile);
    this.applyLighting(lighting);
    this.#prewarmShaders();
  }

  get activeSurfaceImpacts(): number {
    return this.#activeSurfaceCount;
  }

  get activeWaterColumns(): number {
    return this.#activeWaterCount;
  }

  get activeUnderwaterExplosions(): number {
    return this.#activeUnderwaterCount;
  }

  get activeMetalFragments(): number {
    let n = 0;
    for (const f of this.#fragments) if (f.active) n++;
    return n;
  }

  /** Total live CPU particles across all pooled impact/underwater systems (debug telemetry). */
  get activeParticleCount(): number {
    let n = 0;
    for (let i = 0; i < this.#systems.length; i++) {
      n += this.#systems[i]!.getActiveCount();
    }
    return n;
  }

  get activeParticles(): number {
    let n = 0;
    for (const sys of this.#systems) n += sys.getActiveCount();
    return n;
  }

  textureStatus(): readonly ImpactTextureCategoryStatus[] {
    return this.#textureLoader.getStatus();
  }

  setQuality(profile: QualityProfile): void {
    this.#quality = clamp(profile.navalFxScale, 0.25, 1.5);
    this.#lodDistanceScale = profile.lodDistanceScale;
  }

  applyLighting(lighting: LightingConfig): void {
    const dark = lighting.id === 'night' ? 0.34 : lighting.id === 'sunset' ? 0.78 : 1;
    const foam = lighting.foamColor;
    for (const c of this.#dropletTint) {
      c.set(foam.r * 0.94, foam.g * 0.97, foam.b, c.a);
    }
    setTints(this.#smokeTint, [
      [0.09 * dark, 0.085 * dark, 0.08 * dark],
      [0.12 * dark, 0.115 * dark, 0.11 * dark],
      [0.24 * dark, 0.235 * dark, 0.23 * dark],
      [0.36 * dark, 0.36 * dark, 0.36 * dark],
    ]);
    const uw = lighting.underwaterFog;
    for (const c of this.#uwBubbleTint) {
      c.set(
        clamp(0.58 + uw.r * 1.4, 0, 1),
        clamp(0.68 + uw.g * 1.4, 0, 1),
        clamp(0.74 + uw.b * 1.4, 0, 1),
        c.a,
      );
    }
    for (const c of this.#uwCloudTint) {
      c.set(
        clamp(0.18 + uw.r * 0.9, 0, 1),
        clamp(0.26 + uw.g * 1.0, 0, 1),
        clamp(0.28 + uw.b * 1.05, 0, 1),
        c.a,
      );
    }
    this.#shockTint.set(
      clamp(0.35 + uw.r * 1.5, 0, 1),
      clamp(0.68 + uw.g * 1.5, 0, 1),
      clamp(0.78 + uw.b * 1.5, 0, 1),
    );
    this.#shockMat.setColor3('uTint', this.#shockTint);
    this.#uwFogTint.copyFrom(uw);
    this.#gasTint.set(
      clamp(0.36 + uw.r * 1.65, 0, 1),
      clamp(0.54 + uw.g * 1.65, 0, 1),
      clamp(0.58 + uw.b * 1.6, 0, 1),
    );
    this.#gasMat.setColor3('uUnderwaterFog', this.#uwFogTint);
    this.#gasMat.setColor3('uGasTint', this.#gasTint);
  }

  /** Spawns a multi-phase direct shell/explosion impact on a hull, deck, or superstructure. */
  spawnSurfaceImpact(options: SurfaceImpactOptions): void {
    if (this.#disposed) return;
    const profile = IMPACT_PROFILES[options.profileId];
    if (!profile) return;

    let slot = this.#surfaceSlots.find((s) => !s.active);
    if (!slot) {
      for (const s of this.#surfaceSlots) if (!slot || s.serial < slot.serial) slot = s;
    }
    if (!slot) return;

    const sev = clamp(options.severity ?? 1, 0.35, 1.6);
    const nx = options.nx ?? 0;
    const ny = options.ny ?? 1;
    const nz = options.nz ?? 0;
    const nLen = Math.hypot(nx, ny, nz) || 1;

    const wasActive = slot.active;
    slot.active = true;
    if (!wasActive) this.#activeSurfaceCount++;
    slot.serial = ++this.#serial;
    slot.profileId = options.profileId;
    slot.x = options.x;
    slot.y = options.y;
    slot.z = options.z;
    slot.nx = nx / nLen;
    slot.ny = ny / nLen;
    slot.nz = nz / nLen;
    slot.severity = sev;
    slot.waterline = Boolean(options.waterline);
    slot.seed = ((options.seed ?? this.#serial * 97) % 997) + 1;
    slot.ageS = 0;
    slot.lifeS = Math.max(1.4, profile.smokeLifeS[1] * 0.65);
    slot.lod = navalLodScale(
      this.#dist(options.x, options.y, options.z),
      this.#lodDistanceScale,
      NAVAL_FX_CONFIG,
      this.#opticMagnification,
    );
    slot.sparksDone = 0;
    slot.fireDone = 0;
    slot.smokeDone = 0;
    slot.sprayDone = 0;
    slot.suppressProfileEmission = false;
    slot.customFlashScale = 0;
    slot.customFlashDurationS = 0;
    slot.customSparkCount = 0;

    if (profile.flashScale > 0) {
      this.#flashDirty = true;
    }

    // Trigger shared dynamic point light on the hull plating (no extra scene light).
    if (profile.lightIntensity > 0) {
      this.#lightX = options.x + slot.nx * 0.9;
      this.#lightY = options.y + slot.ny * 0.9;
      this.#lightZ = options.z + slot.nz * 0.9;
      this.#lightRangeM = profile.lightRangeM * Math.sqrt(sev);
      this.#lightAgeS = 0;
      this.#lightLifeS = Math.max(0.12, profile.flashDurationS);
      this.#lightPeak = profile.lightIntensity * sev;
      this.#lightUnderwater = false;
      this.#host.setOceanFlash(options.x, options.y, options.z, Math.min(1.4, sev * 0.85));
    }

    // Immediate ejection of 3D tumbling steel fragments.
    const fragCount = Math.round(profile.fragmentCount * sev * this.#quality * slot.lod);
    this.#spawnMetalFragments(
      options.x,
      options.y,
      options.z,
      slot.nx,
      slot.ny,
      slot.nz,
      fragCount,
      profile.fragmentSpeedMps[0] * Math.sqrt(sev),
      profile.fragmentSpeedMps[1] * Math.sqrt(sev),
      slot.seed,
      1,
    );
  }

  /**
   * Reuses the pooled 3D crossed flash core, stretched molten steel sparks and tumbling 3D steel
   * shards for torpedo detonations and catastrophic hull breaks without duplicating systems or
   * stealing the caller's primary dynamic point light.
   */
  spawnDetonationBurst(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    flashScale: number,
    sparkCount: number,
    shardCount: number,
    severity: number,
    seed: number,
  ): void {
    if (this.#disposed) return;
    let slot = this.#surfaceSlots.find((s) => !s.active);
    if (!slot) {
      for (const s of this.#surfaceSlots) if (!slot || s.serial < slot.serial) slot = s;
    }
    if (!slot) return;

    const sev = clamp(severity, 0.4, 2.0);
    const nLen = Math.hypot(nx, ny, nz) || 1;
    const wasActive = slot.active;
    slot.active = true;
    if (!wasActive) this.#activeSurfaceCount++;
    slot.serial = ++this.#serial;
    slot.profileId = 'shell-hull-heavy';
    slot.x = x;
    slot.y = y;
    slot.z = z;
    slot.nx = nx / nLen;
    slot.ny = ny / nLen;
    slot.nz = nz / nLen;
    slot.severity = sev;
    slot.waterline = false;
    slot.seed = (seed % 997) + 1;
    slot.ageS = 0;
    slot.lifeS = 0.42;
    slot.lod = navalLodScale(
      this.#dist(x, y, z),
      this.#lodDistanceScale,
      NAVAL_FX_CONFIG,
      this.#opticMagnification,
    );
    slot.sparksDone = 0;
    slot.fireDone = 0;
    slot.smokeDone = 0;
    slot.sprayDone = 0;
    slot.suppressProfileEmission = true;
    slot.customFlashScale = Math.max(0, flashScale);
    slot.customFlashDurationS = 0.19;
    slot.customSparkCount = Math.max(0, sparkCount);
    if (slot.customFlashScale > 0) this.#flashDirty = true;

    const fragCount = Math.round(shardCount * this.#quality * slot.lod);
    if (fragCount > 0) {
      this.#spawnMetalFragments(
        x,
        y,
        z,
        slot.nx,
        slot.ny,
        slot.nz,
        fragCount,
        9.5 * Math.sqrt(sev),
        31 * Math.sqrt(sev),
        slot.seed,
        1.65,
      );
    }
  }

  /**
   * Spawns the underwater Fresnel shockwave shell, cavitation cloud and dense deep bubbles for a
   * submerged torpedo detonation without duplicating the caller's surface column or flash light.
   */
  spawnUnderwaterShock(x: number, depthM: number, z: number, scale: number, seed: number): void {
    if (this.#disposed) return;
    let slot = this.#underwaterSlots.find((u) => !u.active);
    if (!slot) {
      for (const u of this.#underwaterSlots) if (!slot || u.serial < slot.serial) slot = u;
    }
    if (!slot) return;
    const sc = clamp(scale, 0.35, 2.2);
    const dM = Math.max(1.5, depthM);
    const seaY = sampleWaveHeight(x, z, this.#timeS, this.#waves);
    const worldY = seaY - dM;
    const wasActive = slot.active;
    slot.active = true;
    if (!wasActive) this.#activeUnderwaterCount++;
    slot.serial = ++this.#serial;
    slot.x = x;
    slot.y = worldY;
    slot.z = z;
    slot.depthM = dM;
    slot.scale = sc;
    slot.seed = (seed % 997) + 0.5;
    slot.ageS = 0;
    slot.lifeS = 4.6 * Math.sqrt(sc);
    slot.lod = navalLodScale(
      this.#dist(x, worldY, z),
      this.#lodDistanceScale,
      NAVAL_FX_CONFIG,
      this.#opticMagnification,
    );
    slot.bubblesDone = 0;
    slot.turbulenceDone = 0;
    slot.sedimentDone = 0;
    slot.dropletsDone = 0;
    slot.curtainDone = 0;
    slot.mistDone = 0;
    slot.underwaterGasScale = clamp(sc * 0.95, 0.55, 1.85);
    slot.shockShellRadiusM = 16 * Math.sqrt(sc);
    slot.suppressSurfaceDome = true;
    slot.surfaceTriggered = true;
    slot.fallAudioTriggered = true;
    this.#shockDirty = true;
    this.#gasDirty = true;
  }

  /** Spawns a 3D volumetric shell water column with droplets, collapse curtain, and ocean ripples. */
  spawnWaterColumn(options: WaterColumnOptions): void {
    if (this.#disposed) return;
    const profileId = options.profileId ?? 'shell-water';
    const profile = IMPACT_PROFILES[profileId];

    let slot = this.#waterSlots.find((w) => !w.active);
    if (!slot) {
      for (const w of this.#waterSlots) if (!slot || w.serial < slot.serial) slot = w;
    }
    if (!slot) return;

    const scale = clamp(options.scale ?? 1, 0.45, 2.2);
    const seed = ((options.seed ?? ++this.#serial * 131) % 997) + 0.5;
    // Per-shot organic height/width variation so salvos never look identical.
    const hVar = 0.84 + fractSin(seed * 19.3) * 0.36;
    const rVar = 0.86 + fractSin(seed * 37.1) * 0.28;
    const apexM = profile.waterColumnHeightM * scale * hVar;
    const radiusM = profile.waterColumnRadiusM * Math.sqrt(scale) * rVar;
    const g = GRAVITY * NAVAL_FX_CONFIG.waterGravityScale;
    const fallS = (2 * Math.sqrt(2 * g * apexM)) / g;

    const wasActive = slot.active;
    slot.active = true;
    if (!wasActive) this.#activeWaterCount++;
    slot.serial = ++this.#serial;
    slot.profileId = profileId;
    slot.x = options.x;
    slot.z = options.z;
    slot.y = sampleWaveHeight(options.x, options.z, this.#timeS, this.#waves);
    slot.scale = scale;
    slot.seed = seed;
    slot.ageS = 0;
    slot.lifeS = fallS * 1.45 + 1.1;
    slot.apexM = apexM;
    slot.radiusM = radiusM;
    slot.lod = navalLodScale(this.#dist(slot.x, slot.y, slot.z), this.#lodDistanceScale);
    slot.dropletsDone = 0;
    slot.curtainDone = 0;
    slot.bubblesDone = 0;

    // Ocean shader surface heave, expanding shock ripple & lingering aerated foam patch.
    this.#host.claimOceanFoam(slot.x, slot.z, profile.oceanFoamScale * scale, seed);

    // Near-miss surface blasts also produce a compact base flash, smoke & underwater turbulence.
    if (profileId === 'near-miss-water') {
      this.spawnSurfaceImpact({
        profileId: 'near-miss-water',
        x: slot.x,
        y: slot.y + 0.8,
        z: slot.z,
        nx: 0,
        ny: 1,
        nz: 0,
        severity: scale * 0.85,
        waterline: true,
        seed: Math.round(seed * 17),
      });
    }
  }

  /** Spawns a dedicated underwater explosion (bubbles, cavitation turbulence, distortion shell). */
  spawnUnderwaterExplosion(options: UnderwaterExplosionOptions): void {
    if (this.#disposed) return;
    const profile = IMPACT_PROFILES['underwater-explosion'];

    let slot = this.#underwaterSlots.find((u) => !u.active);
    if (!slot) {
      for (const u of this.#underwaterSlots) if (!slot || u.serial < slot.serial) slot = u;
    }
    if (!slot) return;

    const scale = clamp(options.scale ?? 1, 0.45, 2.0);
    const depthM = Math.max(3, options.depthM);
    const seaY = sampleWaveHeight(options.x, options.z, this.#timeS, this.#waves);
    const worldY = seaY - depthM;
    const seed = ((options.seed ?? ++this.#serial * 193) % 997) + 0.5;
    const dcProfile = resolveDepthChargeExplosionProfile(depthM, scale, seed);

    const wasActive = slot.active;
    slot.active = true;
    if (!wasActive) this.#activeUnderwaterCount++;
    slot.serial = ++this.#serial;
    slot.x = options.x;
    slot.y = worldY;
    slot.z = options.z;
    slot.depthM = depthM;
    slot.scale = scale;
    slot.seed = seed;
    slot.ageS = 0;
    const gWater = GRAVITY * NAVAL_FX_CONFIG.waterGravityScale;
    const colFallS =
      dcProfile.columnApexM > 2
        ? 2 * Math.sqrt((2 * dcProfile.columnApexM) / gWater) + 2.4
        : dcProfile.domeApexM > 1
          ? 4.2
          : 0;
    slot.lifeS = Math.max(6.8 * Math.sqrt(scale), dcProfile.surfaceDelayS + colFallS);
    slot.lod = navalLodScale(this.#dist(options.x, worldY, options.z), this.#lodDistanceScale);
    slot.bubblesDone = 0;
    slot.turbulenceDone = 0;
    slot.sedimentDone = 0;
    slot.dropletsDone = 0;
    slot.curtainDone = 0;
    slot.mistDone = 0;
    slot.surfaceDelayS = dcProfile.surfaceDelayS;
    slot.columnApexM = dcProfile.columnApexM;
    slot.columnRadiusM = dcProfile.columnRadiusM;
    slot.domeApexM = dcProfile.domeApexM;
    slot.domeRadiusM = dcProfile.domeRadiusM;
    slot.jetCount = dcProfile.jetCount;
    slot.vaporSkirtScale = dcProfile.vaporSkirtScale;
    slot.curtainScale = dcProfile.curtainScale;
    slot.oceanFoamScale = dcProfile.oceanFoamScale;
    slot.dropletScale = dcProfile.dropletScale;
    slot.mistScale = dcProfile.mistScale;
    slot.secondarySplashCount = dcProfile.secondarySplashCount;
    slot.underwaterGasScale = dcProfile.underwaterGasScale;
    slot.shockShellRadiusM = dcProfile.shockShellRadiusM;
    slot.coreLeanX = dcProfile.coreLeanX;
    slot.coreLeanZ = dcProfile.coreLeanZ;
    slot.surfaceTriggered = false;
    slot.fallAudioTriggered = false;
    slot.suppressSurfaceDome = false;
    this.#shockDirty = true;
    this.#gasDirty = true;

    // Brief localized cool cyan-white underwater pressure flash (zero persistent fireball).
    this.#lightX = options.x;
    this.#lightY = worldY;
    this.#lightZ = options.z;
    this.#lightRangeM = profile.lightRangeM * scale;
    this.#lightAgeS = 0;
    this.#lightLifeS = profile.flashDurationS;
    this.#lightPeak = dcProfile.underwaterFlashIntensity;
    this.#lightUnderwater = true;
    // Shallow/medium blasts send a brief localized glow onto the ocean surface & Snell underside.
    if (depthM < 56) {
      const surfaceGlow = clamp((1 - (depthM - 10) / 46) * 0.62 * scale, 0.08, 0.72);
      this.#host.setOceanFlash(options.x, worldY, options.z, surfaceGlow);
    }
  }

  /** Clears all live impact effects immediately (dev reset). */
  clear(): void {
    for (const s of this.#surfaceSlots) s.active = false;
    for (const w of this.#waterSlots) w.active = false;
    for (const u of this.#underwaterSlots) u.active = false;
    this.#activeSurfaceCount = 0;
    this.#activeWaterCount = 0;
    this.#activeUnderwaterCount = 0;
    this.#flashDirty = false;
    this.#flashMesh.setEnabled(false);
    this.#shockDirty = false;
    this.#shockMesh.setEnabled(false);
    this.#gasDirty = false;
    this.#gasMesh.setEnabled(false);
    for (const f of this.#fragments) f.active = false;
    this.#fragmentsDirty = false;
    this.#fragmentMesh.setEnabled(false);
    for (const sys of this.#systems) {
      sys.reset();
      sys.stop();
    }
    this.#particlesRunning = false;
    this.#lightAgeS = Number.POSITIVE_INFINITY;
  }

  /** Per-frame update (allocation-free). Call between `plumes.begin()` and `plumes.end()`. */
  update(
    timeS: number,
    simDtS: number,
    cameraPos: Vector3,
    plumes?: WaterPlumes,
    opticMagnification = 1,
  ): void {
    if (this.#disposed) return;
    void plumes;
    this.#timeS = timeS;
    this.#opticMagnification = Math.max(1, opticMagnification);
    this.#cameraX = cameraPos.x;
    this.#cameraY = cameraPos.y;
    this.#cameraZ = cameraPos.z;

    // Fast path: zero per-frame work on calm patrol frames when no impacts are alive.
    if (
      this.#activeSurfaceCount === 0 &&
      this.#activeWaterCount === 0 &&
      this.#activeUnderwaterCount === 0 &&
      !this.#fragmentsDirty &&
      !this.#flashDirty &&
      !this.#shockDirty &&
      !this.#gasDirty &&
      !this.#particlesRunning &&
      !Number.isFinite(this.#lightAgeS)
    ) {
      return;
    }

    const running = simDtS > 0;
    const step = running ? PARTICLE_STEP_S : 0;

    this.#sparkQueue.clear();
    this.#fireQueue.clear();
    this.#smokeQueue.clear();
    this.#dropletQueue.clear();
    this.#bubbleQueue.clear();
    this.#uwCloudQueue.clear();

    if (this.#activeSurfaceCount > 0 || this.#flashDirty) {
      this.#updateSurfaceImpacts(running ? simDtS : 0);
    }
    if (this.#activeWaterCount > 0) this.#updateWaterColumns(running ? simDtS : 0);
    if (this.#activeUnderwaterCount > 0 || this.#shockDirty || this.#gasDirty) {
      this.#updateUnderwaterExplosions(running ? simDtS : 0, cameraPos);
    }
    if (this.#fragmentsDirty) this.#updateMetalFragments(running ? simDtS : 0);
    if (Number.isFinite(this.#lightAgeS)) this.#updateDynamicLight(running ? simDtS : 0);

    let anyRunning = false;
    if (this.#driveSystem(this.#sparks, this.#sparkQueue.total, step)) anyRunning = true;
    if (this.#driveSystem(this.#blastFire, this.#fireQueue.total, step)) anyRunning = true;
    if (this.#driveSystem(this.#blastSmoke, this.#smokeQueue.total, step)) anyRunning = true;
    if (this.#driveSystem(this.#waterDroplets, this.#dropletQueue.total, step)) anyRunning = true;
    if (this.#driveSystem(this.#uwBubbles, this.#bubbleQueue.total, step)) anyRunning = true;
    if (this.#driveSystem(this.#uwCloud, this.#uwCloudQueue.total, step)) anyRunning = true;
    this.#particlesRunning = anyRunning;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#textureLoader.dispose();
    for (const sys of this.#systems) sys.dispose(false);
    for (const tex of this.#textures) tex.dispose();
    this.#flashMesh.dispose();
    this.#shockMesh.dispose();
    this.#shockMat.dispose();
    this.#gasMesh.dispose();
    this.#gasMat.dispose();
    this.#flashMat.dispose();
    this.#fragmentMesh.dispose();
    this.#fragmentMat.dispose();
    this.#systems.length = 0;
    this.#textures.length = 0;
    this.#surfaceSlots.length = 0;
    this.#waterSlots.length = 0;
    this.#underwaterSlots.length = 0;
  }

  // --- per-frame updaters ------------------------------------------------------------------

  #updateSurfaceImpacts(dtS: number): void {
    let flashCount = 0;
    for (let i = 0; i < this.#surfaceSlots.length; i++) {
      const s = this.#surfaceSlots[i]!;
      if (!s.active) continue;
      if (dtS > 0) s.ageS += dtS;
      if (s.ageS >= s.lifeS) {
        s.active = false;
        this.#activeSurfaceCount = Math.max(0, this.#activeSurfaceCount - 1);
        this.#flashDirty = true;
        continue;
      }

      const profile = IMPACT_PROFILES[s.profileId];
      const q = this.#quality * s.lod;
      const sev = s.severity;
      const flashScale = s.suppressProfileEmission ? s.customFlashScale : profile.flashScale * sev;
      const flashDur = s.suppressProfileEmission ? s.customFlashDurationS : profile.flashDurationS;

      // Phase 1: short intense localized flash expanding sharply then vanishing.
      if (flashScale > 0 && flashDur > 0 && s.ageS < flashDur) {
        const u = s.ageS / flashDur;
        const env = (1 - u) * (1 - u);
        const r = flashScale * (0.45 + 1.15 * Math.sqrt(u)) * (0.35 + 0.65 * env);
        this.#tmpScale.set(r, r, r);
        this.#tmpPos.set(s.x, s.y, s.z);
        Quaternion.FromEulerAnglesToRef(
          (s.seed * 0.7) % Math.PI,
          (s.seed * 1.9) % (Math.PI * 2),
          (s.seed * 1.1) % Math.PI,
          this.#tmpQuat,
        );
        Matrix.ComposeToRef(this.#tmpScale, this.#tmpQuat, this.#tmpPos, this.#tmpMat);
        this.#tmpMat.copyToArray(this.#flashMatrices, flashCount * 16);
        flashCount++;
        this.#flashDirty = true;
      }

      if (dtS <= 0) continue;

      // Phase 1: fast directional molten steel spark burst (0..0.10 s).
      const sparkBudget = s.suppressProfileEmission ? s.customSparkCount : profile.sparkCount * sev;
      if (sparkBudget > 0) {
        const sparkT = clamp(s.ageS / 0.08, 0, 1);
        const targetSparks = Math.floor(sparkBudget * q * sparkT);
        const addSparks = targetSparks - s.sparksDone;
        if (addSparks > 0) {
          s.sparksDone += addSparks;
          const speedBoost = s.suppressProfileEmission ? 1.35 : 1;
          this.#sparkQueue.push(
            s.x,
            s.y,
            s.z,
            s.nx,
            s.ny,
            s.nz,
            sev,
            profile.sparkSpeedMps[0] * Math.sqrt(sev) * speedBoost,
            profile.sparkSpeedMps[1] * Math.sqrt(sev) * speedBoost,
            0.32,
            1.1,
            addSparks,
          );
        }
      }

      if (s.suppressProfileEmission) continue;

      // Phase 1-2: irregular fireball core expansion (0..0.28 s), scaled by damage severity.
      if (profile.fireballCount > 0) {
        const fireT = clamp(s.ageS / 0.24, 0, 1);
        const targetFire = Math.floor(profile.fireballCount * sev * q * (1 - (1 - fireT) ** 2.2));
        const addFire = targetFire - s.fireDone;
        if (addFire > 0) {
          s.fireDone += addFire;
          this.#fireQueue.push(
            s.x,
            s.y,
            s.z,
            s.nx,
            s.ny,
            s.nz,
            profile.fireballScale * Math.sqrt(sev),
            2.2,
            7.5 * Math.sqrt(sev),
            0.26,
            0.72,
            addFire,
          );
        }
      }

      // Phase 2: dark charcoal / black smoke expansion & progressive dissipation (0.04..1.4 s).
      if (profile.smokeCount > 0 && s.ageS >= 0.035) {
        const smokeT = clamp((s.ageS - 0.035) / 1.15, 0, 1);
        const targetSmoke = Math.floor(profile.smokeCount * sev * q * Math.sqrt(smokeT));
        const addSmoke = targetSmoke - s.smokeDone;
        if (addSmoke > 0) {
          s.smokeDone += addSmoke;
          this.#smokeQueue.push(
            s.x,
            s.y,
            s.z,
            s.nx,
            s.ny,
            s.nz,
            profile.smokeScale * Math.sqrt(sev),
            1.4,
            5.2 * Math.sqrt(sev),
            profile.smokeLifeS[0],
            profile.smokeLifeS[1],
            addSmoke,
            Math.round(profile.smokeDarkness * 10),
          );
        }
      }

      // Optional waterline directional sea-spray burst.
      if (s.waterline && s.ageS < 0.22) {
        const sprayT = clamp(s.ageS / 0.18, 0, 1);
        const targetSpray = Math.floor(42 * sev * q * sprayT);
        const addSpray = targetSpray - s.sprayDone;
        if (addSpray > 0) {
          s.sprayDone += addSpray;
          this.#dropletQueue.push(
            s.x,
            sampleWaveHeight(s.x, s.z, this.#timeS, this.#waves) + 0.15,
            s.z,
            s.nx,
            1,
            s.nz,
            0.75 * sev,
            5,
            14 * Math.sqrt(sev),
            0.5,
            1.5,
            addSpray,
            0,
          );
        }
      }
    }
    if (this.#flashDirty) {
      if (flashCount === 0) {
        this.#flashMesh.setEnabled(false);
        this.#flashDirty = false;
      } else {
        this.#flashMesh.setEnabled(true);
        this.#flashMesh.thinInstanceCount = flashCount;
        this.#flashMesh.thinInstanceBufferUpdated('matrix');
      }
    }
  }

  #updateWaterColumns(dtS: number): void {
    const g = GRAVITY * NAVAL_FX_CONFIG.waterGravityScale;
    for (let i = 0; i < this.#waterSlots.length; i++) {
      const w = this.#waterSlots[i]!;
      if (!w.active) continue;
      if (dtS > 0) w.ageS += dtS;
      if (w.ageS >= w.lifeS) {
        w.active = false;
        this.#activeWaterCount = Math.max(0, this.#activeWaterCount - 1);
        continue;
      }

      // Keep anchored to live dynamic ocean surface height every frame.
      w.y = sampleWaveHeight(w.x, w.z, this.#timeS, this.#waves);
      w.lod = navalLodScale(
        this.#dist(w.x, w.y, w.z),
        this.#lodDistanceScale,
        NAVAL_FX_CONFIG,
        this.#opticMagnification,
      );
      const profile = IMPACT_PROFILES[w.profileId];
      const q = this.#quality * w.lod;
      const v0 = Math.sqrt(2 * g * w.apexM);
      const fallS = (2 * v0) / g;
      const glow = w.profileId === 'near-miss-water' ? clamp(1 - w.ageS / 0.25, 0, 1) * 0.7 : 0;

      // 1. Dense sculpted 3D main water column core.
      this.#host.pushPlume(
        w.x,
        w.y,
        w.z,
        w.ageS,
        w.apexM,
        w.radiusM,
        w.seed,
        PLUME_SHELL_CORE,
        glow,
        0,
        0,
      );

      // 2. Wide churning base splash dome rooting the column solidly into the waves.
      this.#host.pushPlume(
        w.x,
        w.y,
        w.z,
        w.ageS * 1.15,
        w.apexM * 0.24,
        w.radiusM * 1.65,
        w.seed + 3.1,
        PLUME_SHELL_DOME,
        glow * 0.9,
        0,
        0,
      );

      // 3. Asymmetric angled branching water jets for volume and non-repetitive silhouette.
      const jetCount =
        this.#quality >= 0.85 ? profile.waterJetCount : Math.min(2, profile.waterJetCount);
      for (let j = 0; j < jetCount; j++) {
        const h1 = fractSin(w.seed * 17.1 + j * 5.73);
        const h2 = fractSin(w.seed * 31.7 + j * 8.41);
        const angle = (j / Math.max(1, jetCount)) * Math.PI * 2 + h1 * 1.5;
        const jx = Math.cos(angle);
        const jz = Math.sin(angle);
        const lean = 0.08 + h2 * 0.1;
        const jetAge = Math.max(0, w.ageS - j * 0.02);
        if (jetAge > 0.001) {
          this.#host.pushPlume(
            w.x + jx * w.radiusM * 0.35,
            w.y,
            w.z + jz * w.radiusM * 0.35,
            jetAge,
            w.apexM * (0.62 + h1 * 0.36),
            w.radiusM * (0.48 + h2 * 0.22),
            w.seed + 7.4 + j * 2.3,
            PLUME_SHELL_JET,
            glow * 0.5,
            jx * lean,
            jz * lean,
          );
        }
      }

      // 4. Outer collapsing water curtain shedding off the crown under gravity.
      this.#host.pushPlume(
        w.x,
        w.y,
        w.z,
        Math.max(0, w.ageS * 0.92 - 0.04),
        w.apexM * 0.96,
        w.radiusM * 1.15,
        w.seed + 13.7,
        PLUME_SHELL_CURTAIN,
        0,
        0,
        0,
      );

      if (dtS <= 0) continue;

      // Ejection of varied-size water droplets & clumps along ballistic arcs.
      const dropTotal = profile.waterDropletCount * w.scale * q;
      const burstT = clamp(w.ageS / 0.38, 0, 1);
      const targetDrops = Math.floor(dropTotal * (1 - (1 - burstT) ** 2.1));
      const addDrops = targetDrops - w.dropletsDone;
      if (addDrops > 0) {
        w.dropletsDone += addDrops;
        this.#dropletQueue.push(
          w.x,
          w.y + 0.2,
          w.z,
          0,
          1,
          0,
          w.scale,
          v0 * 0.32,
          v0 * 0.94,
          0.6,
          fallS,
          addDrops,
          0,
        );
      }

      // Collapsing water curtain droplets raining back onto the sea surface.
      const curtainT = clamp((w.ageS - fallS * 0.28) / (fallS * 0.58), 0, 1);
      const targetCurtain = Math.floor(dropTotal * 0.55 * curtainT);
      const addCurtain = targetCurtain - w.curtainDone;
      if (addCurtain > 0) {
        w.curtainDone += addCurtain;
        this.#dropletQueue.push(
          w.x,
          w.y + w.apexM * 0.45,
          w.z,
          w.radiusM * 1.15,
          w.apexM * 0.4,
          0,
          w.scale,
          -1.5,
          3.2,
          0.5,
          fallS * 0.6,
          addCurtain,
          1,
        );
      }

      // Entrained underwater air bubbles right below the splash impact.
      if (profile.bubbleCount > 0 && w.ageS < 0.7) {
        const bT = clamp(w.ageS / 0.55, 0, 1);
        const targetB = Math.floor(profile.bubbleCount * w.scale * q * bT);
        const addB = targetB - w.bubblesDone;
        if (addB > 0) {
          w.bubblesDone += addB;
          this.#bubbleQueue.push(
            w.x,
            w.y - 1.8,
            w.z,
            0,
            1,
            0,
            w.scale * 0.7,
            0.8,
            2.4,
            1.4,
            3.6,
            addB,
          );
        }
      }
    }
  }

  #updateUnderwaterExplosions(dtS: number, cameraPos: Vector3): void {
    const profile = IMPACT_PROFILES['underwater-explosion'];
    let anyShock = false;
    let anyGas = false;
    for (let i = 0; i < this.#underwaterSlots.length; i++) {
      const u = this.#underwaterSlots[i]!;
      if (!u.active) continue;
      if (dtS > 0) u.ageS += dtS;
      if (u.ageS >= u.lifeS) {
        u.active = false;
        this.#activeUnderwaterCount = Math.max(0, this.#activeUnderwaterCount - 1);
        this.#shockDirty = true;
        this.#gasDirty = true;
        continue;
      }

      u.lod = navalLodScale(
        this.#dist(u.x, u.y, u.z),
        this.#lodDistanceScale,
        NAVAL_FX_CONFIG,
        this.#opticMagnification,
      );
      const q = this.#quality * u.lod;
      const s = u.scale;

      // 1. Expanding localized underwater Fresnel pressure-wave distortion shell.
      const shockDur = profile.shockShellDurationS * Math.sqrt(s);
      if (u.ageS < shockDur) {
        anyShock = true;
        this.#shockDirty = true;
      }

      // 1b. Expanding 3D procedural underwater gas-expansion & cavitation globe (no fireball).
      const gasDur = 3.8 * Math.sqrt(u.underwaterGasScale);
      if (u.ageS < gasDur) {
        anyGas = true;
        this.#gasDirty = true;
      }

      // 2. Depth-dependent delayed surface eruption: circular ocean heave/foam + multi-layer
      //    organic water column (dense core, churning base boil dome, irregular branching lateral
      //    jets, collapsing outer water curtain, shock-vapor skirt, droplets, mist & splashes).
      const surfAge = u.ageS - u.surfaceDelayS;
      if (!u.suppressSurfaceDome && surfAge >= 0) {
        const seaY = sampleWaveHeight(u.x, u.z, this.#timeS, this.#waves);
        const gWater = GRAVITY * NAVAL_FX_CONFIG.waterGravityScale;
        const surfColFallS =
          u.columnApexM > 2.5 ? 2 * Math.sqrt((2 * u.columnApexM) / gWater) : 2.2;
        if (!u.surfaceTriggered) {
          u.surfaceTriggered = true;
          if (u.oceanFoamScale > 0.02) {
            this.#host.claimOceanFoam(u.x, u.z, u.oceanFoamScale, u.seed);
          }
          // Synchronized delayed surface water-eruption roar right as the plume breaks the waves.
          if (u.columnApexM > 2.5 || u.domeApexM > 2.5) {
            const surfIntensity = clamp(
              (u.columnApexM > 2.5 ? 0.45 + u.columnApexM / 42 : 0.35 + u.domeApexM / 22) *
                Math.sqrt(s),
              0.24,
              1.25,
            );
            this.#host.emitAudioCue?.('waterDisplacement', u.x, seaY + 2, u.z, surfIntensity);
          }
          // Schedule staggered gravity-fall secondary splashes around the collapsing column base.
          if (u.secondarySplashCount > 0 && q > 0.22) {
            const baseFallS = u.columnApexM > 2.5 ? surfColFallS * 0.72 : 1.15;
            const ringR = Math.max(4.5, u.domeRadiusM * 1.15);
            for (let k = 0; k < u.secondarySplashCount; k++) {
              const ang =
                u.seed * 1.9 + (k * Math.PI * 2) / u.secondarySplashCount + (k % 2) * 0.35;
              const rad = ringR * (0.72 + ((k * 37) % 10) * 0.075);
              this.#host.scheduleSplash(
                u.x + Math.cos(ang) * rad,
                u.z + Math.sin(ang) * rad,
                baseFallS + k * 0.22,
                clamp(0.45 + u.dropletScale * 0.42, 0.35, 1.15),
              );
            }
          }
        }
        // Synchronized heavy water-fall curtain roar as the raised column collapses back onto the sea.
        if (!u.fallAudioTriggered && u.columnApexM > 6 && surfAge >= surfColFallS * 0.34) {
          u.fallAudioTriggered = true;
          const fallIntensity = clamp((0.35 + u.columnApexM / 44) * Math.sqrt(s), 0.25, 1.15);
          this.#host.emitAudioCue?.('waterFall', u.x, seaY + 4, u.z, fallIntensity);
        }

        const surfMaxLifeS = surfColFallS + 2.2;

        if (surfAge < surfMaxLifeS) {
          // 2a. Wide churning aerated base boil dome rooting the column into the ocean waves.
          if (u.domeApexM > 0.8 && surfAge < 4.4) {
            this.#host.pushPlume(
              u.x,
              seaY,
              u.z,
              surfAge,
              u.domeApexM,
              u.domeRadiusM,
              u.seed,
              PLUME_SHELL_DOME,
              0,
              0,
              0,
            );
          }

          // 2b. Dense sculpted ascending water column core (shallow & medium detonations).
          if (u.columnApexM > 2.5) {
            this.#host.pushPlume(
              u.x,
              seaY,
              u.z,
              surfAge,
              u.columnApexM,
              u.columnRadiusM,
              u.seed + 3.1,
              PLUME_SHELL_CORE,
              0,
              u.coreLeanX,
              u.coreLeanZ,
            );
          }

          // 2c. Asymmetric irregular lateral branching water jets (scaled cleanly by LOD & quality).
          const jets = Math.min(u.jetCount, q >= 0.72 ? u.jetCount : q >= 0.38 ? 2 : 1);
          for (let j = 0; j < jets; j++) {
            const jDelay = 0.03 + j * 0.045;
            if (surfAge < jDelay) continue;
            const jAng = u.seed * 2.31 + (j * Math.PI * 2) / Math.max(1, u.jetCount) + j * 0.41;
            const jTilt = 0.24 + ((j * 29 + Math.floor(u.seed)) % 7) * 0.048;
            const jHeight =
              (u.columnApexM > 2.5 ? u.columnApexM : u.domeApexM * 1.45) *
              (0.66 + ((j * 17) % 5) * 0.09);
            const jRadius = Math.max(
              1.15,
              (u.columnRadiusM || u.domeRadiusM * 0.45) * (0.34 + (j % 2) * 0.08),
            );
            this.#host.pushPlume(
              u.x + Math.cos(jAng) * jRadius * 0.65,
              seaY,
              u.z + Math.sin(jAng) * jRadius * 0.65,
              surfAge - jDelay,
              jHeight,
              jRadius,
              u.seed + 19.3 + j * 7.7,
              PLUME_SHELL_JET,
              0,
              Math.cos(jAng) * jTilt,
              Math.sin(jAng) * jTilt,
            );
          }

          // 2d. Translucent collapsing outer water curtain & mist veil shedding under gravity.
          if (u.curtainScale > 0.05 && q > 0.25 && u.columnApexM > 3) {
            this.#host.pushPlume(
              u.x,
              seaY,
              u.z,
              Math.max(0, surfAge * 0.92 - 0.06),
              u.columnApexM * 0.96,
              u.columnRadiusM * (1.16 + 0.12 * u.curtainScale),
              u.seed + 37.9,
              PLUME_SHELL_CURTAIN,
              0,
              u.coreLeanX * 0.6,
              u.coreLeanZ * 0.6,
            );
          }

          // 2e. Expanding radial surface shock-vapor & spray skirt racing outward at emergence.
          if (u.vaporSkirtScale > 0.08 && surfAge < 2.0 && q > 0.3) {
            this.#host.pushPlume(
              u.x,
              seaY,
              u.z,
              surfAge,
              Math.max(3.5, u.domeApexM * 0.58 * u.vaporSkirtScale),
              Math.max(2.6, u.domeRadiusM * 0.78),
              u.seed + 61.4,
              PLUME_SHELL_VAPOR,
              0,
              0,
              0,
            );
          }

          // 2f. Varied ballistic water droplets & falling curtain spray raining back into the ocean.
          if (dtS > 0 && u.dropletScale > 0.05 && q > 0.18) {
            const dropTotal = 165 * u.dropletScale * q;
            const v0 = Math.sqrt(2 * GRAVITY * Math.max(5, u.columnApexM || u.domeApexM * 1.4));
            const burstT = clamp(surfAge / 0.44, 0, 1);
            const targetDrops = Math.floor(dropTotal * (1 - (1 - burstT) ** 2.1));
            const addDrops = targetDrops - u.dropletsDone;
            if (addDrops > 0) {
              u.dropletsDone += addDrops;
              this.#dropletQueue.push(
                u.x,
                seaY + 0.3,
                u.z,
                0,
                1,
                0,
                clamp(u.dropletScale, 0.45, 1.45),
                v0 * 0.34,
                v0 * 0.96,
                0.7,
                surfColFallS,
                addDrops,
                0,
              );
            }

            const curtainT = clamp(
              (surfAge - surfColFallS * 0.28) / Math.max(0.4, surfColFallS * 0.6),
              0,
              1,
            );
            const targetCurtain = Math.floor(dropTotal * 0.58 * curtainT);
            const addCurtain = targetCurtain - u.curtainDone;
            if (addCurtain > 0) {
              u.curtainDone += addCurtain;
              this.#dropletQueue.push(
                u.x,
                seaY + Math.max(3, u.columnApexM * 0.48),
                u.z,
                Math.max(3, (u.columnRadiusM || u.domeRadiusM) * 1.2),
                Math.max(2, (u.columnApexM || u.domeApexM) * 0.38),
                0,
                clamp(u.dropletScale, 0.45, 1.45),
                -1.6,
                3.4,
                0.55,
                surfColFallS * 0.65,
                addCurtain,
                1,
              );
            }

            // 2g. Wind-drifted sea-spray mist & pulverization halo shedding off the collapsing plume.
            if (u.mistScale > 0.08 && this.#host.emitMist) {
              const mistT = clamp((surfAge - 0.14) / Math.max(1.2, surfColFallS * 0.95), 0, 1);
              const targetMist = Math.floor(42 * u.mistScale * q * mistT);
              const addMist = targetMist - u.mistDone;
              if (addMist > 0) {
                u.mistDone += addMist;
                this.#host.emitMist(
                  u.x,
                  seaY + Math.max(2.5, u.columnApexM * 0.32),
                  u.z,
                  addMist,
                  clamp(u.mistScale, 0.45, 1.35),
                );
              }
            }
          }
        }
      }

      if (dtS <= 0) continue;

      const gasScale = u.underwaterGasScale;
      // 3. Dense expanding underwater gas-bubble clouds (initial rapid expansion + buoyant varied rise).
      const bubbleT = clamp(u.ageS / 1.55, 0, 1);
      const targetBubbles = Math.floor(
        profile.bubbleCount * gasScale * q * (1 - (1 - bubbleT) ** 2.4),
      );
      const addBubbles = targetBubbles - u.bubblesDone;
      if (addBubbles > 0) {
        u.bubblesDone += addBubbles;
        this.#bubbleQueue.push(
          u.x,
          u.y,
          u.z,
          0,
          1,
          0,
          gasScale * 1.28,
          1.4,
          7.2 * Math.sqrt(gasScale),
          2.2,
          6.8,
          addBubbles,
        );
      }

      // 4. Volumetric gas-cloud & cavitation turbulence expanding rapidly from exact world origin.
      const turbT = clamp(u.ageS / 0.7, 0, 1);
      const targetTurb = Math.floor(
        profile.turbulenceCount * gasScale * q * (1 - (1 - turbT) ** 2.0),
      );
      const addTurb = targetTurb - u.turbulenceDone;
      if (addTurb > 0) {
        u.turbulenceDone += addTurb;
        this.#uwCloudQueue.push(
          u.x,
          u.y,
          u.z,
          0,
          1,
          0,
          gasScale,
          2.4,
          9.2 * Math.sqrt(gasScale),
          1.5,
          4.6,
          addTurb,
          0,
        );
      }

      // 5. Suspended water particulates & stirred debris/sediment lingering in the blast volume.
      const sedT = clamp(u.ageS / 0.9, 0, 1);
      const targetSed = Math.floor(profile.sedimentCount * gasScale * q * sedT);
      const addSed = targetSed - u.sedimentDone;
      if (addSed > 0) {
        u.sedimentDone += addSed;
        this.#uwCloudQueue.push(
          u.x,
          u.y,
          u.z,
          0,
          1,
          0,
          gasScale,
          1.2,
          5.8 * Math.sqrt(gasScale),
          2.8,
          6.6,
          addSed,
          1,
        );
      }
    }
    if (this.#shockDirty) {
      this.#syncShockShells(cameraPos);
      this.#shockDirty = anyShock;
    }
    if (this.#gasDirty) {
      this.#syncGasGlobes(cameraPos);
      this.#gasDirty = anyGas;
    }
  }

  #syncShockShells(cameraPos: Vector3): void {
    const profile = IMPACT_PROFILES['underwater-explosion'];
    let count = 0;
    for (let i = 0; i < this.#underwaterSlots.length; i++) {
      const u = this.#underwaterSlots[i]!;
      if (!u.active) continue;
      const shockDur = profile.shockShellDurationS * Math.sqrt(u.scale);
      if (u.ageS >= shockDur) continue;
      const t = u.ageS / shockDur;
      const radius = 0.8 + u.shockShellRadiusM * Math.pow(t, 0.58);
      const alpha = Math.pow(1 - t, 1.65) * 0.85;
      const o = count * 16;
      this.#shockMatrices.fill(0, o, o + 16);
      this.#shockMatrices[o] = radius;
      this.#shockMatrices[o + 5] = radius * 0.92;
      this.#shockMatrices[o + 10] = radius;
      this.#shockMatrices[o + 15] = 1;
      this.#shockMatrices[o + 12] = u.x;
      this.#shockMatrices[o + 13] = u.y;
      this.#shockMatrices[o + 14] = u.z;
      const a = count * 4;
      this.#shockParams[a] = alpha;
      this.#shockParams[a + 1] = t;
      this.#shockParams[a + 2] = u.seed;
      this.#shockParams[a + 3] = 0;
      count++;
    }
    if (count === 0) {
      this.#shockMesh.setEnabled(false);
      return;
    }
    this.#shockMesh.setEnabled(true);
    this.#shockMesh.thinInstanceCount = count;
    this.#shockMesh.thinInstanceBufferUpdated('matrix');
    this.#shockMesh.thinInstanceBufferUpdated('shockA');
    this.#shockMat.setVector3('uCameraPos', cameraPos);
    this.#shockMat.setFloat('uTime', this.#timeS);
  }

  #syncGasGlobes(cameraPos: Vector3): void {
    let count = 0;
    for (let i = 0; i < this.#underwaterSlots.length; i++) {
      const u = this.#underwaterSlots[i]!;
      if (!u.active) continue;
      const gasDur = 3.8 * Math.sqrt(u.underwaterGasScale);
      if (u.ageS >= gasDur) continue;
      const t = u.ageS / gasDur;
      // Rapid initial pressurized expansion (0..0.45 s) followed by slow buoyant drift & dissolution.
      const expand = 1 - Math.exp(-u.ageS * 4.2);
      const baseR = (1.2 + 6.4 * expand + 2.8 * t) * Math.sqrt(u.underwaterGasScale);
      // Brief localized hydro-luminescent core flash (<= 0.18 s, zero persistent fireball).
      const flash = u.ageS < 0.2 ? Math.pow(1 - u.ageS / 0.2, 2.2) : 0;
      const alpha = clamp(u.ageS / 0.04, 0, 1) * Math.pow(1 - t, 1.35);
      const o = count * 16;
      this.#gasMatrices.fill(0, o, o + 16);
      this.#gasMatrices[o] = baseR;
      this.#gasMatrices[o + 5] = baseR * (0.94 + 0.28 * t);
      this.#gasMatrices[o + 10] = baseR;
      this.#gasMatrices[o + 15] = 1;
      this.#gasMatrices[o + 12] = u.x;
      this.#gasMatrices[o + 13] = u.y + t * 2.2 * Math.sqrt(u.underwaterGasScale);
      this.#gasMatrices[o + 14] = u.z;
      const a = count * 4;
      this.#gasParams[a] = t;
      this.#gasParams[a + 1] = flash;
      this.#gasParams[a + 2] = alpha;
      this.#gasParams[a + 3] = u.seed;
      count++;
    }
    if (count === 0) {
      this.#gasMesh.setEnabled(false);
      return;
    }
    this.#gasMesh.setEnabled(true);
    this.#gasMesh.thinInstanceCount = count;
    this.#gasMesh.thinInstanceBufferUpdated('matrix');
    this.#gasMesh.thinInstanceBufferUpdated('gasA');
    this.#gasMat.setVector3('uCameraPos', cameraPos);
    this.#gasMat.setFloat('uTime', this.#timeS);
  }

  #spawnMetalFragments(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    count: number,
    speedMin: number,
    speedMax: number,
    seed: number,
    sizeScale = 1,
  ): void {
    const n = Math.min(count, this.#fragments.length);
    let s = (seed * 2654435761) >>> 0;
    const rand = (): number => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < n; i++) {
      const f = this.#fragments[this.#fragmentCursor]!;
      this.#fragmentCursor = (this.#fragmentCursor + 1) % this.#fragments.length;
      const a = rand() * Math.PI * 2;
      const spread = 0.35 + rand() * 0.85;
      const dx = nx * 0.72 + Math.cos(a) * spread;
      const dy = ny * 0.72 + (0.25 + rand() * 0.95);
      const dz = nz * 0.72 + Math.sin(a) * spread;
      const inv = 1 / (Math.hypot(dx, dy, dz) || 1);
      const spd = speedMin + rand() * (speedMax - speedMin);
      f.active = true;
      f.ageS = 0;
      f.lifeS = 1.6 + rand() * 2.2;
      f.x = x + (rand() - 0.5) * 0.45;
      f.y = y + (rand() - 0.5) * 0.35;
      f.z = z + (rand() - 0.5) * 0.45;
      f.vx = dx * inv * spd;
      f.vy = dy * inv * spd;
      f.vz = dz * inv * spd;
      f.rx = rand() * Math.PI * 2;
      f.ry = rand() * Math.PI * 2;
      f.rz = rand() * Math.PI * 2;
      f.vrx = (rand() - 0.5) * 16;
      f.vry = (rand() - 0.5) * 16;
      f.vrz = (rand() - 0.5) * 16;
      f.sx = (0.14 + rand() * 0.32) * sizeScale;
      f.sy = (0.04 + rand() * 0.09) * sizeScale;
      f.sz = (0.18 + rand() * 0.42) * sizeScale;
    }
    if (n > 0) this.#fragmentsDirty = true;
  }

  #updateMetalFragments(dtS: number): void {
    if (!this.#fragmentsDirty) return;
    const drag = dtS > 0 ? Math.exp(-0.42 * dtS) : 1;
    let anyActive = false;
    for (let i = 0; i < this.#fragments.length; i++) {
      const f = this.#fragments[i]!;
      if (!f.active) continue;
      if (dtS > 0) {
        f.ageS += dtS;
        f.vx *= drag;
        f.vz *= drag;
        f.vy = f.vy * drag - GRAVITY * dtS;
        f.x += f.vx * dtS;
        f.y += f.vy * dtS;
        f.z += f.vz * dtS;
        f.rx += f.vrx * dtS;
        f.ry += f.vry * dtS;
        f.rz += f.vrz * dtS;
        const seaY = sampleWaveHeight(f.x, f.z, this.#timeS, this.#waves);
        if (f.y <= seaY && f.vy < 0) {
          this.#host.scheduleSplash(f.x, f.z, 0, clamp(0.32 + Math.abs(f.vy) * 0.03, 0.32, 0.78));
          f.active = false;
        } else if (f.ageS >= f.lifeS) {
          f.active = false;
        }
      }
      if (f.active) anyActive = true;
    }
    this.#syncFragments();
    this.#fragmentsDirty = anyActive;
  }

  #syncFragments(): void {
    let count = 0;
    for (let i = 0; i < this.#fragments.length; i++) {
      const f = this.#fragments[i]!;
      if (!f.active) continue;
      this.#tmpScale.set(f.sx, f.sy, f.sz);
      this.#tmpPos.set(f.x, f.y, f.z);
      Quaternion.FromEulerAnglesToRef(f.rx, f.ry, f.rz, this.#tmpQuat);
      Matrix.ComposeToRef(this.#tmpScale, this.#tmpQuat, this.#tmpPos, this.#tmpMat);
      this.#tmpMat.copyToArray(this.#fragmentMatrices, count * 16);
      count++;
    }
    if (count === 0) {
      this.#fragmentMesh.setEnabled(false);
      return;
    }
    this.#fragmentMesh.setEnabled(true);
    this.#fragmentMesh.thinInstanceCount = count;
    this.#fragmentMesh.thinInstanceBufferUpdated('matrix');
  }

  #updateDynamicLight(dtS: number): void {
    if (!Number.isFinite(this.#lightAgeS)) return;
    if (dtS > 0) this.#lightAgeS += dtS;
    if (this.#lightAgeS >= this.#lightLifeS * 2.5) {
      this.#lightAgeS = Number.POSITIVE_INFINITY;
      this.#host.setDynamicLight(0, 0, 0, 0, this.#lightRangeM, 1, 0.72, 0.36);
      this.#host.setOceanFlash(0, 0, 0, 0);
      return;
    }
    const u = clamp(this.#lightAgeS / Math.max(0.05, this.#lightLifeS), 0, 3);
    const env = Math.exp(-u * 2.6);
    const intensity = this.#lightPeak * env;
    if (this.#lightUnderwater) {
      this.#host.setDynamicLight(
        this.#lightX,
        this.#lightY,
        this.#lightZ,
        intensity,
        this.#lightRangeM,
        0.58,
        0.9,
        0.96,
      );
      if (env < 0.05) this.#host.setOceanFlash(0, 0, 0, 0);
    } else {
      this.#host.setDynamicLight(
        this.#lightX,
        this.#lightY,
        this.#lightZ,
        intensity,
        this.#lightRangeM,
        1.0,
        0.72,
        0.34,
      );
      if (env < 0.05) this.#host.setOceanFlash(0, 0, 0, 0);
    }
  }

  /** Keeps idle impact particle systems stopped so calm patrol frames incur zero particle CPU cost. */
  #driveSystem(sys: ParticleSystem, emitCount: number, step: number): boolean {
    if (emitCount > 0) {
      sys.updateSpeed = step;
      sys.manualEmitCount = emitCount;
      if (!sys.isStarted()) sys.start();
      return true;
    }
    if (!sys.isStarted()) return false;
    sys.updateSpeed = step;
    sys.manualEmitCount = 0;
    if (sys.getActiveCount() === 0) {
      sys.stop();
      return false;
    }
    return true;
  }

  // --- particle spawn callbacks (allocation-free) ------------------------------------------

  readonly #spawnSpark = (_w: Matrix, out: Vector3, p: Particle): void => {
    const e = this.#sparkQueue.take();
    if (!e) return kill(p, out);
    out.set(
      e.x + (Math.random() - 0.5) * 0.35,
      e.y + (Math.random() - 0.5) * 0.35,
      e.z + (Math.random() - 0.5) * 0.35,
    );
    const a = Math.random() * Math.PI * 2;
    const spread = 0.45 + Math.random() * 0.95;
    const dx = e.nx * 0.7 + Math.cos(a) * spread;
    const dy = e.ny * 0.65 + (0.2 + Math.random() * 0.9);
    const dz = e.nz * 0.7 + Math.sin(a) * spread;
    const inv = 1 / (Math.hypot(dx, dy, dz) || 1);
    const v = e.speedMin + Math.random() * (e.speedMax - e.speedMin);
    p.direction.set(dx * inv * v, dy * inv * v, dz * inv * v);
    p.lifeTime = e.lifeMin + Math.random() * (e.lifeMax - e.lifeMin);
    this.#sparks.minScaleX = this.#sparks.maxScaleX = 0.55 + Math.random() * 0.45;
    this.#sparks.minScaleY = this.#sparks.maxScaleY = 2.6 + Math.random() * 3.4;
  };

  readonly #spawnBlastFire = (_w: Matrix, out: Vector3, p: Particle): void => {
    const e = this.#fireQueue.take();
    if (!e) return kill(p, out);
    const r = 0.45 * e.scale * Math.random();
    const a = Math.random() * Math.PI * 2;
    out.set(e.x + Math.cos(a) * r, e.y + (Math.random() - 0.3) * r, e.z + Math.sin(a) * r);
    const spd = e.speedMin + Math.random() * (e.speedMax - e.speedMin);
    p.direction.set(
      e.nx * spd * 0.55 + Math.cos(a) * spd * 0.5,
      e.ny * spd * 0.5 + 1.5 + Math.random() * spd * 0.6,
      e.nz * spd * 0.55 + Math.sin(a) * spd * 0.5,
    );
    p.lifeTime = e.lifeMin + Math.random() * (e.lifeMax - e.lifeMin);
    const sc = e.scale * (0.7 + Math.random() * 0.85);
    this.#blastFire.minScaleX = this.#blastFire.maxScaleX = sc;
    this.#blastFire.minScaleY = this.#blastFire.maxScaleY = sc * (0.9 + Math.random() * 0.35);
  };

  readonly #spawnBlastSmoke = (_w: Matrix, out: Vector3, p: Particle): void => {
    const e = this.#smokeQueue.take();
    if (!e) return kill(p, out);
    const r = 0.85 * e.scale * Math.sqrt(Math.random());
    const a = Math.random() * Math.PI * 2;
    out.set(e.x + Math.cos(a) * r, e.y + Math.random() * 0.8 * e.scale, e.z + Math.sin(a) * r);
    const spd = e.speedMin + Math.random() * (e.speedMax - e.speedMin);
    const wind = 0.35 + Math.random() * 0.45;
    p.direction.set(
      e.nx * spd * 0.4 + Math.cos(a) * spd * 0.55 + NAVAL_FX_CONFIG.windXMps * wind,
      1.6 + Math.random() * spd * 0.72,
      e.nz * spd * 0.4 + Math.sin(a) * spd * 0.55 + NAVAL_FX_CONFIG.windZMps * wind,
    );
    p.lifeTime = e.lifeMin + Math.random() * (e.lifeMax - e.lifeMin);
    const sc = e.scale * (0.75 + Math.random() * 0.75);
    this.#blastSmoke.minScaleX = this.#blastSmoke.maxScaleX = sc;
    this.#blastSmoke.minScaleY = this.#blastSmoke.maxScaleY = sc;
  };

  readonly #spawnWaterDroplet = (_w: Matrix, out: Vector3, p: Particle): void => {
    const e = this.#dropletQueue.take();
    if (!e) return kill(p, out);
    const g = GRAVITY * NAVAL_FX_CONFIG.waterGravityScale;
    const a = Math.random() * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    if (e.kind === 1) {
      // Falling crown curtain droplets shedding outward.
      const rad = e.nx * (0.65 + Math.random() * 0.65);
      const h = (Math.random() - 0.3) * e.ny;
      out.set(e.x + ca * rad, e.y + h, e.z + sa * rad);
      const side = (0.8 + Math.random() * 2.6) * Math.sqrt(e.scale);
      const up = e.speedMin + Math.random() * (e.speedMax - e.speedMin);
      p.direction.set(ca * side, up, sa * side);
      const seaY = sampleWaveHeight(out.x, out.z, this.#timeS, this.#waves);
      p.lifeTime = ballisticLandingS(up, Math.max(0.2, out.y - seaY), g);
    } else {
      // Primary ballistic droplet burst from the column base (varied droplet sizes & heights).
      const r = (0.45 + Math.random() * 1.65) * Math.sqrt(e.scale);
      out.set(e.x + ca * r, e.y + Math.random() * 0.8, e.z + sa * r);
      const up = e.speedMin + Math.pow(Math.random(), 0.75) * (e.speedMax - e.speedMin);
      const side = (1.1 + Math.random() * 3.4) * Math.sqrt(e.scale);
      p.direction.set(ca * side + e.nx * 2.2, up, sa * side + e.nz * 2.2);
      p.lifeTime = ballisticLandingS(up, 0.25, g);
      // Schedule crisp secondary splashdowns where heavier clumps land on the ocean.
      if (++this.#dropletSplashCounter % 11 === 0 && p.lifeTime > 0.35) {
        this.#host.scheduleSplash(
          out.x + p.direction.x * p.lifeTime,
          out.z + p.direction.z * p.lifeTime,
          p.lifeTime,
          clamp(0.4 + up / 26, 0.38, 1.15),
        );
      }
    }
    const sizeVar = (0.35 + Math.pow(Math.random(), 1.4) * 1.15) * Math.sqrt(e.scale);
    this.#waterDroplets.minScaleX = this.#waterDroplets.maxScaleX = sizeVar;
    this.#waterDroplets.minScaleY = this.#waterDroplets.maxScaleY =
      sizeVar * (1.1 + Math.random() * 0.45);
  };

  readonly #spawnUwBubble = (_w: Matrix, out: Vector3, p: Particle): void => {
    const e = this.#bubbleQueue.take();
    if (!e) return kill(p, out);
    const a = Math.random() * Math.PI * 2;
    const elev = (Math.random() - 0.5) * Math.PI;
    const rad = Math.random() * 3.2 * e.scale;
    const ce = Math.cos(elev);
    out.set(e.x + Math.cos(a) * ce * rad, e.y + Math.sin(elev) * rad, e.z + Math.sin(a) * ce * rad);
    const seaY = sampleWaveHeight(out.x, out.z, this.#timeS, this.#waves);
    const depth = seaY - out.y;
    if (depth <= 0.25) return kill(p, out);
    const spd = e.speedMin + Math.random() * (e.speedMax - e.speedMin);
    const rise = 1.1 + Math.random() * 2.4;
    p.direction.set(
      Math.cos(a) * ce * spd * 0.5,
      rise + Math.sin(elev) * spd * 0.25,
      Math.sin(a) * ce * spd * 0.5,
    );
    p.lifeTime = Math.min(e.lifeMax, depth / Math.max(0.8, rise));
    const sc = (0.35 + Math.random() * 1.3) * Math.sqrt(e.scale);
    this.#uwBubbles.minScaleX = this.#uwBubbles.maxScaleX = sc;
    this.#uwBubbles.minScaleY = this.#uwBubbles.maxScaleY = sc;
  };

  readonly #spawnUwCloud = (_w: Matrix, out: Vector3, p: Particle): void => {
    const e = this.#uwCloudQueue.take();
    if (!e) return kill(p, out);
    const isSediment = e.kind === 1;
    const a = Math.random() * Math.PI * 2;
    const elev = (Math.random() - 0.5) * Math.PI;
    const ce = Math.cos(elev);
    const rad = Math.random() * (isSediment ? 5.2 : 2.8) * e.scale;
    out.set(e.x + Math.cos(a) * ce * rad, e.y + Math.sin(elev) * rad, e.z + Math.sin(a) * ce * rad);
    const spd = e.speedMin + Math.random() * (e.speedMax - e.speedMin);
    p.direction.set(
      Math.cos(a) * ce * spd * (isSediment ? 0.35 : 0.45),
      Math.sin(elev) * spd * (isSediment ? 0.28 : 0.35) + (isSediment ? -0.15 : 0.45),
      Math.sin(a) * ce * spd * (isSediment ? 0.35 : 0.45),
    );
    p.lifeTime = e.lifeMin + Math.random() * (e.lifeMax - e.lifeMin);
    const sc = isSediment
      ? 0.25 + Math.random() * 0.45
      : (0.85 + Math.random() * 0.95) * Math.sqrt(e.scale);
    this.#uwCloud.minScaleX = this.#uwCloud.maxScaleX = sc;
    this.#uwCloud.minScaleY = this.#uwCloud.maxScaleY = sc;
  };

  // --- setup helpers -----------------------------------------------------------------------

  #dist(x: number, y: number, z: number): number {
    return Math.hypot(x - this.#cameraX, y - this.#cameraY, z - this.#cameraZ);
  }

  #createSystem(
    name: string,
    capacity: number,
    texture: Texture,
    cellSize: number,
    additive: boolean,
  ): ParticleSystem {
    const sys = new ParticleSystem(name, capacity, this.#scene);
    sys.particleTexture = texture;
    sys.emitter = Vector3.Zero();
    sys.isLocal = false;
    sys.emitRate = 0;
    sys.manualEmitCount = 0;
    sys.updateSpeed = PARTICLE_STEP_S;
    sys.blendMode = additive ? ParticleSystem.BLENDMODE_ADD : ParticleSystem.BLENDMODE_STANDARD;
    sys.minEmitPower = 1;
    sys.maxEmitPower = 1;
    sys.minInitialRotation = 0;
    sys.maxInitialRotation = Math.PI * 2;
    sys.renderingGroupId = 1;
    sys.applyFog = true;
    if (cellSize > 0) {
      const texW = texture.getSize().width;
      const resolvedCell = texW >= 64 ? Math.round(texW / 2) : cellSize;
      sys.isAnimationSheetEnabled = true;
      sys.spriteCellWidth = resolvedCell;
      sys.spriteCellHeight = resolvedCell;
      sys.startSpriteCellID = 0;
      sys.endSpriteCellID = 3;
      sys.spriteCellChangeSpeed = 0;
      sys.spriteRandomStartCell = true;
    }
    sys.startDirectionFunction = keepDirection;
    // Left idle until the first impact triggers emission (zero per-frame cost on calm patrol).
    this.#systems.push(sys);
    return sys;
  }

  #createTexture(name: string, data: TextureData): Texture {
    const tex = RawTexture.CreateRGBATexture(
      data.data,
      data.width,
      data.height,
      this.#scene,
      true,
      false,
      Texture.TRILINEAR_SAMPLINGMODE,
    );
    tex.name = name;
    tex.hasAlpha = true;
    tex.wrapU = Texture.CLAMP_ADDRESSMODE;
    tex.wrapV = Texture.CLAMP_ADDRESSMODE;
    this.#textures.push(tex);
    return tex;
  }

  #fade(system: ParticleSystem, tints: Color4[], stops: number[], alphas: number[]): void {
    for (let i = 0; i < stops.length; i++) {
      const tint = tints[i];
      if (!tint) continue;
      tint.a = alphas[i] ?? 0;
      system.addColorGradient(stops[i] ?? 0, tint);
    }
  }

  /** Eagerly compiles pooled impact shaders on WebGL so the first combat hit never hitches. */
  #prewarmShaders(): void {
    const engine = this.#scene.getEngine();
    if (engine.name === 'NullEngine') return;
    for (const [mat, mesh] of [
      [this.#fragmentMat, this.#fragmentMesh],
      [this.#flashMat, this.#flashMesh],
      [this.#shockMat, this.#shockMesh],
      [this.#gasMat, this.#gasMesh],
    ] as const) {
      try {
        mat.forceCompilation(mesh, undefined, { useInstances: true });
      } catch {
        // Fallback to lazy compilation if the WebGL context defers it.
      }
    }
  }
}

function keepDirection(): void {}

function kill(p: Particle, out: Vector3): void {
  p.lifeTime = 0;
  out.set(0, -10000, 0);
}

function fractSin(x: number): number {
  const s = Math.sin(x) * 43758.5453;
  return s - Math.floor(s);
}

function setTints(tints: Color4[], rgb: ReadonlyArray<readonly [number, number, number]>): void {
  for (let i = 0; i < tints.length; i++) {
    const c = rgb[i];
    const t = tints[i];
    if (c && t) t.set(c[0], c[1], c[2], t.a);
  }
}

/** Three intersecting irregular burst planes forming a volumetric 3D flash core from any angle. */
function buildCrossedBurstGeometry(): VertexData {
  const s = 1.6;
  const positions = new Float32Array([
    // XY quad
    -s,
    -s,
    0,
    s,
    -s,
    0,
    s,
    s,
    0,
    -s,
    s,
    0,
    // ZY quad
    0,
    -s,
    -s,
    0,
    -s,
    s,
    0,
    s,
    s,
    0,
    s,
    -s,
    // XZ quad
    -s,
    0,
    -s,
    s,
    0,
    -s,
    s,
    0,
    s,
    -s,
    0,
    s,
  ]);
  const uvs = new Float32Array([
    0, 0, 0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 0, 1, 0, 1, 0.5, 0.5, 0.5, 0, 0.5, 0.5, 0.5, 0.5, 1, 0, 1,
  ]);
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 8, 9, 10, 8, 10, 11]);
  const vd = new VertexData();
  vd.positions = positions;
  vd.uvs = uvs;
  vd.indices = indices;
  return vd;
}

/** Jagged bent hull-plate shard for 3D thin-instanced tumbling metal fragments. */
function buildSteelShardGeometry(): VertexData {
  const positions = new Float32Array([
    -0.55, -0.08, -0.42, 0.52, -0.04, -0.28, 0.38, 0.09, 0.54, -0.46, 0.05, 0.34, 0.05, 0.14, 0.02,
  ]);
  const indices = new Uint16Array([0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4, 0, 2, 1, 0, 3, 2]);
  const normals = new Float32Array(positions.length);
  VertexData.ComputeNormals(positions, indices, normals);
  const vd = new VertexData();
  vd.positions = positions;
  vd.normals = normals;
  vd.indices = indices;
  return vd;
}
