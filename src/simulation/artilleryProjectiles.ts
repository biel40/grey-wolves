import type { ShipHitStructure } from './artilleryImpacts.ts';
import type { Vec3Point } from './artilleryMount.ts';
import { DEG_TO_RAD, clamp } from './math.ts';
import type { NavalShipState, SubmarineState } from './types.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from './waves.ts';

/**
 * Generic ballistic artillery projectile system (pure TypeScript, deterministic, decoupled).
 *
 * Integrates 3D projectiles under gravity, simplified quadratic aerodynamic drag and optional
 * wind drift, using sub-stepped midpoint integration (framerate-independent) and continuous
 * swept segment collision checks against:
 * - Dynamic ocean wave surface (`sampleWaveHeight` with bisection refinement — zero tunnelling)
 * - Surface ships (3D oriented hull + superstructure bounding volumes)
 * - Surfaced submarine (3D hull + conning tower bounding volume; never struck when submerged)
 */

export interface BallisticProjectileConfig {
  /** Gravitational acceleration, m/s^2. */
  readonly gravityMps2: number;
  /** Ambient wind velocity in world XZ (m/s), shared with cordite smoke drift. */
  readonly windX: number;
  readonly windZ: number;
  /** Maximum integration substep size, s (keeps trajectories accurate at any tick rate). */
  readonly maxSubstepS: number;
  /** Hard maximum flight lifetime before recycling, s. */
  readonly maxFlightS: number;
  /** Upper bound on simultaneously active ballistic projectiles (pool cap). */
  readonly maxActiveProjectiles: number;
  /** Bisection iterations for exact dynamic ocean wave surface intersection. */
  readonly oceanBisectionSteps: number;
  /** Surfaced submarine hull/tower collision box half-extents, m. */
  readonly subHalfLengthM: number;
  readonly subHalfBeamM: number;
  readonly subDeckTopM: number;
  readonly subTowerTopM: number;
  readonly subMaxHittableKeelDepthM: number;
}

export const DEFAULT_PROJECTILE_CONFIG: BallisticProjectileConfig = Object.freeze({
  gravityMps2: 9.81,
  windX: 2.2,
  windZ: 0.9,
  maxSubstepS: 0.02,
  maxFlightS: 26,
  maxActiveProjectiles: 48,
  oceanBisectionSteps: 6,
  subHalfLengthM: 33.5,
  subHalfBeamM: 3.1,
  subDeckTopM: 2.2,
  subTowerTopM: 4.9,
  subMaxHittableKeelDepthM: 6.5,
});

/** Immutable runtime state of one live ballistic artillery projectile. */
export interface BallisticShellState {
  readonly id: number;
  /** Firing entity id (`'submarine'` or ship id — never collides with own vessel). */
  readonly ownerId: string;
  readonly mountId: string;
  readonly caliberMm: number;
  /** Current 3D world position, m (Y up, 0 = mean sea level). */
  readonly positionM: Vec3Point;
  /** Position at the start of the latest tick (for smooth render interpolation). */
  readonly prevPositionM: Vec3Point;
  /** Current 3D world velocity, m/s. */
  readonly velocityMps: Vec3Point;
  readonly firedAtS: number;
  readonly ageS: number;
  readonly maxFlightS: number;
  /** Quadratic drag factor (1/m): a_drag = -dragCoeffPerM * |v_rel| * v_rel. */
  readonly dragCoeffPerM: number;
  /** Relative damage/explosion scale (1.0 = 8.8 cm HE shell). */
  readonly shellPower: number;
}

export type ProjectileHitKind = 'water' | 'ship' | 'submarine';

export interface ProjectileImpact {
  readonly projectile: BallisticShellState;
  readonly kind: ProjectileHitKind;
  readonly timeS: number;
  readonly positionM: Vec3Point;
  readonly targetId?: string;
  /** Local coordinates inside the struck ship or submarine frame, m. */
  readonly localX?: number;
  readonly localY?: number;
  readonly localZ?: number;
  readonly structure?: ShipHitStructure;
}

export interface SpawnBallisticShellInput {
  readonly id: number;
  readonly ownerId: string;
  readonly mountId: string;
  readonly caliberMm: number;
  readonly positionM: Vec3Point;
  readonly direction: Vec3Point;
  readonly muzzleVelocityMps: number;
  /** Optional firing platform velocity in world XZ (m/s) inherited by the projectile. */
  readonly platformVx?: number;
  readonly platformVz?: number;
  readonly dragCoeffPerM: number;
  readonly shellPower: number;
  readonly firedAtS: number;
  readonly maxFlightS?: number;
}

