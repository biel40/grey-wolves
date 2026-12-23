/**
 * Pure TypeScript analytical 3D collision math for camera spheres against oriented boxes
 * (OBB) and capsules. Zero Babylon imports and zero per-call heap allocations.
 */

import type {
  LocalCapsuleSpec,
  LocalObbSpec,
  VesselColliderGroup,
  WorldAccessPoint,
  WorldCapsule,
  WorldObb,
} from './types.ts';

/** Mutable contact output written by sphere-overlap queries. */
export interface OverlapResult {
  hit: boolean;
  /** Positive overlap depth (m) to push the sphere clear along the outward normal. */
  depth: number;
  nx: number;
  ny: number;
  nz: number;
}

/** Mutable hit output written by continuous swept-sphere queries. */
export interface SweepResult {
  hit: boolean;
  /** Fraction in [0, 1] along segment A -> B where the sphere first contacts the shape. */
  t: number;
  nx: number;
  ny: number;
  nz: number;
}

const EPS = 1e-9;

/**
 * Syncs a world-space OBB from a local spec and a Babylon row-major 4x4 world matrix `m`.
 * Supports translation, rotation (pitch/roll/yaw/list/trim), non-uniform scaling and optional
 * local funnel rake. Allocation-free.
 */
export function syncObbFromMatrix(spec: LocalObbSpec, m: ArrayLike<number>, out: WorldObb): void {
  const m0 = m[0] ?? 1;
  const m1 = m[1] ?? 0;
  const m2 = m[2] ?? 0;
  const m4 = m[4] ?? 0;
  const m5 = m[5] ?? 1;
  const m6 = m[6] ?? 0;
  const m8 = m[8] ?? 0;
  const m9 = m[9] ?? 0;
  const m10 = m[10] ?? 1;
  const m12 = m[12] ?? 0;
  const m13 = m[13] ?? 0;
  const m14 = m[14] ?? 0;

  out.cx = spec.cx * m0 + spec.cy * m4 + spec.cz * m8 + m12;
  out.cy = spec.cx * m1 + spec.cy * m5 + spec.cz * m9 + m13;
  out.cz = spec.cx * m2 + spec.cy * m6 + spec.cz * m10 + m14;

  const rake = spec.rakeRad ?? 0;
  const r0x = m0;
  const r0y = m1;
  const r0z = m2;
  let r1x = m4;
  let r1y = m5;
  let r1z = m6;
  let r2x = m8;
  let r2y = m9;
  let r2z = m10;

  if (rake !== 0) {
    // Local tilted Y = (0, cos(rake), -sin(rake)), Z = (0, sin(rake), cos(rake)).
    const c = Math.cos(rake);
    const s = Math.sin(rake);
    r1x = c * m4 - s * m8;
    r1y = c * m5 - s * m9;
    r1z = c * m6 - s * m10;
    r2x = s * m4 + c * m8;
    r2y = s * m5 + c * m9;
    r2z = s * m6 + c * m10;
  }

  const sx = Math.hypot(r0x, r0y, r0z);
  const sy = Math.hypot(r1x, r1y, r1z);
  const sz = Math.hypot(r2x, r2y, r2z);

  if (sx > EPS) {
    const inv = 1 / sx;
    out.ux = r0x * inv;
    out.uy = r0y * inv;
    out.uz = r0z * inv;
  } else {
    out.ux = 1;
    out.uy = 0;
    out.uz = 0;
  }
  if (sy > EPS) {
    const inv = 1 / sy;
    out.vx = r1x * inv;
    out.vy = r1y * inv;
    out.vz = r1z * inv;
  } else {
    out.vx = 0;
    out.vy = 1;
    out.vz = 0;
  }
  if (sz > EPS) {
    const inv = 1 / sz;
    out.wx = r2x * inv;
    out.wy = r2y * inv;
    out.wz = r2z * inv;
  } else {
    out.wx = 0;
    out.wy = 0;
    out.wz = 1;
  }

  out.hx = spec.hx * (sx > EPS ? sx : 1);
  out.hy = spec.hy * (sy > EPS ? sy : 1);
  out.hz = spec.hz * (sz > EPS ? sz : 1);
  out.boundR = Math.hypot(out.hx, out.hy, out.hz);
}

/**
 * Syncs a world-space capsule from a local spec and a Babylon row-major 4x4 world matrix `m`.
 * Allocation-free.
 */
