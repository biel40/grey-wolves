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

export type MerchantMaterialSlot = 'hull' | 'superstructure' | 'palette';
export const MERCHANT_MATERIAL_SLOTS: readonly MerchantMaterialSlot[] = [
  'hull',
  'superstructure',
  'palette',
];

export interface MerchantModelMesh {
  readonly material: MerchantMaterialSlot;
  readonly data: MeshData;
}

export interface MerchantModelData {
  readonly meshes: readonly MerchantModelMesh[];
  readonly triangles: number;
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
}

export const MERCHANT_SWATCHES = Object.freeze({
  hullGrey: { cell: 0, color: [72, 79, 84], roughness: 0.68, metallic: 0.15 },
  hullRed: { cell: 1, color: [112, 42, 34], roughness: 0.72, metallic: 0.08 },
  darkSteel: { cell: 2, color: [40, 44, 48], roughness: 0.62, metallic: 0.45 },
  funnelBlack: { cell: 3, color: [28, 30, 32], roughness: 0.78, metallic: 0.1 },
  funnelBand: { cell: 4, color: [128, 86, 44], roughness: 0.68, metallic: 0.05 },
  deckPlank: { cell: 5, color: [98, 90, 76], roughness: 0.85, metallic: 0 },
  tarpKhaki: { cell: 6, color: [116, 108, 86], roughness: 0.88, metallic: 0 },
  mastBuff: { cell: 7, color: [134, 122, 98], roughness: 0.72, metallic: 0.1 },
  canvasWhite: { cell: 8, color: [194, 191, 180], roughness: 0.82, metallic: 0 },
  glass: { cell: 9, color: [18, 26, 32], roughness: 0.08, metallic: 0.25 },
  bronze: { cell: 10, color: [152, 114, 68], roughness: 0.36, metallic: 0.95 },
  rust: { cell: 11, color: [104, 58, 36], roughness: 0.82, metallic: 0.2 },
  wireRope: { cell: 12, color: [62, 66, 70], roughness: 0.55, metallic: 0.75 },
  gunSteel: { cell: 13, color: [54, 58, 62], roughness: 0.48, metallic: 0.8 },
  brass: { cell: 14, color: [194, 160, 78], roughness: 0.28, metallic: 0.92 },
  railGrey: { cell: 15, color: [132, 138, 142], roughness: 0.65, metallic: 0.2 },
  ventRed: { cell: 16, color: [118, 44, 36], roughness: 0.68, metallic: 0.05 },
  scorchDark: { cell: 17, color: [20, 19, 18], roughness: 0.95, metallic: 0.05 },
} satisfies Record<string, MerchantSwatch>);

export type MerchantSwatchName = keyof typeof MERCHANT_SWATCHES;

function swatchUv(name: MerchantSwatchName): [number, number] {
  const cell = MERCHANT_SWATCHES[name].cell;
  const cx = cell % MERCHANT_PALETTE_COLS;
  const cy = Math.floor(cell / MERCHANT_PALETTE_COLS);
  return [(cx + 0.5) / MERCHANT_PALETTE_COLS, (cy + 0.5) / MERCHANT_PALETTE_ROWS];
}

function paintSwatch(b: MeshBuilder, first: number, name: MerchantSwatchName): void {
  const [su, sv] = swatchUv(name);
  b.mapUvs(
    (px, py, pz) => [
      su + Math.sin(px * 4.3 + pz * 2.1) * 0.015,
      sv + Math.cos(py * 5.1 + pz * 1.7) * 0.015,
    ],
    first,
  );
}

