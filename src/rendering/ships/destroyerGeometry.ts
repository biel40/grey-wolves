import { deckEquipment, ensign, signalYard } from './destroyerDeck.ts';
import { buildBattery } from './destroyerBattery.ts';
import { buildFunnel, buildQuadTorpedoMount } from './destroyerUptakes.ts';
import {
  scuttles,
  shelter,
  afterworks,
  bridgeDirector,
  doorway,
  intake,
  raft,
  vickers,
  wheelhouse,
} from './destroyerHouses.ts';
import {
  G_PENNANTS,
  block,
  ladder,
  plan,
  rod,
  sides,
  tier,
  createSlots,
  finalizeLod,
  paintSwatch,
  type BuilderSlots,
  type DestroyerDimensions,
  type DestroyerFunnelSpec,
  type DestroyerLodData,
  type DestroyerModelData,
  type DestroyerModelMesh,
} from './destroyerConstruction.ts';
import { hullOffsets, shell, bilgeKeel, propeller, rudder } from './destroyerHull.ts';

import {
  bezier,
  box,
  cap,
  cylinder,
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
import { pchip } from '../uboat/typeVIIC.ts';
import type { InteriorKind, ShipInteriorSpec } from './shipInteriors.ts';
import {
  G_CLASS_DESTROYER_ARTILLERY,
  G_CLASS_DESTROYER_DEPTH_CHARGES,
  G_CLASS_DESTROYER_STRUCTURE,
} from '../../simulation/vesselClasses.ts';

export {
  DESTROYER_MATERIAL_SLOTS,
  DESTROYER_SWATCHES,
  DESTROYER_PALETTE_COLS,
  DESTROYER_PALETTE_ROWS,
  destroyerFunnelMouth,
  type DestroyerAnimatedPart,
  type DestroyerMaterialSlot,
  type DestroyerDimensions,
  type DestroyerFunnelSpec,
  type DestroyerLodData,
  type DestroyerModelData,
  type DestroyerModelMesh,
  type DestroyerGunPart,
  type DestroyerSwatchName,
  type DestroyerSwatch,
} from './destroyerConstruction.ts';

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
  foreFunnelTopY: 13.32,
  aftFunnelTopY: 12.35,
  foremastTopY: 22.8,
  mainmastTopY: 19.2,
});

export const DESTROYER_FUNNELS: readonly DestroyerFunnelSpec[] = Object.freeze([
  {
    z: 8.6,
    baseY: 3.8,
    topY: DESTROYER_DIMENSIONS.foreFunnelTopY,
    rx: 1.22,
    rz: 1.96,
    rakeRad: 0.105,
  },
  {
    z: -3.8,
    baseY: 3.45,
    topY: DESTROYER_DIMENSIONS.aftFunnelTopY,
    rx: 1.07,
    rz: 1.54,
    rakeRad: 0.105,
  },
]);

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
  [46.95, 0.025],
  [49.25, 0.005],
]);

/** Deck-edge half-beam distribution (captures strong destroyer bow flare + rounded stern). */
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

export const destroyerHalfWidth = hullOffsets(
  DESTROYER_DIMENSIONS,
  destroyerDeckY,
  keelYAt,
  wlHalfBeamAt,
  deckHalfBeamAt,
  0.49,
);

