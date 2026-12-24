import {
  bezier,
  box,
  cap,
  cylinder,
  lathe,
  loft,
  MeshBuilder,
  tube,
  vec3,
  type MeshData,
  type Vec3,
} from '../uboat/meshBuilder.ts';
import {
  buildFractureFace,
  splitMeshAtCut,
  type FractureFace,
  type HullSectionProfile,
} from './hullFracture.ts';
import { pchip, smoothstep } from '../uboat/typeVIIC.ts';
import type { InteriorKind, ShipInteriorSpec } from './shipInteriors.ts';
import {
  G_CLASS_DESTROYER_ARTILLERY,
  G_CLASS_DESTROYER_STRUCTURE,
  type ArtilleryLayout,
  type GunMountLayout,
} from '../../simulation/vesselClasses.ts';

/**
 * Procedural Royal Navy G-class Fleet Destroyer (1935 design, HMS Griffin H31 archetype).
 * Pure TypeScript using the shared MeshBuilder kernel; testable without WebGL and cached.
 *
 * Model space: metres, +Z bow, +X starboard, +Y up, origin on design waterline at midships.
 * Historical dimensions: 98.5 m LOA (323 ft), 10.1 m beam (33 ft), 3.8 m deep draught (12.5 ft).
 * Scaled coherently against the 67.1 m Type VIIC U-boat and 118.0 m SS Northwood merchant ship.
 *
 * Outputs 3 LOD tiers (`lod0`, `lod1`, `lod2`) plus independent animated stern fittings
 * (`propellerStbd`, `propellerPort`, `rudder`) and hull-fitted breach/scorch geometry.
 */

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

export const DESTROYER_DIMENSIONS: DestroyerDimensions = Object.freeze({
  lengthOverallM: 98.5,
  halfLengthM: 49.25,
  beamM: 10.1,
  halfBeamM: 5.05,
  draughtM: 3.8,
  forecastleBreakZ: 15.2,
  forecastleFreeboardM: 4.8,
  waistFreeboardM: 2.55,
  bridgeTopY: 12.15,
  foreFunnelTopY: 15.6,
  aftFunnelTopY: 14.3,
  foremastTopY: 22.8,
  mainmastTopY: 19.2,
});

/** Raked elliptical funnels: centre Z, base and top Y, semi-axes, rake (rad). */
export interface DestroyerFunnelSpec {
  readonly z: number;
  readonly baseY: number;
  readonly topY: number;
  readonly rx: number;
  readonly rz: number;
  readonly rakeRad: number;
}

export const DESTROYER_FUNNELS: readonly DestroyerFunnelSpec[] = Object.freeze([
  {
    z: 8.6,
    baseY: 3.8,
    topY: DESTROYER_DIMENSIONS.foreFunnelTopY,
    rx: 1.08,
    rz: 1.82,
    rakeRad: 0.105,
  },
  {
    z: -3.8,
    baseY: 3.45,
    topY: DESTROYER_DIMENSIONS.aftFunnelTopY,
    rx: 0.92,
    rz: 1.4,
    rakeRad: 0.105,
  },
]);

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
  /** Trainable 4.7-inch mounts A, B, X, Y (shared by every LOD). */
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
} as const satisfies Record<string, DestroyerSwatch>);

export type DestroyerSwatchName = keyof typeof DESTROYER_SWATCHES;

function swatchUv(name: DestroyerSwatchName): [number, number] {
  const cell = DESTROYER_SWATCHES[name].cell;
  const col = cell % DESTROYER_PALETTE_COLS;
  const row = Math.floor(cell / DESTROYER_PALETTE_COLS);
  return [(col + 0.5) / DESTROYER_PALETTE_COLS, (row + 0.5) / DESTROYER_PALETTE_ROWS];
}

function paintSwatch(b: MeshBuilder, firstVertex: number, name: DestroyerSwatchName): void {
  const [u, v] = swatchUv(name);
  const uvs = b.uvs;
  for (let i = firstVertex; i < b.vertexCount; i++) {
    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  }
}

// ---------------------------------------------------------------------------
// Analytical G-class hull lines (98.5 m LOA x 10.1 m beam x 3.8 m draught)
// ---------------------------------------------------------------------------

/** Waterline half-beam distribution along Z (-49.25 stern -> +49.25 bow). */
const wlHalfBeamAt = pchip([
  [-49.25, 1.85],
  [-45.5, 2.75],
  [-38.0, 3.85],
  [-26.0, 4.7],
  [-10.0, 5.02],
  [5.0, 5.05],
  [18.0, 4.78],
  [30.0, 3.82],
  [40.0, 2.2],
  [46.2, 0.72],
  [48.0, 0.16],
  [49.25, 0.04],
]);

/** Deck-edge half-beam distribution (captures strong destroyer bow flare + transom stern). */
const deckHalfBeamAt = pchip([
  [-49.25, 2.65],
  [-44.0, 3.35],
  [-35.0, 4.25],
  [-22.0, 4.88],
  [-6.0, 5.05],
  [8.0, 5.05],
  [20.0, 4.92],
  [32.0, 4.35],
  [41.5, 3.05],
  [46.8, 1.42],
  [49.25, 0.12],
]);

/** Keel depth profile (stern cut-up for twin screws + raked forefoot at bow). */
const keelYAt = pchip([
  [-49.25, -0.65],
  [-46.0, -1.65],
  [-40.5, -2.85],
  [-32.0, -3.55],
  [-18.0, -3.8],
  [0.0, -3.8],
  [22.0, -3.78],
  [36.0, -3.55],
  [43.0, -2.6],
  [46.2, -0.8],
  [49.25, 4.2],
]);

/** Upper-deck sheer (waist deck aft of forecastle break, forecastle sheer forward). */
export function destroyerDeckY(z: number): number {
  const brk = DESTROYER_DIMENSIONS.forecastleBreakZ;
  if (z >= brk) {
    // Forecastle deck rises smoothly from 4.35 m at the break to 5.45 m at the stemhead.
    const t = Math.max(0, Math.min(1, (z - brk) / (49.25 - brk)));
    return 4.35 + 1.1 * Math.pow(t, 1.38);
  }
  // Low sleek waist deck: 2.68 m right behind break, dipping slightly to 2.48 m midships, 2.42 m at stern.
  const t = Math.max(0, Math.min(1, (brk - z) / (brk + 49.25)));
  return 2.68 - 0.26 * Math.sin(t * Math.PI * 0.65);
}

/** Longitudinal stem rake: X=0 bow profile recedes slightly below the stemhead. */
function bowCutoffZ(y: number): number {
  if (y >= 5.2) return 49.25;
  if (y <= -3.6) return 43.4;
  const t = (y + 3.6) / 8.8;
  return 43.4 + 5.85 * Math.pow(t, 0.82);
}

