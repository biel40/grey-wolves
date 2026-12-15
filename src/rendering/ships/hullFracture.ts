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
  plateThicknessM: 0.13,
  /** Share of contour edges carrying an inward-folded plate petal, jagged tooth or hanging strip. */
  petalShare: 0.48,
  toothShare: 0.28,
  hangingStripShare: 0.2,
  /** Tooth reach into the opening, m. */
  toothReachM: [0.22, 0.85] as const,
  /** Maximum inward blast buckling of surrounding hull plating around torpedo breaches, m. */
  rimDentM: 0.36,
  /** Vertex-colour blast charring darkening factor around torn rims [0, 1]. */
  rimCharStrength: 0.72,
  /** Approximate longitudinal spacing between exposed interior hull ribs/frames, m. */
  ribSpacingM: 1.35,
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
  let contourSurfaceSum = 0;
  let contourSurfaceCount = 0;
  let contourMinT = Infinity;
  let contourMaxT = -Infinity;
  let contourMinZ = Infinity;
  let contourMaxZ = -Infinity;
  const clampInboard = (val: number, surface: number): number =>
    opening.side > 0
      ? Math.max(surface - opening.depthM, Math.min(surface, val))
      : Math.min(surface + opening.depthM, Math.max(surface, val));

  const emitContourSegment = (u: Vec3, v: Vec3): void => {
    const edgeLength = Math.hypot(u.x - v.x, u.y - v.y, u.z - v.z);
    if (edgeLength < 0.02) return;
    const uSurf = opening.axis === 'x' ? u.x : u.y;
    const vSurf = opening.axis === 'x' ? v.x : v.y;
    const avgSurf = (uSurf + vSurf) * 0.5;
    contourSurfaceSum += avgSurf;
    contourSurfaceCount++;
    const uT = opening.axis === 'x' ? u.y : u.x;
    const vT = opening.axis === 'x' ? v.y : v.x;
    contourMinT = Math.min(contourMinT, uT, vT);
    contourMaxT = Math.max(contourMaxT, uT, vT);
    contourMinZ = Math.min(contourMinZ, u.z, v.z);
    contourMaxZ = Math.max(contourMaxZ, u.z, v.z);

    // Plate thickness: the torn edge shows a narrow band of bare steel.
    twoSidedQuad(
      torn,
      [
        u,
        v,
        vec3(
          opening.axis === 'x' ? clampInboard(v.x + inX * thick, vSurf) : v.x,
          opening.axis === 'y' ? clampInboard(v.y + inY * thick, vSurf) : v.y,
          v.z,
        ),
        vec3(
          opening.axis === 'x' ? clampInboard(u.x + inX * thick, uSurf) : u.x,
          opening.axis === 'y' ? clampInboard(u.y + inY * thick, uSurf) : u.y,
          u.z,
        ),
      ],
      0.88,
    );
    const folded = (p: Vec3, surf: number): Vec3 => {
      const inset = opening.side * opening.depthM * (0.2 + 0.76 * rng());
      const reach = 0.14 + 0.36 * rng();
      const twist = (rng() - 0.5) * 0.22 * opening.depthM;
      return vec3(
        opening.axis === 'x'
          ? clampInboard(p.x - inset, surf)
          : p.x + (opening.transverseM - p.x) * reach,
        opening.axis === 'y'
          ? clampInboard(p.y - inset, surf)
          : p.y + (opening.transverseM - p.y) * reach + twist,
        p.z + (opening.zM - p.z) * reach,
      );
    };
    const pick = rng();
    if (pick < style.petalShare) {
      twoSidedQuad(torn, [u, v, folded(v, vSurf), folded(u, uSurf)], 0.58);
    } else if (pick < style.petalShare + style.toothShare && edgeLength > 0.22) {
      // Jagged tooth of plating reaching into the opening, bent inboard.
      const t = 0.28 + 0.44 * rng();
      const mx = u.x + (v.x - u.x) * t;
      const my = u.y + (v.y - u.y) * t;
      const mz = u.z + (v.z - u.z) * t;
      const mSurf = uSurf + (vSurf - uSurf) * t;
      const [rMin, rMax] = style.toothReachM;
      const reach = rMin + (rMax - rMin) * rng();
      const ct = opening.transverseM - (opening.axis === 'x' ? my : mx);
      const cz = opening.zM - mz;
      const len = Math.hypot(ct, cz) || 1;
      const bend = opening.depthM * (0.12 + 0.56 * rng());
      const tip = vec3(
        opening.axis === 'x' ? clampInboard(mx + inX * bend, mSurf) : mx + (ct / len) * reach,
        opening.axis === 'y' ? clampInboard(my + inY * bend, mSurf) : my + (ct / len) * reach,
        mz + (cz / len) * reach,
      );
      twoSidedTriangle(torn, u, v, tip, 0.58);
    } else if (
      pick < style.petalShare + style.toothShare + style.hangingStripShare &&
      edgeLength > 0.3 &&
      opening.depthM >= 0.35
    ) {
      // Partially detached twisted metal strip hanging inward into the blasted cavity.
      const t0 = 0.12 + 0.2 * rng();
      const t1 = Math.min(0.92, t0 + 0.32 + 0.28 * rng());
      const a0 = vec3(u.x + (v.x - u.x) * t0, u.y + (v.y - u.y) * t0, u.z + (v.z - u.z) * t0);
      const b0 = vec3(u.x + (v.x - u.x) * t1, u.y + (v.y - u.y) * t1, u.z + (v.z - u.z) * t1);
      const aSurf = uSurf + (vSurf - uSurf) * t0;
      const bSurf = uSurf + (vSurf - uSurf) * t1;
      const drop = opening.axis === 'x' ? -(0.35 + 0.65 * rng()) : 0;
      const bendA = opening.depthM * (0.42 + 0.52 * rng());
      const bendB = opening.depthM * (0.35 + 0.58 * rng());
      const driftZ = (opening.zM - (a0.z + b0.z) * 0.5) * (0.25 + 0.35 * rng());
      const a1 = vec3(
        opening.axis === 'x' ? clampInboard(a0.x + inX * bendA, aSurf) : a0.x,
        opening.axis === 'y' ? clampInboard(a0.y + inY * bendA, aSurf) : a0.y + drop,
        a0.z + driftZ,
      );
      const b1 = vec3(
        opening.axis === 'x' ? clampInboard(b0.x + inX * bendB, bSurf) : b0.x,
        opening.axis === 'y' ? clampInboard(b0.y + inY * bendB, bSurf) : b0.y + drop * 0.82,
        b0.z + driftZ * 1.15,
      );
      twoSidedQuad(torn, [a0, b0, b1, a1], 0.48);
    }
  };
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
      if (edgeLength > 1.15 && opening.depthM >= 0.4) {
        // Subdivide long torn chords with a slight jagged inward kink to break straight rims.
        const frac = 0.4 + 0.2 * rng();
        const mx = u.x + (v.x - u.x) * frac;
        const my = u.y + (v.y - u.y) * frac;
        const mz = u.z + (v.z - u.z) * frac;
        const mSurf = opening.axis === 'x' ? mx : my;
        const kink = opening.depthM * (0.04 + 0.12 * rng());
        const mid = vec3(
          opening.axis === 'x' ? clampInboard(mx + inX * kink, mSurf) : mx,
          opening.axis === 'y' ? clampInboard(my + inY * kink, mSurf) : my,
          mz,
        );
        emitContourSegment(u, mid);
        emitContourSegment(mid, v);
      } else {
        emitContourSegment(u, v);
      }
    }
  }

  if (!modified) return { shell: data, torn: null };

  // Deform & char surrounding hull plating around the torn breach rim (struck side only).
  const vArr = shell.v;
  const invTr = 1 / Math.max(0.2, opening.transverseRadiusM);
  const invZr = 1 / Math.max(0.2, opening.longitudinalRadiusM);
  const dentMax = opening.depthM >= 0.4 ? Math.min(style.rimDentM, opening.depthM * 0.24) : 0;
  for (let o = 0; o < vArr.length; o += STRIDE) {
    const nCoord = vArr[o + normalAxis]!;
    if (nCoord * opening.side <= 0) continue;
    const tCoord = vArr[o + transverseAxis]!;
    const zCoord = vArr[o + 2]!;
    const dt = (tCoord - opening.transverseM) * invTr;
    const dz = (zCoord - opening.zM) * invZr;
    const d = Math.hypot(dt, dz);
    if (d >= 1.85) continue;
    const fall = Math.max(0, Math.min(1, 1 - Math.max(0, d - 0.85) / 1.0));
    const w = fall * fall;
    if (dentMax > 0) {
      const wrinkle = 0.68 + 0.32 * Math.sin(zCoord * 2.1 + tCoord * 2.7 + opening.seed);
      vArr[o + normalAxis] = nCoord - opening.side * dentMax * w * wrinkle;
    }
    const char = 1 - style.rimCharStrength * w;
    vArr[o + 8] = (vArr[o + 8] ?? 1) * char;
    vArr[o + 9] = (vArr[o + 9] ?? 1) * char;
    vArr[o + 10] = (vArr[o + 10] ?? 1) * char;
  }

  // Exposed fractured interior hull ribs/frames & stringers recessed inside torpedo cavities.
  if (opening.axis === 'x' && opening.depthM >= 0.4 && contourSurfaceCount > 0) {
    const surfaceX = contourSurfaceSum / contourSurfaceCount;
    const zSpan = Math.max(0.6, contourMaxZ - contourMinZ);
    const tSpan = Math.max(0.6, contourMaxT - contourMinT);
    const ribCount = Math.max(2, Math.min(4, Math.round(zSpan / style.ribSpacingM)));
    for (let r = 0; r < ribCount; r++) {
      const u = (r + 0.5) / ribCount;
      const rz = contourMinZ + zSpan * (0.14 + 0.72 * u) + (rng() - 0.5) * 0.25;
      const outerX = clampInboard(
        surfaceX + inX * opening.depthM * (0.28 + 0.16 * rng()),
        surfaceX,
      );
      const innerX = clampInboard(surfaceX + inX * opening.depthM * (0.76 + 0.2 * rng()), surfaceX);
      const yBot = contourMinT + tSpan * 0.08;
      const yTop = contourMaxT - tSpan * 0.08;
      const snapped = rng() < 0.45;
      const ribThickZ = 0.09 + 0.05 * rng();
      if (snapped) {
        // Rib snapped mid-height: lower stub bent inward & upper stub hanging down jaggedly.
        const gapMid = yBot + (yTop - yBot) * (0.38 + 0.24 * rng());
        const gapHalf = (yTop - yBot) * (0.08 + 0.08 * rng());
        const bendZ = (rng() - 0.5) * 0.35;
        twoSidedQuad(
          torn,
          [
            vec3(outerX, yBot, rz),
            vec3(innerX, yBot, rz),
            vec3(innerX, gapMid - gapHalf, rz + bendZ),
            vec3(outerX, gapMid - gapHalf, rz + bendZ),
          ],
          0.38,
        );
        twoSidedQuad(
          torn,
          [
            vec3(outerX, gapMid + gapHalf, rz - bendZ * 0.8),
            vec3(innerX, gapMid + gapHalf, rz - bendZ * 0.8),
            vec3(innerX, yTop, rz),
            vec3(outerX, yTop, rz),
          ],
          0.38,
        );
      } else {
        // Bent continuous steel hull frame crossing the blasted opening.
        const midY = (yBot + yTop) * 0.5;
        const bowIn = clampInboard(outerX + inX * opening.depthM * 0.16, surfaceX);
        twoSidedQuad(
          torn,
          [
            vec3(outerX, yBot, rz),
            vec3(innerX, yBot, rz),
            vec3(innerX, midY, rz + ribThickZ),
            vec3(bowIn, midY, rz + ribThickZ),
          ],
          0.42,
        );
        twoSidedQuad(
          torn,
          [
            vec3(bowIn, midY, rz + ribThickZ),
            vec3(innerX, midY, rz + ribThickZ),
            vec3(innerX, yTop, rz),
            vec3(outerX, yTop, rz),
          ],
          0.42,
        );
      }
    }
    // Recessed horizontal longitudinal stringer / tween-deck ledge giving deep cavity silhouette.
    const ledgeY = contourMinT + tSpan * (0.36 + 0.26 * rng());
    const ledgeOut = clampInboard(surfaceX + inX * opening.depthM * 0.45, surfaceX);
    const ledgeIn = clampInboard(surfaceX + inX * opening.depthM * 0.94, surfaceX);
    const z0 = contourMinZ + zSpan * 0.1;
    const z1 = contourMaxZ - zSpan * 0.1;
    const dip = (rng() - 0.5) * 0.28;
    twoSidedQuad(
      torn,
      [
        vec3(ledgeOut, ledgeY, z0),
        vec3(ledgeIn, ledgeY, z0),
        vec3(ledgeIn, ledgeY + dip, z1),
        vec3(ledgeOut, ledgeY + dip, z1),
      ],
      0.34,
    );
  }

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
  // Protruding snapped longitudinal I-beam girders & torn interior web plates inside the split.
  const midW = Math.max(0.5, profile.halfWidth(breakZ, (keel + deck) * 0.5) * 0.78);
  for (let g = 0; g < 4; g++) {
    const gx = (-0.75 + (g / 3) * 1.5) * midW;
    const gy = keel + (deck - keel) * (0.24 + (g % 2) * 0.46) + (rng() - 0.5) * 0.35;
    const zStart = breakZ - facing * recess;
    const zEnd = breakZ + facing * (0.4 + rng() * 1.35);
    const bentY = gy + (rng() - 0.5) * 0.65;
    const bentX = gx + (rng() - 0.5) * 0.45;
    const h = 0.24 + rng() * 0.18;
    twoSidedQuad(
      interior,
      [
        vec3(gx, gy - h, zStart),
        vec3(gx, gy + h, zStart),
        vec3(bentX, bentY + h * 0.7, zEnd),
        vec3(bentX, bentY - h * 0.7, zEnd),
      ],
      0.42,
    );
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

/**
 * Irregular recessed cluster of glowing charred ribs and incandescent slag fragments tucked
 * inside a torpedo breach cavity (replaces flat rectangular box placeholders). Local +X points
 * outward from the hull; all geometry stays recessed inboard at x <= -0.18 m.
 */
export function buildBreachEmberCluster(
  widthM: number,
  heightM: number,
  depthM: number,
  seed: number,
): MeshData {
  const rng = createRng((seed * 4999 + 31) >>> 0);
  const b = new MeshBuilder();
  const count = 6;
  const minIn = Math.max(0.22, depthM * 0.34);
  const maxIn = Math.max(minIn + 0.25, depthM * 0.94);
  for (let i = 0; i < count; i++) {
    const u = (i + 0.5) / count;
    const cz = (u - 0.5) * widthM * 0.78 + (rng() - 0.5) * widthM * 0.16;
    const cy = (rng() - 0.5) * heightM * 0.56;
    const cx = -(minIn + rng() * (maxIn - minIn));
    const hw = widthM * (0.1 + rng() * 0.14);
    const hh = heightM * (0.16 + rng() * 0.24);
    const tiltX = (rng() - 0.5) * 0.24;
    const tiltZ = (rng() - 0.5) * 0.22;
    const shade = 0.52 + rng() * 0.48;
    const p0 = vec3(cx - tiltX, cy - hh, cz - hw);
    const p1 = vec3(cx + tiltX * 0.6, cy - hh * 0.72, cz + hw);
    const p2 = vec3(cx + tiltX, cy + hh, cz + hw * 0.8 + tiltZ);
    const p3 = vec3(cx - tiltX * 0.8, cy + hh * 0.82, cz - hw * 0.85 + tiltZ);
    twoSidedQuad(b, [p0, p1, p2, p3], shade);
  }
  b.computeNormals();
  return b.toMeshData();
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