function buildDestroyerHull(slots: BuilderSlots, lod: 0 | 1 | 2): void {
  const brk = DESTROYER_DIMENSIONS.forecastleBreakZ;
  const aftStations =
    lod === 0
      ? [
          -49.25,
          -49.08,
          -48.65,
          -48.0,
          -47.2,
          -44.0,
          -39.5,
          -34.0,
          -27.0,
          -19.0,
          -10.0,
          0.0,
          8.0,
          13.0,
          brk,
        ]
      : lod === 1
        ? [-49.25, -48.45, -46.5, -44.5, -36.0, -24.0, -10.0, 4.0, brk]
        : [-49.25, -46.5, -36.0, -14.0, 6.0, brk];

  const foreStations =
    lod === 0
      ? [brk, 19.0, 24.5, 30.0, 35.0, 39.5, 42, 43.2, 44.5, 46.0, 46.8, 47.8, 49.0, 49.25]
      : lod === 1
        ? [brk, 22.0, 31.0, 39.0, 44.8, 48.0, 49.25]
        : [brk, 28.0, 41.0, 47.5, 49.25];

  shell(
    slots,
    lod,
    DESTROYER_DIMENSIONS,
    DESTROYER_SECTION_PROFILE,
    aftStations,
    foreStations,
    G_PENNANTS.length,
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
      bilgeKeel(pal, DESTROYER_SECTION_PROFILE, side, 34, -2.65);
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

/** Griffin: compact split-level bridge with a shallow V-front, a separate B shelter
 * and low machine-gun platforms abaft the break. */
function buildBridgeAndSuperstructure(slots: BuilderSlots, lod: 0 | 1 | 2): void {
  const { superstructure: sup, deck, palette: p } = slots;
  tier(sup, plan(2.28, 23.2, 29.3, 1.26, 0.42), 4.37, 6.43);
  tier(deck, plan(2.58, 23.12, 29.69, 1.29, 0.5), 6.42, 6.57);
  tier(sup, plan(2.75, 16, 24.12, 0.85, 1.14), 4.3, 6.96);
  tier(deck, plan(2.93, 15.92, 24.31, 0.91, 1.12), 6.95, 7.1);
  wheelhouse(
    slots,
    lod,
    plan(2.27, 17.4, 24.28, 1.14, 0.65),
    plan(3.84, 18.55, 24.56, 1.92, 0.98),
    7.04,
    8.97,
  );
  if (!lod) {
    shelter(slots, 2.28, 2.47, 6.57, 24.55, 28.17);
    scuttles(p, 2.28, 5.91, [24.94, 26.06, 27.87]);
    scuttles(p, 2.75, 6.31, [17.43, 19.51, 20.7]);
  }
  bridgeDirector(slots, 20.32, 9.12, false, lod);
  tier(sup, plan(1.9, 5.75, 13.3, 0.5), 2.49, 3.98);
  tier(sup, plan(1.71, -6.7, -1.06, 0.48), 2.44, 3.68);
  afterworks(slots, lod, -12.6, -32.23, -24.25, 2.3, 4.98);
  tier(deck, plan(2.46, 12, 16.9, 0.55), 5.18, 5.32);
  for (const sign of sides) {
    if (lod !== 2) {
      block(p, 'admiraltyGrey', sign * 2.85, 5.22, 12.95, 1.83, 0.19, 1.58);
      vickers(slots, sign * 3.39, 5.34, 12.94, lod);
      rod(
        p,
        'admiraltyDark',
        0.106,
        vec3(sign * 1.78, 3.37, 12.63),
        vec3(sign * 3.46, 5.16, 12.95),
      );
      rod(p, 'mastGrey', 0.12, vec3(sign * 1.85, 2.65, 14.35), vec3(sign * 1.85, 5.24, 14.35));
    }
    if (!lod) {
      doorway(p, sign * 2.75, 4.65, 18.45);
      ladder(p, sign * 2.92, 20, 4.55, 7.12);
      intake(p, sign * 2.77, 5.51, 22.17);
      raft(p, sign * 1.85, 3.72, -3.75);
      intake(p, sign * 1.96, 3.36, 8.8, 2.5);
      ladder(p, sign * 2.64, 26.99, 4.72, 6.57);
    }
  }
}

/** Builds the raked tripod foremast, pole mainmast, crow's nest, yards, and aerial rigging. */
function buildMastsAndRigging(slots: BuilderSlots, lod: 0 | 1 | 2): void {
  const pal = slots.palette;
  const sup = slots.superstructure;
  ensign(pal, 16.2, -28.4, lod);
  if (!lod) signalYard(pal, 18.6, 15.32, 3.7, 9.12, 19.75);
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
      [vec3(s * 1.85, 5.22, 14.35), vec3(s * 0.25, 16.0, 15.48)],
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
      [vec3(1.6, 18.6, 15.32), vec3(0.07, 18.7, -26.0), 0.75],
      [vec3(-1.6, 18.6, 15.32), vec3(-0.07, 18.7, -26.0), 0.75],
      // Center topmast aerial.
      [vec3(0, 22.3, 15.04), vec3(0, 18.9, -26.05), 0.9],
      // Forestay from foremast top down to bow stem.
      [vec3(0, 21.8, 15.1), vec3(0, 8.08, 48.73), 0.35],
      // Mainmast backstay down to aft deck.
      [vec3(0, 18.5, -26.0), vec3(0, 5.57, -49.05), 0.25],
    ];
    for (const [a, b, sag] of wires) {
      const mid = vec3((a.x + b.x) * 0.5, (a.y + b.y) * 0.5 - sag, (a.z + b.z) * 0.5);
      const wV = tube(pal, bezier(a, mid, b, 6), 0.021, 4, false);
      paintSwatch(pal, wV, 'wireRope');
    }
  }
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

function buildLod(lod: 0 | 1 | 2): DestroyerLodData {
  const slots = createSlots();
  buildDestroyerHull(slots, lod);
  buildBridgeAndSuperstructure(slots, lod);

  // Twin signature G-class raked elliptical funnels (fore larger/taller, aft slimmer/slightly lower).
  for (const f of DESTROYER_FUNNELS) {
    buildFunnel(slots, f, false, lod);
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
  deckEquipment(
    slots,
    lod,
    DESTROYER_DIMENSIONS,
    DESTROYER_SECTION_PROFILE,
    G_CLASS_DESTROYER_DEPTH_CHARGES,
    7.25,
    43.2,
    40.5,
  );

  return finalizeLod(slots);
}

let cachedModel: DestroyerModelData | null = null;

/** Builds (and caches) the deterministic procedural Royal Navy G-class destroyer model. */
export function buildDestroyerModel(): DestroyerModelData {
  if (cachedModel) return cachedModel;
  const propData = propeller(1.26);
  const rudderData = rudder(1.95, 2.25);
  cachedModel = {
    lods: [buildLod(0), buildLod(1), buildLod(2)],
    animatedParts: [
      { id: 'propellerStbd', pivot: [2.05, -2.85, -42.5], material: 'palette', data: propData },
      { id: 'propellerPort', pivot: [-2.05, -2.85, -42.5], material: 'palette', data: propData },
      { id: 'rudder', pivot: [0, -2.55, -46.5], material: 'palette', data: rudderData },
    ],
    gunMounts: buildBattery(G_CLASS_DESTROYER_ARTILLERY),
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
