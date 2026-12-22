import { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3, type Matrix } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Particle } from '@babylonjs/core/Particles/particle';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
// Side effect: registers the particle effect factory on the engine (tree-shaken Babylon).
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Particles/particleSystemComponent';
import type { Scene } from '@babylonjs/core/scene';
import { DEG_TO_RAD, clamp, shortestHeadingDeltaDeg } from '../simulation/math.ts';
import type { ImpactEvent, TorpedoState, TorpedoType } from '../simulation/types.ts';
import { depthToWorldY } from './coordinates.ts';
import type { LightingConfig } from './lighting.ts';
import type { NavalSoundSink } from './naval/navalEffects.ts';
import { type TextureData } from './naval/navalTextures.ts';
import { createRng, generateTileableHeightField } from './proceduralTextures.ts';
import type { QualityProfile } from './quality.ts';
import type { NavalFleetRenderer } from './ships/fleetRenderer.ts';
import {
  DEFAULT_TORPEDO_TAIL_HALF_LENGTH_M,
  TORPEDO_WAKE_PROFILES,
  computeTorpedoEmergencePose,
  torpedoPropellerAngularSpeedRadPerS,
  type TorpedoEmergencePose,
} from './torpedoKinematics.ts';
import {
  box,
  cylinder,
  lathe,
  loft,
  MeshBuilder,
  vec3,
  type MeshData,
  type Vec3,
} from './uboat/meshBuilder.ts';
import { smoothstep } from './uboat/typeVIIC.ts';
import type { TorpedoTubeIndex, TorpedoTubeSnapshot } from './uboat/torpedoTubeStateMachine.ts';
import type { Uboat } from './uboat/uboat.ts';
import { attachUnderwaterOptics, type OceanOpticsUniforms } from './underwaterOpticsPlugin.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from './waves.ts';

const TRAIL_NODES = 56;
const TRAIL_NODE_SPACING_M = 1.5;
const SURFACE_TRACK_MAX_DEPTH_M = 8.5;
const BUBBLE_TEX_SIZE = 64;
const PARTICLE_STEP_S = 1 / 60;

/** Configurable presentation tuning for torpedo emergence, turbulence, bubbles and wake. */
export interface TorpedoLaunchFxConfig {
  /** Seconds over which a newly fired torpedo slides along its tube bore and converges to sim. */
  readonly emergenceDurationS: number;
  /** Initial centre recess behind the muzzle so the warhead tip matches the seated nose (m). */
  readonly recessOffsetM: number;
  /** Age (s) when the secondary tail-clear compressed-air pocket vents from the bore. */
  readonly wakeIgniteAgeS: number;
  /** Total lifetime of a localized underwater launch turbulence & bubble cluster (s). */
  readonly plumeDurationS: number;
  /** Initial soft water-turbulence eddies emitted on pneumatic ejection (scaled by quality). */
  readonly launchTurbulenceBurst: number;
  /** Initial irregular bubble cluster count emitted at the tube opening. */
  readonly launchBubbleBurst: number;
  /** Initial lingering micro-bubble fizz burst emitted around the muzzle. */
  readonly launchMicroBubbleBurst: number;
  /** Bubble emission rate per actively moving torpedo tube shutter (particles/s). */
  readonly doorBubbleRatePerTube: number;
  /** Cavitation bubble emission rate per running G7a torpedo tail screw (particles/s). */
  readonly propBubbleRate: number;
  /** Localized water-turbulence eddy rate behind a running G7a torpedo tail (particles/s). */
  readonly propTurbulenceRate: number;
}

export const DEFAULT_TORPEDO_LAUNCH_FX_CONFIG: TorpedoLaunchFxConfig = Object.freeze({
  emergenceDurationS: 1.35,
  recessOffsetM: 3.73,
  wakeIgniteAgeS: 0.54,
  plumeDurationS: 2.65,
  launchTurbulenceBurst: 16,
  launchBubbleBurst: 38,
  launchMicroBubbleBurst: 46,
  doorBubbleRatePerTube: 14,
  propBubbleRate: 24,
  propTurbulenceRate: 12,
});

/** World-space pose of an active running torpedo (used to track spatial propulsion audio). */
export interface ActiveTorpedoAudioEmitter {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Normalized propulsion intensity in [0, 1] (ramps up as the tail clears the tube). */
  readonly intensity: number;
  /** Current torpedo speed in m/s (for subtle propulsion pitch modulation). */
  readonly speedMps: number;
  /** Torpedo propulsion type (G7a steam vs G7e electric). */
  readonly torpedoType: TorpedoType;
}

const MAX_LAUNCH_PLUMES = 8;
const CAPACITY_TURBULENCE = 150;
const CAPACITY_BUBBLES = 420;
const CAPACITY_MICRO_BUBBLES = 460;
const CAPACITY_BOIL = 80;
const QUEUE_SLOTS = 64;

const K_PLUME = 0;
const K_DOOR = 1;
const K_PROP = 2;

/** Allocation-free per-system spawn queue routing Babylon's deferred render-time emissions. */
class TorpedoSpawnQueue {
  readonly #kind = new Uint8Array(QUEUE_SLOTS);
  readonly #index = new Uint8Array(QUEUE_SLOTS);
  readonly #count = new Uint16Array(QUEUE_SLOTS);
  #len = 0;
  #head = 0;
  total = 0;
  index = 0;

  clear(): void {
    this.#len = 0;
    this.#head = 0;
    this.total = 0;
  }

  push(kind: number, index: number, count: number): void {
    const n = Math.floor(count);
    if (n <= 0 || this.#len >= QUEUE_SLOTS) return;
    this.#kind[this.#len] = kind;
    this.#index[this.#len] = index;
    this.#count[this.#len] = Math.min(n, 65535);
    this.#len++;
    this.total += n;
  }

  next(): number {
    while (this.#head < this.#len && (this.#count[this.#head] ?? 0) === 0) this.#head++;
    if (this.#head >= this.#len) return -1;
    this.#count[this.#head] = (this.#count[this.#head] ?? 1) - 1;
    this.index = this.#index[this.#head] ?? 0;
    return this.#kind[this.#head] ?? -1;
  }
}

type TubeKey = 1 | 2 | 3 | 4 | 5 | 'starboard' | 'port' | 'stern';

interface TrailSample {
  x: number;
  y: number;
  z: number;
  rightX: number;
  rightZ: number;
  distM: number;
  ageS: number;
}

interface TorpedoVisual {
  readonly id: number;
  readonly tube: TubeKey;
  readonly torpedoType: TorpedoType;
  readonly root: TransformNode;
  readonly bodyMesh: Mesh;
  readonly noseMesh: Mesh;
  readonly propForeMesh: Mesh;
  readonly propAftMesh: Mesh;
  readonly propBlurMesh: Mesh;
  readonly underwaterTrailMesh: Mesh;
  readonly surfaceWakeMesh: Mesh;
  readonly uwPositions: Float32Array;
  readonly uwUvs: Float32Array;
  readonly uwColors: Float32Array;
  readonly surfPositions: Float32Array;
  readonly surfUvs: Float32Array;
  readonly surfColors: Float32Array;
  readonly samples: TrailSample[];
  headIndex: number;
  lastX: number;
  lastY: number;
  lastZ: number;
  cumulativeDistM: number;
  propAngle: number;
  uvScroll: number;
  cavitationCarry: number;
  microCarry: number;
  turbulenceCarry: number;
  tailX: number;
  tailY: number;
  tailZ: number;
  dirX: number;
  dirY: number;
  dirZ: number;
  initialized: boolean;
}

/** Pooled compressed-air ejection plume anchored to a launch muzzle. */
interface LaunchPlume {
  active: boolean;
  tube: TubeKey;
  ageS: number;
  /** World muzzle position at launch (updated during early tube bleed). */
  x: number;
  y: number;
  z: number;
  /** Unit world firing direction. */
  dirX: number;
  dirY: number;
  dirZ: number;
  /** Seconds after launch when the rising air slug reaches the wave surface. */
  breachDelayS: number;
  /** Fractional emission accumulators (allocation-free). */
  jetCarry: number;
  bubbleCarry: number;
  microCarry: number;
  boilCarry: number;
  /** True once the secondary tail-clear compressed-air surge has fired. */
  tailSurgeFired: boolean;
}

interface TorpedoGeometryCache {
  readonly body: MeshData;
  readonly nose: MeshData;
  readonly prop: MeshData;
  readonly propDisc: MeshData;
}

let cachedTorpedoGeometry: TorpedoGeometryCache | null = null;

function getTorpedoGeometry(): TorpedoGeometryCache {
  if (cachedTorpedoGeometry) return cachedTorpedoGeometry;

  // Historical G7a/G7e 533 mm torpedo (~7.16 m long, radius 0.266 m), pointing along +Z.
  const body = new MeshBuilder();
  const hullFirst = lathe(
    body,
    [
      [0.085, -3.56],
      [0.145, -3.12],
      [0.242, -2.18],
      [0.266, -1.55],
      [0.266, 2.25],
      [0, 2.26],
    ],
    16,
  );
  body.place({ rx: Math.PI / 2 }, hullFirst);

  // Cruciform tail stabilizing fins & small control rudder tabs.
  const hFin = box(body, 0.56, 0.032, 0.72, 0.008, 1);
  body.place({ z: -3.02 }, hFin);
  const vFin = box(body, 0.032, 0.56, 0.72, 0.008, 1);
  body.place({ z: -3.02 }, vFin);

  // Protective cylindrical tail shroud ring encircling the cruciform fins.
  const shroudRing = (rz: number, r: number): Vec3[] => {
    const pts: Vec3[] = [];
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      pts.push(vec3(Math.cos(a) * r, Math.sin(a) * r, rz));
    }
    return pts;
  };
  const rOut = 0.275;
  const rIn = 0.252;
  const zAft = -3.38;
  const zFore = -3.12;
  loft(body, [shroudRing(zAft, rOut), shroudRing(zFore, rOut)], { closed: true, flip: true });
  loft(body, [shroudRing(zAft, rIn), shroudRing(zFore, rIn)], { closed: true, flip: false });
  loft(body, [shroudRing(zAft, rOut), shroudRing(zAft, rIn)], { closed: true, flip: false });
  loft(body, [shroudRing(zFore, rOut), shroudRing(zFore, rIn)], { closed: true, flip: true });

  // Warhead nose (bronze/metallic ogive + magnetic/contact pistol + 4 contact whiskers).
  const nose = new MeshBuilder();
  const noseFirst = lathe(
    nose,
    [
      [0.266, 2.24],
      [0.261, 2.86],
      [0.226, 3.24],
      [0.145, 3.49],
      [0.055, 3.59],
      [0, 3.61],
    ],
    16,
  );
  nose.place({ rx: Math.PI / 2 }, noseFirst);
  const pistol = cylinder(nose, 0.038, 3.54, 3.7, 10);
  nose.place({ rx: Math.PI / 2 }, pistol);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const whisker = box(nose, 0.012, 0.095, 0.012);
    nose.place({ y: 0.04, rx: 0.45 }, whisker);
    nose.place({ rz: a, z: 3.64 }, whisker);
  }

  // Swept four-blade bronze torpedo screw (instanced twice for counter-rotating twin hubs).
  const prop = new MeshBuilder();
  const hub = lathe(
    prop,
    [
      [0, -0.095],
      [0.048, -0.075],
      [0.062, 0],
      [0.056, 0.075],
      [0, 0.08],
    ],
    12,
  );
  prop.place({ rx: Math.PI / 2 }, hub);
  const bladeSections = 5;
  const bladeAround = 6;
  for (let k = 0; k < 4; k++) {
    const rings: Vec3[][] = [];
    for (let i = 0; i <= bladeSections; i++) {
      const t = i / bladeSections;
      const r = 0.05 + t * 0.175;
      const chord = 0.082 * Math.pow(Math.sin(Math.PI * (0.14 + 0.78 * t)), 0.65) + 0.014;
      const thick = 0.014 * (1 - 0.65 * t) + 0.004;
      const pitchAngle = 0.56 - 0.18 * t;
      const cosP = Math.cos(pitchAngle);
      const sinP = Math.sin(pitchAngle);
      const skew = 0.018 * t * t;
      const ring: Vec3[] = [];
      for (let j = 0; j < bladeAround; j++) {
        const a = (j / bladeAround) * Math.PI * 2;
        const cx = (Math.cos(a) * chord) / 2;
        const cy = (Math.sin(a) * thick) / 2;
        ring.push(vec3(cx * cosP - cy * sinP + skew, r, cx * sinP + cy * cosP));
      }
      rings.push(ring);
    }
    const blade = loft(prop, rings, { closed: true, orientOutward: true });
    prop.place({ rz: (k / 4) * Math.PI * 2 }, blade);
  }

  // Subtle high-RPM spinning rotor motion-blur disc (double-sided quad at the twin-screw plane).
  const propDisc = new MeshBuilder();
  const dr = 0.228;
  const v0 = propDisc.vertex(-dr, -dr, 0, 0, 0);
  const v1 = propDisc.vertex(dr, -dr, 0, 1, 0);
  const v2 = propDisc.vertex(dr, dr, 0, 1, 1);
  const v3 = propDisc.vertex(-dr, dr, 0, 0, 1);
  propDisc.triangle(v0, v1, v2);
  propDisc.triangle(v0, v2, v3);
  for (let v = 0; v < 4; v++) propDisc.setNormal(v, 0, 0, -1);

  cachedTorpedoGeometry = {
    body: body.toMeshData(),
    nose: nose.toMeshData(),
    prop: prop.toMeshData(),
    propDisc: propDisc.toMeshData(),
  };
  return cachedTorpedoGeometry;
}

/**
 * Decoupled renderer for underwater G7a/G7e torpedoes, continuous bore-aligned emergence,
 * anti-aliased twin brass screws, pooled underwater turbulence veils, irregular rising bubble
 * clusters, micro-bubble fizz, differentiated wakes and surface boils.
 * Reuses geometry, textures and particle pools with zero per-frame allocations in steady state.
 */
export class TorpedoRenderer {
  readonly #scene: Scene;
  readonly #waves: readonly WaveComponent[];
  readonly #fxConfig: TorpedoLaunchFxConfig;
  readonly #emergenceParams: {
    readonly emergenceDurationS: number;
    readonly recessOffsetM: number;
    readonly tailHalfLengthM: number;
  };
  readonly #geom: TorpedoGeometryCache;
  readonly #bodyMat: PBRMaterial;
  readonly #brassMat: PBRMaterial;
  readonly #propBlurMat: StandardMaterial;
  readonly #propBlurTex: RawTexture;
  readonly #bubbleTex: RawTexture;
  readonly #turbulenceParticleTex: RawTexture;
  readonly #bubbleClusterTex: RawTexture;
  readonly #uwTrailMat: StandardMaterial;
  readonly #surfWakeMat: StandardMaterial;

