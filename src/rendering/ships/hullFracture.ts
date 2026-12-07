import { createRng } from '../proceduralTextures.ts';
import { MeshBuilder, cap, vec3, type MeshData, type Vec3 } from '../uboat/meshBuilder.ts';

/**
 * Hull fracture and breach geometry (pure TypeScript, Babylon-free; reusable by any ship class).
 *
 * A broken hull is split once, when the structural model decides the girder failed, by clipping
 * the class's prepared LOD meshes against a ragged cut surface around the failed joint.
 * The cut is sampled at vertices so neighbouring triangles share the same intersections.
 * Each half then gets a fracture face: a recessed,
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

/** Ragged cut position at (x, y) on a break at `breakZ`. */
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
  const distances = new Float64Array(3);
  const remapAft = new Int32Array(data.positions.length / 3).fill(-1);
  const remapFore = new Int32Array(data.positions.length / 3).fill(-1);
  const p = data.positions;
  const field = new Float64Array(p.length / 3);
  for (let i = 0; i < field.length; i++) {
    field[i] = p[i * 3 + 2]! - raggedCutZ(breakZ, p[i * 3]!, p[i * 3 + 1]!, amplitudeM, seed);
  }
  const idx = data.indices;
  for (let t = 0; t < idx.length; t += 3) {
    const ia = idx[t]!;
    const ib = idx[t + 1]!;
    const ic = idx[t + 2]!;
    distances[0] = field[ia]!;
    distances[1] = field[ib]!;
    distances[2] = field[ic]!;
    const below =
      (distances[0]! <= 0 ? 1 : 0) + (distances[1]! <= 0 ? 1 : 0) + (distances[2]! <= 0 ? 1 : 0);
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
    fanPolygon(poly, clipPolygon(tri, 3, distances, true, poly), aft);
    fanPolygon(poly, clipPolygon(tri, 3, distances, false, poly), fore);
  }
  return { aft: aft.toMeshData(), fore: fore.toMeshData() };
}

/** Keeps one side of a plane from a polygon with interpolated vertex attributes. */
function clipPolygon(
  src: number[],
  count: number,
  distances: Float64Array,
  keepBelow: boolean,
  out: number[],
): number {
  let n = 0;
  for (let k = 0; k < count; k++) {
    const next = (k + 1) % count;
    const a = k * STRIDE;
    const b = next * STRIDE;
    const da = distances[k]!;
    const db = distances[next]!;
    const inA = keepBelow ? da <= 0 : da > 0;
    const inB = keepBelow ? db <= 0 : db > 0;
    if (inA) {
      for (let q = 0; q < STRIDE; q++) out[n * STRIDE + q] = src[a + q]!;
      n++;
    }
    if (inA !== inB) {
      const s = da / (da - db);
      for (let q = 0; q < STRIDE; q++) {
        out[n * STRIDE + q] = src[a + q]! + (src[b + q]! - src[a + q]!) * s;
      }
      n++;
    }
  }
  return n;
}

function fanPolygon(poly: number[], n: number, sink: Sink): void {
  if (n < 3) return;
  const base = sink.v.length / STRIDE;
  for (let k = 0; k < n; k++) sink.push(poly, k * STRIDE);
  for (let k = 1; k < n - 1; k++) sink.idx.push(base, base + k, base + k + 1);
}

export interface MeshOpening {
  /** Cut a side shell along X or the deck along Y. */
  readonly axis: 'x' | 'y';
  readonly side: 1 | -1;
  /** Centre in the remaining transverse axis (Y for side shell, X for deck). */
  readonly transverseM: number;
  readonly zM: number;
  readonly transverseRadiusM: number;
  readonly longitudinalRadiusM: number;
  readonly depthM: number;
  readonly seed: number;
}

/**
 * Visual style of torn hull openings (provisional, tune freely). The aperture is the
 * intersection of `apertureSides` jittered half-planes, so every seed gives a different,
 * asymmetric outline; torn steel along its contour then breaks the silhouette further.
 */
export const HULL_BREACH_STYLE = Object.freeze({
  apertureSides: 11,
  /** Angular jitter of each tear plane, radians. */
  angleJitterRad: 0.16,
  /** Plane distance range in units of the opening radii. */
  distanceMin: 0.68,
  distanceSpread: 0.46,
  /** Visible plate thickness at the torn edge, m (exaggerated so it reads at distance). */
  plateThicknessM: 0.11,
  /** Share of contour edges carrying an inward-folded plate petal, then a jagged tooth. */
  petalShare: 0.52,
  toothShare: 0.3,
  /** Tooth reach into the opening, m. */
  toothReachM: [0.18, 0.7] as const,
});

