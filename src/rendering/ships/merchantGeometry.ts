import {
  bezier,
  box,
  cap,
  cylinder,
  lathe,
  lerpVec,
  loft,
  MeshBuilder,
  sub,
  tube,
  vec3,
  type MeshData,
  type Vec3,
} from '../uboat/meshBuilder.ts';
import { pchip, smoothstep } from '../uboat/typeVIIC.ts';

/**
 * Procedural WWII North Atlantic merchant cargo freighter (~5,500 GRT three-island
 * tramp steamer inspired by Ocean / Empire wartime classes). Pure TypeScript using
 * the shared MeshBuilder kernel; testable without WebGL and cached across sessions.
 *
 * Model space: metres, +Z bow, +X starboard, +Y up, origin on waterline at midships.
 * Scaled coherently against the 67.1 m Type VIIC U-boat (118.0 m LOA, 16.8 m beam).
 *
 * The vessel is assembled from modular structural sections (`bow`, `midships`, `stern`)
 * plus detachable superstructure/deck sub-assemblies (`funnel`, `foremast`, `mainmast`,
 * `rigging`, 4 cargo hatches, 4 lifeboats) and hidden interior fracture bulkheads so it
 * can bend, crack, split in two and shed wreckage realistically while sinking.
 */

export const MERCHANT_DIMENSIONS = Object.freeze({
  lengthOverallM: 118.0,
  beamM: 16.8,
  draughtM: 7.2,
  midshipsFreeboardM: 4.6,
  bridgeTopY: 14.0,
  funnelTopY: 19.6,
  mastTopY: 27.0,
});

/** Longitudinal fracture planes separating bow, midships and stern hull sections. */
export const MERCHANT_BREAK_Z = Object.freeze({
  fore: 13.8,
  aft: -13.2,
});

/** Longitudinal centres of the four main cargo holds (fore -> aft). */
export const MERCHANT_HATCH_Z = Object.freeze([33.0, 20.8, -19.8, -33.2] as const);

/** Boat-deck davit centres (x, y, z) for the four lifeboats. */
export const MERCHANT_LIFEBOAT_POSITIONS: ReadonlyArray<readonly [number, number, number]> =
  Object.freeze([
    [6.6, 8.75, -0.6],
    [6.6, 8.75, -7.8],
    [-6.6, 8.75, -0.6],
    [-6.6, 8.75, -7.8],
  ]);

export type MerchantMaterialSlot = 'hull' | 'superstructure' | 'deck' | 'palette' | 'damage';
export const MERCHANT_MATERIAL_SLOTS: readonly MerchantMaterialSlot[] = [
  'hull',
  'superstructure',
  'deck',
  'palette',
  'damage',
];

export const MERCHANT_PART_IDS = [
  'midships',
  'bow',
  'stern',
  'fractureForeOnMid',
  'fractureForeOnBow',
  'fractureAftOnMid',
  'fractureAftOnStern',
  'funnel',
  'foremast',
  'mainmast',
  'rigging',
  'hatch1',
  'hatch2',
  'hatch3',
  'hatch4',
  'lifeboatStbdFore',
  'lifeboatStbdAft',
  'lifeboatPortFore',
  'lifeboatPortAft',
] as const;
export type MerchantPartId = (typeof MERCHANT_PART_IDS)[number];

export type MerchantPartParent = 'root' | 'midships' | 'bow' | 'stern';

export interface MerchantModelMesh {
  readonly material: MerchantMaterialSlot;
  readonly data: MeshData;
}

export interface MerchantPartData {
  readonly id: MerchantPartId;
  readonly parent: MerchantPartParent;
  /** Local pivot offset relative to `parent` (metres). Vertices are in pivot-local space. */
  readonly pivot: readonly [number, number, number];
  readonly meshes: readonly MerchantModelMesh[];
  /** Hidden while intact; enabled only when the adjacent hull seam fractures open. */
  readonly fractureOnly?: boolean;
}

export interface MerchantModelData {
  /** Intact vessel merged by material slot in ship space (used for bounds verification/stats). */
  readonly meshes: readonly MerchantModelMesh[];
  /** Modular structural sections and detachable fittings used by `MerchantShip`. */
  readonly parts: readonly MerchantPartData[];
  readonly triangles: number;
  /** Reusable jagged petaled torpedo breach cavity (outward face = +X). */
  readonly breachMesh: MeshData;
  /** Reusable curved blast scorch & soot halo patch (outward face = +X). */
  readonly scorchQuadMesh: MeshData;
  /** Reusable 3D splintered hatch plank for buoyant flotsam thin instances. */
  readonly woodDebrisMesh: MeshData;
  /** Reusable 3D wooden cargo crate for buoyant flotsam thin instances. */
  readonly crateDebrisMesh: MeshData;
  /** Reusable 3D bent torn hull steel plate for sinking wreckage thin instances. */
  readonly steelDebrisMesh: MeshData;
}

// ---------------------------------------------------------------------------
// Palette swatches (8 x 4 grid) shared with merchantTextures.ts.
// ---------------------------------------------------------------------------

export const MERCHANT_PALETTE_COLS = 8;
export const MERCHANT_PALETTE_ROWS = 4;

export interface MerchantSwatch {
  readonly cell: number;
  readonly color: readonly [number, number, number];
  readonly roughness: number;
  readonly metallic: number;
  /** Micro-pattern style rendered in merchantTextures.ts for tactile relief. */
  readonly pattern: 'steel' | 'canvas' | 'wood' | 'funnel' | 'glass' | 'metal' | 'rust';
}

export const MERCHANT_SWATCHES = Object.freeze({
  hullGrey: { cell: 0, color: [76, 84, 90], roughness: 0.66, metallic: 0.16, pattern: 'steel' },
  hullRed: { cell: 1, color: [112, 42, 34], roughness: 0.72, metallic: 0.08, pattern: 'steel' },
  darkSteel: { cell: 2, color: [42, 46, 51], roughness: 0.58, metallic: 0.48, pattern: 'steel' },
  funnelBlack: { cell: 3, color: [26, 28, 30], roughness: 0.84, metallic: 0.08, pattern: 'funnel' },
  funnelBand: { cell: 4, color: [142, 92, 44], roughness: 0.66, metallic: 0.06, pattern: 'funnel' },
  deckPlank: { cell: 5, color: [96, 86, 70], roughness: 0.84, metallic: 0.02, pattern: 'wood' },
  tarpKhaki: { cell: 6, color: [122, 113, 88], roughness: 0.9, metallic: 0, pattern: 'canvas' },
  mastBuff: { cell: 7, color: [138, 124, 96], roughness: 0.7, metallic: 0.12, pattern: 'steel' },
  canvasWhite: { cell: 8, color: [194, 189, 176], roughness: 0.84, metallic: 0, pattern: 'canvas' },
  glass: { cell: 9, color: [18, 28, 36], roughness: 0.08, metallic: 0.28, pattern: 'glass' },
  bronze: { cell: 10, color: [154, 114, 66], roughness: 0.34, metallic: 0.94, pattern: 'metal' },
  rust: { cell: 11, color: [108, 56, 34], roughness: 0.86, metallic: 0.18, pattern: 'rust' },
  wireRope: { cell: 12, color: [58, 62, 66], roughness: 0.54, metallic: 0.72, pattern: 'metal' },
  gunSteel: { cell: 13, color: [54, 60, 64], roughness: 0.46, metallic: 0.78, pattern: 'steel' },
  brass: { cell: 14, color: [192, 158, 76], roughness: 0.26, metallic: 0.92, pattern: 'metal' },
  railGrey: { cell: 15, color: [140, 146, 150], roughness: 0.64, metallic: 0.22, pattern: 'steel' },
  ventRed: { cell: 16, color: [124, 42, 34], roughness: 0.7, metallic: 0.06, pattern: 'steel' },
  scorchDark: { cell: 17, color: [18, 17, 17], roughness: 0.96, metallic: 0.04, pattern: 'rust' },
  teakRail: { cell: 18, color: [112, 74, 44], roughness: 0.62, metallic: 0.02, pattern: 'wood' },
  crateWood: { cell: 19, color: [134, 108, 72], roughness: 0.86, metallic: 0, pattern: 'wood' },
  lifeboatHull: {
    cell: 20,
    color: [164, 166, 162],
    roughness: 0.72,
    metallic: 0.05,
    pattern: 'wood',
  },
  doorSteel: { cell: 21, color: [96, 102, 106], roughness: 0.68, metallic: 0.24, pattern: 'steel' },
} satisfies Record<string, MerchantSwatch>);

export type MerchantSwatchName = keyof typeof MERCHANT_SWATCHES;

function swatchCellBounds(name: MerchantSwatchName): readonly [number, number, number, number] {
  const cell = MERCHANT_SWATCHES[name].cell;
  const cx = cell % MERCHANT_PALETTE_COLS;
  const cy = Math.floor(cell / MERCHANT_PALETTE_COLS);
  const padU = 0.08 / MERCHANT_PALETTE_COLS;
  const padV = 0.08 / MERCHANT_PALETTE_ROWS;
  return [
    cx / MERCHANT_PALETTE_COLS + padU,
    (cx + 1) / MERCHANT_PALETTE_COLS - padU,
    cy / MERCHANT_PALETTE_ROWS + padV,
    (cy + 1) / MERCHANT_PALETTE_ROWS - padV,
  ];
}

/** Maps vertices strictly inside the target palette swatch cell with subtle local variation. */
function paintSwatch(b: MeshBuilder, first: number, name: MerchantSwatchName, spanM = 4): void {
  const [u0, u1, v0, v1] = swatchCellBounds(name);
  const du = u1 - u0;
  const dv = v1 - v0;
  b.mapUvs((px, py, pz, nx, ny, nz) => {
    const ax = Math.abs(nx);
    const ay = Math.abs(ny);
    const az = Math.abs(nz);
    let a: number;
    let c: number;
    if (ax >= ay && ax >= az) {
      a = pz / spanM;
      c = py / spanM;
    } else if (ay >= az) {
      a = px / spanM;
      c = pz / spanM;
    } else {
      a = px / spanM;
      c = py / spanM;
    }
    // Triangle-wave fold inside cell so UVs stay continuous and never bleed across borders.
    const fu = Math.abs((((a % 2) + 2) % 2) - 1);
    const fv = Math.abs((((c % 2) + 2) % 2) - 1);
    return [u0 + fu * du, v0 + fv * dv];
  }, first);
}

/** Continuous world-space box projection (GPU wraps seamlessly; never uses per-vertex `% 1`). */
function boxWorldUv(b: MeshBuilder, first: number, spanM = 8): void {
  b.mapUvs((px, py, pz, nx, ny, nz) => {
    const ax = Math.abs(nx);
    const ay = Math.abs(ny);
    const az = Math.abs(nz);
    if (ax >= ay && ax >= az) return [pz / spanM, py / spanM];
    if (ay >= az) return [px / spanM, pz / spanM];
    return [px / spanM, py / spanM];
  }, first);
}

function beam(b: MeshBuilder, a: Vec3, c: Vec3, w: number, h: number): number {
  const d = sub(c, a);
  const len = Math.hypot(d.x, d.y, d.z);
  const first = box(b, w, h, len);
  const pitch = Math.atan2(-d.y, Math.hypot(d.x, d.z));
  const yaw = Math.atan2(d.x, d.z);
  const mid = lerpVec(a, c, 0.5);
  b.place({ rx: pitch, ry: yaw, x: mid.x, y: mid.y, z: mid.z }, first);
  return first;
}

// ---------------------------------------------------------------------------
// Merchant hull station lines (monotone cubic interpolation).
// ---------------------------------------------------------------------------

const STERN_Z = -57.6;
const BOW_Z = 56.2;
const KEEL_Y = -MERCHANT_DIMENSIONS.draughtM;
const HALF_BEAM = MERCHANT_DIMENSIONS.beamM * 0.5;
const BREAK_PIVOT_Y = -1.5;

type Table = readonly (readonly [number, number])[];

/** Waterline/deck half-breadth along length (parallel midbody, fine bow, cruiser stern). */
const BEAM_TABLE: Table = [
  [-57.6, 0.12],
  [-55.0, 2.6],
  [-50.5, 5.1],
  [-44.0, 7.0],
  [-35.0, 8.15],
  [-24.0, HALF_BEAM],
  [22.0, HALF_BEAM],
  [34.0, 7.95],
  [43.0, 6.0],
  [50.0, 3.5],
  [54.2, 1.3],
  [56.2, 0.08],
];