export function syncCapsuleFromMatrix(
  spec: LocalCapsuleSpec,
  m: ArrayLike<number>,
  out: WorldCapsule,
): void {
  const m0 = m[0] ?? 1;
  const m1 = m[1] ?? 0;
  const m2 = m[2] ?? 0;
  const m4 = m[4] ?? 0;
  const m5 = m[5] ?? 1;
  const m6 = m[6] ?? 0;
  const m8 = m[8] ?? 0;
  const m9 = m[9] ?? 0;
  const m10 = m[10] ?? 1;
  const m12 = m[12] ?? 0;
  const m13 = m[13] ?? 0;
  const m14 = m[14] ?? 0;

  out.ax = spec.ax * m0 + spec.ay * m4 + spec.az * m8 + m12;
  out.ay = spec.ax * m1 + spec.ay * m5 + spec.az * m9 + m13;
  out.az = spec.ax * m2 + spec.ay * m6 + spec.az * m10 + m14;

  out.bx = spec.bx * m0 + spec.by * m4 + spec.bz * m8 + m12;
  out.by = spec.bx * m1 + spec.by * m5 + spec.bz * m9 + m13;
  out.bz = spec.bx * m2 + spec.by * m6 + spec.bz * m10 + m14;

  const sx = Math.hypot(m0, m1, m2);
  const sz = Math.hypot(m8, m9, m10);
  const radScale = Math.max(sx, sz);
  out.radiusM = spec.radiusM * (radScale > EPS ? radScale : 1);

  out.cx = (out.ax + out.bx) * 0.5;
  out.cy = (out.ay + out.by) * 0.5;
  out.cz = (out.az + out.bz) * 0.5;
  out.boundR = Math.hypot(out.bx - out.ax, out.by - out.ay, out.bz - out.az) * 0.5 + out.radiusM;
}

/** Syncs an interior access point's exterior world coordinates from the host matrix. */
export function syncAccessPointFromMatrix(ap: WorldAccessPoint, m: ArrayLike<number>): void {
  const s = ap.spec;
  ap.worldX =
    s.exteriorLocalX * (m[0] ?? 1) +
    s.exteriorLocalY * (m[4] ?? 0) +
    s.exteriorLocalZ * (m[8] ?? 0) +
    (m[12] ?? 0);
  ap.worldY =
    s.exteriorLocalX * (m[1] ?? 0) +
    s.exteriorLocalY * (m[5] ?? 1) +
    s.exteriorLocalZ * (m[9] ?? 0) +
    (m[13] ?? 0);
  ap.worldZ =
    s.exteriorLocalX * (m[2] ?? 0) +
    s.exteriorLocalY * (m[6] ?? 0) +
    s.exteriorLocalZ * (m[10] ?? 1) +
    (m[14] ?? 0);
}

/** Recomputes a vessel group's world broadphase bounding sphere from its active shapes. */
export function updateGroupBounds(group: VesselColliderGroup, paddingM: number): void {
  const shapes = group.shapes;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let count = 0;

  for (let i = 0; i < shapes.length; i++) {
    const sh = shapes[i];
    if (!sh || !sh.enabled) continue;
    count++;
    const r = sh.boundR;
    if (sh.cx - r < minX) minX = sh.cx - r;
    if (sh.cy - r < minY) minY = sh.cy - r;
    if (sh.cz - r < minZ) minZ = sh.cz - r;
    if (sh.cx + r > maxX) maxX = sh.cx + r;
    if (sh.cy + r > maxY) maxY = sh.cy + r;
    if (sh.cz + r > maxZ) maxZ = sh.cz + r;
  }

  if (count === 0) {
    group.boundCenterX = 0;
    group.boundCenterY = 0;
    group.boundCenterZ = 0;
    group.boundRadiusM = 0;
    return;
  }

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  let maxDist = 0;
  for (let i = 0; i < shapes.length; i++) {
    const sh = shapes[i];
    if (!sh || !sh.enabled) continue;
    const d = Math.hypot(sh.cx - cx, sh.cy - cy, sh.cz - cz) + sh.boundR;
    if (d > maxDist) maxDist = d;
  }
  group.boundCenterX = cx;
  group.boundCenterY = cy;
  group.boundCenterZ = cz;
  group.boundRadiusM = maxDist + paddingM;
}

