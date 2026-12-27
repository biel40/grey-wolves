import type { CollisionProfile, CollisionZone, HullStation } from './collisionConfig.ts';
import { clamp } from './math.ts';

/**
 * Convex hull pieces and their contact test. Each hull is lofted from its cross-sections:
 * a pair of consecutive stations is one convex volume of twelve vertices, so tapered bows and
 * sterns keep their real shape. Contacts come from the separating axis test between volumes.
 * World buffers are reused; nothing here allocates once a hull has been compiled.
 */

const VERTS = 12;
const FACES = 8;
const EDGES = 4;
/** Values of one rigid piece in a pose vector: sink, pitch, roll, pivot, shift, yaw. */
export const PIECE_STRIDE = 6;
export const POSE_STRIDE = 3;
export const MAX_PIECES = 2;
export const POSE_SIZE = POSE_STRIDE + PIECE_STRIDE * MAX_PIECES;

/** A convex volume in hull coordinates. */
interface HullPart {
  readonly zone: CollisionZone | 'hull';
  /** Rigid piece that carries it (0 = connected hull or stern half, 1 = bow half). */
  readonly piece: number;
  readonly verts: Float64Array;
  readonly normals: Float64Array;
  readonly edges: Float64Array;
  /** Faces shared with the next volume along the hull never give a contact direction. */
  readonly innerAft: boolean;
  readonly innerFore: boolean;
}

export interface CompiledHull {
  readonly parts: readonly HullPart[];
  readonly pieces: number;
}

function writeStation(s: HullStation, out: Float64Array, at: number): void {
  const ring = [
    [s.deckHalfM, s.topM],
    [s.waistHalfM, s.waistM],
    [s.keelHalfM, s.keelM],
    [-s.keelHalfM, s.keelM],
    [-s.waistHalfM, s.waistM],
    [-s.deckHalfM, s.topM],
  ] as const;
  for (let i = 0; i < ring.length; i++) {
    out[at + i * 3] = ring[i]![0];
    out[at + i * 3 + 1] = ring[i]![1];
    out[at + i * 3 + 2] = s.z;
  }
}

/** Ring sides: upper starboard, lower starboard, bottom, lower port, upper port, deck. */
function writeFace(v: Float64Array, a: number, b: number, c: number, out: Float64Array, f: number) {
  const ux = v[b * 3]! - v[a * 3]!;
  const uy = v[b * 3 + 1]! - v[a * 3 + 1]!;
  const uz = v[b * 3 + 2]! - v[a * 3 + 2]!;
  const wx = v[c * 3]! - v[a * 3]!;
  const wy = v[c * 3 + 1]! - v[a * 3 + 1]!;
  const wz = v[c * 3 + 2]! - v[a * 3 + 2]!;
  let nx = uy * wz - uz * wy;
  let ny = uz * wx - ux * wz;
  let nz = ux * wy - uy * wx;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;
  let side = 0;
  for (let i = 0; i < VERTS; i++) {
    side +=
      (v[i * 3]! - v[a * 3]!) * nx +
      (v[i * 3 + 1]! - v[a * 3 + 1]!) * ny +
      (v[i * 3 + 2]! - v[a * 3 + 2]!) * nz;
  }
  const sign = side > 0 ? -1 : 1;
  out[f * 3] = nx * sign;
  out[f * 3 + 1] = ny * sign;
  out[f * 3 + 2] = nz * sign;
}

function makePart(
  zone: HullPart['zone'],
  aft: HullStation,
  fore: HullStation,
  piece: number,
  innerAft: boolean,
  innerFore: boolean,
): HullPart {
  const verts = new Float64Array(VERTS * 3);
  writeStation(aft, verts, 0);
  writeStation(fore, verts, 18);
  const normals = new Float64Array(FACES * 3);
  for (let i = 0; i < 6; i++) writeFace(verts, i, (i + 1) % 6, i + 6, normals, i);
  normals[6 * 3 + 2] = -1;
  normals[7 * 3 + 2] = 1;
  const edges = new Float64Array(EDGES * 3);
  edges[0] = 1;
  edges[4] = 1;
  // Waterline edges, starboard and port.
  for (let k = 0; k < 2; k++) {
    const i = k === 0 ? 1 : 4;
    const dx = verts[(i + 6) * 3]! - verts[i * 3]!;
    const dy = verts[(i + 6) * 3 + 1]! - verts[i * 3 + 1]!;
    const dz = verts[(i + 6) * 3 + 2]! - verts[i * 3 + 2]!;
    const len = Math.hypot(dx, dy, dz) || 1;
    edges[(2 + k) * 3] = dx / len;
    edges[(2 + k) * 3 + 1] = dy / len;
    edges[(2 + k) * 3 + 2] = dz / len;
  }
  return { zone, piece, verts, normals, edges, innerAft, innerFore };
}

