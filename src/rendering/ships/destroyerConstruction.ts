import type { GunMountLayout } from '../../simulation/vesselClasses.ts';
import {
  MeshBuilder,
  box,
  tube,
  vec3,
  extrude,
  type MeshData,
  type Vec3,
} from '../uboat/meshBuilder.ts';
/** Dimension table shared across destroyer archetypes (`gClassDestroyer`, `tribalClassDestroyer`, etc.). */
export interface DestroyerDimensions {
  readonly lengthOverallM: number;
  readonly halfLengthM: number;
  readonly beamM: number;
  readonly halfBeamM: number;
  readonly draughtM: number;
  readonly forecastleBreakZ: number;
  readonly forecastleFreeboardM: number;
  readonly waistFreeboardM: number;
  readonly bridgeTopY: number;
  readonly foreFunnelTopY: number;
  readonly aftFunnelTopY: number;
  readonly foremastTopY: number;
  readonly mainmastTopY: number;
}

/** Raked elliptical funnels: centre Z, base and top Y, semi-axes, rake (rad). */
export interface DestroyerFunnelSpec {
  readonly z: number;
  readonly baseY: number;
  readonly topY: number;
  readonly rx: number;
  readonly rz: number;
  readonly rakeRad: number;
}

/** Model-space centre of a funnel's top opening (follows the rake). */
export function destroyerFunnelMouth(f: DestroyerFunnelSpec): readonly [number, number, number] {
  const h = f.topY - f.baseY;
  return [0, f.topY, f.z - Math.sin(f.rakeRad) * h];
}

export type DestroyerMaterialSlot = 'hull' | 'superstructure' | 'deck' | 'palette' | 'damage';

export const DESTROYER_MATERIAL_SLOTS: readonly DestroyerMaterialSlot[] = [
  'hull',
  'superstructure',
  'deck',
  'palette',
  'damage',
];

export interface DestroyerModelMesh {
  readonly material: DestroyerMaterialSlot;
  readonly data: MeshData;
}

export interface DestroyerLodData {
  readonly meshes: readonly DestroyerModelMesh[];
  readonly triangles: number;
}

export interface DestroyerAnimatedPart {
  readonly id: 'propellerStbd' | 'propellerPort' | 'rudder';
  readonly pivot: readonly [number, number, number];
  readonly material: DestroyerMaterialSlot;
  readonly data: MeshData;
}

/** One trainable gun mount (see `buildGunMountPart`), placed from the class artillery layout. */
export interface DestroyerGunPart {
  readonly id: string;
  readonly mount: GunMountLayout;
  /** Shield & carriage (superstructure material), origin at the mount centre on deck. */
  readonly shield: MeshData;
  /** Breech, cradle, barrel & recuperator (palette material), origin at the trunnion. */
  readonly barrel: MeshData;
  /** Trunnion position in the mount's training frame, m. */
  readonly trunnion: readonly [number, number, number];
  /** Muzzle distance from the trunnion along the bore, m. */
  readonly muzzleZ: number;
  /** Lateral X offsets for twin-barrel turrets in the elevation frame (omitted = single barrel at X=0). */
  readonly barrelOffsetsX?: readonly number[];
}

export interface DestroyerModelData {
  readonly lods: readonly [DestroyerLodData, DestroyerLodData, DestroyerLodData];
  readonly animatedParts: readonly DestroyerAnimatedPart[];
  /** Trainable main mounts A, B, X, Y (shared by every LOD). */
  readonly gunMounts: readonly DestroyerGunPart[];
  /** Reusable jagged petaled torpedo breach cavity scaled to destroyer plating (outward = +X). */
  readonly breachMesh: MeshData;
  /** Reusable blast scorch halo patch (outward = +X). */
  readonly scorchQuadMesh: MeshData;
}

// ---------------------------------------------------------------------------
// Palette swatches (8 x 4 grid) shared with destroyerTextures.ts.
// ---------------------------------------------------------------------------

export const DESTROYER_PALETTE_COLS = 8;
export const DESTROYER_PALETTE_ROWS = 4;

export interface DestroyerSwatch {
  readonly cell: number;
  readonly color: readonly [number, number, number];
  readonly roughness: number;
  readonly metallic: number;
  readonly pattern: 'steel' | 'canvas' | 'wood' | 'funnel' | 'glass' | 'metal' | 'rust';
}

