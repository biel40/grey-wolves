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
import { DEG_TO_RAD, clamp } from '../simulation/math.ts';
import type { ImpactEvent, TorpedoState } from '../simulation/types.ts';
import { depthToWorldY } from './coordinates.ts';
import type { LightingConfig } from './lighting.ts';
import type { NavalSoundSink } from './naval/navalEffects.ts';
import { bubbleAtlas, cloudAtlas, type TextureData } from './naval/navalTextures.ts';
import { generateTileableHeightField } from './proceduralTextures.ts';
import type { QualityProfile } from './quality.ts';
import type { NavalFleetRenderer } from './ships/fleetRenderer.ts';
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
import type { Uboat } from './uboat/uboat.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from './waves.ts';

const TRAIL_NODES = 26;
const TRAIL_NODE_SPACING_M = 3.2;
const SURFACE_TRACK_MAX_DEPTH_M = 8.5;
const BUBBLE_TEX_SIZE = 64;
const PARTICLE_STEP_S = 1 / 60;

/** Seconds over which a newly fired torpedo slides cleanly out of its 533 mm tube bore. */
const TORPEDO_EMERGENCE_S = 0.65;
/** Distance (m) the torpedo centre starts recessed behind the muzzle so its warhead tip peeks out. */
const TORPEDO_RECESS_OFFSET_M = 3.45;
/** Age (s) at which the torpedo tail clears the muzzle and the cavitation wake ignites. */
const WAKE_IGNITE_AGE_S = 0.28;

const MAX_LAUNCH_PLUMES = 8;
const PLUME_DURATION_S = 3.2;
const CAPACITY_JET = 420;
const CAPACITY_BUBBLES = 900;
const CAPACITY_BOIL = 180;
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
  ageS: number;
}

interface TorpedoVisual {
  readonly id: number;
  readonly tube: TubeKey;
  readonly root: TransformNode;
  readonly bodyMesh: Mesh;
  readonly noseMesh: Mesh;
  readonly propForeMesh: Mesh;
  readonly propAftMesh: Mesh;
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
  lastZ: number;
  propAngle: number;
  uvScroll: number;
  cavitationCarry: number;
  tailX: number;
  tailY: number;
  tailZ: number;
  dirX: number;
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
  boilCarry: number;
  /** True once the secondary tail-clear compressed-air surge has fired. */
  tailSurgeFired: boolean;
}

interface TorpedoGeometryCache {
  readonly body: MeshData;
  readonly nose: MeshData;
  readonly prop: MeshData;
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

  // Four-blade brass tail propeller (instanced twice for counter-rotating twin screws).
  const prop = new MeshBuilder();
  const hub = cylinder(prop, 0.062, -0.075, 0.075, 10);
  prop.place({ rx: Math.PI / 2 }, hub);
  for (let i = 0; i < 4; i++) {
    const blade = box(prop, 0.085, 0.21, 0.02, 0.004, 1);
    prop.place({ y: 0.125, ry: 0.42 }, blade);
    prop.place({ rz: (i / 4) * Math.PI * 2 }, blade);
  }

  cachedTorpedoGeometry = {
    body: body.toMeshData(),
    nose: nose.toMeshData(),
    prop: prop.toMeshData(),
  };
  return cachedTorpedoGeometry;
}

/**
 * Decoupled renderer for underwater G7 torpedoes, realistic tube emergence, pooled
 * compressed-air pneumatic launch plumes, shutter-opening bubbles, aerated cavitation wakes
 * and surface boils. Impacts are handed to the fleet; launch audio cues flow to the sink.
 * Reuses geometry, textures and particle pools with zero per-frame allocations in steady state.
 */
export class TorpedoRenderer {
  readonly #scene: Scene;
  readonly #waves: readonly WaveComponent[];
  readonly #geom: TorpedoGeometryCache;
  readonly #bodyMat: PBRMaterial;
  readonly #brassMat: PBRMaterial;
  readonly #bubbleTex: RawTexture;
  readonly #cloudParticleTex: RawTexture;
  readonly #bubbleParticleTex: RawTexture;
  readonly #uwTrailMat: StandardMaterial;
  readonly #surfWakeMat: StandardMaterial;

  readonly #jetSystem: ParticleSystem;
  readonly #bubbleSystem: ParticleSystem;
  readonly #boilSystem: ParticleSystem;