export interface ProjectileStepResult {
  readonly active: readonly BallisticShellState[];
  readonly impacts: readonly ProjectileImpact[];
}

export function createBallisticShell(
  input: SpawnBallisticShellInput,
  config: BallisticProjectileConfig = DEFAULT_PROJECTILE_CONFIG,
): BallisticShellState {
  const vx = input.direction.x * input.muzzleVelocityMps + (input.platformVx ?? 0);
  const vy = input.direction.y * input.muzzleVelocityMps;
  const vz = input.direction.z * input.muzzleVelocityMps + (input.platformVz ?? 0);
  const pos = Object.freeze({ x: input.positionM.x, y: input.positionM.y, z: input.positionM.z });
  return Object.freeze({
    id: input.id,
    ownerId: input.ownerId,
    mountId: input.mountId,
    caliberMm: input.caliberMm,
    positionM: pos,
    prevPositionM: pos,
    velocityMps: Object.freeze({ x: vx, y: vy, z: vz }),
    firedAtS: input.firedAtS,
    ageS: 0,
    maxFlightS: input.maxFlightS ?? config.maxFlightS,
    dragCoeffPerM: input.dragCoeffPerM,
    shellPower: input.shellPower,
  });
}

// ---------------------------------------------------------------------------------------------
// Continuous 3D segment vs oriented box intersection (slab method, allocation-free)
// ---------------------------------------------------------------------------------------------

interface SegmentBoxHit {
  readonly t: number;
  readonly localX: number;
  readonly localY: number;
  readonly localZ: number;
}

/**
 * Ray/segment `A + t*(B - A)` for `t in [0, 1]` against axis-aligned box `[min, max]`.
 * Returns entry `t` (clamped >= 0) and hit point in box-local space, or null if missed.
 */