/** Analytical hull half-beam at longitudinal station `z` and height `y` (metres). */
export function destroyerHalfWidth(z: number, y: number): number {
  if (z < -49.25 || z > 49.25) return 0;
  const deckY = destroyerDeckY(z);
  const keelY = keelYAt(z);
  if (y <= keelY || y > deckY + 0.05) return 0;

  const wlW = Math.max(0.03, wlHalfBeamAt(z));
  const dkW = Math.max(0.05, deckHalfBeamAt(z));

  if (y >= 0) {
    // Above waterline: smooth flare expanding from waterline to sheer line (strongest at bow).
    const u = Math.max(0, Math.min(1, y / Math.max(0.4, deckY)));
    const flareExp = z > 15 ? 1.55 : 1.15;
    let w = wlW + (dkW - wlW) * Math.pow(u, flareExp);
    // Soften towards stem rake near the very tip.
    const maxZ = bowCutoffZ(y);
    if (z > maxZ - 2.5) {
      w *= smoothstep(maxZ, maxZ - 2.5, z);
    }
    return Math.max(0.02, w);
  }

  // Below waterline: fine destroyer V-sections forward, rounded bilge midships, cut-up aft.
  const u = Math.max(0, Math.min(1, (y - keelY) / Math.max(0.2, -keelY)));
  const fullness = z > 22 ? 0.68 : z < -28 ? 0.62 : 0.42;
  const w = wlW * Math.pow(u, fullness);
  return Math.max(0.02, w);
}

// ---------------------------------------------------------------------------
// Geometry builders per LOD level
// ---------------------------------------------------------------------------

interface BuilderSlots {
  hull: MeshBuilder;
  superstructure: MeshBuilder;
  deck: MeshBuilder;
  palette: MeshBuilder;
  damage: MeshBuilder;
}

function createSlots(): BuilderSlots {
  return {
    hull: new MeshBuilder(),
    superstructure: new MeshBuilder(),
    deck: new MeshBuilder(),
    palette: new MeshBuilder(),
    damage: new MeshBuilder(),
  };
}

/** Builds a lofted closed-top hull + forecastle & waist decks + transom + forecastle break wall. */
function buildDestroyerHull(slots: BuilderSlots, lod: 0 | 1 | 2): void {
  const hull = slots.hull;
  const deck = slots.deck;
  const brk = DESTROYER_DIMENSIONS.forecastleBreakZ;

  // Two hull segments split cleanly at the forecastle break so the step-down sheer is razor sharp.
  const aftStations =
    lod === 0
      ? [-49.25, -47.2, -44.0, -39.5, -34.0, -27.0, -19.0, -10.0, 0.0, 8.0, 13.0, brk]
      : lod === 1
        ? [-49.25, -44.5, -36.0, -24.0, -10.0, 4.0, brk]
        : [-49.25, -36.0, -14.0, 6.0, brk];

  const foreStations =
    lod === 0
      ? [brk, 19.0, 24.5, 30.0, 35.0, 39.5, 43.2, 46.0, 47.8, 49.0, 49.25]
      : lod === 1
        ? [brk, 22.0, 31.0, 39.0, 44.8, 48.0, 49.25]
        : [brk, 28.0, 41.0, 47.5, 49.25];

  const profileRows = lod === 0 ? 11 : lod === 1 ? 7 : 5;

  const loftHullSection = (stations: readonly number[], useForecastleHeight: boolean): void => {
    const rings: Vec3[][] = [];
    for (let s = 0; s < stations.length; s++) {
      const z = stations[s]!;
      const dkY = useForecastleHeight
        ? destroyerDeckY(Math.max(z, brk))
        : destroyerDeckY(Math.min(z, brk - 0.001));
      const klY = keelYAt(z);
      const isBowTip = z >= 49.2;
      const ring: Vec3[] = [];
      // Trace starboard sheer -> keel -> port sheer so normals point outward cleanly.
      // First starboard side top -> bottom:
      for (let r = 0; r < profileRows; r++) {
        const t = r / (profileRows - 1);
        // Concentrate resolution near the waterline & bilge.
        const y = dkY + (klY - dkY) * t;
        const w = isBowTip ? 0.04 * (1 - t * 0.5) : destroyerHalfWidth(z, Math.min(y, dkY));
        ring.push(vec3(w, y, z));
      }
      // Port side bottom -> top (mirror):
      for (let r = profileRows - 2; r >= 0; r--) {
        const t = r / (profileRows - 1);
        const y = dkY + (klY - dkY) * t;
        const w = isBowTip ? 0.04 * (1 - t * 0.5) : destroyerHalfWidth(z, Math.min(y, dkY));
        ring.push(vec3(-w, y, z));
      }
      rings.push(ring);
    }

    // Ring goes stbd-top -> keel -> port-top; loft runs stern -> bow (+Z):
    // cross(dRing, dLoft) points inward on stbd, so flip: true orients faces outward.
    loft(hull, rings, {
      closed: false,
      flip: true,
      uv: (_row, _col, p) => [(p.z + 49.25) / 98.5, Math.max(0, Math.min(1, (p.y + 3.8) / 9.4))],
    });

    // Deck surface along this hull section.
    const deckRings: Vec3[][] = [];
    for (let s = 0; s < stations.length; s++) {
      const z = stations[s]!;
      const dkY = useForecastleHeight
        ? destroyerDeckY(Math.max(z, brk))
        : destroyerDeckY(Math.min(z, brk - 0.001));
      const w = z >= 49.2 ? 0.05 : destroyerHalfWidth(z, dkY - 0.02);
      // Slight deck camber (0.14 m crown on centerline).
      deckRings.push([
        vec3(-w, dkY, z),
        vec3(-w * 0.5, dkY + 0.1, z),
        vec3(0, dkY + 0.14, z),
        vec3(w * 0.5, dkY + 0.1, z),
        vec3(w, dkY, z),
      ]);
    }
    // Ring runs port (-X) -> stbd (+X), loft runs stern -> bow (+Z): cross(+X, +Z) = -Y, so flip: true -> +Y up.
    loft(deck, deckRings, {
      closed: false,
      flip: true,
      uv: (_row, _col, p) => [(p.x + 5.2) / 10.4, (p.z + 49.25) / 12.0],
    });
  };

  loftHullSection(aftStations, false);
  loftHullSection(foreStations, true);

  // Transom stern cap (-Z facing) at z = -49.25.
  const sternDkY = destroyerDeckY(-49.25);
  const sternKlY = keelYAt(-49.25);
  const transomPts: Vec3[] = [];
  for (let r = 0; r < profileRows; r++) {
    const t = r / (profileRows - 1);
    const y = sternDkY + (sternKlY - sternDkY) * t;
    transomPts.push(vec3(destroyerHalfWidth(-49.25, y), y, -49.25));
  }
  for (let r = profileRows - 2; r >= 0; r--) {
    const t = r / (profileRows - 1);
    const y = sternDkY + (sternKlY - sternDkY) * t;
    transomPts.push(vec3(-destroyerHalfWidth(-49.25, y), y, -49.25));
  }
  cap(hull, transomPts, vec3(0, 0, -1), (p) => [
    (p.x + 5.2) / 10.4,
    Math.max(0, Math.min(1, (p.y + 3.8) / 9.4)),
  ]);

  // Forecastle break vertical step bulkhead (-Z facing) at z = +15.2 m.
  const waistAtBreak = destroyerDeckY(brk - 0.01);
  const fcastleAtBreak = destroyerDeckY(brk);
  const wTop = destroyerHalfWidth(brk, fcastleAtBreak - 0.02);
  const wBot = destroyerHalfWidth(brk, waistAtBreak);
  cap(
    slots.superstructure,
    [
      vec3(-wTop, fcastleAtBreak, brk),
      vec3(wTop, fcastleAtBreak, brk),
      vec3(wBot, waistAtBreak, brk),
      vec3(-wBot, waistAtBreak, brk),
    ],
    vec3(0, 0, -1),
    (p) => [(p.x + 5.2) / 10.4, (p.y - waistAtBreak) / 2.2],
  );

  // Underwater keel skeg, bilge keels, and twin propeller shafts/A-brackets (LOD0 & LOD1).
  if (lod <= 1) {
    const pal = slots.palette;
    // Stern skeg / deadwood ahead of rudder.
    const skegV = box(pal, 0.36, 1.55, 8.2);
    pal.place({ x: 0, y: -2.45, z: -41.2 }, skegV);
    paintSwatch(pal, skegV, 'hullRed');

    // Twin bilge keels along midships bilges.
    for (const side of [-1, 1] as const) {
      const bkV = box(pal, 0.42, 0.14, 34.0);
      pal.place({ x: side * 4.25, y: -2.65, z: -2.0, rz: side * -0.58 }, bkV);
      paintSwatch(pal, bkV, 'hullRed');

      // Angled propeller shafts & A-bracket struts emerging from aft hull to propellers.
      const shaftV = tube(
        pal,
        [vec3(side * 1.45, -2.5, -31.5), vec3(side * 2.05, -2.85, -42.5)],
        0.16,
        lod === 0 ? 8 : 6,
        true,
      );
      paintSwatch(pal, shaftV, 'darkSteel');

      // A-bracket V-struts holding the shaft hub.
      const strutA = tube(
        pal,
        [vec3(side * 1.9, -1.75, -41.4), vec3(side * 2.05, -2.85, -41.8)],
        0.09,
        6,
        true,
      );
      paintSwatch(pal, strutA, 'hullRed');
      const strutB = tube(
        pal,
        [vec3(side * 0.22, -2.75, -41.6), vec3(side * 2.05, -2.85, -41.8)],
        0.09,
        6,
        true,
      );
      paintSwatch(pal, strutB, 'hullRed');
    }
  }
}