function stationAt(aft: HullStation, fore: HullStation, z: number): HullStation {
  const t = clamp((z - aft.z) / Math.max(1e-6, fore.z - aft.z), 0, 1);
  const mix = (a: number, b: number): number => a + (b - a) * t;
  return {
    z,
    topM: mix(aft.topM, fore.topM),
    deckHalfM: mix(aft.deckHalfM, fore.deckHalfM),
    waistM: mix(aft.waistM, fore.waistM),
    waistHalfM: mix(aft.waistHalfM, fore.waistHalfM),
    keelM: mix(aft.keelM, fore.keelM),
    keelHalfM: mix(aft.keelHalfM, fore.keelHalfM),
  };
}

const compiled = new Map<string, CompiledHull>();

/** Volumes of a hull, split at `breakZ` when its girder has failed. Cached per class and seam. */
export function compileHull(profile: CollisionProfile, breakZ: number | null): CompiledHull {
  const key = breakZ === null ? profile.id : `${profile.id}@${breakZ}`;
  const known = compiled.get(key);
  if (known) return known;
  const parts: HullPart[] = [];
  const add = (
    zone: HullPart['zone'],
    aft: HullStation,
    fore: HullStation,
    innerAft: boolean,
    innerFore: boolean,
  ): void => {
    if (breakZ !== null && breakZ > aft.z + 0.05 && breakZ < fore.z - 0.05) {
      const cut = stationAt(aft, fore, breakZ);
      parts.push(makePart(zone, aft, cut, 0, innerAft, false));
      parts.push(makePart(zone, cut, fore, 1, false, innerFore));
      return;
    }
    const piece = breakZ !== null && (aft.z + fore.z) / 2 > breakZ ? 1 : 0;
    parts.push(makePart(zone, aft, fore, piece, innerAft, innerFore));
  };
  const s = profile.stations;
  for (let i = 0; i + 1 < s.length; i++) {
    add('hull', s[i]!, s[i + 1]!, i > 0, i + 2 < s.length);
  }
  for (const b of profile.blocks) add(b.zone, b.aft, b.fore, false, false);
  const hull = { parts, pieces: breakZ === null ? 1 : 2 };
  compiled.set(key, hull);
  return hull;
}

/** Rotation (columns: starboard, up, forward) and pivot of one rigid piece in the world. */
export interface PieceFrame {
  readonly m: Float64Array;
  x: number;
  y: number;
  z: number;
  pivotZ: number;
}

/** World geometry of one hull at one instant. */
export class HullShape {
  hull: CompiledHull;
  readonly frames: readonly PieceFrame[] = Array.from({ length: MAX_PIECES }, () => ({
    m: new Float64Array(9),
    x: 0,
    y: 0,
    z: 0,
    pivotZ: 0,
  }));
  #verts = new Float64Array(0);
  #normals = new Float64Array(0);
  #edges = new Float64Array(0);
  /** Per part: min x, y, z, max x, y, z. */
  #bounds = new Float64Array(0);

  constructor(hull: CompiledHull) {
    this.hull = hull;
    this.setHull(hull);
  }

  setHull(hull: CompiledHull): void {
    this.hull = hull;
    const n = hull.parts.length;
    if (this.#bounds.length < n * 6) {
      this.#verts = new Float64Array(n * VERTS * 3);
      this.#normals = new Float64Array(n * FACES * 3);
      this.#edges = new Float64Array(n * EDGES * 3);
      this.#bounds = new Float64Array(n * 6);
    }
  }

  get verts(): Float64Array {
    return this.#verts;
  }

  get normals(): Float64Array {
    return this.#normals;
  }

  get edges(): Float64Array {
    return this.#edges;
  }

  get bounds(): Float64Array {
    return this.#bounds;
  }

