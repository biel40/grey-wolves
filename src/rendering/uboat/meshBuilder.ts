/**
 * Framework-free geometry kernel used to build the Type VIIC model as plain typed
 * arrays (testable without WebGL, cached across sessions).
 *
 * Winding convention inside this module: a triangle (a, b, c) faces the side where
 * cross(b - a, c - a) points (counter-clockwise seen from outside). Babylon.js treats
 * the opposite order as front-facing, so `toMeshData` flips each triangle on output.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export const vec3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

export interface MeshData {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  /** RGBA per vertex; RGB multiplies albedo (baked cavity/occlusion), A is unused (1). */
  readonly colors: Float32Array;
  readonly indices: Uint32Array;
}

/** Rigid placement: Euler rotation (radians, applied Z, then X, then Y) then translation. */
export interface Placement {
  readonly x?: number;
  readonly y?: number;
  readonly z?: number;
  readonly rx?: number;
  readonly ry?: number;
  readonly rz?: number;
  readonly scale?: number;
}

/** Maps a vertex position/normal to a texture coordinate (box projection etc.). */
export type UvMapper = (
  px: number,
  py: number,
  pz: number,
  nx: number,
  ny: number,
  nz: number,
) => [number, number];

export class MeshBuilder {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly uvs: number[] = [];
  readonly colors: number[] = [];
  readonly indices: number[] = [];

  get vertexCount(): number {
    return this.positions.length / 3;
  }

  get triangleCount(): number {
    return this.indices.length / 3;
  }

  vertex(px: number, py: number, pz: number, u = 0, v = 0, shade = 1): number {
    this.positions.push(px, py, pz);
    this.normals.push(0, 0, 0);
    this.uvs.push(u, v);
    this.colors.push(shade, shade, shade, 1);
    return this.vertexCount - 1;
  }

