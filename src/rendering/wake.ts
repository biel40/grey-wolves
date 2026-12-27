import { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import { clamp } from '../simulation/math.ts';
import type { InterpolatedPose } from './coordinates.ts';
import type { LightingConfig } from './lighting.ts';
import { generateTileableHeightField } from './proceduralTextures.ts';
import type { QualityProfile } from './quality.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from './waves.ts';

const FOAM_TEX_SIZE = 128;
const WAKE_NODES = 34;
const BOW_SEGMENTS = 14;

/** Vessel-specific dimensions for dynamic bow foam and curved stern wake ribbons. */
export interface SurfaceWakeConfig {
  readonly namePrefix: string;
  readonly sternWakeOffsetM: number;
  readonly wakeNodeSpacingM: number;
  readonly bowStartZ: number;
  readonly bowEndZ: number;
  readonly bowHalfBeamM: number;
  readonly bowBandWidthM: number;
  readonly sternStartHalfW: number;
  /** Widest the stern wake spreads (extra half-width beyond the start), m. */
  readonly sternEndHalfW: number;
  /** Rate at which a wake node spreads sideways as it ages, m/s (it stays where it was laid). */
  readonly wakeSpreadMps: number;
  readonly minSpeedMps: number;
  readonly fullEffectSpeedMps: number;
  readonly wakeDecayPerS: number;
  /** Shaft rpm whose screw wash churns a full stern wake even before the hull gathers way (0 = none). */
  readonly washFullRpm: number;
  /** Share of a full stern wake the screw wash alone can raise. */
  readonly washShare: number;
}

export const DEFAULT_UBOAT_WAKE_CONFIG: SurfaceWakeConfig = Object.freeze({
  namePrefix: '',
  sternWakeOffsetM: -30.5,
  wakeNodeSpacingM: 4.6,
  bowStartZ: 33.4,
  bowEndZ: 4.0,
  bowHalfBeamM: 2.7,
  bowBandWidthM: 2.4,
  sternStartHalfW: 1.9,
  sternEndHalfW: 8.5,
  wakeSpreadMps: 0.35,
  minSpeedMps: 0.2,
  fullEffectSpeedMps: 6.5,
  wakeDecayPerS: 0.045,
  washFullRpm: 300,
  washShare: 0.6,
});

export interface WakePose {
  readonly x: number;
  readonly z: number;
  readonly headingRad: number;
  readonly speedMps: number;
  /** Shaft revolutions, when the vessel reports them (screw wash). */
  readonly shaftRpm?: number;
}

/**
 * Stern wake strength in [0, 1]: way through the water, or the screws churning it (accelerating
 * from rest, backing), whichever is stronger; scaled by how much of the hull still cuts the surface.
 */
export function sternWakeIntensity(
  speedMps: number,
  shaftRpm: number,
  surfaceFactor: number,
  cfg: SurfaceWakeConfig,
): number {
  const way = clamp(
    (Math.abs(speedMps) - cfg.minSpeedMps) /
      Math.max(0.1, cfg.fullEffectSpeedMps - cfg.minSpeedMps),
    0,
    1,
  );
  const wash = cfg.washFullRpm > 0 ? clamp(Math.abs(shaftRpm) / cfg.washFullRpm, 0, 1) : 0;
  return clamp(surfaceFactor, 0, 1) * Math.max(way, wash * cfg.washShare);
}

/** Half-width of a stern wake node of the given age (spreads in place, then holds). */
export function wakeHalfWidth(ageS: number, cfg: SurfaceWakeConfig): number {
  return cfg.sternStartHalfW + Math.min(cfg.sternEndHalfW, Math.max(0, ageS) * cfg.wakeSpreadMps);
}

/** Keep the foam anchored to its trail section while the two edges drift independently. */
export function wakeFoamV(side: number, ageS: number, phase: number): number {
  return phase - ageS * 0.055 + 0.095 * Math.sin(phase * 3.1 + ageS * 1.35 + side * 2.4);
}

interface TrailNode {
  phase: number;
  x: number;
  z: number;
  rightX: number;
  rightZ: number;
  strength: number;
  ageS: number;
}

/**
 * Dynamic bow foam collar and curved stern wake ribbon conforming to the shared
 * ocean wave surface. Uses pre-allocated vertex buffers and a fixed ring buffer
 * so per-frame updates perform zero heap allocations.
 */
export class SurfaceWake {
  readonly bowMesh: Mesh;
  readonly sternMesh: Mesh;

  readonly #waves: readonly WaveComponent[];
  readonly #cfg: SurfaceWakeConfig;
  readonly #material: StandardMaterial;
  readonly #foamTex: RawTexture;
  readonly #bowPositions: Float32Array;
  readonly #bowUvs: Float32Array;
  readonly #bowColors: Float32Array;
  readonly #sternPositions: Float32Array;
  readonly #sternUvs: Float32Array;
  readonly #sternColors: Float32Array;
  readonly #trail: TrailNode[];

  #enabled: boolean;
  #initialized = false;
  #headIndex = 0;
  #lastRecordX = 0;
  #lastRecordZ = 0;
  #uvScroll = 0;
  #trailPhase = 0;
  #disposed = false;

  constructor(
    scene: Scene,
    profile: QualityProfile,
    lighting: LightingConfig,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
    config: SurfaceWakeConfig = DEFAULT_UBOAT_WAKE_CONFIG,
  ) {
    this.#waves = waves;
    this.#cfg = config;
    this.#enabled = profile.wakeAndFoam;
    const prefix = config.namePrefix ? `${config.namePrefix}_` : '';

    this.#foamTex = createFoamTexture(scene, `${prefix}wakeFoamTexture`);
    const mat = new StandardMaterial(`${prefix}wakeFoamMaterial`, scene);
    mat.disableLighting = true;
    mat.diffuseColor = Color3.Black();
    mat.specularColor = Color3.Black();
    mat.emissiveColor = lighting.foamColor.clone();
    mat.opacityTexture = this.#foamTex;
    mat.emissiveTexture = this.#foamTex;
    mat.backFaceCulling = false;
    mat.disableDepthWrite = true;
    mat.zOffset = -2;
    mat.alpha = 0.85;
    this.#material = mat;

    // Bow foam: two side strips (starboard + port), each (BOW_SEGMENTS + 1) x 2 vertices.
    const bowRows = BOW_SEGMENTS + 1;
    const bowVerts = bowRows * 4;
    this.#bowPositions = new Float32Array(bowVerts * 3);
    this.#bowUvs = new Float32Array(bowVerts * 2);
    this.#bowColors = new Float32Array(bowVerts * 4);
    this.bowMesh = createRibbonMesh(
      `${prefix}bowFoam`,
      scene,
      mat,
      this.#bowPositions,
      this.#bowUvs,
      this.#bowColors,
      buildBowIndices(bowRows),
    );

    // Stern wake: WAKE_NODES x 2 vertices.
    const sternVerts = WAKE_NODES * 2;
    this.#sternPositions = new Float32Array(sternVerts * 3);
    this.#sternUvs = new Float32Array(sternVerts * 2);
    this.#sternColors = new Float32Array(sternVerts * 4);
    this.sternMesh = createRibbonMesh(
      `${prefix}sternWake`,
      scene,
      mat,
      this.#sternPositions,
      this.#sternUvs,
      this.#sternColors,
      buildStripIndices(WAKE_NODES),
    );

    this.#trail = Array.from({ length: WAKE_NODES }, () => ({
      x: 0,
      z: 0,
      rightX: 1,
      rightZ: 0,
      phase: 0,
      strength: 0,
      ageS: 0,
    }));

    this.bowMesh.alphaIndex = 200;
    this.sternMesh.alphaIndex = 200;
    this.bowMesh.setEnabled(false);
    this.sternMesh.setEnabled(false);
  }

  setQuality(profile: QualityProfile): void {
    if (this.#disposed) return;
    this.#enabled = profile.wakeAndFoam;
    if (!this.#enabled) {
      this.bowMesh.setEnabled(false);
      this.sternMesh.setEnabled(false);
    }
  }

  applyLighting(lighting: LightingConfig): void {
    if (this.#disposed) return;
    this.#material.emissiveColor.copyFrom(lighting.foamColor);
  }

  /** Clears trail history (used when teleporting or respawning a vessel). */
  reset(): void {
    this.#initialized = false;
    this.#headIndex = 0;
    for (let i = 0; i < WAKE_NODES; i++) {
      const node = this.#trail[i];
      if (node) node.strength = 0;
    }
    this.bowMesh.alphaIndex = 200;
    this.sternMesh.alphaIndex = 200;
    this.bowMesh.setEnabled(false);
    this.sternMesh.setEnabled(false);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.bowMesh.dispose(false, false);
    this.sternMesh.dispose(false, false);
    this.#material.dispose(false, false);
    this.#foamTex.dispose();
  }

  /** Updates bow foam and stern wake geometry on the wave surface. Allocation-free. */
  update(
    pose: InterpolatedPose | WakePose,
    surfaceFactor: number,
    timeS: number,
    frameDtS: number,
  ): void {
    if (this.#disposed || !this.#enabled) return;

    const cfg = this.#cfg;
    const dt = Math.max(0, frameDtS);
    const speed = Math.abs(pose.speedMps);
    const speedFactor = clamp(
      (speed - cfg.minSpeedMps) / Math.max(0.1, cfg.fullEffectSpeedMps - cfg.minSpeedMps),
      0,
      1,
    );
    const intensity = clamp(surfaceFactor, 0, 1) * speedFactor;
    const sternIntensity = sternWakeIntensity(
      pose.speedMps,
      pose.shaftRpm ?? 0,
      surfaceFactor,
      cfg,
    );

    const sinH = Math.sin(pose.headingRad);
    const cosH = Math.cos(pose.headingRad);
    const rightX = cosH;
    const rightZ = -sinH;
    const sternX = pose.x + sinH * cfg.sternWakeOffsetM;
    const sternZ = pose.z + cosH * cfg.sternWakeOffsetM;

    if (!this.#initialized) {
      this.#initialized = true;
      this.#trailPhase = 0;
      this.#lastRecordX = sternX;
      this.#lastRecordZ = sternZ;
      for (let i = 0; i < WAKE_NODES; i++) {
        const node = this.#trail[i];
        if (!node) continue;
        node.x = sternX - sinH * i * 0.5;
        node.z = sternZ - cosH * i * 0.5;
        node.rightX = rightX;
        node.rightZ = rightZ;
        node.strength = 0;
        node.ageS = i;
        node.phase = i * 0.27;
      }
    }

    this.#uvScroll = (this.#uvScroll + dt * (0.45 + speed * 0.16)) % 1000;

    // Age existing trail nodes and record a new trail node when the stern advances enough.
    let anyWakeVisible = false;
    for (let i = 0; i < WAKE_NODES; i++) {
      const node = this.#trail[i];
      if (!node) continue;
      node.ageS += dt;
      node.strength = Math.max(0, node.strength - dt * cfg.wakeDecayPerS);
      if (node.strength > 0.01) anyWakeVisible = true;
    }

    const moved = Math.hypot(sternX - this.#lastRecordX, sternZ - this.#lastRecordZ);
    if (moved >= cfg.wakeNodeSpacingM) {
      // Leave the previous sample at the last recorded position, not one frame behind.
      const previous = this.#trail[this.#headIndex];
      if (previous) {
        previous.x = this.#lastRecordX;
        previous.z = this.#lastRecordZ;
        previous.phase = this.#trailPhase;
      }
      this.#trailPhase -= (0.27 * moved) / cfg.wakeNodeSpacingM;
      this.#headIndex = (this.#headIndex + WAKE_NODES - 1) % WAKE_NODES;
      this.#lastRecordX = sternX;
      this.#lastRecordZ = sternZ;
    }
    const head = this.#trail[this.#headIndex];
    if (head) {
      head.x = sternX;
      head.z = sternZ;
      head.rightX = rightX;
      head.rightZ = rightZ;
      head.strength = sternIntensity;
      head.ageS = 0;
      head.phase =
        this.#trailPhase -
        (moved < cfg.wakeNodeSpacingM ? (0.27 * moved) / cfg.wakeNodeSpacingM : 0);
      if (sternIntensity > 0.01) anyWakeVisible = true;
    }

    // 1. Update bow foam collar.
    const showBow = intensity > 0.02;
    this.bowMesh.setEnabled(showBow);
    if (showBow) {
      this.#updateBowFoam(pose.x, pose.z, sinH, cosH, rightX, rightZ, intensity, timeS);
    }

    // 2. Update curved stern wake.
    this.sternMesh.setEnabled(anyWakeVisible);
    if (anyWakeVisible) {
      this.#updateSternWake(timeS);
    }
  }

  #updateBowFoam(
    boatX: number,
    boatZ: number,
    sinH: number,
    cosH: number,
    rightX: number,
    rightZ: number,
    intensity: number,
    timeS: number,
  ): void {
    const cfg = this.#cfg;
    const pos = this.#bowPositions;
    const uvs = this.#bowUvs;
    const cols = this.#bowColors;
    const rows = BOW_SEGMENTS + 1;

    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const side = sideIdx === 0 ? 1 : -1;
      const baseVert = sideIdx * rows * 2;
      for (let i = 0; i < rows; i++) {
        const t = i / BOW_SEGMENTS;
        const localZ = cfg.bowStartZ + (cfg.bowEndZ - cfg.bowStartZ) * t;
        // Approximate waterline half-beam expanding from the fine bow aft.
        const hullHalfW = 0.06 + Math.pow(t, 0.72) * cfg.bowHalfBeamM;
        const bandWidth = (0.35 + t * cfg.bowBandWidthM) * (0.45 + 0.55 * intensity);
        const innerX = side * (hullHalfW - 0.08);
        const outerX = side * (hullHalfW + bandWidth);

        // Soft fade at the very tip and trailing edge.
        const alongAlpha = Math.sin(Math.min(1, t * 4.5) * (Math.PI / 2)) * (1 - t * t);
        const innerAlpha = clamp(alongAlpha * intensity * 0.78, 0, 1);

        for (let edge = 0; edge < 2; edge++) {
          const lx = edge === 0 ? innerX : outerX;
          const wx = boatX + sinH * localZ + rightX * lx;
          const wz = boatZ + cosH * localZ + rightZ * lx;
          const wy = sampleWaveHeight(wx, wz, timeS, this.#waves) + 0.09;

          const v = baseVert + i * 2 + edge;
          const po = v * 3;
          pos[po] = wx;
          pos[po + 1] = wy;
          pos[po + 2] = wz;

          const uo = v * 2;
          uvs[uo] = edge;
          uvs[uo + 1] =
            t * 4.0 -
            this.#uvScroll +
            sideIdx * 0.43 +
            edge * 0.14 * Math.sin(t * 12 - timeS * 2.4 + side);

          const co = v * 4;
          cols[co] = 1;
          cols[co + 1] = 1;
          cols[co + 2] = 1;
          cols[co + 3] = edge === 0 ? innerAlpha : 0;
        }
      }
    }

    this.bowMesh.updateVerticesData(VertexBuffer.PositionKind, pos);
    this.bowMesh.updateVerticesData(VertexBuffer.UVKind, uvs);
    this.bowMesh.updateVerticesData(VertexBuffer.ColorKind, cols);
  }

  #updateSternWake(timeS: number): void {
    const cfg = this.#cfg;
    const pos = this.#sternPositions;
    const uvs = this.#sternUvs;
    const cols = this.#sternColors;

    for (let i = 0; i < WAKE_NODES; i++) {
      const node = this.#trail[(this.#headIndex + i) % WAKE_NODES];
      if (!node) continue;
      const t = i / (WAKE_NODES - 1);
      const halfW = wakeHalfWidth(node.ageS, cfg);
      const fadeAlong = Math.sin(Math.min(1, t * 8) * (Math.PI / 2)) * Math.pow(1 - t, 1.35);
      const alpha = clamp(node.strength * fadeAlong * 0.72, 0, 1);

      for (let side = 0; side < 2; side++) {
        const s = side === 0 ? -1 : 1;
        const wx = node.x + node.rightX * s * halfW;
        const wz = node.z + node.rightZ * s * halfW;
        const wy = sampleWaveHeight(wx, wz, timeS, this.#waves) + 0.07;

        const v = i * 2 + side;
        const po = v * 3;
        pos[po] = wx;
        pos[po + 1] = wy;
        pos[po + 2] = wz;

        const uo = v * 2;
        uvs[uo] = side;
        uvs[uo + 1] = wakeFoamV(side, node.ageS, node.phase);

        const co = v * 4;
        cols[co] = 1;
        cols[co + 1] = 1;
        cols[co + 2] = 1;
        cols[co + 3] = alpha;
      }
    }

    this.sternMesh.updateVerticesData(VertexBuffer.PositionKind, pos);
    this.sternMesh.updateVerticesData(VertexBuffer.UVKind, uvs);
    this.sternMesh.updateVerticesData(VertexBuffer.ColorKind, cols);
  }
}

function createRibbonMesh(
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

function buildStripIndices(rows: number): Uint32Array {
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

function buildBowIndices(rowsPerSide: number): Uint32Array {
  const quadsPerSide = rowsPerSide - 1;
  const indices = new Uint32Array(quadsPerSide * 6 * 2);
  let k = 0;
  for (let side = 0; side < 2; side++) {
    const base = side * rowsPerSide * 2;
    for (let i = 0; i < quadsPerSide; i++) {
      const a = base + i * 2;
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
  }
  return indices;
}

/** Procedural bubbly foam alpha/emissive texture with soft lateral edges. */
export function createFoamTexture(scene: Scene, name = 'wakeFoamTexture'): RawTexture {
  const size = FOAM_TEX_SIZE;
  const coarse = generateTileableHeightField(size, 4201, 3, 6);
  const fine = generateTileableHeightField(size, 4202, 3, 18);
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      // Lateral feather so ribbon edges never look hard-cut.
      const lateral = Math.sin(u * Math.PI);
      const drift = coarse[y * size + x] ?? 0.5;
      const warpedX = (x + size + Math.round((drift - 0.5) * size * 0.18)) % size;
      const grain = fine[y * size + warpedX] ?? 0.5;
      const n = drift * 0.58 + grain * 0.42;
      const foam = clamp((n - 0.34) / 0.42, 0, 1) * Math.pow(lateral, 0.75);
      const v = Math.round(foam * 255);
      const i = (y * size + x) * 4;
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = v;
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
  tex.name = name;
  tex.hasAlpha = true;
  tex.wrapU = Texture.CLAMP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  return tex;
}