  /** Places the hull. Pitch is positive bow down, roll positive starboard down. */
  place(pose: Float64Array): void {
    const heading = pose[2]!;
    const sinH = Math.sin(heading);
    const cosH = Math.cos(heading);
    for (let p = 0; p < this.hull.pieces; p++) {
      const at = POSE_STRIDE + p * PIECE_STRIDE;
      const pitch = pose[at + 1]!;
      const roll = pose[at + 2]!;
      const pivotZ = pose[at + 3]!;
      const arm = pivotZ + pose[at + 4]!;
      const yaw = heading + pose[at + 5]!;
      const sY = Math.sin(yaw);
      const cY = Math.cos(yaw);
      const sP = Math.sin(pitch);
      const cP = Math.cos(pitch);
      const sR = Math.sin(roll);
      const cR = Math.cos(roll);
      const f = this.frames[p]!;
      f.x = pose[0]! + sinH * arm;
      f.y = -pose[at]!;
      f.z = pose[1]! + cosH * arm;
      f.pivotZ = pivotZ;
      const m = f.m;
      m[0] = cR * cY - sR * sP * sY;
      m[1] = -sR * cP;
      m[2] = -cR * sY - sR * sP * cY;
      m[3] = sR * cY + cR * sP * sY;
      m[4] = cR * cP;
      m[5] = -sR * sY + cR * sP * cY;
      m[6] = cP * sY;
      m[7] = -sP;
      m[8] = cP * cY;
    }
    const parts = this.hull.parts;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      const f = this.frames[part.piece]!;
      const m = f.m;
      const b = i * 6;
      const bounds = this.#bounds;
      bounds[b] = bounds[b + 1] = bounds[b + 2] = Infinity;
      bounds[b + 3] = bounds[b + 4] = bounds[b + 5] = -Infinity;
      for (let k = 0; k < VERTS; k++) {
        const lx = part.verts[k * 3]!;
        const ly = part.verts[k * 3 + 1]!;
        const lz = part.verts[k * 3 + 2]! - f.pivotZ;
        const at = (i * VERTS + k) * 3;
        const x = f.x + m[0]! * lx + m[3]! * ly + m[6]! * lz;
        const y = f.y + m[1]! * lx + m[4]! * ly + m[7]! * lz;
        const z = f.z + m[2]! * lx + m[5]! * ly + m[8]! * lz;
        this.#verts[at] = x;
        this.#verts[at + 1] = y;
        this.#verts[at + 2] = z;
        if (x < bounds[b]!) bounds[b] = x;
        if (y < bounds[b + 1]!) bounds[b + 1] = y;
        if (z < bounds[b + 2]!) bounds[b + 2] = z;
        if (x > bounds[b + 3]!) bounds[b + 3] = x;
        if (y > bounds[b + 4]!) bounds[b + 4] = y;
        if (z > bounds[b + 5]!) bounds[b + 5] = z;
      }
      rotate(m, part.normals, FACES, this.#normals, i * FACES * 3);
      rotate(m, part.edges, EDGES, this.#edges, i * EDGES * 3);
    }
  }

  /** World point to hull coordinates of the piece that carries it. */
  toLocal(piece: number, x: number, y: number, z: number, out: Float64Array): void {
    const f = this.frames[piece]!;
    const m = f.m;
    const dx = x - f.x;
    const dy = y - f.y;
    const dz = z - f.z;
    out[0] = m[0]! * dx + m[1]! * dy + m[2]! * dz;
    out[1] = m[3]! * dx + m[4]! * dy + m[5]! * dz;
    out[2] = m[6]! * dx + m[7]! * dy + m[8]! * dz + f.pivotZ;
  }
}

function rotate(
  m: Float64Array,
  from: Float64Array,
  count: number,
  to: Float64Array,
  at: number,
): void {
  for (let i = 0; i < count; i++) {
    const x = from[i * 3]!;
    const y = from[i * 3 + 1]!;
    const z = from[i * 3 + 2]!;
    to[at + i * 3] = m[0]! * x + m[3]! * y + m[6]! * z;
    to[at + i * 3 + 1] = m[1]! * x + m[4]! * y + m[7]! * z;
    to[at + i * 3 + 2] = m[2]! * x + m[5]! * y + m[8]! * z;
  }
}

/** Contact between two hulls: direction from A to B, deepest overlap and mean contact point. */
export interface HullContact {
  nx: number;
  ny: number;
  nz: number;
  depthM: number;
  x: number;
  y: number;
  z: number;
  partA: number;
  partB: number;
}

export function createHullContact(): HullContact {
  return { nx: 0, ny: 0, nz: 1, depthM: 0, x: 0, y: 0, z: 0, partA: 0, partB: 0 };
}

const range = new Float64Array(2);
const span = new Float64Array(2);
const axis = { x: 0, y: 0, z: 0, depth: 0 };
const point = { x: 0, y: 0, z: 0 };
/** Vertices this close to the touching plane belong to the contact area, m. */
const FEATURE_TOLERANCE_M = 0.2;
const MAX_CONTACTS = 24;
const found = new Float64Array(MAX_CONTACTS * 7);

function project(v: Float64Array, at: number, x: number, y: number, z: number, out: Float64Array) {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < VERTS; i++) {
    const d = v[at + i * 3]! * x + v[at + i * 3 + 1]! * y + v[at + i * 3 + 2]! * z;
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  out[0] = lo;
  out[1] = hi;
}

/** Tests one direction. Returns false when it separates the volumes. */
function testAxis(
  a: Float64Array,
  atA: number,
  b: Float64Array,
  atB: number,
  x: number,
  y: number,
  z: number,
  candidate: boolean,
): boolean {
  project(a, atA, x, y, z, range);
  project(b, atB, x, y, z, span);
  const forward = range[1]! - span[0]!;
  const backward = span[1]! - range[0]!;
  if (forward <= 0 || backward <= 0) return false;
  if (!candidate) return true;
  if (forward <= backward) {
    if (forward < axis.depth) {
      axis.depth = forward;
      axis.x = x;
      axis.y = y;
      axis.z = z;
    }
  } else if (backward < axis.depth) {
    axis.depth = backward;
    axis.x = -x;
    axis.y = -y;
    axis.z = -z;
  }
  return true;
}

function testFaces(a: HullShape, i: number, b: HullShape, j: number, of: HullShape, k: number) {
  const part = of.hull.parts[k]!;
  const n = of.normals;
  for (let f = 0; f < FACES; f++) {
    const at = (k * FACES + f) * 3;
    const inner = (f === 6 && part.innerAft) || (f === 7 && part.innerFore);
    if (
      !testAxis(
        a.verts,
        i * VERTS * 3,
        b.verts,
        j * VERTS * 3,
        n[at]!,
        n[at + 1]!,
        n[at + 2]!,
        !inner,
      )
    ) {
      return false;
    }
  }
  return true;
}

function overlapParts(a: HullShape, i: number, b: HullShape, j: number): boolean {
  axis.depth = Infinity;
  if (!testFaces(a, i, b, j, a, i) || !testFaces(a, i, b, j, b, j)) return false;
  for (let p = 0; p < EDGES; p++) {
    const ea = (i * EDGES + p) * 3;
    for (let q = 0; q < EDGES; q++) {
      const eb = (j * EDGES + q) * 3;
      const x = a.edges[ea + 1]! * b.edges[eb + 2]! - a.edges[ea + 2]! * b.edges[eb + 1]!;
      const y = a.edges[ea + 2]! * b.edges[eb]! - a.edges[ea]! * b.edges[eb + 2]!;
      const z = a.edges[ea]! * b.edges[eb + 1]! - a.edges[ea + 1]! * b.edges[eb]!;
      const len = Math.hypot(x, y, z);
      if (len < 0.05) continue;
      if (
        !testAxis(a.verts, i * VERTS * 3, b.verts, j * VERTS * 3, x / len, y / len, z / len, true)
      ) {
        return false;
      }
    }
  }
  return axis.depth < Infinity;
}

/** Interval, along `t`, of the vertices that touch the contact plane. */
function featureSpan(
  v: Float64Array,
  at: number,
  side: number,
  tx: number,
  ty: number,
  tz: number,
  out: Float64Array,
): void {
  let extreme = -Infinity;
  for (let i = 0; i < VERTS; i++) {
    const d =
      side * (v[at + i * 3]! * axis.x + v[at + i * 3 + 1]! * axis.y + v[at + i * 3 + 2]! * axis.z);
    if (d > extreme) extreme = d;
  }
  const limit = extreme - axis.depth - FEATURE_TOLERANCE_M;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < VERTS; i++) {
    const x = v[at + i * 3]!;
    const y = v[at + i * 3 + 1]!;
    const z = v[at + i * 3 + 2]!;
    if (side * (x * axis.x + y * axis.y + z * axis.z) < limit) continue;
    const t = x * tx + y * ty + z * tz;
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  }
  out[0] = lo;
  out[1] = hi;
}