/** Sheer height of the weather deck (crisp forecastle forward, raised poop aft). */
const DECK_SHEER_TABLE: Table = [
  [-57.6, 5.65],
  [-46.5, 5.25],
  [-44.3, 5.18],
  [-43.9, 4.66],
  [-25.0, 4.6],
  [24.0, 4.6],
  [40.6, 4.74],
  [41.0, 5.88],
  [50.5, 6.26],
  [56.2, 6.62],
];

/** Keel profile (flat midbody, stern skeg/aperture cutaway, forefoot rise at stem). */
const KEEL_TABLE: Table = [
  [-57.6, -0.8],
  [-55.4, -3.4],
  [-52.2, -6.5],
  [-47.0, KEEL_Y],
  [45.0, KEEL_Y],
  [50.8, -6.4],
  [53.8, -3.6],
  [55.5, -1.0],
  [56.2, 0.6],
];

/** Bow flare factor: widens upper bow deck outward relative to waterline for seaworthy flair. */
const FLARE_TABLE: Table = [
  [-57.6, 1.04],
  [-44.0, 1.0],
  [28.0, 1.0],
  [43.0, 1.09],
  [52.0, 1.26],
  [56.2, 1.32],
];

const beamAt = pchip(BEAM_TABLE);
const deckYAt = pchip(DECK_SHEER_TABLE);
const keelYAt = pchip(KEEL_TABLE);
const flareAt = pchip(FLARE_TABLE);

/** Longitudinal stem rake near the bow and slight counter overhang at the cruiser stern. */
function hullRakeZ(z: number, y: number): number {
  if (z > 46) {
    const f = smoothstep(46, BOW_Z, z);
    return Math.max(0, y + 4) * 0.24 * f;
  }
  if (z < -50) {
    const f = smoothstep(-50, STERN_Z, z);
    return -Math.max(0, y + 2) * 0.16 * f;
  }
  return 0;
}

/** Half-breadth of the merchant hull at station z and height y. */
export function merchantHalfWidth(z: number, y: number): number {
  const zc = Math.min(BOW_Z, Math.max(STERN_Z, z));
  const wMax = beamAt(zc);
  const yK = keelYAt(zc);
  const yD = deckYAt(zc);
  if (y <= yK) return Math.min(0.08, wMax * 0.1);

  const heightFrac = Math.min(1, Math.max(0, (y - yK) / Math.max(0.1, yD - yK)));
  const midFactor = smoothstep(STERN_Z, -32, zc) * (1 - smoothstep(32, BOW_Z, zc));
  const bilgePow = 0.26 + (1 - midFactor) * 0.42;
  const section = Math.pow(Math.min(1, heightFrac * 2.1), bilgePow);
  const flare = 1 + (flareAt(zc) - 1) * smoothstep(0.35, 1, heightFrac);
  const tumble = 1 - 0.02 * midFactor * smoothstep(0.65, 1, heightFrac);
  return Math.max(0.04, wMax * section * flare * tumble);
}

/** Hull UV mapping: u along length [0..1], v from keel (-7.2) to upper bulwark (+8.2). */
function hullUv(z: number, y: number): [number, number] {
  const u = Math.min(1, Math.max(0, (z - STERN_Z) / (BOW_Z - STERN_Z)));
  const v = Math.min(1, Math.max(0, (y - KEEL_Y) / (8.2 - KEEL_Y)));
  return [u, v];
}

// ---------------------------------------------------------------------------
// Per-part builder bag helper (guarantees slot isolation & exact pivot shifts).
// ---------------------------------------------------------------------------

class PartBuilders {
  readonly bySlot: Record<MerchantMaterialSlot, MeshBuilder> = {
    hull: new MeshBuilder(),
    superstructure: new MeshBuilder(),
    deck: new MeshBuilder(),
    palette: new MeshBuilder(),
    damage: new MeshBuilder(),
  };

  get hull(): MeshBuilder {
    return this.bySlot.hull;
  }
  get super(): MeshBuilder {
    return this.bySlot.superstructure;
  }
  get deck(): MeshBuilder {
    return this.bySlot.deck;
  }
  get palette(): MeshBuilder {
    return this.bySlot.palette;
  }
  get damage(): MeshBuilder {
    return this.bySlot.damage;
  }

  /** Appends all ship-space vertices into the merged intact vessel builders. */
  appendInto(target: Record<MerchantMaterialSlot, MeshBuilder>): void {
    for (const slot of MERCHANT_MATERIAL_SLOTS) {
      if (this.bySlot[slot].triangleCount > 0) {
        target[slot].append(this.bySlot[slot]);
      }
    }
  }

  /** Converts ship-space geometry to pivot-local MeshData for one modular part. */
  toPartData(
    id: MerchantPartId,
    parent: MerchantPartParent,
    localPivot: readonly [number, number, number],
    worldPivot: readonly [number, number, number],
    fractureOnly = false,
  ): MerchantPartData {
    const meshes: MerchantModelMesh[] = [];
    const [wx, wy, wz] = worldPivot;
    for (const slot of MERCHANT_MATERIAL_SLOTS) {
      const b = this.bySlot[slot];
      if (b.triangleCount === 0) continue;
      if (wx !== 0 || wy !== 0 || wz !== 0) {
        b.place({ x: -wx, y: -wy, z: -wz }, 0);
      }
      meshes.push({ material: slot, data: b.toMeshData() });
    }
    return fractureOnly
      ? { id, parent, pivot: localPivot, meshes, fractureOnly: true }
      : { id, parent, pivot: localPivot, meshes };
  }
}

// ---------------------------------------------------------------------------
// Shared hull section & railing helpers.
// ---------------------------------------------------------------------------

function buildHullStations(): number[] {
  const stations: number[] = [];
  for (let i = 0; i <= 46; i++) {
    const t = i / 46;
    const u = t < 0.5 ? 0.5 * Math.pow(t * 2, 0.88) : 1 - 0.5 * Math.pow((1 - t) * 2, 0.88);
    stations.push(STERN_Z + u * (BOW_Z - STERN_Z));
  }
  // Pin exact structural breaks (poop break, aft fracture, fore fracture, forecastle break).
  const pinned = [-44.3, -43.9, MERCHANT_BREAK_Z.aft, MERCHANT_BREAK_Z.fore, 40.6, 41.0];
  stations.sort((a, b) => a - b);
  const filtered: number[] = [];
  for (const z of stations) {
    if (pinned.some((p) => Math.abs(p - z) < 0.35)) continue;
    if (filtered.length === 0 || z - filtered[filtered.length - 1]! > 0.25) filtered.push(z);
  }
  for (const p of pinned) filtered.push(p);
  filtered.sort((a, b) => a - b);
  return filtered;
}

/** Lofts one contiguous longitudinal slice of the hull shell, bulwark and weather deck. */
function buildHullSection(
  part: PartBuilders,
  zs: readonly number[],
  bulwarkHeightM: number,
  capEnds: { fore?: boolean; aft?: boolean; bulwarkFore?: boolean; bulwarkAft?: boolean },
): void {
  const sectionSteps = 14;
  const endRings: { stbdFore: Vec3[]; portFore: Vec3[]; stbdAft: Vec3[]; portAft: Vec3[] } = {
    stbdFore: [],
    portFore: [],
    stbdAft: [],
    portAft: [],
  };

  for (const side of ['starboard', 'port'] as const) {
    const sign = side === 'starboard' ? 1 : -1;
    const rings: Vec3[][] = [];
    const uvs: Array<Array<[number, number]>> = [];
    const bwOuterAft: Vec3[] = [];
    const bwInnerAft: Vec3[] = [];
    const bwOuterFore: Vec3[] = [];
    const bwInnerFore: Vec3[] = [];

    for (let zi = 0; zi < zs.length; zi++) {
      const z = zs[zi]!;
      const yK = keelYAt(z);
      const yD = deckYAt(z);
      const yTop = yD + bulwarkHeightM;
      const ring: Vec3[] = [];
      const ringUv: Array<[number, number]> = [];
      for (let s = 0; s <= sectionSteps; s++) {
        const f = s / sectionSteps;
        const y = yK + (yD - yK) * f;
        const x = s === 0 ? 0 : sign * merchantHalfWidth(z, y);
        ring.push(vec3(x, y, z + hullRakeZ(z, y)));
        ringUv.push(hullUv(z, y));
      }
      const wDeck = merchantHalfWidth(z, yD);
      const pOuterDeck = vec3(sign * wDeck, yD, z + hullRakeZ(z, yD));
      const pOuterTop = vec3(sign * wDeck, yTop, z + hullRakeZ(z, yTop));
      const pInnerTop = vec3(sign * Math.max(0, wDeck - 0.24), yTop, z + hullRakeZ(z, yTop));
      const pInnerDeck = vec3(sign * Math.max(0, wDeck - 0.24), yD, z + hullRakeZ(z, yD));
      ring.push(pOuterTop, pInnerTop, pInnerDeck);
      ringUv.push(hullUv(z, yTop), hullUv(z, yTop), hullUv(z, yD));

      if (zi === 0) {
        bwOuterAft.push(pOuterDeck, pOuterTop);
        bwInnerAft.push(pInnerDeck, pInnerTop);
      }
      if (zi === zs.length - 1) {
        bwOuterFore.push(pOuterDeck, pOuterTop);
        bwInnerFore.push(pInnerDeck, pInnerTop);
      }

      rings.push(ring);
      uvs.push(ringUv);
    }

    if (side === 'starboard') {
      endRings.stbdAft = rings[0]!;
      endRings.stbdFore = rings[rings.length - 1]!;
    } else {
      endRings.portAft = rings[0]!;
      endRings.portFore = rings[rings.length - 1]!;
    }

    const first = loft(part.hull, rings, {
      flip: side === 'port',
      uv: (r, c) => uvs[r]![c]!,
    });
    part.hull.shade((_x, y) => (y < -4.8 ? 0.78 : 1), first);

    // Close the vertical bulwark ends cleanly at the midships break transitions.
    if (capEnds.bulwarkAft && bulwarkHeightM > 0.35) {
      loft(part.hull, [bwOuterAft, bwInnerAft], {
        flip: side === 'starboard',
        uv: (_r, _c, p) => hullUv(p.z, p.y),
      });
    }
    if (capEnds.bulwarkFore && bulwarkHeightM > 0.35) {
      loft(part.hull, [bwOuterFore, bwInnerFore], {
        flip: side === 'port',
        uv: (_r, _c, p) => hullUv(p.z, p.y),
      });
    }
  }

  // Close stem / cruiser stern strips cleanly.
  if (capEnds.fore) {
    loft(part.hull, [endRings.portFore, endRings.stbdFore], {
      flip: true,
      uv: (_r, _c, p) => hullUv(p.z, p.y),
    });
  }
  if (capEnds.aft) {
    loft(part.hull, [endRings.stbdAft, endRings.portAft], {
      flip: true,
      uv: (_r, _c, p) => hullUv(p.z, p.y),
    });
  }

  // Weather deck plating using dedicated weathered deck texture.
  const deckRings: Vec3[][] = [];
  for (const z of zs) {
    const yD = deckYAt(z);
    const w = Math.max(0.05, merchantHalfWidth(z, yD) - 0.16);
    const zz = z + hullRakeZ(z, yD);
    deckRings.push([vec3(-w, yD, zz), vec3(w, yD, zz)]);
  }
  const deckFirst = loft(part.deck, deckRings, {
    flip: true,
    uv: (_r, _c, p) => [p.x / 6, p.z / 6],
  });
  part.deck.shade(() => 0.96, deckFirst);
}

/** Open steel stanchion + two-bar marine handrail along a straight segment. */
function addRailSegment(
  b: MeshBuilder,
  a: Vec3,
  c: Vec3,
  heightM = 1.02,
  postSpacingM = 2.2,
  swatch: MerchantSwatchName = 'railGrey',
): void {
  const len = Math.hypot(c.x - a.x, c.y - a.y, c.z - a.z);
  if (len < 0.2) return;
  const posts = Math.max(2, Math.round(len / postSpacingM) + 1);
  for (let i = 0; i < posts; i++) {
    const p = lerpVec(a, c, i / (posts - 1));
    const st = box(b, 0.055, heightM, 0.055);
    b.place({ x: p.x, y: p.y + heightM * 0.5, z: p.z }, st);
    paintSwatch(b, st, swatch);
  }
  for (const frac of [0.52, 0.96]) {
    const rail = beam(
      b,
      vec3(a.x, a.y + heightM * frac, a.z),
      vec3(c.x, c.y + heightM * frac, c.z),
      0.045,
      0.045,
    );
    paintSwatch(b, rail, swatch);
  }
}

