import { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
import { Effect } from '@babylonjs/core/Materials/effect';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../core/lifecycle.ts';
import {
  createSeabedSample,
  DEFAULT_BATHYMETRY_CONFIG,
  sampleSeabedAtToRef,
  type BathymetryConfig,
} from '../simulation/bathymetry.ts';
import { clamp } from '../simulation/math.ts';
import { underwaterRefractionBackgroundToRef, type LightingConfig } from './lighting.ts';
import { OCEAN_OPTICS_GLSL, OCEAN_OPTICS_UNIFORM_NAMES } from './oceanOpticsGlsl.ts';
import { generateTileableHeightField, heightFieldToNormalMap } from './proceduralTextures.ts';
import type { QualityProfile } from './quality.ts';
import type { OceanOpticsUniforms } from './underwaterOpticsPlugin.ts';

/** Bitmask indicating which chunk borders adjoin a coarser (2:1) LOD neighbor. */
export const COARSE_EDGE_NONE = 0;
export const COARSE_EDGE_NEG_X = 1;
export const COARSE_EDGE_POS_X = 2;
export const COARSE_EDGE_NEG_Z = 4;
export const COARSE_EDGE_POS_Z = 8;

export interface SeabedOptions {
  /** World-space edge length of each square terrain chunk, metres. */
  readonly chunkSizeM: number;
  /** Maximum terrain chunks rebuilt per frame while moving to prevent frame hitches. */
  readonly maxRebuildsPerFrame: number;
  /** Procedural detail texture resolution (px, power of two). */
  readonly detailTextureSize: number;
}

export const DEFAULT_SEABED_OPTIONS: SeabedOptions = Object.freeze({
  chunkSizeM: 160,
  maxRebuildsPerFrame: 2,
  detailTextureSize: 128,
});

export interface SeabedChunkBuffers {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
  readonly indices: Uint32Array;
}

const SCRATCH_SAMPLE = createSeabedSample();

/**
 * Generates deterministic world-aligned seabed chunk geometry from the shared bathymetry source.
 *
 * Vertices lie on exact world-space grid coordinates `(cx * chunkSizeM + i * step, cz * chunkSizeM + j * step)`
 * so neighboring chunks share identical positions and analytical normals along borders.
 * When `coarseEdgeMask` marks a border adjoining a 2:1 coarser LOD neighbor, odd border vertices
 * are linearly stitched to the midpoint of their adjacent even vertices, eliminating T-junction cracks.
 */
export function fillSeabedChunkBuffers(
  cx: number,
  cz: number,
  chunkSizeM: number,
  subdivisions: number,
  bathymetry: BathymetryConfig,
  coarseEdgeMask: number,
  positions: Float32Array,
  normals: Float32Array,
  colors: Float32Array,
): void {
  const n = subdivisions + 1;
  const originX = cx * chunkSizeM;
  const originZ = cz * chunkSizeM;
  const step = chunkSizeM / subdivisions;

  for (let j = 0; j < n; j++) {
    const wz = originZ + j * step;
    for (let i = 0; i < n; i++) {
      const wx = originX + i * step;
      const sample = sampleSeabedAtToRef(wx, wz, bathymetry, SCRATCH_SAMPLE);
      const vIdx = j * n + i;
      const p3 = vIdx * 3;
      const c4 = vIdx * 4;

      // Local chunk coordinates (mesh sits at originX, 0, originZ) keep GPU float precision tight.
      positions[p3] = i * step;
      positions[p3 + 1] = -sample.depthM;
      positions[p3 + 2] = j * step;

      normals[p3] = sample.normalX;
      normals[p3 + 1] = sample.normalY;
      normals[p3 + 2] = sample.normalZ;

      // Vertex color channels encode natural substrate weights + normalized depth for shader shading.
      colors[c4] = sample.sandiness;
      colors[c4 + 1] = sample.muddiness;
      colors[c4 + 2] = sample.rockiness;
      colors[c4 + 3] = clamp(sample.depthM / 400, 0, 1);
    }
  }

  // Stitch odd border vertices to match a 2:1 coarser neighbor seamlessly (zero T-junctions).
  const stitch = (vIdx: number, aIdx: number, bIdx: number): void => {
    const p = vIdx * 3;
    const pa = aIdx * 3;
    const pb = bIdx * 3;
    positions[p + 1] = ((positions[pa + 1] ?? 0) + (positions[pb + 1] ?? 0)) * 0.5;
    const nx = ((normals[pa] ?? 0) + (normals[pb] ?? 0)) * 0.5;
    const ny = ((normals[pa + 1] ?? 1) + (normals[pb + 1] ?? 1)) * 0.5;
    const nz = ((normals[pa + 2] ?? 0) + (normals[pb + 2] ?? 0)) * 0.5;
    const inv = 1 / Math.max(1e-6, Math.hypot(nx, ny, nz));
    normals[p] = nx * inv;
    normals[p + 1] = ny * inv;
    normals[p + 2] = nz * inv;

    const c = vIdx * 4;
    const ca = aIdx * 4;
    const cb = bIdx * 4;
    colors[c] = ((colors[ca] ?? 0) + (colors[cb] ?? 0)) * 0.5;
    colors[c + 1] = ((colors[ca + 1] ?? 0) + (colors[cb + 1] ?? 0)) * 0.5;
    colors[c + 2] = ((colors[ca + 2] ?? 0) + (colors[cb + 2] ?? 0)) * 0.5;
    colors[c + 3] = ((colors[ca + 3] ?? 0) + (colors[cb + 3] ?? 0)) * 0.5;
  };

  if ((coarseEdgeMask & COARSE_EDGE_NEG_Z) !== 0) {
    for (let i = 1; i < subdivisions; i += 2) stitch(i, i - 1, i + 1);
  }
  if ((coarseEdgeMask & COARSE_EDGE_POS_Z) !== 0) {
    const row = subdivisions * n;
    for (let i = 1; i < subdivisions; i += 2) stitch(row + i, row + i - 1, row + i + 1);
  }
  if ((coarseEdgeMask & COARSE_EDGE_NEG_X) !== 0) {
    for (let j = 1; j < subdivisions; j += 2) stitch(j * n, (j - 1) * n, (j + 1) * n);
  }
  if ((coarseEdgeMask & COARSE_EDGE_POS_X) !== 0) {
    for (let j = 1; j < subdivisions; j += 2) {
      stitch(j * n + subdivisions, (j - 1) * n + subdivisions, (j + 1) * n + subdivisions);
    }
  }
}

export function buildGridIndices(subdivisions: number): Uint32Array {
  const n = subdivisions + 1;
  const indices = new Uint32Array(subdivisions * subdivisions * 6);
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
  return indices;
}

/** Allocates and fills one chunk's geometry buffers (also used directly in seamless-seam tests). */
export function buildSeabedChunkBuffers(
  cx: number,
  cz: number,
  chunkSizeM: number,
  subdivisions: number,
  bathymetry: BathymetryConfig,
  coarseEdgeMask = COARSE_EDGE_NONE,
): SeabedChunkBuffers {
  const n = subdivisions + 1;
  const vertCount = n * n;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 4);
  fillSeabedChunkBuffers(
    cx,
    cz,
    chunkSizeM,
    subdivisions,
    bathymetry,
    coarseEdgeMask,
    positions,
    normals,
    colors,
  );
  return { positions, normals, colors, indices: buildGridIndices(subdivisions) };
}