  /** Triangle facing cross(b - a, c - a). */
  triangle(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  /** Quad a-b-c-d counter-clockwise seen from its front. */
  quad(a: number, b: number, c: number, d: number): void {
    this.indices.push(a, b, c, a, c, d);
  }

  setNormal(index: number, nx: number, ny: number, nz: number): void {
    this.normals[index * 3] = nx;
    this.normals[index * 3 + 1] = ny;
    this.normals[index * 3 + 2] = nz;
  }

  /**
   * Area-weighted smooth normals for the triangles from `firstIndex` on. Vertices that
   * are shared stay smooth; duplicated vertices give hard edges.
   */
  computeNormals(firstIndex = 0, firstVertex = 0): void {
    const p = this.positions;
    const n = this.normals;
    for (let v = firstVertex; v < this.vertexCount; v++) n.fill(0, v * 3, v * 3 + 3);
    const idx = this.indices;
    for (let t = firstIndex; t < idx.length; t += 3) {
      const a = idx[t]! * 3;
      const b = idx[t + 1]! * 3;
      const c = idx[t + 2]! * 3;
      const e1x = p[b]! - p[a]!;
      const e1y = p[b + 1]! - p[a + 1]!;
      const e1z = p[b + 2]! - p[a + 2]!;
      const e2x = p[c]! - p[a]!;
      const e2y = p[c + 1]! - p[a + 1]!;
      const e2z = p[c + 2]! - p[a + 2]!;
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      for (const k of [a, b, c]) {
        n[k] = n[k]! + cx;
        n[k + 1] = n[k + 1]! + cy;
        n[k + 2] = n[k + 2]! + cz;
      }
    }
    for (let v = firstVertex; v < this.vertexCount; v++) {
      const i = v * 3;
      const len = Math.hypot(n[i]!, n[i + 1]!, n[i + 2]!);
      if (len > 1e-12) {
        n[i] = n[i]! / len;
        n[i + 1] = n[i + 1]! / len;
        n[i + 2] = n[i + 2]! / len;
      } else {
        n[i + 1] = 1;
      }
    }
  }

  /** Applies a placement to vertices from `firstVertex` on. */
  place(placement: Placement, firstVertex = 0): void {
    const m = rotationMatrix(placement.rx ?? 0, placement.ry ?? 0, placement.rz ?? 0);
    const s = placement.scale ?? 1;
    const tx = placement.x ?? 0;
    const ty = placement.y ?? 0;
    const tz = placement.z ?? 0;
    const p = this.positions;
    const n = this.normals;
    for (let v = firstVertex; v < this.vertexCount; v++) {
      const i = v * 3;
      const [px, py, pz] = applyMatrix(m, p[i]! * s, p[i + 1]! * s, p[i + 2]! * s);
      p[i] = px + tx;
      p[i + 1] = py + ty;
      p[i + 2] = pz + tz;
      const [nx, ny, nz] = applyMatrix(m, n[i]!, n[i + 1]!, n[i + 2]!);
      n[i] = nx;
      n[i + 1] = ny;
      n[i + 2] = nz;
    }
  }

  /** Overwrites UVs of vertices from `firstVertex` on. */
  mapUvs(mapper: UvMapper, firstVertex = 0): void {
    const p = this.positions;
    const n = this.normals;
    for (let v = firstVertex; v < this.vertexCount; v++) {
      const i = v * 3;
      const [u, w] = mapper(p[i]!, p[i + 1]!, p[i + 2]!, n[i]!, n[i + 1]!, n[i + 2]!);
      this.uvs[v * 2] = u;
      this.uvs[v * 2 + 1] = w;
    }
  }

  /** Multiplies the vertex shade (baked occlusion) of vertices from `firstVertex` on. */
  shade(fn: (px: number, py: number, pz: number) => number, firstVertex = 0): void {
    const p = this.positions;
    for (let v = firstVertex; v < this.vertexCount; v++) {
      const k = fn(p[v * 3]!, p[v * 3 + 1]!, p[v * 3 + 2]!);
      for (let c = 0; c < 3; c++) this.colors[v * 4 + c] = this.colors[v * 4 + c]! * k;
    }
  }

  /** Appends another builder's geometry. */
  append(other: MeshBuilder): void {
    const offset = this.vertexCount;
    this.positions.push(...other.positions);
    this.normals.push(...other.normals);
    this.uvs.push(...other.uvs);
    this.colors.push(...other.colors);
    for (const i of other.indices) this.indices.push(i + offset);
  }

  /** Converts to typed arrays with Babylon's front-face winding. */
  toMeshData(): MeshData {
    const indices = new Uint32Array(this.indices.length);
    for (let t = 0; t < this.indices.length; t += 3) {
      indices[t] = this.indices[t]!;
      indices[t + 1] = this.indices[t + 2]!;
      indices[t + 2] = this.indices[t + 1]!;
    }
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      uvs: new Float32Array(this.uvs),
      colors: new Float32Array(this.colors),
      indices,
    };
  }
}

type Mat3 = [number, number, number, number, number, number, number, number, number];

/** R = Ry * Rx * Rz (row-major). */
function rotationMatrix(rx: number, ry: number, rz: number): Mat3 {
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  // Rz
  const z: Mat3 = [cz, -sz, 0, sz, cz, 0, 0, 0, 1];
  // Rx (left-handed Y-up: positive rx pitches +Z toward -Y, i.e. "nose down")
  const x: Mat3 = [1, 0, 0, 0, cx, -sx, 0, sx, cx];
  // Ry (positive ry turns +Z toward +X, matching Babylon's heading)
  const y: Mat3 = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
  return mul3(y, mul3(x, z));
}

function mul3(a: Mat3, b: Mat3): Mat3 {
  const r: number[] = [];
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++)
      r.push(a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!);
  return r as Mat3;
}

