/**
 * Centralized, allocation-free camera collision solver for exterior follow/orbit cameras,
 * independent 3D Free Roam cameras, and future interior exploration domains.
 */

import {
  rayExitCapsuleInflated,
  rayExitObbInflated,
  segmentIntersectsSphere,
  sphereVsCapsule,
  sphereVsObb,
  sweptSphereVsCapsule,
  sweptSphereVsObb,
  type OverlapResult,
  type SweepResult,
} from './math.ts';
import {
  createCollisionDiagnostics,
  DEFAULT_CAMERA_COLLISION_CONFIG,
  type CameraCollisionConfig,
  type CameraCollisionDiagnostics,
  type CameraCollisionDomain,
  type CameraDomainState,
  type VesselColliderGroup,
  type WorldAccessPoint,
} from './types.ts';

/** Mutable output written by `resolveFreeRoam`. */
export interface FreeRoamResolution {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  collided: boolean;
  penetrationResolved: boolean;
}

/** Mutable output written by `resolveOrbit`. */
export interface OrbitResolution {
  radius: number;
  x: number;
  y: number;
  z: number;
  /** True only when squeezed between the host vessel and another vessel along the view ray. */
  squeezed: boolean;
  collided: boolean;
}

/** Mutable output written by `resolveDepenetration`. */
export interface DepenetrationResult {
  x: number;
  y: number;
  z: number;
  resolved: boolean;
  hitVesselId: string | null;
  hitShapeIndex: number;
}

const EPS = 1e-6;
const MAX_STORED_PLANES = 4;

