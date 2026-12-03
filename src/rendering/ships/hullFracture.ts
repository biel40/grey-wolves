import { createRng } from '../proceduralTextures.ts';
import { MeshBuilder, cap, vec3, type MeshData, type Vec3 } from '../uboat/meshBuilder.ts';

/**
 * Hull fracture geometry (pure TypeScript, Babylon-free; reusable by any ship class).
 *
 * A broken hull is split once, when the structural model decides the girder failed, by clipping
 * the class's prepared LOD meshes against a ragged cut surface around the failed joint: every
 * triangle crossing the cut is clipped against its own jittered plane, so the separation follows
 * an irregular tear instead of a straight cut. Each half then gets a fracture face: a recessed,
 * charred interior bulkhead (no hollow hull), broken frames and decks, and torn plating petals
 * peeled outward around the rim.
 */

/** Analytic cross-section of a hull, used to shape the fracture faces. */
export interface HullSectionProfile {
  halfWidth(z: number, y: number): number;
  deckY(z: number): number;
  keelY(z: number): number;
}

/** Floats per vertex while clipping: position 3, normal 3, uv 2, colour 4. */
const STRIDE = 12;

/** Ragged cut position for a triangle centred at (x, y) on a break at `breakZ`. */
export function raggedCutZ(
  breakZ: number,
  x: number,
  y: number,
  amplitudeM: number,
  seed: number,
): number {
  const a = Math.sin(y * 1.73 + seed * 0.37) * 0.55 + Math.sin(y * 4.1 + x * 2.3 + seed) * 0.3;
  const b = Math.sin(x * 3.1 - y * 0.9 + seed * 1.9) * 0.25;
  return breakZ + amplitudeM * (a + b);
}

class Sink {
  readonly v: number[] = [];
  readonly idx: number[] = [];
  push(src: Float32Array | number[], o: number): number {
    const i = this.v.length / STRIDE;
    for (let k = 0; k < STRIDE; k++) this.v.push(src[o + k] ?? 0);
    return i;
  }
  toMeshData(): MeshData | null {
    const n = this.v.length / STRIDE;
    if (n === 0) return null;
    const positions = new Float32Array(n * 3);
    const normals = new Float32Array(n * 3);
    const uvs = new Float32Array(n * 2);
    const colors = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const o = i * STRIDE;
      for (let k = 0; k < 3; k++) {
        positions[i * 3 + k] = this.v[o + k]!;
        normals[i * 3 + k] = this.v[o + 3 + k]!;
      }
      uvs[i * 2] = this.v[o + 6]!;
      uvs[i * 2 + 1] = this.v[o + 7]!;
      for (let k = 0; k < 4; k++) colors[i * 4 + k] = this.v[o + 8 + k]!;
    }
    return { positions, normals, uvs, colors, indices: new Uint32Array(this.idx) };
  }
}

function gather(data: MeshData, i: number, out: number[], o: number): void {
  out[o] = data.positions[i * 3]!;
  out[o + 1] = data.positions[i * 3 + 1]!;
  out[o + 2] = data.positions[i * 3 + 2]!;
  out[o + 3] = data.normals[i * 3]!;
  out[o + 4] = data.normals[i * 3 + 1]!;
  out[o + 5] = data.normals[i * 3 + 2]!;
  out[o + 6] = data.uvs[i * 2] ?? 0;
  out[o + 7] = data.uvs[i * 2 + 1] ?? 0;
  out[o + 8] = data.colors[i * 4] ?? 1;
  out[o + 9] = data.colors[i * 4 + 1] ?? 1;
  out[o + 10] = data.colors[i * 4 + 2] ?? 1;
  out[o + 11] = data.colors[i * 4 + 3] ?? 1;
}

/**
 * Splits mesh data at a ragged cut around `breakZ`: `aft` keeps z below the cut, `fore` above.
 * Triangles entirely on one side are copied; crossing triangles are clipped (winding kept).
 */