  readonly #jetSystem: ParticleSystem;
  readonly #bubbleSystem: ParticleSystem;
  readonly #microBubbleSystem: ParticleSystem;
  readonly #boilSystem: ParticleSystem;

  readonly #torpedoes = new Map<number, TorpedoVisual>();
  readonly #torpedoList: TorpedoVisual[] = [];
  readonly #audioEmitters: Array<{
    id: number;
    x: number;
    y: number;
    z: number;
    intensity: number;
    speedMps: number;
    torpedoType: TorpedoType;
  }> = [];
  #audioEmitterCount = 0;
  readonly #prevById = new Map<number, TorpedoState>();
  readonly #activeIds = new Set<number>();
  readonly #plumes: LaunchPlume[];
  readonly #jetQueue = new TorpedoSpawnQueue();
  readonly #bubbleQueue = new TorpedoSpawnQueue();
  readonly #microQueue = new TorpedoSpawnQueue();
  readonly #boilQueue = new TorpedoSpawnQueue();

  readonly #tmpMuzzlePos = new Vector3();
  readonly #tmpMuzzleDir = new Vector3();
  readonly #tmpPose: TorpedoEmergencePose = {
    x: 0,
    y: 0,
    z: 0,
    pitchRad: 0,
    headingRad: 0,
    radialScale: 1,
    alongMuzzleM: 0,
    tailCleared: false,
    spinFactor: 0,
    wakeStrength: 0,
  };
  readonly #doorMuzzlePos = new Float32Array(5 * 3);
  readonly #doorMuzzleDir = new Float32Array(5 * 3);
  readonly #doorBubbleCarry = new Float32Array(5);

  #lighting: LightingConfig;
  #appliedUwLight = -1;
  #spawnTimeS = 0;
  #lastSeenImpactId = 0;
  #wakesEnabled: boolean;
  #fxScale: number;
  #disposed = false;

  constructor(
    scene: Scene,
    profile: QualityProfile,
    lighting: LightingConfig,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
    fxConfig: TorpedoLaunchFxConfig = DEFAULT_TORPEDO_LAUNCH_FX_CONFIG,
    optics?: OceanOpticsUniforms,
  ) {
    this.#scene = scene;
    this.#waves = waves;
    this.#fxConfig = fxConfig;
    this.#emergenceParams = Object.freeze({
      emergenceDurationS: fxConfig.emergenceDurationS,
      recessOffsetM: fxConfig.recessOffsetM,
      tailHalfLengthM: DEFAULT_TORPEDO_TAIL_HALF_LENGTH_M,
    });
    this.#lighting = lighting;
    this.#wakesEnabled = profile.wakeAndFoam;
    this.#fxScale = profile.diveEffectsScale;
    this.#geom = getTorpedoGeometry();

    // Shared PBR torpedo materials (warhead brass matches Uboat's seated warhead exactly).
    this.#bodyMat = new PBRMaterial('torpedoBodyMat', scene);
    this.#bodyMat.albedoColor = new Color3(0.22, 0.25, 0.28);
    this.#bodyMat.metallic = 0.82;
    this.#bodyMat.roughness = 0.34;
    this.#bodyMat.maxSimultaneousLights = 2;
    attachUnderwaterOptics(this.#bodyMat, optics);

    this.#brassMat = new PBRMaterial('torpedoBrassMat', scene);
    this.#brassMat.albedoColor = new Color3(0.72, 0.54, 0.28);
    this.#brassMat.metallic = 0.92;
    this.#brassMat.roughness = 0.28;
    this.#brassMat.maxSimultaneousLights = 2;
    attachUnderwaterOptics(this.#brassMat, optics);

    this.#propBlurTex = createPropBlurTexture(scene);
    this.#propBlurMat = new StandardMaterial('torpedoPropBlurMat', scene);
    this.#propBlurMat.disableLighting = true;
    this.#propBlurMat.diffuseColor = Color3.Black();
    this.#propBlurMat.specularColor = Color3.Black();
    this.#propBlurMat.emissiveColor = new Color3(0.66, 0.52, 0.32);
    this.#propBlurMat.emissiveTexture = this.#propBlurTex;
    this.#propBlurMat.opacityTexture = this.#propBlurTex;
    this.#propBlurMat.backFaceCulling = false;
    this.#propBlurMat.disableDepthWrite = true;
    this.#propBlurMat.alpha = 0.3;

    this.#bubbleTex = createBubbleTrailTexture(scene);
    this.#turbulenceParticleTex = atlasToTexture(
      'torpedoTurbulenceTex',
      createTurbulenceVeilAtlas(64, 4109),
      scene,
    );
    this.#bubbleClusterTex = atlasToTexture(
      'torpedoBubbleClusterTex',
      createUnderwaterBubbleClusterAtlas(64, 4409),
      scene,
    );

    // Underwater aerated bubble trail ribbon material.
    this.#uwTrailMat = new StandardMaterial('torpedoUwTrailMat', scene);
    this.#uwTrailMat.disableLighting = true;
    this.#uwTrailMat.diffuseColor = Color3.Black();
    this.#uwTrailMat.specularColor = Color3.Black();
    this.#uwTrailMat.emissiveColor = new Color3(0.7, 0.84, 0.88);
    this.#uwTrailMat.emissiveTexture = this.#bubbleTex;
    this.#uwTrailMat.opacityTexture = this.#bubbleTex;
    this.#uwTrailMat.backFaceCulling = false;
    this.#uwTrailMat.disableDepthWrite = true;
    this.#uwTrailMat.alpha = 0.74;

    // Surface compressed-air torpedo track material.
    this.#surfWakeMat = new StandardMaterial('torpedoSurfWakeMat', scene);
    this.#surfWakeMat.disableLighting = true;
    this.#surfWakeMat.diffuseColor = Color3.Black();
    this.#surfWakeMat.specularColor = Color3.Black();
    this.#surfWakeMat.emissiveColor = lighting.foamColor.clone();
    this.#surfWakeMat.emissiveTexture = this.#bubbleTex;
    this.#surfWakeMat.opacityTexture = this.#bubbleTex;
    this.#surfWakeMat.backFaceCulling = false;
    this.#surfWakeMat.disableDepthWrite = true;
    this.#surfWakeMat.zOffset = -2;
    this.#surfWakeMat.alpha = 0.78;

    this.#plumes = Array.from({ length: MAX_LAUNCH_PLUMES }, () => ({
      active: false,
      tube: 1,
      ageS: 0,
      x: 0,
      y: 0,
      z: 0,
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      breachDelayS: 0.8,
      jetCarry: 0,
      bubbleCarry: 0,
      microCarry: 0,
      boilCarry: 0,
      tailSurgeFired: false,
    }));

    // 1. Subtle localized water turbulence / aerated eddy veil at the tube opening (zero smoke/fire).
    this.#jetSystem = createParticlePool(
      scene,
      'torpedoLaunchJet',
      CAPACITY_TURBULENCE,
      this.#turbulenceParticleTex,
      2,
    );
    this.#jetSystem.minLifeTime = 0.65;
    this.#jetSystem.maxLifeTime = 1.45;
    this.#jetSystem.minSize = 0.26;
    this.#jetSystem.maxSize = 0.56;
    this.#jetSystem.addSizeGradient(0, 0.45);
    this.#jetSystem.addSizeGradient(0.45, 1.35);
    this.#jetSystem.addSizeGradient(1, 2.2);
    this.#jetSystem.addDragGradient(0, 0.74);
    this.#jetSystem.addDragGradient(0.4, 0.88);
    this.#jetSystem.addDragGradient(1, 0.94);
    this.#jetSystem.gravity.set(0, 0.85, 0);
    this.#jetSystem.minAngularSpeed = -1.2;
    this.#jetSystem.maxAngularSpeed = 1.2;
    this.#jetSystem.startPositionFunction = this.#spawnJetParticle;

    // 2. Irregular underwater bubble clusters (4x4 varied sprite sheet; tube launch, shutters & prop).
    this.#bubbleSystem = createParticlePool(
      scene,
      'torpedoLaunchBubbles',
      CAPACITY_BUBBLES,
      this.#bubbleClusterTex,
      4,
    );
    this.#bubbleSystem.minLifeTime = 0.85;
    this.#bubbleSystem.maxLifeTime = 2.95;
    this.#bubbleSystem.minSize = 0.05;
    this.#bubbleSystem.maxSize = 0.24;
    this.#bubbleSystem.addSizeGradient(0, 0.58);
    this.#bubbleSystem.addSizeGradient(0.35, 1.0);
    this.#bubbleSystem.addSizeGradient(0.8, 1.18);
    this.#bubbleSystem.addSizeGradient(1, 1.26);
    this.#bubbleSystem.addDragGradient(0, 0.62);
    this.#bubbleSystem.addDragGradient(0.32, 0.82);
    this.#bubbleSystem.addDragGradient(1, 0.91);
    this.#bubbleSystem.gravity.set(0, 1.35, 0);
    this.#bubbleSystem.minAngularSpeed = -1.4;
    this.#bubbleSystem.maxAngularSpeed = 1.4;
    this.#bubbleSystem.startPositionFunction = this.#spawnBubbleParticle;

    // 3. Fine lingering micro-bubble fizz dispersing naturally in the water column.
    this.#microBubbleSystem = createParticlePool(
      scene,
      'torpedoMicroBubbles',
      CAPACITY_MICRO_BUBBLES,
      this.#bubbleClusterTex,
      4,
    );
    this.#microBubbleSystem.minLifeTime = 1.35;
    this.#microBubbleSystem.maxLifeTime = 3.6;
    this.#microBubbleSystem.minSize = 0.024;
    this.#microBubbleSystem.maxSize = 0.095;
    this.#microBubbleSystem.addSizeGradient(0, 0.7);
    this.#microBubbleSystem.addSizeGradient(0.5, 1.05);
    this.#microBubbleSystem.addSizeGradient(1, 0.85);
    this.#microBubbleSystem.addDragGradient(0, 0.72);
    this.#microBubbleSystem.addDragGradient(0.4, 0.89);
    this.#microBubbleSystem.addDragGradient(1, 0.95);
    this.#microBubbleSystem.gravity.set(0, 0.48, 0);
    this.#microBubbleSystem.minAngularSpeed = -0.9;
    this.#microBubbleSystem.maxAngularSpeed = 0.9;
    this.#microBubbleSystem.startPositionFunction = this.#spawnMicroBubbleParticle;

    // 4. Subtle surface water boil when shallow compressed-air pockets reach the waves.
    this.#boilSystem = createParticlePool(
      scene,
      'torpedoSurfaceBoil',
      CAPACITY_BOIL,
      this.#turbulenceParticleTex,
      2,
    );
    this.#boilSystem.minLifeTime = 0.9;
    this.#boilSystem.maxLifeTime = 1.85;
    this.#boilSystem.minSize = 0.52;
    this.#boilSystem.maxSize = 1.22;
    this.#boilSystem.addSizeGradient(0, 0.42);
    this.#boilSystem.addSizeGradient(0.4, 1.15);
    this.#boilSystem.addSizeGradient(1, 1.7);
    this.#boilSystem.addDragGradient(0, 0.58);
    this.#boilSystem.addDragGradient(1, 0.88);
    this.#boilSystem.startPositionFunction = this.#spawnBoilParticle;

    this.applyLighting(lighting);
  }

  get activeTorpedoCount(): number {
    return this.#torpedoes.size;
  }

  /** Iterates over active running torpedo audio emitters (allocation-free). */
  forEachAudioEmitter(sink: (emitter: ActiveTorpedoAudioEmitter) => void): void {
    for (let i = 0; i < this.#audioEmitterCount; i++) {
      const em = this.#audioEmitters[i];
      if (em) sink(em);
    }
  }

  setQuality(profile: QualityProfile): void {
    this.#wakesEnabled = profile.wakeAndFoam;
    this.#fxScale = profile.diveEffectsScale;
    for (const vis of this.#torpedoes.values()) {
      vis.surfaceWakeMesh.setEnabled(this.#wakesEnabled);
    }
  }

  applyLighting(lighting: LightingConfig): void {
    this.#lighting = lighting;
    this.#surfWakeMat.emissiveColor.copyFrom(lighting.foamColor);
    const foam = lighting.foamColor;
    setParticleFade(this.#boilSystem, foam.r, foam.g, foam.b, 0.36);
    this.#appliedUwLight = -1;
    this.#applyUnderwaterLighting(1);
  }

  /** Synchronizes active torpedoes, continuous tube emergence, underwater VFX and impacts. */
  update(
    prevTorpedoes: readonly TorpedoState[],
    currTorpedoes: readonly TorpedoState[],
    impacts: readonly ImpactEvent[],
    alpha: number,
    timeS: number,
    simDt: number,
    uboat: Uboat,
    fleet: NavalFleetRenderer,
    tubes?: readonly TorpedoTubeSnapshot[],
    onTorpedoLaunched?: (tube: TorpedoTubeIndex) => void,
    onSound?: NavalSoundSink,
    underwaterLight = 1,
  ): void {
    if (this.#disposed) return;

    this.#spawnTimeS = timeS;
    this.#applyUnderwaterLighting(clamp(underwaterLight, 0.15, 1));
    this.#jetQueue.clear();
    this.#bubbleQueue.clear();
    this.#microQueue.clear();
    this.#boilQueue.clear();
    this.#torpedoList.length = 0;
    this.#audioEmitterCount = 0;

    const step = simDt > 0 ? PARTICLE_STEP_S : 0;
    this.#jetSystem.updateSpeed = step;
    this.#bubbleSystem.updateSpeed = step;
    this.#microBubbleSystem.updateSpeed = step;
    this.#boilSystem.updateSpeed = step;

    const fx = this.#fxConfig;

    // 1. Index previous torpedo states for smooth sub-tick interpolation.
    this.#prevById.clear();
    for (let i = 0; i < prevTorpedoes.length; i++) {
      const t = prevTorpedoes[i];
      if (t) this.#prevById.set(t.id, t);
    }

    // 2. Spawn/update active torpedo meshes, continuous tube emergence and cavitation trails.
    this.#activeIds.clear();
    for (let i = 0; i < currTorpedoes.length; i++) {
      const curr = currTorpedoes[i];
      if (!curr) continue;
      this.#activeIds.add(curr.id);

      const tube: TubeKey = curr.tubeIndex ?? curr.tubeSide;
      const tubeNum: TorpedoTubeIndex =
        curr.tubeIndex ?? (curr.tubeSide === 'stern' ? 5 : curr.tubeSide === 'port' ? 2 : 1);
      let vis = this.#torpedoes.get(curr.id);
      if (!vis) {
        vis = this.#createTorpedoVisual(curr, tube);
        this.#torpedoes.set(curr.id, vis);
        uboat.getTorpedoMuzzleWorldPose(tube, this.#tmpMuzzlePos, this.#tmpMuzzleDir);
        this.#spawnLaunchPlume(tube, this.#tmpMuzzlePos, this.#tmpMuzzleDir, timeS);
        onTorpedoLaunched?.(tubeNum);
        if (!onTorpedoLaunched) {
          onSound?.(
            'torpedoLaunch',
            this.#tmpMuzzlePos.x,
            this.#tmpMuzzlePos.y,
            this.#tmpMuzzlePos.z,
            1,
          );
        }
      }

      const prev = this.#prevById.get(curr.id) ?? curr;
      const simX = prev.positionM.x + (curr.positionM.x - prev.positionM.x) * alpha;
      const simZ = prev.positionM.z + (curr.positionM.z - prev.positionM.z) * alpha;
      const depthM = prev.depthM + (curr.depthM - prev.depthM) * alpha;
      const simY = depthToWorldY(depthM);
      const ageS = prev.ageS + (curr.ageS - prev.ageS) * alpha;
      const headingDeg =
        prev.headingDeg + shortestHeadingDeltaDeg(prev.headingDeg, curr.headingDeg) * alpha;
      const simHeadingRad = headingDeg * DEG_TO_RAD;
      // Directly synchronize 3D model pitch with the simulation's hydrodynamic pitch angle.
      const prevPitchRad = prev.pitchRad ?? 0;
      const currPitchRad = curr.pitchRad ?? 0;
      const simPitchRad = prevPitchRad + (currPitchRad - prevPitchRad) * alpha;

      if (ageS < fx.emergenceDurationS) {
        uboat.getTorpedoMuzzleWorldPose(vis.tube, this.#tmpMuzzlePos, this.#tmpMuzzleDir);
      }

      const pose = computeTorpedoEmergencePose(
        ageS,
        tubeNum,
        simX,
        simY,
        simZ,
        simHeadingRad,
        simPitchRad,
        this.#tmpMuzzlePos.x,
        this.#tmpMuzzlePos.y,
        this.#tmpMuzzlePos.z,
        this.#tmpMuzzleDir.x,
        this.#tmpMuzzleDir.y,
        this.#tmpMuzzleDir.z,
        this.#emergenceParams,
        this.#tmpPose,
      );

      const sinH = Math.sin(pose.headingRad);
      const cosH = Math.cos(pose.headingRad);
      const sinP = Math.sin(pose.pitchRad);
      const cosP = Math.cos(pose.pitchRad);
      const fwdX = sinH * cosP;
      const fwdY = -sinP;
      const fwdZ = cosH * cosP;

      vis.root.position.set(pose.x, pose.y, pose.z);
      vis.root.rotation.set(pose.pitchRad, pose.headingRad, 0);
      vis.root.scaling.set(pose.radialScale, pose.radialScale, 1);

      // Counter-rotating brass propellers spool up smoothly after the starting lever trips at exit.
      const propOmega = torpedoPropellerAngularSpeedRadPerS(curr.speedMps, pose.spinFactor);
      vis.propAngle = (vis.propAngle + propOmega * simDt) % (Math.PI * 2);
      vis.propForeMesh.rotation.z = vis.propAngle;
      vis.propAftMesh.rotation.z = -vis.propAngle * 1.07;

      // Subtle high-RPM rotor motion-blur disc scales in smoothly as screws reach cruise RPM.
      const blurStrength = smoothstep(0.28, 0.92, pose.spinFactor);
      vis.propBlurMesh.setEnabled(blurStrength > 0.02);
      if (blurStrength > 0.02) {
        const s = 0.72 + 0.28 * blurStrength;
        vis.propBlurMesh.scaling.set(s, s, 1);
        vis.propBlurMesh.rotation.z = vis.propAngle * 0.5;
      }

      // Exact 3D tail world position & unit heading axis (fully synchronized with pitch & heading).
      vis.tailX = pose.x - fwdX * DEFAULT_TORPEDO_TAIL_HALF_LENGTH_M;
      vis.tailY = pose.y - fwdY * DEFAULT_TORPEDO_TAIL_HALF_LENGTH_M;
      vis.tailZ = pose.z - fwdZ * DEFAULT_TORPEDO_TAIL_HALF_LENGTH_M;
      vis.dirX = fwdX;
      vis.dirY = fwdY;
      vis.dirZ = fwdZ;

      // Register continuous torpedo-bound propulsion audio emitter on the moving tail.
      if (pose.spinFactor > 0.06) {
        const idx = this.#audioEmitterCount++;
        let em = this.#audioEmitters[idx];
        if (!em) {
          em = {
            id: curr.id,
            x: vis.tailX,
            y: vis.tailY,
            z: vis.tailZ,
            intensity: pose.spinFactor,
            speedMps: curr.speedMps,
            torpedoType: vis.torpedoType,
          };
          this.#audioEmitters[idx] = em;
        } else {
          em.id = curr.id;
          em.x = vis.tailX;
          em.y = vis.tailY;
          em.z = vis.tailZ;
          em.intensity = pose.spinFactor;
          em.speedMps = curr.speedMps;
          em.torpedoType = vis.torpedoType;
        }
      }

      this.#updateTorpedoTrails(
        vis,
        vis.tailX,
        vis.tailY,
        vis.tailZ,
        depthM,
        pose.headingRad,
        curr.speedMps,
        pose.wakeStrength,
        underwaterLight,
        timeS,
        simDt,
      );

      // Emit irregular cavitation bubbles, fine micro-fizz & subtle localized rear turbulence.
      const wakeProfile = TORPEDO_WAKE_PROFILES[vis.torpedoType];
      const visIndex = this.#torpedoList.length;
      this.#torpedoList.push(vis);
      if (simDt > 0 && pose.wakeStrength > 0.04 && this.#fxScale > 0) {
        const bubbleRate = fx.propBubbleRate * wakeProfile.propBubbleMultiplier;
        vis.cavitationCarry += bubbleRate * pose.wakeStrength * this.#fxScale * simDt;
        const n = Math.floor(vis.cavitationCarry);
        if (n > 0) {
          vis.cavitationCarry -= n;
          this.#bubbleQueue.push(K_PROP, visIndex, n);
        }
        vis.microCarry += bubbleRate * 0.85 * pose.wakeStrength * this.#fxScale * simDt;
        const nm = Math.floor(vis.microCarry);
        if (nm > 0) {
          vis.microCarry -= nm;
          this.#microQueue.push(K_PROP, visIndex, nm);
        }
        const turbRate = fx.propTurbulenceRate * wakeProfile.propBubbleMultiplier;
        vis.turbulenceCarry += turbRate * pose.wakeStrength * this.#fxScale * simDt;
        const nt = Math.floor(vis.turbulenceCarry);
        if (nt > 0) {
          vis.turbulenceCarry -= nt;
          this.#jetQueue.push(K_PROP, visIndex, nt);
        }
      }
    }

    // 3. Clean up expired or impacted torpedo entities immediately.
    for (const [id, vis] of this.#torpedoes) {
      if (!this.#activeIds.has(id)) {
        this.#disposeTorpedoVisual(vis);
        this.#torpedoes.delete(id);
      }
    }

    // 4. Hand unseen impact events to the fleet (explosion VFX, hull damage, sinking).
    for (let i = 0; i < impacts.length; i++) {
      const impact = impacts[i];
      if (!impact || impact.id <= this.#lastSeenImpactId) continue;
      this.#lastSeenImpactId = impact.id;
      fleet.notifyImpact(impact);
    }

    // 5. Advance pooled underwater turbulence plumes and emit localized moving-door bubbles.
    if (simDt > 0 && this.#fxScale > 0) {
      this.#updateLaunchPlumes(simDt, uboat);
      if (tubes) this.#emitDoorBubbles(simDt, uboat, tubes);
    }

    // 6. Flush per-frame manual particle budgets into the pooled Babylon systems.
    this.#jetSystem.manualEmitCount = this.#jetQueue.total;
    this.#bubbleSystem.manualEmitCount = this.#bubbleQueue.total;
    this.#microBubbleSystem.manualEmitCount = this.#microQueue.total;
    this.#boilSystem.manualEmitCount = this.#boilQueue.total;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const vis of this.#torpedoes.values()) this.#disposeTorpedoVisual(vis);
    this.#torpedoes.clear();
    this.#jetSystem.dispose(false);
    this.#bubbleSystem.dispose(false);
    this.#microBubbleSystem.dispose(false);
    this.#boilSystem.dispose(false);
    this.#propBlurTex.dispose();
    this.#bubbleTex.dispose();
    this.#turbulenceParticleTex.dispose();
    this.#bubbleClusterTex.dispose();
  }

  #applyUnderwaterLighting(depthLight: number): void {
    if (Math.abs(depthLight - this.#appliedUwLight) < 0.025) return;
    this.#appliedUwLight = depthLight;

    const lighting = this.#lighting;
    const presetScale =
      lighting.id === 'night'
        ? 0.38
        : lighting.id === 'sunset'
          ? 0.78
          : lighting.id === 'overcast'
            ? 0.82
            : 0.94;
    const uwScale = presetScale * (0.28 + 0.72 * depthLight);
    const water = lighting.underwaterFog;
    const sun = lighting.sunColor;

    // Tint underwater wake & aerated bubbles with ambient seawater + filtered overhead light.
    const trailR = clamp(0.54 * uwScale * sun.r + water.r * 0.65, 0.04, 0.92);
    const trailG = clamp(0.7 * uwScale * (0.5 + 0.5 * sun.g) + water.g * 0.72, 0.08, 0.95);
    const trailB = clamp(0.76 * uwScale + water.b * 0.75, 0.1, 0.98);
    this.#uwTrailMat.emissiveColor.set(trailR, trailG, trailB);

    this.#propBlurMat.emissiveColor.set(
      0.58 * uwScale + water.r * 0.35,
      0.46 * uwScale + water.g * 0.35,
      0.28 * uwScale + water.b * 0.35,
    );

    setParticleFade(
      this.#jetSystem,
      clamp(0.42 * uwScale + water.r * 0.62, 0.04, 0.85),
      clamp(0.58 * uwScale + water.g * 0.68, 0.07, 0.9),
      clamp(0.65 * uwScale + water.b * 0.72, 0.09, 0.94),
      0.24,
    );
    setParticleFade(
      this.#bubbleSystem,
      clamp(0.58 * uwScale * (0.5 + 0.5 * sun.r) + water.r * 0.48, 0.06, 0.92),
      clamp(0.74 * uwScale + water.g * 0.52, 0.1, 0.95),
      clamp(0.82 * uwScale + water.b * 0.55, 0.12, 0.98),
      0.62,
    );
    setParticleFade(
      this.#microBubbleSystem,
      clamp(0.52 * uwScale + water.r * 0.52, 0.05, 0.88),
      clamp(0.68 * uwScale + water.g * 0.58, 0.08, 0.92),
      clamp(0.78 * uwScale + water.b * 0.62, 0.1, 0.95),
      0.42,
    );
  }

  #createTorpedoVisual(state: TorpedoState, tube: TubeKey): TorpedoVisual {
    const torpedoType: TorpedoType =
      state.torpedoType ?? (tube === 5 || tube === 'stern' ? 'G7e' : 'G7a');
    const root = new TransformNode(`torpedo_${state.id}`, this.#scene);
    root.rotationQuaternion = null;

    const bodyMesh = new Mesh(`torpedo_${state.id}_body`, this.#scene);
    applyMeshData(bodyMesh, this.#geom.body);
    bodyMesh.material = this.#bodyMat;
    bodyMesh.parent = root;
    bodyMesh.isPickable = false;

    const noseMesh = new Mesh(`torpedo_${state.id}_nose`, this.#scene);
    applyMeshData(noseMesh, this.#geom.nose);
    noseMesh.material = this.#brassMat;
    noseMesh.parent = root;
    noseMesh.isPickable = false;

    const propForeMesh = new Mesh(`torpedo_${state.id}_prop`, this.#scene);
    applyMeshData(propForeMesh, this.#geom.prop);
    propForeMesh.material = this.#brassMat;
    propForeMesh.parent = root;
    propForeMesh.position.set(0, 0, -3.54);
    propForeMesh.isPickable = false;

    const propAftMesh = new Mesh(`torpedo_${state.id}_propAft`, this.#scene);
    applyMeshData(propAftMesh, this.#geom.prop);
    propAftMesh.material = this.#brassMat;
    propAftMesh.parent = root;
    propAftMesh.position.set(0, 0, -3.68);
    propAftMesh.scaling.set(0.92, 0.92, -0.92);
    propAftMesh.isPickable = false;

    const propBlurMesh = new Mesh(`torpedo_${state.id}_propBlur`, this.#scene);
    applyMeshData(propBlurMesh, this.#geom.propDisc);
    propBlurMesh.material = this.#propBlurMat;
    propBlurMesh.parent = root;
    propBlurMesh.position.set(0, 0, -3.61);
    propBlurMesh.isPickable = false;
    propBlurMesh.setEnabled(false);

    // Crossed twin-plane underwater trail (horizontal + vertical ribbons = 4 verts/node).
    const uwVerts = TRAIL_NODES * 4;
    const uwPositions = new Float32Array(uwVerts * 3);
    const uwUvs = new Float32Array(uwVerts * 2);
    const uwColors = new Float32Array(uwVerts * 4);
    const underwaterTrailMesh = createTrailMesh(
      `torpedo_${state.id}_uwTrail`,
      this.#scene,
      this.#uwTrailMat,
      uwPositions,
      uwUvs,
      uwColors,
      buildCrossedStripIndices(TRAIL_NODES),
    );
    underwaterTrailMesh.setEnabled(false);

    // Surface foam track above shallow torpedoes (2 verts/node).
    const surfVerts = TRAIL_NODES * 2;
    const surfPositions = new Float32Array(surfVerts * 3);
    const surfUvs = new Float32Array(surfVerts * 2);
    const surfColors = new Float32Array(surfVerts * 4);
    const surfaceWakeMesh = createTrailMesh(
      `torpedo_${state.id}_surfWake`,
      this.#scene,
      this.#surfWakeMat,
      surfPositions,
      surfUvs,
      surfColors,
      buildFlatStripIndices(TRAIL_NODES),
    );
    surfaceWakeMesh.setEnabled(false);

    const samples: TrailSample[] = Array.from({ length: TRAIL_NODES }, () => ({
      x: state.positionM.x,
      y: depthToWorldY(state.depthM),
      z: state.positionM.z,
      rightX: 1,
      rightZ: 0,
      distM: 0,
      ageS: 0,
    }));

    return {
      id: state.id,
      tube,
      torpedoType,
      root,
      bodyMesh,
      noseMesh,
      propForeMesh,
      propAftMesh,
      propBlurMesh,
      underwaterTrailMesh,
      surfaceWakeMesh,
      uwPositions,
      uwUvs,
      uwColors,
      surfPositions,
      surfUvs,
      surfColors,
      samples,
      headIndex: 0,
      lastX: state.positionM.x,
      lastY: depthToWorldY(state.depthM),
      lastZ: state.positionM.z,
      cumulativeDistM: 0,
      propAngle: 0,
      uvScroll: 0,
      cavitationCarry: 0,
      microCarry: 0,
      turbulenceCarry: 0,
      tailX: state.positionM.x,
      tailY: depthToWorldY(state.depthM),
      tailZ: state.positionM.z,
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      initialized: false,
    };
  }

  #disposeTorpedoVisual(vis: TorpedoVisual): void {
    vis.underwaterTrailMesh.dispose(false, false);
    vis.surfaceWakeMesh.dispose(false, false);
    vis.root.dispose(false, false);
  }

  #updateTorpedoTrails(
    vis: TorpedoVisual,
    tailX: number,
    tailY: number,
    tailZ: number,
    depthM: number,
    headingRad: number,
    speedMps: number,
    wakeStrength: number,
    underwaterLight: number,
    timeS: number,
    dt: number,
  ): void {
    if (wakeStrength <= 0.01) {
      vis.underwaterTrailMesh.setEnabled(false);
      vis.surfaceWakeMesh.setEnabled(false);
      return;
    }

    const profile = TORPEDO_WAKE_PROFILES[vis.torpedoType];
    const sinH = Math.sin(headingRad);
    const cosH = Math.cos(headingRad);
    const rightX = cosH;
    const rightZ = -sinH;

    if (!vis.initialized) {
      vis.initialized = true;
      vis.lastX = tailX;
      vis.lastY = tailY;
      vis.lastZ = tailZ;
      vis.cumulativeDistM = 0;
      for (let i = 0; i < TRAIL_NODES; i++) {
        const s = vis.samples[i];
        if (!s) continue;
        s.x = tailX;
        s.y = tailY;
        s.z = tailZ;
        s.rightX = rightX;
        s.rightZ = rightZ;
        s.distM = 0;
        s.ageS = i * 0.14;
      }
    }

    vis.uvScroll = (vis.uvScroll + dt * (0.45 + speedMps * 0.06)) % 1000;

    for (let i = 0; i < TRAIL_NODES; i++) {
      const s = vis.samples[i];
      if (!s) continue;
      s.ageS += dt;
      // Independent buoyant rise of the world-space wake samples (never crosses into air).
      s.y = Math.min(-0.14, s.y + dt * profile.uwRiseRateMps);
    }

    const moved = Math.hypot(tailX - vis.lastX, tailY - vis.lastY, tailZ - vis.lastZ);
    if (moved >= TRAIL_NODE_SPACING_M) {
      vis.cumulativeDistM += moved;
      vis.headIndex = (vis.headIndex + TRAIL_NODES - 1) % TRAIL_NODES;
      vis.lastX = tailX;
      vis.lastY = tailY;
      vis.lastZ = tailZ;
    }

    const head = vis.samples[vis.headIndex];
    const headDistM =
      vis.cumulativeDistM + Math.hypot(tailX - vis.lastX, tailY - vis.lastY, tailZ - vis.lastZ);
    if (head) {
      head.x = tailX;
      head.y = tailY;
      head.z = tailZ;
      head.rightX = rightX;
      head.rightZ = rightZ;
      head.distM = headDistM;
      head.ageS = 0;
    }

    const uwPos = vis.uwPositions;
    const uwUvs = vis.uwUvs;
    const uwCols = vis.uwColors;
    const surfPos = vis.surfPositions;
    const surfUvs = vis.surfUvs;
    const surfCols = vis.surfColors;
    const surfStrength = clamp(1 - depthM / SURFACE_TRACK_MAX_DEPTH_M, 0, 1);
    const persist = Math.max(0.25, profile.trailPersistence);
    const maxSampleAgeS = 5.6 * persist;

    for (let i = 0; i < TRAIL_NODES; i++) {
      const s = vis.samples[(vis.headIndex + i) % TRAIL_NODES];
      if (!s) continue;
      const t = i / (TRAIL_NODES - 1);
      const tScaled = clamp(t / persist, 0, 1);
      const halfW =
        profile.uwStartHalfWidthM + (profile.uwEndHalfWidthM - profile.uwStartHalfWidthM) * tScaled;
      const ageFade = clamp(1 - s.ageS / maxSampleAgeS, 0, 1);
      const spatialFade =
        Math.sin(Math.min(1, t * 10) * (Math.PI / 2)) * Math.pow(1 - tScaled, 1.45);
      const fade = spatialFade * (0.25 + 0.75 * ageFade * ageFade);
      const sampleDepthM = Math.max(0, -s.y);
      const depthShade = clamp(
        underwaterLight * Math.exp(-Math.max(0, sampleDepthM - 1.2) * 0.036),
        0.18,
        1,
      );
      const uwAlpha = clamp(fade * profile.uwOpacity * wakeStrength, 0, 1);
      // World-distance anchored V coordinate eliminates periodic ribbon UV popping.
      const vCoord = s.distM * 0.15 - vis.uvScroll;

      const baseV = i * 4;
      for (let k = 0; k < 4; k++) {
        const v = baseV + k;
        const po = v * 3;
        const side = k % 2 === 0 ? -1 : 1;
        if (k < 2) {
          uwPos[po] = s.x + s.rightX * side * halfW;
          uwPos[po + 1] = Math.min(-0.08, s.y);
          uwPos[po + 2] = s.z + s.rightZ * side * halfW;
        } else {
          uwPos[po] = s.x;
          uwPos[po + 1] = Math.min(-0.08, s.y + side * halfW * 0.65);
          uwPos[po + 2] = s.z;
        }
        const uo = v * 2;
        uwUvs[uo] = k % 2;
        uwUvs[uo + 1] = vCoord;
        const co = v * 4;
        uwCols[co] = depthShade;
        uwCols[co + 1] = depthShade;
        uwCols[co + 2] = depthShade;
        uwCols[co + 3] = uwAlpha;
      }

      if (this.#wakesEnabled && surfStrength > 0.02 && profile.surfOpacity > 0.02) {
        const surfHalfW =
          profile.surfStartHalfWidthM +
          (profile.surfEndHalfWidthM - profile.surfStartHalfWidthM) * tScaled;
        const surfAlpha = clamp(fade * surfStrength * profile.surfOpacity * wakeStrength, 0, 1);
        const surfVCoord = s.distM * 0.11 - vis.uvScroll * 0.55;
        for (let side = 0; side < 2; side++) {
          const sign = side === 0 ? -1 : 1;
          const wx = s.x + s.rightX * sign * surfHalfW;
          const wz = s.z + s.rightZ * sign * surfHalfW;
          const wy = sampleWaveHeight(wx, wz, timeS, this.#waves) + 0.08;
          const v = i * 2 + side;
          const po = v * 3;
          surfPos[po] = wx;
          surfPos[po + 1] = wy;
          surfPos[po + 2] = wz;
          const uo = v * 2;
          surfUvs[uo] = side;
          surfUvs[uo + 1] = surfVCoord;
          const co = v * 4;
          surfCols[co] = 1;
          surfCols[co + 1] = 1;
          surfCols[co + 2] = 1;
          surfCols[co + 3] = surfAlpha;
        }
      }
    }

    vis.underwaterTrailMesh.setEnabled(true);
    vis.underwaterTrailMesh.updateVerticesData(VertexBuffer.PositionKind, uwPos);
    vis.underwaterTrailMesh.updateVerticesData(VertexBuffer.UVKind, uwUvs);
    vis.underwaterTrailMesh.updateVerticesData(VertexBuffer.ColorKind, uwCols);

    const showSurf = this.#wakesEnabled && surfStrength > 0.02 && profile.surfOpacity > 0.02;
    vis.surfaceWakeMesh.setEnabled(showSurf);
    if (showSurf) {
      vis.surfaceWakeMesh.updateVerticesData(VertexBuffer.PositionKind, surfPos);
      vis.surfaceWakeMesh.updateVerticesData(VertexBuffer.UVKind, surfUvs);
      vis.surfaceWakeMesh.updateVerticesData(VertexBuffer.ColorKind, surfCols);
    }
  }

  #spawnLaunchPlume(tube: TubeKey, origin: Vector3, dir: Vector3, timeS: number): void {
    let slotIdx = 0;
    for (let i = 0; i < this.#plumes.length; i++) {
      const p = this.#plumes[i]!;
      if (!p.active) {
        slotIdx = i;
        break;
      }
      if (p.ageS > this.#plumes[slotIdx]!.ageS) slotIdx = i;
    }
    const slot = this.#plumes[slotIdx]!;

    const surfaceY = sampleWaveHeight(origin.x, origin.z, timeS, this.#waves);
    const depthM = Math.max(0.3, surfaceY - origin.y);
    slot.active = true;
    slot.tube = tube;
    slot.ageS = 0;
    slot.x = origin.x;
    slot.y = origin.y;
    slot.z = origin.z;
    slot.dirX = dir.x;
    slot.dirY = dir.y;
    slot.dirZ = dir.z;
    slot.breachDelayS = clamp(depthM / 2.15, 0.22, 2.5);
    slot.jetCarry = 0;
    slot.bubbleCarry = 0;
    slot.microCarry = 0;
    slot.boilCarry = 0;
    slot.tailSurgeFired = false;

    if (this.#fxScale <= 0) return;

    // Restrained underwater pneumatic launch turbulence + irregular bubble cluster + fine fizz.
    this.#jetQueue.push(
      K_PLUME,
      slotIdx,
      Math.max(4, Math.round(this.#fxConfig.launchTurbulenceBurst * this.#fxScale)),
    );
    this.#bubbleQueue.push(
      K_PLUME,
      slotIdx,
      Math.max(10, Math.round(this.#fxConfig.launchBubbleBurst * this.#fxScale)),
    );
    this.#microQueue.push(
      K_PLUME,
      slotIdx,
      Math.max(12, Math.round(this.#fxConfig.launchMicroBubbleBurst * this.#fxScale)),
    );
  }

  #updateLaunchPlumes(dt: number, uboat: Uboat): void {
    const fx = this.#fxConfig;
    for (let i = 0; i < this.#plumes.length; i++) {
      const p = this.#plumes[i];
      if (!p || !p.active) continue;
      p.ageS += dt;
      if (p.ageS >= fx.plumeDurationS) {
        p.active = false;
        continue;
      }

      // Track the moving submarine muzzle while residual compressed air vents out of the tube.
      if (p.ageS < 1.05) {
        uboat.getTorpedoMuzzleWorldPose(p.tube, this.#tmpMuzzlePos, this.#tmpMuzzleDir);
        p.x = this.#tmpMuzzlePos.x;
        p.y = this.#tmpMuzzlePos.y;
        p.z = this.#tmpMuzzlePos.z;
        p.dirX = this.#tmpMuzzleDir.x;
        p.dirY = this.#tmpMuzzleDir.y;
        p.dirZ = this.#tmpMuzzleDir.z;
      }

      // Secondary muted air-pocket surge right as the torpedo's tail clears the muzzle.
      if (!p.tailSurgeFired && p.ageS >= fx.wakeIgniteAgeS) {
        p.tailSurgeFired = true;
        this.#jetQueue.push(
          K_PLUME,
          i,
          Math.max(3, Math.round(fx.launchTurbulenceBurst * 0.65 * this.#fxScale)),
        );
        this.#bubbleQueue.push(
          K_PLUME,
          i,
          Math.max(8, Math.round(fx.launchBubbleBurst * 0.7 * this.#fxScale)),
        );
        this.#microQueue.push(
          K_PLUME,
          i,
          Math.max(10, Math.round(fx.launchMicroBubbleBurst * 0.75 * this.#fxScale)),
        );
      }

      // Short-lived localized underwater water-turbulence churn (0..0.48 s).
      if (p.ageS < 0.48) {
        const decay = 1 - p.ageS / 0.48;
        p.jetCarry += 38 * decay * this.#fxScale * dt;
        const n = Math.floor(p.jetCarry);
        if (n > 0) {
          p.jetCarry -= n;
          this.#jetQueue.push(K_PLUME, i, n);
        }
      }

      // Trailing irregular bubble clusters escaping from the flooded tube recess (0..1.95 s).
      if (p.ageS < 1.95) {
        const decay = Math.pow(1 - p.ageS / 1.95, 1.55);
        p.bubbleCarry += 52 * decay * this.#fxScale * dt;
        const n = Math.floor(p.bubbleCarry);
        if (n > 0) {
          p.bubbleCarry -= n;
          this.#bubbleQueue.push(K_PLUME, i, n);
        }
      }

      // Lingering suspended micro-bubble fizz drifting upward (0..2.35 s).
      if (p.ageS < 2.35) {
        const decay = Math.pow(1 - p.ageS / 2.35, 1.4);
        p.microCarry += 64 * decay * this.#fxScale * dt;
        const nm = Math.floor(p.microCarry);
        if (nm > 0) {
          p.microCarry -= nm;
          this.#microQueue.push(K_PLUME, i, nm);
        }
      }

      // Subtle surface boil when a shallow launch's rising air slug reaches the waves.
      if (this.#wakesEnabled && p.ageS >= p.breachDelayS && p.ageS < p.breachDelayS + 1.4) {
        const bt = (p.ageS - p.breachDelayS) / 1.4;
        const boilEnv = Math.sin(Math.min(1, bt * 3.5) * (Math.PI / 2)) * (1 - bt);
        p.boilCarry += 20 * boilEnv * this.#fxScale * dt;
        const n = Math.floor(p.boilCarry);
        if (n > 0) {
          p.boilCarry -= n;
          this.#boilQueue.push(K_PLUME, i, n);
        }
      }
    }
  }

  #emitDoorBubbles(dt: number, uboat: Uboat, tubes: readonly TorpedoTubeSnapshot[]): void {
    const rate = this.#fxConfig.doorBubbleRatePerTube * this.#fxScale;
    for (let k = 0; k < 5; k++) {
      const tubeState = tubes[k];
      if (!tubeState || !tubeState.moving) {
        this.#doorBubbleCarry[k] = 0;
        continue;
      }
      const next = (this.#doorBubbleCarry[k] ?? 0) + rate * dt;
      const n = Math.floor(next);
      this.#doorBubbleCarry[k] = next - n;
      if (n <= 0) continue;

      const tube = (k + 1) as 1 | 2 | 3 | 4 | 5;
      uboat.getTorpedoMuzzleWorldPose(tube, this.#tmpMuzzlePos, this.#tmpMuzzleDir);
      const o = k * 3;
      this.#doorMuzzlePos[o] = this.#tmpMuzzlePos.x;
      this.#doorMuzzlePos[o + 1] = this.#tmpMuzzlePos.y;
      this.#doorMuzzlePos[o + 2] = this.#tmpMuzzlePos.z;
      this.#doorMuzzleDir[o] = this.#tmpMuzzleDir.x;
      this.#doorMuzzleDir[o + 1] = this.#tmpMuzzleDir.y;
      this.#doorMuzzleDir[o + 2] = this.#tmpMuzzleDir.z;
      this.#bubbleQueue.push(K_DOOR, k, n);
      this.#microQueue.push(K_DOOR, k, Math.max(1, Math.round(n * 0.7)));
    }
  }

  // --- synchronous particle spawn functions (allocation-free, native Babylon pool) ---------

  readonly #spawnJetParticle = (_world: Matrix, out: Vector3, particle: Particle): void => {
    const kind = this.#jetQueue.next();
    if (kind === K_PROP) {
      const v = this.#torpedoList[this.#jetQueue.index];
      if (!v) {
        particle.lifeTime = 0;
        particle.size = 0;
        return;
      }
      // Subtle localized posterior screw-wash turbulence (small, wispy, never missile-like smoke).
      out.set(
        v.tailX + (Math.random() - 0.5) * 0.22,
        v.tailY + (Math.random() - 0.5) * 0.22,
        v.tailZ + (Math.random() - 0.5) * 0.22,
      );
      const surfaceY = sampleWaveHeight(out.x, out.z, this.#spawnTimeS, this.#waves);
      const depth = surfaceY - out.y;
      if (depth < 0.14) {
        particle.lifeTime = 0;
        particle.size = 0;
        return;
      }
      const washSpeed = 0.85 + Math.random() * 1.15;
      const rise = 0.16 + Math.random() * 0.28;
      particle.direction.set(
        -v.dirX * washSpeed + (Math.random() - 0.5) * 0.55,
        -v.dirY * washSpeed + rise + (Math.random() - 0.5) * 0.35,
        -v.dirZ * washSpeed + (Math.random() - 0.5) * 0.55,
      );
      particle.angle = Math.random() * Math.PI * 2;
      particle.size *= 0.44 + Math.random() * 0.3;
      particle.lifeTime = Math.min(
        particle.lifeTime * (0.42 + Math.random() * 0.26),
        maxSubmergedLifeS(depth, Math.max(0.15, rise), 0.85),
      );
      return;
    }
    const p = kind === K_PLUME ? this.#plumes[this.#jetQueue.index] : undefined;
    if (!p) {
      particle.lifeTime = 0;
      particle.size = 0;
      return;
    }
    const spread = 0.26;
    const rx = (Math.random() - 0.5) * 2;
    const ry = (Math.random() - 0.5) * 2;
    const rz = (Math.random() - 0.5) * 2;
    const along = Math.random() * 0.52;
    out.set(
      p.x + p.dirX * along + rx * spread,
      p.y + p.dirY * along + ry * spread,
      p.z + p.dirZ * along + rz * spread,
    );
    const surfaceY = sampleWaveHeight(out.x, out.z, this.#spawnTimeS, this.#waves);
    const depth = surfaceY - out.y;
    if (depth < 0.1) {
      particle.lifeTime = 0;
      particle.size = 0;
      return;
    }
    const jetSpeed = 3.2 + Math.random() * 4.4;
    const lat = 1.55;
    const vy = p.dirY * jetSpeed + 0.35 + ry * lat * 0.55;
    particle.direction.set(p.dirX * jetSpeed + rx * lat, vy, p.dirZ * jetSpeed + rz * lat);
    particle.angle = Math.random() * Math.PI * 2;
    particle.size *= 0.75 + Math.random() * 0.6;
    particle.lifeTime = Math.min(
      particle.lifeTime,
      maxSubmergedLifeS(depth, Math.max(0.2, vy), 0.85),
    );
  };

  readonly #spawnBubbleParticle = (_world: Matrix, out: Vector3, particle: Particle): void => {
    const kind = this.#bubbleQueue.next();
    particle.angle = Math.random() * Math.PI * 2;

    if (kind === K_DOOR) {
      const o = this.#bubbleQueue.index * 3;
      const rx = (Math.random() - 0.5) * 0.78;
      const ry = (Math.random() - 0.5) * 0.56;
      const rz = (Math.random() - 0.5) * 0.78;
      out.set(
        (this.#doorMuzzlePos[o] ?? 0) + rx,
        (this.#doorMuzzlePos[o + 1] ?? 0) + ry,
        (this.#doorMuzzlePos[o + 2] ?? 0) + rz,
      );
      const surfaceY = sampleWaveHeight(out.x, out.z, this.#spawnTimeS, this.#waves);
      const depth = surfaceY - out.y;
      const rise = 0.55 + Math.random() * 0.85;
      particle.lifeTime =
        depth > 0.1 ? Math.min(particle.lifeTime, maxSubmergedLifeS(depth, rise, 1.35)) : 0;
      particle.size *= 0.55 + Math.pow(Math.random(), 1.6) * 0.85;
      const dx = this.#doorMuzzleDir[o] ?? 0;
      const dz = this.#doorMuzzleDir[o + 2] ?? 0;
      particle.direction.set(
        dx * (0.35 + Math.random() * 0.85) + (Math.random() - 0.5) * 0.75,
        rise,
        dz * (0.35 + Math.random() * 0.85) + (Math.random() - 0.5) * 0.75,
      );
      return;
    }

    if (kind === K_PROP) {
      const v = this.#torpedoList[this.#bubbleQueue.index];
      if (!v) {
        particle.lifeTime = 0;
        particle.size = 0;
        return;
      }
      out.set(
        v.tailX + (Math.random() - 0.5) * 0.3,
        v.tailY + (Math.random() - 0.5) * 0.3,
        v.tailZ + (Math.random() - 0.5) * 0.3,
      );
      const surfaceY = sampleWaveHeight(out.x, out.z, this.#spawnTimeS, this.#waves);
      const depth = surfaceY - out.y;
      const rise = 0.4 + Math.random() * 0.65;
      particle.lifeTime =
        depth > 0.1 ? Math.min(particle.lifeTime, maxSubmergedLifeS(depth, rise, 1.35)) : 0;
      particle.size *= 0.42 + Math.pow(Math.random(), 1.7) * 0.65;
      const slip = 1.1 + Math.random() * 1.4;
      particle.direction.set(
        -v.dirX * slip + (Math.random() - 0.5) * 0.85,
        -v.dirY * slip + rise + (Math.random() - 0.5) * 0.35,
        -v.dirZ * slip + (Math.random() - 0.5) * 0.85,
      );
      return;
    }

    const p = kind === K_PLUME ? this.#plumes[this.#bubbleQueue.index] : undefined;
    if (!p) {
      particle.lifeTime = 0;
      particle.size = 0;
      return;
    }
    const early = p.ageS < 0.5;
    // Irregular cluster offset: tight swirling rings + stray outer pockets (never a uniform sphere).
    const theta = Math.random() * Math.PI * 2;
    const radial = 0.08 + Math.pow(Math.random(), 0.7) * 0.34;
    const rx = Math.cos(theta) * radial;
    const ry = Math.sin(theta) * radial;
    const rz = (Math.random() - 0.5) * 0.42;
    const along = early ? Math.random() * 1.25 : Math.random() * 0.52;
    out.set(p.x + p.dirX * along + rx, p.y + p.dirY * along + ry, p.z + p.dirZ * along + rz);
    const surfaceY = sampleWaveHeight(out.x, out.z, this.#spawnTimeS, this.#waves);
    const depth = surfaceY - out.y;
    const rise = 0.65 + Math.random() * 1.1;
    // Natural power-law bubble size variation: many small clusters, occasional larger air pockets.
    const sizeWeight = Math.pow(Math.random(), 1.65);
    particle.size *= 0.5 + sizeWeight * 1.25;
    particle.lifeTime =
      depth > 0.1
        ? Math.min(
            particle.lifeTime * (0.65 + 0.7 * (1 - sizeWeight * 0.5)),
            maxSubmergedLifeS(depth, rise, 1.35),
          )
        : 0;
    const speed = early ? 4.8 + Math.random() * 8.2 : 0.45 + Math.random() * 1.65;
    const spread = early ? 2.6 : 1.05;
    particle.direction.set(
      p.dirX * speed + (Math.random() - 0.5) * 2 * spread,
      p.dirY * speed + rise + (Math.random() - 0.5) * 1.1,
      p.dirZ * speed + (Math.random() - 0.5) * 2 * spread,
    );
  };

  readonly #spawnMicroBubbleParticle = (_world: Matrix, out: Vector3, particle: Particle): void => {
    const kind = this.#microQueue.next();
    particle.angle = Math.random() * Math.PI * 2;

    if (kind === K_DOOR) {
      const o = this.#microQueue.index * 3;
      out.set(
        (this.#doorMuzzlePos[o] ?? 0) + (Math.random() - 0.5) * 0.9,
        (this.#doorMuzzlePos[o + 1] ?? 0) + (Math.random() - 0.5) * 0.65,
        (this.#doorMuzzlePos[o + 2] ?? 0) + (Math.random() - 0.5) * 0.9,
      );
      const surfaceY = sampleWaveHeight(out.x, out.z, this.#spawnTimeS, this.#waves);
      const depth = surfaceY - out.y;
      const rise = 0.22 + Math.random() * 0.45;
      particle.lifeTime =
        depth > 0.1 ? Math.min(particle.lifeTime, maxSubmergedLifeS(depth, rise, 0.48)) : 0;
      particle.direction.set((Math.random() - 0.5) * 0.65, rise, (Math.random() - 0.5) * 0.65);
      return;
    }

    if (kind === K_PROP) {
      const v = this.#torpedoList[this.#microQueue.index];
      if (!v) {
        particle.lifeTime = 0;
        particle.size = 0;
        return;
      }
      out.set(
        v.tailX + (Math.random() - 0.5) * 0.36,
        v.tailY + (Math.random() - 0.5) * 0.36,
        v.tailZ + (Math.random() - 0.5) * 0.36,
      );
      const surfaceY = sampleWaveHeight(out.x, out.z, this.#spawnTimeS, this.#waves);
      const depth = surfaceY - out.y;
      const rise = 0.18 + Math.random() * 0.35;
      particle.lifeTime =
        depth > 0.1 ? Math.min(particle.lifeTime, maxSubmergedLifeS(depth, rise, 0.48)) : 0;
      const slip = 0.7 + Math.random() * 1.0;
      particle.direction.set(
        -v.dirX * slip + (Math.random() - 0.5) * 0.75,
        -v.dirY * slip + rise + (Math.random() - 0.5) * 0.3,
        -v.dirZ * slip + (Math.random() - 0.5) * 0.75,
      );
      return;
    }

    const p = kind === K_PLUME ? this.#plumes[this.#microQueue.index] : undefined;
    if (!p) {
      particle.lifeTime = 0;
      particle.size = 0;
      return;
    }
    const along = Math.random() * 1.5;
    out.set(
      p.x + p.dirX * along + (Math.random() - 0.5) * 0.75,
      p.y + p.dirY * along + (Math.random() - 0.5) * 0.62,
      p.z + p.dirZ * along + (Math.random() - 0.5) * 0.75,
    );
    const surfaceY = sampleWaveHeight(out.x, out.z, this.#spawnTimeS, this.#waves);
    const depth = surfaceY - out.y;
    const rise = 0.28 + Math.random() * 0.55;
    particle.lifeTime =
      depth > 0.1 ? Math.min(particle.lifeTime, maxSubmergedLifeS(depth, rise, 0.48)) : 0;
    const speed = 1.4 + Math.random() * 3.8;
    particle.direction.set(
      p.dirX * speed + (Math.random() - 0.5) * 2.2,
      p.dirY * speed + rise + (Math.random() - 0.5) * 0.8,
      p.dirZ * speed + (Math.random() - 0.5) * 2.2,
    );
  };

  readonly #spawnBoilParticle = (_world: Matrix, out: Vector3, particle: Particle): void => {
    const kind = this.#boilQueue.next();
    const p = kind === K_PLUME ? this.#plumes[this.#boilQueue.index] : undefined;
    if (!p) {
      particle.lifeTime = 0;
      particle.size = 0;
      return;
    }
    const angle = Math.random() * Math.PI * 2;
    const r = Math.random() * 1.4;
    const cx = p.x + p.dirX * 2.3 + Math.cos(angle) * r;
    const cz = p.z + p.dirZ * 2.3 + Math.sin(angle) * r;
    const wy = sampleWaveHeight(cx, cz, this.#spawnTimeS, this.#waves) + 0.08;
    out.set(cx, wy, cz);
    particle.angle = Math.random() * Math.PI * 2;
    const outSpeed = 0.6 + Math.random() * 1.45;
    particle.direction.set(
      Math.cos(angle) * outSpeed,
      0.1 + Math.random() * 0.22,
      Math.sin(angle) * outSpeed,
    );
  };
}

/**
 * Conservative upper bound on submerged particle lifetime so buoyant bubbles dissolve right at
 * the wave surface instead of floating into the air above it (solves v0*t + 0.35*g*t^2 = depth).
 */
function maxSubmergedLifeS(depthM: number, riseMps: number, gravityY: number): number {
  const d = Math.max(0, depthM - 0.06);
  const v = Math.max(0.15, riseMps);
  const a = Math.max(0.05, gravityY * 0.42);
  return Math.max(0.12, (-v + Math.sqrt(v * v + 2 * a * d)) / a);
}

function createParticlePool(
  scene: Scene,
  name: string,
  capacity: number,
  texture: RawTexture,
  grid: number,
): ParticleSystem {
  const system = new ParticleSystem(name, capacity, scene);
  system.emitter = Vector3.Zero();
  system.particleTexture = texture;
  system.isAnimationSheetEnabled = grid > 1;
  if (grid > 1) {
    system.spriteCellWidth = texture.getSize().width / grid;
    system.spriteCellHeight = texture.getSize().height / grid;
    system.startSpriteCellID = 0;
    system.endSpriteCellID = grid * grid - 1;
    system.spriteRandomStartCell = true;
    system.spriteCellChangeSpeed = 0;
  }
  system.blendMode = ParticleSystem.BLENDMODE_STANDARD;
  system.billboardMode = ParticleSystem.BILLBOARDMODE_ALL;
  system.emitRate = 0;
  system.manualEmitCount = 0;
  system.minEmitPower = 1;
  system.maxEmitPower = 1;
  system.updateSpeed = PARTICLE_STEP_S;
  system.disposeOnStop = false;
  system.start();
  return system;
}

function setParticleFade(
  system: ParticleSystem,
  r: number,
  g: number,
  b: number,
  alpha: number,
): void {
  const gradients = system.getColorGradients();
  if (gradients) {
    for (let i = gradients.length - 1; i >= 0; i--) {
      const gr = gradients[i];
      if (gr) system.removeColorGradient(gr.gradient);
    }
  }
  system.addColorGradient(0, new Color4(r, g, b, 0));
  system.addColorGradient(0.1, new Color4(r, g, b, alpha));
  system.addColorGradient(0.68, new Color4(r, g, b, alpha * 0.62));
  system.addColorGradient(1, new Color4(r, g, b, 0));
}

function atlasToTexture(name: string, atlas: TextureData, scene: Scene): RawTexture {
  const tex = RawTexture.CreateRGBATexture(
    atlas.data,
    atlas.width,
    atlas.height,
    scene,
    true,
    false,
    Texture.TRILINEAR_SAMPLINGMODE,
  );
  tex.name = name;
  tex.hasAlpha = true;
  tex.wrapU = Texture.CLAMP_ADDRESSMODE;
  tex.wrapV = Texture.CLAMP_ADDRESSMODE;
  return tex;
}

/**
 * 4x4 procedural RGBA8 atlas (16 distinct organic cells) of irregular underwater bubble clusters,
 * micro-bubble wisps and refracting single air pockets. Strictly zero alpha near cell borders
 * to eliminate any visible square particle silhouettes or atlas bleed.
 */
function createUnderwaterBubbleClusterAtlas(cellSize: number, seed: number): TextureData {
  const grid = 4;
  const size = cellSize * grid;
  const data = new Uint8Array(size * size * 4);
  const rng = createRng(seed);

  for (let cell = 0; cell < grid * grid; cell++) {
    const ox = (cell % grid) * cellSize;
    const oy = Math.floor(cell / grid) * cellSize;
    const noise = generateTileableHeightField(cellSize, seed + cell * 131, 3, 5);

    // Vary cluster archetypes across the 16 cells: single crisp bubbles, tight trios, irregular
    // 5-9 bubble clusters and faint aerated micro-bubble wisps.
    const count = cell < 3 ? 1 : cell < 7 ? 3 + (cell % 3) : 6 + (cell % 5);
    const bubbles: Array<{ x: number; y: number; r: number; soft: number }> = [];
    for (let i = 0; i < count; i++) {
      if (count === 1) {
        bubbles.push({
          x: (rng() - 0.5) * 0.14,
          y: (rng() - 0.5) * 0.14,
          r: 0.54 + rng() * 0.16,
          soft: 0.025,
        });
      } else {
        const angle = rng() * Math.PI * 2;
        const dist = Math.pow(rng(), 0.75) * 0.56;
        const r = i === 0 ? 0.24 + rng() * 0.14 : 0.09 + Math.pow(rng(), 1.4) * 0.18;
        bubbles.push({
          x: Math.cos(angle) * dist * (0.85 - r * 0.5),
          y: Math.sin(angle) * dist * (0.85 - r * 0.5),
          r,
          soft: 0.03 + rng() * 0.02,
        });
      }
    }

    for (let y = 0; y < cellSize; y++) {
      for (let x = 0; x < cellSize; x++) {
        const u = ((x + 0.5) / cellSize) * 2 - 1;
        const v = ((y + 0.5) / cellSize) * 2 - 1;
        const radialMask = clamp((0.88 - Math.hypot(u, v)) / 0.16, 0, 1);
        const n = noise[y * cellSize + x] ?? 0.5;
        let alpha = 0;
        let lum = 0.85;

        if (radialMask > 0) {
          for (let b = 0; b < bubbles.length; b++) {
            const bub = bubbles[b]!;
            const dx = u - bub.x;
            const dy = v - bub.y;
            const d = Math.hypot(dx, dy) / bub.r;
            if (d >= 1.15) continue;
            // Smooth refractive bubble rim + soft watery interior + upper-left specular crescent.
            const rim = Math.exp(-((d - 0.82) ** 2) / bub.soft);
            const core = d < 1 ? (1 - d * d) * 0.18 : 0;
            const gx = dx / bub.r + 0.32;
            const gy = dy / bub.r + 0.34;
            const glint = Math.exp(-(gx * gx + gy * gy) / 0.045);
            const a = clamp(rim * 0.78 + glint * 0.65 + core, 0, 1);
            if (a > alpha) {
              alpha = a;
              lum = clamp(0.76 + glint * 0.24 + rim * 0.12 - dy * 0.15, 0.55, 1);
            }
          }
          // Subtle connecting aerated fizz mist inside multi-bubble clusters.
          if (count >= 5) {
            const mistR = Math.hypot(u, v);
            const mist = clamp((0.68 - mistR) / 0.45, 0, 1);
            const fizz = mist * mist * n * 0.22;
            alpha = Math.max(alpha, fizz);
          }
          alpha *= radialMask;
        }

        const o = ((oy + y) * size + ox + x) * 4;
        const l = Math.round(clamp(lum, 0, 1) * 255);
        data[o] = l;
        data[o + 1] = l;
        data[o + 2] = l;
        data[o + 3] = Math.round(clamp(alpha, 0, 1) * 255);
      }
    }
  }
  return { data, width: size, height: size };
}

/**
 * 2x2 procedural RGBA8 atlas of wispy, feathery underwater turbulence aeration veils
 * (organic watery eddies rather than cauliflower smoke clouds; strictly transparent borders).
 */
function createTurbulenceVeilAtlas(cellSize: number, seed: number): TextureData {
  const grid = 2;
  const size = cellSize * grid;
  const data = new Uint8Array(size * size * 4);
  for (let cell = 0; cell < 4; cell++) {
    const ox = (cell % 2) * cellSize;
    const oy = Math.floor(cell / 2) * cellSize;
    const coarse = generateTileableHeightField(cellSize, seed + cell * 89, 3, 4);
    const fine = generateTileableHeightField(cellSize, seed + cell * 211 + 17, 4, 9);
    const stretchX = 1 + (cell % 2 === 0 ? 0.16 : -0.1);
    const stretchY = 1 + (cell < 2 ? -0.08 : 0.14);
    for (let y = 0; y < cellSize; y++) {
      for (let x = 0; x < cellSize; x++) {
        const u = ((x + 0.5) / cellSize) * 2 - 1;
        const v = ((y + 0.5) / cellSize) * 2 - 1;
        const c = coarse[y * cellSize + x] ?? 0.5;
        const f = fine[y * cellSize + x] ?? 0.5;
        const r = Math.hypot(u * stretchX, v * stretchY) + (c - 0.5) * 0.36;
        const radial = clamp((0.84 - r) / 0.62, 0, 1);
        const wisp = clamp((f * 0.65 + c * 0.35 - 0.22) / 0.68, 0, 1);
        const borderMask = clamp((0.92 - Math.hypot(u, v)) / 0.18, 0, 1);
        const alpha = radial * radial * (0.28 + 0.72 * wisp) * borderMask;
        const lum = clamp(0.76 + 0.24 * f - 0.16 * clamp(v * 0.5 + 0.3, 0, 1), 0.55, 1);
        const o = ((oy + y) * size + ox + x) * 4;
        const l = Math.round(lum * 255);
        data[o] = l;
        data[o + 1] = l;
        data[o + 2] = l;
        data[o + 3] = Math.round(clamp(alpha, 0, 1) * 255);
      }
    }
  }
  return { data, width: size, height: size };
}

/** Procedural radial motion-blur texture for high-RPM spinning bronze torpedo propellers. */
function createPropBlurTexture(scene: Scene): RawTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = ((x + 0.5) / size) * 2 - 1;
      const v = ((y + 0.5) / size) * 2 - 1;
      const r = Math.hypot(u, v);
      const angle = Math.atan2(v, u);
      const ring = smoothstep(0.2, 0.38, r) * (1 - smoothstep(0.76, 0.96, r));
      const sweep = 0.62 + 0.38 * Math.sin(angle * 4) * Math.sin(angle * 4);
      const alpha = clamp(ring * sweep * 0.75, 0, 1);
      const o = (y * size + x) * 4;
      data[o] = 255;
      data[o + 1] = 236;
      data[o + 2] = 198;
      data[o + 3] = Math.round(alpha * 255);
    }
  }
  const tex = RawTexture.CreateRGBATexture(
    data,
    size,
    size,
    scene,
    true,
    false,
    Texture.TRILINEAR_SAMPLINGMODE,
  );
  tex.name = 'torpedoPropBlurTex';
  tex.hasAlpha = true;
  tex.wrapU = Texture.CLAMP_ADDRESSMODE;
  tex.wrapV = Texture.CLAMP_ADDRESSMODE;
  return tex;
}

function applyMeshData(mesh: Mesh, data: MeshData): void {
  const vd = new VertexData();
  vd.positions = data.positions;
  vd.normals = data.normals;
  vd.uvs = data.uvs;
  vd.colors = data.colors;
  vd.indices = data.indices;
  vd.applyToMesh(mesh, false);
}

function createTrailMesh(
  name: string,
  scene: Scene,
  material: StandardMaterial,
  positions: Float32Array,
  uvs: Float32Array,
  colors: Float32Array,
  indices: Uint32Array,
): Mesh {
  const mesh = new Mesh(name, scene);
  const vd = new VertexData();
  vd.positions = positions;
  vd.uvs = uvs;
  vd.colors = colors;
  vd.indices = indices;
  vd.applyToMesh(mesh, true);
  mesh.hasVertexAlpha = true;
  mesh.material = material;
  mesh.isPickable = false;
  mesh.alwaysSelectAsActiveMesh = true;
  mesh.doNotSyncBoundingInfo = true;
  return mesh;
}

function buildFlatStripIndices(rows: number): Uint32Array {
  const indices = new Uint32Array((rows - 1) * 6);
  let k = 0;
  for (let i = 0; i < rows - 1; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices[k++] = a;
    indices[k++] = b;
    indices[k++] = d;
    indices[k++] = a;
    indices[k++] = d;
    indices[k++] = c;
  }
  return indices;
}

function buildCrossedStripIndices(rows: number): Uint32Array {
  const indices = new Uint32Array((rows - 1) * 12);
  let k = 0;
  for (let i = 0; i < rows - 1; i++) {
    for (let plane = 0; plane < 2; plane++) {
      const off = plane * 2;
      const a = i * 4 + off;
      const b = a + 1;
      const c = (i + 1) * 4 + off;
      const d = c + 1;
      indices[k++] = a;
      indices[k++] = b;
      indices[k++] = d;
      indices[k++] = a;
      indices[k++] = d;
      indices[k++] = c;
    }
  }
  return indices;
}

function createBubbleTrailTexture(scene: Scene): RawTexture {
  const size = BUBBLE_TEX_SIZE;
  const coarse = generateTileableHeightField(size, 5331, 3, 6);
  const fine = generateTileableHeightField(size, 5332, 3, 14);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const lateral = Math.sin(u * Math.PI);
      const n = (coarse[y * size + x] ?? 0) * 0.45 + (fine[y * size + x] ?? 0) * 0.55;
      const bubble = clamp((n - 0.2) / 0.7, 0, 1) * Math.pow(lateral, 1.05);
      const o = (y * size + x) * 4;
      data[o] = 255;
      data[o + 1] = 255;
      data[o + 2] = 255;
      data[o + 3] = Math.round(bubble * 255);
    }
  }
  const tex = RawTexture.CreateRGBATexture(
    data,
    size,
    size,
    scene,
    true,
    false,
    Texture.TRILINEAR_SAMPLINGMODE,
  );
  tex.name = 'torpedoBubbleTexture';
  tex.hasAlpha = true;
  tex.wrapU = Texture.CLAMP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  return tex;
}
