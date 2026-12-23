import { describe, expect, it } from 'vitest';
import {
  rayExitCapsuleInflated,
  rayExitObbInflated,
  sphereVsCapsule,
  sphereVsObb,
  sweptSphereVsCapsule,
  sweptSphereVsObb,
  syncObbFromMatrix,
  updateGroupBounds,
  type OverlapResult,
  type SweepResult,
} from '../../src/rendering/cameraCollision/math.ts';
import {
  CameraCollisionSolver,
  type FreeRoamResolution,
  type OrbitResolution,
} from '../../src/rendering/cameraCollision/solver.ts';
import {
  createWorldCapsule,
  createWorldObb,
  DEFAULT_CAMERA_COLLISION_CONFIG,
  type LocalObbSpec,
  type VesselColliderGroup,
} from '../../src/rendering/cameraCollision/types.ts';
import { UBOAT_EXTERIOR_COLLIDERS } from '../../src/rendering/cameraCollision/vesselShapes.ts';

function makeBoxGroup(
  id: string,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  domain: 'exterior' | 'interior' = 'exterior',
  kind: VesselColliderGroup['kind'] = 'merchant',
): VesselColliderGroup {
  const obb = createWorldObb({ kind: 'obb', label: `${id}_box`, cx, cy, cz, hx, hy, hz });
  const group: VesselColliderGroup = {
    id,
    kind,
    domain,
    enabled: true,
    boundCenterX: cx,
    boundCenterY: cy,
    boundCenterZ: cz,
    boundRadiusM: Math.hypot(hx, hy, hz) + 2,
    shapes: [obb],
    accessPoints: [],
  };
  updateGroupBounds(group, 2);
  return group;
}

describe('CameraCollision analytical math', () => {
  it('detects sphere vs OBB overlap both outside within radius and deep inside box', () => {
    const obb = createWorldObb({
      kind: 'obb',
      label: 'hull',
      cx: 0,
      cy: 0,
      cz: 0,
      hx: 3,
      hy: 2,
      hz: 10,
    });
    const out: OverlapResult = { hit: false, depth: 0, nx: 0, ny: 0, nz: 0 };

    // Clearly outside
    expect(sphereVsObb(5, 0, 0, 0.65, obb, out)).toBe(false);

    // Grazing side overlap (+X face at x = 3, center at 3.3, r = 0.65 -> depth = 0.35)
    expect(sphereVsObb(3.3, 0, 0, 0.65, obb, out)).toBe(true);
    expect(out.depth).toBeCloseTo(0.35, 5);
    expect(out.nx).toBeCloseTo(1, 5);
    expect(out.ny).toBeCloseTo(0, 5);
    expect(out.nz).toBeCloseTo(0, 5);

    // Deep inside box near top face (+Y face at y = 2, center at y = 1.6 -> pushes +Y by 0.4 + 0.65)
    expect(sphereVsObb(0, 1.6, 0, 0.65, obb, out)).toBe(true);
    expect(out.ny).toBeCloseTo(1, 5);
    expect(out.depth).toBeCloseTo(1.05, 5);
  });

  it('prevents tunneling with continuous swept sphere vs rotated OBB and capsule', () => {
    const spec: LocalObbSpec = {
      kind: 'obb',
      label: 'rotatedHull',
      cx: 0,
      cy: 0,
      cz: 0,
      hx: 2,
      hy: 2,
      hz: 8,
    };
    const obb = createWorldObb(spec);
    // 45 deg yaw rotation matrix in Babylon row-major layout.
    const c = Math.SQRT1_2;
    const s = Math.SQRT1_2;
    const rotY45 = [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 10, 0, 0, 1];
    syncObbFromMatrix(spec, rotY45, obb);

    const sweep: SweepResult = { hit: false, t: 1, nx: 0, ny: 0, nz: 0 };
    // High-speed segment (200 m in one frame) slicing straight through the rotated OBB at x = 10.
    expect(sweptSphereVsObb(-90, 0, 0, 110, 0, 0, 0.65, obb, sweep)).toBe(true);
    expect(sweep.t).toBeGreaterThan(0);
    expect(sweep.t).toBeLessThan(0.55);

    // Capsule sweep (vertical mast at x = 0, z = 0, y ∈ [0, 20], r = 0.5)
    const cap = createWorldCapsule({
      kind: 'capsule',
      label: 'mast',
      ax: 0,
      ay: 0,
      az: 0,
      bx: 0,
      by: 20,
      bz: 0,
      radiusM: 0.5,
    });
    expect(sweptSphereVsCapsule(-50, 10, 0, 50, 10, 0, 0.65, cap, sweep)).toBe(true);
    // Contact happens at x = -(0.5 + 0.65) = -1.15 -> t = (50 - 1.15) / 100 = 0.4885.
    expect(sweep.t).toBeCloseTo(0.4885, 3);
    expect(sweep.nx).toBeCloseTo(-1, 4);

    // Capsule overlap check
    const overlap: OverlapResult = { hit: false, depth: 0, nx: 0, ny: 0, nz: 0 };
    expect(sphereVsCapsule(0.8, 10, 0, 0.65, cap, overlap)).toBe(true);
    expect(overlap.depth).toBeCloseTo(0.35, 4);
  });

  it('computes exact ray exit distance for self-hull orbital clearance', () => {
    const obb = createWorldObb({
      kind: 'obb',
      label: 'hull',
      cx: 0,
      cy: 0,
      cz: 0,
      hx: 3,
      hy: 2,
      hz: 30,
    });
    // From origin along +Z (bow): exits at 30 + 0.9 = 30.9.
    expect(rayExitObbInflated(0, 0, 0, 0, 0, 1, 0.9, obb)).toBeCloseTo(30.9, 5);
    // Along +X (beam): exits at 3 + 0.9 = 3.9.
    expect(rayExitObbInflated(0, 0, 0, 1, 0, 0, 0.9, obb)).toBeCloseTo(3.9, 5);

    const cap = createWorldCapsule({
      kind: 'capsule',
      label: 'mast',
      ax: 0,
      ay: 0,
      az: 0,
      bx: 0,
      by: 10,
      bz: 0,
      radiusM: 0.5,
    });
    expect(rayExitCapsuleInflated(0, 5, 0, 1, 0, 0, 0.5, cap)).toBeCloseTo(1.0, 5);
  });
});