/** Fast broadphase check: does segment A -> B come within `radius` of sphere (cx, cy, cz, r)? */
export function segmentIntersectsSphere(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const lenSq = dx * dx + dy * dy + dz * dz;
  let t = 0;
  if (lenSq > 1e-12) {
    t = ((cx - ax) * dx + (cy - ay) * dy + (cz - az) * dz) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const px = ax + dx * t - cx;
  const py = ay + dy * t - cy;
  const pz = az + dz * t - cz;
  return px * px + py * py + pz * pz <= radius * radius;
}

/**
 * Exact sphere vs OBB overlap query. Handles both grazing exterior overlap and deep
 * interior penetration (pushing out through the nearest face). Allocation-free.
 */
export function sphereVsObb(
  px: number,
  py: number,
  pz: number,
  radius: number,
  obb: WorldObb,
  out: OverlapResult,
): boolean {
  const dx = px - obb.cx;
  const dy = py - obb.cy;
  const dz = pz - obb.cz;
  const maxR = obb.boundR + radius;
  if (dx * dx + dy * dy + dz * dz > maxR * maxR) {
    out.hit = false;
    return false;
  }

  const lx = dx * obb.ux + dy * obb.uy + dz * obb.uz;
  const ly = dx * obb.vx + dy * obb.vy + dz * obb.vz;
  const lz = dx * obb.wx + dy * obb.wy + dz * obb.wz;

  const qx = lx < -obb.hx ? -obb.hx : lx > obb.hx ? obb.hx : lx;
  const qy = ly < -obb.hy ? -obb.hy : ly > obb.hy ? obb.hy : ly;
  const qz = lz < -obb.hz ? -obb.hz : lz > obb.hz ? obb.hz : lz;

  const ox = lx - qx;
  const oy = ly - qy;
  const oz = lz - qz;
  const distSq = ox * ox + oy * oy + oz * oz;

  if (distSq > 1e-12) {
    if (distSq >= radius * radius) {
      out.hit = false;
      return false;
    }
    const dist = Math.sqrt(distSq);
    const inv = 1 / dist;
    const lnx = ox * inv;
    const lny = oy * inv;
    const lnz = oz * inv;
    out.hit = true;
    out.depth = radius - dist;
    out.nx = lnx * obb.ux + lny * obb.vx + lnz * obb.wx;
    out.ny = lnx * obb.uy + lny * obb.vy + lnz * obb.wy;
    out.nz = lnx * obb.uz + lny * obb.vz + lnz * obb.wz;
    return true;
  }

  // Sphere center is inside (or directly on) the OBB: push out through the nearest face.
  const penX = obb.hx - Math.abs(lx);
  const penY = obb.hy - Math.abs(ly);
  const penZ = obb.hz - Math.abs(lz);

  let lnx = 0;
  let lny = 0;
  let lnz = 0;
  let minPen = penY;
  if (penX < minPen && penX <= penZ) {
    minPen = penX;
    lnx = lx >= 0 ? 1 : -1;
  } else if (penZ < minPen) {
    minPen = penZ;
    lnz = lz >= 0 ? 1 : -1;
  } else {
    // Prefer pushing upward (+Y) when equidistant or centered vertically.
    lny = ly >= -1e-4 ? 1 : -1;
  }

  out.hit = true;
  out.depth = minPen + radius;
  out.nx = lnx * obb.ux + lny * obb.vx + lnz * obb.wx;
  out.ny = lnx * obb.uy + lny * obb.vy + lnz * obb.wy;
  out.nz = lnx * obb.uz + lny * obb.vz + lnz * obb.wz;
  return true;
}

/** Exact sphere vs capsule overlap query. Allocation-free. */
export function sphereVsCapsule(
  px: number,
  py: number,
  pz: number,
  radius: number,
  cap: WorldCapsule,
  out: OverlapResult,
): boolean {
  const sumR = cap.radiusM + radius;
  const maxR = cap.boundR + radius;
  const mdx = px - cap.cx;
  const mdy = py - cap.cy;
  const mdz = pz - cap.cz;
  if (mdx * mdx + mdy * mdy + mdz * mdz > maxR * maxR) {
    out.hit = false;
    return false;
  }

  const abx = cap.bx - cap.ax;
  const aby = cap.by - cap.ay;
  const abz = cap.bz - cap.az;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  let t = 0;
  if (abLenSq > 1e-12) {
    t = ((px - cap.ax) * abx + (py - cap.ay) * aby + (pz - cap.az) * abz) / abLenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const qx = cap.ax + abx * t;
  const qy = cap.ay + aby * t;
  const qz = cap.az + abz * t;
  const ox = px - qx;
  const oy = py - qy;
  const oz = pz - qz;
  const distSq = ox * ox + oy * oy + oz * oz;

  if (distSq >= sumR * sumR) {
    out.hit = false;
    return false;
  }
  if (distSq > 1e-12) {
    const dist = Math.sqrt(distSq);
    const inv = 1 / dist;
    out.hit = true;
    out.depth = sumR - dist;
    out.nx = ox * inv;
    out.ny = oy * inv;
    out.nz = oz * inv;
    return true;
  }

  // Center lies on the capsule axis: pick a deterministic perpendicular outward axis.
  if (Math.abs(aby) >= Math.abs(abx) && Math.abs(aby) >= Math.abs(abz)) {
    out.nx = 1;
    out.ny = 0;
    out.nz = 0;
  } else {
    out.nx = 0;
    out.ny = 1;
    out.nz = 0;
  }
  out.hit = true;
  out.depth = sumR;
  return true;
}

const SCRATCH_OVERLAP: OverlapResult = { hit: false, depth: 0, nx: 0, ny: 1, nz: 0 };

/**
 * Exact continuous swept sphere (radius `r`, segment `A -> B`) vs OBB.
 *
 * Transforms into OBB local space, rejects via expanded-AABB slab test, returns immediately
 * on direct flat-face hits, and resolves rounded edge-cylinder / corner-sphere hits exactly
 * in Voronoi edge/corner regions so camera sliding around edges is smooth and snag-free.
 * Allocation-free.
 */
export function sweptSphereVsObb(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  radius: number,
  obb: WorldObb,
  out: SweepResult,
): boolean {
  if (
    !segmentIntersectsSphere(ax, ay, az, bx, by, bz, obb.cx, obb.cy, obb.cz, obb.boundR + radius)
  ) {
    out.hit = false;
    return false;
  }

  // Check t = 0 overlap first.
  if (sphereVsObb(ax, ay, az, radius, obb, SCRATCH_OVERLAP)) {
    out.hit = true;
    out.t = 0;
    out.nx = SCRATCH_OVERLAP.nx;
    out.ny = SCRATCH_OVERLAP.ny;
    out.nz = SCRATCH_OVERLAP.nz;
    return true;
  }

  // Transform segment endpoints into OBB local space.
  const dax = ax - obb.cx;
  const day = ay - obb.cy;
  const daz = az - obb.cz;
  const lax = dax * obb.ux + day * obb.uy + daz * obb.uz;
  const lay = dax * obb.vx + day * obb.vy + daz * obb.vz;
  const laz = dax * obb.wx + day * obb.wy + daz * obb.wz;

  const dbx = bx - obb.cx;
  const dby = by - obb.cy;
  const dbz = bz - obb.cz;
  const lbx = dbx * obb.ux + dby * obb.uy + dbz * obb.uz;
  const lby = dbx * obb.vx + dby * obb.vy + dbz * obb.vz;
  const lbz = dbx * obb.wx + dby * obb.wy + dbz * obb.wz;

  const dx = lbx - lax;
  const dy = lby - lay;
  const dz = lbz - laz;

  const hx = obb.hx;
  const hy = obb.hy;
  const hz = obb.hz;
  const ex = hx + radius;
  const ey = hy + radius;
  const ez = hz + radius;

  // Slab test against expanded AABB [-ex..ex, -ey..ey, -ez..ez].
  let tMin = 0;
  let tMax = 1;
  let hitAxis = -1;
  let hitSign = 0;

  // X slab
  if (Math.abs(dx) < EPS) {
    if (lax < -ex || lax > ex) {
      out.hit = false;
      return false;
    }
  } else {
    const inv = 1 / dx;
    let t1 = (-ex - lax) * inv;
    let t2 = (ex - lax) * inv;
    let s = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitAxis = 0;
      hitSign = s;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) {
      out.hit = false;
      return false;
    }
  }

  // Y slab
  if (Math.abs(dy) < EPS) {
    if (lay < -ey || lay > ey) {
      out.hit = false;
      return false;
    }
  } else {
    const inv = 1 / dy;
    let t1 = (-ey - lay) * inv;
    let t2 = (ey - lay) * inv;
    let s = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitAxis = 1;
      hitSign = s;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) {
      out.hit = false;
      return false;
    }
  }

  // Z slab
  if (Math.abs(dz) < EPS) {
    if (laz < -ez || laz > ez) {
      out.hit = false;
      return false;
    }
  } else {
    const inv = 1 / dz;
    let t1 = (-ez - laz) * inv;
    let t2 = (ez - laz) * inv;
    let s = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitAxis = 2;
      hitSign = s;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) {
      out.hit = false;
      return false;
    }
  }

  // Entry point on the expanded AABB.
  const px = lax + dx * tMin;
  const py = lay + dy * tMin;
  const pz = laz + dz * tMin;

  const outX = Math.abs(px) > hx + 1e-6;
  const outY = Math.abs(py) > hy + 1e-6;
  const outZ = Math.abs(pz) > hz + 1e-6;
  const outCount = (outX ? 1 : 0) + (outY ? 1 : 0) + (outZ ? 1 : 0);

  // Fast path: direct hit on one of the 6 flat faces (not in a rounded edge/corner zone).
  if (outCount <= 1 && hitAxis >= 0) {
    let lnx = 0;
    let lny = 0;
    let lnz = 0;
    if (hitAxis === 0) lnx = hitSign;
    else if (hitAxis === 1) lny = hitSign;
    else lnz = hitSign;

    out.hit = true;
    out.t = tMin;
    out.nx = lnx * obb.ux + lny * obb.vx + lnz * obb.wx;
    out.ny = lnx * obb.uy + lny * obb.vy + lnz * obb.wy;
    out.nz = lnx * obb.uz + lny * obb.vz + lnz * obb.wz;
    return true;
  }

  // Exact rounded-box boundary check (Voronoi edge/corner region): test the incoming faces,
  // 12 edge cylinders (radius r) and 8 corner spheres (radius r) for the earliest hit in [0, 1].
  let bestT = Number.POSITIVE_INFINITY;
  let bestNx = 0;
  let bestNy = 0;
  let bestNz = 0;
  const rSq = radius * radius;
  const invR = radius > EPS ? 1 / radius : 1;

  // 1. Incoming flat faces.
  if (dx < -EPS) {
    const t = (ex - lax) / dx;
    if (t >= 0 && t <= 1 && t < bestT) {
      const y = lay + dy * t;
      const z = laz + dz * t;
      if (Math.abs(y) <= hy && Math.abs(z) <= hz) {
        bestT = t;
        bestNx = 1;
        bestNy = 0;
        bestNz = 0;
      }
    }
  } else if (dx > EPS) {
    const t = (-ex - lax) / dx;
    if (t >= 0 && t <= 1 && t < bestT) {
      const y = lay + dy * t;
      const z = laz + dz * t;
      if (Math.abs(y) <= hy && Math.abs(z) <= hz) {
        bestT = t;
        bestNx = -1;
        bestNy = 0;
        bestNz = 0;
      }
    }
  }
  if (dy < -EPS) {
    const t = (ey - lay) / dy;
    if (t >= 0 && t <= 1 && t < bestT) {
      const x = lax + dx * t;
      const z = laz + dz * t;
      if (Math.abs(x) <= hx && Math.abs(z) <= hz) {
        bestT = t;
        bestNx = 0;
        bestNy = 1;
        bestNz = 0;
      }
    }
  } else if (dy > EPS) {
    const t = (-ey - lay) / dy;
    if (t >= 0 && t <= 1 && t < bestT) {
      const x = lax + dx * t;
      const z = laz + dz * t;
      if (Math.abs(x) <= hx && Math.abs(z) <= hz) {
        bestT = t;
        bestNx = 0;
        bestNy = -1;
        bestNz = 0;
      }
    }
  }
  if (dz < -EPS) {
    const t = (ez - laz) / dz;
    if (t >= 0 && t <= 1 && t < bestT) {
      const x = lax + dx * t;
      const y = lay + dy * t;
      if (Math.abs(x) <= hx && Math.abs(y) <= hy) {
        bestT = t;
        bestNx = 0;
        bestNy = 0;
        bestNz = 1;
      }
    }
  } else if (dz > EPS) {
    const t = (-ez - laz) / dz;
    if (t >= 0 && t <= 1 && t < bestT) {
      const x = lax + dx * t;
      const y = lay + dy * t;
      if (Math.abs(x) <= hx && Math.abs(y) <= hy) {
        bestT = t;
        bestNx = 0;
        bestNy = 0;
        bestNz = -1;
      }
    }
  }

  // 2. 12 edge cylinders (4 along X, 4 along Y, 4 along Z).
  const aYZ = dy * dy + dz * dz;
  if (aYZ > 1e-12) {
    for (let sy = -1; sy <= 1; sy += 2) {
      const cy = sy * hy;
      const oy = lay - cy;
      for (let sz = -1; sz <= 1; sz += 2) {
        const cz = sz * hz;
        const oz = laz - cz;
        const b = oy * dy + oz * dz;
        const c = oy * oy + oz * oz - rSq;
        const disc = b * b - aYZ * c;
        if (disc < 0) continue;
        const t = (-b - Math.sqrt(disc)) / aYZ;
        if (t < 0 || t > 1 || t >= bestT) continue;
        const x = lax + dx * t;
        if (Math.abs(x) <= hx) {
          bestT = t;
          bestNx = 0;
          bestNy = (lay + dy * t - cy) * invR;
          bestNz = (laz + dz * t - cz) * invR;
        }
      }
    }
  }

  const aXZ = dx * dx + dz * dz;
  if (aXZ > 1e-12) {
    for (let sx = -1; sx <= 1; sx += 2) {
      const cx = sx * hx;
      const ox = lax - cx;
      for (let sz = -1; sz <= 1; sz += 2) {
        const cz = sz * hz;
        const oz = laz - cz;
        const b = ox * dx + oz * dz;
        const c = ox * ox + oz * oz - rSq;
        const disc = b * b - aXZ * c;
        if (disc < 0) continue;
        const t = (-b - Math.sqrt(disc)) / aXZ;
        if (t < 0 || t > 1 || t >= bestT) continue;
        const y = lay + dy * t;
        if (Math.abs(y) <= hy) {
          bestT = t;
          bestNx = (lax + dx * t - cx) * invR;
          bestNy = 0;
          bestNz = (laz + dz * t - cz) * invR;
        }
      }
    }
  }

  const aXY = dx * dx + dy * dy;
  if (aXY > 1e-12) {
    for (let sx = -1; sx <= 1; sx += 2) {
      const cx = sx * hx;
      const ox = lax - cx;
      for (let sy = -1; sy <= 1; sy += 2) {
        const cy = sy * hy;
        const oy = lay - cy;
        const b = ox * dx + oy * dy;
        const c = ox * ox + oy * oy - rSq;
        const disc = b * b - aXY * c;
        if (disc < 0) continue;
        const t = (-b - Math.sqrt(disc)) / aXY;
        if (t < 0 || t > 1 || t >= bestT) continue;
        const z = laz + dz * t;
        if (Math.abs(z) <= hz) {
          bestT = t;
          bestNx = (lax + dx * t - cx) * invR;
          bestNy = (lay + dy * t - cy) * invR;
          bestNz = 0;
        }
      }
    }
  }

  // 3. 8 corner spheres.
  const aXYZ = dx * dx + dy * dy + dz * dz;
  if (aXYZ > 1e-12) {
    for (let sx = -1; sx <= 1; sx += 2) {
      const cx = sx * hx;
      const ox = lax - cx;
      for (let sy = -1; sy <= 1; sy += 2) {
        const cy = sy * hy;
        const oy = lay - cy;
        for (let sz = -1; sz <= 1; sz += 2) {
          const cz = sz * hz;
          const oz = laz - cz;
          const b = ox * dx + oy * dy + oz * dz;
          const c = ox * ox + oy * oy + oz * oz - rSq;
          const disc = b * b - aXYZ * c;
          if (disc < 0) continue;
          const t = (-b - Math.sqrt(disc)) / aXYZ;
          if (t < 0 || t > 1 || t >= bestT) continue;
          bestT = t;
          bestNx = (lax + dx * t - cx) * invR;
          bestNy = (lay + dy * t - cy) * invR;
          bestNz = (laz + dz * t - cz) * invR;
        }
      }
    }
  }

  if (!Number.isFinite(bestT)) {
    out.hit = false;
    return false;
  }

  const nLen = Math.hypot(bestNx, bestNy, bestNz);
  if (nLen > EPS) {
    bestNx /= nLen;
    bestNy /= nLen;
    bestNz /= nLen;
  }
  out.hit = true;
  out.t = bestT;
  out.nx = bestNx * obb.ux + bestNy * obb.vx + bestNz * obb.wx;
  out.ny = bestNx * obb.uy + bestNy * obb.vy + bestNz * obb.wy;
  out.nz = bestNx * obb.uz + bestNy * obb.vz + bestNz * obb.wz;
  return true;
}