/** Framed porthole with raised brass/steel collar, dark recessed glass and rain brow. */
function addPorthole(
  b: MeshBuilder,
  x: number,
  y: number,
  z: number,
  side: 1 | -1,
  radius = 0.24,
): void {
  const ring = cylinder(b, radius + 0.05, -0.04, 0.04, 12);
  b.place({ rz: Math.PI / 2, x: x + side * 0.01, y, z }, ring);
  paintSwatch(b, ring, 'darkSteel');

  const glass = cylinder(b, radius - 0.02, -0.05, 0.05, 12);
  b.place({ rz: Math.PI / 2, x: x + side * 0.02, y, z }, glass);
  paintSwatch(b, glass, 'glass');

  const brow = box(b, 0.14, 0.04, radius * 2.2);
  b.place({ x: x + side * 0.06, y: y + radius + 0.05, z }, brow);
  paintSwatch(b, brow, 'railGrey');
}

/** Watertight steel bulkhead door with coaming frame and dogging clips. */
function addWatertightDoor(
  b: MeshBuilder,
  x: number,
  yBase: number,
  z: number,
  facing: '+z' | '-z' | '+x' | '-x',
): void {
  const w = 0.92;
  const h = 1.92;
  const y = yBase + h * 0.5 + 0.12;
  const isZ = facing === '+z' || facing === '-z';
  const dir = facing === '+z' || facing === '+x' ? 1 : -1;
  const frame = box(b, isZ ? w + 0.16 : 0.1, h + 0.14, isZ ? 0.1 : w + 0.16, 0.02, 1);
  b.place({ x: isZ ? x : x + dir * 0.03, y, z: isZ ? z + dir * 0.03 : z }, frame);
  paintSwatch(b, frame, 'darkSteel');

  const leaf = box(b, isZ ? w : 0.08, h, isZ ? 0.08 : w, 0.02, 1);
  b.place({ x: isZ ? x : x + dir * 0.06, y, z: isZ ? z + dir * 0.06 : z }, leaf);
  paintSwatch(b, leaf, 'doorSteel');
}

/** Inclined exterior steel ship's accommodation ladder with side stringers and steps. */
function addShipLadder(b: MeshBuilder, bottom: Vec3, top: Vec3, widthM = 0.72): void {
  const dx = top.x - bottom.x;
  const dz = top.z - bottom.z;
  const horiz = Math.hypot(dx, dz) || 1;
  // Side offset perpendicular to ladder run in XZ.
  const sx = (-dz / horiz) * (widthM * 0.5);
  const sz = (dx / horiz) * (widthM * 0.5);
  for (const s of [-1, 1]) {
    const stringer = beam(
      b,
      vec3(bottom.x + sx * s, bottom.y, bottom.z + sz * s),
      vec3(top.x + sx * s, top.y, top.z + sz * s),
      0.05,
      0.12,
    );
    paintSwatch(b, stringer, 'darkSteel');
    const rail = beam(
      b,
      vec3(bottom.x + sx * s, bottom.y + 0.9, bottom.z + sz * s),
      vec3(top.x + sx * s, top.y + 0.9, top.z + sz * s),
      0.035,
      0.035,
    );
    paintSwatch(b, rail, 'railGrey');
  }
  const steps = Math.max(4, Math.round((top.y - bottom.y) / 0.34));
  for (let i = 1; i < steps; i++) {
    const p = lerpVec(bottom, top, i / steps);
    const tread = beam(b, vec3(p.x - sx, p.y, p.z - sz), vec3(p.x + sx, p.y, p.z + sz), 0.16, 0.04);
    paintSwatch(b, tread, 'darkSteel');
  }
}

/** Heavy steel cargo hatch coaming (open hollow perimeter walls + dark interior hold + stiffeners). */
function buildOpenHatchCoaming(
  part: PartBuilders,
  zCenter: number,
  length: number,
  width: number,
): void {
  const baseY = deckYAt(zCenter);
  const coamingH = 1.2;
  const wallT = 0.28;
  const cy = baseY + coamingH * 0.5;

  // Four perimeter steel coaming walls leaving an authentic open cargo hold beneath the cover.
  for (const side of [1, -1]) {
    const sideW = box(part.super, wallT, coamingH, length, 0.03, 1);
    part.super.place({ x: side * (width * 0.5 - wallT * 0.5), y: cy, z: zCenter }, sideW);
    boxWorldUv(part.super, sideW, 6);

    const endW = box(part.super, width - wallT * 2, coamingH, wallT, 0.03, 1);
    part.super.place({ y: cy, z: zCenter + side * (length * 0.5 - wallT * 0.5) }, endW);
    boxWorldUv(part.super, endW, 6);

    // Horizontal top coaming lip & external vertical triangular stiffener brackets.
    const lip = box(part.palette, 0.38, 0.08, length + 0.08);
    part.palette.place(
      { x: side * (width * 0.5 - wallT * 0.4), y: baseY + coamingH, z: zCenter },
      lip,
    );
    paintSwatch(part.palette, lip, 'darkSteel');

    for (let i = -2; i <= 2; i++) {
      const st = box(part.super, 0.26, coamingH * 0.82, 0.12);
      part.super.place(
        {
          x: side * (width * 0.5 + 0.1),
          y: baseY + coamingH * 0.41,
          z: zCenter + i * (length * 0.2),
        },
        st,
      );
      boxWorldUv(part.super, st, 4);
    }
  }

  // Deep recessed blackened interior hold well (revealed when hatch cover blows off!).
  const voidFloor = box(part.damage, width - wallT * 2.1, 0.25, length - wallT * 2.1);
  part.damage.place({ y: baseY - 1.4, z: zCenter }, voidFloor);
  boxWorldUv(part.damage, voidFloor, 4);
  for (const side of [1, -1]) {
    const innerWall = box(part.damage, 0.15, 1.8, length - wallT * 2.1);
    part.damage.place(
      { x: side * (width * 0.5 - wallT - 0.04), y: baseY - 0.4, z: zCenter },
      innerWall,
    );
    boxWorldUv(part.damage, innerWall, 4);
  }
  // Stacked interior cargo crates sitting deep inside the hold (visible if hatch blows off).
  for (const [cx, cz, cw, ch, cl] of [
    [-1.4, -1.6, 1.9, 1.4, 2.2],
    [1.3, 1.1, 2.1, 1.3, 2.0],
    [-0.9, 1.9, 1.7, 1.1, 1.6],
  ] as const) {
    const crate = box(part.palette, cw, ch, cl, 0.03, 1);
    part.palette.place({ x: cx, y: baseY - 0.65, z: zCenter + cz }, crate);
    paintSwatch(part.palette, crate, 'crateWood', 2.5);
  }
}

/** Detachable hatch cover assembly: timber hatch boards + ribbed khaki tarpaulin + battens. */
function buildHatchCoverPart(
  zCenter: number,
  length: number,
  width: number,
  withDeckCargo: boolean,
): PartBuilders {
  const part = new PartBuilders();
  const baseY = deckYAt(zCenter);
  const coamingH = 1.2;

  // Timber hatch board underside (visible if blown spinning through the air).
  const boards = box(part.palette, width - 0.34, 0.14, length - 0.34, 0.02, 1);
  part.palette.place({ y: baseY + coamingH - 0.02, z: zCenter }, boards);
  paintSwatch(part.palette, boards, 'deckPlank', 3);

  // Crowned weathered khaki canvas tarpaulin cover.
  const tarp = box(part.palette, width - 0.12, 0.28, length - 0.12, 0.09, 1);
  part.palette.place({ y: baseY + coamingH + 0.12, z: zCenter }, tarp);
  paintSwatch(part.palette, tarp, 'tarpKhaki', 3.5);

  // Central ridge beam crown under the canvas + transverse steel securing battens.
  const ridge = box(part.palette, 0.6, 0.12, length - 0.28, 0.04, 1);
  part.palette.place({ y: baseY + coamingH + 0.28, z: zCenter }, ridge);
  paintSwatch(part.palette, ridge, 'tarpKhaki', 3.5);

  const battenCount = 5;
  for (let i = 0; i < battenCount; i++) {
    const bz = zCenter - length * 0.38 + (i / (battenCount - 1)) * length * 0.76;
    const batten = box(part.palette, width - 0.04, 0.075, 0.14);
    part.palette.place({ y: baseY + coamingH + 0.27, z: bz }, batten);
    paintSwatch(part.palette, batten, 'darkSteel', 2);
  }

  // Optional lashed wartime wooden cargo crates on selected holds for silhouette richness.
  if (withDeckCargo) {
    const crateA = box(part.palette, 2.2, 1.35, 2.5, 0.04, 1);
    part.palette.place(
      { x: -1.45, y: baseY + coamingH + 0.94, z: zCenter + 1.2, ry: 0.05 },
      crateA,
    );
    paintSwatch(part.palette, crateA, 'crateWood', 2.4);

    const crateB = box(part.palette, 1.8, 1.05, 1.9, 0.04, 1);
    part.palette.place(
      { x: 1.35, y: baseY + coamingH + 0.79, z: zCenter - 1.4, ry: -0.07 },
      crateB,
    );
    paintSwatch(part.palette, crateB, 'crateWood', 2.4);
  }
  return part;
}

/** Realistic clinker-style ship's lifeboat (curved keel bottom + flat gunwale + crowned cover). */
function buildLifeboatPart(x: number, y: number, z: number): PartBuilders {
  const part = new PartBuilders();
  const halfLen = 2.85;
  const stations = 10;
  const hullRings: Vec3[][] = [];
  const tarpRings: Vec3[][] = [];

  for (let i = 0; i <= stations; i++) {
    const t = i / stations;
    const lz = -halfLen + t * halfLen * 2;
    const fullness = Math.sin(t * Math.PI);
    const w = Math.max(0.06, 0.92 * Math.pow(fullness, 0.62));
    const depth = Math.max(0.1, 0.66 * Math.pow(fullness, 0.55));
    const sheer = 0.14 * Math.pow(Math.abs(t - 0.5) * 2, 1.8);
    // U-shaped boat hull section from starboard gunwale -> bilge -> keel -> port gunwale.
    const hullPts: Vec3[] = [];
    const hullSteps = 8;
    for (let j = 0; j <= hullSteps; j++) {
      const a = (j / hullSteps) * Math.PI; // 0 = stbd gunwale, PI/2 = keel, PI = port gunwale
      const px = Math.cos(a) * w;
      const py = -Math.sin(a) * depth + sheer;
      hullPts.push(vec3(x + px, y + py, z + lz));
    }
    hullRings.push(hullPts);

    // Crowned canvas boat cover arching gently over the gunwales.
    const tarpPts: Vec3[] = [];
    for (let j = 0; j <= 4; j++) {
      const a = (j / 4) * Math.PI;
      const px = Math.cos(a) * (w + 0.03);
      const py = Math.sin(a) * 0.24 * Math.max(0.25, fullness) + sheer + 0.02;
      tarpPts.push(vec3(x + px, y + py, z + lz));
    }
    tarpRings.push(tarpPts);
  }

  const hullFirst = loft(part.palette, hullRings, { flip: true });
  paintSwatch(part.palette, hullFirst, 'lifeboatHull', 2.5);
  const tarpFirst = loft(part.palette, tarpRings, { flip: false });
  paintSwatch(part.palette, tarpFirst, 'canvasWhite', 2.2);

  // Dark timber gunwale rubbing strakes & exposed keel bar.
  const keel = box(part.palette, 0.1, 0.12, halfLen * 1.65);
  part.palette.place({ x, y: y - 0.66, z }, keel);
  paintSwatch(part.palette, keel, 'teakRail', 2);

  return part;
}

/** Radial curved gooseneck davit arms, falls & boat chock cradles (remain on midships boat deck). */
function addLifeboatDavits(b: MeshBuilder, x: number, y: number, z: number, side: 1 | -1): void {
  const halfLen = 2.85;
  for (const dz of [-halfLen + 0.35, halfLen - 0.35]) {
    const davitTip = vec3(x + side * 0.12, y + 1.12, z + dz);
    const davit = tube(
      b,
      [
        vec3(x - side * 0.48, y - 1.0, z + dz),
        vec3(x - side * 0.45, y + 0.15, z + dz),
        vec3(x - side * 0.25, y + 0.88, z + dz),
        davitTip,
      ],
      0.075,
      6,
      true,
    );
    paintSwatch(b, davit, 'railGrey');
    // Vertical tackle fall cable connecting davit head down toward the boat end.
    const fall = tube(b, [davitTip, vec3(x + side * 0.04, y + 0.18, z + dz)], 0.025, 4);
    paintSwatch(b, fall, 'wireRope');
    // Chock cradle beneath the lifeboat hull.
    const chock = box(b, 1.35, 0.32, 0.22);
    b.place({ x: x - side * 0.05, y: y - 0.84, z: z + dz * 0.72 }, chock);
    paintSwatch(b, chock, 'darkSteel');
  }
}

