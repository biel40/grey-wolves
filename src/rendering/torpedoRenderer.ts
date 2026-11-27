import { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { DEG_TO_RAD, clamp } from '../simulation/math.ts';
import type { ImpactEvent, TorpedoState } from '../simulation/types.ts';
import { depthToWorldY } from './coordinates.ts';
import type { LightingConfig } from './lighting.ts';
import { generateTileableHeightField } from './proceduralTextures.ts';
import type { QualityProfile } from './quality.ts';
import type { NavalFleetRenderer } from './ships/fleetRenderer.ts';
import { box, cylinder, lathe, MeshBuilder, type MeshData } from './uboat/meshBuilder.ts';
import type { Uboat } from './uboat/uboat.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from './waves.ts';

const TRAIL_NODES = 26;
const TRAIL_NODE_SPACING_M = 3.4;
const SURFACE_TRACK_MAX_DEPTH_M = 8.5;
const BUBBLE_TEX_SIZE = 64;
const MUZZLE_BURST_DURATION_S = 1.6;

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
  readonly root: TransformNode;
  readonly bodyMesh: Mesh;
  readonly noseMesh: Mesh;
  readonly propMesh: Mesh;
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
  initialized: boolean;
}

interface MuzzleBurstEffect {
  readonly root: TransformNode;
  readonly puffs: Mesh[];
  readonly offsetsX: Float32Array;
  readonly offsetsZ: Float32Array;
  ageS: number;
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
      [0.09, -3.55],
      [0.16, -3.05],
      [0.245, -2.15],
      [0.266, -1.55],
      [0.266, 2.25],
      [0, 2.26],
    ],
    14,
  );
  body.place({ rx: Math.PI / 2 }, hullFirst);

  // Cruciform tail stabilizing fins & guard ring.
  const hFin = box(body, 0.56, 0.035, 0.72, 0.01, 1);
  body.place({ z: -3.05 }, hFin);
  const vFin = box(body, 0.035, 0.56, 0.72, 0.01, 1);
  body.place({ z: -3.05 }, vFin);

  // Warhead nose (bronze/dark metallic ogive + impact whiskers).
  const nose = new MeshBuilder();
  const noseFirst = lathe(
    nose,
    [
      [0.266, 2.24],
      [0.26, 2.85],
      [0.225, 3.22],
      [0.14, 3.48],
      [0.05, 3.58],
      [0, 3.6],
    ],
    14,
  );
  nose.place({ rx: Math.PI / 2 }, noseFirst);
  const pistol = cylinder(nose, 0.035, 3.55, 3.7, 8);
  nose.place({ rx: Math.PI / 2 }, pistol);

  // Mini spinning brass tail propeller blades.
  const prop = new MeshBuilder();
  const hub = cylinder(prop, 0.065, -0.14, 0.14, 8);
  prop.place({ rx: Math.PI / 2 }, hub);
  for (let i = 0; i < 4; i++) {
    const blade = box(prop, 0.09, 0.24, 0.025);
    prop.place({ y: 0.13, ry: 0.35 }, blade);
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
 * Decoupled renderer for underwater test torpedoes, aerated bubble wakes and muzzle
 * launch bursts. Impacts are handed to the fleet, whose naval effects draw the explosion.
 * Reuses geometry and GPU materials, avoids per-frame allocations in steady state, and
 * disposes expired effects.
 */
export class TorpedoRenderer {
  readonly #scene: Scene;
  readonly #waves: readonly WaveComponent[];
  readonly #geom: TorpedoGeometryCache;
  readonly #bodyMat: PBRMaterial;
  readonly #brassMat: PBRMaterial;
  readonly #bubbleTex: RawTexture;
  readonly #uwTrailMat: StandardMaterial;
  readonly #surfWakeMat: StandardMaterial;
  readonly #bubbleMat: StandardMaterial;

  readonly #torpedoes = new Map<number, TorpedoVisual>();
  readonly #prevById = new Map<number, TorpedoState>();
  readonly #activeIds = new Set<number>();
  readonly #muzzleBursts: MuzzleBurstEffect[] = [];
  readonly #tmpMuzzlePos = new Vector3();

  #lastSeenImpactId = 0;
  #wakesEnabled: boolean;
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
    this.#geom = getTorpedoGeometry();

    // Shared PBR torpedo materials.
    this.#bodyMat = new PBRMaterial('torpedoBodyMat', scene);
    this.#bodyMat.albedoColor = new Color3(0.24, 0.27, 0.3);
    this.#bodyMat.metallic = 0.78;
    this.#bodyMat.roughness = 0.38;
    this.#bodyMat.maxSimultaneousLights = 2;

    this.#brassMat = new PBRMaterial('torpedoBrassMat', scene);
    this.#brassMat.albedoColor = new Color3(0.68, 0.5, 0.26);
    this.#brassMat.metallic = 0.9;
    this.#brassMat.roughness = 0.32;
    this.#brassMat.maxSimultaneousLights = 2;

    this.#bubbleTex = createBubbleTrailTexture(scene);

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

    // Muzzle-burst bubbles.
    this.#bubbleMat = createUnlitEffectMat(
      'muzzleBubbleMat',
      scene,
      new Color3(0.76, 0.9, 0.94),
      0.58,
    );
    this.applyLighting(lighting);
  }

  get activeTorpedoCount(): number {
    return this.#torpedoes.size;
  }

  setQuality(profile: QualityProfile): void {
    this.#wakesEnabled = profile.wakeAndFoam;
    for (const vis of this.#torpedoes.values()) {
      vis.surfaceWakeMesh.setEnabled(this.#wakesEnabled);
    }
  }

  applyLighting(lighting: LightingConfig): void {
    this.#surfWakeMat.emissiveColor.copyFrom(lighting.foamColor);
    const uwScale = lighting.id === 'night' ? 0.42 : 0.9;
    this.#uwTrailMat.emissiveColor.set(0.72 * uwScale, 0.86 * uwScale, 0.9 * uwScale);
    this.#bubbleMat.emissiveColor.set(0.74 * uwScale, 0.88 * uwScale, 0.92 * uwScale);
  }

  /** Synchronizes active torpedoes, trails and launch bursts; hands new impacts to the fleet. */
  update(
    prevTorpedoes: readonly TorpedoState[],
    currTorpedoes: readonly TorpedoState[],
    impacts: readonly ImpactEvent[],
    alpha: number,
    timeS: number,
    simDt: number,
    uboat: Uboat,
    fleet: NavalFleetRenderer,
  ): void {
    if (this.#disposed) return;

    // 1. Index previous torpedo states for smooth sub-tick interpolation.
    this.#prevById.clear();
    for (let i = 0; i < prevTorpedoes.length; i++) {
      const t = prevTorpedoes[i];
      if (t) this.#prevById.set(t.id, t);
    }

    // 2. Spawn/update active torpedo meshes and bubble trails.
    this.#activeIds.clear();
    for (let i = 0; i < currTorpedoes.length; i++) {
      const curr = currTorpedoes[i];
      if (!curr) continue;
      this.#activeIds.add(curr.id);

      let vis = this.#torpedoes.get(curr.id);
      if (!vis) {
        vis = this.#createTorpedoVisual(curr);
        this.#torpedoes.set(curr.id, vis);
        uboat.getTorpedoMuzzleWorldPosition(curr.tubeSide, this.#tmpMuzzlePos);
        this.#spawnMuzzleBurst(this.#tmpMuzzlePos);
      }

      const prev = this.#prevById.get(curr.id) ?? curr;
      const x = prev.positionM.x + (curr.positionM.x - prev.positionM.x) * alpha;
      const z = prev.positionM.z + (curr.positionM.z - prev.positionM.z) * alpha;
      const depthM = prev.depthM + (curr.depthM - prev.depthM) * alpha;
      const y = depthToWorldY(depthM);
      const headingRad = curr.headingDeg * DEG_TO_RAD;

      // Subtle pitch reflecting depth stabilization dive/climb.
      const depthError = curr.targetDepthM - depthM;
      const pitchRad = clamp(depthError * 0.045, -0.18, 0.18);

      vis.root.position.set(x, y, z);
      vis.root.rotation.set(pitchRad, headingRad, 0);
      vis.propAngle = (vis.propAngle + curr.speedMps * simDt * 3.8) % (Math.PI * 2);
      vis.propMesh.rotation.z = vis.propAngle;

      this.#updateTorpedoTrails(vis, x, y, z, depthM, headingRad, curr.speedMps, timeS, simDt);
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

    // 5. Step and clean up transient muzzle bursts.
    this.#updateMuzzleBursts(simDt);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const vis of this.#torpedoes.values()) this.#disposeTorpedoVisual(vis);
    this.#torpedoes.clear();
    for (const burst of this.#muzzleBursts) burst.root.dispose(false, false);
    this.#muzzleBursts.length = 0;
    this.#bubbleTex.dispose();
  }

  #createTorpedoVisual(state: TorpedoState): TorpedoVisual {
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

    const propMesh = new Mesh(`torpedo_${state.id}_prop`, this.#scene);
    applyMeshData(propMesh, this.#geom.prop);
    propMesh.material = this.#brassMat;
    propMesh.parent = root;
    propMesh.position.set(0, 0, -3.62);
    propMesh.isPickable = false;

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
    surfaceWakeMesh.setEnabled(this.#wakesEnabled);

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
      root,
      bodyMesh,
      noseMesh,
      propMesh,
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
    timeS: number,
    dt: number,
  ): void {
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

    vis.uvScroll = (vis.uvScroll + dt * (0.9 + speedMps * 0.12)) % 1000;

    for (let i = 0; i < TRAIL_NODES; i++) {
      const s = vis.samples[i];
      if (!s) continue;
      s.ageS += dt;
      // Released underwater bubbles rise gently toward the sea surface.
      s.y = Math.min(-0.15, s.y + dt * 0.28);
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

    // Update crossed underwater bubble stream.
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
      const halfW = 0.26 + t * 1.45;
      const fade = Math.sin(Math.min(1, t * 7) * (Math.PI / 2)) * Math.pow(1 - t, 1.35);
      const uwAlpha = clamp(fade * 0.8, 0, 1);

      // Horizontal plane vertices (indices 0, 1) and vertical plane vertices (indices 2, 3).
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
        const surfAlpha = clamp(fade * surfStrength * 0.62, 0, 1);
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

  #spawnMuzzleBurst(origin: Vector3): void {
    const root = new TransformNode(`muzzleBurst_${this.#muzzleBursts.length}`, this.#scene);
    root.position.copyFrom(origin);
    const puffs: Mesh[] = [];
    const offsetsX = new Float32Array(4);
    const offsetsZ = new Float32Array(4);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      offsetsX[i] = Math.cos(a) * 0.65;
      offsetsZ[i] = Math.sin(a) * 0.65;
      const puff = CreateSphere(`muzzleBubble_${i}`, { diameter: 0.7, segments: 5 }, this.#scene);
      puff.parent = root;
      puff.material = this.#bubbleMat;
      puff.isPickable = false;
      puffs.push(puff);
    }
    this.#muzzleBursts.push({ root, puffs, offsetsX, offsetsZ, ageS: 0 });
  }

  #updateMuzzleBursts(dt: number): void {
    for (let i = this.#muzzleBursts.length - 1; i >= 0; i--) {
      const b = this.#muzzleBursts[i];
      if (!b) continue;
      b.ageS += dt;
      if (b.ageS >= MUZZLE_BURST_DURATION_S) {
        b.root.dispose(false, false);
        this.#muzzleBursts.splice(i, 1);
        continue;
      }
      const t = b.ageS / MUZZLE_BURST_DURATION_S;
      const scale = 0.6 + t * 2.2;
      for (let j = 0; j < b.puffs.length; j++) {
        const puff = b.puffs[j];
        if (!puff) continue;
        puff.position.set((b.offsetsX[j] ?? 0) * t * 1.8, t * 2.4, (b.offsetsZ[j] ?? 0) * t * 1.8);
        const s = scale * (1 - t * 0.35);
        puff.scaling.set(s, s, s);
      }
    }
  }
}

function createUnlitEffectMat(
  name: string,
  scene: Scene,
  color: Color3,
  alpha: number,
): StandardMaterial {
  const mat = new StandardMaterial(name, scene);
  mat.disableLighting = true;
  mat.diffuseColor = Color3.Black();
  mat.specularColor = Color3.Black();
  mat.emissiveColor = color.clone();
  mat.alpha = alpha;
  mat.disableDepthWrite = true;
  return mat;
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
    // Horizontal strip (offsets 0, 1) and vertical strip (offsets 2, 3).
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