/** Exact continuous swept sphere (radius `r`, segment `A -> B`) vs capsule. Allocation-free. */
export function sweptSphereVsCapsule(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  radius: number,
  cap: WorldCapsule,
  out: SweepResult,
): boolean {
  if (
    !segmentIntersectsSphere(ax, ay, az, bx, by, bz, cap.cx, cap.cy, cap.cz, cap.boundR + radius)
  ) {
    out.hit = false;
    return false;
  }

  if (sphereVsCapsule(ax, ay, az, radius, cap, SCRATCH_OVERLAP)) {
    out.hit = true;
    out.t = 0;
    out.nx = SCRATCH_OVERLAP.nx;
    out.ny = SCRATCH_OVERLAP.ny;
    out.nz = SCRATCH_OVERLAP.nz;
    return true;
  }

  const R = cap.radiusM + radius;
  const rSq = R * R;
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const dLenSq = dx * dx + dy * dy + dz * dz;
  if (dLenSq < 1e-12) {
    out.hit = false;
    return false;
  }

  const abx = cap.bx - cap.ax;
  const aby = cap.by - cap.ay;
  const abz = cap.bz - cap.az;
  const abLenSq = abx * abx + aby * aby + abz * abz;

  let bestT = Number.POSITIVE_INFINITY;
  let bestNx = 0;
  let bestNy = 0;
  let bestNz = 0;

  // 1. Cylinder body around segment AB.
  if (abLenSq > 1e-12) {
    const invAbLenSq = 1 / abLenSq;
    const oax = ax - cap.ax;
    const oay = ay - cap.ay;
    const oaz = az - cap.az;

    const dDotAb = dx * abx + dy * aby + dz * abz;
    const oaDotAb = oax * abx + oay * aby + oaz * abz;

    const dPerpX = dx - abx * (dDotAb * invAbLenSq);
    const dPerpY = dy - aby * (dDotAb * invAbLenSq);
    const dPerpZ = dz - abz * (dDotAb * invAbLenSq);

    const oPerpX = oax - abx * (oaDotAb * invAbLenSq);
    const oPerpY = oay - aby * (oaDotAb * invAbLenSq);
    const oPerpZ = oaz - abz * (oaDotAb * invAbLenSq);

    const A = dPerpX * dPerpX + dPerpY * dPerpY + dPerpZ * dPerpZ;
    if (A > 1e-12) {
      const B = oPerpX * dPerpX + oPerpY * dPerpY + oPerpZ * dPerpZ;
      const C = oPerpX * oPerpX + oPerpY * oPerpY + oPerpZ * oPerpZ - rSq;
      const disc = B * B - A * C;
      if (disc >= 0) {
        const t = (-B - Math.sqrt(disc)) / A;
        if (t >= 0 && t <= 1) {
          const s = (oaDotAb + t * dDotAb) * invAbLenSq;
          if (s >= 0 && s <= 1) {
            bestT = t;
            const hx = ax + dx * t - (cap.ax + abx * s);
            const hy = ay + dy * t - (cap.ay + aby * s);
            const hz = az + dz * t - (cap.az + abz * s);
            const inv = 1 / Math.max(EPS, Math.hypot(hx, hy, hz));
            bestNx = hx * inv;
            bestNy = hy * inv;
            bestNz = hz * inv;
          }
        }
      }
    }
  }

  // 2. Endcap spheres at A and B.
  for (let end = 0; end < 2; end++) {
    const ex = end === 0 ? cap.ax : cap.bx;
    const ey = end === 0 ? cap.ay : cap.by;
    const ez = end === 0 ? cap.az : cap.bz;
    const ox = ax - ex;
    const oy = ay - ey;
    const oz = az - ez;
    const B = ox * dx + oy * dy + oz * dz;
    const C = ox * ox + oy * oy + oz * oz - rSq;
    const disc = B * B - dLenSq * C;
    if (disc < 0) continue;
    const t = (-B - Math.sqrt(disc)) / dLenSq;
    if (t >= 0 && t <= 1 && t < bestT) {
      bestT = t;
      const hx = ax + dx * t - ex;
      const hy = ay + dy * t - ey;
      const hz = az + dz * t - ez;
      const inv = 1 / Math.max(EPS, Math.hypot(hx, hy, hz));
      bestNx = hx * inv;
      bestNy = hy * inv;
      bestNz = hz * inv;
    }
  }

  if (!Number.isFinite(bestT)) {
    out.hit = false;
    return false;
  }

  out.hit = true;
  out.t = bestT;
  out.nx = bestNx;
  out.ny = bestNy;
  out.nz = bestNz;
  return true;
}