// ---------------------------------------------------------------------------
// Seabed GPU shader: natural sand/mud/sediment/rock + depth attenuation + shallow-only caustics
// ---------------------------------------------------------------------------

const SHADER_NAME = 'greyWolvesSeabed';

const VERTEX_SHADER = /* glsl */ `
precision highp float;

attribute vec3 position;
attribute vec3 normal;
attribute vec4 color;

uniform mat4 world;
uniform mat4 viewProjection;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec4 vSubstrate;

void main(void) {
  vec4 wp = world * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vNormal = normal;
  vSubstrate = color;
  gl_Position = viewProjection * wp;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform sampler2D uDetailNormal;
uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyLightColor;
uniform float uTime;
uniform float uSunIntensity;
uniform float uHasOptics;
uniform vec3 uFallbackFogColor;
uniform float uFallbackFogDensity;
uniform vec3 uRefractionBackground;

${OCEAN_OPTICS_GLSL}

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec4 vSubstrate;

void main(void) {
  vec3 toCam = uCameraPos - vWorldPos;
  float dist = length(toCam);
  float waveY = uHasOptics > 0.5 ? opticsApproxWaveY(vWorldPos.xz, uOpticsParamsC.x) : 0.0;
  float depthM = max(0.0, waveY - vWorldPos.y);

  // Multi-scale procedural detail (sand ripples, silt mottling, rock grain) faded with distance.
  float nearFade = 1.0 - smoothstep(65.0, 340.0, dist);
  vec4 d1 = texture2D(uDetailNormal, vWorldPos.xz / 24.0);
  vec4 d2 = texture2D(uDetailNormal, vWorldPos.xz / 6.5 + vec2(0.37, 0.61));
  vec2 bump = ((d1.xy * 2.0 - 1.0) * 0.24 + (d2.xy * 2.0 - 1.0) * 0.14) * nearFade;
  float micro = (d1.a * 0.58 + d2.a * 0.42);

  vec3 N = normalize(vec3(vNormal.x + bump.x, max(0.15, vNormal.y), vNormal.z + bump.y));

  // Natural North Atlantic seabed palette: muted sand, dark silt/mud, cold basalt rock.
  float sandW = vSubstrate.r;
  float mudW = vSubstrate.g;
  float rockW = vSubstrate.b;
  float sumW = max(0.001, sandW + mudW + rockW);
  sandW /= sumW;
  mudW /= sumW;
  rockW /= sumW;

  vec3 sandCol = mix(vec3(0.30, 0.28, 0.22), vec3(0.41, 0.37, 0.29), micro);
  vec3 mudCol = mix(vec3(0.11, 0.13, 0.12), vec3(0.18, 0.20, 0.18), micro);
  vec3 rockCol = mix(vec3(0.10, 0.11, 0.12), vec3(0.21, 0.22, 0.23), micro * 0.85 + 0.15 * d2.a);
  vec3 albedo = sandCol * sandW + mudCol * mudW + rockCol * rockW;

  vec3 L = normalize(-uSunDir);
  float NdotL = max(dot(N, L), 0.0);

  vec3 direct = uSunColor * (uSunIntensity * 0.68 * NdotL);
  vec3 hemi = uSkyLightColor * (0.30 + 0.24 * N.y);
  vec3 lit = albedo * (direct + hemi);

  vec3 color;
  if (uHasOptics > 0.5) {
    // Unified depth-dependent illumination + shallow non-repetitive caustics + Beer-Lambert medium.
    vec3 depthAtten = opticsDepthLightMultiplier(depthM, NdotL);
    lit *= pow(max(depthAtten, vec3(0.0001)), vec3(0.4545));
    lit += albedo * opticsShallowCaustics(vWorldPos, N, depthM, dist) * 1.4;
    if (uOpticsParamsC.w > 0.5) {
      // Above-water refraction RTT pass: underwater path only (ocean applies air haze). The medium
      // converges to the pass's open-water clear colour, so a seabed too deep to see vanishes
      // instead of drawing a dark patch where the chunk grid ends.
      vec4 paths = opticsPathDecomposition(uOpticsCameraPos, vWorldPos, waveY);
      vec3 trans = exp(-uOpticsExtinction * paths.y);
      color = lit * trans + uRefractionBackground * (1.0 - trans);
    } else {
      color = opticsApplyMedium(lit, vWorldPos, waveY);
    }
  } else {
    float sunAtten = exp(-depthM / 58.0);
    float fogArg = dist * uFallbackFogDensity;
    float fogFactor = clamp(exp(-(fogArg * fogArg)), 0.0, 1.0);
    color = mix(uFallbackFogColor, lit * (0.14 + 0.86 * sunAtten), fogFactor);
  }

  gl_FragColor = vec4(color, 1.0);
}
`;