/** Centre of the area both volumes share along `t`. */
function sharedCentre(
  a: Float64Array,
  atA: number,
  b: Float64Array,
  atB: number,
  tx: number,
  ty: number,
  tz: number,
): number {
  featureSpan(a, atA, 1, tx, ty, tz, range);
  featureSpan(b, atB, -1, tx, ty, tz, span);
  return (Math.max(range[0]!, span[0]!) + Math.min(range[1]!, span[1]!)) / 2;
}

function locateContact(a: HullShape, i: number, b: HullShape, j: number): void {
  const atA = i * VERTS * 3;
  const atB = j * VERTS * 3;
  // First tangent: horizontal along the contact plane, or A's hull line under a flat keel.
  let tx = axis.z;
  let ty = 0;
  let tz = -axis.x;
  let len = Math.hypot(tx, tz);
  if (len < 0.3) {
    const m = a.frames[a.hull.parts[i]!.piece]!.m;
    const along = m[6]! * axis.x + m[7]! * axis.y + m[8]! * axis.z;
    tx = m[6]! - along * axis.x;
    ty = m[7]! - along * axis.y;
    tz = m[8]! - along * axis.z;
    len = Math.hypot(tx, ty, tz) || 1;
  }
  tx /= len;
  ty /= len;
  tz /= len;
  const sx = axis.y * tz - axis.z * ty;
  const sy = axis.z * tx - axis.x * tz;
  const sz = axis.x * ty - axis.y * tx;
  const t = sharedCentre(a.verts, atA, b.verts, atB, tx, ty, tz);
  const s = sharedCentre(a.verts, atA, b.verts, atB, sx, sy, sz);
  project(a.verts, atA, axis.x, axis.y, axis.z, range);
  const n = range[1]! - axis.depth / 2;
  point.x = axis.x * n + tx * t + sx * s;
  point.y = axis.y * n + ty * t + sy * s;
  point.z = axis.z * n + tz * t + sz * s;
}