/**
 * Furthest positive distance `tExit > 0` along unit ray `O + t * D` where the ray exits an
 * inflated OBB (used for tethered orbital self-hull clearance). Returns 0 if the ray never
 * intersects the inflated OBB for `t > 0`.
 */
export function rayExitObbInflated(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  radius: number,
  obb: WorldObb,
): number {
  const rx = ox - obb.cx;
  const ry = oy - obb.cy;
  const rz = oz - obb.cz;

  const lox = rx * obb.ux + ry * obb.uy + rz * obb.uz;
  const loy = rx * obb.vx + ry * obb.vy + rz * obb.vz;
  const loz = rx * obb.wx + ry * obb.wy + rz * obb.wz;

  const ldx = dx * obb.ux + dy * obb.uy + dz * obb.uz;
  const ldy = dx * obb.vx + dy * obb.vy + dz * obb.vz;
  const ldz = dx * obb.wx + dy * obb.wy + dz * obb.wz;

  const ex = obb.hx + radius;
  const ey = obb.hy + radius;
  const ez = obb.hz + radius;

  let tMin = Number.NEGATIVE_INFINITY;
  let tMax = Number.POSITIVE_INFINITY;

  if (Math.abs(ldx) < EPS) {
    if (lox < -ex || lox > ex) return 0;
  } else {
    const inv = 1 / ldx;
    let t1 = (-ex - lox) * inv;
    let t2 = (ex - lox) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return 0;
  }

  if (Math.abs(ldy) < EPS) {
    if (loy < -ey || loy > ey) return 0;
  } else {
    const inv = 1 / ldy;
    let t1 = (-ey - loy) * inv;
    let t2 = (ey - loy) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return 0;
  }

  if (Math.abs(ldz) < EPS) {
    if (loz < -ez || loz > ez) return 0;
  } else {
    const inv = 1 / ldz;
    let t1 = (-ez - loz) * inv;
    let t2 = (ez - loz) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return 0;
  }

  return tMax > 0 ? tMax : 0;
}