/** Smooth curved 90-degree gooseneck engine-room cowl ventilator with flared red intake mouth. */
function addGooseneckVentilator(
  b: MeshBuilder,
  vx: number,
  vBaseY: number,
  vz: number,
  heightM: number,
  yawRad: number,
): void {
  // Base deck flange collar.
  const collar = cylinder(b, 0.44, vBaseY, vBaseY + 0.26, 12);
  b.place({ x: vx, z: vz }, collar);
  paintSwatch(b, collar, 'darkSteel');

  // Swept vertical trunk curving smoothly forward/outward into the intake throat.
  const sinY = Math.sin(yawRad);
  const cosY = Math.cos(yawRad);
  const bendTop = vBaseY + heightM;
  const trunkPts = [
    vec3(vx, vBaseY + 0.2, vz),
    vec3(vx, bendTop - 0.7, vz),
    ...bezier(
      vec3(vx, bendTop - 0.7, vz),
      vec3(vx, bendTop + 0.12, vz),
      vec3(vx + sinY * 0.55, bendTop + 0.12, vz + cosY * 0.55),
      6,
    ).slice(1),
  ];
  const trunk = tube(b, trunkPts, (i) => (i < 2 ? 0.32 : 0.32 + (i - 2) * 0.03), 10, false);
  paintSwatch(b, trunk, 'mastBuff', 3);

  // Flared intake cowl bell oriented horizontally along `yawRad`, with red painted interior mouth.
  const outerBell = lathe(
    b,
    [
      [0.42, 0.0],
      [0.54, 0.26],
      [0.72, 0.56],
      [0.68, 0.62],
    ],
    12,
  );
  b.place(
    {
      rx: Math.PI / 2,
      ry: yawRad,
      x: vx + sinY * 0.48,
      y: bendTop + 0.12,
      z: vz + cosY * 0.48,
    },
    outerBell,
  );
  paintSwatch(b, outerBell, 'mastBuff', 3);

  // Red interior funnel mouth recessed inside the cowl lip.
  const innerMouth = lathe(
    b,
    [
      [0.66, 0.58],
      [0.44, 0.26],
      [0.24, 0.08],
      [0, 0.04],
    ],
    12,
  );
  b.place(
    {
      rx: Math.PI / 2,
      ry: yawRad,
      x: vx + sinY * 0.48,
      y: bendTop + 0.12,
      z: vz + cosY * 0.48,
    },
    innerMouth,
  );
  paintSwatch(b, innerMouth, 'ventRed', 2);
}

/** Steam cargo winch assembly (baseplate, gearbox, twin cable drums). */
function addCargoWinch(b: MeshBuilder, x: number, deckY: number, z: number): void {
  const bed = box(b, 1.85, 0.26, 1.35, 0.03, 1);
  b.place({ x, y: deckY + 0.13, z }, bed);
  paintSwatch(b, bed, 'darkSteel', 2);

  const housing = box(b, 0.72, 0.82, 0.96, 0.04, 1);
  b.place({ x, y: deckY + 0.64, z }, housing);
  paintSwatch(b, housing, 'darkSteel', 2);

  const drum = cylinder(b, 0.36, -0.78, 0.78, 10);
  b.place({ rz: Math.PI / 2, x, y: deckY + 0.68, z: z + 0.18 }, drum);
  paintSwatch(b, drum, 'gunSteel', 2);

  for (const s of [-1, 1]) {
    const flange = cylinder(b, 0.46, -0.04, 0.04, 10);
    b.place({ rz: Math.PI / 2, x: x + s * 0.68, y: deckY + 0.68, z: z + 0.18 }, flange);
    paintSwatch(b, flange, 'darkSteel', 2);
  }
}

/** Twin cast-iron deck mooring bollards on a steel baseplate. */
function addBollardPair(b: MeshBuilder, x: number, deckY: number, z: number): void {
  const plate = box(b, 0.42, 0.1, 1.15);
  b.place({ x, y: deckY + 0.05, z }, plate);
  paintSwatch(b, plate, 'darkSteel', 1.5);
  for (const dz of [-0.32, 0.32]) {
    const post = cylinder(b, 0.14, deckY + 0.1, deckY + 0.56, 8);
    b.place({ x, z: z + dz }, post);
    paintSwatch(b, post, 'darkSteel', 1.5);
  }
}

// ---------------------------------------------------------------------------
// Section builders: Midships, Bow, Stern, Funnel, Masts, Rigging & Fractures.
// ---------------------------------------------------------------------------

function buildMidshipsPart(zsMid: readonly number[]): PartBuilders {
  const part = new PartBuilders();
  buildHullSection(part, zsMid, 0.28, {});

  const deckY = MERCHANT_DIMENSIONS.midshipsFreeboardM;

  // Midships bilge keels seated snugly against the turn of the underwater bilge.
  const bilgeY = -5.65;
  const bilgeX = merchantHalfWidth(0, bilgeY) - 0.04;
  for (const side of [1, -1]) {
    const first = box(part.hull, 0.42, 0.12, MERCHANT_BREAK_Z.fore - MERCHANT_BREAK_Z.aft - 0.4);
    part.hull.place(
      {
        x: side * bilgeX,
        y: bilgeY,
        z: (MERCHANT_BREAK_Z.fore + MERCHANT_BREAK_Z.aft) * 0.5,
        rz: side * -0.58,
      },
      first,
    );
    part.hull.mapUvs((_x, y, z) => hullUv(z, y), first);
  }

  // Tier 1: Midships accommodation island (saloon, crew quarters & galley, z = -12.25 .. +13.25).
  const t1H = 2.9;
  const t1W = 14.0;
  const t1L = 25.5;
  const t1Z = 0.5;
  const t1First = box(part.super, t1W, t1H, t1L, 0.07, 1);
  part.super.place({ y: deckY + t1H * 0.5, z: t1Z }, t1First);
  boxWorldUv(part.super, t1First, 8);

  // Side walkway stanchions supporting the overhanging boat deck.
  const boatDeckY = deckY + t1H;
  for (const side of [1, -1]) {
    for (let sz = -11.5; sz <= 12.5; sz += 4.0) {
      const pillar = cylinder(part.palette, 0.08, deckY, boatDeckY, 6);
      part.palette.place({ x: side * 7.65, z: sz }, pillar);
      paintSwatch(part.palette, pillar, 'railGrey');
    }
    // Side walkway open handrails along the midships weather deck gunwale.
    addRailSegment(
      part.palette,
      vec3(side * (HALF_BEAM - 0.18), deckY + 0.25, MERCHANT_BREAK_Z.aft + 0.3),
      vec3(side * (HALF_BEAM - 0.18), deckY + 0.25, MERCHANT_BREAK_Z.fore - 0.3),
      0.95,
      2.6,
    );
  }

  // Overhanging upper promenade / boat deck slab (steel trim edge + weathered deck top).
  const boatSlabEdge = box(part.super, 15.8, 0.24, 26.8);
  part.super.place({ y: boatDeckY + 0.12, z: t1Z }, boatSlabEdge);
  boxWorldUv(part.super, boatSlabEdge, 10);

  const boatDeckTop = box(part.deck, 15.65, 0.06, 26.65);
  part.deck.place({ y: boatDeckY + 0.25, z: t1Z }, boatDeckTop);
  boxWorldUv(part.deck, boatDeckTop, 6);

  // Boat deck perimeter handrails (port, starboard, forward & aft open edges).
  const bdTopY = boatDeckY + 0.28;
  for (const side of [1, -1]) {
    addRailSegment(
      part.palette,
      vec3(side * 7.76, bdTopY, 2.5),
      vec3(side * 7.76, bdTopY, 13.7),
      1.0,
      2.2,
    );
    addRailSegment(
      part.palette,
      vec3(side * 7.76, bdTopY, -12.7),
      vec3(side * 7.76, bdTopY, -10.8),
      1.0,
      2.0,
    );
  }
  addRailSegment(part.palette, vec3(-7.76, bdTopY, -12.7), vec3(7.76, bdTopY, -12.7), 1.0, 2.4);
  addRailSegment(part.palette, vec3(-7.76, bdTopY, 13.7), vec3(7.76, bdTopY, 13.7), 1.0, 2.4);

  // Exterior inclined steel accommodation ladders: main deck -> boat deck -> bridge deck.
  for (const side of [1, -1]) {
    addShipLadder(part.palette, vec3(side * 6.2, deckY, 13.5), vec3(side * 6.2, bdTopY, 11.4));
    addShipLadder(
      part.palette,
      vec3(side * 6.35, bdTopY, 4.6),
      vec3(side * 6.35, bdTopY + 2.95, 7.45),
    );
  }

  // Tier 2: Officers' deckhouse (forward) + Engine fidley casing (aft).
  const t2H = 2.75;
  const officersFirst = box(part.super, 10.6, t2H, 10.2, 0.07, 1);
  part.super.place({ y: bdTopY + t2H * 0.5, z: 7.4 }, officersFirst);
  boxWorldUv(part.super, officersFirst, 7);

  const officersTop = box(part.deck, 10.48, 0.06, 10.08);
  part.deck.place({ y: bdTopY + t2H + 0.03, z: 7.4 }, officersTop);
  boxWorldUv(part.deck, officersTop, 5);

  const fidleyH = 2.85;
  const fidleyFirst = box(part.super, 7.6, fidleyH, 11.4, 0.07, 1);
  part.super.place({ y: bdTopY + fidleyH * 0.5, z: -5.4 }, fidleyFirst);
  boxWorldUv(part.super, fidleyFirst, 7);

  // Fidley roof deck top + raised glazed engine room skylights.
  const fidleyRoofY = bdTopY + fidleyH;
  const fidleyTop = box(part.deck, 7.5, 0.06, 11.3);
  part.deck.place({ y: fidleyRoofY + 0.03, z: -5.4 }, fidleyTop);
  boxWorldUv(part.deck, fidleyTop, 5);

  for (const sz of [-10.0, -8.3]) {
    const skyBase = box(part.super, 3.8, 0.42, 1.25, 0.03, 1);
    part.super.place({ y: fidleyRoofY + 0.22, z: sz }, skyBase);
    boxWorldUv(part.super, skyBase, 4);
    for (const pitchSign of [1, -1]) {
      const pane = box(part.palette, 3.4, 0.08, 0.65);
      part.palette.place(
        { y: fidleyRoofY + 0.52, z: sz + pitchSign * 0.25, rx: pitchSign * 0.42 },
        pane,
      );
      paintSwatch(part.palette, pane, 'glass', 2);
    }
    const ridge = box(part.palette, 3.7, 0.09, 0.14);
    part.palette.place({ y: fidleyRoofY + 0.66, z: sz }, ridge);
    paintSwatch(part.palette, ridge, 'darkSteel', 2);
  }

  // Tier 3: Captain's Bridge & Wheelhouse + Full-Beam Overhanging Bridge Wings.
  const bridgeFloorY = bdTopY + t2H;
  const bridgeWingDeck = box(part.super, 16.5, 0.22, 4.7);
  part.super.place({ y: bridgeFloorY + 0.11, z: 9.8 }, bridgeWingDeck);
  boxWorldUv(part.super, bridgeWingDeck, 8);

  const bridgeDeckTop = box(part.deck, 16.3, 0.06, 4.55);
  part.deck.place({ y: bridgeFloorY + 0.24, z: 9.8 }, bridgeDeckTop);
  boxWorldUv(part.deck, bridgeDeckTop, 5);

  // Bridge wing front & side dodger bulwarks with teak cap rail.
  const frontDodger = box(part.super, 16.5, 1.15, 0.18);
  part.super.place({ y: bridgeFloorY + 0.74, z: 12.06 }, frontDodger);
  boxWorldUv(part.super, frontDodger, 6);
  const frontCap = box(part.palette, 16.6, 0.09, 0.26);
  part.palette.place({ y: bridgeFloorY + 1.34, z: 12.06 }, frontCap);
  paintSwatch(part.palette, frontCap, 'teakRail', 3);

  for (const side of [1, -1] as const) {
    const sideDodger = box(part.super, 0.18, 1.15, 4.7);
    part.super.place({ x: side * 8.16, y: bridgeFloorY + 0.74, z: 9.8 }, sideDodger);
    boxWorldUv(part.super, sideDodger, 6);
    const sideCap = box(part.palette, 0.26, 0.09, 4.75);
    part.palette.place({ x: side * 8.16, y: bridgeFloorY + 1.34, z: 9.8 }, sideCap);
    paintSwatch(part.palette, sideCap, 'teakRail', 3);

    // Bridge-wing navigation light housing box (aligned with MerchantShip nav lights at ±8.15, 11.4, 11.5).
    const lightBox = box(part.palette, 0.34, 0.44, 0.56);
    part.palette.place({ x: side * 8.18, y: 11.4, z: 11.5 }, lightBox);
    paintSwatch(part.palette, lightBox, 'darkSteel', 1.5);

    // Bridge-wing pelorus bearing compass stand.
    const pelorus = cylinder(part.palette, 0.14, bridgeFloorY + 0.24, bridgeFloorY + 1.38, 8);
    part.palette.place({ x: side * 7.2, z: 10.6 }, pelorus);
    paintSwatch(part.palette, pelorus, 'brass', 1.5);

    // Diagonal wing support brackets under each bridge wing (clear of portholes).
    for (const bz of [7.85, 11.7]) {
      const brace = beam(
        part.super,
        vec3(side * 5.25, bridgeFloorY - 1.45, bz),
        vec3(side * 7.85, bridgeFloorY + 0.02, bz),
        0.18,
        0.22,
      );
      boxWorldUv(part.super, brace, 4);
    }
  }

  // Enclosed wheelhouse + chartroom.
  const whH = 2.45;
  const whFirst = box(part.super, 7.6, whH, 4.5, 0.06, 1);
  part.super.place({ y: bridgeFloorY + 0.24 + whH * 0.5, z: 9.2 }, whFirst);
  boxWorldUv(part.super, whFirst, 6);

  // Wheelhouse front and side framed dark glass windows + overhanging sun-visor brow.
  const winY = bridgeFloorY + 1.66;
  const frontVisor = box(part.palette, 7.4, 0.08, 0.46);
  part.palette.place({ y: winY + 0.48, z: 11.62, rx: 0.22 }, frontVisor);
  paintSwatch(part.palette, frontVisor, 'darkSteel', 2);

  for (let i = -2; i <= 2; i++) {
    const frame = box(part.palette, 1.08, 0.84, 0.1);
    part.palette.place({ x: i * 1.34, y: winY, z: 11.46 }, frame);
    paintSwatch(part.palette, frame, 'teakRail', 1.5);
    const win = box(part.palette, 0.92, 0.68, 0.13);
    part.palette.place({ x: i * 1.34, y: winY, z: 11.48 }, win);
    paintSwatch(part.palette, win, 'glass', 1.5);
  }
  for (const side of [1, -1]) {
    for (const wz of [8.2, 10.2]) {
      const sframe = box(part.palette, 0.1, 0.8, 1.04);
      part.palette.place({ x: side * 3.82, y: winY, z: wz }, sframe);
      paintSwatch(part.palette, sframe, 'teakRail', 1.5);
      const swin = box(part.palette, 0.13, 0.64, 0.88);
      part.palette.place({ x: side * 3.84, y: winY, z: wz }, swin);
      paintSwatch(part.palette, swin, 'glass', 1.5);
    }
  }

  // Tier 4: Open Compass Platform ("Monkey Island") above wheelhouse.
  const monkeyY = bridgeFloorY + 0.24 + whH;
  const monkeyDeck = box(part.super, 8.2, 0.18, 4.9);
  part.super.place({ y: monkeyY + 0.09, z: 9.2 }, monkeyDeck);
  boxWorldUv(part.super, monkeyDeck, 6);

  const monkeyTop = box(part.deck, 8.05, 0.05, 4.75);
  part.deck.place({ y: monkeyY + 0.19, z: 9.2 }, monkeyTop);
  boxWorldUv(part.deck, monkeyTop, 4);

  // Monkey Island wind dodger rails — ALL built and placed on `part.super` cleanly!
  const monkeyRailF = box(part.super, 8.2, 0.95, 0.14);
  part.super.place({ y: monkeyY + 0.62, z: 11.58 }, monkeyRailF);
  boxWorldUv(part.super, monkeyRailF, 5);
  const monkeyCapF = box(part.palette, 8.26, 0.08, 0.22);
  part.palette.place({ y: monkeyY + 1.12, z: 11.58 }, monkeyCapF);
  paintSwatch(part.palette, monkeyCapF, 'teakRail', 2.5);

  for (const side of [1, -1]) {
    const monkeySide = box(part.super, 0.14, 0.95, 4.9);
    part.super.place({ x: side * 4.03, y: monkeyY + 0.62, z: 9.2 }, monkeySide);
    boxWorldUv(part.super, monkeySide, 5);
    const sideCap = box(part.palette, 0.22, 0.08, 4.94);
    part.palette.place({ x: side * 4.03, y: monkeyY + 1.12, z: 9.2 }, sideCap);
    paintSwatch(part.palette, sideCap, 'teakRail', 2.5);
  }
  addRailSegment(
    part.palette,
    vec3(-3.95, monkeyY + 0.2, 6.8),
    vec3(3.95, monkeyY + 0.2, 6.8),
    0.92,
    2.0,
  );

  // Magnetic compass binnacle (brass hood + twin iron compensating spheres) + RDF loop antenna.
  const binnacle = cylinder(part.palette, 0.22, monkeyY + 0.2, monkeyY + 1.32, 10);
  part.palette.place({ x: 0, z: 10.35 }, binnacle);
  paintSwatch(part.palette, binnacle, 'brass', 1.5);
  const sphereBar = box(part.palette, 0.78, 0.14, 0.14, 0.05, 1);
  part.palette.place({ x: 0, y: monkeyY + 1.08, z: 10.35 }, sphereBar);
  paintSwatch(part.palette, sphereBar, 'darkSteel', 1);

  const rdfPole = cylinder(part.palette, 0.06, monkeyY + 0.2, monkeyY + 1.95, 8);
  part.palette.place({ x: 0, z: 8.35 }, rdfPole);
  paintSwatch(part.palette, rdfPole, 'darkSteel', 1.5);
  const rdfLoop: Vec3[] = [];
  for (let i = 0; i <= 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    rdfLoop.push(vec3(Math.cos(a) * 0.48, monkeyY + 2.4 + Math.sin(a) * 0.48, 8.35));
  }
  const rdfFirst = tube(part.palette, rdfLoop, 0.036, 6);
  paintSwatch(part.palette, rdfFirst, 'brass', 1.5);

  // Framed portholes & watertight doors on Tier 1 and Tier 2 accommodation walls.
  for (const side of [1, -1] as const) {
    for (let pz = -9.5; pz <= 11.5; pz += 3.0) {
      addPorthole(part.palette, side * (t1W * 0.5), deckY + 1.82, pz, side);
    }
    for (const pz of [3.4, 6.2, 9.7]) {
      addPorthole(part.palette, side * 5.3, bdTopY + 1.68, pz, side);
    }
    addWatertightDoor(part.palette, side * (t1W * 0.5), deckY, 6.2, side > 0 ? '+x' : '-x');
    addWatertightDoor(part.palette, side * 5.3, bdTopY, 4.7, side > 0 ? '+x' : '-x');
    addWatertightDoor(part.palette, side * 3.8, bdTopY, -3.0, side > 0 ? '+x' : '-x');
  }
  // Forward bridge-front doors & portholes facing Hold #2.
  addWatertightDoor(part.palette, -3.4, deckY, t1Z + t1L * 0.5, '+z');
  addWatertightDoor(part.palette, 3.4, deckY, t1Z + t1L * 0.5, '+z');
  addWatertightDoor(part.palette, 0, bdTopY, 12.5, '+z');

  // Empty radial davits & chock cradles on the boat deck (lifeboats themselves are detachable parts!).
  for (const [lx, ly, lz] of MERCHANT_LIFEBOAT_POSITIONS) {
    addLifeboatDavits(part.palette, lx, ly, lz, lx >= 0 ? 1 : -1);
  }

  // Six curved gooseneck engine-room cowl ventilators around the fidley casing.
  const vents: ReadonlyArray<[number, number, number, number]> = [
    [4.5, -2.2, 3.3, 0.35],
    [-4.5, -2.2, 3.3, -0.35],
    [4.5, -5.8, 3.5, 0.12],
    [-4.5, -5.8, 3.5, -0.12],
    [4.1, -9.8, 2.9, 2.85],
    [-4.1, -9.8, 2.9, -2.85],
  ];
  for (const [vx, vz, h, yaw] of vents) {
    addGooseneckVentilator(part.palette, vx, bdTopY, vz, h, yaw);
  }

  return part;
}

