import { buildFittings, FLAK_DEFAULT_ELEVATION } from './fittingsGeometry.ts';
import { buildHull, HULL_LODS } from './hullGeometry.ts';
import { MeshBuilder, type MeshData, type Vec3 } from './meshBuilder.ts';
import { buildTower, TOWER_LODS } from './towerGeometry.ts';

/**
 * Assembles the Type VIIC exterior into renderable data, framework-free:
 * - four static LODs, each at most one mesh per material (3 draw calls);
 * - at LOD0 the movable parts (planes, rudders, propellers, periscopes, guns) are
 *   separate meshes under pivots so they can be animated; farther LODs bake them in.
 * Built once per page and cached: generation is deterministic.
 */

export type MaterialSlot = 'paint' | 'wood' | 'palette';
export const MATERIAL_SLOTS: readonly MaterialSlot[] = ['paint', 'wood', 'palette'];

export interface ModelMesh {
  readonly material: MaterialSlot;
  readonly data: MeshData;
}

export interface ModelLod {
  /** This LOD is used from the previous LOD's distance up to this camera distance. */
  readonly maxDistanceM: number;
  readonly meshes: readonly ModelMesh[];
  readonly triangles: number;
}

export interface AnimatedPartData {
  readonly name: string;
  /** Pivot in model space; geometry is relative to it. */
  readonly pivot: Vec3;
  readonly parent: string | null;
  readonly meshes: readonly ModelMesh[];
  /** Rest pose (radians) applied at creation. */
  readonly restRotationX: number;
  readonly restRotationY: number;
}

export interface UboatModelData {
  readonly lods: readonly ModelLod[];
  readonly animated: readonly AnimatedPartData[];
  /** LOD0 including the separate animated parts. */
  readonly lod0Triangles: number;
}

/** Camera distances (m) at which each LOD hands over to the next; scaled by quality. */
export const LOD_DISTANCES_M: readonly number[] = [90, 240, 650, Number.POSITIVE_INFINITY];

function toMeshes(groups: Record<MaterialSlot, MeshBuilder[]>): ModelMesh[] {
  const meshes: ModelMesh[] = [];
  for (const slot of MATERIAL_SLOTS) {
    const merged = new MeshBuilder();
    for (const b of groups[slot]) merged.append(b);
    if (merged.triangleCount > 0) meshes.push({ material: slot, data: merged.toMeshData() });
  }
  return meshes;
}

const triangleCount = (meshes: readonly ModelMesh[]): number =>
  meshes.reduce((n, m) => n + m.data.indices.length / 3, 0);

let cache: UboatModelData | null = null;

export function buildUboatModel(): UboatModelData {
  if (cache) return cache;
  const lods: ModelLod[] = [];
  let animated: AnimatedPartData[] = [];
  for (let i = 0; i < 4; i++) {
    const hull = buildHull(HULL_LODS[i]!);
    const tower = buildTower(TOWER_LODS[i]!);
    const fittings = buildFittings({ detail: i as 0 | 1 | 2 | 3, separateAnimated: i === 0 });
    const meshes = toMeshes({
      paint: [hull.paint, tower.paint, fittings.static.paint],
      wood: [hull.wood, tower.wood, fittings.static.wood],
      palette: [tower.palette, fittings.static.palette],
    });
    lods.push({ maxDistanceM: LOD_DISTANCES_M[i]!, meshes, triangles: triangleCount(meshes) });
    if (i === 0) {
      animated = fittings.animated.map((a) => ({
        name: a.name,
        pivot: a.pivot,
        parent: a.parent,
        meshes: toMeshes({ paint: [a.paint], wood: [a.wood], palette: [a.palette] }),
        restRotationX: a.name === 'flakElevation' ? -FLAK_DEFAULT_ELEVATION : 0,
        restRotationY: a.name === 'flakTraverse' ? Math.PI : 0,
      }));
    }
  }
  const lod0Triangles =
    lods[0]!.triangles + animated.reduce((n, a) => n + triangleCount(a.meshes), 0);
  cache = { lods, animated, lod0Triangles };
  return cache;
}