let seabedShaderRegistered = false;
function registerSeabedShader(): void {
  if (seabedShaderRegistered) return;
  Effect.ShadersStore[`${SHADER_NAME}VertexShader`] = VERTEX_SHADER;
  Effect.ShadersStore[`${SHADER_NAME}FragmentShader`] = FRAGMENT_SHADER;
  seabedShaderRegistered = true;
}

interface PooledChunk {
  readonly lod: 0 | 1 | 2;
  readonly subdivisions: number;
  readonly mesh: Mesh;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
  cx: number;
  cz: number;
  coarseMask: number;
  active: boolean;
}

/**
 * Distance-based LOD chunked procedural seabed renderer with seamless 2:1 border stitching,
 * chunk recycling (zero runtime mesh/buffer churn), frustum culling and natural sand/mud/rock
 * materials. Reads the exact same `BathymetryConfig` as simulation collision and depth gauges.
 */
export class SeabedRenderer implements Disposable {
  readonly #scene: Scene;
  readonly #options: SeabedOptions;
  readonly #optics: OceanOpticsUniforms | undefined;
  readonly #material: ShaderMaterial;
  readonly #detailTex: RawTexture;
  readonly #cameraPos = new Vector3();
  readonly #refractionBackground = new Color3();
  readonly #active = new Map<string, PooledChunk>();
  readonly #pools: [PooledChunk[], PooledChunk[], PooledChunk[]] = [[], [], []];
  readonly #pendingKeys: Array<{ cx: number; cz: number; lod: 0 | 1 | 2; mask: number }> = [];
  readonly #wantedKeys = new Set<string>();
  #bathymetry: BathymetryConfig;
  #profile: QualityProfile;
  #centerCx = Number.NaN;
  #centerCz = Number.NaN;
  #lodSubdivs: [number, number, number] = [32, 16, 8];
  #disposed = false;