export function splitMeshAtCut(
  data: MeshData,
  breakZ: number,
  amplitudeM: number,
  seed: number,
): { aft: MeshData | null; fore: MeshData | null } {
  const aft = new Sink();
  const fore = new Sink();
  const tri = Array.from({ length: STRIDE * 3 }, () => 0);
  const poly = Array.from({ length: STRIDE * 4 }, () => 0);
  const remapAft = new Int32Array(data.positions.length / 3).fill(-1);
  const remapFore = new Int32Array(data.positions.length / 3).fill(-1);
  const idx = data.indices;
  for (let t = 0; t < idx.length; t += 3) {
    const ia = idx[t]!;
    const ib = idx[t + 1]!;
    const ic = idx[t + 2]!;
    const p = data.positions;
    const za = p[ia * 3 + 2]!;
    const zb = p[ib * 3 + 2]!;
    const zc = p[ic * 3 + 2]!;
    const cx = (p[ia * 3]! + p[ib * 3]! + p[ic * 3]!) / 3;
    const cy = (p[ia * 3 + 1]! + p[ib * 3 + 1]! + p[ic * 3 + 1]!) / 3;
    const cut = raggedCutZ(breakZ, cx, cy, amplitudeM, seed);
    const below = (za < cut ? 1 : 0) + (zb < cut ? 1 : 0) + (zc < cut ? 1 : 0);
    if (below === 3 || below === 0) {
      const sink = below === 3 ? aft : fore;
      const remap = below === 3 ? remapAft : remapFore;
      for (const i of [ia, ib, ic]) {
        let m = remap[i]!;
        if (m < 0) {
          gather(data, i, tri, 0);
          m = sink.push(tri, 0);
          remap[i] = m;
        }
        sink.idx.push(m);
      }
      continue;
    }
    gather(data, ia, tri, 0);
    gather(data, ib, tri, STRIDE);
    gather(data, ic, tri, STRIDE * 2);
    clipInto(tri, cut, true, poly, aft);
    clipInto(tri, cut, false, poly, fore);
  }
  return { aft: aft.toMeshData(), fore: fore.toMeshData() };
}

/** Clips one triangle against z < cut (`keepBelow`) or z >= cut and fans it into `sink`. */
function clipInto(
  tri: number[],
  cut: number,
  keepBelow: boolean,
  poly: number[],
  sink: Sink,
): void {
  let n = 0;
  for (let k = 0; k < 3; k++) {
    const a = k * STRIDE;
    const b = ((k + 1) % 3) * STRIDE;
    const za = tri[a + 2]!;
    const zb = tri[b + 2]!;
    const inA = keepBelow ? za < cut : za >= cut;
    const inB = keepBelow ? zb < cut : zb >= cut;
    if (inA) {
      for (let q = 0; q < STRIDE; q++) poly[n * STRIDE + q] = tri[a + q]!;
      n++;
    }
    if (inA !== inB) {
      const s = (cut - za) / (zb - za);
      for (let q = 0; q < STRIDE; q++) {
        poly[n * STRIDE + q] = tri[a + q]! + (tri[b + q]! - tri[a + q]!) * s;
      }
      n++;
    }
  }
  if (n < 3) return;
  const base = sink.v.length / STRIDE;
  for (let k = 0; k < n; k++) sink.push(poly, k * STRIDE);
  for (let k = 1; k < n - 1; k++) sink.idx.push(base, base + k, base + k + 1);
}

/** Quad visible from both sides (separate vertices per face so normals stay valid). */
function twoSidedQuad(b: MeshBuilder, q: readonly Vec3[], shade: number): void {
  for (const back of [false, true]) {
    const first = b.vertexCount;
    for (let k = 0; k < 4; k++) {
      const p = q[k]!;
      b.vertex(p.x, p.y, p.z, k === 1 || k === 2 ? 1 : 0, k >= 2 ? 1 : 0, shade);
    }
    if (back) b.quad(first + 3, first + 2, first + 1, first);
    else b.quad(first, first + 1, first + 2, first + 3);
  }
}

export interface FractureFace {
  /** Charred interior: recessed bulkhead, broken frames and deck stubs (damage material). */
  readonly interior: MeshData;
  /** Torn shell plating peeled out around the rim (hull material). */
  readonly plating: MeshData;
}