/** Static part of a QF 4.7-inch Mk IX mount: the cylindrical pedestal on the deck. */
function buildGunPedestal(slots: BuilderSlots, z: number, deckY: number, lod: 0 | 1 | 2): void {
  const pal = slots.palette;
  const pedV = cylinder(pal, 0.62, deckY, deckY + 0.92, lod === 0 ? 12 : lod === 1 ? 8 : 6, true);
  pal.place({ z }, pedV);
  paintSwatch(pal, pedV, 'admiraltyDark');
}

/**
 * Moving parts of one QF 4.7-inch Mk IX mount, built once and shared by every LOD:
 * - `shield`: open-backed RN CP XVII shield (sloped glacis, angled roof, side cheeks), trains
 *   about the mount axis; origin on the deck at the mount centre, facing +Z.
 * - `barrel`: breech, cradle, tapered 45-calibre barrel and recuperator; elevates about the
 *   trunnion and recoils along its axis; origin at the trunnion, bore along +Z.
 */
function buildGunMountPart(layout: ArtilleryLayout, mount: GunMountLayout): DestroyerGunPart {
  const shield = new MeshBuilder();
  const frontV = box(shield, 1.85, 1.48, 0.14);
  shield.place({ x: 0, y: 1.07, z: 0.92, rx: -0.34 }, frontV);
  const roofV = box(shield, 1.85, 0.12, 1.45);
  shield.place({ x: 0, y: 1.78, z: 0.08, rx: 0.08 }, roofV);
  for (const s of [-1, 1] as const) {
    const cheekV = box(shield, 0.12, 1.46, 1.85);
    shield.place({ x: s * 0.9, y: 1.06, z: 0.06 }, cheekV);
  }
  // Carriage cheeks either side of the cradle (part of the training structure).
  for (const s of [-1, 1] as const) {
    const carriageV = box(shield, 0.1, 0.5, 0.9);
    shield.place({ x: s * 0.36, y: 0.95, z: -0.1 }, carriageV);
  }
  shield.mapUvs((px, py, pz) => [(px + pz) * 0.25, py * 0.25]);

  const barrel = new MeshBuilder();
  const breechV = box(barrel, 0.54, 0.48, 1.25);
  barrel.place({ x: 0, y: -0.03, z: -0.4 }, breechV);
  paintSwatch(barrel, breechV, 'darkSteel');
  const barrelV = lathe(
    barrel,
    [
      [0.16, 0],
      [0.145, 1.7],
      [0.115, 3.6],
      [0.092, layout.barrelLengthM - 0.1],
      [0.105, layout.barrelLengthM],
      [0.06, layout.barrelLengthM],
    ],
    8,
  );
  barrel.place({ x: 0, y: 0, z: 0, rx: Math.PI / 2 }, barrelV);
  paintSwatch(barrel, barrelV, 'gunSteel');
  const recV = cylinder(barrel, 0.09, 0, 1.9, 6, true);
  barrel.place({ x: 0, y: -0.2, z: 0.2, rx: Math.PI / 2 }, recV);
  paintSwatch(barrel, recV, 'admiraltyDark');

  return {
    id: mount.id,
    mount,
    shield: shield.toMeshData(),
    barrel: barrel.toMeshData(),
    trunnion: [0, layout.trunnionHeightM, 0.25],
    muzzleZ: layout.barrelLengthM,
  };
}

