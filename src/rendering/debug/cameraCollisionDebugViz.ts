/**
 * Development-only 3D debug visualizer for the Camera Collision System (`?camdebug` or
 * `?debug=camera`). Renders every active vessel collider volume (OBBs and capsules), the
 * camera's desired position, its collision-resolved safe position, and the correction vector.
 *
 * Dynamically imported only inside `import.meta.env.DEV` branches so production builds drop it.
 */

import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../../core/lifecycle.ts';
import type { CameraCollisionSolver } from '../cameraCollision/solver.ts';
import type { WorldCapsule, WorldObb } from '../cameraCollision/types.ts';

const COL_SUBMARINE = new Color4(0.22, 0.9, 1.0, 1);
const COL_VESSEL = new Color4(1.0, 0.72, 0.2, 1);
const COL_INTERIOR = new Color4(0.35, 1.0, 0.55, 1);
const COL_HIT = new Color4(1.0, 0.2, 0.25, 1);
const COL_DESIRED = new Color4(1.0, 0.28, 0.9, 1);
const COL_RESOLVED = new Color4(0.25, 1.0, 0.45, 1);
const COL_DELTA = new Color4(1.0, 0.96, 0.22, 1);

const OBB_EDGES = 12;
const CAPSULE_EDGES = 13; // 1 axis + 4 top ring + 4 bottom ring + 4 side rails
const CAMERA_MARKER_EDGES = 19; // desired crosshair (3) + desired sphere rings (12) + resolved crosshair (3) + delta (1)

// 8 corners of unit cube (sx, sy, sz) and 12 edge index pairs.
const CORNER_SIGNS: ReadonlyArray<readonly [number, number, number]> = [
  [-1, -1, -1],
  [1, -1, -1],
  [1, 1, -1],
  [-1, 1, -1],
  [-1, -1, 1],
  [1, -1, 1],
  [1, 1, 1],
  [-1, 1, 1],
];

const CUBE_EDGE_PAIRS: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 0],
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

export class CameraCollisionDebugViz implements Disposable {
  readonly #scene: Scene;
  readonly #lines: Vector3[][] = [];
  readonly #colors: Color4[][] = [];
  readonly #corners: Vector3[] = Array.from({ length: 8 }, () => new Vector3());
  #mesh: LinesMesh | null = null;
  #allocatedSegments = 0;
  #visible: boolean;
  #disposed = false;

  constructor(scene: Scene, visible = true) {
    this.#scene = scene;
    this.#visible = visible;
  }

  get visible(): boolean {
    return this.#visible;
  }

  get mesh(): LinesMesh | null {
    return this.#mesh;
  }

  setVisible(visible: boolean): void {
    this.#visible = visible;
    this.#mesh?.setEnabled(visible);
  }