function superBoxUv(b: MeshBuilder, first: number, spanM = 8): void {
  b.mapUvs((px, py, pz, nx, ny, nz) => {
    const ax = Math.abs(nx);
    const ay = Math.abs(ny);
    const az = Math.abs(nz);
    if (ax >= ay && ax >= az) return [(pz / spanM) % 1, (py / spanM) % 1];
    if (ay >= az) return [(px / spanM) % 1, (pz / spanM) % 1];
    return [(px / spanM) % 1, (py / spanM) % 1];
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

// Station endpoints are chosen so stem/stern rake brings the finished LOA to 118.0 m (-59..+59).
const STERN_Z = -57.6;
const BOW_Z = 56.2;
const KEEL_Y = -MERCHANT_DIMENSIONS.draughtM;
const HALF_BEAM = MERCHANT_DIMENSIONS.beamM * 0.5;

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

/** Sheer height of the weather deck (raised forecastle forward, raised poop aft). */
const DECK_SHEER_TABLE: Table = [
  [-57.6, 5.6],
  [-46.0, 5.15],
  [-44.0, 4.72],
  [-25.0, 4.6],
  [24.0, 4.6],
  [40.0, 4.82],
  [41.8, 5.85],
  [50.5, 6.25],
  [56.2, 6.6],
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
  // Full flat-bottomed cargo hull section amidships, finer V-section at ends.
  const midFactor = smoothstep(STERN_Z, -32, zc) * (1 - smoothstep(32, BOW_Z, zc));
  const bilgePow = 0.26 + (1 - midFactor) * 0.42;
  const section = Math.pow(Math.min(1, heightFrac * 2.1), bilgePow);
  const flare = 1 + (flareAt(zc) - 1) * smoothstep(0.35, 1, heightFrac);
  // Subtle tumblehome at the midships upper hull.
  const tumble = 1 - 0.02 * midFactor * smoothstep(0.65, 1, heightFrac);
  return Math.max(0.04, wMax * section * flare * tumble);
}

/** Hull UV mapping: u along length [0..1], v from keel (-7.2) to upper bulwark (+8.5). */
function hullUv(z: number, y: number): [number, number] {
  const u = Math.min(1, Math.max(0, (z - STERN_Z) / (BOW_Z - STERN_Z)));
  const v = Math.min(1, Math.max(0, (y - KEEL_Y) / (8.2 - KEEL_Y)));
  return [u, v];
}

// ---------------------------------------------------------------------------
// Builders for hull, superstructure, holds, funnel, masts, cranes & fittings.
// ---------------------------------------------------------------------------

function buildMerchantHull(hull: MeshBuilder, palette: MeshBuilder): void {
  const stations: number[] = [];
  for (let i = 0; i <= 42; i++) {
    const t = i / 42;
    // Slightly denser sampling toward bow and stern curves.
    const u = t < 0.5 ? 0.5 * Math.pow(t * 2, 0.88) : 1 - 0.5 * Math.pow((1 - t) * 2, 0.88);
    stations.push(STERN_Z + u * (BOW_Z - STERN_Z));
  }
  // Pin key architectural breaks (poop step, forecastle step).
  for (const extra of [-46.5, -44.5, 40.5, 42.2]) stations.push(extra);
  stations.sort((a, b) => a - b);
  const zs = stations.filter((z, i) => i === 0 || z - stations[i - 1]! > 0.25);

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
    for (const z of zs) {
      const yK = keelYAt(z);
      const yD = deckYAt(z);
      // Raised steel bulwark rail (1.05 m) along well decks, forecastle and poop.
      const bulwarkH = z > -14 && z < 14 ? 0.2 : 1.05;
      const yTop = yD + bulwarkH;
      const ring: Vec3[] = [];
      const ringUv: Array<[number, number]> = [];
      for (let s = 0; s <= sectionSteps; s++) {
        const f = s / sectionSteps;
        const y = yK + (yD - yK) * f;
        const x = s === 0 ? 0 : sign * merchantHalfWidth(z, y);
        ring.push(vec3(x, y, z + hullRakeZ(z, y)));
        ringUv.push(hullUv(z, y));
      }
      // Bulwark outer rise + thin top edge lip.
      const wDeck = merchantHalfWidth(z, yD);
      ring.push(vec3(sign * wDeck, yTop, z + hullRakeZ(z, yTop)));
      ringUv.push(hullUv(z, yTop));
      ring.push(vec3(sign * Math.max(0, wDeck - 0.22), yTop, z + hullRakeZ(z, yTop)));
      ringUv.push(hullUv(z, yTop));
      ring.push(vec3(sign * Math.max(0, wDeck - 0.22), yD, z + hullRakeZ(z, yD)));
      ringUv.push(hullUv(z, yD));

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
    const first = loft(hull, rings, {
      flip: side === 'port',
      uv: (r, c) => uvs[r]![c]!,
    });
    // Subtle underside occlusion near keel.
    hull.shade((_x, y) => (y < -4.5 ? 0.78 : 1), first);
  }

  // Close stem and stern strips cleanly.
  loft(hull, [endRings.portFore, endRings.stbdFore], {
    flip: true,
    uv: (_r, _c, p) => hullUv(p.z, p.y),
  });
  loft(hull, [endRings.stbdAft, endRings.portAft], {
    flip: true,
    uv: (_r, _c, p) => hullUv(p.z, p.y),
  });

  // Main weather deck & raised forecastle / poop deck plates.
  const deckRings: Vec3[][] = [];
  for (const z of zs) {
    const yD = deckYAt(z);
    const w = Math.max(0.05, merchantHalfWidth(z, yD) - 0.18);
    const zz = z + hullRakeZ(z, yD);
    deckRings.push([vec3(-w, yD, zz), vec3(w, yD, zz)]);
  }
  const deckFirst = loft(palette, deckRings, { flip: true });
  paintSwatch(palette, deckFirst, 'deckPlank');

  // Bilge keels along midships underwater hull.
  for (const side of [1, -1]) {
    const first = box(hull, 0.45, 0.12, 46.0);
    hull.place({ x: side * (HALF_BEAM - 0.6), y: -6.15, z: -1, rz: side * -0.55 }, first);
    hull.mapUvs((_x, y, z) => hullUv(z, y), first);
  }

  // Balanced plate rudder & stern post skeg.
  const rudderFirst = box(hull, 0.34, 4.4, 2.5, 0.08, 1);
  hull.place({ x: 0, y: -4.4, z: -55.8 }, rudderFirst);
  hull.mapUvs((_x, y, z) => hullUv(z, y), rudderFirst);

  // Submerged 4-bladed bronze propeller in the stern aperture.
  const propZ = -53.4;
  const propY = -4.6;
  const hubFirst = cylinder(palette, 0.36, -0.55, 0.55, 10);
  palette.place({ rx: Math.PI / 2, y: propY, z: propZ }, hubFirst);
  paintSwatch(palette, hubFirst, 'bronze');
  for (let bIdx = 0; bIdx < 4; bIdx++) {
    const angle = (bIdx / 4) * Math.PI * 2;
    const blade = box(palette, 0.52, 1.45, 0.1, 0.04, 1);
    palette.place({ ry: 0.42, y: 0.85 }, blade);
    palette.place({ rz: angle, y: propY, z: propZ }, blade);
    paintSwatch(palette, blade, 'bronze');
  }

  // Twin stockless bower anchors recessed in the forecastle bow hawsepipes.
  for (const side of [1, -1] as const) {
    const az = 49.5;
    const ay = 4.65;
    const ax = side * (merchantHalfWidth(az, ay) + 0.06);
    const flukes = box(palette, 0.28, 0.95, 1.05, 0.04, 1);
    palette.place({ x: ax, y: ay, z: az + hullRakeZ(az, ay), ry: side * -0.28 }, flukes);
    paintSwatch(palette, flukes, 'darkSteel');
  }
}

function buildCargoHolds(superMesh: MeshBuilder, palette: MeshBuilder): void {
  // Four classic wartime cargo hatches: 2 forward well deck, 2 aft well deck.
  const holds: ReadonlyArray<{ z: number; length: number; width: number }> = [
    { z: 33.0, length: 8.6, width: 7.4 },
    { z: 20.8, length: 9.8, width: 8.2 },
    { z: -19.8, length: 9.8, width: 8.2 },
    { z: -33.2, length: 8.8, width: 7.6 },
  ];

  for (const hold of holds) {
    const baseY = deckYAt(hold.z);
    const coamingH = 1.15;
    // Heavy steel hatch coaming wall.
    const coam = box(superMesh, hold.width, coamingH, hold.length, 0.06, 1);
    superMesh.place({ y: baseY + coamingH * 0.5, z: hold.z }, coam);
    superBoxUv(superMesh, coam, 6);

    // Slightly crowned khaki/weathered canvas hatch tarpaulin cover.
    const tarp = box(palette, hold.width - 0.18, 0.24, hold.length - 0.18, 0.08, 1);
    palette.place({ y: baseY + coamingH + 0.09, z: hold.z }, tarp);
    paintSwatch(palette, tarp, 'tarpKhaki');

    // Transverse timber/steel securing hatch battens across the tarpaulin.
    const battenCount = 5;
    for (let i = 0; i < battenCount; i++) {
      const bz = hold.z - hold.length * 0.36 + (i / (battenCount - 1)) * hold.length * 0.72;
      const batten = box(palette, hold.width - 0.1, 0.07, 0.14);
      palette.place({ y: baseY + coamingH + 0.22, z: bz }, batten);
      paintSwatch(palette, batten, 'darkSteel');
    }
  }
}

function buildSuperstructureAndBridge(superMesh: MeshBuilder, palette: MeshBuilder): void {
  const deckY = MERCHANT_DIMENSIONS.midshipsFreeboardM;

  // Tier 1: Midships island house (saloon, crew quarters & galley, z = -12.5 .. +13.5).
  const t1H = 2.9;
  const t1W = 14.0;
  const t1L = 25.5;
  const t1Z = 0.5;
  const t1First = box(superMesh, t1W, t1H, t1L, 0.08, 1);
  superMesh.place({ y: deckY + t1H * 0.5, z: t1Z }, t1First);
  superBoxUv(superMesh, t1First, 8);

  // Overhanging upper promenade deck slab (boat deck floor, extends slightly wider).
  const boatDeckY = deckY + t1H;
  const boatSlab = box(superMesh, 15.6, 0.24, 26.8);
  superMesh.place({ y: boatDeckY + 0.12, z: t1Z }, boatSlab);
  superBoxUv(superMesh, boatSlab, 10);

  // Tier 2: Officers' deckhouse (forward block) + Engine fidley casing (aft block).
  const t2H = 2.75;
  const officersFirst = box(superMesh, 10.6, t2H, 10.2, 0.08, 1);
  superMesh.place({ y: boatDeckY + 0.24 + t2H * 0.5, z: 7.4 }, officersFirst);
  superBoxUv(superMesh, officersFirst, 7);

  const fidleyFirst = box(superMesh, 7.6, 2.85, 11.4, 0.08, 1);
  superMesh.place({ y: boatDeckY + 0.24 + 1.425, z: -5.4 }, fidleyFirst);
  superBoxUv(superMesh, fidleyFirst, 7);

  // Engine room skylights atop the fidley casing.
  for (const sz of [-10.0, -8.4]) {
    const sky = box(palette, 3.6, 0.55, 1.1, 0.04, 1);
    palette.place({ y: boatDeckY + 3.25, z: sz }, sky);
    paintSwatch(palette, sky, 'darkSteel');
  }

  // Tier 3: Captain's Bridge & Wheelhouse + Full-Beam Overhanging Bridge Wings.
  const bridgeFloorY = boatDeckY + 0.24 + t2H;
  const bridgeWingDeck = box(superMesh, 16.4, 0.22, 4.6);
  superMesh.place({ y: bridgeFloorY + 0.11, z: 9.8 }, bridgeWingDeck);
  superBoxUv(superMesh, bridgeWingDeck, 8);

  // Bridge wing front & side dodger bulwarks (wind screen).
  const frontDodger = box(superMesh, 16.4, 1.15, 0.18);
  superMesh.place({ y: bridgeFloorY + 0.72, z: 12.02 }, frontDodger);
  superBoxUv(superMesh, frontDodger, 6);
  for (const side of [1, -1]) {
    const sideDodger = box(superMesh, 0.18, 1.15, 4.6);
    superMesh.place({ x: side * 8.12, y: bridgeFloorY + 0.72, z: 9.8 }, sideDodger);
    superBoxUv(superMesh, sideDodger, 6);
    // Diagonal wing support brackets under each bridge wing.
    const brace = beam(
      superMesh,
      vec3(side * 5.2, bridgeFloorY - 1.5, 9.8),
      vec3(side * 7.8, bridgeFloorY, 9.8),
      0.18,
      0.22,
    );
    superBoxUv(superMesh, brace, 4);
  }

  // Enclosed wheelhouse + chartroom behind it.
  const whH = 2.45;
  const whFirst = box(superMesh, 7.6, whH, 4.4, 0.06, 1);
  superMesh.place({ y: bridgeFloorY + 0.22 + whH * 0.5, z: 9.2 }, whFirst);
  superBoxUv(superMesh, whFirst, 6);

  // Wheelhouse front and side dark glass windows.
  const winY = bridgeFloorY + 1.65;
  for (let i = -2; i <= 2; i++) {
    const win = box(palette, 0.95, 0.72, 0.08);
    palette.place({ x: i * 1.32, y: winY, z: 11.42 }, win);
    paintSwatch(palette, win, 'glass');
  }
  for (const side of [1, -1]) {
    for (const wz of [8.2, 10.2]) {
      const swin = box(palette, 0.08, 0.68, 0.92);
      palette.place({ x: side * 3.82, y: winY, z: wz }, swin);
      paintSwatch(palette, swin, 'glass');
    }
  }

  // Tier 4: Open Compass Platform ("Monkey Island") above wheelhouse.
  const monkeyY = bridgeFloorY + 0.22 + whH;
  const monkeyDeck = box(superMesh, 8.2, 0.16, 4.8);
  superMesh.place({ y: monkeyY + 0.08, z: 9.2 }, monkeyDeck);
  superBoxUv(superMesh, monkeyDeck, 6);
  const monkeyRailF = box(superMesh, 8.2, 0.95, 0.14);
  superMesh.place({ y: monkeyY + 0.55, z: 11.53 }, monkeyRailF);
  superBoxUv(superMesh, monkeyRailF, 5);
  for (const side of [1, -1]) {
    const mr = box(superMesh, 0.14, 0.95, 4.8);
    palette.place({ x: side * 4.03, y: monkeyY + 0.55, z: 9.2 }, mr);
    paintSwatch(palette, mr, 'railGrey');
  }

  // Magnetic compass binnacle (brass hood) + RDF direction-finder loop antenna.
  const binnacle = cylinder(palette, 0.22, monkeyY + 0.16, monkeyY + 1.25, 10);
  palette.place({ x: 0, z: 10.3 }, binnacle);
  paintSwatch(palette, binnacle, 'brass');

  const rdfPole = cylinder(palette, 0.06, monkeyY + 0.16, monkeyY + 1.9, 8);
  palette.place({ x: 0, z: 8.4 }, rdfPole);
  paintSwatch(palette, rdfPole, 'darkSteel');
  const rdfLoop: Vec3[] = [];
  for (let i = 0; i <= 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    rdfLoop.push(vec3(Math.cos(a) * 0.48, monkeyY + 2.35 + Math.sin(a) * 0.48, 8.4));
  }
  const rdfFirst = tube(palette, rdfLoop, 0.035, 6);
  paintSwatch(palette, rdfFirst, 'brass');

  // Side portholes along Tier 1 and Tier 2 accommodation walls.
  for (const side of [1, -1]) {
    for (let pz = -9.5; pz <= 11.5; pz += 3.0) {
      const port = cylinder(palette, 0.22, -0.04, 0.04, 10);
      palette.place(
        { rz: Math.PI / 2, x: side * (t1W * 0.5 + 0.02), y: deckY + 1.85, z: pz },
        port,
      );
      paintSwatch(palette, port, 'glass');
    }
    for (let pz = 3.5; pz <= 11.5; pz += 2.6) {
      const port = cylinder(palette, 0.22, -0.04, 0.04, 10);
      palette.place({ rz: Math.PI / 2, x: side * 5.32, y: boatDeckY + 1.85, z: pz }, port);
      paintSwatch(palette, port, 'glass');
    }
  }

  // Four clinker-style ship's lifeboats in radial davits on the boat deck (2 per side).
  for (const side of [1, -1] as const) {
    for (const lz of [-0.6, -7.8]) {
      buildLifeboat(palette, side * 6.55, boatDeckY + 1.1, lz, side);
    }
  }

  // Six iconic curved gooseneck engine-room cowl ventilators around the fidley casing.
  const vents: ReadonlyArray<[number, number, number]> = [
    [4.4, -2.5, 0.4],
    [-4.4, -2.5, -0.4],
    [4.4, -6.0, 0.15],
    [-4.4, -6.0, -0.15],
    [3.8, -9.8, 2.8],
    [-3.8, -9.8, -2.8],
  ];
  for (const [vx, vz, yaw] of vents) {
    const vBase = boatDeckY + 0.24;
    const pipe = cylinder(palette, 0.34, vBase, vBase + 3.2, 10);
    palette.place({ x: vx, z: vz }, pipe);
    paintSwatch(palette, pipe, 'mastBuff');
    // Flared intake cowl bell.
    const cowl = lathe(
      palette,
      [
        [0.34, 0],
        [0.44, 0.28],
        [0.64, 0.62],
        [0.56, 0.66],
        [0.24, 0.22],
        [0, 0.18],
      ],
      10,
    );
    palette.place({ rx: Math.PI / 2, ry: yaw, x: vx, y: vBase + 3.25, z: vz }, cowl);
    paintSwatch(palette, cowl, 'ventRed');
  }

  // Tall oval raked steamer funnel (z = -5.2, rising to y = 19.6 m, raked 6 deg aft).
  buildFunnel(palette, -5.2, boatDeckY + 2.8);
}

function buildLifeboat(b: MeshBuilder, x: number, y: number, z: number, side: 1 | -1): void {
  const halfLen = 2.75;
  const rings: Vec3[][] = [];
  const stations = 8;
  const ptsAround = 8;
  for (let i = 0; i <= stations; i++) {
    const t = i / stations;
    const lz = -halfLen + t * halfLen * 2;
    const fullness = Math.sin(t * Math.PI);
    const w = Math.max(0.06, 0.85 * Math.pow(fullness, 0.65));
    const h = Math.max(0.08, 0.58 * Math.pow(fullness, 0.55));
    const ring: Vec3[] = [];
    for (let j = 0; j < ptsAround; j++) {
      const a = (j / ptsAround) * Math.PI * 2;
      ring.push(vec3(x + Math.sin(a) * w, y + Math.cos(a) * h, z + lz));
    }
    rings.push(ring);
  }
  const boatFirst = loft(b, rings, { closed: true, orientOutward: true });
  paintSwatch(b, boatFirst, 'canvasWhite');

  // Curved radial davit arms at both ends of the lifeboat.
  for (const dz of [-halfLen + 0.3, halfLen - 0.3]) {
    const davit = tube(
      b,
      [
        vec3(x - side * 0.45, y - 0.85, z + dz),
        vec3(x - side * 0.4, y + 0.55, z + dz),
        vec3(x + side * 0.15, y + 1.05, z + dz),
      ],
      0.07,
      6,
      true,
    );
    paintSwatch(b, davit, 'railGrey');
  }
}

function buildFunnel(palette: MeshBuilder, zBase: number, yBase: number): void {
  const height = MERCHANT_DIMENSIONS.funnelTopY - yBase;
  const rx = 1.65; // athwartships half-width
  const rz = 2.35; // fore-aft oval half-length
  const rakePerM = -0.105; // ~6 deg aft rake
  const segs = 20;

  const makeRing = (yOff: number, scale = 1): Vec3[] => {
    const pts: Vec3[] = [];
    const cz = zBase + yOff * rakePerM;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(vec3(Math.sin(a) * rx * scale, yBase + yOff, cz + Math.cos(a) * rz * scale));
    }
    return pts;
  };

  // Lower grey-painted wartime funnel body (bottom 72%).
  const splitY = height * 0.72;
  const bandTopY = height * 0.82;
  const lowerFirst = loft(palette, [makeRing(0), makeRing(splitY)], {
    closed: true,
    orientOutward: true,
  });
  paintSwatch(palette, lowerFirst, 'hullGrey');

  // Subtle muted maritime ochre/buff company recognition band.
  const bandFirst = loft(palette, [makeRing(splitY), makeRing(bandTopY)], {
    closed: true,
    orientOutward: true,
  });
  paintSwatch(palette, bandFirst, 'funnelBand');

  // Soot-blackened funnel crown & recessed dark exhaust lip.
  const topRing = makeRing(height);
  const crownFirst = loft(palette, [makeRing(bandTopY), topRing], {
    closed: true,
    orientOutward: true,
  });
  paintSwatch(palette, crownFirst, 'funnelBlack');
  const capFirst = cap(palette, topRing, vec3(0, 1, 0));
  paintSwatch(palette, capFirst, 'scorchDark');

  // Forward steam whistle pipe running up the front face of the funnel.
  const pipeFirst = tube(
    palette,
    [
      vec3(0, yBase + 0.4, zBase + rz + 0.16),
      vec3(0, yBase + height * 0.86, zBase + height * 0.86 * rakePerM + rz + 0.16),
    ],
    0.1,
    6,
    true,
  );
  paintSwatch(palette, pipeFirst, 'brass');

  // Funnel guy wires anchored to the boat deck.
  for (const side of [1, -1]) {
    for (const dz of [-4.2, 4.0]) {
      const stay = tube(
        palette,
        [
          vec3(side * (rx * 0.92), yBase + height * 0.76, zBase + height * 0.76 * rakePerM),
          vec3(side * 6.8, yBase - 2.4, zBase + dz),
        ],
        0.025,
        4,
      );
      paintSwatch(palette, stay, 'wireRope');
    }
  }
}

function buildMastsCranesAndDeckFittings(superMesh: MeshBuilder, palette: MeshBuilder): void {
  // Foremast (between Holds 1 & 2) and Mainmast (between Holds 3 & 4) with derrick booms.
  const masts: ReadonlyArray<{
    z: number;
    topY: number;
    hasCrowsNest: boolean;
    boomDirs: readonly number[];
  }> = [
    { z: 27.2, topY: MERCHANT_DIMENSIONS.mastTopY, hasCrowsNest: true, boomDirs: [1, -1] },
    { z: -26.8, topY: 26.2, hasCrowsNest: false, boomDirs: [1, -1] },
  ];

  for (const m of masts) {
    const deckY = deckYAt(m.z);
    // Raised steel mast house + winch platform.
    const house = box(superMesh, 4.6, 2.1, 3.6, 0.06, 1);
    superMesh.place({ y: deckY + 1.05, z: m.z }, house);
    superBoxUv(superMesh, house, 5);

    // Tapered steel mast pole.
    const mastH = m.topY - (deckY + 2.1);
    const mast = lathe(
      palette,
      [
        [0.44, 0],
        [0.34, mastH * 0.55],
        [0.2, mastH * 0.92],
        [0.12, mastH],
        [0, mastH + 0.05],
      ],
      10,
    );
    palette.place({ y: deckY + 2.1, z: m.z }, mast);
    paintSwatch(palette, mast, 'mastBuff');

    // Crosstree spreader table at mid-mast height.
    const crossY = deckY + 2.1 + mastH * 0.56;
    const cross = box(palette, 4.4, 0.24, 1.3, 0.04, 1);
    palette.place({ y: crossY, z: m.z }, cross);
    paintSwatch(palette, cross, 'mastBuff');

    // Foremast crow's nest lookout bucket.
    if (m.hasCrowsNest) {
      const nest = cylinder(palette, 0.72, 0, 1.15, 12);
      palette.place({ y: crossY + 0.2, z: m.z + 0.55 }, nest);
      paintSwatch(palette, nest, 'mastBuff');
    }

    // Four angled steel cargo derrick booms (2 fore, 2 aft) + topping-lift cables.
    for (const dir of m.boomDirs) {
      for (const side of [1, -1]) {
        const heel = vec3(side * 1.15, deckY + 2.4, m.z + dir * 1.1);
        const tip = vec3(side * 2.25, deckY + 9.2, m.z + dir * 10.6);
        const boom = tube(palette, [heel, tip], (i) => (i === 0 ? 0.16 : 0.11), 7, true);
        paintSwatch(palette, boom, 'mastBuff');

        // Topping-lift wire from crosstree down to derrick head.
        const lift = tube(palette, [vec3(side * 1.4, crossY, m.z), tip], 0.024, 4);
        paintSwatch(palette, lift, 'wireRope');
      }
    }

    // Steam cargo winch drums at mast-house deck level.
    for (const side of [1, -1]) {
      const winch = cylinder(palette, 0.42, -0.6, 0.6, 8);
      palette.place({ rz: Math.PI / 2, x: side * 3.1, y: deckY + 0.6, z: m.z }, winch);
      paintSwatch(palette, winch, 'darkSteel');
    }

    // Standing shrouds from crosstree to hull bulwark.
    for (const side of [1, -1]) {
      for (const dz of [-1.4, 1.4]) {
        const shroud = tube(
          palette,
          [vec3(side * 0.45, crossY, m.z), vec3(side * (HALF_BEAM - 0.35), deckY + 0.9, m.z + dz)],
          0.025,
          4,
        );
        paintSwatch(palette, shroud, 'wireRope');
      }
    }
  }

  // Twin forward Samson / king posts ahead of the bridge front with paired midships booms.
  for (const side of [1, -1]) {
    const pz = 14.4;
    const py = deckYAt(pz);
    const post = cylinder(palette, 0.28, py, py + 9.4, 8);
    palette.place({ x: side * 5.2, z: pz }, post);
    paintSwatch(palette, post, 'mastBuff');
    const boom = tube(
      palette,
      [vec3(side * 5.2, py + 1.4, pz + 0.4), vec3(side * 3.2, py + 7.2, pz + 7.5)],
      0.11,
      6,
      true,
    );
    paintSwatch(palette, boom, 'mastBuff');
    const stay = tube(
      palette,
      [vec3(side * 5.2, py + 9.1, pz), vec3(side * 3.2, py + 7.2, pz + 7.5)],
      0.022,
      4,
    );
    paintSwatch(palette, stay, 'wireRope');
  }

  // Wireless aerial catenary wire between foremast and mainmast trucks + forestay & backstay.
  const foreTruck = vec3(0, MERCHANT_DIMENSIONS.mastTopY - 0.4, 27.2);
  const mainTruck = vec3(0, 26.2 - 0.4, -26.8);
  const aerialPts = bezier(foreTruck, vec3(0, 24.4, 0.2), mainTruck, 14);
  const aerialFirst = tube(palette, aerialPts, 0.025, 4);
  paintSwatch(palette, aerialFirst, 'wireRope');

  const forestay = tube(palette, [foreTruck, vec3(0, deckYAt(55.0) + 1.1, 55.0)], 0.026, 4);
  paintSwatch(palette, forestay, 'wireRope');
  const backstay = tube(palette, [mainTruck, vec3(0, deckYAt(-55.0) + 1.1, -55.0)], 0.026, 4);
  paintSwatch(palette, backstay, 'wireRope');

  // Forecastle anchor windlass + bollards.
  const fDeckY = deckYAt(49.5);
  const windlass = box(palette, 2.8, 1.1, 1.8, 0.08, 1);
  palette.place({ y: fDeckY + 0.55, z: 49.5 }, windlass);
  paintSwatch(palette, windlass, 'darkSteel');

  // Aft poop deck DEMS 4-inch defensive gun tub & gun (classic WWII armed merchantman!).
  const pZ = -52.2;
  const pY = deckYAt(pZ);
  const tub = cylinder(superMesh, 2.35, pY, pY + 1.2, 16);
  superMesh.place({ z: pZ }, tub);
  superBoxUv(superMesh, tub, 4);
  const gunPed = cylinder(palette, 0.36, pY + 1.2, pY + 2.15, 10);
  palette.place({ z: pZ }, gunPed);
  paintSwatch(palette, gunPed, 'gunSteel');
  const gunShield = box(palette, 1.35, 1.15, 0.16, 0.04, 1);
  palette.place({ y: pY + 2.35, z: pZ - 0.45 }, gunShield);
  paintSwatch(palette, gunShield, 'hullGrey');
  const gunBarrel = cylinder(palette, 0.095, 0, 3.6, 8);
  palette.place({ rx: -Math.PI / 2 - 0.18, y: pY + 2.35, z: pZ - 0.3 }, gunBarrel);
  paintSwatch(palette, gunBarrel, 'gunSteel');

  // Aft crew house on poop deck forward edge.
  const aftHouse = box(superMesh, 6.4, 2.2, 4.2, 0.08, 1);
  superMesh.place({ y: deckYAt(-47.5) + 1.1, z: -47.5 }, aftHouse);
  superBoxUv(superMesh, aftHouse, 6);
}

// ---------------------------------------------------------------------------
// Cached model assembly.
// ---------------------------------------------------------------------------

let cachedMerchantModel: MerchantModelData | null = null;

export function buildMerchantModel(): MerchantModelData {
  if (cachedMerchantModel) return cachedMerchantModel;

  const hull = new MeshBuilder();
  const superstructure = new MeshBuilder();
  const palette = new MeshBuilder();

  buildMerchantHull(hull, palette);
  buildCargoHolds(superstructure, palette);
  buildSuperstructureAndBridge(superstructure, palette);
  buildMastsCranesAndDeckFittings(superstructure, palette);

  const bySlot: Record<MerchantMaterialSlot, MeshBuilder> = {
    hull,
    superstructure,
    palette,
  };

  const meshes: MerchantModelMesh[] = [];
  for (const slot of MERCHANT_MATERIAL_SLOTS) {
    const builder = bySlot[slot];
    if (builder.triangleCount > 0) {
      meshes.push({ material: slot, data: builder.toMeshData() });
    }
  }
  const triangles = meshes.reduce((sum, m) => sum + m.data.indices.length / 3, 0);
  cachedMerchantModel = { meshes, triangles };
  return cachedMerchantModel;
}