/** Builds a quadruple 21-inch (533 mm) Mk VIII torpedo tube bank on centerline. */
function buildQuadTorpedoMount(
  slots: BuilderSlots,
  z: number,
  deckY: number,
  lod: 0 | 1 | 2,
): void {
  const pal = slots.palette;
  // Training base ring.
  const baseV = cylinder(pal, 1.35, deckY, deckY + 0.45, lod === 0 ? 12 : 8, true);
  pal.place({ z }, baseV);
  paintSwatch(pal, baseV, 'admiraltyDark');

  if (lod === 2) {
    const blkV = box(pal, 2.3, 0.9, 6.2);
    pal.place({ x: 0, y: deckY + 0.95, z }, blkV);
    paintSwatch(pal, blkV, 'admiraltyGrey');
    return;
  }

  // Four parallel 533 mm torpedo tubes (6.7 m long).
  const offsets = [-0.96, -0.32, 0.32, 0.96];
  const segs = lod === 0 ? 10 : 6;
  for (const ox of offsets) {
    const tubeV = cylinder(pal, 0.29, -3.35, 3.35, segs, true);
    pal.place({ x: ox, y: deckY + 0.88, z, rx: Math.PI / 2 }, tubeV);
    paintSwatch(pal, tubeV, 'admiraltyGrey');
  }

  // Transverse tie-bar & control hood atop the mount.
  const barV = box(pal, 2.5, 0.22, 1.2);
  pal.place({ x: 0, y: deckY + 0.65, z }, barV);
  paintSwatch(pal, barV, 'admiraltyDark');

  const hoodV = box(pal, 0.85, 0.82, 1.15);
  pal.place({ x: 0, y: deckY + 1.48, z: z - 0.35 }, hoodV);
  paintSwatch(pal, hoodV, 'admiraltyGrey');
}

/** Builds one raked elliptical Royal Navy destroyer funnel with black cowl cap & steam pipes. */
function buildRakedFunnel(
  slots: BuilderSlots,
  z: number,
  baseY: number,
  topY: number,
  rx: number,
  rz: number,
  rakeRad: number,
  lod: 0 | 1 | 2,
): void {
  const sup = slots.superstructure;
  const pal = slots.palette;
  const segs = lod === 0 ? 20 : lod === 1 ? 12 : 8;
  const height = topY - baseY;

  const makeOvalRing = (h: number, scaleX: number, scaleZ: number): Vec3[] => {
    const zShift = -Math.sin(rakeRad) * h;
    const ring: Vec3[] = [];
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      ring.push(vec3(Math.sin(a) * rx * scaleX, baseY + h, z + zShift + Math.cos(a) * rz * scaleZ));
    }
    return ring;
  };

  // Main Admiralty-grey funnel body (up to black cowl rim).
  const cowlStart = height * 0.86;
  const bodyRings = [
    makeOvalRing(0, 1.04, 1.04),
    makeOvalRing(height * 0.25, 1.0, 1.0),
    makeOvalRing(cowlStart, 0.94, 0.94),
  ];
  loft(sup, bodyRings, {
    closed: true,
    uv: (row, col) => [col / segs, row * 0.5],
  });

  // Dark identification band just below the black funnel cowl (matching HMS Griffin H31!).
  if (lod <= 1) {
    const bandRings = [
      makeOvalRing(height * 0.72, 0.962, 0.962),
      makeOvalRing(height * 0.8, 0.954, 0.954),
    ];
    const bandV = loft(pal, bandRings, { closed: true });
    paintSwatch(pal, bandV, 'funnelBand');
  }

  // Matte-black funnel cowl top & dark recessed interior flue.
  const cowlRings = [
    makeOvalRing(cowlStart, 0.96, 0.96),
    makeOvalRing(height * 0.96, 0.94, 0.94),
    makeOvalRing(height, 0.9, 0.9),
  ];
  const cowlV = loft(pal, cowlRings, { closed: true });
  paintSwatch(pal, cowlV, 'funnelBlack');

  // Open mouth: a sooty inner wall drops from the lip to a deep dark flue, so the funnel reads
  // as a hollow stack from above (periscope / free camera) and smoke rises out of an opening.
  const lipRing = makeOvalRing(height, 0.9, 0.9);
  const innerTop = makeOvalRing(height, 0.8, 0.8);
  const innerBottom = makeOvalRing(height - (lod === 0 ? 1.6 : 0.9), 0.78, 0.78);
  const lipV = loft(pal, [lipRing, innerTop], { closed: true });
  paintSwatch(pal, lipV, 'funnelBlack');
  const wallV = loft(pal, [innerTop, innerBottom], { closed: true });
  paintSwatch(pal, wallV, 'flueInterior');
  const flueV = cap(pal, innerBottom, vec3(0, 1, 0));
  paintSwatch(pal, flueV, 'flueInterior');

  // External vertical steam exhaust pipes & searchlight/funnel stay bands (LOD0).
  if (lod === 0) {
    const pipeX = rx * 0.16;
    const pipeZBase = z + rz * 1.04;
    const pipeZTop = z - Math.sin(rakeRad) * (height * 0.9) + rz * 0.95;
    for (const sx of [-1, 1] as const) {
      const pV = tube(
        pal,
        [
          vec3(sx * pipeX, baseY + 0.2, pipeZBase),
          vec3(sx * pipeX, baseY + height * 0.92, pipeZTop),
        ],
        0.08,
        6,
        true,
      );
      paintSwatch(pal, pV, 'admiraltyDark');
    }
  }
}