export const DESTROYER_SWATCHES = Object.freeze({
  admiraltyGrey: {
    cell: 0,
    color: [118, 127, 134],
    roughness: 0.64,
    metallic: 0.18,
    pattern: 'steel',
  },
  admiraltyDark: {
    cell: 1,
    color: [76, 84, 92],
    roughness: 0.66,
    metallic: 0.24,
    pattern: 'steel',
  },
  deckCorticine: {
    cell: 2,
    color: [64, 72, 78],
    roughness: 0.78,
    metallic: 0.12,
    pattern: 'steel',
  },
  funnelBlack: { cell: 3, color: [24, 26, 29], roughness: 0.86, metallic: 0.08, pattern: 'funnel' },
  funnelBand: { cell: 4, color: [40, 44, 49], roughness: 0.8, metallic: 0.1, pattern: 'funnel' },
  gunSteel: { cell: 5, color: [52, 58, 64], roughness: 0.44, metallic: 0.78, pattern: 'steel' },
  hullRed: { cell: 6, color: [106, 40, 34], roughness: 0.72, metallic: 0.08, pattern: 'steel' },
  mastGrey: { cell: 7, color: [128, 136, 142], roughness: 0.62, metallic: 0.2, pattern: 'steel' },
  canvasDodger: {
    cell: 8,
    color: [188, 184, 172],
    roughness: 0.88,
    metallic: 0,
    pattern: 'canvas',
  },
  glass: { cell: 9, color: [18, 28, 36], roughness: 0.08, metallic: 0.28, pattern: 'glass' },
  bronze: { cell: 10, color: [162, 120, 68], roughness: 0.3, metallic: 0.94, pattern: 'metal' },
  brass: { cell: 11, color: [194, 160, 78], roughness: 0.26, metallic: 0.92, pattern: 'metal' },
  boatWhite: {
    cell: 12,
    color: [192, 190, 182],
    roughness: 0.68,
    metallic: 0.04,
    pattern: 'steel',
  },
  boatWood: { cell: 13, color: [116, 88, 56], roughness: 0.78, metallic: 0.02, pattern: 'wood' },
  wireRope: { cell: 14, color: [50, 54, 58], roughness: 0.54, metallic: 0.72, pattern: 'metal' },
  carleyBuff: {
    cell: 15,
    color: [136, 134, 124],
    roughness: 0.82,
    metallic: 0.04,
    pattern: 'canvas',
  },
  depthChargeGrey: {
    cell: 16,
    color: [84, 92, 98],
    roughness: 0.58,
    metallic: 0.42,
    pattern: 'steel',
  },
  darkSteel: { cell: 17, color: [38, 42, 47], roughness: 0.54, metallic: 0.56, pattern: 'steel' },
  flueInterior: {
    cell: 18,
    color: [14, 15, 17],
    roughness: 0.96,
    metallic: 0.04,
    pattern: 'funnel',
  },
  rust: { cell: 19, color: [108, 56, 34], roughness: 0.86, metallic: 0.18, pattern: 'rust' },
  ensignWhite: {
    cell: 20,
    color: [204, 204, 198],
    roughness: 0.86,
    metallic: 0,
    pattern: 'canvas',
  },
  ensignRed: { cell: 21, color: [158, 36, 34], roughness: 0.84, metallic: 0, pattern: 'canvas' },
  ensignBlue: { cell: 22, color: [30, 47, 83], roughness: 0.87, metallic: 0, pattern: 'canvas' },
} as const satisfies Record<string, DestroyerSwatch>);

export type DestroyerSwatchName = keyof typeof DESTROYER_SWATCHES;

function swatchUv(name: DestroyerSwatchName): [number, number] {
  const cell = DESTROYER_SWATCHES[name].cell;
  const col = cell % DESTROYER_PALETTE_COLS;
  const row = Math.floor(cell / DESTROYER_PALETTE_COLS);
  return [(col + 0.5) / DESTROYER_PALETTE_COLS, (row + 0.5) / DESTROYER_PALETTE_ROWS];
}

export function paintSwatch(b: MeshBuilder, firstVertex: number, name: DestroyerSwatchName): void {
  const [u, v] = swatchUv(name);
  const uvs = b.uvs;
  for (let i = firstVertex; i < b.vertexCount; i++) {
    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  }
}

