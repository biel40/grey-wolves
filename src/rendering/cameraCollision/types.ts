/**
 * Pure TypeScript contracts and configuration for the centralized Camera Collision System.
 *
 * Independent of simulation navigation/damage physics (`src/simulation/`) and designed with
 * explicit collision domains (`exterior` vs future `interior`) so an explorable Type VII-C
 * interior can plug in later without refactoring the core solver or camera controllers.
 */

/** Collision domain separating exterior observation hulls from future explorable interiors. */
export type CameraCollisionDomain = 'exterior' | 'interior';

/** Collision resolution strategy assigned per camera mode. */
export type CameraCollisionPolicy = 'none' | 'orbit' | 'freeRoam' | 'interiorWalk';

/** Per-mode collision policy specification. */
export interface CameraCollisionPolicySpec {
  readonly policy: CameraCollisionPolicy;
  readonly domain: CameraCollisionDomain;
}

/** Tunable parameters for the camera collision solver (SI units: metres, seconds). */
export interface CameraCollisionConfig {
  /**
   * Physical camera collision sphere radius (m). Sized above the near-clip frustum corner
   * distance (`minZ <= 0.25 m`, `fov = 0.9 rad`, ultrawide aspect up to 2.4 -> ~0.40 m)
   * so the near clip plane never clips hull plating at any angle.
   */
  readonly cameraRadiusM: number;
  /** Thin standoff buffer (m) kept outside resolved surfaces to prevent grazing jitter. */
  readonly skinWidthM: number;
  /** Maximum collide-and-slide iterations per frame for Free Roam tangential sliding. */
  readonly maxSlideIterations: number;
  /** Maximum iterative depenetration passes when resolving dynamic vessel overlaps. */
  readonly maxDepenetrationIterations: number;
  /** Exponential recovery rate (1/s) when an orbital camera returns to desired distance. */
  readonly orbitRecoveryRatePerS: number;
  /** Extra clearance margin (m) around the tethered vessel's own hull in orbit/chase modes. */
  readonly selfOrbitClearanceM: number;
  /** Extra margin (m) added to vessel broadphase bounding spheres. */
  readonly broadphasePaddingM: number;
}

export const DEFAULT_CAMERA_COLLISION_CONFIG: CameraCollisionConfig = Object.freeze({
  cameraRadiusM: 0.65,
  skinWidthM: 0.04,
  maxSlideIterations: 4,
  maxDepenetrationIterations: 6,
  orbitRecoveryRatePerS: 5.0,
  selfOrbitClearanceM: 0.25,
  broadphasePaddingM: 2.0,
});

export type ColliderShapeKind = 'obb' | 'capsule';

/** Simplified oriented bounding box defined in a vessel/part local frame. */
export interface LocalObbSpec {
  readonly kind: 'obb';
  readonly label: string;
  /** Center in local node coordinates (metres). */
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  /** Half-extents along local X, Y, Z (metres). */
  readonly hx: number;
  readonly hy: number;
  readonly hz: number;
  /**
   * Optional aft/fore rake angle (radians) around local X so funnels tilt accurately:
   * local Y axis = `(0, cos(rakeRad), -sin(rakeRad))`. Defaults to 0.
   */
  readonly rakeRad?: number;
}

/** Simplified capsule defined by two endpoints and a radius in a vessel/part local frame. */
export interface LocalCapsuleSpec {
  readonly kind: 'capsule';
  readonly label: string;
  readonly ax: number;
  readonly ay: number;
  readonly az: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly radiusM: number;
}

export type LocalColliderSpec = LocalObbSpec | LocalCapsuleSpec;

/** Mutable world-space OBB updated in place each frame (zero heap allocations). */
export interface WorldObb {
  readonly kind: 'obb';
  readonly label: string;
  enabled: boolean;
  cx: number;
  cy: number;
  cz: number;
  ux: number;
  uy: number;
  uz: number;
  vx: number;
  vy: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  hx: number;
  hy: number;
  hz: number;
  boundR: number;
}

/** Mutable world-space capsule updated in place each frame (zero heap allocations). */
export interface WorldCapsule {
  readonly kind: 'capsule';
  readonly label: string;
  enabled: boolean;
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  radiusM: number;
  cx: number;
  cy: number;
  cz: number;
  boundR: number;
}

export type WorldColliderShape = WorldObb | WorldCapsule;

/**
 * Architectural hook for future exterior <-> interior transitions (e.g. Type VII-C conning
 * tower hatch or crew station companionways). No interior geometry is implemented yet.
 */