function buildBowPart(zsBow: readonly number[]): PartBuilders {
  const part = new PartBuilders();
  buildHullSection(part, zsBow, 1.05, { fore: true, bulwarkAft: true });

  // Forward bilge keel continuation seated snugly against the bilge.
  const bilgeY = -5.65;
  const bilgeX = merchantHalfWidth(MERCHANT_BREAK_Z.fore + 4, bilgeY) - 0.04;
  for (const side of [1, -1]) {
    const first = box(part.hull, 0.42, 0.12, 9.5);
    part.hull.place(
      { x: side * bilgeX, y: bilgeY, z: MERCHANT_BREAK_Z.fore + 4.9, rz: side * -0.58 },
      first,
    );
    part.hull.mapUvs((_x, y, z) => hullUv(z, y), first);
  }

  // Crisp vertical forecastle break bulkhead wall at z = 40.9 with watertight doors & ladders.
  const wellY = deckYAt(40.2);
  const fcY = deckYAt(41.4);
  const fcW = merchantHalfWidth(41.0, fcY) * 2 - 0.35;
  const fcBulkhead = box(part.super, fcW, fcY - wellY + 0.15, 0.36);
  part.super.place({ y: (wellY + fcY) * 0.5, z: 40.9 }, fcBulkhead);
  boxWorldUv(part.super, fcBulkhead, 6);
  addWatertightDoor(part.palette, -2.4, wellY, 40.72, '-z');
  addWatertightDoor(part.palette, 2.4, wellY, 40.72, '-z');
  for (const side of [1, -1]) {
    addShipLadder(part.palette, vec3(side * 4.4, wellY, 39.3), vec3(side * 4.4, fcY, 40.85), 0.65);
  }

  // Open steel cargo hold coamings #1 & #2 (detachable covers sit in hatch1 & hatch2).
  buildOpenHatchCoaming(part, MERCHANT_HATCH_Z[0], 8.6, 7.4);
  buildOpenHatchCoaming(part, MERCHANT_HATCH_Z[1], 9.8, 8.2);

  // Foremast steel mast house + twin steam cargo winches (fixed on deck while foremast can topple).
  const fmZ = 27.2;
  const fmDeckY = deckYAt(fmZ);
  const mastHouse = box(part.super, 4.8, 2.1, 3.8, 0.06, 1);
  part.super.place({ y: fmDeckY + 1.05, z: fmZ }, mastHouse);
  boxWorldUv(part.super, mastHouse, 5);
  for (const side of [1, -1]) {
    addCargoWinch(part.palette, side * 3.6, fmDeckY, fmZ);
    addBollardPair(part.palette, side * (HALF_BEAM - 0.85), fmDeckY, 37.5);
    addBollardPair(part.palette, side * (HALF_BEAM - 0.85), fmDeckY, 17.0);
  }

  // Twin forward Samson / king posts ahead of the bridge front with paired midships booms.
  for (const side of [1, -1]) {
    const pz = 14.9;
    const py = deckYAt(pz);
    const collar = cylinder(part.palette, 0.42, py, py + 0.4, 8);
    part.palette.place({ x: side * 5.2, z: pz }, collar);
    paintSwatch(part.palette, collar, 'darkSteel', 2);

    const post = cylinder(part.palette, 0.28, py, py + 9.4, 10);
    part.palette.place({ x: side * 5.2, z: pz }, post);
    paintSwatch(part.palette, post, 'mastBuff', 3);

    const boom = tube(
      part.palette,
      [vec3(side * 5.2, py + 1.5, pz + 0.35), vec3(side * 3.2, py + 7.2, pz + 7.6)],
      0.11,
      6,
      true,
    );
    paintSwatch(part.palette, boom, 'mastBuff', 3);
    const stay = tube(
      part.palette,
      [vec3(side * 5.2, py + 9.1, pz), vec3(side * 3.2, py + 7.2, pz + 7.6)],
      0.024,
      4,
    );
    paintSwatch(part.palette, stay, 'wireRope', 2);
  }

  // Forecastle steam anchor windlass, twin anchor chains, hawsepipe bolsters & bower anchors.
  const fDeckY = deckYAt(49.5);
  const windlassBase = box(part.palette, 3.2, 0.36, 2.2, 0.05, 1);
  part.palette.place({ y: fDeckY + 0.18, z: 49.0 }, windlassBase);
  paintSwatch(part.palette, windlassBase, 'darkSteel', 2);
  const windlassBody = box(part.palette, 2.4, 0.95, 1.45, 0.08, 1);
  part.palette.place({ y: fDeckY + 0.78, z: 49.0 }, windlassBody);
  paintSwatch(part.palette, windlassBody, 'darkSteel', 2);
  const windlassAxle = cylinder(part.palette, 0.36, -1.7, 1.7, 10);
  part.palette.place({ rz: Math.PI / 2, y: fDeckY + 0.85, z: 49.35 }, windlassAxle);
  paintSwatch(part.palette, windlassAxle, 'gunSteel', 2);

  for (const side of [1, -1] as const) {
    // Anchor chain running diagonally forward from windlass to bow hawsepipe.
    const chain = tube(
      part.palette,
      [vec3(side * 0.85, fDeckY + 0.65, 49.6), vec3(side * 1.45, deckYAt(52.4) + 0.08, 52.4)],
      0.075,
      6,
      true,
    );
    paintSwatch(part.palette, chain, 'rust', 1.5);

    // Hawsepipe bolster ring + stockless bower anchor seated against bow plating.
    const az = 49.6;
    const ay = 4.65;
    const ax = side * (merchantHalfWidth(az, ay) + 0.08);
    const zr = az + hullRakeZ(az, ay);
    const hawse = cylinder(part.palette, 0.34, -0.06, 0.14, 10);
    part.palette.place(
      { rz: Math.PI / 2, ry: side * -0.28, x: ax - side * 0.04, y: ay + 0.42, z: zr + 0.12 },
      hawse,
    );
    paintSwatch(part.palette, hawse, 'darkSteel', 1.5);

    const shank = box(part.palette, 0.24, 1.1, 0.28, 0.03, 1);
    part.palette.place({ x: ax, y: ay, z: zr, ry: side * -0.28 }, shank);
    paintSwatch(part.palette, shank, 'darkSteel', 1.5);

    const crown = box(part.palette, 0.32, 0.42, 1.18, 0.04, 1);
    part.palette.place({ x: ax + side * 0.03, y: ay - 0.45, z: zr, ry: side * -0.28 }, crown);
    paintSwatch(part.palette, crown, 'darkSteel', 1.5);

    addBollardPair(part.palette, side * 3.8, deckYAt(45.5), 45.5);
  }

  return part;
}

