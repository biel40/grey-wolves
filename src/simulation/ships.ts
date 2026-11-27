import { DEG_TO_RAD, clamp, normalizeHeadingDeg } from './math.ts';
import type { NavalShipState, ShipCollisionHull, ShipDamageState, Vec2 } from './types.ts';

/** Standard WWII ~5,500 GRT Atlantic merchant freighter collision envelope. */
export const MERCHANT_CARGO_HULL: ShipCollisionHull = Object.freeze({
  halfBeamM: 8.4,
  halfLengthM: 59.0,
  draughtM: 7.2,
  freeboardM: 4.8,
});

export interface MerchantShipInit {
  readonly id?: string;
  readonly name?: string;
  readonly positionM: Vec2;
  readonly headingDeg?: number;
  readonly speedMps?: number;
  readonly maxHits?: number;
}

/** Creates a reusable static (or moving) WWII merchant cargo ship entity. */
export function createMerchantShip(init: MerchantShipInit): NavalShipState {
  const maxHits = Math.max(1, Math.round(init.maxHits ?? 2));
  return Object.freeze({
    id: init.id ?? 'merchant-1',
    name: init.name ?? 'SS Northwood',
    shipClass: 'merchantCargo',
    positionM: Object.freeze({ x: init.positionM.x, z: init.positionM.z }),
    headingDeg: normalizeHeadingDeg(init.headingDeg ?? 15),
    speedMps: Math.max(0, init.speedMps ?? 0),
    hull: MERCHANT_CARGO_HULL,
    hitCount: 0,
    maxHits,
    damageState: 'intact',
    damageListDeg: 0,
    damageSinkM: 0,
  });
}

export function sanitizeShip(ship: NavalShipState): NavalShipState {
  const maxHits = Math.max(1, Math.round(ship.maxHits));
  const hitCount = clamp(Math.round(ship.hitCount), 0, maxHits);
  return {
    id: ship.id,
    name: ship.name,
    shipClass: ship.shipClass,
    positionM: {
      x: Number.isFinite(ship.positionM.x) ? ship.positionM.x : 0,
      z: Number.isFinite(ship.positionM.z) ? ship.positionM.z : 0,
    },
    headingDeg: normalizeHeadingDeg(Number.isFinite(ship.headingDeg) ? ship.headingDeg : 0),
    speedMps: Number.isFinite(ship.speedMps) ? Math.max(0, ship.speedMps) : 0,
    hull: ship.hull,
    hitCount,
    maxHits,
    damageState: classifyDamageState(hitCount, maxHits),
    damageListDeg: Number.isFinite(ship.damageListDeg) ? ship.damageListDeg : 0,
    damageSinkM: Number.isFinite(ship.damageSinkM) ? Math.max(0, ship.damageSinkM) : 0,
  };
}

export function classifyDamageState(hitCount: number, maxHits: number): ShipDamageState {
  if (hitCount <= 0) return 'intact';
  if (hitCount >= maxHits) return 'heavilyDamaged';
  return 'damaged';
}

/** Applies a torpedo hit to a naval entity, updating its damage state, list and sinkage. */
export function applyShipHit(ship: NavalShipState, localImpactX: number): NavalShipState {
  const hitCount = ship.hitCount + 1;
  const damageState = classifyDamageState(hitCount, ship.maxHits);
  const sideSign = localImpactX >= 0 ? 1 : -1;
  const severity = clamp(hitCount / ship.maxHits, 0, 1.5);
  const damageListDeg = sideSign * clamp(5.5 + severity * 7.5, 0, 16);
  const damageSinkM = clamp(0.9 + severity * 1.6, 0, 3.2);
  return {
    ...ship,
    hitCount,
    damageState,
    damageListDeg,
    damageSinkM,
  };
}

/** Advances surface ships (static ships keep position; future traffic moves smoothly). */
export function stepShips(
  ships: readonly NavalShipState[],
  dtS: number,
): readonly NavalShipState[] {
  let anyMoved = false;
  for (let i = 0; i < ships.length; i++) {
    if ((ships[i]?.speedMps ?? 0) !== 0) {
      anyMoved = true;
      break;
    }
  }
  if (!anyMoved) return ships;
  return ships.map((ship) => {
    if (ship.speedMps === 0) return ship;
    const rad = ship.headingDeg * DEG_TO_RAD;
    const dist = ship.speedMps * dtS;
    return {
      ...ship,
      positionM: {
        x: ship.positionM.x + Math.sin(rad) * dist,
        z: ship.positionM.z + Math.cos(rad) * dist,
      },
    };
  });
}

export interface ShipHitResult {
  /** Fraction along the segment [0, 1] where contact occurred. */
  readonly t: number;
  readonly worldX: number;
  readonly worldZ: number;
  readonly localX: number;
  readonly localZ: number;
}

/**
 * Swept segment vs oriented hull box test (prevents tunneling at any tick size).
 * Depth check tests the underwater hull from waterline down to keel + torpedo radius.
 */
export function testSegmentShipCollision(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  depthM: number,
  radiusM: number,
  ship: NavalShipState,
): ShipHitResult | null {
  const maxHullDepth = ship.hull.draughtM + ship.damageSinkM + radiusM + 0.6;
  const minHullDepth = -ship.hull.freeboardM + ship.damageSinkM - radiusM;
  if (depthM > maxHullDepth || depthM < minHullDepth) return null;

  // Transform segment endpoints into the ship's local XZ frame (+Z bow, +X starboard).
  const rad = ship.headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  // Forward = (sinH, cosH), Right = (cosH, -sinH).
  const dx0 = x0 - ship.positionM.x;
  const dz0 = z0 - ship.positionM.z;
  const dx1 = x1 - ship.positionM.x;
  const dz1 = z1 - ship.positionM.z;

  const lx0 = dx0 * cosH - dz0 * sinH;
  const lz0 = dx0 * sinH + dz0 * cosH;
  const lx1 = dx1 * cosH - dz1 * sinH;
  const lz1 = dx1 * sinH + dz1 * cosH;

  const hx = ship.hull.halfBeamM + radiusM;
  const hz = ship.hull.halfLengthM + radiusM;

  // Slab intersection in local XZ.
  const dLx = lx1 - lx0;
  const dLz = lz1 - lz0;
  let tMin = 0;
  let tMax = 1;

  if (Math.abs(dLx) < 1e-9) {
    if (lx0 < -hx || lx0 > hx) return null;
  } else {
    const inv = 1 / dLx;
    let t1 = (-hx - lx0) * inv;
    let t2 = (hx - lx0) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }

  if (Math.abs(dLz) < 1e-9) {
    if (lz0 < -hz || lz0 > hz) return null;
  } else {
    const inv = 1 / dLz;
    let t1 = (-hz - lz0) * inv;
    let t2 = (hz - lz0) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }

  const t = clamp(tMin, 0, 1);
  const localX = lx0 + dLx * t;
  const localZ = lz0 + dLz * t;
  return {
    t,
    worldX: x0 + (x1 - x0) * t,
    worldZ: z0 + (z1 - z0) * t,
    localX,
    localZ,
  };
}