function applyMatrix(m: Mat3, x: number, y: number, z: number): [number, number, number] {
  return [
    m[0] * x + m[1] * y + m[2] * z,
    m[3] * x + m[4] * y + m[5] * z,
    m[6] * x + m[7] * y + m[8] * z,
  ];
}

// ---------------------------------------------------------------------------
// Primitives. Each appends to `b`, returns the first vertex index of what it added
// (so callers can place/shade/UV-map just that range).
// ---------------------------------------------------------------------------

/**
 * Lofted grid through rings of points (all rings the same length). Rows run along
 * the loft, columns along each ring. `closed` joins the last column to the first.
 * Faces point along cross(dRing, dLoft) (flip with `flip`).
 */
export function loft(
  b: MeshBuilder,
  rings: readonly (readonly Vec3[])[],
  options: {
    closed?: boolean;
    flip?: boolean;
    /** Closed convex-ish sections: flip automatically so faces point away from each ring's centre. */
    orientOutward?: boolean;
    uv?: (row: number, col: number, p: Vec3) => [number, number];
    /** Leaves an opening between this point and the next row/column. */
    omitQuad?: (row: number, col: number) => boolean;
    smooth?: boolean;
  } = {},
): number {
  if (options.orientOutward && rings.length > 1) {
    const r0 = rings[0]!;
    const r1 = rings[1]!;
    const c = r0.reduce((acc, p) => add(acc, p), vec3(0, 0, 0));
    const centre = scale(c, 1 / r0.length);
    const face = cross(sub(r0[1 % r0.length]!, r0[0]!), sub(r1[0]!, r0[0]!));
    const outward = dot(face, sub(r0[0]!, centre)) >= 0;
    return loft(b, rings, { ...options, orientOutward: false, flip: !outward });
  }
  const first = b.vertexCount;
  const firstIndex = b.indices.length;
  const cols = rings[0]?.length ?? 0;
  const ringCount = rings.length;
  const colCount = options.closed ? cols + 1 : cols;
  for (let r = 0; r < ringCount; r++) {
    const ring = rings[r]!;
    for (let c = 0; c < colCount; c++) {
      const p = ring[c % cols]!;
      const [u, v] = options.uv
        ? options.uv(r, c, p)
        : [c / Math.max(1, colCount - 1), r / Math.max(1, ringCount - 1)];
      b.vertex(p.x, p.y, p.z, u, v);
    }
  }
  for (let r = 0; r < ringCount - 1; r++) {
    for (let c = 0; c < colCount - 1; c++) {
      if (options.omitQuad?.(r, c)) continue;
      const a = first + r * colCount + c;
      const bb = a + 1;
      const d = a + colCount;
      const cc = d + 1;
      if (options.flip) b.quad(a, d, cc, bb);
      else b.quad(a, bb, cc, d);
    }
  }
  if (options.smooth !== false) b.computeNormals(firstIndex, first);
  if (options.closed) seamNormals(b, first, ringCount, colCount);
  return first;
}

/** Averages the duplicated seam column normals of a closed loft so the seam is invisible. */
function seamNormals(b: MeshBuilder, first: number, rows: number, cols: number): void {
  const n = b.normals;
  for (let r = 0; r < rows; r++) {
    const a = (first + r * cols) * 3;
    const z = (first + r * cols + cols - 1) * 3;
    for (let k = 0; k < 3; k++) {
      const avg = (n[a + k]! + n[z + k]!) / 2;
      n[a + k] = avg;
      n[z + k] = avg;
    }
    const len = Math.hypot(n[a]!, n[a + 1]!, n[a + 2]!) || 1;
    for (let k = 0; k < 3; k++) {
      n[a + k] = n[a + k]! / len;
      n[z + k] = n[a + k]!;
    }
  }
}