export interface BuilderSlots {
  hull: MeshBuilder;
  superstructure: MeshBuilder;
  deck: MeshBuilder;
  palette: MeshBuilder;
  damage: MeshBuilder;
}

export function createSlots(): BuilderSlots {
  return {
    hull: new MeshBuilder(),
    superstructure: new MeshBuilder(),
    deck: new MeshBuilder(),
    palette: new MeshBuilder(),
    damage: new MeshBuilder(),
  };
}

export function finalizeLod(slots: BuilderSlots): DestroyerLodData {
  const meshes: DestroyerModelMesh[] = [];
  let triangles = 0;
  for (const slot of DESTROYER_MATERIAL_SLOTS) {
    const builder = slots[slot];
    if (builder.triangleCount === 0) continue;
    const data = builder.toMeshData();
    meshes.push({ material: slot, data });
    triangles += builder.triangleCount;
  }
  return { meshes, triangles };
}

export const G_PENNANTS = ['H31', 'H05', 'H37'] as const;
export type DetailLevel = 0 | 1 | 2;
export const sides = [-1, 1] as const;

/** All small fittings are baked into the existing palette mesh, including on fractured ships. */
export function rod(
  b: MeshBuilder,
  paint: DestroyerSwatchName,
  r: number,
  ...points: Vec3[]
): void {
  paintSwatch(b, tube(b, points, r, r < 0.06 ? 3 : 6, false), paint);
}
export function block(
  b: MeshBuilder,
  paint: DestroyerSwatchName,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  l: number,
  ry = 0,
): void {
  const v = box(b, w, h, l);
  b.place({ x, y, z, ry }, v);
  paintSwatch(b, v, paint);
}

/** Deck plan, looking down. Short diagonal facets catch the light independently. */
export type Plan = readonly (readonly [number, number])[];
export function plan(half: number, aft: number, fore: number, cut: number, sternCut = cut): Plan {
  return [
    [-half + sternCut, aft],
    [half - sternCut, aft],
    [half, aft + sternCut],
    [half, fore - cut],
    [half - cut, fore],
    [-half + cut, fore],
    [-half, fore - cut],
    [-half, aft + sternCut],
  ];
}

export function tier(b: MeshBuilder, outline: Plan, bottom: number, top: number): void {
  const v = extrude(b, outline, top - bottom);
  b.place({ y: (top + bottom) / 2, rx: Math.PI / 2 }, v);
  b.mapUvs(
    (x, y, z, nx, ny) =>
      Math.abs(ny) > 0.7 ? [x / 9, z / 9] : [(Math.abs(nx) > 0.7 ? z : x) / 9, y / 9],
    v,
  );
  b.shade((_x, y) => (y < bottom + 0.01 ? 0.64 : 1), v);
}

/** Hollow splinter shields, open above and faced on both sides. */
export function screen(b: MeshBuilder, outline: Plan, y: number, h: number, lip: boolean): void {
  for (let i = 0; i < outline.length; i++) {
    const [x, z] = outline[i]!,
      [xx, zz] = outline[(i + 1) % outline.length]!;
    const l = Math.hypot(xx - x, zz - z);
    const v = box(b, l + 0.025, h, 0.075);
    b.place({ x: (x + xx) / 2, y: y + h / 2, z: (z + zz) / 2, ry: Math.atan2(z - zz, xx - x) }, v);
    b.mapUvs((u, v, w) => [(u + w) / 8, v / 8], v);
    b.shade((_x, py) => (py < y + 0.02 ? 0.68 : 1), v);
    if (lip) {
      const edge = box(b, l + 0.055, 0.07, 0.155);
      b.place({ x: (x + xx) / 2, y: y + h, z: (z + zz) / 2, ry: Math.atan2(z - zz, xx - x) }, edge);
      b.mapUvs((u, v, w) => [(u + w) / 8, v / 8], edge);
    }
  }
}

export function ladder(p: MeshBuilder, x: number, z: number, from: number, to: number): void {
  for (const dz of sides)
    rod(p, 'mastGrey', 0.042, vec3(x, from, z + dz * 0.28), vec3(x, to + 0.45, z + dz * 0.28));
  const n = Math.ceil((to - from) / 0.31);
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    rod(
      p,
      'admiraltyDark',
      0.054,
      vec3(x, from + t * (to - from), z - 0.3),
      vec3(x, from + t * (to - from), z + 0.3),
    );
  }
}