  readonly #torpedoes = new Map<number, TorpedoVisual>();
  readonly #torpedoList: TorpedoVisual[] = [];
  readonly #prevById = new Map<number, TorpedoState>();
  readonly #activeIds = new Set<number>();
  readonly #plumes: LaunchPlume[];
  readonly #jetQueue = new TorpedoSpawnQueue();
  readonly #bubbleQueue = new TorpedoSpawnQueue();
  readonly #boilQueue = new TorpedoSpawnQueue();

  readonly #tmpMuzzlePos = new Vector3();
  readonly #tmpMuzzleDir = new Vector3();
  readonly #doorMuzzlePos = new Float32Array(5 * 3);
  readonly #doorMuzzleDir = new Float32Array(5 * 3);

  #spawnTimeS = 0;
  #doorBubbleCarry = 0;
  #doorTubeCursor = 0;

  #lastSeenImpactId = 0;
  #wakesEnabled: boolean;
  #fxScale: number;
  #disposed = false;

  constructor(
    scene: Scene,
    profile: QualityProfile,
    lighting: LightingConfig,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
  ) {
    this.#scene = scene;
    this.#waves = waves;
    this.#wakesEnabled = profile.wakeAndFoam;
    this.#fxScale = profile.diveEffectsScale;
    this.#geom = getTorpedoGeometry();

    // Shared PBR torpedo materials.
    this.#bodyMat = new PBRMaterial('torpedoBodyMat', scene);
    this.#bodyMat.albedoColor = new Color3(0.22, 0.25, 0.28);
    this.#bodyMat.metallic = 0.82;
    this.#bodyMat.roughness = 0.34;
    this.#bodyMat.maxSimultaneousLights = 2;

    this.#brassMat = new PBRMaterial('torpedoBrassMat', scene);
    this.#brassMat.albedoColor = new Color3(0.72, 0.54, 0.28);
    this.#brassMat.metallic = 0.92;
    this.#brassMat.roughness = 0.28;
    this.#brassMat.maxSimultaneousLights = 2;

    this.#bubbleTex = createBubbleTrailTexture(scene);
    this.#cloudParticleTex = atlasToTexture('torpedoCloudTex', cloudAtlas(64, 4109), scene);
    this.#bubbleParticleTex = atlasToTexture('torpedoBubbleTex', bubbleAtlas(32, 4409), scene);

    // Underwater aerated bubble trail ribbon material.
    this.#uwTrailMat = new StandardMaterial('torpedoUwTrailMat', scene);
    this.#uwTrailMat.disableLighting = true;
    this.#uwTrailMat.diffuseColor = Color3.Black();
    this.#uwTrailMat.specularColor = Color3.Black();
    this.#uwTrailMat.emissiveColor = new Color3(0.74, 0.88, 0.92);
    this.#uwTrailMat.emissiveTexture = this.#bubbleTex;
    this.#uwTrailMat.opacityTexture = this.#bubbleTex;
    this.#uwTrailMat.backFaceCulling = false;
    this.#uwTrailMat.disableDepthWrite = true;
    this.#uwTrailMat.alpha = 0.72;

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
      boilCarry: 0,
      tailSurgeFired: false,
    }));

    // 1. High-pressure compressed-air aerated mist / foam jet erupting from the tube muzzle.
    this.#jetSystem = createParticlePool(
      scene,
      'torpedoLaunchJet',
      CAPACITY_JET,
      this.#cloudParticleTex,
      2,
    );
    this.#jetSystem.minLifeTime = 0.85;
    this.#jetSystem.maxLifeTime = 2.0;
    this.#jetSystem.minSize = 0.34;
    this.#jetSystem.maxSize = 0.72;
    this.#jetSystem.addSizeGradient(0, 0.55);
    this.#jetSystem.addSizeGradient(0.35, 1.55);
    this.#jetSystem.addSizeGradient(1, 2.75);
    this.#jetSystem.addDragGradient(0, 0.62);
    this.#jetSystem.addDragGradient(0.4, 0.78);
    this.#jetSystem.addDragGradient(1, 0.88);
    this.#jetSystem.gravity.set(0, 1.65, 0);
    this.#jetSystem.minAngularSpeed = -2.2;
    this.#jetSystem.maxAngularSpeed = 2.2;
    this.#jetSystem.startPositionFunction = this.#spawnJetParticle;

    // 2. Crisp varied-size bubbles (compressed-air slug, moving shutter doors & prop cavitation).
    this.#bubbleSystem = createParticlePool(
      scene,
      'torpedoLaunchBubbles',
      CAPACITY_BUBBLES,
      this.#bubbleParticleTex,
      2,
    );
    this.#bubbleSystem.minLifeTime = 1.2;
    this.#bubbleSystem.maxLifeTime = 4.4;
    this.#bubbleSystem.minSize = 0.05;
    this.#bubbleSystem.maxSize = 0.28;
    this.#bubbleSystem.addSizeGradient(0, 0.65);
    this.#bubbleSystem.addSizeGradient(0.4, 1.0);
    this.#bubbleSystem.addSizeGradient(1, 1.2);
    this.#bubbleSystem.addDragGradient(0, 0.52);
    this.#bubbleSystem.addDragGradient(0.35, 0.74);
    this.#bubbleSystem.addDragGradient(1, 0.84);
    this.#bubbleSystem.gravity.set(0, 2.1, 0);
    this.#bubbleSystem.startPositionFunction = this.#spawnBubbleParticle;

    // 3. Whitewater surface boil when the compressed-air slug breaches the waves.
    this.#boilSystem = createParticlePool(
      scene,
      'torpedoSurfaceBoil',
      CAPACITY_BOIL,
      this.#cloudParticleTex,
      2,
    );
    this.#boilSystem.minLifeTime = 1.1;
    this.#boilSystem.maxLifeTime = 2.4;
    this.#boilSystem.minSize = 0.75;
    this.#boilSystem.maxSize = 1.65;
    this.#boilSystem.addSizeGradient(0, 0.45);
    this.#boilSystem.addSizeGradient(0.4, 1.25);
    this.#boilSystem.addSizeGradient(1, 2.0);
    this.#boilSystem.addDragGradient(0, 0.45);
    this.#boilSystem.addDragGradient(1, 0.82);
    this.#boilSystem.startPositionFunction = this.#spawnBoilParticle;

    this.applyLighting(lighting);
  }

  get activeTorpedoCount(): number {
    return this.#torpedoes.size;
  }

  setQuality(profile: QualityProfile): void {
    this.#wakesEnabled = profile.wakeAndFoam;
    this.#fxScale = profile.diveEffectsScale;
    for (const vis of this.#torpedoes.values()) {
      vis.surfaceWakeMesh.setEnabled(this.#wakesEnabled);
    }
  }

  applyLighting(lighting: LightingConfig): void {
    this.#surfWakeMat.emissiveColor.copyFrom(lighting.foamColor);
    const uwScale = lighting.id === 'night' ? 0.44 : 0.92;
    this.#uwTrailMat.emissiveColor.set(0.72 * uwScale, 0.86 * uwScale, 0.9 * uwScale);

    const foam = lighting.foamColor;
    const water = lighting.underwaterFog;
    setParticleFade(
      this.#jetSystem,
      0.72 * uwScale + water.r * 0.25,
      0.86 * uwScale + water.g * 0.25,
      0.92 * uwScale + water.b * 0.25,
      0.56,
    );
    setParticleFade(
      this.#bubbleSystem,
      0.66 * uwScale + water.r * 0.35,
      0.8 * uwScale + water.g * 0.35,
      0.88 * uwScale + water.b * 0.35,
      0.72,
    );
    setParticleFade(this.#boilSystem, foam.r, foam.g, foam.b, 0.58);
  }

  /** Synchronizes active torpedoes, tube emergence, pneumatic plumes, door bubbles and impacts. */
  update(
    prevTorpedoes: readonly TorpedoState[],
    currTorpedoes: readonly TorpedoState[],
    impacts: readonly ImpactEvent[],
    alpha: number,
    timeS: number,
    simDt: number,
    uboat: Uboat,
    fleet: NavalFleetRenderer,
    doorMoving = false,
    onSound?: NavalSoundSink,
  ): void {
    if (this.#disposed) return;

    this.#spawnTimeS = timeS;
    this.#jetQueue.clear();
    this.#bubbleQueue.clear();
    this.#boilQueue.clear();
    this.#torpedoList.length = 0;

    const step = simDt > 0 ? PARTICLE_STEP_S : 0;
    this.#jetSystem.updateSpeed = step;
    this.#bubbleSystem.updateSpeed = step;
    this.#boilSystem.updateSpeed = step;

    // 1. Index previous torpedo states for smooth sub-tick interpolation.
    this.#prevById.clear();
    for (let i = 0; i < prevTorpedoes.length; i++) {
      const t = prevTorpedoes[i];
      if (t) this.#prevById.set(t.id, t);
    }

    // 2. Spawn/update active torpedo meshes, smooth tube emergence and cavitation trails.
    this.#activeIds.clear();
    for (let i = 0; i < currTorpedoes.length; i++) {
      const curr = currTorpedoes[i];
      if (!curr) continue;
      this.#activeIds.add(curr.id);

      const tube: TubeKey = curr.tubeIndex ?? curr.tubeSide;
      let vis = this.#torpedoes.get(curr.id);
      if (!vis) {
        vis = this.#createTorpedoVisual(curr, tube);
        this.#torpedoes.set(curr.id, vis);
        uboat.getTorpedoMuzzleWorldPose(tube, this.#tmpMuzzlePos, this.#tmpMuzzleDir);
        this.#spawnLaunchPlume(tube, this.#tmpMuzzlePos, this.#tmpMuzzleDir, timeS);
        onSound?.(
          'torpedoLaunch',
          this.#tmpMuzzlePos.x,
          this.#tmpMuzzlePos.y,
          this.#tmpMuzzlePos.z,
          1,
        );
      }

      const prev = this.#prevById.get(curr.id) ?? curr;
      const simX = prev.positionM.x + (curr.positionM.x - prev.positionM.x) * alpha;
      const simZ = prev.positionM.z + (curr.positionM.z - prev.positionM.z) * alpha;
      const depthM = prev.depthM + (curr.depthM - prev.depthM) * alpha;
      const simY = depthToWorldY(depthM);
      const ageS = prev.ageS + (curr.ageS - prev.ageS) * alpha;
      const headingRad = curr.headingDeg * DEG_TO_RAD;
      const sinH = Math.sin(headingRad);
      const cosH = Math.cos(headingRad);

      // Smoothly slide the eel straight out of its 533 mm tube bore during the first 0.65 s,
      // locked to the boat's actual muzzle pose so it never teleports ahead of the bow or clips.
      let x = simX;
      let y = simY;
      let z = simZ;
      const depthError = curr.targetDepthM - depthM;
      let pitchRad = clamp(depthError * 0.045, -0.18, 0.18);

      if (ageS < TORPEDO_EMERGENCE_S) {
        uboat.getTorpedoMuzzleWorldPose(vis.tube, this.#tmpMuzzlePos, this.#tmpMuzzleDir);
        const u = clamp(ageS / TORPEDO_EMERGENCE_S, 0, 1);
        const blendToSim = smoothstep(0.18, 1, u);
        // Quadratic ease-out slide: initial compressed-air impulse accelerates the eel out of the bore.
        const slideDistM = curr.speedMps * ageS + 2.4 * ageS * ageS - TORPEDO_RECESS_OFFSET_M;
        const tubeX = this.#tmpMuzzlePos.x + this.#tmpMuzzleDir.x * slideDistM;
        const tubeY = this.#tmpMuzzlePos.y + this.#tmpMuzzleDir.y * slideDistM;
        const tubeZ = this.#tmpMuzzlePos.z + this.#tmpMuzzleDir.z * slideDistM;
        x = tubeX + (simX - tubeX) * blendToSim;
        y = tubeY + (simY - tubeY) * blendToSim;
        z = tubeZ + (simZ - tubeZ) * blendToSim;
        const tubePitch = -Math.asin(clamp(this.#tmpMuzzleDir.y, -0.5, 0.5));
        pitchRad = tubePitch + (pitchRad - tubePitch) * blendToSim;
      }

      vis.root.position.set(x, y, z);
      vis.root.rotation.set(pitchRad, headingRad, 0);

      // Twin counter-rotating brass propellers spin up as the torpedo clears the tube.
      const spinFactor = smoothstep(0.05, 0.45, ageS);
      vis.propAngle =
        (vis.propAngle + curr.speedMps * simDt * (1.2 + 3.2 * spinFactor)) % (Math.PI * 2);
      vis.propForeMesh.rotation.z = vis.propAngle;
      vis.propAftMesh.rotation.z = -vis.propAngle * 1.05;

      // Tail world position for wake ribbon and cavitation bubble emission.
      vis.tailX = x - sinH * 3.7;
      vis.tailY = y + Math.sin(pitchRad) * 3.7;
      vis.tailZ = z - cosH * 3.7;
      vis.dirX = sinH;
      vis.dirZ = cosH;

      const wakeStrength = smoothstep(WAKE_IGNITE_AGE_S, 0.62, ageS);
      this.#updateTorpedoTrails(
        vis,
        x,
        y,
        z,
        depthM,
        headingRad,
        curr.speedMps,
        wakeStrength,
        timeS,
        simDt,
      );

      // Emit crisp 3D cavitation micro-bubbles from the spinning twin brass screws.
      const visIndex = this.#torpedoList.length;
      this.#torpedoList.push(vis);
      if (simDt > 0 && wakeStrength > 0.05 && this.#fxScale > 0) {
        vis.cavitationCarry += 38 * wakeStrength * this.#fxScale * simDt;
        const n = Math.floor(vis.cavitationCarry);
        if (n > 0) {
          vis.cavitationCarry -= n;
          this.#bubbleQueue.push(K_PROP, visIndex, n);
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

    // 5. Advance pooled compressed-air launch plumes and emit shutter-opening bubbles.
    if (simDt > 0 && this.#fxScale > 0) {
      this.#updateLaunchPlumes(simDt, uboat);
      if (doorMoving) this.#emitDoorBubbles(simDt, uboat);
    }

    // 6. Flush per-frame manual particle budgets into the pooled Babylon systems.
    this.#jetSystem.manualEmitCount = this.#jetQueue.total;
    this.#bubbleSystem.manualEmitCount = this.#bubbleQueue.total;
    this.#boilSystem.manualEmitCount = this.#boilQueue.total;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const vis of this.#torpedoes.values()) this.#disposeTorpedoVisual(vis);
    this.#torpedoes.clear();
    this.#jetSystem.dispose(false);
    this.#bubbleSystem.dispose(false);
    this.#boilSystem.dispose(false);
    this.#bubbleTex.dispose();
    this.#cloudParticleTex.dispose();
    this.#bubbleParticleTex.dispose();
  }

  #createTorpedoVisual(state: TorpedoState, tube: TubeKey): TorpedoVisual {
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
      ageS: 0,
    }));

    return {
      id: state.id,
      tube,
      root,
      bodyMesh,
      noseMesh,
      propForeMesh,
      propAftMesh,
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
      lastZ: state.positionM.z,
      propAngle: 0,
      uvScroll: 0,
      cavitationCarry: 0,
      tailX: state.positionM.x,
      tailY: depthToWorldY(state.depthM),
      tailZ: state.positionM.z,
      dirX: 0,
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
    x: number,
    y: number,
    z: number,
    depthM: number,
    headingRad: number,
    speedMps: number,
    wakeStrength: number,
    timeS: number,
    dt: number,
  ): void {
    if (wakeStrength <= 0.01) {
      vis.underwaterTrailMesh.setEnabled(false);
      vis.surfaceWakeMesh.setEnabled(false);
      return;
    }

    const sinH = Math.sin(headingRad);
    const cosH = Math.cos(headingRad);
    const rightX = cosH;
    const rightZ = -sinH;
    const tailX = x - sinH * 3.7;
    const tailZ = z - cosH * 3.7;

    if (!vis.initialized) {
      vis.initialized = true;
      vis.lastX = tailX;
      vis.lastZ = tailZ;
      for (let i = 0; i < TRAIL_NODES; i++) {
        const s = vis.samples[i];
        if (!s) continue;
        s.x = tailX;
        s.y = y;
        s.z = tailZ;
        s.rightX = rightX;
        s.rightZ = rightZ;
        s.ageS = i * 0.2;
      }
    }

    vis.uvScroll = (vis.uvScroll + dt * (0.95 + speedMps * 0.12)) % 1000;

    for (let i = 0; i < TRAIL_NODES; i++) {
      const s = vis.samples[i];
      if (!s) continue;
      s.ageS += dt;
      s.y = Math.min(-0.15, s.y + dt * 0.3);
    }

    const moved = Math.hypot(tailX - vis.lastX, tailZ - vis.lastZ);
    if (moved >= TRAIL_NODE_SPACING_M) {
      vis.headIndex = (vis.headIndex + TRAIL_NODES - 1) % TRAIL_NODES;
      vis.lastX = tailX;
      vis.lastZ = tailZ;
    }

    const head = vis.samples[vis.headIndex];
    if (head) {
      head.x = tailX;
      head.y = y;
      head.z = tailZ;
      head.rightX = rightX;
      head.rightZ = rightZ;
      head.ageS = 0;
    }

    const uwPos = vis.uwPositions;
    const uwUvs = vis.uwUvs;
    const uwCols = vis.uwColors;
    const surfPos = vis.surfPositions;
    const surfUvs = vis.surfUvs;
    const surfCols = vis.surfColors;
    const surfStrength = clamp(1 - depthM / SURFACE_TRACK_MAX_DEPTH_M, 0, 1);

    for (let i = 0; i < TRAIL_NODES; i++) {
      const s = vis.samples[(vis.headIndex + i) % TRAIL_NODES];
      if (!s) continue;
      const t = i / (TRAIL_NODES - 1);
      const halfW = 0.22 + t * 1.48;
      const fade = Math.sin(Math.min(1, t * 7) * (Math.PI / 2)) * Math.pow(1 - t, 1.35);
      const uwAlpha = clamp(fade * 0.78 * wakeStrength, 0, 1);

      const baseV = i * 4;
      for (let k = 0; k < 4; k++) {
        const v = baseV + k;
        const po = v * 3;
        const side = k % 2 === 0 ? -1 : 1;
        if (k < 2) {
          uwPos[po] = s.x + s.rightX * side * halfW;
          uwPos[po + 1] = s.y;
          uwPos[po + 2] = s.z + s.rightZ * side * halfW;
        } else {
          uwPos[po] = s.x;
          uwPos[po + 1] = s.y + side * halfW * 0.72;
          uwPos[po + 2] = s.z;
        }
        const uo = v * 2;
        uwUvs[uo] = k % 2;
        uwUvs[uo + 1] = t * 7.5 - vis.uvScroll;
        const co = v * 4;
        uwCols[co] = 1;
        uwCols[co + 1] = 1;
        uwCols[co + 2] = 1;
        uwCols[co + 3] = uwAlpha;
      }

      if (this.#wakesEnabled && surfStrength > 0.02) {
        const surfHalfW = 0.55 + t * 2.5;
        const surfAlpha = clamp(fade * surfStrength * 0.62 * wakeStrength, 0, 1);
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
          surfUvs[uo + 1] = t * 6.5 - vis.uvScroll * 0.6;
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

    const showSurf = this.#wakesEnabled && surfStrength > 0.02;
    vis.surfaceWakeMesh.setEnabled(showSurf);
    if (showSurf) {
      vis.surfaceWakeMesh.updateVerticesData(VertexBuffer.PositionKind, surfPos);
      vis.surfaceWakeMesh.updateVerticesData(VertexBuffer.UVKind, surfUvs);
      vis.surfaceWakeMesh.updateVerticesData(VertexBuffer.ColorKind, surfCols);
    }
  }

  #spawnLaunchPlume(tube: TubeKey, origin: Vector3, dir: Vector3, timeS: number): void {
    // Claim a free slot or recycle the oldest active plume.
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
    slot.breachDelayS = clamp(depthM / 2.25, 0.18, 2.4);
    slot.jetCarry = 0;
    slot.bubbleCarry = 0;
    slot.boilCarry = 0;
    slot.tailSurgeFired = false;

    if (this.#fxScale <= 0) return;

    // Immediate initial pneumatic impulse burst right out of the 533 mm muzzle mouth.
    this.#jetQueue.push(K_PLUME, slotIdx, Math.max(8, Math.round(42 * this.#fxScale)));
    this.#bubbleQueue.push(K_PLUME, slotIdx, Math.max(16, Math.round(95 * this.#fxScale)));
  }

  #updateLaunchPlumes(dt: number, uboat: Uboat): void {
    for (let i = 0; i < this.#plumes.length; i++) {
      const p = this.#plumes[i];
      if (!p || !p.active) continue;
      p.ageS += dt;
      if (p.ageS >= PLUME_DURATION_S) {
        p.active = false;
        continue;
      }

      // Track the moving submarine muzzle while compressed air continues venting out of the tube.
      if (p.ageS < 1.2) {
        uboat.getTorpedoMuzzleWorldPose(p.tube, this.#tmpMuzzlePos, this.#tmpMuzzleDir);
        p.x = this.#tmpMuzzlePos.x;
        p.y = this.#tmpMuzzlePos.y;
        p.z = this.#tmpMuzzlePos.z;
        p.dirX = this.#tmpMuzzleDir.x;
        p.dirY = this.#tmpMuzzleDir.y;
        p.dirZ = this.#tmpMuzzleDir.z;
      }

      // Secondary air-slug surge right as the torpedo's tail clears the muzzle (~0.30 s).
      if (!p.tailSurgeFired && p.ageS >= WAKE_IGNITE_AGE_S) {
        p.tailSurgeFired = true;
        this.#jetQueue.push(K_PLUME, i, Math.max(6, Math.round(30 * this.#fxScale)));
        this.#bubbleQueue.push(K_PLUME, i, Math.max(12, Math.round(65 * this.#fxScale)));
      }

      // Sustained pneumatic foam jet (0..0.55 s).
      if (p.ageS < 0.55) {
        const decay = 1 - p.ageS / 0.55;
        p.jetCarry += 110 * decay * this.#fxScale * dt;
        const n = Math.floor(p.jetCarry);
        if (n > 0) {
          p.jetCarry -= n;
          this.#jetQueue.push(K_PLUME, i, n);
        }
      }

      // Dense rising bubbles & residual air leaking out of the flooded tube recess (0..2.5 s).
      if (p.ageS < 2.5) {
        const decay = Math.pow(1 - p.ageS / 2.5, 1.4);
        p.bubbleCarry += 140 * decay * this.#fxScale * dt;
        const n = Math.floor(p.bubbleCarry);
        if (n > 0) {
          p.bubbleCarry -= n;
          this.#bubbleQueue.push(K_PLUME, i, n);
        }
      }

      // Churning whitewater surface boil when the compressed-air pocket breaches the sea surface.
      if (this.#wakesEnabled && p.ageS >= p.breachDelayS && p.ageS < p.breachDelayS + 1.9) {
        const bt = (p.ageS - p.breachDelayS) / 1.9;
        const boilEnv = Math.sin(Math.min(1, bt * 3.5) * (Math.PI / 2)) * (1 - bt);
        p.boilCarry += 48 * boilEnv * this.#fxScale * dt;
        const n = Math.floor(p.boilCarry);
        if (n > 0) {
          p.boilCarry -= n;
          this.#boilQueue.push(K_PLUME, i, n);
        }
      }
    }
  }

  #emitDoorBubbles(dt: number, uboat: Uboat): void {
    this.#doorBubbleCarry += 56 * this.#fxScale * dt;
    const n = Math.floor(this.#doorBubbleCarry);
    if (n <= 0) return;
    this.#doorBubbleCarry -= n;
    for (let k = 0; k < 5; k++) {
      const tube = (k + 1) as 1 | 2 | 3 | 4 | 5;
      uboat.getTorpedoMuzzleWorldPose(tube, this.#tmpMuzzlePos, this.#tmpMuzzleDir);
      const o = k * 3;
      this.#doorMuzzlePos[o] = this.#tmpMuzzlePos.x;
      this.#doorMuzzlePos[o + 1] = this.#tmpMuzzlePos.y;
      this.#doorMuzzlePos[o + 2] = this.#tmpMuzzlePos.z;
      this.#doorMuzzleDir[o] = this.#tmpMuzzleDir.x;
      this.#doorMuzzleDir[o + 1] = this.#tmpMuzzleDir.y;
      this.#doorMuzzleDir[o + 2] = this.#tmpMuzzleDir.z;
    }
    const slot = this.#doorTubeCursor++ % 5;
    this.#bubbleQueue.push(K_DOOR, slot, n);
  }

  // --- synchronous particle spawn functions (allocation-free, native Babylon pool) ---------

  readonly #spawnJetParticle = (_world: Matrix, out: Vector3, particle: Particle): void => {
    const kind = this.#jetQueue.next();
    const p = kind === K_PLUME ? this.#plumes[this.#jetQueue.index] : undefined;
    if (!p) {
      particle.lifeTime = 0;
      particle.size = 0;
      return;
    }
    const spread = 0.28;
    const rx = (Math.random() - 0.5) * 2;
    const ry = (Math.random() - 0.5) * 2;
    const rz = (Math.random() - 0.5) * 2;
    const along = Math.random() * 0.45;
    out.set(
      p.x + p.dirX * along + rx * spread,
      p.y + p.dirY * along + ry * spread,
      p.z + p.dirZ * along + rz * spread,
    );
    const surfaceY = sampleWaveHeight(out.x, out.z, this.#spawnTimeS, this.#waves);
    const depth = surfaceY - out.y;
    if (depth < 0.08) {
      particle.lifeTime = 0;
      particle.size = 0;
      return;
    }
    const jetSpeed = 7.5 + Math.random() * 8.5;
    const lat = 2.6;
    const vy = p.dirY * jetSpeed + 0.65 + ry * lat * 0.65;
    particle.direction.set(p.dirX * jetSpeed + rx * lat, vy, p.dirZ * jetSpeed + rz * lat);
    particle.lifeTime = Math.min(particle.lifeTime, Math.max(0.25, depth / 1.45));
  };

  readonly #spawnBubbleParticle = (_world: Matrix, out: Vector3, particle: Particle): void => {
    const kind = this.#bubbleQueue.next();
    if (kind === K_DOOR) {
      const o = this.#bubbleQueue.index * 3;
      const rx = (Math.random() - 0.5) * 0.7;
      const ry = (Math.random() - 0.5) * 0.55;
      const rz = (Math.random() - 0.5) * 0.7;
      out.set(
        (this.#doorMuzzlePos[o] ?? 0) + rx,
        (this.#doorMuzzlePos[o + 1] ?? 0) + ry,
        (this.#doorMuzzlePos[o + 2] ?? 0) + rz,
      );
      const surfaceY = sampleWaveHeight(out.x, out.z, this.#spawnTimeS, this.#waves);
      const depth = surfaceY - out.y;
      const rise = 0.7 + Math.random() * 0.9;
      particle.lifeTime = depth > 0.08 ? Math.min(particle.lifeTime, depth / rise) : 0;
      const dx = this.#doorMuzzleDir[o] ?? 0;
      const dz = this.#doorMuzzleDir[o + 2] ?? 0;
      particle.direction.set(
        dx * (0.4 + Math.random() * 0.9) + (Math.random() - 0.5) * 0.8,
        rise,
        dz * (0.4 + Math.random() * 0.9) + (Math.random() - 0.5) * 0.8,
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
        v.tailX + (Math.random() - 0.5) * 0.28,
        v.tailY + (Math.random() - 0.5) * 0.28,
        v.tailZ + (Math.random() - 0.5) * 0.28,
      );
      const surfaceY = sampleWaveHeight(out.x, out.z, this.#spawnTimeS, this.#waves);
      const depth = surfaceY - out.y;
      const rise = 0.5 + Math.random() * 0.7;
      particle.lifeTime = depth > 0.08 ? Math.min(particle.lifeTime, depth / rise) : 0;
      particle.size *= 0.62;
      particle.direction.set(
        -v.dirX * (1.2 + Math.random() * 1.4) + (Math.random() - 0.5) * 0.7,
        rise,
        -v.dirZ * (1.2 + Math.random() * 1.4) + (Math.random() - 0.5) * 0.7,
      );
      return;
    }

    const p = kind === K_PLUME ? this.#plumes[this.#bubbleQueue.index] : undefined;
    if (!p) {
      particle.lifeTime = 0;
      particle.size = 0;
      return;
    }
    const early = p.ageS < 0.45;
    const rx = (Math.random() - 0.5) * 2;
    const ry = (Math.random() - 0.5) * 2;
    const rz = (Math.random() - 0.5) * 2;
    const along = early ? Math.random() * 1.1 : Math.random() * 0.45;
    out.set(
      p.x + p.dirX * along + rx * 0.32,
      p.y + p.dirY * along + ry * 0.32,
      p.z + p.dirZ * along + rz * 0.32,
    );
    const surfaceY = sampleWaveHeight(out.x, out.z, this.#spawnTimeS, this.#waves);
    const depth = surfaceY - out.y;
    const rise = 0.9 + Math.random() * 1.3;
    particle.lifeTime = depth > 0.08 ? Math.min(particle.lifeTime, depth / rise) : 0;
    const speed = early ? 5.5 + Math.random() * 9.5 : 0.6 + Math.random() * 1.8;
    const spread = early ? 3.2 : 0.95;
    particle.direction.set(
      p.dirX * speed + rx * spread,
      p.dirY * speed + rise + ry * 0.8,
      p.dirZ * speed + rz * spread,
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
    const r = Math.random() * 1.35;
    const cx = p.x + p.dirX * 2.2 + Math.cos(angle) * r;
    const cz = p.z + p.dirZ * 2.2 + Math.sin(angle) * r;
    const wy = sampleWaveHeight(cx, cz, this.#spawnTimeS, this.#waves) + 0.08;
    out.set(cx, wy, cz);
    const outSpeed = 0.7 + Math.random() * 1.6;
    particle.direction.set(
      Math.cos(angle) * outSpeed,
      0.14 + Math.random() * 0.25,
      Math.sin(angle) * outSpeed,
    );
  };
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
  system.addColorGradient(0.12, new Color4(r, g, b, alpha));
  system.addColorGradient(0.75, new Color4(r, g, b, alpha * 0.65));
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
      const n = (coarse[y * size + x] ?? 0) * 0.5 + (fine[y * size + x] ?? 0) * 0.5;
      const bubble = clamp((n - 0.18) / 0.72, 0, 1) * Math.pow(lateral, 0.85);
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