export class CameraCollisionSolver {
  readonly config: CameraCollisionConfig;
  readonly #groupsById = new Map<string, VesselColliderGroup>();
  readonly #groups: VesselColliderGroup[] = [];
  readonly #domainState: CameraDomainState = {
    activeDomain: 'exterior',
    hostVesselId: null,
    activeCompartmentId: null,
  };
  readonly #diagnostics: CameraCollisionDiagnostics = createCollisionDiagnostics();

  // Pre-allocated scratch buffers (zero heap allocations in the render loop).
  readonly #overlap: OverlapResult = { hit: false, depth: 0, nx: 0, ny: 1, nz: 0 };
  readonly #sweep: SweepResult = { hit: false, t: 1, nx: 0, ny: 1, nz: 0 };
  readonly #depen: DepenetrationResult = {
    x: 0,
    y: 0,
    z: 0,
    resolved: false,
    hitVesselId: null,
    hitShapeIndex: -1,
  };
  readonly #planeNx = new Float64Array(MAX_STORED_PLANES);
  readonly #planeNy = new Float64Array(MAX_STORED_PLANES);
  readonly #planeNz = new Float64Array(MAX_STORED_PLANES);

  constructor(config: CameraCollisionConfig = DEFAULT_CAMERA_COLLISION_CONFIG) {
    this.config = config;
  }

  get groups(): readonly VesselColliderGroup[] {
    return this.#groups;
  }

  get domainState(): Readonly<CameraDomainState> {
    return this.#domainState;
  }

  get diagnostics(): Readonly<CameraCollisionDiagnostics> {
    return this.#diagnostics;
  }

  /** Registers (or replaces) a vessel's collider group. */
  registerGroup(group: VesselColliderGroup): void {
    const existing = this.#groupsById.get(group.id);
    if (existing === group) return;
    if (existing) {
      const idx = this.#groups.indexOf(existing);
      if (idx >= 0) this.#groups[idx] = group;
    } else {
      this.#groups.push(group);
    }
    this.#groupsById.set(group.id, group);
  }

  /** Removes a vessel's collider group (called when a ship is removed or disposed). */
  unregisterGroup(id: string): void {
    const existing = this.#groupsById.get(id);
    if (!existing) return;
    this.#groupsById.delete(id);
    const idx = this.#groups.indexOf(existing);
    if (idx >= 0) {
      const last = this.#groups.pop();
      if (last && idx < this.#groups.length) this.#groups[idx] = last;
    }
  }

  /** Removes every registered collider group. */
  clearGroups(): void {
    this.#groupsById.clear();
    this.#groups.length = 0;
  }

  /** Sets the player's host vessel id (e.g. `'submarine'`). */
  setHostVessel(vesselId: string | null): void {
    this.#domainState.hostVesselId = vesselId;
  }

  /**
   * Future exterior <-> interior transition hook. Allows explicit transitions between
   * `exterior` and `interior` collision domains (interior colliders only block when active).
   */
  transitionDomain(
    targetDomain: CameraCollisionDomain,
    vesselId: string | null = this.#domainState.hostVesselId,
    compartmentId: string | null = null,
  ): boolean {
    if (targetDomain === 'interior' && !vesselId) return false;
    this.#domainState.activeDomain = targetDomain;
    this.#domainState.hostVesselId = vesselId;
    this.#domainState.activeCompartmentId = targetDomain === 'interior' ? compartmentId : null;
    return true;
  }

  /** Finds the nearest registered interior access point within `maxDistM` (future interior hook). */
  findNearestAccessPoint(
    wx: number,
    wy: number,
    wz: number,
    maxDistM?: number,
  ): WorldAccessPoint | null {
    let best: WorldAccessPoint | null = null;
    let bestDistSq = maxDistM !== undefined ? maxDistM * maxDistM : Number.POSITIVE_INFINITY;
    for (let g = 0; g < this.#groups.length; g++) {
      const group = this.#groups[g]!;
      if (!group.enabled) continue;
      for (let i = 0; i < group.accessPoints.length; i++) {
        const ap = group.accessPoints[i]!;
        const dx = wx - ap.worldX;
        const dy = wy - ap.worldY;
        const dz = wz - ap.worldZ;
        const dSq = dx * dx + dy * dy + dz * dz;
        const limit = maxDistM !== undefined ? maxDistM : ap.spec.radiusM;
        if (dSq <= limit * limit && dSq < bestDistSq) {
          bestDistSq = dSq;
          best = ap;
        }
      }
    }
    return best;
  }

  /** Records passive telemetry for modes whose collision policy is `'none'` (bridge, periscope, deck gun). */
  recordBypass(x: number, y: number, z: number): void {
    const diag = this.#diagnostics;
    diag.policy = 'none';
    diag.domain = this.#domainState.activeDomain;
    diag.collided = false;
    diag.penetrationResolved = false;
    diag.hitVesselId = null;
    diag.hitShapeIndex = -1;
    diag.desiredX = x;
    diag.desiredY = y;
    diag.desiredZ = z;
    diag.resolvedX = x;
    diag.resolvedY = y;
    diag.resolvedZ = z;
    diag.desiredOrbitRadius = 0;
    diag.resolvedOrbitRadius = 0;
    this.#countActiveTotals();
    diag.testedVesselCount = 0;
  }

  /**
   * Returns true if a sphere at `(x, y, z)` with radius `radiusM` overlaps any active collider
   * in the given domain (diagnostics & deterministic tests).
   */
  isPointInsideAnyVessel(
    x: number,
    y: number,
    z: number,
    radiusM = 0,
    domain: CameraCollisionDomain = this.#domainState.activeDomain,
  ): boolean {
    const overlap = this.#overlap;
    for (let g = 0; g < this.#groups.length; g++) {
      const group = this.#groups[g]!;
      if (!group.enabled || group.domain !== domain || group.boundRadiusM <= 0) continue;
      const maxR = group.boundRadiusM + radiusM;
      const gdx = x - group.boundCenterX;
      const gdy = y - group.boundCenterY;
      const gdz = z - group.boundCenterZ;
      if (gdx * gdx + gdy * gdy + gdz * gdz > maxR * maxR) continue;
      for (let i = 0; i < group.shapes.length; i++) {
        const sh = group.shapes[i]!;
        if (!sh.enabled) continue;
        const hit =
          sh.kind === 'obb'
            ? sphereVsObb(x, y, z, radiusM, sh, overlap)
            : sphereVsCapsule(x, y, z, radiusM, sh, overlap);
        if (hit && overlap.depth > 1e-5) return true;
      }
    }
    return false;
  }

  /**
   * Iteratively pushes a sphere out of all overlapping vessel colliders in `domain`.
   * Handles dynamic vessels moving into a stationary camera, spawns, and camera cuts.
   * Allocation-free.
   */
  resolveDepenetration(
    x: number,
    y: number,
    z: number,
    radiusM: number,
    out: DepenetrationResult,
    domain: CameraCollisionDomain = this.#domainState.activeDomain,
    excludeVesselId: string | null = null,
  ): boolean {
    let cx = x;
    let cy = y;
    let cz = z;
    let resolved = false;
    let hitVesselId: string | null = null;
    let hitShapeIndex = -1;
    const skin = this.config.skinWidthM;
    const maxIters = this.config.maxDepenetrationIterations;
    const overlap = this.#overlap;

    let lastHitGroup: VesselColliderGroup | null = null;
    let trapped = false;

    for (let iter = 0; iter < maxIters; iter++) {
      let maxDepth = 0;
      let pushNx = 0;
      let pushNy = 0;
      let pushNz = 0;
      let iterVessel: string | null = null;
      let iterShape = -1;
      let iterGroup: VesselColliderGroup | null = null;

      for (let g = 0; g < this.#groups.length; g++) {
        const group = this.#groups[g]!;
        if (!group.enabled || group.domain !== domain || group.boundRadiusM <= 0) continue;
        if (excludeVesselId !== null && group.id === excludeVesselId) continue;

        const maxR = group.boundRadiusM + radiusM + skin;
        const gdx = cx - group.boundCenterX;
        const gdy = cy - group.boundCenterY;
        const gdz = cz - group.boundCenterZ;
        if (gdx * gdx + gdy * gdy + gdz * gdz > maxR * maxR) continue;

        for (let i = 0; i < group.shapes.length; i++) {
          const sh = group.shapes[i]!;
          if (!sh.enabled) continue;
          const hit =
            sh.kind === 'obb'
              ? sphereVsObb(cx, cy, cz, radiusM, sh, overlap)
              : sphereVsCapsule(cx, cy, cz, radiusM, sh, overlap);
          if (hit && overlap.depth > maxDepth) {
            maxDepth = overlap.depth;
            pushNx = overlap.nx;
            pushNy = overlap.ny;
            pushNz = overlap.nz;
            iterVessel = group.id;
            iterShape = i;
            iterGroup = group;
          }
        }
      }

      if (maxDepth <= 1e-5) {
        trapped = false;
        break;
      }
      const step = maxDepth + skin;
      cx += pushNx * step;
      cy += pushNy * step;
      cz += pushNz * step;
      resolved = true;
      hitVesselId = iterVessel;
      hitShapeIndex = iterShape;
      lastHitGroup = iterGroup;
      trapped = iter === maxIters - 1;
    }

    // Stacked multi-tier fallback: if iterative depenetration ping-ponged between adjacent boxes
    // (e.g. deep spawn inside a cargo hold directly beneath a tiered superstructure), cast 6
    // vessel-aligned escape rays from the starting point and pick the shortest completely clear exit.
    if (trapped && lastHitGroup) {
      const refShape =
        (hitShapeIndex >= 0 ? lastHitGroup.shapes[hitShapeIndex] : lastHitGroup.shapes[0]) ?? null;
      const ux = refShape && refShape.kind === 'obb' ? refShape.ux : 1;
      const uy = refShape && refShape.kind === 'obb' ? refShape.uy : 0;
      const uz = refShape && refShape.kind === 'obb' ? refShape.uz : 0;
      const vx = refShape && refShape.kind === 'obb' ? refShape.vx : 0;
      const vy = refShape && refShape.kind === 'obb' ? refShape.vy : 1;
      const vz = refShape && refShape.kind === 'obb' ? refShape.vz : 0;
      const wx = refShape && refShape.kind === 'obb' ? refShape.wx : 0;
      const wy = refShape && refShape.kind === 'obb' ? refShape.wy : 0;
      const wz = refShape && refShape.kind === 'obb' ? refShape.wz : 1;

      let bestDist = Number.POSITIVE_INFINITY;
      let bestX = cx;
      let bestY = cy;
      let bestZ = cz;
      const inflate = radiusM + skin;

      for (let dIdx = 0; dIdx < 6; dIdx++) {
        let dx = 0;
        let dy = 0;
        let dz = 0;
        if (dIdx === 0) {
          dx = ux;
          dy = uy;
          dz = uz;
        } else if (dIdx === 1) {
          dx = -ux;
          dy = -uy;
          dz = -uz;
        } else if (dIdx === 2) {
          dx = vx;
          dy = vy;
          dz = vz;
        } else if (dIdx === 3) {
          dx = -vx;
          dy = -vy;
          dz = -vz;
        } else if (dIdx === 4) {
          dx = wx;
          dy = wy;
          dz = wz;
        } else {
          dx = -wx;
          dy = -wy;
          dz = -wz;
        }

        let maxExit = 0;
        for (let g = 0; g < this.#groups.length; g++) {
          const grp = this.#groups[g]!;
          if (!grp.enabled || grp.domain !== domain || grp.boundRadiusM <= 0) continue;
          if (excludeVesselId !== null && grp.id === excludeVesselId) continue;
          for (let i = 0; i < grp.shapes.length; i++) {
            const sh = grp.shapes[i]!;
            if (!sh.enabled) continue;
            const exitD =
              sh.kind === 'obb'
                ? rayExitObbInflated(x, y, z, dx, dy, dz, inflate, sh)
                : rayExitCapsuleInflated(x, y, z, dx, dy, dz, inflate, sh);
            if (exitD > maxExit) maxExit = exitD;
          }
        }
        if (maxExit <= 0 || maxExit >= bestDist) continue;
        const candX = x + dx * (maxExit + skin);
        const candY = y + dy * (maxExit + skin);
        const candZ = z + dz * (maxExit + skin);
        if (!this.#overlapsAny(candX, candY, candZ, radiusM, domain, excludeVesselId)) {
          bestDist = maxExit;
          bestX = candX;
          bestY = candY;
          bestZ = candZ;
        }
      }
      if (Number.isFinite(bestDist)) {
        cx = bestX;
        cy = bestY;
        cz = bestZ;
      }
    }

    out.x = cx;
    out.y = cy;
    out.z = cz;
    out.resolved = resolved;
    out.hitVesselId = hitVesselId;
    out.hitShapeIndex = hitShapeIndex;
    return resolved;
  }

  #overlapsAny(
    x: number,
    y: number,
    z: number,
    radiusM: number,
    domain: CameraCollisionDomain,
    excludeVesselId: string | null,
  ): boolean {
    const overlap = this.#overlap;
    for (let g = 0; g < this.#groups.length; g++) {
      const grp = this.#groups[g]!;
      if (!grp.enabled || grp.domain !== domain || grp.boundRadiusM <= 0) continue;
      if (excludeVesselId !== null && grp.id === excludeVesselId) continue;
      const maxR = grp.boundRadiusM + radiusM;
      const gdx = x - grp.boundCenterX;
      const gdy = y - grp.boundCenterY;
      const gdz = z - grp.boundCenterZ;
      if (gdx * gdx + gdy * gdy + gdz * gdz > maxR * maxR) continue;
      for (let i = 0; i < grp.shapes.length; i++) {
        const sh = grp.shapes[i]!;
        if (!sh.enabled) continue;
        const hit =
          sh.kind === 'obb'
            ? sphereVsObb(x, y, z, radiusM, sh, overlap)
            : sphereVsCapsule(x, y, z, radiusM, sh, overlap);
        if (hit && overlap.depth > 1e-5) return true;
      }
    }
    return false;
  }

  /**
   * Resolves Free Roam camera movement with dynamic depenetration + continuous swept-sphere
   * collide-and-slide (tangential gliding, crease projection, zero bounce, zero tunneling).
   * Allocation-free.
   */
  resolveFreeRoam(
    prevX: number,
    prevY: number,
    prevZ: number,
    desiredX: number,
    desiredY: number,
    desiredZ: number,
    vx: number,
    vy: number,
    vz: number,
    out: FreeRoamResolution,
  ): void {
    const cfg = this.config;
    const domain = this.#domainState.activeDomain;
    const radius = cfg.cameraRadiusM;
    const skin = cfg.skinWidthM;
    const diag = this.#diagnostics;
    diag.policy = 'freeRoam';
    diag.domain = domain;
    diag.desiredX = desiredX;
    diag.desiredY = desiredY;
    diag.desiredZ = desiredZ;
    diag.desiredOrbitRadius = 0;
    diag.resolvedOrbitRadius = 0;
    this.#countActiveTotals();

    // 1. Depenetrate previous position first so a moving/sinking ship smoothly pushes out a stationary camera.
    const dep = this.#depen;
    const startPushed = this.resolveDepenetration(prevX, prevY, prevZ, radius, dep, domain);
    let cx = dep.x;
    let cy = dep.y;
    let cz = dep.z;

    let remX = desiredX - prevX;
    let remY = desiredY - prevY;
    let remZ = desiredZ - prevZ;
    let nvx = vx;
    let nvy = vy;
    let nvz = vz;

    let collided = startPushed;
    let hitVesselId = dep.hitVesselId;
    let hitShapeIndex = dep.hitShapeIndex;
    let testedVessels = 0;
    let planeCount = 0;

    // 2. Continuous swept-sphere collide-and-slide loop.
    for (let iter = 0; iter < cfg.maxSlideIterations; iter++) {
      const moveLen = Math.hypot(remX, remY, remZ);
      if (moveLen <= EPS) break;

      const endX = cx + remX;
      const endY = cy + remY;
      const endZ = cz + remZ;

      let bestT = 2;
      let bestNx = 0;
      let bestNy = 0;
      let bestNz = 0;
      let iterVessel: string | null = null;
      let iterShape = -1;

      const sweep = this.#sweep;
      for (let g = 0; g < this.#groups.length; g++) {
        const group = this.#groups[g]!;
        if (!group.enabled || group.domain !== domain || group.boundRadiusM <= 0) continue;
        if (
          !segmentIntersectsSphere(
            cx,
            cy,
            cz,
            endX,
            endY,
            endZ,
            group.boundCenterX,
            group.boundCenterY,
            group.boundCenterZ,
            group.boundRadiusM + radius,
          )
        ) {
          continue;
        }
        testedVessels++;
        for (let i = 0; i < group.shapes.length; i++) {
          const sh = group.shapes[i]!;
          if (!sh.enabled) continue;
          const hit =
            sh.kind === 'obb'
              ? sweptSphereVsObb(cx, cy, cz, endX, endY, endZ, radius, sh, sweep)
              : sweptSphereVsCapsule(cx, cy, cz, endX, endY, endZ, radius, sh, sweep);
          if (hit && sweep.t < bestT) {
            bestT = sweep.t;
            bestNx = sweep.nx;
            bestNy = sweep.ny;
            bestNz = sweep.nz;
            iterVessel = group.id;
            iterShape = i;
          }
        }
      }

      if (bestT > 1) {
        // Clear path: advance full remaining displacement.
        cx = endX;
        cy = endY;
        cz = endZ;
        break;
      }

      collided = true;
      hitVesselId = iterVessel;
      hitShapeIndex = iterShape;

      // Advance conservatively right up to the contact surface with skin clearance.
      const safeT = Math.max(0, bestT - skin / moveLen);
      cx += remX * safeT;
      cy += remY * safeT;
      cz += remZ * safeT;

      // If starting flush on a surface (bestT == 0), nudge outward gently by a tiny skin epsilon.
      if (bestT === 0) {
        cx += bestNx * (skin * 0.5);
        cy += bestNy * (skin * 0.5);
        cz += bestNz * (skin * 0.5);
      }

      const leftScale = 1 - safeT;
      remX *= leftScale;
      remY *= leftScale;
      remZ *= leftScale;

      // Cancel inward velocity component along the hit normal (prevents bounce & jitter).
      const vDot = nvx * bestNx + nvy * bestNy + nvz * bestNz;
      if (vDot < 0) {
        nvx -= bestNx * vDot;
        nvy -= bestNy * vDot;
        nvz -= bestNz * vDot;
      }

      // Record hit plane for crease/corner handling.
      if (planeCount < MAX_STORED_PLANES) {
        this.#planeNx[planeCount] = bestNx;
        this.#planeNy[planeCount] = bestNy;
        this.#planeNz[planeCount] = bestNz;
        planeCount++;
      }

      if (planeCount === 1) {
        // Project remaining displacement onto the contact tangent plane.
        const rDot = remX * bestNx + remY * bestNy + remZ * bestNz;
        if (rDot < 0) {
          remX -= bestNx * rDot;
          remY -= bestNy * rDot;
          remZ -= bestNz * rDot;
        }
      } else if (planeCount === 2) {
        // Two-plane crease: slide along the crease direction n0 x n1.
        const n0x = this.#planeNx[0]!;
        const n0y = this.#planeNy[0]!;
        const n0z = this.#planeNz[0]!;
        const crX = n0y * bestNz - n0z * bestNy;
        const crY = n0z * bestNx - n0x * bestNz;
        const crZ = n0x * bestNy - n0y * bestNx;
        const crLenSq = crX * crX + crY * crY + crZ * crZ;
        if (crLenSq > 1e-6) {
          const proj = (remX * crX + remY * crY + remZ * crZ) / crLenSq;
          remX = crX * proj;
          remY = crY * proj;
          remZ = crZ * proj;
        } else {
          // Parallel/opposing walls: project against the latest normal or stop if opposed.
          const rDot = remX * bestNx + remY * bestNy + remZ * bestNz;
          if (rDot < 0) {
            remX -= bestNx * rDot;
            remY -= bestNy * rDot;
            remZ -= bestNz * rDot;
          }
        }
      } else {
        // 3+ planes (tight corner): stop cleanly with zero jitter.
        remX = 0;
        remY = 0;
        remZ = 0;
        break;
      }
    }

    // 3. Final safety depenetration pass guaranteeing zero overlap after sliding.
    const endPushed = this.resolveDepenetration(cx, cy, cz, radius, dep, domain);
    if (endPushed) {
      cx = dep.x;
      cy = dep.y;
      cz = dep.z;
      collided = true;
      hitVesselId = dep.hitVesselId;
      hitShapeIndex = dep.hitShapeIndex;
    }

    out.x = cx;
    out.y = cy;
    out.z = cz;
    out.vx = nvx;
    out.vy = nvy;
    out.vz = nvz;
    out.collided = collided;
    out.penetrationResolved = startPushed || endPushed;

    diag.collided = collided;
    diag.penetrationResolved = out.penetrationResolved;
    diag.hitVesselId = hitVesselId;
    diag.hitShapeIndex = hitShapeIndex;
    diag.resolvedX = cx;
    diag.resolvedY = cy;
    diag.resolvedZ = cz;
    diag.testedVesselCount = testedVessels;
  }

  /**
   * Resolves orbital/chase camera distance along the unit view direction `(dirX, dirY, dirZ)`
   * from `(targetX, targetY, targetZ)`.
   *
   * - Never penetrates the tethered host vessel's hull when orbiting close around bow/stern/tower.
   * - Immediately pulls inward in front of external vessels passing between target and camera.
   * - Smoothly recovers back toward `desiredRadius` once obstructions clear (hard collision
   *   constraints always take strict priority over smoothing).
   * - Handles extreme squeeze cases (two hulls touching at the camera ray) via multi-vessel
   *   depenetration so the camera never sits inside either vessel.
   * Allocation-free.
   */
  resolveOrbit(
    targetX: number,
    targetY: number,
    targetZ: number,
    dirX: number,
    dirY: number,
    dirZ: number,
    desiredRadius: number,
    prevRadius: number,
    lowerLimit: number,
    upperLimit: number,
    dtS: number,
    hostVesselId: string | null,
    out: OrbitResolution,
  ): void {
    const cfg = this.config;
    const domain = this.#domainState.activeDomain;
    const radius = cfg.cameraRadiusM;
    const skin = cfg.skinWidthM;
    const selfInflate = radius + cfg.selfOrbitClearanceM + skin;

    const diag = this.#diagnostics;
    diag.policy = 'orbit';
    diag.domain = domain;
    diag.desiredX = targetX + dirX * desiredRadius;
    diag.desiredY = targetY + dirY * desiredRadius;
    diag.desiredZ = targetZ + dirZ * desiredRadius;
    diag.desiredOrbitRadius = desiredRadius;
    this.#countActiveTotals();

    let collided = false;
    let hitVesselId: string | null = null;
    let hitShapeIndex = -1;
    let testedVessels = 0;

    // 1. Self-vessel clearance: find the furthest ray exit from the tethered vessel's own hull.
    let rSelfClear = 0;
    if (hostVesselId !== null) {
      const host = this.#groupsById.get(hostVesselId);
      if (host && host.enabled && host.domain === domain) {
        testedVessels++;
        for (let i = 0; i < host.shapes.length; i++) {
          const sh = host.shapes[i]!;
          if (!sh.enabled) continue;
          const exitD =
            sh.kind === 'obb'
              ? rayExitObbInflated(targetX, targetY, targetZ, dirX, dirY, dirZ, selfInflate, sh)
              : rayExitCapsuleInflated(
                  targetX,
                  targetY,
                  targetZ,
                  dirX,
                  dirY,
                  dirZ,
                  selfInflate,
                  sh,
                );
          if (exitD > rSelfClear) {
            rSelfClear = exitD;
            if (rSelfClear > desiredRadius) {
              hitVesselId = host.id;
              hitShapeIndex = i;
            }
          }
        }
      }
    }

    const minSafeRadius = Math.max(lowerLimit, rSelfClear);
    const castMaxRadius = Math.min(upperLimit, Math.max(desiredRadius, minSafeRadius));

    // 2. External-vessel occlusion / obstacle pull-in along the viewing ray.
    const startR = rSelfClear;
    const startX = targetX + dirX * startR;
    const startY = targetY + dirY * startR;
    const startZ = targetZ + dirZ * startR;
    const endX = targetX + dirX * castMaxRadius;
    const endY = targetY + dirY * castMaxRadius;
    const endZ = targetZ + dirZ * castMaxRadius;
    const segLen = Math.max(0, castMaxRadius - startR);

    let rExternalMax = upperLimit;
    let externalBlocked = false;
    const sweep = this.#sweep;

    for (let g = 0; g < this.#groups.length; g++) {
      const group = this.#groups[g]!;
      if (!group.enabled || group.domain !== domain || group.boundRadiusM <= 0) continue;
      if (hostVesselId !== null && group.id === hostVesselId) continue;
      if (
        !segmentIntersectsSphere(
          startX,
          startY,
          startZ,
          endX,
          endY,
          endZ,
          group.boundCenterX,
          group.boundCenterY,
          group.boundCenterZ,
          group.boundRadiusM + radius,
        )
      ) {
        continue;
      }
      testedVessels++;
      for (let i = 0; i < group.shapes.length; i++) {
        const sh = group.shapes[i]!;
        if (!sh.enabled) continue;
        const hit =
          sh.kind === 'obb'
            ? sweptSphereVsObb(startX, startY, startZ, endX, endY, endZ, radius, sh, sweep)
            : sweptSphereVsCapsule(startX, startY, startZ, endX, endY, endZ, radius, sh, sweep);
        if (hit) {
          const hitDist = startR + segLen * sweep.t - skin;
          if (hitDist < rExternalMax) {
            rExternalMax = hitDist;
            externalBlocked = true;
            hitVesselId = group.id;
            hitShapeIndex = i;
          }
        }
      }
    }

    // Also check if an external vessel overlaps right at `startR` when `segLen === 0`.
    if (segLen <= EPS) {
      const overlap = this.#overlap;
      for (let g = 0; g < this.#groups.length; g++) {
        const group = this.#groups[g]!;
        if (!group.enabled || group.domain !== domain || group.boundRadiusM <= 0) continue;
        if (hostVesselId !== null && group.id === hostVesselId) continue;
        const maxR = group.boundRadiusM + radius;
        const gdx = startX - group.boundCenterX;
        const gdy = startY - group.boundCenterY;
        const gdz = startZ - group.boundCenterZ;
        if (gdx * gdx + gdy * gdy + gdz * gdz > maxR * maxR) continue;
        testedVessels++;
        for (let i = 0; i < group.shapes.length; i++) {
          const sh = group.shapes[i]!;
          if (!sh.enabled) continue;
          const hit =
            sh.kind === 'obb'
              ? sphereVsObb(startX, startY, startZ, radius, sh, overlap)
              : sphereVsCapsule(startX, startY, startZ, radius, sh, overlap);
          if (hit) {
            externalBlocked = true;
            rExternalMax = startR - 1;
            hitVesselId = group.id;
            hitShapeIndex = i;
            break;
          }
        }
      }
    }

    // 3. Extreme squeeze case: external ship is right on top of the host hull along the camera ray.
    if (externalBlocked && rExternalMax < rSelfClear) {
      const dep = this.#depen;
      this.resolveDepenetration(startX, startY, startZ, radius, dep, domain);
      out.radius = Math.hypot(dep.x - targetX, dep.y - targetY, dep.z - targetZ);
      out.x = dep.x;
      out.y = dep.y;
      out.z = dep.z;
      out.squeezed = true;
      out.collided = true;
      diag.collided = true;
      diag.penetrationResolved = dep.resolved;
      diag.hitVesselId = hitVesselId ?? dep.hitVesselId;
      diag.hitShapeIndex = hitShapeIndex >= 0 ? hitShapeIndex : dep.hitShapeIndex;
      diag.resolvedX = dep.x;
      diag.resolvedY = dep.y;
      diag.resolvedZ = dep.z;
      diag.resolvedOrbitRadius = out.radius;
      diag.testedVesselCount = testedVessels;
      return;
    }

    // 4. Hard collision bounds [minSafeRadius, maxSafeRadius].
    const maxSafeRadius = Math.min(upperLimit, rExternalMax);
    let safeTargetRadius = desiredRadius;
    if (safeTargetRadius < minSafeRadius) {
      safeTargetRadius = minSafeRadius;
      collided = true;
    }
    if (safeTargetRadius > maxSafeRadius) {
      safeTargetRadius = maxSafeRadius;
      collided = true;
    }

    // 5. Hard priority over smoothing:
    //    Clamp `prevRadius` immediately to [rSelfClear, maxSafeRadius] so interpolation can NEVER
    //    temporarily enter either the host hull or an external ship, then ease smoothly into free space.
    const clampedPrev = Math.min(maxSafeRadius, Math.max(rSelfClear, prevRadius));
    let resolvedRadius = safeTargetRadius;
    if (dtS > 0 && Math.abs(safeTargetRadius - clampedPrev) > 1e-4) {
      const pullingInForObstacle = externalBlocked && safeTargetRadius < clampedPrev;
      const pushingOutOfSelf = safeTargetRadius > clampedPrev && prevRadius < rSelfClear;
      if (pullingInForObstacle || pushingOutOfSelf) {
        resolvedRadius = safeTargetRadius;
      } else {
        const dt = Math.min(dtS, 0.25);
        const alpha = 1 - Math.exp(-dt * cfg.orbitRecoveryRatePerS);
        resolvedRadius = clampedPrev + (safeTargetRadius - clampedPrev) * alpha;
        // Re-enforce hard safety bounds after smoothing.
        resolvedRadius = Math.min(maxSafeRadius, Math.max(rSelfClear, resolvedRadius));
      }
    }

    let rx = targetX + dirX * resolvedRadius;
    let ry = targetY + dirY * resolvedRadius;
    let rz = targetZ + dirZ * resolvedRadius;

    // 6. Final verification pass: guarantee the chosen eye point does not overlap ANY vessel.
    const dep = this.#depen;
    const pushed = this.resolveDepenetration(rx, ry, rz, radius, dep, domain);
    let squeezed = false;
    if (pushed) {
      rx = dep.x;
      ry = dep.y;
      rz = dep.z;
      resolvedRadius = Math.hypot(rx - targetX, ry - targetY, rz - targetZ);
      collided = true;
      squeezed = true;
      hitVesselId = hitVesselId ?? dep.hitVesselId;
      hitShapeIndex = hitShapeIndex >= 0 ? hitShapeIndex : dep.hitShapeIndex;
    }

    out.radius = resolvedRadius;
    out.x = rx;
    out.y = ry;
    out.z = rz;
    out.squeezed = squeezed;
    out.collided = collided || Math.abs(resolvedRadius - desiredRadius) > 0.05;

    diag.collided = out.collided;
    diag.penetrationResolved = pushed;
    diag.hitVesselId = hitVesselId;
    diag.hitShapeIndex = hitShapeIndex;
    diag.resolvedX = rx;
    diag.resolvedY = ry;
    diag.resolvedZ = rz;
    diag.resolvedOrbitRadius = resolvedRadius;
    diag.testedVesselCount = testedVessels;
  }

  #countActiveTotals(): void {
    const domain = this.#domainState.activeDomain;
    let vessels = 0;
    let shapes = 0;
    for (let g = 0; g < this.#groups.length; g++) {
      const group = this.#groups[g]!;
      if (!group.enabled || group.domain !== domain) continue;
      vessels++;
      for (let i = 0; i < group.shapes.length; i++) {
        if (group.shapes[i]!.enabled) shapes++;
      }
    }
    this.#diagnostics.activeVesselCount = vessels;
    this.#diagnostics.activeShapeCount = shapes;
  }
}