/** Closed polygon cap (fan from the centroid), facing `normal`. Points must be roughly planar. */
export function cap(
  b: MeshBuilder,
  points: readonly Vec3[],
  normal: Vec3,
  uv?: (p: Vec3) => [number, number],
): number {
  const first = b.vertexCount;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of points) {
    cx += p.x;
    cy += p.y;
    cz += p.z;
  }
  const center = vec3(cx / points.length, cy / points.length, cz / points.length);
  const centerIndex = b.vertex(center.x, center.y, center.z, ...(uv ? uv(center) : [0, 0]));
  b.setNormal(centerIndex, normal.x, normal.y, normal.z);
  for (const p of points) {
    const i = b.vertex(p.x, p.y, p.z, ...(uv ? uv(p) : [0, 0]));
    b.setNormal(i, normal.x, normal.y, normal.z);
  }
  for (let k = 0; k < points.length; k++) {
    const a = first + 1 + k;
    const c = first + 1 + ((k + 1) % points.length);
    // Orient each triangle toward `normal`.
    const pa = points[k]!;
    const pc = points[(k + 1) % points.length]!;
    const cr = cross(sub(pa, center), sub(pc, center));
    if (dot(cr, normal) >= 0) b.triangle(centerIndex, a, c);
    else b.triangle(centerIndex, c, a);
  }
  return first;
}

/**
 * Surface of revolution around +Y. `profile` is a list of [radius, y] from bottom to
 * top; radius 0 closes the end. Faces point outward.
 */
export function lathe(
  b: MeshBuilder,
  profile: readonly (readonly [number, number])[],
  segments: number,
  smooth = true,
): number {
  const rings: Vec3[][] = profile.map(([r, y]) => {
    const ring: Vec3[] = [];
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      ring.push(vec3(Math.sin(a) * r, y, Math.cos(a) * r));
    }
    return ring;
  });
  // Ring direction at angle 0 is +X and the loft runs +Y: cross(+X, +Y) = +Z = outward.
  return loft(b, rings, {
    closed: true,
    smooth,
    uv: (row, col) => [col / segments, row / Math.max(1, profile.length - 1)],
  });
}

/** Cylinder along +Y from y0 to y1, capped. */
export function cylinder(
  b: MeshBuilder,
  radius: number,
  y0: number,
  y1: number,
  segments: number,
  capped = true,
): number {
  const first = b.vertexCount;
  lathe(
    b,
    [
      [radius, y0],
      [radius, y1],
    ],
    segments,
  );
  if (capped) {
    cap(b, circle(radius, y1, segments), vec3(0, 1, 0));
    cap(b, circle(radius, y0, segments), vec3(0, -1, 0));
  }
  return first;
}

function circle(radius: number, y: number, segments: number): Vec3[] {
  const pts: Vec3[] = [];
  for (let s = 0; s < segments; s++) {
    const a = (s / segments) * Math.PI * 2;
    pts.push(vec3(Math.sin(a) * radius, y, Math.cos(a) * radius));
  }
  return pts;
}

/**
 * Rounded box centred at the origin. `radius` 0 gives a sharp box with flat normals;
 * otherwise edges and corners are rounded with smooth normals (`segments` per bevel).
 */