function buildSternPart(zsStern: readonly number[]): PartBuilders {
  const part = new PartBuilders();
  buildHullSection(part, zsStern, 1.05, { aft: true, bulwarkFore: true });

  // Aft bilge keel continuation seated snugly against the bilge.
  const bilgeY = -5.65;
  const bilgeX = merchantHalfWidth(MERCHANT_BREAK_Z.aft - 4, bilgeY) - 0.04;
  for (const side of [1, -1]) {
    const first = box(part.hull, 0.42, 0.12, 9.5);
    part.hull.place(
      { x: side * bilgeX, y: bilgeY, z: MERCHANT_BREAK_Z.aft - 4.9, rz: side * -0.58 },
      first,
    );
    part.hull.mapUvs((_x, y, z) => hullUv(z, y), first);
  }

  // Crisp vertical poop break bulkhead wall at z = -44.1 with watertight doors & ladders.
  const wellY = deckYAt(-43.6);
  const poopY = deckYAt(-44.8);
  const poopW = merchantHalfWidth(-44.1, poopY) * 2 - 0.35;
  const poopBulkhead = box(part.super, poopW, poopY - wellY + 0.15, 0.36);
  part.super.place({ y: (wellY + poopY) * 0.5, z: -44.1 }, poopBulkhead);
  boxWorldUv(part.super, poopBulkhead, 6);
  addWatertightDoor(part.palette, -2.2, wellY, -43.92, '+z');
  addWatertightDoor(part.palette, 2.2, wellY, -43.92, '+z');
  for (const side of [1, -1]) {
    addShipLadder(
      part.palette,
      vec3(side * 4.4, wellY, -42.5),
      vec3(side * 4.4, poopY, -44.05),
      0.65,
    );
  }

  // Open steel cargo hold coamings #3 & #4.
  buildOpenHatchCoaming(part, MERCHANT_HATCH_Z[2], 9.8, 8.2);
  buildOpenHatchCoaming(part, MERCHANT_HATCH_Z[3], 8.8, 7.6);

  // Mainmast steel mast house + twin steam winches.
  const mmZ = -26.8;
  const mmDeckY = deckYAt(mmZ);
  const mastHouse = box(part.super, 4.8, 2.1, 3.8, 0.06, 1);
  part.super.place({ y: mmDeckY + 1.05, z: mmZ }, mastHouse);
  boxWorldUv(part.super, mastHouse, 5);
  for (const side of [1, -1]) {
    addCargoWinch(part.palette, side * 3.6, mmDeckY, mmZ);
    addBollardPair(part.palette, side * (HALF_BEAM - 0.85), mmDeckY, -16.2);
    addBollardPair(part.palette, side * (HALF_BEAM - 0.85), mmDeckY, -38.8);
  }

  // Aft crew house on poop deck forward edge with portholes, door & deck top.
  const aftY = deckYAt(-47.4);
  const aftHouse = box(part.super, 6.6, 2.25, 4.2, 0.07, 1);
  part.super.place({ y: aftY + 1.125, z: -47.4 }, aftHouse);
  boxWorldUv(part.super, aftHouse, 6);
  const aftRoof = box(part.deck, 6.5, 0.06, 4.1);
  part.deck.place({ y: aftY + 2.27, z: -47.4 }, aftRoof);
  boxWorldUv(part.deck, aftRoof, 4);
  addWatertightDoor(part.palette, 0, aftY, -45.3, '+z');
  for (const side of [1, -1] as const) {
    addPorthole(part.palette, side * 3.3, aftY + 1.38, -46.6, side);
    addPorthole(part.palette, side * 3.3, aftY + 1.38, -48.2, side);
  }

  // Aft poop deck DEMS 4-inch defensive gun tub (hollow armored splinter wall!) & gun.
  const pZ = -52.3;
  const pY = deckYAt(pZ);
  const tubSegs = 18;
  const rOut = 2.4;
  const rIn = 2.2;
  const tubRing = (r: number, y: number): Vec3[] => {
    const pts: Vec3[] = [];
    for (let i = 0; i < tubSegs; i++) {
      const a = (i / tubSegs) * Math.PI * 2;
      pts.push(vec3(Math.sin(a) * r, y, pZ + Math.cos(a) * r));
    }
    return pts;
  };
  const tubOuter = loft(part.super, [tubRing(rOut, pY), tubRing(rOut, pY + 1.18)], {
    closed: true,
    orientOutward: true,
  });
  boxWorldUv(part.super, tubOuter, 4);
  const tubInner = loft(part.super, [tubRing(rIn, pY), tubRing(rIn, pY + 1.18)], {
    closed: true,
    flip: true,
  });
  boxWorldUv(part.super, tubInner, 4);
  const tubRim = loft(part.super, [tubRing(rOut, pY + 1.18), tubRing(rIn, pY + 1.18)], {
    closed: true,
    flip: false,
  });
  boxWorldUv(part.super, tubRim, 4);

  // Gun pedestal, breech block, armored gun shield & PROPERLY ELEVATED 4-inch barrel (aimed aft & UP!).
  const gunPed = cylinder(part.palette, 0.38, pY, pY + 1.85, 10);
  part.palette.place({ z: pZ }, gunPed);
  paintSwatch(part.palette, gunPed, 'gunSteel', 2);

  const breech = box(part.palette, 0.44, 0.42, 1.15, 0.04, 1);
  part.palette.place({ y: pY + 2.02, z: pZ + 0.15, rx: 0.16 }, breech);
  paintSwatch(part.palette, breech, 'gunSteel', 1.5);

  const gunShield = box(part.palette, 1.48, 1.18, 0.14, 0.03, 1);
  part.palette.place({ y: pY + 2.12, z: pZ - 0.48 }, gunShield);
  paintSwatch(part.palette, gunShield, 'hullGrey', 2);

  // Note Rx matrix in meshBuilder: y' = cos(rx)*y, z' = sin(rx)*y.
  // rx = -PI/2 + 0.16 => cos(rx) = +0.159 (+Y upward!), sin(rx) = -0.987 (-Z aft!).
  const gunBarrel = cylinder(part.palette, 0.095, 0, 3.8, 10);
  part.palette.place({ rx: -Math.PI / 2 + 0.16, y: pY + 2.04, z: pZ - 0.25 }, gunBarrel);
  paintSwatch(part.palette, gunBarrel, 'gunSteel', 2);

  // Ready-use ammunition locker beside the gun tub.
  const ammoBox = box(part.palette, 1.2, 0.85, 0.72, 0.03, 1);
  part.palette.place({ x: 2.8, y: pY + 0.425, z: -50.2 }, ammoBox);
  paintSwatch(part.palette, ammoBox, 'darkSteel', 1.5);

  // Balanced plate rudder, stern skeg post & submerged 4-bladed bronze propeller.
  const rudderFirst = box(part.hull, 0.34, 4.4, 2.5, 0.08, 1);
  part.hull.place({ x: 0, y: -4.4, z: -55.8 }, rudderFirst);
  part.hull.mapUvs((_x, y, z) => hullUv(z, y), rudderFirst);

  const propZ = -53.4;
  const propY = -4.6;
  const boss = cylinder(part.hull, 0.55, -2.0, 0.2, 10);
  part.hull.place({ rx: Math.PI / 2, y: propY, z: propZ + 1.2 }, boss);
  part.hull.mapUvs((_x, y, z) => hullUv(z, y), boss);

  const hubFirst = cylinder(part.palette, 0.38, -0.58, 0.58, 10);
  part.palette.place({ rx: Math.PI / 2, y: propY, z: propZ }, hubFirst);
  paintSwatch(part.palette, hubFirst, 'bronze', 1.5);
  for (let bIdx = 0; bIdx < 4; bIdx++) {
    const angle = (bIdx / 4) * Math.PI * 2;
    const blade = box(part.palette, 0.54, 1.48, 0.1, 0.04, 1);
    part.palette.place({ ry: 0.42, y: 0.86 }, blade);
    part.palette.place({ rz: angle, y: propY, z: propZ }, blade);
    paintSwatch(part.palette, blade, 'bronze', 1.5);
  }

  return part;
}

function buildFunnelPart(zBase: number, yBase: number): PartBuilders {
  const part = new PartBuilders();
  const height = MERCHANT_DIMENSIONS.funnelTopY - yBase;
  const rx = 1.68;
  const rz = 2.38;
  const rakePerM = -0.105; // ~6 deg aft rake
  const segs = 22;

  const makeRing = (yOff: number, scale = 1): Vec3[] => {
    const pts: Vec3[] = [];
    const cz = zBase + yOff * rakePerM;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(vec3(Math.sin(a) * rx * scale, yBase + yOff, cz + Math.cos(a) * rz * scale));
    }
    return pts;
  };

  // Base flange collar on fidley roof.
  const baseCollar = loft(
    part.palette,
    [makeRing(0, 1.07), makeRing(0.45, 1.07), makeRing(0.55, 1.01)],
    {
      closed: true,
      orientOutward: true,
    },
  );
  paintSwatch(part.palette, baseCollar, 'darkSteel', 3);

  // Lower Admiralty grey funnel body + riveted band collars.
  const splitY = height * 0.7;
  const bandTopY = height * 0.82;
  const lowerFirst = loft(part.palette, [makeRing(0.45), makeRing(splitY)], {
    closed: true,
    orientOutward: true,
  });
  paintSwatch(part.palette, lowerFirst, 'hullGrey', 4);

  for (const cy of [height * 0.28, height * 0.52, splitY]) {
    const collar = loft(part.palette, [makeRing(cy - 0.07, 1.025), makeRing(cy + 0.07, 1.025)], {
      closed: true,
      orientOutward: true,
    });
    paintSwatch(part.palette, collar, 'darkSteel', 2);
  }

  // Muted maritime ochre company recognition band.
  const bandFirst = loft(part.palette, [makeRing(splitY), makeRing(bandTopY)], {
    closed: true,
    orientOutward: true,
  });
  paintSwatch(part.palette, bandFirst, 'funnelBand', 3);

  // Soot-blackened funnel crown + flanged lip + recessed dark exhaust throat.
  const topOuter = makeRing(height, 1.02);
  const topInner = makeRing(height, 0.88);
  const deepInner = makeRing(height - 1.4, 0.84);
  const crownFirst = loft(part.palette, [makeRing(bandTopY), topOuter], {
    closed: true,
    orientOutward: true,
  });
  paintSwatch(part.palette, crownFirst, 'funnelBlack', 3);
  const lipFirst = loft(part.palette, [topOuter, topInner], { closed: true, flip: false });
  paintSwatch(part.palette, lipFirst, 'funnelBlack', 2);
  const throatWall = loft(part.palette, [topInner, deepInner], { closed: true, flip: true });
  paintSwatch(part.palette, throatWall, 'scorchDark', 2);
  const throatCap = cap(part.palette, deepInner, vec3(0, 1, 0));
  paintSwatch(part.palette, throatCap, 'scorchDark', 2);

  // Forward steam waste pipe + brass ship's steam whistle.
  const wastePipe = tube(
    part.palette,
    [
      vec3(0, yBase + 0.35, zBase + rz + 0.16),
      vec3(0, yBase + height * 0.88, zBase + height * 0.88 * rakePerM + rz + 0.16),
    ],
    0.11,
    8,
    true,
  );
  paintSwatch(part.palette, wastePipe, 'darkSteel', 2);

  const whistle = cylinder(part.palette, 0.14, 0, 0.58, 8);
  part.palette.place(
    {
      x: 0.32,
      y: yBase + height * 0.72,
      z: zBase + height * 0.72 * rakePerM + rz + 0.18,
    },
    whistle,
  );
  paintSwatch(part.palette, whistle, 'brass', 1);

  return part;
}