/** Builds the multi-tier Admiralty G-class bridge, wings, canvas dodgers & DCT rangefinder. */
function buildBridgeAndSuperstructure(slots: BuilderSlots, lod: 0 | 1 | 2): void {
  const sup = slots.superstructure;
  const dk = slots.deck;
  const pal = slots.palette;
  const fcBaseY = 4.48;

  // B-gun raised shelter deck / forward barbette (z = +24.4 to +29.8 m).
  const bDeckV = box(sup, 4.9, 2.05, 5.4);
  sup.place({ x: 0, y: fcBaseY + 1.02, z: 26.8 }, bDeckV);
  const bTopV = box(dk, 5.0, 0.12, 5.5);
  dk.place({ x: 0, y: fcBaseY + 2.06, z: 26.8 }, bTopV);

  // Lower bridge house / wheelhouse (z = +16.4 to +24.2 m, y = 4.4 to 7.1 m).
  const lowerV = box(sup, 5.6, 2.7, 7.8);
  sup.place({ x: 0, y: fcBaseY + 1.35, z: 20.3 }, lowerV);

  // Mid bridge tier (chartroom & radio room, y = 7.1 to 8.95 m, chamfered/stepped front).
  const midV = box(sup, 5.0, 1.88, 6.2);
  sup.place({ x: 0, y: fcBaseY + 3.6, z: 20.6 }, midV);
  // Characteristic angled G/H-class forward bridge front prow.
  const prowV = box(sup, 3.6, 1.88, 1.6);
  sup.place({ x: 0, y: fcBaseY + 3.6, z: 23.85 }, prowV);

  // Open compass platform deck + overhanging bridge wings (y = 8.95 m).
  const compDeckV = box(dk, 7.6, 0.14, 4.6);
  dk.place({ x: 0, y: fcBaseY + 4.55, z: 21.3 }, compDeckV);

  // Bridge wing supporting brackets under overhangs (LOD0/1).
  if (lod <= 1) {
    for (const s of [-1, 1] as const) {
      const wingV = box(sup, 1.25, 0.95, 3.8);
      sup.place({ x: s * 3.15, y: fcBaseY + 4.02, z: 21.3 }, wingV);
    }
  }

  // Compass platform armored screen & canvas dodgers around open bridge top (y = 9.0 to 10.15 m).
  const screenFront = box(sup, 7.4, 1.18, 0.22);
  sup.place({ x: 0, y: fcBaseY + 5.18, z: 23.52, rx: -0.18 }, screenFront);
  for (const s of [-1, 1] as const) {
    const sideScr = box(sup, 0.2, 1.1, 4.4);
    sup.place({ x: s * 3.7, y: fcBaseY + 5.12, z: 21.3 }, sideScr);
    if (lod === 0) {
      // Canvas wind dodgers along bridge wing rails.
      const dodger = box(pal, 0.08, 0.78, 3.8);
      pal.place({ x: s * 3.82, y: fcBaseY + 5.18, z: 21.3 }, dodger);
      paintSwatch(pal, dodger, 'canvasDodger');
    }
  }
  const backScr = box(sup, 5.2, 1.0, 0.2);
  sup.place({ x: 0, y: fcBaseY + 5.08, z: 19.05 }, backScr);

  // Wheelhouse darkened bridge windows / scuttles along forward face.
  if (lod <= 1) {
    const winV = box(pal, 3.1, 0.42, 0.14);
    pal.place({ x: 0, y: fcBaseY + 3.88, z: 24.66 }, winV);
    paintSwatch(pal, winV, 'glass');
  }

  // Director Control Tower (DCT) & Rangefinder atop bridge (iconic Royal Navy silhouette!).
  const dctBaseY = fcBaseY + 5.4;
  const dctPedV = cylinder(sup, 1.15, dctBaseY - 0.85, dctBaseY + 0.35, lod === 0 ? 12 : 8, true);
  sup.place({ z: 20.5 }, dctPedV);
  const dctHoodV = box(sup, 2.05, 1.32, 2.25, lod === 0 ? 0.16 : 0, 1);
  sup.place({ x: 0, y: dctBaseY + 1.0, z: 20.5 }, dctHoodV);
  // Transverse optical rangefinder bar protruding through the director hood.
  const rfBarV = cylinder(pal, 0.16, -2.05, 2.05, lod === 0 ? 8 : 6, true);
  pal.place({ x: 0, y: dctBaseY + 1.42, z: 20.3, rz: Math.PI / 2 }, rfBarV);
  paintSwatch(pal, rfBarV, 'admiraltyDark');
  if (lod === 0) {
    for (const s of [-1, 1] as const) {
      const capV = box(pal, 0.28, 0.38, 0.36);
      pal.place({ x: s * 2.02, y: dctBaseY + 1.42, z: 20.3 }, capV);
      paintSwatch(pal, capV, 'admiraltyGrey');
    }
  }

  // Midships boiler-room casings under the two funnels (keeps deck cohesive, no floating funnels).
  const casingFore = box(sup, 3.8, 1.45, 7.6);
  sup.place({ x: 0, y: 3.22, z: 9.2 }, casingFore);
  const casingAft = box(sup, 3.4, 1.18, 6.2);
  sup.place({ x: 0, y: 3.05, z: -3.6 }, casingAft);

  // Midships searchlight platform tower abaft the aft funnel (z = -12.6 m — signature H.31 feature!).
  const slHouse = box(sup, 3.1, 2.25, 3.9);
  sup.place({ x: 0, y: 3.6, z: -12.6 }, slHouse);
  const slDeck = box(dk, 4.4, 0.14, 3.4);
  dk.place({ x: 0, y: 4.78, z: -12.6 }, slDeck);
  const slPed = cylinder(sup, 0.95, 4.82, 6.15, lod === 0 ? 10 : 6, true);
  sup.place({ z: -12.6 }, slPed);
  const slDrum = cylinder(pal, 0.56, -0.45, 0.45, lod === 0 ? 10 : 6, true);
  pal.place({ x: 0, y: 6.72, z: -12.6, rx: Math.PI / 2 }, slDrum);
  paintSwatch(pal, slDrum, 'admiraltyDark');
  if (lod === 0) {
    const slLens = cylinder(pal, 0.46, 0, 0.08, 10, true);
    pal.place({ x: 0, y: 6.72, z: -12.14, rx: Math.PI / 2 }, slLens);
    paintSwatch(pal, slLens, 'glass');
  }

  // Aft deckhouse / emergency conning position under superfiring X-gun (z = -24.5 to -32.2 m).
  const aftHouse = box(sup, 4.6, 2.45, 7.5);
  sup.place({ x: 0, y: 3.68, z: -28.4 }, aftHouse);
  const aftDeck = box(dk, 4.75, 0.14, 7.65);
  dk.place({ x: 0, y: 4.94, z: -28.4 }, aftDeck);

  // Quadruple 0.5-inch Vickers AA sponsons abreast fore funnel / aft bridge (LOD0 & LOD1).
  if (lod <= 1) {
    for (const s of [-1, 1] as const) {
      const sponson = box(sup, 1.55, 0.4, 2.2);
      sup.place({ x: s * 3.35, y: 5.15, z: 12.6 }, sponson);
      const tub = cylinder(sup, 0.72, 5.35, 6.02, 8, false);
      sup.place({ x: s * 3.45, z: 12.6 }, tub);
      const aaMount = box(pal, 0.65, 0.55, 0.95);
      pal.place({ x: s * 3.45, y: 5.95, z: 12.6 }, aaMount);
      paintSwatch(pal, aaMount, 'gunSteel');
    }
  }
}

