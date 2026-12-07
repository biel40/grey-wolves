import type { HullBodyPose } from './hullSinkingDynamics.ts';
import { clamp, DEG_TO_RAD } from './math.ts';
import { jointZ } from './structuralDamage.ts';
import type { NavalShipState } from './types.ts';
import { getVesselClassConfig } from './vesselClasses.ts';

export interface SegmentBoxHit {
  readonly t: number;
  readonly localX: number;
  readonly localY: number;
  readonly localZ: number;
  /** Outward surface normal in the box's local coordinate frame. */
  readonly normalX?: number;
  readonly normalY?: number;
  readonly normalZ?: number;
}

/** Undo the hull body's yaw, pitch and list around its translating waterline pivot. */
function toHullLocal(
  x: number,
  y: number,
  z: number,
  body: Readonly<HullBodyPose>,
): { x: number; y: number; z: number } {
  const arm = z - body.pivotZ - body.zShift;
  const sinYaw = Math.sin(body.yawRad);
  const cosYaw = Math.cos(body.yawRad);
  const yawX = x * cosYaw - arm * sinYaw;
  const yawZ = x * sinYaw + arm * cosYaw;
  const dy = y + body.sinkM;
  const sinPitch = Math.sin(body.pitchRad);
  const cosPitch = Math.cos(body.pitchRad);
  const pitchY = dy * cosPitch + yawZ * sinPitch;
  const sinRoll = Math.sin(body.rollRad);
  const cosRoll = Math.cos(body.rollRad);
  return {
    x: yawX * cosRoll - pitchY * sinRoll,
    y: yawX * sinRoll + pitchY * cosRoll,
    z: yawZ * cosPitch - dy * sinPitch + body.pivotZ,
  };
}

interface StructuralBoxHit {
  readonly hit: SegmentBoxHit;
  readonly structure: 'hull' | 'superstructure';
}

/** Tests the current bodies and returns the first contact in the shared hull model coordinates. */
export function intersectShipStructure(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  ship: NavalShipState,
  radiusM: number,
  superstructureTopM?: number,
): StructuralBoxHit | null {
  const motion = ship.hullMotion;
  const layout = getVesselClassConfig(ship.shipClass).structure;
  if (!motion || !layout) return null;
  const hull = ship.hull;
  const dx0 = ax - ship.positionM.x;
  const dz0 = az - ship.positionM.z;
  const dx1 = bx - ship.positionM.x;
  const dz1 = bz - ship.positionM.z;
  const drift = Math.max(Math.abs(motion.aft.zShift), Math.abs(motion.fore?.zShift ?? 0));
  const reach = 2 * hull.halfLengthM + (superstructureTopM ?? hull.draughtM) + drift + radiusM;
  if (
    Math.min(dx0, dx1) > reach ||
    Math.max(dx0, dx1) < -reach ||
    Math.min(dz0, dz1) > reach ||
    Math.max(dz0, dz1) < -reach
  )
    return null;
  const heading = ship.headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(heading);
  const cosH = Math.cos(heading);
  const x0 = dx0 * cosH - dz0 * sinH;
  const z0 = dx0 * sinH + dz0 * cosH;
  const x1 = dx1 * cosH - dz1 * sinH;
  const z1 = dx1 * sinH + dz1 * cosH;
  const cut = motion.fore ? jointZ(layout, motion.brokenJoint) : hull.halfLengthM;
  let closest: StructuralBoxHit | null = null;
  for (let i = 0; i < (motion.fore ? 2 : 1); i++) {
    const body = i === 0 ? motion.aft : motion.fore!;
    const a = toHullLocal(x0, ay, z0, body);
    const b = toHullLocal(x1, by, z1, body);
    const minZ = i === 0 ? -hull.halfLengthM : cut;
    const maxZ = i === 0 ? cut : hull.halfLengthM;
    const halfX = hull.halfBeamM + radiusM;
    const side = intersectSegmentAABB(
      a.x,
      a.y,
      a.z,
      b.x,
      b.y,
      b.z,
      -halfX,
      halfX,
      -hull.draughtM - radiusM,
      hull.freeboardM + radiusM,
      minZ - radiusM,
      maxZ + radiusM,
    );
    if (side && (!closest || side.t < closest.hit.t)) {
      // An expanded box can contact around the torn rim. Keep damage on the struck fragment.
      closest = {
        hit: { ...side, localZ: clamp(side.localZ, minZ, maxZ - 1e-9) },
        structure: 'hull',
      };
    }
    if (superstructureTopM === undefined) continue;
    const superMinZ = Math.max(minZ, -hull.halfLengthM * 0.28);
    const superMaxZ = Math.min(maxZ, hull.halfLengthM * 0.24);
    if (superMinZ >= superMaxZ) continue;
    const superHalfX = hull.halfBeamM * 0.65;
    const top = intersectSegmentAABB(
      a.x,
      a.y,
      a.z,
      b.x,
      b.y,
      b.z,
      -superHalfX,
      superHalfX,
      hull.freeboardM - 0.1,
      superstructureTopM,
      superMinZ,
      superMaxZ,
    );
    if (top && (!closest || top.t < closest.hit.t))
      closest = { hit: top, structure: 'superstructure' };
  }
  return closest;
}

/**
 * Ray/segment `A + t*(B - A)` for `t in [0, 1]` against axis-aligned box `[min, max]`.
 * Returns entry `t` (clamped >= 0) and hit point in box-local space, or null if missed.
 */
export function intersectSegmentAABB(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minZ: number,
  maxZ: number,
): SegmentBoxHit | null {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;

  let tMin = 0;
  let tMax = 1;
  let hitNx = 0;
  let hitNy = 1;
  let hitNz = 0;

  // X slab
  if (Math.abs(dx) < 1e-9) {
    if (ax < minX || ax > maxX) return null;
  } else {
    const inv = 1 / dx;
    let t1 = (minX - ax) * inv;
    let t2 = (maxX - ax) * inv;
    let faceNx = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      faceNx = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitNx = faceNx;
      hitNy = 0;
      hitNz = 0;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  // Y slab
  if (Math.abs(dy) < 1e-9) {
    if (ay < minY || ay > maxY) return null;
  } else {
    const inv = 1 / dy;
    let t1 = (minY - ay) * inv;
    let t2 = (maxY - ay) * inv;
    let faceNy = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      faceNy = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitNx = 0;
      hitNy = faceNy;
      hitNz = 0;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  // Z slab
  if (Math.abs(dz) < 1e-9) {
    if (az < minZ || az > maxZ) return null;
  } else {
    const inv = 1 / dz;
    let t1 = (minZ - az) * inv;
    let t2 = (maxZ - az) * inv;
    let faceNz = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      faceNz = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitNx = 0;
      hitNy = 0;
      hitNz = faceNz;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  return {
    t: tMin,
    localX: ax + dx * tMin,
    localY: ay + dy * tMin,
    localZ: az + dz * tMin,
    normalX: hitNx,
    normalY: hitNy,
    normalZ: hitNz,
  };
}