function buildMastPart(z: number, topY: number, hasCrowsNest: boolean): PartBuilders {
  const part = new PartBuilders();
  const deckY = deckYAt(z);
  const baseY = deckY + 2.1;
  const mastH = topY - baseY;

  // Tapered steel mast pole with masthead truck cap.
  const mast = lathe(
    part.palette,
    [
      [0.44, 0],
      [0.36, mastH * 0.45],
      [0.28, mastH * 0.72],
      [0.18, mastH * 0.94],
      [0.12, mastH],
      [0, mastH + 0.08],
    ],
    12,
  );
  part.palette.place({ y: baseY, z }, mast);
  paintSwatch(part.palette, mast, 'mastBuff', 4);

  // Crosstree spreader platform + guard rail.
  const crossY = baseY + mastH * 0.56;
  const cross = box(part.palette, 4.6, 0.24, 1.35, 0.04, 1);
  part.palette.place({ y: crossY, z }, cross);
  paintSwatch(part.palette, cross, 'mastBuff', 3);

  // Signal yardarm above the crosstree.
  const yardY = baseY + mastH * 0.78;
  const yard = cylinder(part.palette, 0.09, -4.4, 4.4, 8);
  part.palette.place({ rz: Math.PI / 2, y: yardY, z: z + 0.2 }, yard);
  paintSwatch(part.palette, yard, 'mastBuff', 3);

  // Foremast crow's nest lookout tub + masthead nav light bracket (aligned with y=24.5, z=27.6).
  if (hasCrowsNest) {
    const nest = cylinder(part.palette, 0.74, 0, 1.18, 12);
    part.palette.place({ y: crossY + 0.16, z: z + 0.58 }, nest);
    paintSwatch(part.palette, nest, 'mastBuff', 2.5);
    const nestRim = cylinder(part.palette, 0.78, 1.1, 1.22, 12);
    part.palette.place({ y: crossY + 0.16, z: z + 0.58 }, nestRim);
    paintSwatch(part.palette, nestRim, 'darkSteel', 2);

    const lightBracket = box(part.palette, 0.24, 0.12, 0.52);
    part.palette.place({ y: 24.36, z: z + 0.34 }, lightBracket);
    paintSwatch(part.palette, lightBracket, 'darkSteel', 1.5);
  }

  // Four angled steel cargo derrick booms (2 fore, 2 aft) + topping-lift cables.
  for (const dir of [1, -1]) {
    for (const side of [1, -1]) {
      const heel = vec3(side * 1.18, baseY + 0.3, z + dir * 1.12);
      const tip = vec3(side * 2.25, deckY + 9.4, z + dir * 10.4);
      const boom = tube(part.palette, [heel, tip], (i) => (i === 0 ? 0.16 : 0.1), 8, true);
      paintSwatch(part.palette, boom, 'mastBuff', 3.5);

      const lift = tube(part.palette, [vec3(side * 1.5, crossY, z), tip], 0.026, 4);
      paintSwatch(part.palette, lift, 'wireRope', 2);
    }
  }

  return part;
}

/** Standing rigging, aerial catenary & funnel guy wires (snaps cleanly on breakup!). */
function buildRiggingPart(): PartBuilders {
  const part = new PartBuilders();
  const foreTruck = vec3(0, MERCHANT_DIMENSIONS.mastTopY - 0.4, 27.2);
  const mainTruck = vec3(0, 26.2 - 0.4, -26.8);

  const aerialPts = bezier(foreTruck, vec3(0, 24.4, 0.2), mainTruck, 14);
  const aerial = tube(part.palette, aerialPts, 0.028, 4);
  paintSwatch(part.palette, aerial, 'wireRope', 2);

  const forestay = tube(part.palette, [foreTruck, vec3(0, deckYAt(55.0) + 1.05, 55.0)], 0.028, 4);
  paintSwatch(part.palette, forestay, 'wireRope', 2);
  const backstay = tube(part.palette, [mainTruck, vec3(0, deckYAt(-55.0) + 1.05, -55.0)], 0.028, 4);
  paintSwatch(part.palette, backstay, 'wireRope', 2);

  // Standing shrouds from foremast & mainmast crosstrees to hull gunwales.
  for (const [mz, topY] of [
    [27.2, MERCHANT_DIMENSIONS.mastTopY],
    [-26.8, 26.2],
  ] as const) {
    const deckY = deckYAt(mz);
    const crossY = deckY + 2.1 + (topY - (deckY + 2.1)) * 0.56;
    for (const side of [1, -1]) {
      for (const dz of [-1.4, 1.4]) {
        const shroud = tube(
          part.palette,
          [vec3(side * 0.45, crossY, mz), vec3(side * (HALF_BEAM - 0.35), deckY + 0.9, mz + dz)],
          0.026,
          4,
        );
        paintSwatch(part.palette, shroud, 'wireRope', 2);
      }
    }
  }

  // Funnel guy wires anchored to the boat deck.
  const zBase = -5.2;
  const yBase = 10.4;
  const h = MERCHANT_DIMENSIONS.funnelTopY - yBase;
  for (const side of [1, -1]) {
    for (const dz of [-4.2, 4.0]) {
      const stay = tube(
        part.palette,
        [
          vec3(side * 1.54, yBase + h * 0.76, zBase + h * 0.76 * -0.105),
          vec3(side * 6.9, yBase - 2.4, zBase + dz),
        ],
        0.026,
        4,
      );
      paintSwatch(part.palette, stay, 'wireRope', 2);
    }
  }
  return part;
}

/**
 * Jagged torn interior fracture bulkhead cap hidden while intact and enabled the moment
 * the hull cracks or snaps at `breakZ`. `outDir` is +1 if facing +Z, -1 if facing -Z.
 */
function buildFractureCapPart(breakZ: number, outDir: 1 | -1, seed: number): PartBuilders {
  const part = new PartBuilders();
  const yK = keelYAt(breakZ);
  const yD = deckYAt(breakZ);
  const wMax = merchantHalfWidth(breakZ, yD) - 0.14;

  // Recessed interior dark bulkhead wall inside the open tear (inset 1.5 m behind the crack).
  const insetZ = breakZ - outDir * 1.5;
  const wallH = yD - yK - 0.3;
  const backWall = box(part.damage, wMax * 1.92, wallH, 0.35);
  part.damage.place({ y: (yK + yD) * 0.5, z: insetZ }, backWall);
  boxWorldUv(part.damage, backWall, 4);

  // Internal tween-deck steel floor ledges & vertical structural bulkheads inside the dark cavity.
  for (const shelfY of [-3.4, 0.4, 3.0]) {
    const shelfW = merchantHalfWidth(breakZ, shelfY) * 1.9;
    const shelf = box(part.damage, shelfW, 0.24, 1.55);
    part.damage.place({ y: shelfY, z: breakZ - outDir * 0.85 }, shelf);
    boxWorldUv(part.damage, shelf, 3.5);
  }
  for (const ribX of [-5.2, -1.8, 1.8, 5.2]) {
    const rib = box(part.damage, 0.22, wallH * 0.92, 1.25);
    part.damage.place({ x: ribX, y: (yK + yD) * 0.5, z: breakZ - outDir * 0.82 }, rib);
    boxWorldUv(part.damage, rib, 3);
  }

  // Jagged torn steel hull-shell rim plates projecting unevenly past the fracture plane.
  const shardCount = 14;
  for (let i = 0; i < shardCount; i++) {
    const h = Math.sin(seed * 17.3 + i * 9.7) * 0.5 + 0.5;
    const h2 = Math.cos(seed * 29.1 + i * 5.3) * 0.5 + 0.5;
    // Walk around starboard wall -> deck edge -> port wall.
    let sx: number;
    let sy: number;
    let rz = 0;
    let ry = 0;
    if (i < 5) {
      const f = i / 4;
      sy = yK + 1.0 + f * (yD - yK - 1.2);
      sx = merchantHalfWidth(breakZ, sy) - 0.08;
      ry = outDir * (0.14 + h * 0.28);
    } else if (i < 9) {
      const f = (i - 5) / 3;
      sx = -wMax * 0.8 + f * wMax * 1.6;
      sy = yD - 0.06;
      rz = (h - 0.5) * 0.25;
    } else {
      const f = (i - 9) / 4;
      sy = yK + 1.0 + f * (yD - yK - 1.2);
      sx = -(merchantHalfWidth(breakZ, sy) - 0.08);
      ry = -outDir * (0.14 + h * 0.28);
    }
    const lenZ = 0.75 + h2 * 1.25;
    const isDeck = i >= 5 && i < 9;
    const shard = box(
      part.damage,
      isDeck ? 2.6 + h * 1.1 : 0.22,
      isDeck ? 0.2 : 1.7 + h * 1.1,
      lenZ,
      0.02,
      1,
    );
    part.damage.place(
      {
        x: sx,
        y: sy,
        z: breakZ + outDir * (lenZ * 0.35 - 0.15),
        rx: isDeck ? outDir * (-0.12 - h2 * 0.26) : (h - 0.5) * 0.22,
        ry,
        rz,
      },
      shard,
    );
    boxWorldUv(part.damage, shard, 3);
  }

  // Torn protruding longitudinal girders / snapped piping sticking out of the fracture.
  for (let g = 0; g < 4; g++) {
    const gx = (-0.65 + (g / 3) * 1.3) * wMax;
    const gy = -1.5 + (g % 2) * 3.8;
    const gLen = 1.6 + ((g * 7 + seed) % 3) * 0.55;
    const girder = box(part.damage, 0.22, 0.26, gLen);
    part.damage.place(
      {
        x: gx,
        y: gy,
        z: breakZ + outDir * (gLen * 0.35),
        rx: outDir * (0.18 + g * 0.06),
        ry: (g - 1.5) * 0.14,
      },
      girder,
    );
    boxWorldUv(part.damage, girder, 2.5);
  }

  return part;
}

// ---------------------------------------------------------------------------
// Torpedo breach 3D geometry, scorch decal quad & 3D tumbling debris meshes.
// ---------------------------------------------------------------------------

/**
 * Jagged petaled torpedo blast breach (facing +X, centered at origin).
 * Features a recessed blackened void, exposed bent internal ribs and 14 curled steel petals.
 */
