/**
 * Development-only view of the hull contact system (`?colliders`): the convex volumes of every
 * vessel near the camera, live contact points with their normals and recent blows coloured by
 * severity. Dynamically imported inside `import.meta.env.DEV` branches.
 */

import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../../core/lifecycle.ts';
import type { CollisionSeverity } from '../../simulation/collisionDamage.ts';
import type { HullShape } from '../../simulation/collisionShapes.ts';
import type { NavalCollisionSystem } from '../../simulation/navalCollisions.ts';
import type { SimulationSnapshot } from '../../simulation/types.ts';

const RANGE_M = 900;
const RING = 6;
const NORMAL_LENGTH_M = 8;
const HULL = new Color4(1, 0.72, 0.2, 1);
const BOAT = new Color4(0.22, 0.9, 1, 1);
const TOUCHING = new Color4(1, 0.35, 0.9, 1);
const SEVERITY: Readonly<Record<CollisionSeverity, Color4>> = {
  light: new Color4(0.4, 1, 0.5, 1),
  moderate: new Color4(1, 0.95, 0.25, 1),
  severe: new Color4(1, 0.55, 0.1, 1),
  critical: new Color4(1, 0.1, 0.15, 1),
};

export class HullContactDebugViz implements Disposable {
  readonly #scene: Scene;
  readonly #lines: Vector3[][] = [];
  readonly #colors: Color4[][] = [];
  #used = 0;
  #mesh: LinesMesh | null = null;
  #meshLines = 0;

  constructor(scene: Scene) {
    this.#scene = scene;
  }

  update(
    system: NavalCollisionSystem,
    snapshot: SimulationSnapshot,
    surfacedDraughtM: number,
    cameraX: number,
    cameraZ: number,
  ): void {
    this.#used = 0;
    const contacts = snapshot.collisionContacts ?? [];
    this.#hull(system.shapeOf(snapshot.submarine, surfacedDraughtM), BOAT);
    for (const ship of snapshot.ships) {
      if (Math.hypot(ship.positionM.x - cameraX, ship.positionM.z - cameraZ) > RANGE_M) continue;
      const touching = contacts.some((c) => c.aId === ship.id || c.bId === ship.id);
      this.#hull(system.shapeOf(ship, surfacedDraughtM), touching ? TOUCHING : HULL);
    }
    for (const c of contacts) {
      const { x, z } = c.positionM;
      const y = c.heightM;
      const color = SEVERITY[c.severity];
      const n = NORMAL_LENGTH_M;
      this.#cross(x, y, z, 0.8, color);
      this.#segment(x, y, z, x + c.normalX * n, y + c.normalY * n, z + c.normalZ * n, color);
    }
    for (const e of snapshot.collisionEvents ?? []) {
      if (e.kind !== 'impact') continue;
      this.#cross(e.positionM.x, e.heightM, e.positionM.z, 2.5, SEVERITY[e.severity]);
    }
    this.#draw();
  }

  dispose(): void {
    this.#mesh?.dispose();
    this.#mesh = null;
  }

  #hull(shape: HullShape, color: Color4): void {
    const v = shape.verts;
    for (let p = 0; p < shape.hull.parts.length; p++) {
      const at = p * RING * 2;
      for (let i = 0; i < RING; i++) {
        const next = (i + 1) % RING;
        this.#edge(v, at + i, at + next, color);
        this.#edge(v, at + RING + i, at + RING + next, color);
        this.#edge(v, at + i, at + RING + i, color);
      }
    }
  }

  #edge(v: Float64Array, a: number, b: number, color: Color4): void {
    this.#segment(
      v[a * 3]!,
      v[a * 3 + 1]!,
      v[a * 3 + 2]!,
      v[b * 3]!,
      v[b * 3 + 1]!,
      v[b * 3 + 2]!,
      color,
    );
  }

  #cross(x: number, y: number, z: number, r: number, color: Color4): void {
    this.#segment(x - r, y, z, x + r, y, z, color);
    this.#segment(x, y - r, z, x, y + r, z, color);
    this.#segment(x, y, z - r, x, y, z + r, color);
  }

  #segment(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    color: Color4,
  ): void {
    const i = this.#used++;
    this.#lines[i] ??= [new Vector3(), new Vector3()];
    this.#colors[i] ??= [color, color];
    this.#lines[i]![0]!.set(ax, ay, az);
    this.#lines[i]![1]!.set(bx, by, bz);
    this.#colors[i]![0] = this.#colors[i]![1] = color;
  }

  #draw(): void {
    // Spare segments collapse to a point, so the mesh is rebuilt only when it has to grow.
    for (let i = this.#used; i < this.#lines.length; i++) {
      this.#lines[i]![0]!.setAll(0);
      this.#lines[i]![1]!.setAll(0);
    }
    if (!this.#mesh || this.#meshLines !== this.#lines.length) {
      this.#mesh?.dispose();
      this.#mesh = CreateLineSystem(
        'hullContactDebugViz',
        { lines: this.#lines, colors: this.#colors, updatable: true, useVertexAlpha: false },
        this.#scene,
      );
      this.#mesh.isPickable = false;
      this.#mesh.alwaysSelectAsActiveMesh = true;
      this.#mesh.renderingGroupId = 1;
      this.#meshLines = this.#lines.length;
      return;
    }
    CreateLineSystem(
      'hullContactDebugViz',
      { lines: this.#lines, colors: this.#colors, instance: this.#mesh },
      this.#scene,
    );
  }
}