  /** Refreshes collider wireframes and desired/resolved camera markers in place. */
  update(solver: CameraCollisionSolver): void {
    if (this.#disposed || !this.#visible) return;

    const groups = solver.groups;
    let needed = CAMERA_MARKER_EDGES;
    for (let g = 0; g < groups.length; g++) {
      const grp = groups[g]!;
      if (!grp.enabled) continue;
      for (let i = 0; i < grp.shapes.length; i++) {
        const sh = grp.shapes[i]!;
        if (!sh.enabled) continue;
        needed += sh.kind === 'obb' ? OBB_EDGES : CAPSULE_EDGES;
      }
    }

    if (needed !== this.#allocatedSegments || !this.#mesh) {
      this.#rebuildBuffer(needed);
    }

    const diag = solver.diagnostics;
    let cursor = 0;

    for (let g = 0; g < groups.length; g++) {
      const grp = groups[g]!;
      if (!grp.enabled) continue;
      const baseCol =
        grp.domain === 'interior'
          ? COL_INTERIOR
          : grp.kind === 'submarine'
            ? COL_SUBMARINE
            : COL_VESSEL;

      for (let i = 0; i < grp.shapes.length; i++) {
        const sh = grp.shapes[i]!;
        if (!sh.enabled) continue;
        const isHit = diag.collided && diag.hitVesselId === grp.id && diag.hitShapeIndex === i;
        const col = isHit ? COL_HIT : baseCol;
        if (sh.kind === 'obb') {
          cursor = this.#writeObb(sh, col, cursor);
        } else {
          cursor = this.#writeCapsule(sh, col, cursor);
        }
      }
    }

    // Desired camera marker + collision sphere diamond rings.
    const dx = diag.desiredX;
    const dy = diag.desiredY;
    const dz = diag.desiredZ;
    const r = solver.config.cameraRadiusM;
    cursor = this.#writeCrosshair(dx, dy, dz, 0.45, COL_DESIRED, cursor);
    cursor = this.#writeDiamondRing(dx, dy, dz, r, 0, COL_DESIRED, cursor);
    cursor = this.#writeDiamondRing(dx, dy, dz, r, 1, COL_DESIRED, cursor);
    cursor = this.#writeDiamondRing(dx, dy, dz, r, 2, COL_DESIRED, cursor);

    // Resolved / corrected safe camera marker.
    const rx = diag.resolvedX;
    const ry = diag.resolvedY;
    const rz = diag.resolvedZ;
    cursor = this.#writeCrosshair(rx, ry, rz, 0.35, COL_RESOLVED, cursor);

    // Displacement correction line desired -> resolved.
    this.#setSeg(cursor++, dx, dy, dz, rx, ry, rz, COL_DELTA);

    if (this.#mesh) {
      CreateLineSystem(
        'cameraCollisionDebugViz',
        { lines: this.#lines, colors: this.#colors, instance: this.#mesh },
        this.#scene,
      );
      this.#mesh.refreshBoundingInfo();
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#mesh?.dispose();
    this.#mesh = null;
    this.#lines.length = 0;
    this.#colors.length = 0;
    this.#allocatedSegments = 0;
  }

  #rebuildBuffer(segments: number): void {
    this.#mesh?.dispose();
    this.#mesh = null;
    this.#lines.length = 0;
    this.#colors.length = 0;
    for (let i = 0; i < segments; i++) {
      this.#lines.push([Vector3.Zero(), Vector3.Zero()]);
      this.#colors.push([COL_SUBMARINE, COL_SUBMARINE]);
    }
    const mesh = CreateLineSystem(
      'cameraCollisionDebugViz',
      { lines: this.#lines, colors: this.#colors, updatable: true, useVertexAlpha: false },
      this.#scene,
    );
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.renderingGroupId = 1;
    mesh.setEnabled(this.#visible);
    this.#mesh = mesh;
    this.#allocatedSegments = segments;
  }

  #setSeg(
    idx: number,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    color: Color4,
  ): void {
    const seg = this.#lines[idx];
    const col = this.#colors[idx];
    if (!seg || !col) return;
    seg[0]!.set(ax, ay, az);
    seg[1]!.set(bx, by, bz);
    col[0] = color;
    col[1] = color;
  }

  #writeObb(obb: WorldObb, color: Color4, cursor: number): number {
    for (let c = 0; c < 8; c++) {
      const [sx, sy, sz] = CORNER_SIGNS[c]!;
      const x = sx * obb.hx;
      const y = sy * obb.hy;
      const z = sz * obb.hz;
      this.#corners[c]!.set(
        obb.cx + x * obb.ux + y * obb.vx + z * obb.wx,
        obb.cy + x * obb.uy + y * obb.vy + z * obb.wy,
        obb.cz + x * obb.uz + y * obb.vz + z * obb.wz,
      );
    }
    for (let e = 0; e < CUBE_EDGE_PAIRS.length; e++) {
      const [ia, ib] = CUBE_EDGE_PAIRS[e]!;
      const a = this.#corners[ia]!;
      const b = this.#corners[ib]!;
      this.#setSeg(cursor++, a.x, a.y, a.z, b.x, b.y, b.z, color);
    }
    return cursor;
  }

  #writeCapsule(cap: WorldCapsule, color: Color4, cursor: number): number {
    // Center axis.
    this.#setSeg(cursor++, cap.ax, cap.ay, cap.az, cap.bx, cap.by, cap.bz, color);

    // Orthonormal perpendicular basis (px, py, pz) and (qx, qy, qz).
    let abx = cap.bx - cap.ax;
    let aby = cap.by - cap.ay;
    let abz = cap.bz - cap.az;
    const len = Math.hypot(abx, aby, abz);
    if (len > 1e-6) {
      abx /= len;
      aby /= len;
      abz /= len;
    } else {
      abx = 0;
      aby = 1;
      abz = 0;
    }
    const refX = Math.abs(aby) < 0.9 ? 0 : 1;
    const refY = Math.abs(aby) < 0.9 ? 1 : 0;
    const refZ = 0;
    let px = aby * refZ - abz * refY;
    let py = abz * refX - abx * refZ;
    let pz = abx * refY - aby * refX;
    const pLen = Math.hypot(px, py, pz) || 1;
    px /= pLen;
    py /= pLen;
    pz /= pLen;
    const qx = aby * pz - abz * py;
    const qy = abz * px - abx * pz;
    const qz = abx * py - aby * px;

    const r = cap.radiusM;
    const dirs: ReadonlyArray<readonly [number, number, number]> = [
      [px * r, py * r, pz * r],
      [qx * r, qy * r, qz * r],
      [-px * r, -py * r, -pz * r],
      [-qx * r, -qy * r, -qz * r],
    ];
    for (let i = 0; i < 4; i++) {
      const [ox0, oy0, oz0] = dirs[i]!;
      const [ox1, oy1, oz1] = dirs[(i + 1) % 4]!;
      // End A ring
      this.#setSeg(
        cursor++,
        cap.ax + ox0,
        cap.ay + oy0,
        cap.az + oz0,
        cap.ax + ox1,
        cap.ay + oy1,
        cap.az + oz1,
        color,
      );
      // End B ring
      this.#setSeg(
        cursor++,
        cap.bx + ox0,
        cap.by + oy0,
        cap.bz + oz0,
        cap.bx + ox1,
        cap.by + oy1,
        cap.bz + oz1,
        color,
      );
      // Side rail
      this.#setSeg(
        cursor++,
        cap.ax + ox0,
        cap.ay + oy0,
        cap.az + oz0,
        cap.bx + ox0,
        cap.by + oy0,
        cap.bz + oz0,
        color,
      );
    }
    return cursor;
  }

  #writeCrosshair(
    x: number,
    y: number,
    z: number,
    halfSize: number,
    color: Color4,
    cursor: number,
  ): number {
    this.#setSeg(cursor++, x - halfSize, y, z, x + halfSize, y, z, color);
    this.#setSeg(cursor++, x, y - halfSize, z, x, y + halfSize, z, color);
    this.#setSeg(cursor++, x, y, z - halfSize, x, y, z + halfSize, color);
    return cursor;
  }

  #writeDiamondRing(
    x: number,
    y: number,
    z: number,
    r: number,
    plane: 0 | 1 | 2,
    color: Color4,
    cursor: number,
  ): number {
    if (plane === 0) {
      // XZ ring
      this.#setSeg(cursor++, x + r, y, z, x, y, z + r, color);
      this.#setSeg(cursor++, x, y, z + r, x - r, y, z, color);
      this.#setSeg(cursor++, x - r, y, z, x, y, z - r, color);
      this.#setSeg(cursor++, x, y, z - r, x + r, y, z, color);
    } else if (plane === 1) {
      // XY ring
      this.#setSeg(cursor++, x + r, y, z, x, y + r, z, color);
      this.#setSeg(cursor++, x, y + r, z, x - r, y, z, color);
      this.#setSeg(cursor++, x - r, y, z, x, y - r, z, color);
      this.#setSeg(cursor++, x, y - r, z, x + r, y, z, color);
    } else {
      // YZ ring
      this.#setSeg(cursor++, x, y + r, z, x, y, z + r, color);
      this.#setSeg(cursor++, x, y, z + r, x, y - r, z, color);
      this.#setSeg(cursor++, x, y - r, z, x, y, z - r, color);
      this.#setSeg(cursor++, x, y, z - r, x, y + r, z, color);
    }
    return cursor;
  }
}