/**
 * Builds the fracture face of one half. `facing` is the direction its open end points along Z
 * (+1 for the aft half, -1 for the fore half).
 */
export function buildFractureFace(
  profile: HullSectionProfile,
  breakZ: number,
  facing: 1 | -1,
  amplitudeM: number,
  seed: number,
): FractureFace {
  const rng = createRng((seed * 7919 + (facing > 0 ? 17 : 53)) >>> 0);
  const interior = new MeshBuilder();
  const plating = new MeshBuilder();
  const keel = profile.keelY(breakZ);
  const deck = profile.deckY(breakZ);
  const rows = 9;
  // Rim samples, starboard keel -> deck, then port deck -> keel.
  const rim: Vec3[] = [];
  for (let side = 1; side >= -1; side -= 2) {
    for (let r = 0; r <= rows; r++) {
      const u = side > 0 ? r / rows : 1 - r / rows;
      const y = keel + 0.15 + (deck - keel - 0.15) * u;
      const w = Math.max(0.15, profile.halfWidth(breakZ, Math.min(y, deck - 0.02)));
      rim.push(vec3(side * w, y, raggedCutZ(breakZ, side * w, y, amplitudeM, seed)));
    }
  }

  // Recessed bulkhead well inside the hull so no gap between plating and face shows through.
  const recess = amplitudeM + 0.6;
  const wall = rim.map((p) => vec3(p.x * 0.97, p.y, breakZ - facing * (recess + rng() * 0.9)));
  cap(interior, wall, vec3(0, 0, facing));
  const capIndices = interior.indices.length;
  const capVertices = interior.vertexCount;
  // Shattered frames: dark ribs reaching from the bulkhead to the tear.
  for (let k = 0; k < rim.length; k += 3) {
    const a = wall[k]!;
    const b = rim[k]!;
    const inset = 0.25 + rng() * 0.25;
    const tipZ = b.z + facing * rng() * 0.4;
    const nx = -Math.sign(b.x) * inset;
    twoSidedQuad(
      interior,
      [a, vec3(b.x, b.y, tipZ), vec3(b.x + nx, b.y + 0.35, tipZ), vec3(a.x + nx, a.y + 0.35, a.z)],
      0.5,
    );
  }
  // Broken deck and platform stubs (both faces).
  for (const level of [0.62, 1]) {
    const y = keel + (deck - keel) * level - (level < 1 ? 0 : 0.08);
    const w = Math.max(0.2, profile.halfWidth(breakZ, y) * 0.96);
    const from = breakZ - facing * recess;
    const steps = 6;
    let prevX = -w;
    let prevTear = vec3(-w, y, raggedCutZ(breakZ, -w, y, amplitudeM, seed));
    for (let s = 1; s <= steps; s++) {
      const x = -w + (2 * w * s) / steps;
      const tear = vec3(
        x,
        y - (rng() - 0.5) * 0.4,
        raggedCutZ(breakZ, x, y, amplitudeM, seed) + facing * rng() * 0.8,
      );
      twoSidedQuad(interior, [vec3(prevX, y, from), vec3(x, y, from), tear, prevTear], 0.6);
      prevX = x;
      prevTear = tear;
    }
  }
  interior.computeNormals(capIndices, capVertices);

  // Torn plating petals peeled outward and curled around the rim (double-sided).
  for (let k = 0; k < rim.length - 1; k++) {
    if (rng() < 0.3) continue;
    const a = rim[k]!;
    const b = rim[k + 1]!;
    const len = 0.5 + rng() * 1.6;
    const flare = 0.15 + rng() * 0.55;
    const curl = (rng() - 0.5) * 0.6;
    const sx = Math.sign(a.x + b.x) || 1;
    const tip = (p: Vec3, j: number): Vec3 =>
      vec3(p.x + sx * flare * (0.6 + j * 0.4), p.y + curl, p.z + facing * len * (0.7 + j * 0.3));
    const ta = tip(a, rng());
    const tb = tip(b, rng());
    twoSidedQuad(plating, [a, b, tb, ta], 0.45);
  }
  plating.computeNormals();
  return { interior: interior.toMeshData(), plating: plating.toMeshData() };
}