  constructor(
    scene: Scene,
    profile: QualityProfile,
    lighting: LightingConfig,
    bathymetry: BathymetryConfig = DEFAULT_BATHYMETRY_CONFIG,
    options: SeabedOptions = DEFAULT_SEABED_OPTIONS,
    optics?: OceanOpticsUniforms,
  ) {
    this.#scene = scene;
    this.#profile = profile;
    this.#bathymetry = bathymetry;
    this.#options = options;
    this.#optics = optics;
    this.#lodSubdivs = lodSubdivisionsFor(profile);

    registerSeabedShader();

    const field = generateTileableHeightField(options.detailTextureSize, 7331, 4, 5);
    this.#detailTex = RawTexture.CreateRGBATexture(
      heightFieldToNormalMap(field, options.detailTextureSize, 6, true),
      options.detailTextureSize,
      options.detailTextureSize,
      scene,
      true,
      false,
      Texture.TRILINEAR_SAMPLINGMODE,
    );
    this.#detailTex.name = 'seabedDetailNormal';
    this.#detailTex.gammaSpace = false;
    this.#detailTex.wrapU = Texture.WRAP_ADDRESSMODE;
    this.#detailTex.wrapV = Texture.WRAP_ADDRESSMODE;
    this.#detailTex.anisotropicFilteringLevel = profile.anisotropy;

    const mat = new ShaderMaterial(
      'seabedMaterial',
      scene,
      { vertex: SHADER_NAME, fragment: SHADER_NAME },
      {
        attributes: ['position', 'normal', 'color'],
        uniforms: [
          'world',
          'viewProjection',
          'uCameraPos',
          'uSunDir',
          'uSunColor',
          'uSkyLightColor',
          'uTime',
          'uSunIntensity',
          'uHasOptics',
          'uFallbackFogColor',
          'uFallbackFogDensity',
          'uRefractionBackground',
          ...OCEAN_OPTICS_UNIFORM_NAMES,
        ],
        samplers: ['uDetailNormal'],
      },
    );
    mat.backFaceCulling = true;
    mat.setTexture('uDetailNormal', this.#detailTex);
    mat.setFloat('uTime', 0);
    mat.setFloat('uHasOptics', optics ? 1 : 0);
    if (optics) {
      mat.onBindObservable.add(() => {
        const effect = mat.getEffect();
        if (effect) optics.bindToEffect(effect);
      });
    }
    this.#material = mat;
    this.applyLighting(lighting);

    // Build initial grid synchronously around origin so the first frame has a complete floor.
    this.#rebuildGridAround(0, 0, true);
  }

  /** Number of currently active seabed chunks (diagnostics and tests). */
  get activeChunkCount(): number {
    return this.#active.size;
  }

  /** Total pooled (inactive + active) seabed chunk meshes. */
  get totalChunkMeshes(): number {
    return (
      this.#active.size + this.#pools[0].length + this.#pools[1].length + this.#pools[2].length
    );
  }