function intersectSegmentAABB(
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

  // X slab
  if (Math.abs(dx) < 1e-9) {
    if (ax < minX || ax > maxX) return null;
  } else {
    const inv = 1 / dx;
    let t1 = (minX - ax) * inv;
    let t2 = (maxX - ax) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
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
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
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
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  return {
    t: tMin,
    localX: ax + dx * tMin,
    localY: ay + dy * tMin,
    localZ: az + dz * tMin,
  };
}

/** Transforms world point `(wx, wy, wz)` into vessel-local space (waterline origin, +Z bow, +X stbd). */
function worldToVesselLocal(
  wx: number,
  wy: number,
  wz: number,
  vesselX: number,
  vesselY: number,
  vesselZ: number,
  sinH: number,
  cosH: number,
): { x: number; y: number; z: number } {
  const rx = wx - vesselX;
  const rz = wz - vesselZ;
  return {
    x: rx * cosH - rz * sinH,
    y: wy - vesselY,
    z: rx * sinH + rz * cosH,
  };
}

/** Approximate superstructure height above hull freeboard by ship class, m. */
function superstructureHeightM(ship: NavalShipState): number {
  return ship.shipClass === 'gClassDestroyer' ? 9.5 : 11.5;
}

/** Checks swept segment `(A -> B)` against a surface ship's 3D hull + superstructure. */
function testShipCollision(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  ship: NavalShipState,
): { readonly hit: SegmentBoxHit; readonly structure: ShipHitStructure } | null {
  // Fast XZ bounding sphere reject before rotating into ship space.
  const midX = (ax + bx) * 0.5;
  const midZ = (az + bz) * 0.5;
  const segHalf = Math.hypot(bx - ax, by - ay, bz - az) * 0.5;
  const maxR = Math.hypot(ship.hull.halfLengthM, ship.hull.halfBeamM) + segHalf + 4;
  const ddx = midX - ship.positionM.x;
  const ddz = midZ - ship.positionM.z;
  if (ddx * ddx + ddz * ddz > maxR * maxR) return null;

  const rad = ship.headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  const sinkOffset = -ship.damageSinkM;

  const la = worldToVesselLocal(
    ax,
    ay,
    az,
    ship.positionM.x,
    sinkOffset,
    ship.positionM.z,
    sinH,
    cosH,
  );
  const lb = worldToVesselLocal(
    bx,
    by,
    bz,
    ship.positionM.x,
    sinkOffset,
    ship.positionM.z,
    sinH,
    cosH,
  );

  const hullHit = intersectSegmentAABB(
    la.x,
    la.y,
    la.z,
    lb.x,
    lb.y,
    lb.z,
    -ship.hull.halfBeamM,
    ship.hull.halfBeamM,
    -ship.hull.draughtM * 0.35,
    ship.hull.freeboardM,
    -ship.hull.halfLengthM,
    ship.hull.halfLengthM,
  );

  // Midships bridge / funnel / deckhouse volume above the main deck.
  const superHalfX = ship.hull.halfBeamM * 0.65;
  const superTopY = ship.hull.freeboardM + superstructureHeightM(ship);
  const superMinZ = -ship.hull.halfLengthM * 0.28;
  const superMaxZ = ship.hull.halfLengthM * 0.24;
  const superHit = intersectSegmentAABB(
    la.x,
    la.y,
    la.z,
    lb.x,
    lb.y,
    lb.z,
    -superHalfX,
    superHalfX,
    ship.hull.freeboardM - 0.1,
    superTopY,
    superMinZ,
    superMaxZ,
  );

  if (hullHit && superHit) {
    return superHit.t < hullHit.t
      ? { hit: superHit, structure: 'superstructure' }
      : { hit: hullHit, structure: 'hull' };
  }
  if (hullHit) return { hit: hullHit, structure: 'hull' };
  if (superHit) return { hit: superHit, structure: 'superstructure' };
  return null;
}

/** Checks swept segment `(A -> B)` against a surfaced submarine (hull + conning tower). */
function testSubmarineCollision(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  sub: SubmarineState,
  cfg: BallisticProjectileConfig,
): SegmentBoxHit | null {
  if (sub.pressure?.imploded || sub.depthM > cfg.subMaxHittableKeelDepthM) return null;
  const rad = sub.headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  // Waterline offset: when depthM === 4.74 (surfaced), design waterline sits near y = 0.
  const subOriginY = 4.74 - sub.depthM + (sub.seaMotion?.heaveM ?? 0);

  const la = worldToVesselLocal(
    ax,
    ay,
    az,
    sub.positionM.x,
    subOriginY,
    sub.positionM.z,
    sinH,
    cosH,
  );
  const lb = worldToVesselLocal(
    bx,
    by,
    bz,
    sub.positionM.x,
    subOriginY,
    sub.positionM.z,
    sinH,
    cosH,
  );

  const hullHit = intersectSegmentAABB(
    la.x,
    la.y,
    la.z,
    lb.x,
    lb.y,
    lb.z,
    -cfg.subHalfBeamM,
    cfg.subHalfBeamM,
    -1.0,
    cfg.subDeckTopM,
    -cfg.subHalfLengthM,
    cfg.subHalfLengthM,
  );
  const towerHit = intersectSegmentAABB(
    la.x,
    la.y,
    la.z,
    lb.x,
    lb.y,
    lb.z,
    -1.6,
    1.6,
    cfg.subDeckTopM - 0.2,
    cfg.subTowerTopM,
    -3.5,
    5.6,
  );
  if (hullHit && towerHit) return towerHit.t < hullHit.t ? towerHit : hullHit;
  return hullHit ?? towerHit;
}

/** Finds exact intersection fraction `t in [0, 1]` with the dynamic wave surface via bisection. */
function testOceanCollision(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  timeStartS: number,
  timeEndS: number,
  cfg: BallisticProjectileConfig,
  waves: readonly WaveComponent[],
): { readonly t: number; readonly y: number } | null {
  const seaEnd = sampleWaveHeight(bx, bz, timeEndS, waves);
  if (by > seaEnd) return null;

  const seaStart = sampleWaveHeight(ax, az, timeStartS, waves);
  if (ay <= seaStart) {
    return { t: 0, y: seaStart };
  }

  let lo = 0;
  let hi = 1;
  let midY = seaEnd;
  for (let i = 0; i < cfg.oceanBisectionSteps; i++) {
    const mid = (lo + hi) * 0.5;
    const mx = ax + (bx - ax) * mid;
    const my = ay + (by - ay) * mid;
    const mz = az + (bz - az) * mid;
    const mt = timeStartS + (timeEndS - timeStartS) * mid;
    const sea = sampleWaveHeight(mx, mz, mt, waves);
    if (my <= sea) {
      hi = mid;
      midY = sea;
    } else {
      lo = mid;
    }
  }
  return { t: hi, y: midY };
}

/**
 * Steps all live ballistic shells across `dtS` with RK2 midpoint drag + gravity integration
 * and continuous swept collision detection. Returns surviving shells and any impacts.
 */
export function stepBallisticProjectiles(
  shells: readonly BallisticShellState[],
  ships: readonly NavalShipState[],
  submarine: SubmarineState,
  timeStartS: number,
  dtS: number,
  config: BallisticProjectileConfig = DEFAULT_PROJECTILE_CONFIG,
  waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
): ProjectileStepResult {
  if (shells.length === 0 || dtS <= 0) {
    return { active: shells, impacts: [] };
  }

  const substeps = Math.max(1, Math.ceil(dtS / Math.max(1e-3, config.maxSubstepS)));
  const h = dtS / substeps;
  const g = config.gravityMps2;
  const wx = config.windX;
  const wz = config.windZ;

  const active: BallisticShellState[] = [];
  const impacts: ProjectileImpact[] = [];

  for (let i = 0; i < shells.length; i++) {
    const shell = shells[i];
    if (!shell) continue;

    const startPos = shell.positionM;
    let px = startPos.x;
    let py = startPos.y;
    let pz = startPos.z;
    let vx = shell.velocityMps.x;
    let vy = shell.velocityMps.y;
    let vz = shell.velocityMps.z;
    let ageS = shell.ageS;
    const kd = shell.dragCoeffPerM;

    let terminated = false;

    for (let s = 0; s < substeps; s++) {
      const t0 = timeStartS + s * h;
      const t1 = t0 + h;

      // RK2 midpoint integration for gravity + quadratic aerodynamic drag relative to wind.
      const rvx1 = vx - wx;
      const rvy1 = vy;
      const rvz1 = vz - wz;
      const spd1 = Math.hypot(rvx1, rvy1, rvz1);
      const ax1 = -kd * spd1 * rvx1;
      const ay1 = -g - kd * spd1 * rvy1;
      const az1 = -kd * spd1 * rvz1;

      const mvx = vx + ax1 * (h * 0.5);
      const mvy = vy + ay1 * (h * 0.5);
      const mvz = vz + az1 * (h * 0.5);

      const rvx2 = mvx - wx;
      const rvy2 = mvy;
      const rvz2 = mvz - wz;
      const spd2 = Math.hypot(rvx2, rvy2, rvz2);
      const ax2 = -kd * spd2 * rvx2;
      const ay2 = -g - kd * spd2 * rvy2;
      const az2 = -kd * spd2 * rvz2;

      const nx = px + mvx * h;
      const ny = py + mvy * h;
      const nz = pz + mvz * h;
      const nvx = vx + ax2 * h;
      const nvy = vy + ay2 * h;
      const nvz = vz + az2 * h;

      // Continuous swept collision check against ships, submarine and dynamic ocean surface.
      let bestT = Number.POSITIVE_INFINITY;
      let bestImpact: ProjectileImpact | null = null;

      // 1. Surface ships
      for (let j = 0; j < ships.length; j++) {
        const ship = ships[j];
        if (!ship || ship.id === shell.ownerId || ship.damageState === 'sunk') continue;
        const hit = testShipCollision(px, py, pz, nx, ny, nz, ship);
        if (hit && hit.hit.t < bestT) {
          bestT = hit.hit.t;
          bestImpact = {
            projectile: shell,
            kind: 'ship',
            timeS: t0 + bestT * h,
            positionM: Object.freeze({
              x: px + (nx - px) * bestT,
              y: py + (ny - py) * bestT,
              z: pz + (nz - pz) * bestT,
            }),
            targetId: ship.id,
            localX: hit.hit.localX,
            localY: hit.hit.localY,
            localZ: hit.hit.localZ,
            structure: hit.structure,
          };
        }
      }

      // 2. Surfaced submarine (only when fired by another vessel)
      if (shell.ownerId !== 'submarine') {
        const subHit = testSubmarineCollision(px, py, pz, nx, ny, nz, submarine, config);
        if (subHit && subHit.t < bestT) {
          bestT = subHit.t;
          bestImpact = {
            projectile: shell,
            kind: 'submarine',
            timeS: t0 + bestT * h,
            positionM: Object.freeze({
              x: px + (nx - px) * bestT,
              y: py + (ny - py) * bestT,
              z: pz + (nz - pz) * bestT,
            }),
            targetId: 'submarine',
            localX: subHit.localX,
            localY: subHit.localY,
            localZ: subHit.localZ,
          };
        }
      }

      // 3. Dynamic ocean wave surface
      const waterHit = testOceanCollision(px, py, pz, nx, ny, nz, t0, t1, config, waves);
      if (waterHit && waterHit.t < bestT) {
        bestT = waterHit.t;
        bestImpact = {
          projectile: shell,
          kind: 'water',
          timeS: t0 + bestT * h,
          positionM: Object.freeze({
            x: px + (nx - px) * bestT,
            y: waterHit.y,
            z: pz + (nz - pz) * bestT,
          }),
        };
      }

      if (bestImpact) {
        impacts.push(bestImpact);
        terminated = true;
        break;
      }

      px = nx;
      py = ny;
      pz = nz;
      vx = nvx;
      vy = nvy;
      vz = nvz;
      ageS += h;

      if (ageS >= shell.maxFlightS) {
        terminated = true;
        break;
      }
    }

    if (!terminated) {
      active.push(
        Object.freeze({
          ...shell,
          prevPositionM: startPos,
          positionM: Object.freeze({ x: px, y: py, z: pz }),
          velocityMps: Object.freeze({ x: vx, y: vy, z: vz }),
          ageS,
        }),
      );
    }
  }

  return {
    active: Object.freeze(active),
    impacts: Object.freeze(impacts),
  };
}

/** Interpolates a ballistic shell's world position for frame fraction `alpha in [0, 1]`. */
export function interpolateBallisticShell(
  shell: BallisticShellState,
  alpha: number,
  out: { x: number; y: number; z: number },
): void {
  const a = clamp(alpha, 0, 1);
  out.x = shell.prevPositionM.x + (shell.positionM.x - shell.prevPositionM.x) * a;
  out.y = shell.prevPositionM.y + (shell.positionM.y - shell.prevPositionM.y) * a;
  out.z = shell.prevPositionM.z + (shell.positionM.z - shell.prevPositionM.z) * a;
}

/** Horizontal range (m) at which a still-air shell fired at `elevationRad` returns to launch height. */
function flatFireRangeM(
  elevationRad: number,
  muzzleVelocityMps: number,
  dragCoeffPerM: number,
  config: BallisticProjectileConfig,
): number {
  const h = Math.max(1e-3, config.maxSubstepS);
  const g = config.gravityMps2;
  let x = 0;
  let y = 0;
  let vx = muzzleVelocityMps * Math.cos(elevationRad);
  let vy = muzzleVelocityMps * Math.sin(elevationRad);
  for (let t = 0; t < config.maxFlightS; t += h) {
    // Same RK2 midpoint scheme as `stepBallisticProjectiles`, in the vertical firing plane.
    const s1 = Math.hypot(vx, vy);
    const mvx = vx - dragCoeffPerM * s1 * vx * (h * 0.5);
    const mvy = vy + (-g - dragCoeffPerM * s1 * vy) * (h * 0.5);
    const s2 = Math.hypot(mvx, mvy);
    const nx = x + mvx * h;
    const ny = y + mvy * h;
    vx -= dragCoeffPerM * s2 * mvx * h;
    vy += (-g - dragCoeffPerM * s2 * mvy) * h;
    if (ny < 0 && mvy < 0) {
      const f = y / Math.max(1e-9, y - ny);
      return x + (nx - x) * f;
    }
    x = nx;
    y = ny;
  }
  return x;
}

/**
 * Bore superelevation (deg above the line of sight) that drops a shell back onto the line of
 * sight at `rangeM`, ignoring wind. Used to calibrate the deck-gun sight's range stadia. Returns
 * `NaN` beyond the maximum range reachable at 45°.
 */
export function flatFireSuperelevationDeg(
  rangeM: number,
  muzzleVelocityMps: number,
  dragCoeffPerM: number,
  config: BallisticProjectileConfig = DEFAULT_PROJECTILE_CONFIG,
): number {
  if (!(rangeM > 0) || !(muzzleVelocityMps > 0)) return 0;
  let lo = 0;
  let hi = Math.PI / 4;
  if (flatFireRangeM(hi, muzzleVelocityMps, dragCoeffPerM, config) < rangeM) return Number.NaN;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) * 0.5;
    if (flatFireRangeM(mid, muzzleVelocityMps, dragCoeffPerM, config) < rangeM) lo = mid;
    else hi = mid;
  }
  return ((lo + hi) * 0.5 * 180) / Math.PI;
}
