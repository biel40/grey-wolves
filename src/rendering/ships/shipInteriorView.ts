import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import type { BaseTexture } from '@babylonjs/core/Materials/Textures/baseTexture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import type { MeshData } from '../uboat/meshBuilder.ts';
import { attachUnderwaterOptics, type OceanOpticsUniforms } from '../underwaterOpticsPlugin.ts';
import { splitMeshAtCut } from './hullFracture.ts';
import { SHIP_INTERIOR_CONFIG, type InteriorCompartmentMesh } from './shipInteriors.ts';

/**
 * Dark, rough painted steel for exposed interiors. Vertex colours carry the albedo tint and
 * baked occlusion; one material per ship class is shared by all its ships.
 */
export function createInteriorMaterial(
  name: string,
  scene: Scene,
  detail: BaseTexture | null,
  optics: OceanOpticsUniforms | undefined,
): PBRMaterial {
  const mat = new PBRMaterial(name, scene);
  mat.albedoColor = Color3.White();
  mat.metallic = 0.3;
  mat.roughness = 0.86;
  mat.environmentIntensity = 0.28;
  mat.directIntensity = 0.85;
  // Sky, sun, explosion flash light and persistent ship-fire light.
  mat.maxSimultaneousLights = 4;
  if (detail) {
    mat.detailMap.texture = detail;
    mat.detailMap.isEnabled = true;
    mat.detailMap.diffuseBlendLevel = 0.3;
    mat.detailMap.bumpLevel = 0.4;
    mat.detailMap.roughnessBlendLevel = 0.25;
  }
  attachUnderwaterOptics(mat, optics);
  return mat;
}

/** Where a compartment's meshes hang: the hull node and that node's model-space origin. */
export interface InteriorPlacement {
  readonly parent: TransformNode;
  readonly origin: readonly [number, number, number];
}

interface Piece {
  readonly compartment: number;
  readonly structure: Mesh | null;
  readonly fittings: Mesh | null;
}

/**
 * Babylon meshes of one ship's interior. Compartments are disabled until an opening exposes
 * them. The fittings mesh is dropped beyond the configured LOD distance. Meshes are created
 * once; exposure changes only toggle them, so the frame loop never allocates.
 */
export class ShipInteriorView {
  readonly #scene: Scene;
  readonly #name: string;
  readonly #compartments: readonly InteriorCompartmentMesh[];
  readonly #material: PBRMaterial;
  readonly #exposed: boolean[];
  #pieces: Piece[] = [];
  #split = false;

  constructor(
    scene: Scene,
    name: string,
    compartments: readonly InteriorCompartmentMesh[],
    material: PBRMaterial,
    place: (compartment: number) => InteriorPlacement,
  ) {
    this.#scene = scene;
    this.#name = name;
    this.#compartments = compartments;
    this.#material = material;
    this.#exposed = compartments.map(() => false);
    this.#build(place);
  }

  get exposed(): readonly boolean[] {
    return this.#exposed;
  }

  /** Number of compartments currently drawn (diagnostics, tests). */
  get exposedCount(): number {
    let n = 0;
    for (const e of this.#exposed) if (e) n++;
    return n;
  }

  setExposed(flags: readonly boolean[]): void {
    let changed = false;
    for (let i = 0; i < this.#exposed.length; i++) {
      const value = flags[i] === true;
      if (this.#exposed[i] !== value) {
        this.#exposed[i] = value;
        changed = true;
      }
    }
    if (changed) this.#syncEnabled();
  }

  /**
   * The hull broke at a ragged cut around `breakZ`: compartment meshes are clipped with the
   * same cut as the hull, and each half rides its own body. One-time cost at the break.
   */
  splitAt(
    breakZ: number,
    amplitudeM: number,
    seed: number,
    aft: InteriorPlacement,
    fore: InteriorPlacement,
  ): void {
    if (this.#split) return;
    this.#split = true;
    this.#disposePieces();
    for (let i = 0; i < this.#compartments.length; i++) {
      const c = this.#compartments[i]!;
      const s = splitMeshAtCut(c.structure, breakZ, amplitudeM, seed);
      const f = splitMeshAtCut(c.fittings, breakZ, amplitudeM, seed);
      if (s.aft || f.aft) this.#pieces.push(this.#piece(i, s.aft, f.aft, aft, 'a'));
      if (s.fore || f.fore) this.#pieces.push(this.#piece(i, s.fore, f.fore, fore, 'f'));
    }
    this.#syncEnabled();
  }

  /** Whole hull again (respawn or dev reset): every compartment hidden and re-attached. */
  reset(place: (compartment: number) => InteriorPlacement): void {
    this.#exposed.fill(false);
    if (this.#split) {
      this.#split = false;
      this.#disposePieces();
      this.#build(place);
    } else {
      this.#syncEnabled();
    }
  }

  dispose(): void {
    this.#disposePieces();
  }

  #build(place: (compartment: number) => InteriorPlacement): void {
    for (let i = 0; i < this.#compartments.length; i++) {
      const c = this.#compartments[i]!;
      this.#pieces.push(this.#piece(i, c.structure, c.fittings, place(i), ''));
    }
    this.#syncEnabled();
  }

  #piece(
    compartment: number,
    structure: MeshData | null,
    fittings: MeshData | null,
    at: InteriorPlacement,
    suffix: string,
  ): Piece {
    const id = this.#compartments[compartment]!.id;
    const make = (data: MeshData | null, part: string): Mesh | null => {
      if (!data || data.indices.length === 0) return null;
      const mesh = new Mesh(`${this.#name}_interior_${id}${suffix}_${part}`, this.#scene);
      const vd = new VertexData();
      vd.positions = data.positions;
      vd.normals = data.normals;
      vd.uvs = data.uvs;
      vd.colors = data.colors;
      vd.indices = data.indices;
      vd.applyToMesh(mesh, false);
      mesh.material = this.#material;
      mesh.parent = at.parent;
      mesh.position.set(-at.origin[0], -at.origin[1], -at.origin[2]);
      mesh.isPickable = false;
      mesh.receiveShadows = false;
      return mesh;
    };
    const fittingsMesh = make(fittings, 'fittings');
    fittingsMesh?.addLODLevel(SHIP_INTERIOR_CONFIG.fittingsCullDistanceM, null);
    return { compartment, structure: make(structure, 'structure'), fittings: fittingsMesh };
  }

  #syncEnabled(): void {
    for (const p of this.#pieces) {
      const on = this.#exposed[p.compartment] === true;
      p.structure?.setEnabled(on);
      p.fittings?.setEnabled(on);
    }
  }

  #disposePieces(): void {
    for (const p of this.#pieces) {
      p.structure?.dispose(false, false);
      p.fittings?.dispose(false, false);
    }
    this.#pieces = [];
  }
}