  setBathymetry(bathymetry: BathymetryConfig): void {
    if (this.#disposed) return;
    this.#bathymetry = bathymetry;
    const cx = Number.isFinite(this.#centerCx) ? this.#centerCx : 0;
    const cz = Number.isFinite(this.#centerCz) ? this.#centerCz : 0;
    this.#releaseAllActive();
    this.#centerCx = Number.NaN;
    this.#rebuildGridAround(cx, cz, true);
  }

  setQuality(profile: QualityProfile): void {
    if (this.#disposed) return;
    const prevRadius = this.#profile.seabedChunkRadius;
    const prevSubdivs = this.#profile.seabedNearSubdivisions;
    this.#profile = profile;
    this.#detailTex.anisotropicFilteringLevel = profile.anisotropy;
    if (
      prevRadius === profile.seabedChunkRadius &&
      prevSubdivs === profile.seabedNearSubdivisions
    ) {
      return;
    }
    const cx = Number.isFinite(this.#centerCx) ? this.#centerCx : 0;
    const cz = Number.isFinite(this.#centerCz) ? this.#centerCz : 0;
    this.#disposeAllChunks();
    this.#lodSubdivs = lodSubdivisionsFor(profile);
    this.#centerCx = Number.NaN;
    this.#rebuildGridAround(cx, cz, true);
  }

  applyLighting(lighting: LightingConfig): void {
    const mat = this.#material;
    mat.setVector3('uSunDir', lighting.sunDirection);
    mat.setColor3('uSunColor', lighting.sunColor);
    mat.setColor3('uSkyLightColor', lighting.skyLightColor);
    mat.setFloat('uSunIntensity', lighting.sunIntensity);
    mat.setColor3('uFallbackFogColor', this.#scene.fogColor);
    mat.setFloat('uFallbackFogDensity', this.#scene.fogDensity);
    mat.setColor3(
      'uRefractionBackground',
      underwaterRefractionBackgroundToRef(lighting, this.#refractionBackground),
    );
  }

  /** Updates shader uniforms and streams/recycles chunks around `(focusX, focusZ)`. */
  update(
    focusX: number,
    focusZ: number,
    timeS: number,
    cameraPos: Vector3,
    _underwaterLight = 1,
  ): void {
    if (this.#disposed) return;
    this.#cameraPos.copyFrom(cameraPos);
    const mat = this.#material;
    mat.setVector3('uCameraPos', this.#cameraPos);
    mat.setFloat('uTime', timeS);
    if (!this.#optics) {
      mat.setColor3('uFallbackFogColor', this.#scene.fogColor);
      mat.setFloat('uFallbackFogDensity', this.#scene.fogDensity);
    }

    const size = this.#options.chunkSizeM;
    const cx = Math.floor(focusX / size);
    const cz = Math.floor(focusZ / size);
    if (cx !== this.#centerCx || cz !== this.#centerCz) {
      this.#rebuildGridAround(cx, cz, false);
    }

    // Drain a bounded budget of pending chunk builds per frame so travel stays hitch-free.
    let budget = this.#options.maxRebuildsPerFrame;
    while (budget > 0 && this.#pendingKeys.length > 0) {
      const next = this.#pendingKeys.pop();
      if (!next) break;
      this.#activateChunk(next.cx, next.cz, next.lod, next.mask);
      budget--;
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#disposeAllChunks();
    this.#material.dispose(true, false);
    this.#detailTex.dispose();
  }

  #rebuildGridAround(centerCx: number, centerCz: number, immediate: boolean): void {
    this.#centerCx = centerCx;
    this.#centerCz = centerCz;
    const radius = this.#profile.seabedChunkRadius;
    const wanted = this.#wantedKeys;
    wanted.clear();
    this.#pendingKeys.length = 0;

    for (let dz = -radius; dz <= radius; dz++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const cx = centerCx + dx;
        const cz = centerCz + dz;
        const lod = lodForOffset(dx, dz);
        const mask = coarseEdgeMaskFor(dx, dz, lod, radius);
        const key = `${cx},${cz}`;
        wanted.add(key);

        const existing = this.#active.get(key);
        if (existing && existing.lod === lod && existing.coarseMask === mask) {
          continue;
        }
        if (existing) {
          this.#recycleChunk(key, existing);
        }
        if (immediate) {
          this.#activateChunk(cx, cz, lod, mask);
        } else {
          this.#pendingKeys.push({ cx, cz, lod, mask });
        }
      }
    }

    // Return out-of-range chunks to their LOD pool for reuse (zero disposal/reallocation).
    for (const [key, chunk] of this.#active) {
      if (!wanted.has(key)) {
        this.#recycleChunk(key, chunk);
      }
    }

    // Build closest chunks first (popped from back of pending array).
    if (this.#pendingKeys.length > 1) {
      this.#pendingKeys.sort((a, b) => {
        const da = Math.max(Math.abs(a.cx - centerCx), Math.abs(a.cz - centerCz));
        const db = Math.max(Math.abs(b.cx - centerCx), Math.abs(b.cz - centerCz));
        return db - da;
      });
    }
  }

  #activateChunk(cx: number, cz: number, lod: 0 | 1 | 2, coarseMask: number): void {
    const key = `${cx},${cz}`;
    const existing = this.#active.get(key);
    if (existing) {
      if (existing.lod === lod && existing.coarseMask === coarseMask) return;
      this.#recycleChunk(key, existing);
    }

    const pool = this.#pools[lod];
    let chunk = pool.pop();
    if (!chunk) {
      chunk = this.#createChunk(lod, this.#lodSubdivs[lod]);
    }
    const size = this.#options.chunkSizeM;
    fillSeabedChunkBuffers(
      cx,
      cz,
      size,
      chunk.subdivisions,
      this.#bathymetry,
      coarseMask,
      chunk.positions,
      chunk.normals,
      chunk.colors,
    );
    chunk.mesh.updateVerticesData(VertexBuffer.PositionKind, chunk.positions);
    chunk.mesh.updateVerticesData(VertexBuffer.NormalKind, chunk.normals);
    chunk.mesh.updateVerticesData(VertexBuffer.ColorKind, chunk.colors);
    chunk.mesh.position.set(cx * size, 0, cz * size);
    chunk.mesh.refreshBoundingInfo();
    chunk.mesh.setEnabled(true);
    chunk.cx = cx;
    chunk.cz = cz;
    chunk.coarseMask = coarseMask;
    chunk.active = true;
    this.#active.set(key, chunk);
  }

  #createChunk(lod: 0 | 1 | 2, subdivisions: number): PooledChunk {
    const n = subdivisions + 1;
    const vertCount = n * n;
    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 4);
    const indices = buildGridIndices(subdivisions);

    const mesh = new Mesh(`seabedChunk_lod${lod}_${this.totalChunkMeshes}`, this.#scene);
    const vd = new VertexData();
    vd.positions = positions;
    vd.normals = normals;
    vd.colors = colors;
    vd.indices = indices;
    vd.applyToMesh(mesh, true);

    mesh.material = this.#material;
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = false;
    mesh.setEnabled(false);

    return {
      lod,
      subdivisions,
      mesh,
      positions,
      normals,
      colors,
      cx: 0,
      cz: 0,
      coarseMask: 0,
      active: false,
    };
  }

  #recycleChunk(key: string, chunk: PooledChunk): void {
    this.#active.delete(key);
    chunk.active = false;
    chunk.mesh.setEnabled(false);
    this.#pools[chunk.lod].push(chunk);
  }

  #releaseAllActive(): void {
    for (const [key, chunk] of this.#active) {
      this.#recycleChunk(key, chunk);
    }
    this.#pendingKeys.length = 0;
  }

  #disposeAllChunks(): void {
    for (const chunk of this.#active.values()) chunk.mesh.dispose();
    this.#active.clear();
    for (const pool of this.#pools) {
      for (const chunk of pool) chunk.mesh.dispose();
      pool.length = 0;
    }
    this.#pendingKeys.length = 0;
  }
}

function lodSubdivisionsFor(profile: QualityProfile): [number, number, number] {
  const near = Math.max(8, Math.round(profile.seabedNearSubdivisions / 4) * 4);
  return [near, near / 2, near / 4];
}

function lodForOffset(dx: number, dz: number): 0 | 1 | 2 {
  const cheb = Math.max(Math.abs(dx), Math.abs(dz));
  if (cheb <= 1) return 0;
  if (cheb <= 2) return 1;
  return 2;
}

function coarseEdgeMaskFor(dx: number, dz: number, lod: 0 | 1 | 2, radius: number): number {
  let mask = COARSE_EDGE_NONE;
  if (dx - 1 >= -radius && lodForOffset(dx - 1, dz) > lod) mask |= COARSE_EDGE_NEG_X;
  if (dx + 1 <= radius && lodForOffset(dx + 1, dz) > lod) mask |= COARSE_EDGE_POS_X;
  if (dz - 1 >= -radius && lodForOffset(dx, dz - 1) > lod) mask |= COARSE_EDGE_NEG_Z;
  if (dz + 1 <= radius && lodForOffset(dx, dz + 1) > lod) mask |= COARSE_EDGE_POS_Z;
  return mask;
}