type OpeningPlane = readonly [u: number, v: number, distance: number];

function openingDistance(
  vertices: ArrayLike<number>,
  offset: number,
  transverseAxis: number,
  plane: OpeningPlane,
  opening: MeshOpening,
): number {
  return (
    ((vertices[offset + transverseAxis]! - opening.transverseM) * plane[0]) /
      opening.transverseRadiusM +
    ((vertices[offset + 2]! - opening.zM) * plane[1]) / opening.longitudinalRadiusM -
    plane[2]
  );
}

/**
 * Subtracts a projected convex aperture from an existing shell or deck. This clips only
 * the affected surface triangles, with no solid boolean operation or interior mesh dependency.
 * Torn steel uses the actual cut edges of this LOD, so it remains flush as the LOD changes.
 */
export function cutMeshOpening(
  data: MeshData,
  opening: MeshOpening,
): { shell: MeshData | null; torn: MeshData | null } {
  const rng = createRng(opening.seed);
  const style = HULL_BREACH_STYLE;
  const sides = style.apertureSides;
  const phase = rng() * Math.PI * 2;
  const planes: OpeningPlane[] = Array.from({ length: sides }, (_, i) => {
    const angle = phase + (i * Math.PI * 2) / sides + (rng() - 0.5) * 2 * style.angleJitterRad;
    return [Math.cos(angle), Math.sin(angle), style.distanceMin + style.distanceSpread * rng()];
  });
  // Inward shell normal: torn steel and the plate edge are pushed into the hull.
  const inX = opening.axis === 'x' ? -opening.side : 0;
  const inY = opening.axis === 'y' ? -opening.side : 0;
  const thick = style.plateThicknessM;
  const shell = new Sink();
  const torn = new MeshBuilder();
  const normalAxis = opening.axis === 'x' ? 0 : 1;
  const transverseAxis = 1 - normalAxis;
  const orig = new Int32Array(data.positions.length / 3).fill(-1);
  const edgeWork = new Float64Array(planes.length * 2 + 5);
  const triangle: number[] = [];
  const outsides: { vertices: number[]; count: number }[] = planes.map(() => ({
    vertices: [],
    count: 0,
  }));
  let inside: number[] = [];
  let scratch: number[] = [];
  let modified = false;
  for (let i = 0; i < data.indices.length; i += 3) {
    const a = data.indices[i]!;
    const b = data.indices[i + 1]!;
    const c = data.indices[i + 2]!;
    const p = data.positions;
    // Clip only the struck face of the shell. Deck triangles all face above water.
    const side =
      (p[a * 3 + normalAxis]! + p[b * 3 + normalAxis]! + p[c * 3 + normalAxis]!) * opening.side > 0;
    const minZ = Math.min(p[a * 3 + 2]!, p[b * 3 + 2]!, p[c * 3 + 2]!);
    const maxZ = Math.max(p[a * 3 + 2]!, p[b * 3 + 2]!, p[c * 3 + 2]!);
    const radius = opening.longitudinalRadiusM * 1.2;
    let remaining = 0;
    if (
      side &&
      minZ <= opening.zM + radius &&
      maxZ >= opening.zM - radius &&
      planes.every(
        (plane) =>
          openingDistance(p, a * 3, transverseAxis, plane, opening) <= 0 ||
          openingDistance(p, b * 3, transverseAxis, plane, opening) <= 0 ||
          openingDistance(p, c * 3, transverseAxis, plane, opening) <= 0,
      )
    ) {
      gather(data, a, triangle, 0);
      gather(data, b, triangle, STRIDE);
      gather(data, c, triangle, STRIDE * 2);
      for (let j = 0; j < triangle.length; j++) inside[j] = triangle[j]!;
      remaining = 3;
      for (let j = 0; j < planes.length && remaining >= 3; j++) {
        const plane = planes[j]!;
        for (let k = 0; k < remaining; k++) {
          edgeWork[k] = openingDistance(inside, k * STRIDE, transverseAxis, plane, opening);
        }
        const outside = outsides[j]!;
        outside.count = clipPolygon(inside, remaining, edgeWork, false, outside.vertices);
        remaining = clipPolygon(inside, remaining, edgeWork, true, scratch);
        const swap = inside;
        inside = scratch;
        scratch = swap;
      }
    }

    if (remaining < 3) {
      for (let j = 0; j < 3; j++) {
        const index = data.indices[i + j]!;
        if (orig[index] === -1) {
          gather(data, index, triangle, 0);
          orig[index] = shell.push(triangle, 0);
        }
        shell.idx.push(orig[index]!);
      }
      continue;
    }

    modified = true;
    for (const outside of outsides) fanPolygon(outside.vertices, outside.count, shell);
    for (let j = 0; j < remaining; j++) {
      const start = j * STRIDE;
      const end = ((j + 1) % remaining) * STRIDE;
      // Only contour edges receive torn metal. Interior tessellation edges remain open.
      if (
        !planes.some(
          (plane) =>
            Math.abs(openingDistance(inside, start, transverseAxis, plane, opening)) < 1e-6 &&
            Math.abs(openingDistance(inside, end, transverseAxis, plane, opening)) < 1e-6,
        )
      )
        continue;
      const u = vec3(inside[start]!, inside[start + 1]!, inside[start + 2]!);
      const v = vec3(inside[end]!, inside[end + 1]!, inside[end + 2]!);
      const edgeLength = Math.hypot(u.x - v.x, u.y - v.y, u.z - v.z);
      if (edgeLength < 0.02) continue;
      // Plate thickness: the torn edge shows a narrow band of bare steel.
      twoSidedQuad(
        torn,
        [
          u,
          v,
          vec3(v.x + inX * thick, v.y + inY * thick, v.z),
          vec3(u.x + inX * thick, u.y + inY * thick, u.z),
        ],
        0.92,
      );
      const folded = (p: Vec3): Vec3 => {
        const inset = opening.side * opening.depthM * (0.25 + 0.75 * rng());
        const reach = 0.14 + 0.35 * rng();
        return vec3(
          opening.axis === 'x' ? p.x - inset : p.x + (opening.transverseM - p.x) * reach,
          opening.axis === 'y' ? p.y - inset : p.y + (opening.transverseM - p.y) * reach,
          p.z + (opening.zM - p.z) * reach,
        );
      };
      const pick = rng();
      if (pick < style.petalShare) {
        twoSidedQuad(torn, [u, v, folded(v), folded(u)], 0.76);
      } else if (pick < style.petalShare + style.toothShare && edgeLength > 0.25) {
        // Jagged tooth of plating reaching into the opening, bent inboard.
        const t = 0.3 + 0.4 * rng();
        const mx = u.x + (v.x - u.x) * t;
        const my = u.y + (v.y - u.y) * t;
        const mz = u.z + (v.z - u.z) * t;
        const [rMin, rMax] = style.toothReachM;
        const reach = rMin + (rMax - rMin) * rng();
        const ct = opening.transverseM - (opening.axis === 'x' ? my : mx);
        const cz = opening.zM - mz;
        const len = Math.hypot(ct, cz) || 1;
        const bend = opening.depthM * (0.1 + 0.5 * rng());
        const tip = vec3(
          opening.axis === 'x' ? mx + inX * bend : mx + (ct / len) * reach,
          opening.axis === 'y' ? my + inY * bend : my + (ct / len) * reach,
          mz + (cz / len) * reach,
        );
        twoSidedTriangle(torn, u, v, tip, 0.7);
      }
    }
  }

  if (!modified) return { shell: data, torn: null };
  torn.computeNormals();
  return { shell: shell.toMeshData(), torn: torn.triangleCount > 0 ? torn.toMeshData() : null };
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

/** Triangle visible from both sides. */
function twoSidedTriangle(b: MeshBuilder, p: Vec3, q: Vec3, r: Vec3, shade: number): void {
  for (const back of [false, true]) {
    const first = b.vertex(p.x, p.y, p.z, 0, 0, shade);
    b.vertex(q.x, q.y, q.z, 1, 0, shade);
    b.vertex(r.x, r.y, r.z, 0.5, 1, shade * 0.85);
    if (back) b.triangle(first + 2, first + 1, first);
    else b.triangle(first, first + 1, first + 2);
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

/** Concatenates mesh data, e.g. one torn-steel draw per hull body however many openings. */
export function mergeMeshData(parts: readonly MeshData[]): MeshData {
  const count = parts.reduce((sum, part) => sum + part.positions.length / 3, 0);
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const colors = new Float32Array(count * 4);
  const indices = new Uint32Array(parts.reduce((sum, part) => sum + part.indices.length, 0));
  let vertex = 0;
  let index = 0;
  for (const part of parts) {
    positions.set(part.positions, vertex * 3);
    normals.set(part.normals, vertex * 3);
    uvs.set(part.uvs, vertex * 2);
    colors.set(part.colors, vertex * 4);
    for (const i of part.indices) indices[index++] = i + vertex;
    vertex += part.positions.length / 3;
  }
  return { positions, normals, uvs, colors, indices };
}