/**
 * Furthest positive distance `tExit > 0` along unit ray `O + t * D` where the ray exits an
 * inflated capsule. Returns 0 if the ray misses for `t > 0`.
 */
export function rayExitCapsuleInflated(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  radius: number,
  cap: WorldCapsule,
): number {
  const R = cap.radiusM + radius;
  const rSq = R * R;
  let bestExit = 0;

  // Cylinder exit
  const abx = cap.bx - cap.ax;
  const aby = cap.by - cap.ay;
  const abz = cap.bz - cap.az;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  if (abLenSq > 1e-12) {
    const invAbLenSq = 1 / abLenSq;
    const oax = ox - cap.ax;
    const oay = oy - cap.ay;
    const oaz = oz - cap.az;
    const dDotAb = dx * abx + dy * aby + dz * abz;
    const oaDotAb = oax * abx + oay * aby + oaz * abz;
    const dPerpX = dx - abx * (dDotAb * invAbLenSq);
    const dPerpY = dy - aby * (dDotAb * invAbLenSq);
    const dPerpZ = dz - abz * (dDotAb * invAbLenSq);
    const oPerpX = oax - abx * (oaDotAb * invAbLenSq);
    const oPerpY = oay - aby * (oaDotAb * invAbLenSq);
    const oPerpZ = oaz - abz * (oaDotAb * invAbLenSq);
    const A = dPerpX * dPerpX + dPerpY * dPerpY + dPerpZ * dPerpZ;
    if (A > 1e-12) {
      const B = oPerpX * dPerpX + oPerpY * dPerpY + oPerpZ * dPerpZ;
      const C = oPerpX * oPerpX + oPerpY * oPerpY + oPerpZ * oPerpZ - rSq;
      const disc = B * B - A * C;
      if (disc >= 0) {
        const tExit = (-B + Math.sqrt(disc)) / A;
        if (tExit > bestExit) {
          const s = (oaDotAb + tExit * dDotAb) * invAbLenSq;
          if (s >= 0 && s <= 1) bestExit = tExit;
        }
      }
    }
  }

  // Endcap sphere exits
  const dLenSq = dx * dx + dy * dy + dz * dz;
  if (dLenSq > 1e-12) {
    for (let end = 0; end < 2; end++) {
      const ex = end === 0 ? cap.ax : cap.bx;
      const ey = end === 0 ? cap.ay : cap.by;
      const ez = end === 0 ? cap.az : cap.bz;
      const rx = ox - ex;
      const ry = oy - ey;
      const rz = oz - ez;
      const B = rx * dx + ry * dy + rz * dz;
      const C = rx * rx + ry * ry + rz * rz - rSq;
      const disc = B * B - dLenSq * C;
      if (disc >= 0) {
        const tExit = (-B + Math.sqrt(disc)) / dLenSq;
        if (tExit > bestExit) bestExit = tExit;
      }
    }
  }

  return bestExit;
}