/** Builds the raked tripod foremast, pole mainmast, crow's nest, yards, and aerial rigging. */
function buildMastsAndRigging(slots: BuilderSlots, lod: 0 | 1 | 2): void {
  const pal = slots.palette;
  const sup = slots.superstructure;
  const mastSegs = lod === 0 ? 8 : 6;

  // Tripod Foremast (z = +15.8 m, raked ~4.5 deg aft, rising to y = 22.8 m).
  const fmBase = vec3(0, 6.2, 16.3);
  const fmTop = vec3(0, 22.8, 15.0);
  const fmV = tube(
    pal,
    [fmBase, vec3(0, 16.4, 15.5), fmTop],
    (i) => (i === 0 ? 0.24 : i === 1 ? 0.16 : 0.08),
    mastSegs,
    true,
  );
  paintSwatch(pal, fmV, 'mastGrey');

  // Tripod bracing struts (signature inter-war RN destroyer mast!).
  for (const s of [-1, 1] as const) {
    const legV = tube(
      pal,
      [vec3(s * 1.85, 6.2, 14.35), vec3(s * 0.25, 16.0, 15.48)],
      (i) => (i === 0 ? 0.14 : 0.1),
      6,
      true,
    );
    paintSwatch(pal, legV, 'mastGrey');
  }

  // Crow's nest / lookout platform on foremast.
  const nestV = cylinder(sup, 0.85, 15.75, 16.55, lod === 0 ? 10 : 6, true);
  sup.place({ x: 0, z: 15.5 }, nestV);

  // Foremast signal yardarm (span 7.4 m).
  const yardV = tube(
    pal,
    [vec3(-3.7, 18.6, 15.32), vec3(0, 18.6, 15.32), vec3(3.7, 18.6, 15.32)],
    (i) => (i === 1 ? 0.09 : 0.05),
    6,
    true,
  );
  paintSwatch(pal, yardV, 'mastGrey');

  // Pole Mainmast immediately forward of X-gun deckhouse (z = -25.1 m, raked ~5 deg aft).
  const mmBase = vec3(0, 4.9, -24.8);
  const mmTop = vec3(0, 19.2, -26.1);
  const mmV = tube(pal, [mmBase, mmTop], (i) => (i === 0 ? 0.17 : 0.07), mastSegs, true);
  paintSwatch(pal, mmV, 'mastGrey');

  if (lod <= 1) {
    // Mainmast gaff/yard.
    const gaffV = tube(pal, [vec3(0, 14.5, -25.65), vec3(0, 16.2, -28.4)], 0.06, 5, true);
    paintSwatch(pal, gaffV, 'mastGrey');
  }

  // Wire radio aerials & forestay/backstay rigging (LOD0 only for crisp silhouettes without distant aliasing).
  if (lod === 0) {
    const wires: ReadonlyArray<[Vec3, Vec3, number]> = [
      // Twin overhead HF radio aerials between foremast yard and mainmast top.
      [vec3(1.6, 18.6, 15.32), vec3(0.55, 18.7, -26.0), 0.75],
      [vec3(-1.6, 18.6, 15.32), vec3(-0.55, 18.7, -26.0), 0.75],
      // Center topmast aerial.
      [vec3(0, 22.3, 15.04), vec3(0, 18.9, -26.05), 0.9],
      // Forestay from foremast top down to bow stem.
      [vec3(0, 21.8, 15.1), vec3(0, 5.45, 48.6), 0.35],
      // Mainmast backstay down to aft deck.
      [vec3(0, 18.5, -26.0), vec3(0, 2.5, -44.2), 0.25],
    ];
    for (const [a, b, sag] of wires) {
      const mid = vec3((a.x + b.x) * 0.5, (a.y + b.y) * 0.5 - sag, (a.z + b.z) * 0.5);
      const wV = tube(pal, bezier(a, mid, b, 6), 0.025, 4, false);
      paintSwatch(pal, wV, 'wireRope');
    }
  }
}

/** Builds deck fittings: boats on davits, breakwater, windlass, anchors, Carley floats, depth charges. */
function buildDeckFittings(slots: BuilderSlots, lod: 0 | 1 | 2): void {
  if (lod === 2) return;
  const pal = slots.palette;
  const sup = slots.superstructure;

  // Forecastle vee breakwater shield ahead of A-gun (z = +40.6 m).
  for (const s of [-1, 1] as const) {
    const bwV = box(sup, 2.3, 0.65, 0.16);
    sup.place({ x: s * 1.05, y: destroyerDeckY(40.6) + 0.32, z: 40.6, ry: s * 0.42 }, bwV);
  }

  // Bow anchor windlass, bollards & jackstaff.
  const windlassV = cylinder(pal, 0.46, destroyerDeckY(43.2), destroyerDeckY(43.2) + 0.72, 8, true);
  pal.place({ x: 0, z: 43.2 }, windlassV);
  paintSwatch(pal, windlassV, 'darkSteel');

  const jackV = cylinder(pal, 0.045, destroyerDeckY(48.8), destroyerDeckY(48.8) + 2.8, 6, true);
  pal.place({ x: 0, z: 48.8 }, jackV);
  paintSwatch(pal, jackV, 'mastGrey');

  // Stern ensign staff & White Ensign flag hint.
  const ensignBaseY = destroyerDeckY(-48.8);
  const staffV = cylinder(pal, 0.045, ensignBaseY, ensignBaseY + 3.1, 6, true);
  pal.place({ x: 0, z: -48.8, rx: -0.18 }, staffV);
  paintSwatch(pal, staffV, 'mastGrey');

  // Stern twin depth-charge chutes loaded with Mk VII cylindrical depth charges.
  const dcY = destroyerDeckY(-46.0);
  for (const s of [-1, 1] as const) {
    const railV = box(pal, 0.68, 0.56, 4.6);
    pal.place({ x: s * 1.15, y: dcY + 0.34, z: -46.2 }, railV);
    paintSwatch(pal, railV, 'admiraltyDark');

    if (lod === 0) {
      // Five cylindrical Mk VII depth charges queued along each stern chute.
      for (let i = 0; i < 5; i++) {
        const dcV = cylinder(pal, 0.24, -0.32, 0.32, 8, true);
        pal.place({ x: s * 1.15, y: dcY + 0.52, z: -44.4 - i * 0.86, rz: Math.PI / 2 }, dcV);
        paintSwatch(pal, dcV, 'depthChargeGrey');
      }
      // Port/starboard depth-charge thrower (K-gun) + ready-use reload rack.
      const kgunV = cylinder(pal, 0.16, 0, 0.95, 6, true);
      pal.place({ x: s * 2.45, y: dcY + 0.2, z: -43.2, rz: s * -0.78 }, kgunV);
      paintSwatch(pal, kgunV, 'gunSteel');
    }
  }

  if (lod === 0) {
    // Stockless bow anchors nested at the port & starboard hawsepipes.
    for (const s of [-1, 1] as const) {
      const yAnch = 3.25;
      const wAnch = destroyerHalfWidth(43.2, yAnch);
      const anchV = box(pal, 0.28, 1.25, 0.72);
      pal.place({ x: s * (wAnch + 0.06), y: yAnch, z: 43.2, ry: s * -0.18 }, anchV);
      paintSwatch(pal, anchV, 'darkSteel');
    }

    // Ship's boats (27 ft whaler stbd, 25 ft motor boat port) slung on davits abreast fore funnel.
    for (const s of [-1, 1] as const) {
      const bx = s * 4.15;
      const by = 4.65;
      const bz = 7.2;
      // Boat hull (tapered double-ended whaleboat).
      const boatRings: Vec3[][] = [
        [vec3(0, 0, -3.4), vec3(0.08, 0.45, -3.4), vec3(0, 0.52, -3.4), vec3(-0.08, 0.45, -3.4)],
        [
          vec3(0, -0.22, -1.5),
          vec3(0.76, 0.38, -1.5),
          vec3(0, 0.42, -1.5),
          vec3(-0.76, 0.38, -1.5),
        ],
        [vec3(0, -0.24, 0.2), vec3(0.84, 0.4, 0.2), vec3(0, 0.44, 0.2), vec3(-0.84, 0.4, 0.2)],
        [vec3(0, -0.16, 2.0), vec3(0.68, 0.42, 2.0), vec3(0, 0.46, 2.0), vec3(-0.68, 0.42, 2.0)],
        [vec3(0, 0.05, 3.4), vec3(0.08, 0.5, 3.4), vec3(0, 0.54, 3.4), vec3(-0.08, 0.5, 3.4)],
      ];
      const boatV = loft(pal, boatRings, { closed: true, orientOutward: true });
      pal.place({ x: bx, y: by, z: bz }, boatV);
      paintSwatch(pal, boatV, 'boatWhite');

      // Curved boat davits fore & aft of each boat.
      for (const dz of [-2.8, 2.8] as const) {
        const davV = tube(
          pal,
          [
            vec3(s * 3.25, 2.6, bz + dz),
            vec3(s * 3.45, 5.2, bz + dz),
            vec3(s * 4.25, 5.75, bz + dz),
          ],
          0.075,
          6,
          true,
        );
        paintSwatch(pal, davV, 'admiraltyGrey');
      }
    }

    // Oval Carley life floats lashed to the boiler casing & aft deckhouse sides.
    const carleyPlacements: ReadonlyArray<readonly [number, number, number]> = [
      [1.98, 3.5, 11.4],
      [-1.98, 3.5, 11.4],
      [1.76, 3.4, -2.6],
      [-1.76, 3.4, -2.6],
      [2.38, 3.7, -27.2],
      [-2.38, 3.7, -27.2],
    ];
    for (const [cx, cy, cz] of carleyPlacements) {
      const cfV = box(pal, 0.34, 1.35, 2.15, 0.12, 1);
      pal.place({ x: cx, y: cy, z: cz }, cfV);
      paintSwatch(pal, cfV, 'carleyBuff');
    }

    // Forecastle & waist deck ventilation cowls & companionway hatches.
    for (const [vx, vz] of [
      [2.2, 13.8],
      [-2.2, 13.8],
      [2.1, -6.8],
      [-2.1, -6.8],
    ] as const) {
      const vBase = destroyerDeckY(vz);
      const cowlV = cylinder(pal, 0.24, vBase, vBase + 1.15, 7, true);
      pal.place({ x: vx, z: vz }, cowlV);
      paintSwatch(pal, cowlV, 'admiraltyGrey');
    }

    // Subtle open guardrails along forecastle edge & waist deck (very lean low-poly tubes).
    for (const s of [-1, 1] as const) {
      const foreRailPts: Vec3[] = [];
      for (const rz of [15.6, 24.0, 34.0, 43.0, 48.5]) {
        const y = destroyerDeckY(rz) + 0.92;
        foreRailPts.push(vec3(s * (destroyerHalfWidth(rz, y - 0.95) - 0.08), y, rz));
      }
      const fRailV = tube(pal, foreRailPts, 0.028, 4, false);
      paintSwatch(pal, fRailV, 'mastGrey');

      const waistRailPts: Vec3[] = [];
      for (const rz of [-48.2, -36.0, -20.0, -4.0, 14.4]) {
        const y = destroyerDeckY(rz) + 0.92;
        waistRailPts.push(vec3(s * (destroyerHalfWidth(rz, y - 0.95) - 0.08), y, rz));
      }
      const wRailV = tube(pal, waistRailPts, 0.028, 4, false);
      paintSwatch(pal, wRailV, 'mastGrey');
    }
  }
}