export interface InteriorAccessPoint {
  readonly id: string;
  readonly vesselId: string;
  readonly kind: 'hatch' | 'station' | 'companionway';
  /** Exterior approach position in vessel-local space (m). */
  readonly exteriorLocalX: number;
  readonly exteriorLocalY: number;
  readonly exteriorLocalZ: number;
  /** Interior landing position in vessel-local space (m). */
  readonly interiorLocalX: number;
  readonly interiorLocalY: number;
  readonly interiorLocalZ: number;
  /** Activation proximity radius (m). */
  readonly radiusM: number;
  /** Target compartment identifier once interior exploration is implemented. */
  readonly compartmentId: string;
}

/** Live world-space coordinates for a registered interior access point. */
export interface WorldAccessPoint {
  readonly spec: InteriorAccessPoint;
  worldX: number;
  worldY: number;
  worldZ: number;
}

/** Current camera collision domain state (defaults to `exterior`). */
export interface CameraDomainState {
  activeDomain: CameraCollisionDomain;
  hostVesselId: string | null;
  activeCompartmentId: string | null;
}

export type VesselColliderKind = 'submarine' | 'destroyer' | 'merchant' | 'tanker' | 'generic';

/** Dynamic collection of silhouette-fitted collider shapes belonging to one vessel and domain. */
export interface VesselColliderGroup {
  readonly id: string;
  readonly kind: VesselColliderKind;
  readonly domain: CameraCollisionDomain;
  enabled: boolean;
  boundCenterX: number;
  boundCenterY: number;
  boundCenterZ: number;
  boundRadiusM: number;
  readonly shapes: WorldColliderShape[];
  readonly accessPoints: WorldAccessPoint[];
}

/** Reusable per-frame diagnostic snapshot for dev debug visualization and telemetry. */
export interface CameraCollisionDiagnostics {
  policy: CameraCollisionPolicy;
  domain: CameraCollisionDomain;
  collided: boolean;
  penetrationResolved: boolean;
  hitVesselId: string | null;
  hitShapeIndex: number;
  desiredX: number;
  desiredY: number;
  desiredZ: number;
  resolvedX: number;
  resolvedY: number;
  resolvedZ: number;
  desiredOrbitRadius: number;
  resolvedOrbitRadius: number;
  activeVesselCount: number;
  testedVesselCount: number;
  activeShapeCount: number;
}

export function createWorldObb(spec: LocalObbSpec): WorldObb {
  return {
    kind: 'obb',
    label: spec.label,
    enabled: true,
    cx: spec.cx,
    cy: spec.cy,
    cz: spec.cz,
    ux: 1,
    uy: 0,
    uz: 0,
    vx: 0,
    vy: 1,
    vz: 0,
    wx: 0,
    wy: 0,
    wz: 1,
    hx: spec.hx,
    hy: spec.hy,
    hz: spec.hz,
    boundR: Math.hypot(spec.hx, spec.hy, spec.hz),
  };
}

export function createWorldCapsule(spec: LocalCapsuleSpec): WorldCapsule {
  const cx = (spec.ax + spec.bx) * 0.5;
  const cy = (spec.ay + spec.by) * 0.5;
  const cz = (spec.az + spec.bz) * 0.5;
  const halfLen = Math.hypot(spec.bx - spec.ax, spec.by - spec.ay, spec.bz - spec.az) * 0.5;
  return {
    kind: 'capsule',
    label: spec.label,
    enabled: true,
    ax: spec.ax,
    ay: spec.ay,
    az: spec.az,
    bx: spec.bx,
    by: spec.by,
    bz: spec.bz,
    radiusM: spec.radiusM,
    cx,
    cy,
    cz,
    boundR: halfLen + spec.radiusM,
  };
}

export function createWorldShape(spec: LocalColliderSpec): WorldColliderShape {
  return spec.kind === 'obb' ? createWorldObb(spec) : createWorldCapsule(spec);
}

export function createCollisionDiagnostics(): CameraCollisionDiagnostics {
  return {
    policy: 'none',
    domain: 'exterior',
    collided: false,
    penetrationResolved: false,
    hitVesselId: null,
    hitShapeIndex: -1,
    desiredX: 0,
    desiredY: 0,
    desiredZ: 0,
    resolvedX: 0,
    resolvedY: 0,
    resolvedZ: 0,
    desiredOrbitRadius: 0,
    resolvedOrbitRadius: 0,
    activeVesselCount: 0,
    testedVesselCount: 0,
    activeShapeCount: 0,
  };
}