function buildTorpedoBreachMesh(): MeshData {
  const b = new MeshBuilder();

  // Recessed blackened interior blast pocket (sits inside the hull wall so it looks deep, never a flat box!).
  const pocketBack = box(b, 0.18, 3.6, 5.4);
  b.place({ x: -1.15 }, pocketBack);
  boxWorldUv(b, pocketBack, 3.5);
  b.shade(() => 0.22, pocketBack);

  // Pocket interior top, bottom, fore & aft shadowed side walls.
  for (const s of [1, -1]) {
    const tb = box(b, 1.25, 0.2, 5.4);
    b.place({ x: -0.58, y: s * 1.75 }, tb);
    boxWorldUv(b, tb, 3.5);
    b.shade(() => 0.35, tb);

    const fa = box(b, 1.25, 3.6, 0.2);
    b.place({ x: -0.58, z: s * 2.65 }, fa);
    boxWorldUv(b, fa, 3.5);
    b.shade(() => 0.35, fa);
  }

  // Exposed bent vertical steel hull frames & longitudinal girder inside the ripped cavity.
  for (let i = -2; i <= 2; i++) {
    const rib = box(b, 0.24, 3.55, 0.16);
    b.place({ x: -0.45 - Math.abs(i) * 0.08, z: i * 1.05, rz: (i % 2 === 0 ? 1 : -1) * 0.14 }, rib);
    boxWorldUv(b, rib, 2.5);
    b.shade(() => 0.55, rib);
  }
  const girder = box(b, 0.28, 0.22, 5.2);
  b.place({ x: -0.38, y: 0.35, rx: 0.08, ry: -0.07 }, girder);
  boxWorldUv(b, girder, 2.5);
  b.shade(() => 0.6, girder);

  // 14 jagged torn steel hull petals ringing the irregular opening (curled inward & peeled outward).
  const petalCount = 14;
  for (let i = 0; i < petalCount; i++) {
    const a = (i / petalCount) * Math.PI * 2;
    const h = Math.sin(i * 11.7 + 3.1) * 0.5 + 0.5;
    const rzSpan = 2.65 + (h - 0.5) * 0.65;
    const rySpan = 1.75 + (1 - h - 0.5) * 0.55;
    const py = Math.sin(a) * rySpan;
    const pz = Math.cos(a) * rzSpan;
    // Alternate outward-peeled jagged plates and crushed inward lips.
    const outward = i % 3 !== 0;
    const pLen = 0.72 + h * 0.68;
    const pWid = 0.62 + (1 - h) * 0.45;
    const petal = box(b, 0.14, pWid, pLen, 0.015, 1);
    b.place(
      {
        x: outward ? 0.12 + h * 0.36 : -0.18,
        y: py * 0.92,
        z: pz * 0.92,
        rx: a + (h - 0.5) * 0.35,
        ry: outward ? (pz >= 0 ? -0.48 : 0.48) * (0.6 + h * 0.6) : 0.35,
        rz: outward ? (py >= 0 ? -0.52 : 0.52) * (0.6 + h * 0.6) : 0.28,
      },
      petal,
    );
    boxWorldUv(b, petal, 3);
    b.shade(() => (outward ? 0.85 : 0.45), petal);
  }

  return b.toMeshData();
}

/** Curved hull-hugging alpha-blended blast scorch & soot halo patch (outward face = +X). */
function buildScorchQuadMesh(): MeshData {
  const b = new MeshBuilder();
  const cols = 6;
  const rows = 5;
  const widthZ = 11.5;
  const heightY = 7.4;
  const rings: Vec3[][] = [];
  for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    // Biased upward so the blast soot fans up the hull side toward the gunwale.
    const y = -2.4 + v * heightY;
    const ring: Vec3[] = [];
    for (let c = 0; c <= cols; c++) {
      const u = c / cols;
      const z = (u - 0.5) * widthZ;
      // Subtle convexity so it sits cleanly over curved bow/stern hull plates without clipping.
      const x = 0.14 - Math.pow((u - 0.5) * 2, 2) * 0.06;
      ring.push(vec3(x, y, z));
    }
    rings.push(ring);
  }
  loft(b, rings, {
    flip: true,
    uv: (r, c) => [c / cols, r / rows],
  });
  return b.toMeshData();
}

function buildWoodDebrisMesh(): MeshData {
  const b = new MeshBuilder();
  const plank = box(b, 0.52, 0.12, 2.35, 0.02, 1);
  paintSwatch(b, plank, 'deckPlank', 2);
  const cleat = box(b, 0.48, 0.08, 0.22);
  b.place({ y: 0.08, z: 0.42 }, cleat);
  paintSwatch(b, cleat, 'darkSteel', 1);
  return b.toMeshData();
}

function buildCrateDebrisMesh(): MeshData {
  const b = new MeshBuilder();
  const body = box(b, 1.25, 1.05, 1.38, 0.04, 1);
  paintSwatch(b, body, 'crateWood', 2);
  // Corner framing battens.
  for (const s of [-1, 1]) {
    const strap = box(b, 1.3, 0.12, 0.14);
    b.place({ y: s * 0.42, z: 0 }, strap);
    paintSwatch(b, strap, 'teakRail', 1.5);
  }
  return b.toMeshData();
}

function buildSteelDebrisMesh(): MeshData {
  const b = new MeshBuilder();
  const plateA = box(b, 1.15, 0.1, 1.75, 0.015, 1);
  b.place({ x: -0.35, rz: 0.28 }, plateA);
  boxWorldUv(b, plateA, 2.5);
  const plateB = box(b, 0.95, 0.1, 1.45, 0.015, 1);
  b.place({ x: 0.42, y: 0.16, z: 0.12, rz: -0.42, ry: 0.18 }, plateB);
  boxWorldUv(b, plateB, 2.5);
  return b.toMeshData();
}

// ---------------------------------------------------------------------------
// Cached modular + intact model assembly.
// ---------------------------------------------------------------------------

let cachedMerchantModel: MerchantModelData | null = null;

export function buildMerchantModel(): MerchantModelData {
  if (cachedMerchantModel) return cachedMerchantModel;

  const zs = buildHullStations();
  const zsStern = zs.filter((z) => z <= MERCHANT_BREAK_Z.aft + 1e-6);
  const zsMid = zs.filter(
    (z) => z >= MERCHANT_BREAK_Z.aft - 1e-6 && z <= MERCHANT_BREAK_Z.fore + 1e-6,
  );
  const zsBow = zs.filter((z) => z >= MERCHANT_BREAK_Z.fore - 1e-6);

  const midBuilders = buildMidshipsPart(zsMid);
  const bowBuilders = buildBowPart(zsBow);
  const sternBuilders = buildSternPart(zsStern);

  const funnelWorldPivot: readonly [number, number, number] = [0, 10.4, -5.2];
  const funnelBuilders = buildFunnelPart(funnelWorldPivot[2], funnelWorldPivot[1]);

  const foremastWorldPivot: readonly [number, number, number] = [0, deckYAt(27.2) + 2.1, 27.2];
  const foremastBuilders = buildMastPart(27.2, MERCHANT_DIMENSIONS.mastTopY, true);

  const mainmastWorldPivot: readonly [number, number, number] = [0, deckYAt(-26.8) + 2.1, -26.8];
  const mainmastBuilders = buildMastPart(-26.8, 26.2, false);

  const riggingBuilders = buildRiggingPart();

  const holdSpecs = [
    {
      id: 'hatch1' as const,
      parent: 'bow' as const,
      z: MERCHANT_HATCH_Z[0],
      l: 8.6,
      w: 7.4,
      cargo: false,
    },
    {
      id: 'hatch2' as const,
      parent: 'bow' as const,
      z: MERCHANT_HATCH_Z[1],
      l: 9.8,
      w: 8.2,
      cargo: true,
    },
    {
      id: 'hatch3' as const,
      parent: 'stern' as const,
      z: MERCHANT_HATCH_Z[2],
      l: 9.8,
      w: 8.2,
      cargo: true,
    },
    {
      id: 'hatch4' as const,
      parent: 'stern' as const,
      z: MERCHANT_HATCH_Z[3],
      l: 8.8,
      w: 7.6,
      cargo: false,
    },
  ];
  const hatchBuilders = holdSpecs.map((h) => buildHatchCoverPart(h.z, h.l, h.w, h.cargo));

  const lifeboatIds = [
    'lifeboatStbdFore',
    'lifeboatStbdAft',
    'lifeboatPortFore',
    'lifeboatPortAft',
  ] as const;
  const lifeboatBuilders = MERCHANT_LIFEBOAT_POSITIONS.map(([lx, ly, lz]) =>
    buildLifeboatPart(lx, ly, lz),
  );

  // Fracture bulkheads (hidden while intact, revealed on split).
  const fracForeMid = buildFractureCapPart(MERCHANT_BREAK_Z.fore, 1, 11);
  const fracForeBow = buildFractureCapPart(MERCHANT_BREAK_Z.fore, -1, 23);
  const fracAftMid = buildFractureCapPart(MERCHANT_BREAK_Z.aft, -1, 37);
  const fracAftStern = buildFractureCapPart(MERCHANT_BREAK_Z.aft, 1, 53);

  // Merge all INTACT parts in ship space for `model.meshes` (exact bounds tests & stats).
  const merged: Record<MerchantMaterialSlot, MeshBuilder> = {
    hull: new MeshBuilder(),
    superstructure: new MeshBuilder(),
    deck: new MeshBuilder(),
    palette: new MeshBuilder(),
    damage: new MeshBuilder(),
  };
  for (const pb of [
    midBuilders,
    bowBuilders,
    sternBuilders,
    funnelBuilders,
    foremastBuilders,
    mainmastBuilders,
    riggingBuilders,
    ...hatchBuilders,
    ...lifeboatBuilders,
  ]) {
    pb.appendInto(merged);
  }
  const meshes: MerchantModelMesh[] = [];
  for (const slot of MERCHANT_MATERIAL_SLOTS) {
    if (merged[slot].triangleCount > 0) {
      meshes.push({ material: slot, data: merged[slot].toMeshData() });
    }
  }
  const triangles = meshes.reduce((sum, m) => sum + m.data.indices.length / 3, 0);

  // Assemble pivot-local modular parts tree:
  //   root -> midships (0, 0, 0)
  //             ├─ bow (0, -1.5, FORE_BREAK_Z)
  //             │   ├─ fractureForeOnBow (0, 0, 0)
  //             │   ├─ foremast
  //             │   └─ hatch1, hatch2
  //             ├─ stern (0, -1.5, AFT_BREAK_Z)
  //             │   ├─ fractureAftOnStern (0, 0, 0)
  //             │   ├─ mainmast
  //             │   └─ hatch3, hatch4
  //             ├─ fractureForeOnMid, fractureAftOnMid
  //             ├─ funnel
  //             ├─ rigging
  //             └─ lifeboatStbdFore/Aft, lifeboatPortFore/Aft
  const bowPivot: readonly [number, number, number] = [0, BREAK_PIVOT_Y, MERCHANT_BREAK_Z.fore];
  const sternPivot: readonly [number, number, number] = [0, BREAK_PIVOT_Y, MERCHANT_BREAK_Z.aft];

  const parts: MerchantPartData[] = [
    midBuilders.toPartData('midships', 'root', [0, 0, 0], [0, 0, 0]),
    bowBuilders.toPartData('bow', 'midships', bowPivot, bowPivot),
    sternBuilders.toPartData('stern', 'midships', sternPivot, sternPivot),
    fracForeMid.toPartData('fractureForeOnMid', 'midships', [0, 0, 0], [0, 0, 0], true),
    fracForeBow.toPartData('fractureForeOnBow', 'bow', [0, 0, 0], bowPivot, true),
    fracAftMid.toPartData('fractureAftOnMid', 'midships', [0, 0, 0], [0, 0, 0], true),
    fracAftStern.toPartData('fractureAftOnStern', 'stern', [0, 0, 0], sternPivot, true),
    funnelBuilders.toPartData('funnel', 'midships', funnelWorldPivot, funnelWorldPivot),
    foremastBuilders.toPartData(
      'foremast',
      'bow',
      [
        foremastWorldPivot[0] - bowPivot[0],
        foremastWorldPivot[1] - bowPivot[1],
        foremastWorldPivot[2] - bowPivot[2],
      ],
      foremastWorldPivot,
    ),
    mainmastBuilders.toPartData(
      'mainmast',
      'stern',
      [
        mainmastWorldPivot[0] - sternPivot[0],
        mainmastWorldPivot[1] - sternPivot[1],
        mainmastWorldPivot[2] - sternPivot[2],
      ],
      mainmastWorldPivot,
    ),
    riggingBuilders.toPartData('rigging', 'midships', [0, 0, 0], [0, 0, 0]),
  ];

  for (let i = 0; i < holdSpecs.length; i++) {
    const h = holdSpecs[i]!;
    const worldPivot: readonly [number, number, number] = [0, deckYAt(h.z) + 1.25, h.z];
    const parentPivot = h.parent === 'bow' ? bowPivot : sternPivot;
    parts.push(
      hatchBuilders[i]!.toPartData(
        h.id,
        h.parent,
        [
          worldPivot[0] - parentPivot[0],
          worldPivot[1] - parentPivot[1],
          worldPivot[2] - parentPivot[2],
        ],
        worldPivot,
      ),
    );
  }

  for (let i = 0; i < lifeboatIds.length; i++) {
    const pos = MERCHANT_LIFEBOAT_POSITIONS[i]!;
    parts.push(lifeboatBuilders[i]!.toPartData(lifeboatIds[i]!, 'midships', pos, pos));
  }

  cachedMerchantModel = {
    meshes,
    parts,
    triangles,
    breachMesh: buildTorpedoBreachMesh(),
    scorchQuadMesh: buildScorchQuadMesh(),
    woodDebrisMesh: buildWoodDebrisMesh(),
    crateDebrisMesh: buildCrateDebrisMesh(),
    steelDebrisMesh: buildSteelDebrisMesh(),
  };
  return cachedMerchantModel;
}