/** Builds a 3-bladed bronze destroyer propeller centred at origin (rotates about Z). */
function buildPropellerMesh(): MeshData {
  const b = new MeshBuilder();
  // Streamlined propeller boss/hub along Z.
  const hubV = lathe(
    b,
    [
      [0.02, -0.52],
      [0.24, -0.18],
      [0.24, 0.25],
      [0.14, 0.42],
      [0.02, 0.42],
    ],
    8,
  );
  b.place({ rx: Math.PI / 2 }, hubV);

  // Three pitched bronze blades.
  for (let i = 0; i < 3; i++) {
    const angle = (i / 3) * Math.PI * 2;
    const blade = new MeshBuilder();
    const blV = box(blade, 0.48, 1.15, 0.07);
    blade.place({ x: 0, y: 0.68, z: 0, ry: 0.48 }, blV);
    blade.place({ rz: angle });
    b.append(blade);
  }
  paintSwatch(b, 0, 'bronze');
  return b.toMeshData();
}

/** Builds the balanced naval destroyer rudder blade (rotates about Y at pivot). */
function buildRudderMesh(): MeshData {
  const b = new MeshBuilder();
  const bladeV = box(b, 0.22, 1.95, 2.25);
  b.place({ x: 0, y: 0, z: -0.65 }, bladeV);
  paintSwatch(b, bladeV, 'hullRed');
  return b.toMeshData();
}

/** Builds a jagged petaled torpedo breach cavity scaled for a 10.1 m beam destroyer. */
function buildDestroyerBreachMesh(): MeshData {
  const b = new MeshBuilder();
  const petals = 10;
  const rx = 2.6;
  const ry = 1.65;
  const depth = 1.85;
  const outerRing: Vec3[] = [];
  const innerRing: Vec3[] = [];
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * Math.PI * 2;
    const jag = 0.8 + 0.35 * Math.sin(i * 2.7 + 0.9);
    const z = Math.cos(a) * rx * jag;
    const y = Math.sin(a) * ry * jag;
    outerRing.push(vec3(0.18, y, z));
    innerRing.push(vec3(-depth, y * 0.42, z * 0.42));
  }
  loft(b, [outerRing, innerRing], { closed: true, flip: true });
  cap(b, innerRing, vec3(1, 0, 0));
  return b.toMeshData();
}

/** Builds a curved blast scorch & soot halo patch facing outward along +X. */
function buildDestroyerScorchMesh(): MeshData {
  const b = new MeshBuilder();
  const halfZ = 5.4;
  const botY = -2.2;
  const topY = 4.2;
  const cols = 4;
  const rows = 4;
  const rings: Vec3[][] = [];
  for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    const y = botY + (topY - botY) * v;
    const ring: Vec3[] = [];
    for (let c = 0; c <= cols; c++) {
      const u = c / cols;
      const z = -halfZ + halfZ * 2 * u;
      // Slight inward curve toward edges so the patch hugs curved destroyer plating cleanly.
      const edgeDrop = -0.14 * Math.pow(u * 2 - 1, 2);
      ring.push(vec3(0.24 + edgeDrop, y, z));
    }
    rings.push(ring);
  }
  loft(b, rings, {
    closed: false,
    flip: false,
    uv: (row, col) => [col / cols, 1 - row / rows],
  });
  return b.toMeshData();
}