export function box(
  b: MeshBuilder,
  w: number,
  h: number,
  d: number,
  radius = 0,
  segments = 2,
): number {
  const first = b.vertexCount;
  const hx = w / 2;
  const hy = h / 2;
  const hz = d / 2;
  const r = Math.min(radius, hx, hy, hz);
  const faces: Array<{ n: Vec3; u: Vec3; v: Vec3 }> = [
    { n: vec3(1, 0, 0), u: vec3(0, 0, -1), v: vec3(0, 1, 0) },
    { n: vec3(-1, 0, 0), u: vec3(0, 0, 1), v: vec3(0, 1, 0) },
    { n: vec3(0, 1, 0), u: vec3(1, 0, 0), v: vec3(0, 0, -1) },
    { n: vec3(0, -1, 0), u: vec3(1, 0, 0), v: vec3(0, 0, 1) },
    { n: vec3(0, 0, 1), u: vec3(1, 0, 0), v: vec3(0, 1, 0) },
    { n: vec3(0, 0, -1), u: vec3(-1, 0, 0), v: vec3(0, 1, 0) },
  ];
  // Grid coordinates along a face axis: the flat part plus bevel rings at each end.
  const steps = r > 0 ? segments : 0;
  const axis = (half: number): number[] => {
    if (r <= 0) return [-half, half];
    const inner = half - r;
    const out: number[] = [];
    for (let i = 0; i <= steps; i++) out.push(-inner - r * Math.cos((i / steps) * (Math.PI / 2)));
    for (let i = steps; i >= 0; i--) out.push(inner + r * Math.cos((i / steps) * (Math.PI / 2)));
    return out;
  };
  for (const f of faces) {
    const firstFace = b.vertexCount;
    const halfU = Math.abs(f.u.x) * hx + Math.abs(f.u.y) * hy + Math.abs(f.u.z) * hz;
    const halfV = Math.abs(f.v.x) * hx + Math.abs(f.v.y) * hy + Math.abs(f.v.z) * hz;
    const halfN = Math.abs(f.n.x) * hx + Math.abs(f.n.y) * hy + Math.abs(f.n.z) * hz;
    const us = axis(halfU);
    const vs = axis(halfV);
    for (const sv of vs) {
      for (const su of us) {
        // Point on the sharp box face, then rounded toward the inner box.
        const px = f.n.x * halfN + f.u.x * su + f.v.x * sv;
        const py = f.n.y * halfN + f.u.y * su + f.v.y * sv;
        const pz = f.n.z * halfN + f.u.z * su + f.v.z * sv;
        let nx = f.n.x;
        let ny = f.n.y;
        let nz = f.n.z;
        let qx = px;
        let qy = py;
        let qz = pz;
        if (r > 0) {
          const ix = clampAbs(px, hx - r);
          const iy = clampAbs(py, hy - r);
          const iz = clampAbs(pz, hz - r);
          nx = px - ix;
          ny = py - iy;
          nz = pz - iz;
          const len = Math.hypot(nx, ny, nz) || 1;
          nx /= len;
          ny /= len;
          nz /= len;
          qx = ix + nx * r;
          qy = iy + ny * r;
          qz = iz + nz * r;
        }
        const i = b.vertex(qx, qy, qz, (su + halfU) / (2 * halfU), (sv + halfV) / (2 * halfV));
        b.setNormal(i, nx, ny, nz);
      }
    }
    for (let j = 0; j < vs.length - 1; j++) {
      for (let i = 0; i < us.length - 1; i++) {
        const a = firstFace + j * us.length + i;
        b.quad(a, a + 1, a + 1 + us.length, a + us.length);
      }
    }
  }
  return first;
}

function clampAbs(v: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, v));
}

/**
 * Tube swept along a polyline with parallel-transported frames. `radius` may vary per
 * point. Open ends are capped when `caps` is true.
 */
export function tube(
  b: MeshBuilder,
  path: readonly Vec3[],
  radius: number | ((i: number) => number),
  sides: number,
  caps = false,
): number {
  const first = b.vertexCount;
  const rad = typeof radius === 'number' ? () => radius : radius;
  const rings: Vec3[][] = [];
  let normal: Vec3 | null = null;
  for (let i = 0; i < path.length; i++) {
    const prev = path[Math.max(0, i - 1)]!;
    const next = path[Math.min(path.length - 1, i + 1)]!;
    const t = normalize(sub(next, prev));
    if (!normal) {
      const helper = Math.abs(t.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0);
      normal = normalize(cross(t, helper));
    } else {
      // Remove the tangent component to keep the frame orthogonal (parallel transport).
      normal = normalize(sub(normal, scale(t, dot(normal, t))));
    }
    const binormal = cross(t, normal);
    const ring: Vec3[] = [];
    const r = rad(i);
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      const c = Math.cos(a) * r;
      const sn = Math.sin(a) * r;
      const p = path[i]!;
      ring.push(
        vec3(
          p.x + normal.x * c + binormal.x * sn,
          p.y + normal.y * c + binormal.y * sn,
          p.z + normal.z * c + binormal.z * sn,
        ),
      );
    }
    rings.push(ring);
  }
  // Ring runs normal -> binormal (= t x n): cross(dRing, dPath) points outward.
  loft(b, rings, { closed: true });
  if (caps && path.length > 1) {
    const t0 = normalize(sub(path[0]!, path[1]!));
    const t1 = normalize(sub(path[path.length - 1]!, path[path.length - 2]!));
    cap(b, rings[0]!, t0);
    cap(b, rings[rings.length - 1]!, t1);
  }
  return first;
}