describe('CameraCollisionSolver behaviors', () => {
  it('stops perpendicular motion and slides smoothly tangentially along a hull without bounce', () => {
    const solver = new CameraCollisionSolver();
    // Large vertical hull wall spanning x ∈ [-5, 5], y ∈ [-5, 10], z ∈ [-40, 40].
    solver.registerGroup(makeBoxGroup('ship', 0, 2.5, 0, 5, 7.5, 40));

    const out: FreeRoamResolution = {
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      collided: false,
      penetrationResolved: false,
    };

    // Fly diagonally into the +X wall (x = 5): moving (-10, 0, +10) from x = 7, z = 0.
    solver.resolveFreeRoam(7, 2, 0, -3, 2, 10, -20, 0, 20, out);

    expect(out.collided).toBe(true);
    // Must stay outside x = 5 + cameraRadiusM (5.65)
    expect(out.x).toBeGreaterThanOrEqual(5 + DEFAULT_CAMERA_COLLISION_CONFIG.cameraRadiusM - 1e-4);
    // Must slide tangentially along +Z!
    expect(out.z).toBeGreaterThan(8.5);
    // Inward X velocity cancelled (zero bounce -> vx >= 0), tangential Z velocity preserved!
    expect(out.vx).toBeCloseTo(0, 5);
    expect(out.vz).toBeCloseTo(20, 5);
    expect(solver.isPointInsideAnyVessel(out.x, out.y, out.z, 0.65)).toBe(false);
  });

  it('slides cleanly along a 2-plane deck/tower crease and never enters either shape', () => {
    const solver = new CameraCollisionSolver();
    const deck = createWorldObb({
      kind: 'obb',
      label: 'deck',
      cx: 0,
      cy: 0,
      cz: 0,
      hx: 6,
      hy: 1,
      hz: 20,
    });
    const tower = createWorldObb({
      kind: 'obb',
      label: 'tower',
      cx: 0,
      cy: 3.5,
      cz: 0,
      hx: 1.5,
      hy: 2.5,
      hz: 4,
    });
    const group: VesselColliderGroup = {
      id: 'sub',
      kind: 'submarine',
      domain: 'exterior',
      enabled: true,
      boundCenterX: 0,
      boundCenterY: 2,
      boundCenterZ: 0,
      boundRadiusM: 24,
      shapes: [deck, tower],
      accessPoints: [],
    };
    updateGroupBounds(group, 2);
    solver.registerGroup(group);

    const out: FreeRoamResolution = {
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      collided: false,
      penetrationResolved: false,
    };

    // Push diagonally down and inward into the deck (y=1) + tower (+x=1.5) corner while moving +Z.
    let x = 2.6;
    let y = 2.0;
    let z = -3.0;
    for (let step = 0; step < 15; step++) {
      solver.resolveFreeRoam(x, y, z, x - 0.5, y - 0.5, z + 0.4, -10, -10, 8, out);
      x = out.x;
      y = out.y;
      z = out.z;
      expect(solver.isPointInsideAnyVessel(x, y, z, 0.65)).toBe(false);
    }
    // Still alongside tower (z ∈ [-3, 3]): slid smoothly along +Z while staying above deck and outside tower!
    expect(z).toBeGreaterThan(2.0);
    expect(x).toBeGreaterThanOrEqual(1.5 + 0.65 - 1e-3);
    expect(y).toBeGreaterThanOrEqual(1.0 + 0.65 - 1e-3);
  });

  it('pushes a stationary Free Roam camera cleanly out when a moving vessel sails into it', () => {
    const solver = new CameraCollisionSolver();
    const ship = makeBoxGroup('movingDestroyer', 0, 0, -20, 5, 4, 30);
    solver.registerGroup(ship);

    const out: FreeRoamResolution = {
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      collided: false,
      penetrationResolved: false,
    };

    // Stationary camera at (0, 1, 20), clear of ship.
    let camX = 0;
    let camY = 1;
    let camZ = 20;
    solver.resolveFreeRoam(camX, camY, camZ, camX, camY, camZ, 0, 0, 0, out);
    expect(out.collided).toBe(false);

    // Ship advances forward so its hull now engulfs (0, 1, 20).
    for (let tick = 0; tick < 20; tick++) {
      const obb = ship.shapes[0]!;
      if (obb.kind === 'obb') {
        obb.cz += 3.0;
      }
      updateGroupBounds(ship, 2);
      // Camera has zero velocity / no input!
      solver.resolveFreeRoam(camX, camY, camZ, camX, camY, camZ, 0, 0, 0, out);
      camX = out.x;
      camY = out.y;
      camZ = out.z;
      expect(solver.isPointInsideAnyVessel(camX, camY, camZ, 0.65)).toBe(false);
    }
    expect(out.penetrationResolved || Math.hypot(camX, camY - 1, camZ - 20) > 1).toBe(true);
  });

  it('prevents high-speed Free Roam tunneling even at extreme boost velocities', () => {
    const solver = new CameraCollisionSolver();
    solver.registerGroup(makeBoxGroup('merchant', 0, 0, 0, 8.4, 7, 59));

    const out: FreeRoamResolution = {
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      collided: false,
      penetrationResolved: false,
    };

    // Try to teleport 200 m straight through the ship in a single step!
    solver.resolveFreeRoam(-60, 2, 0, 140, 2, 0, 540, 0, 0, out);
    expect(out.collided).toBe(true);
    // Must stop on the -X side (x <= -8.4 - 0.65 = -9.05), NEVER tunnel to +X!
    expect(out.x).toBeLessThanOrEqual(-8.4 - DEFAULT_CAMERA_COLLISION_CONFIG.cameraRadiusM + 1e-3);
    expect(solver.isPointInsideAnyVessel(out.x, out.y, out.z, 0.65)).toBe(false);
  });

  it('shortens orbital distance for external obstacles, clears own hull along bow/stern, and recovers smoothly', () => {
    const solver = new CameraCollisionSolver();
    const subShapes = UBOAT_EXTERIOR_COLLIDERS.map((s) =>
      s.kind === 'obb' ? createWorldObb(s) : createWorldCapsule(s),
    );
    const subGroup: VesselColliderGroup = {
      id: 'submarine',
      kind: 'submarine',
      domain: 'exterior',
      enabled: true,
      boundCenterX: 0,
      boundCenterY: 0,
      boundCenterZ: 0,
      boundRadiusM: 40,
      shapes: subShapes,
      accessPoints: [],
    };
    updateGroupBounds(subGroup, 2);
    solver.registerGroup(subGroup);
    solver.setHostVessel('submarine');

    const res: OrbitResolution = {
      radius: 86,
      x: 0,
      y: 0,
      z: 0,
      squeezed: false,
      collided: false,
    };

    // 1. Close zoom along the bow (+Z) at desiredRadius = 14 m (inside 32.65 m bow):
    //    must immediately push outside the bow without penetrating!
    solver.resolveOrbit(0, 0, 0, 0, 0, 1, 14, 14, 14, 650, 1 / 60, 'submarine', res);
    expect(res.collided).toBe(true);
    expect(res.radius).toBeGreaterThan(33.2);
    expect(solver.isPointInsideAnyVessel(res.x, res.y, res.z, 0.65)).toBe(false);

    // 2. Orbit to the beam (+X) at desiredRadius = 14 m -> smoothly recovers down to 14 m!
    let prevR = res.radius;
    solver.resolveOrbit(0, 0, 0, 1, 0, 0, 14, prevR, 14, 650, 0.1, 'submarine', res);
    // Smooth recovery: strictly between 14 and prevR on the first step, never jumping harshly.
    expect(res.radius).toBeLessThan(prevR);
    expect(res.radius).toBeGreaterThan(14.5);
    for (let i = 0; i < 60; i++) {
      prevR = res.radius;
      solver.resolveOrbit(0, 0, 0, 1, 0, 0, 14, prevR, 14, 650, 0.05, 'submarine', res);
    }
    expect(res.radius).toBeCloseTo(14, 1);

    // 3. External merchant ship passes along +X between target (0) and camera (desiredRadius = 86 m).
    const merchant = makeBoxGroup('merchant', 45, 0, 0, 8, 8, 55);
    solver.registerGroup(merchant);

    // Immediate pull-in ahead of the merchant's near side (x = 45 - 8 = 37 m).
    solver.resolveOrbit(0, 0, 0, 1, 0, 0, 86, 86, 14, 650, 1 / 60, 'submarine', res);
    expect(res.collided).toBe(true);
    expect(res.radius).toBeLessThanOrEqual(
      37 - DEFAULT_CAMERA_COLLISION_CONFIG.cameraRadiusM + 0.05,
    );
    expect(solver.isPointInsideAnyVessel(res.x, res.y, res.z, 0.65)).toBe(false);

    // 4. Merchant sails away -> orbital distance smoothly recovers back to desired 86 m!
    solver.unregisterGroup('merchant');
    const pulledInR = res.radius;
    solver.resolveOrbit(0, 0, 0, 1, 0, 0, 86, pulledInR, 14, 650, 0.08, 'submarine', res);
    expect(res.radius).toBeGreaterThan(pulledInR);
    expect(res.radius).toBeLessThan(86);
    for (let i = 0; i < 60; i++) {
      solver.resolveOrbit(0, 0, 0, 1, 0, 0, 86, res.radius, 14, 650, 0.05, 'submarine', res);
    }
    expect(res.radius).toBeCloseTo(86, 1);
  });

  it('culls distant convoy vessels via broadphase bounding spheres', () => {
    const solver = new CameraCollisionSolver();
    for (let i = 0; i < 20; i++) {
      solver.registerGroup(makeBoxGroup(`ship_${i}`, i * 400, 0, i * 400, 8, 8, 55));
    }
    const out: FreeRoamResolution = {
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      collided: false,
      penetrationResolved: false,
    };
    solver.resolveFreeRoam(15, 5, 0, 16, 5, 1, 1, 0, 1, out);
    expect(solver.diagnostics.activeVesselCount).toBe(20);
    // Only the nearby vessel at index 0 should pass broadphase culling!
    expect(solver.diagnostics.testedVesselCount).toBe(1);
  });

  it('isolates exterior and future interior collision domains cleanly', () => {
    const solver = new CameraCollisionSolver();
    // Exterior submarine hull envelope
    solver.registerGroup(makeBoxGroup('submarine', 0, 0, 0, 3, 2, 30, 'exterior', 'submarine'));
    // Future interior bulkhead inside the pressure hull
    solver.registerGroup(
      makeBoxGroup('submarine_interior', 0, -1.5, 4, 2.2, 2, 0.3, 'interior', 'submarine'),
    );

    // In 'exterior' domain: exterior hull blocks, interior bulkhead does NOT.
    expect(solver.domainState.activeDomain).toBe('exterior');
    expect(solver.isPointInsideAnyVessel(0, -1.5, 4, 0.4, 'exterior')).toBe(true);
    expect(solver.isPointInsideAnyVessel(0, -1.5, 0, 0.4, 'interior')).toBe(false);

    // Transition to 'interior' domain: interior bulkhead blocks, exterior envelope does NOT block movement inside!
    expect(solver.transitionDomain('interior', 'submarine', 'controlRoom')).toBe(true);
    expect(solver.domainState.activeDomain).toBe('interior');
    expect(solver.domainState.activeCompartmentId).toBe('controlRoom');

    const out: FreeRoamResolution = {
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      collided: false,
      penetrationResolved: false,
    };
    // Moving inside the compartment along +Z stops cleanly at the interior bulkhead (z = 4 - 0.3 = 3.7).
    solver.resolveFreeRoam(0, -1.5, 0, 0, -1.5, 6, 0, 0, 6, out);
    expect(out.collided).toBe(true);
    expect(out.z).toBeLessThanOrEqual(3.7 - DEFAULT_CAMERA_COLLISION_CONFIG.cameraRadiusM + 0.05);
    expect(solver.isPointInsideAnyVessel(out.x, out.y, out.z, 0.65, 'interior')).toBe(false);

    // Transition back to exterior cleanly.
    expect(solver.transitionDomain('exterior')).toBe(true);
    expect(solver.domainState.activeDomain).toBe('exterior');
    expect(solver.domainState.activeCompartmentId).toBeNull();
  });
});