/** First contact manifold between two placed hulls, reduced to one representative point. */
export function collideHulls(a: HullShape, b: HullShape, out: HullContact): boolean {
  let count = 0;
  let deepest = -1;
  const ba = a.bounds;
  const bb = b.bounds;
  for (let i = 0; i < a.hull.parts.length; i++) {
    const p = i * 6;
    for (let j = 0; j < b.hull.parts.length; j++) {
      const q = j * 6;
      if (
        ba[p]! > bb[q + 3]! ||
        ba[p + 3]! < bb[q]! ||
        ba[p + 1]! > bb[q + 4]! ||
        ba[p + 4]! < bb[q + 1]! ||
        ba[p + 2]! > bb[q + 5]! ||
        ba[p + 5]! < bb[q + 2]! ||
        count >= MAX_CONTACTS ||
        !overlapParts(a, i, b, j)
      ) {
        continue;
      }
      locateContact(a, i, b, j);
      const at = count * 7;
      found[at] = axis.x;
      found[at + 1] = axis.y;
      found[at + 2] = axis.z;
      found[at + 3] = axis.depth;
      found[at + 4] = point.x;
      found[at + 5] = point.y;
      found[at + 6] = point.z;
      if (deepest < 0 || axis.depth > found[deepest * 7 + 3]!) {
        deepest = count;
        out.partA = i;
        out.partB = j;
      }
      count++;
    }
  }
  if (deepest < 0) return false;
  const d = deepest * 7;
  out.nx = found[d]!;
  out.ny = found[d + 1]!;
  out.nz = found[d + 2]!;
  out.depthM = found[d + 3]!;
  let weight = 0;
  out.x = out.y = out.z = 0;
  for (let i = 0; i < count; i++) {
    const at = i * 7;
    const facing = found[at]! * out.nx + found[at + 1]! * out.ny + found[at + 2]! * out.nz;
    if (facing < 0.85) continue;
    const w = found[at + 3]!;
    weight += w;
    out.x += found[at + 4]! * w;
    out.y += found[at + 5]! * w;
    out.z += found[at + 6]! * w;
  }
  out.x /= weight;
  out.y /= weight;
  out.z /= weight;
  return true;
}