/**
 * Prism from a closed 2D outline in the XY plane, extruded along Z from -depth/2 to
 * +depth/2. Side walls have hard edges.
 */
export function extrude(
  b: MeshBuilder,
  outline: readonly (readonly [number, number])[],
  depth: number,
): number {
  const first = b.vertexCount;
  const hz = depth / 2;
  const n = outline.length;
  const ccw = signedArea(outline) > 0;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = outline[i]!;
    const [x1, y1] = outline[(i + 1) % n]!;
    const a = b.vertex(x0, y0, -hz, 0, 0);
    const c = b.vertex(x1, y1, -hz, 1, 0);
    const d = b.vertex(x1, y1, hz, 1, 1);
    const e = b.vertex(x0, y0, hz, 0, 1);
    let nx = y1 - y0;
    let ny = -(x1 - x0);
    if (!ccw) {
      nx = -nx;
      ny = -ny;
    }
    const len = Math.hypot(nx, ny) || 1;
    for (const k of [a, c, d, e]) b.setNormal(k, nx / len, ny / len, 0);
    if (ccw) b.quad(a, c, d, e);
    else b.quad(a, e, d, c);
  }
  cap(
    b,
    outline.map(([x, y]) => vec3(x, y, hz)),
    vec3(0, 0, 1),
  );
  cap(
    b,
    outline.map(([x, y]) => vec3(x, y, -hz)),
    vec3(0, 0, -1),
  );
  return first;
}

function signedArea(outline: readonly (readonly [number, number])[]): number {
  let a = 0;
  for (let i = 0; i < outline.length; i++) {
    const [x0, y0] = outline[i]!;
    const [x1, y1] = outline[(i + 1) % outline.length]!;
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

// ---------------------------------------------------------------------------
// Small vector helpers.
// ---------------------------------------------------------------------------

export const sub = (a: Vec3, b: Vec3): Vec3 => vec3(a.x - b.x, a.y - b.y, a.z - b.z);
export const add = (a: Vec3, b: Vec3): Vec3 => vec3(a.x + b.x, a.y + b.y, a.z + b.z);
export const scale = (a: Vec3, s: number): Vec3 => vec3(a.x * s, a.y * s, a.z * s);
export const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: Vec3, b: Vec3): Vec3 =>
  vec3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
export const length = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);
export const normalize = (a: Vec3): Vec3 => {
  const l = length(a) || 1;
  return vec3(a.x / l, a.y / l, a.z / l);
};
export const lerpVec = (a: Vec3, b: Vec3, t: number): Vec3 =>
  vec3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);

/** Points along a quadratic Bezier (for sagging wires and bent bars). */
export function bezier(a: Vec3, control: Vec3, c: Vec3, segments: number): Vec3[] {
  const pts: Vec3[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const u = 1 - t;
    pts.push(
      vec3(
        u * u * a.x + 2 * u * t * control.x + t * t * c.x,
        u * u * a.y + 2 * u * t * control.y + t * t * c.y,
        u * u * a.z + 2 * u * t * control.z + t * t * c.z,
      ),
    );
  }
  return pts;
}
