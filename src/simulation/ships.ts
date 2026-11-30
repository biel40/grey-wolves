import { DEFAULT_SHIP_DAMAGE_CONFIG, type ShipDamageConfig } from './config.ts';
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
  /** Seconds the ship stays afloat once mortally damaged (default: ship damage config). */
  readonly founderS?: number;
  /** Gross register tonnage (GRT), default 5,500 GRT for a WWII Atlantic freighter. */
  readonly tonnageGrt?: number;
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
    founderS: validFounderS(init.founderS, DEFAULT_SHIP_DAMAGE_CONFIG.founderS.merchantCargo),
    founderingS: 0,
    tonnageGrt: Math.max(0, Math.round(init.tonnageGrt ?? 5500)),
  });
}

function validFounderS(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

export function sanitizeShip(ship: NavalShipState): NavalShipState {
  const maxHits = Math.max(1, Math.round(ship.maxHits));
  const hitCount = clamp(Math.round(ship.hitCount), 0, maxHits);
  const founderS = validFounderS(
    ship.founderS,
    DEFAULT_SHIP_DAMAGE_CONFIG.founderS[ship.shipClass],
  );
  const classified = classifyDamageState(hitCount, maxHits);
  const sunk = ship.damageState === 'sunk';
  const founderingS =
    classified === 'heavilyDamaged' || sunk
      ? sunk
        ? founderS
        : clamp(Number.isFinite(ship.founderingS) ? ship.founderingS : 0, 0, founderS)
      : 0;
  return {
    id: ship.id,
    name: ship.name,
    shipClass: ship.shipClass,
    positionM: {
      x: Number.isFinite(ship.positionM.x) ? ship.positionM.x : 0,
      z: Number.isFinite(ship.positionM.z) ? ship.positionM.z : 0,
    },
    headingDeg: normalizeHeadingDeg(Number.isFinite(ship.headingDeg) ? ship.headingDeg : 0),
    speedMps: sunk ? 0 : Number.isFinite(ship.speedMps) ? Math.max(0, ship.speedMps) : 0,
    hull: ship.hull,
    hitCount,
    maxHits,
    damageState: sunk || founderingS >= founderS ? 'sunk' : classified,
    damageListDeg: Number.isFinite(ship.damageListDeg) ? ship.damageListDeg : 0,
    damageSinkM: Number.isFinite(ship.damageSinkM) ? Math.max(0, ship.damageSinkM) : 0,
    founderS,
    founderingS,
    tonnageGrt:
      ship.tonnageGrt !== undefined && Number.isFinite(ship.tonnageGrt)
        ? Math.max(0, Math.round(ship.tonnageGrt))
        : 5500,
  };
}

export function classifyDamageState(hitCount: number, maxHits: number): ShipDamageState {
  if (hitCount <= 0) return 'intact';
  if (hitCount >= maxHits) return 'heavilyDamaged';
  return 'damaged';
}

/**
 * Applies a torpedo hit to a naval entity, updating its damage state, list and sinkage.
 * A hit on a foundering ship cuts its remaining afloat time; a sunk ship is unaffected.
 */
export function applyShipHit(
  ship: NavalShipState,
  localImpactX: number,
  config: ShipDamageConfig = DEFAULT_SHIP_DAMAGE_CONFIG,
): NavalShipState {
  if (ship.damageState === 'sunk') return ship;
  if (ship.damageState === 'heavilyDamaged') {
    const remaining = Math.max(0, ship.founderS - ship.founderingS);
    return {
      ...ship,
      hitCount: ship.hitCount + 1,
      founderingS: ship.founderingS + remaining * clamp(config.extraHitFounderCut, 0, 1),
    };
  }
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

/**
 * Advances surface ships: moving ships keep their course and speed; mortally damaged ships
 * founder and become `sunk` (stopped, no longer a target) once `founderS` has elapsed.
 */
export function stepShips(
  ships: readonly NavalShipState[],
  dtS: number,
): readonly NavalShipState[] {
  let anyChange = false;
  for (let i = 0; i < ships.length; i++) {
    const ship = ships[i];
    if (ship && (ship.speedMps !== 0 || ship.damageState === 'heavilyDamaged')) {
      anyChange = true;
      break;
    }
  }
  if (!anyChange) return ships;
  return ships.map((ship) => {
    let next = ship;
    if (ship.speedMps !== 0) {
      const rad = ship.headingDeg * DEG_TO_RAD;
      const dist = ship.speedMps * dtS;
      next = {
        ...ship,
        positionM: {
          x: ship.positionM.x + Math.sin(rad) * dist,
          z: ship.positionM.z + Math.cos(rad) * dist,
        },
      };
    }
    if (ship.damageState === 'heavilyDamaged') {
      const founderingS = Math.min(ship.founderS, ship.founderingS + dtS);
      const sunk = founderingS >= ship.founderS;
      next = {
        ...next,
        founderingS,
        ...(sunk ? { damageState: 'sunk' as const, speedMps: 0 } : {}),
      };
    }
    return next;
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
  // A sunk ship has gone down: torpedoes run over the wreck.
  if (ship.damageState === 'sunk') return null;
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