function finalizeLod(slots: BuilderSlots): DestroyerLodData {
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

function buildLod(lod: 0 | 1 | 2): DestroyerLodData {
  const slots = createSlots();
  buildDestroyerHull(slots, lod);
  buildBridgeAndSuperstructure(slots, lod);

  // Twin signature G-class raked elliptical funnels (fore larger/taller, aft slimmer/slightly lower).
  for (const f of DESTROYER_FUNNELS) {
    buildRakedFunnel(slots, f.z, f.baseY, f.topY, f.rx, f.rz, f.rakeRad, lod);
  }

  // Four 4.7-inch Mk IX single guns (A, B superfiring, X superfiring, Y): static pedestals here;
  // shields and barrels are separate trainable parts (`gunMounts`).
  for (const mount of G_CLASS_DESTROYER_ARTILLERY.mounts) {
    buildGunPedestal(slots, mount.localZ, mount.baseHeightM, lod);
  }

  // Twin quadruple 21-inch torpedo tube mounts.
  buildQuadTorpedoMount(slots, 2.2, destroyerDeckY(2.2), lod);
  buildQuadTorpedoMount(slots, -19.2, destroyerDeckY(-19.2), lod);

  // Tripod foremast, pole mainmast, yards & rigging.
  buildMastsAndRigging(slots, lod);

  // Boats, davits, breakwater, windlass, anchors, depth charges, guardrails.
  buildDeckFittings(slots, lod);

  return finalizeLod(slots);
}

let cachedModel: DestroyerModelData | null = null;

/** Builds (and caches) the deterministic procedural Royal Navy G-class destroyer model. */
export function buildDestroyerModel(): DestroyerModelData {
  if (cachedModel) return cachedModel;
  const propData = buildPropellerMesh();
  const rudderData = buildRudderMesh();
  cachedModel = {
    lods: [buildLod(0), buildLod(1), buildLod(2)],
    animatedParts: [
      { id: 'propellerStbd', pivot: [2.05, -2.85, -42.5], material: 'palette', data: propData },
      { id: 'propellerPort', pivot: [-2.05, -2.85, -42.5], material: 'palette', data: propData },
      { id: 'rudder', pivot: [0, -2.55, -46.5], material: 'palette', data: rudderData },
    ],
    gunMounts: G_CLASS_DESTROYER_ARTILLERY.mounts.map((m) =>
      buildGunMountPart(G_CLASS_DESTROYER_ARTILLERY, m),
    ),
    breachMesh: buildDestroyerBreachMesh(),
    scorchQuadMesh: buildDestroyerScorchMesh(),
  };
  return cachedModel;
}

/** Analytic destroyer cross-section for fracture faces. */
export const DESTROYER_SECTION_PROFILE: HullSectionProfile = Object.freeze({
  halfWidth: destroyerHalfWidth,
  deckY: destroyerDeckY,
  keelY: (z: number) => keelYAt(z),
});

/** Ragged tear amplitude along the hull, m. */
export const DESTROYER_FRACTURE_AMPLITUDE_M = 1.4;

export interface DestroyerHalfLod {
  readonly aft: DestroyerLodData;
  readonly fore: DestroyerLodData;
}

export interface DestroyerBreakupModel {
  readonly breakZ: number;
  readonly lods: readonly [DestroyerHalfLod, DestroyerHalfLod, DestroyerHalfLod];
  /** Fracture faces of the aft half (facing +Z) and the fore half (facing -Z). */
  readonly aftFace: FractureFace;
  readonly foreFace: FractureFace;
}

const breakupCache = new Map<string, DestroyerBreakupModel>();

export function splitDestroyerLod(
  lod: DestroyerLodData,
  breakZ: number,
  seed: number,
): DestroyerHalfLod {
  const aft: DestroyerModelMesh[] = [];
  const fore: DestroyerModelMesh[] = [];
  let aftTris = 0;
  let foreTris = 0;
  for (const sub of lod.meshes) {
    const split = splitMeshAtCut(sub.data, breakZ, DESTROYER_FRACTURE_AMPLITUDE_M, seed);
    if (split.aft) {
      aft.push({ material: sub.material, data: split.aft });
      aftTris += split.aft.indices.length / 3;
    }
    if (split.fore) {
      fore.push({ material: sub.material, data: split.fore });
      foreTris += split.fore.indices.length / 3;
    }
  }
  return { aft: { meshes: aft, triangles: aftTris }, fore: { meshes: fore, triangles: foreTris } };
}

/**
 * Splits the prepared LODs at a broken girder joint (cached per break position, so every
 * destroyer breaking at the same joint shares the geometry). One-time cost, off the frame loop.
 */
export function buildDestroyerBreakup(breakZ: number, seed: number): DestroyerBreakupModel {
  const key = `${breakZ.toFixed(2)}:${seed}`;
  const cached = breakupCache.get(key);
  if (cached) return cached;
  const model = buildDestroyerModel();
  const amp = DESTROYER_FRACTURE_AMPLITUDE_M;
  const result: DestroyerBreakupModel = {
    breakZ,
    lods: [
      splitDestroyerLod(model.lods[0], breakZ, seed),
      splitDestroyerLod(model.lods[1], breakZ, seed),
      splitDestroyerLod(model.lods[2], breakZ, seed),
    ],
    aftFace: buildFractureFace(DESTROYER_SECTION_PROFILE, breakZ, 1, amp, seed),
    foreFace: buildFractureFace(DESTROYER_SECTION_PROFILE, breakZ, -1, amp, seed),
  };
  breakupCache.set(key, result);
  return result;
}

const DESTROYER_INTERIOR_KINDS: Readonly<Record<string, InteriorKind>> = Object.freeze({
  stern: 'steering',
  aft: 'magazine',
  engineRoom: 'engineRoom',
  boilerRooms: 'boilerRoom',
  forward: 'accommodation',
  bow: 'stores',
});

/** Destroyer interior: one compartment per watertight section of the structural layout. */
export const DESTROYER_INTERIOR_SPEC: ShipInteriorSpec = Object.freeze({
  id: 'gClassDestroyer',
  profile: DESTROYER_SECTION_PROFILE,
  compartments: G_CLASS_DESTROYER_STRUCTURE.sections.map((s) => ({
    id: s.id,
    // The extreme ends are too fine to hold anything.
    zMinM: Math.max(s.zMinM, -48.2),
    zMaxM: Math.min(s.zMaxM, 46.8),
    kind: DESTROYER_INTERIOR_KINDS[s.id] ?? 'stores',
  })),
  tweenDeckFraction: 0.52,
  tankTopM: 0.7,
  seed: 31,
});
