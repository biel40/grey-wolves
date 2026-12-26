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
  type DestroyerAnimatedPart,
  type Plan,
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
import { pchip } from '../uboat/typeVIIC.ts';
import {
  TRIBAL_CLASS_DESTROYER_ARTILLERY,
  TRIBAL_CLASS_DESTROYER_DEPTH_CHARGES,
  TRIBAL_CLASS_DESTROYER_STRUCTURE,
} from '../../simulation/vesselClasses.ts';
import type { DestroyerBreakupModel, DestroyerHalfLod } from './destroyerGeometry.ts';
import { buildFractureFace, splitMeshAtCut, type HullSectionProfile } from './hullFracture.ts';
import type { InteriorKind, ShipInteriorSpec } from './shipInteriors.ts';

/**
 * Procedural Royal Navy Tribal-class Fleet Destroyer (1941 configuration, HMS Cossack G03 archetype).
 * Pure TypeScript using the shared MeshBuilder kernel; testable without WebGL and cached.
 *
 * Model space: metres, +Z bow, +X starboard, +Y up, origin on design waterline at midships.
 * Historical dimensions: 114.9 m LOA (377 ft), 11.13 m beam (36 ft 6 in), 3.96 m deep draught (13 ft).
 *
 * Signature silhouette features distinguishing the Tribal-class at periscope range:
 * - Elongated flared clipper bow with raised forecastle running aft to the forward funnel casing.
 * - Two sharply differentiated raked elliptical funnels: a massive broad/tall No. 1 funnel with
 *   dark Admiralty identification bands, paired with a noticeably shorter, slimmer No. 2 funnel.
 * - Four twin turrets: boxy chamfered CP Mk XIX twin 4.7-inch mounts (A, B superfiring, Y) plus
 *   the 1940-41 refit twin 4-inch Mk XVI HA/LA dual-purpose turret at X position.
 * - Stepped/chamfered Admiralty bridge with DCT rangefinder + 1941 Type 285 radar, tripod foremast
 *   with Type 286M masthead radar, and 1941 cut-down aft mainmast.
 * - Midships quadruple 2-pdr pom-pom bandstand, quadruple 21-inch torpedo tubes, 36-inch searchlight
 *   tower, ship's boats in davits, continuous stanchioned deck guardrails and stern ASW suite.
 */

export const TRIBAL_DIMENSIONS: DestroyerDimensions = Object.freeze({
  lengthOverallM: 114.9,
  halfLengthM: 57.45,
  beamM: 11.13,
  halfBeamM: 5.565,
  draughtM: 3.96,
  forecastleBreakZ: 16.5,
  forecastleFreeboardM: 5.1,
  waistFreeboardM: 2.62,
  bridgeTopY: 13.55,
  foreFunnelTopY: 14.24,
  aftFunnelTopY: 11.6,
  foremastTopY: 23.8,
  mainmastTopY: 15.4,
});

/** Iconic Tribal-class funnels: massive broad No. 1 funnel, shorter/slimmer No. 2 funnel. */
export const TRIBAL_FUNNELS: readonly DestroyerFunnelSpec[] = Object.freeze([
  {
    z: 9.4,
    baseY: 4.3,
    topY: TRIBAL_DIMENSIONS.foreFunnelTopY,
    rx: 1.53,
    rz: 2.48,
    rakeRad: 0.095,
  },
  {
    z: -6.2,
    baseY: 3.75,
    topY: TRIBAL_DIMENSIONS.aftFunnelTopY,
    rx: 0.98,
    rz: 1.48,
    rakeRad: 0.095,
  },
]);

const wlHalfBeamAt = pchip([
  [-57.45, 2.15],
  [-53.0, 3.05],
  [-44.2, 4.18],
  [-30.0, 5.18],
  [-12.0, 5.54],
  [8.0, 5.565],
  [22.0, 5.18],
  [35.0, 4.12],
  [45.5, 2.52],
  [53.0, 0.92],
  [54.9, 0.025],
  [57.45, 0.005],
]);

const deckHalfBeamAt = pchip([
  [-57.45, 2.95],
  [-51.5, 3.75],
  [-41.0, 4.72],
  [-26.0, 5.38],
  [-8.0, 5.565],
  [10.0, 5.565],
  [24.0, 5.42],
  [36.5, 4.78],
  [47.5, 3.45],
  [54.2, 1.72],
  [57.45, 0.12],
]);

const keelYAt = pchip([
  [-57.45, -0.72],
  [-53.5, -1.8],
  [-47.0, -3.05],
  [-37.0, -3.72],
  [-20.0, -3.96],
  [0.0, -3.96],
  [26.0, -3.94],
  [42.5, -3.65],
  [50.2, -2.55],
  [54.0, -0.75],
  [57.45, 4.8],
]);

/** Upper-deck sheer (high flared Tribal forecastle forward of break, sleek low waist/quarterdeck aft). */
export function tribalDeckY(z: number): number {
  const brk = TRIBAL_DIMENSIONS.forecastleBreakZ;
  if (z >= brk) {
    // Pronounced North Atlantic clipper sheer: 4.65 m at break -> 6.15 m at stemhead.
    const t = Math.max(0, Math.min(1, (z - brk) / (TRIBAL_DIMENSIONS.halfLengthM - brk)));
    return 4.65 + 1.5 * Math.pow(t, 1.42);
  }
  const t = Math.max(0, Math.min(1, (brk - z) / (brk + TRIBAL_DIMENSIONS.halfLengthM)));
  return 2.82 - 0.36 * Math.sin(t * Math.PI * 0.62);
}

export const tribalHalfWidth = hullOffsets(
  TRIBAL_DIMENSIONS,
  tribalDeckY,
  keelYAt,
  wlHalfBeamAt,
  deckHalfBeamAt,
  0.83,
);

function buildTribalHull(slots: BuilderSlots, lod: 0 | 1 | 2): void {
  const brk = TRIBAL_DIMENSIONS.forecastleBreakZ;
  const aftStations =
    lod === 0
      ? [
          -57.45,
          -57.3,
          -56.85,
          -56.1,
          -54.8,
          -50.8,
          -45.5,
          -39.0,
          -31.5,
          -22.5,
          -12.0,
          0.0,
          9.5,
          14.5,
          brk,
        ]
      : lod === 1
        ? [-57.45, -56.6, -54.5, -51.0, -41.5, -28.0, -12.0, 4.5, brk]
        : [-57.45, -54.6, -42.0, -16.0, 6.0, brk];

  const foreStations =
    lod === 0
      ? [brk, 21.0, 27.0, 33.5, 39.5, 45.0, 49.8, 51, 52.4, 53.4, 54.7, 55.6, 57.0, 57.45]
      : lod === 1
        ? [brk, 25.0, 35.5, 45.0, 51.8, 55.8, 57.45]
        : [brk, 32.0, 47.0, 55.0, 57.45];

  shell(slots, lod, TRIBAL_DIMENSIONS, TRIBAL_SECTION_PROFILE, aftStations, foreStations);
  // Underwater deadwood skeg, long bilge keels, twin propeller shafts and A-brackets (LOD0 & LOD1).
  if (lod <= 1) {
    const pal = slots.palette;
    const skegV = box(pal, 0.38, 1.65, 9.2);
    pal.place({ x: 0, y: -2.55, z: -48.0 }, skegV);
    paintSwatch(pal, skegV, 'hullRed');

    for (const side of [-1, 1] as const) {
      bilgeKeel(pal, TRIBAL_SECTION_PROFILE, side, 40, -2.78);
      // Twin propeller shafts emerging cleanly from stern bossings to bronze screws at z = -49.8.
      const shaftV = tube(
        pal,
        [vec3(side * 1.6, -2.55, -36.8), vec3(side * 2.25, -2.95, -49.8)],
        0.17,
        lod === 0 ? 8 : 6,
        true,
      );
      paintSwatch(pal, shaftV, 'darkSteel');

      // A-bracket V-struts anchoring each shaft bossing to hull & skeg.
      const strutA = tube(
        pal,
        [vec3(side * 2.1, -1.85, -48.6), vec3(side * 2.25, -2.95, -49.0)],
        0.095,
        6,
        true,
      );
      paintSwatch(pal, strutA, 'hullRed');
      const strutB = tube(
        pal,
        [vec3(side * 0.24, -2.85, -48.8), vec3(side * 2.25, -2.95, -49.0)],
        0.095,
        6,
        true,
      );
      paintSwatch(pal, strutB, 'hullRed');
    }
  }
}

/** Static barbette & training ring under each twin turret (embedded solidly into deck). */
function buildTwinTurretBarbette(
  slots: BuilderSlots,
  z: number,
  baseY: number,
  radiusM: number,
  lod: 0 | 1 | 2,
): void {
  const sup = slots.superstructure;
  const pal = slots.palette;
  const segs = lod === 0 ? 14 : lod === 1 ? 10 : 6;
  const ringV = cylinder(sup, radiusM, baseY - 0.35, baseY + 0.14, segs, true);
  sup.place({ z }, ringV);
  const trackV = cylinder(pal, radiusM * 0.88, baseY + 0.12, baseY + 0.3, segs, true);
  pal.place({ z }, trackV);
  paintSwatch(pal, trackV, 'admiraltyDark');
}

/** Cossack: long continuous shelter deck, wide bridge wings carrying elevated
 * Vickers tubs, a radar director and an independent AA bandstand between uptakes. */
function buildTribalSuperstructure(slots: BuilderSlots, lod: 0 | 1 | 2): void {
  const { superstructure: sup, deck, palette: p } = slots;
  tier(
    sup,
    [
      [-2.2, 16.44],
      [2.2, 16.44],
      [3.14, 17.6],
      [3.14, 27.2],
      [2.43, 29.9],
      [2.43, 34.4],
      [1.27, 35.88],
      [-1.27, 35.88],
      [-2.43, 34.4],
      [-2.43, 29.9],
      [-3.14, 27.2],
      [-3.14, 17.6],
    ],
    4.57,
    7.02,
  );
  tier(deck, plan(3.31, 16.35, 36.16, 1.82, 0.82), 7, 7.16);
  const wing: Plan = [
    [-3.34, 19.7],
    [3.34, 19.7],
    [4.19, 21.5],
    [4.19, 26.68],
    [2.54, 27.85],
    [1.84, 29.33],
    [-1.84, 29.33],
    [-2.54, 27.85],
    [-4.19, 26.68],
    [-4.19, 21.5],
  ];
  wheelhouse(slots, lod, plan(2.72, 19.36, 29.04, 1.02, 0.66), wing, 7.14, 9.54);
  if (!lod) {
    shelter(slots, 2.43, 3.21, 7.16, 30.02, 34.24);
    shelter(slots, 3.14, 3.26, 7.16, 18.05, 19.86);
    scuttles(p, 2.43, 6.42, [30.56, 31.93, 33.74]);
    scuttles(p, 3.14, 6.28, [17.98, 20.54, 22.58]);
  }
  bridgeDirector(slots, 22.82, 9.69, true, lod);
  for (const sign of sides) {
    if (lod !== 2) {
      vickers(slots, sign * 3.8, 9.66, 20.02, lod);
      rod(p, 'mastGrey', 0.115, vec3(sign * 2.68, 7.19, 20.2), vec3(sign * 3.89, 9.54, 20.1));
    }
    if (!lod) {
      doorway(p, sign * 3.14, 4.88, 19.18);
      ladder(p, sign * 3.36, 21.32, 4.79, 7.18);
      doorway(p, sign * 2.72, 7.28, 20.85);
      intake(p, sign * 3.16, 5.97, 24.32, 2.34);
      intake(p, sign * 2.25, 3.66, 9.95, 3.45);
      raft(p, sign * 1.94, 3.72, -6.23);
      raft(p, sign * 3.31, 6.19, 26.49);
      ladder(p, sign * 3.35, 32.25, 5.17, 7.14);
    }
  }
  tier(sup, plan(2.2, 4.65, 16.5, 0.4, 0.85), 2.53, 4.41);
  tier(deck, plan(2.26, 4.59, 16.5, 0.4, 0.84), 4.4, 4.54);
  tier(sup, plan(1.9, -1.82, 4.72, 0.44), 2.56, 4.2);
  tier(sup, plan(1.79, -10.51, -1.78, 0.44, 0.67), 2.46, 3.93);
  const tub = cylinder(sup, 1.85, 4.15, 4.92, 10, true);
  sup.place({ z: 1.4 }, tub);
  buildQuadPomPom(slots, 1.4, 4.92, lod);
  afterworks(slots, lod, -22.2, -37.21, -26.91, 2.5, 5.25);
}

/** Builds the signature Royal Navy Quadruple 2-pdr (40 mm) "Pom-Pom" Mk VII AA mount. */
function buildQuadPomPom(slots: BuilderSlots, z: number, deckY: number, lod: 0 | 1 | 2): void {
  const pal = slots.palette;
  const sup = slots.superstructure;
  // Protective splinter screen rim around octagonal bandstand.
  const rim = cylinder(sup, 1.88, deckY, deckY + 0.65, lod === 0 ? 8 : 6, false);
  sup.place({ x: 0, z }, rim);
  const ped = cylinder(pal, 0.52, deckY, deckY + 0.72, 8, true);
  pal.place({ x: 0, z }, ped);
  paintSwatch(pal, ped, 'admiraltyDark');
  const frame = box(pal, 1.15, 0.72, 1.25);
  pal.place({ x: 0, y: deckY + 1.05, z }, frame);
  paintSwatch(pal, frame, 'darkSteel');

  if (lod <= 1) {
    // Four parallel 40 mm barrels angled slightly skyward (+22 deg).
    const offsets = [-0.36, -0.12, 0.12, 0.36];
    for (const ox of offsets) {
      const bV = cylinder(pal, 0.058, 0, 1.95, 6, true);
      pal.place({ x: ox, y: deckY + 1.22, z: z + 0.32, rx: Math.PI / 2 - 0.38 }, bV);
      paintSwatch(pal, bV, 'gunSteel');
    }
  }
}

function buildTribalMastsAndRigging(slots: BuilderSlots, lod: 0 | 1 | 2): void {
  const pal = slots.palette;
  const sup = slots.superstructure;
  ensign(pal, 14, -30.5, lod);
  if (!lod) signalYard(pal, 19.6, 16.22, 4.1, 9.69, 21.26);
  const mastSegs = lod === 0 ? 8 : 6;

  // Raked Tripod Foremast immediately abaft the bridge (z = +17.4 m -> +15.8 m, topY = 23.8 m).
  const fmBase = vec3(0, 7.2, 17.4);
  const fmMid = vec3(0, 17.0, 16.45);
  const fmTop = vec3(0, 23.8, 15.8);
  const fmV = tube(
    pal,
    [fmBase, fmMid, fmTop],
    (i) => (i === 0 ? 0.27 : i === 1 ? 0.17 : 0.08),
    mastSegs,
    true,
  );
  paintSwatch(pal, fmV, 'mastGrey');

  // Heavy splayed tripod rear legs anchored squarely onto the fore boiler casing roof (y = 4.45 m).
  for (const s of [-1, 1] as const) {
    const legV = tube(
      pal,
      [vec3(s * 1.95, 4.45, 14.9), vec3(s * 0.28, 16.6, 16.45)],
      (i) => (i === 0 ? 0.16 : 0.11),
      6,
      true,
    );
    paintSwatch(pal, legV, 'mastGrey');
  }

  // Crow's nest / spotting top + DF hut on foremast.
  const nestV = cylinder(sup, 0.98, 16.55, 17.45, lod === 0 ? 10 : 6, true);
  sup.place({ x: 0, z: 16.45 }, nestV);

  // Wide signal yardarm (span 8.2 m).
  const yardV = tube(
    pal,
    [vec3(-4.1, 19.6, 16.22), vec3(0, 19.6, 16.22), vec3(4.1, 19.6, 16.22)],
    (i) => (i === 1 ? 0.095 : 0.05),
    6,
    true,
  );
  paintSwatch(pal, yardV, 'mastGrey');

  // 1941 Type 286M fixed air/surface warning radar aerial frame near masthead.
  if (lod <= 1) {
    for (const h of [22.29, 23])
      rod(pal, 'gunSteel', 0.045, vec3(-1.22, h, 15.95), vec3(1.22, h, 15.95));
    for (let k = -2; k <= 2; k++) {
      rod(pal, 'admiraltyDark', 0.04, vec3(k * 0.58, 22.26, 15.95), vec3(k * 0.58, 23.04, 15.95));
      if (!lod)
        rod(pal, 'wireRope', 0.031, vec3(k * 0.58, 22.68, 15.37), vec3(k * 0.58, 22.68, 16.55));
    }
  }
  // 1941 Cut-Down Aft Tripod/Pole Mainmast (shortened to y = 15.4 m to clear X-turret 4-in HA/LA arcs).
  const mmBase = vec3(0, 5.1, -27.5);
  const mmTop = vec3(0, 15.4, -28.45);
  const mmV = tube(pal, [mmBase, mmTop], (i) => (i === 0 ? 0.17 : 0.075), mastSegs, true);
  paintSwatch(pal, mmV, 'mastGrey');

  if (lod <= 1) {
    // Short splayed aft mainmast tripod struts & gaff.
    for (const s of [-1, 1] as const) {
      const mLeg = tube(
        pal,
        [vec3(s * 1.45, 5.1, -28.8), vec3(s * 0.18, 11.4, -28.05)],
        0.09,
        5,
        true,
      );
      paintSwatch(pal, mLeg, 'mastGrey');
    }
    const gaffV = tube(pal, [vec3(0, 12.6, -28.18), vec3(0, 14.0, -30.5)], 0.055, 5, true);
    paintSwatch(pal, gaffV, 'mastGrey');
  }

  // Aerial wires & stays (LOD0 only).
  if (lod === 0) {
    const wires: ReadonlyArray<[Vec3, Vec3, number]> = [
      [vec3(1.85, 19.6, 16.22), vec3(0.07, 15.1, -28.4), 0.85],
      [vec3(-1.85, 19.6, 16.22), vec3(-0.07, 15.1, -28.4), 0.85],
      [vec3(0, 23.1, 15.88), vec3(0, 15.25, -28.42), 1.0],
      // Forestay down to bow stemhead.
      [vec3(0, 22.8, 15.92), vec3(0, 8.75, 56.93), 0.42],
      // Aft backstay to quarterdeck edge.
      [vec3(0, 14.9, -28.4), vec3(0, 5.57, -57.25), 0.25],
    ];
    for (const [a, b, sag] of wires) {
      const mid = vec3((a.x + b.x) * 0.5, (a.y + b.y) * 0.5 - sag, (a.z + b.z) * 0.5);
      const wV = tube(pal, bezier(a, mid, b, 6), 0.021, 4, false);
      paintSwatch(pal, wV, 'wireRope');
    }
  }
}

/** Builds a jagged petaled torpedo breach cavity scaled to Tribal-class hull plating (outward = +X). */
function buildTribalBreachMesh(): MeshData {
  const b = new MeshBuilder();
  const petals = 10;
  const rx = 2.85;
  const ry = 1.75;
  const depth = 2.05;
  const outerRing: Vec3[] = [];
  const innerRing: Vec3[] = [];
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * Math.PI * 2;
    const jag = 0.8 + 0.34 * Math.sin(i * 2.9 + 1.1);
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
function buildTribalScorchMesh(): MeshData {
  const b = new MeshBuilder();
  const halfZ = 5.8;
  const botY = -2.35;
  const topY = 4.5;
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
  buildTribalHull(slots, lod);
  buildTribalSuperstructure(slots, lod);

  // Two sharply differentiated raked elliptical funnels (wide tall No. 1, shorter slim No. 2).
  buildFunnel(slots, TRIBAL_FUNNELS[0]!, true, lod);
  buildFunnel(slots, TRIBAL_FUNNELS[1]!, false, lod);

  // Static barbettes for the four twin turrets (A, B, X, Y).
  for (const mount of TRIBAL_CLASS_DESTROYER_ARTILLERY.mounts) {
    const r = (mount.caliberMm ?? 120) <= 105 ? 1.4 : 1.75;
    buildTwinTurretBarbette(slots, mount.localZ, mount.baseHeightM, r, lod);
  }

  // Single midships quadruple 21-inch torpedo tube bank abaft No. 2 funnel.
  buildQuadTorpedoMount(slots, -14.8, tribalDeckY(-14.8), lod);

  // Tripod foremast with Type 286M radar, 1941 cut-down aft mainmast & aerial rigging.
  buildTribalMastsAndRigging(slots, lod);

  // Boats in davits, breakwater, windlass, anchors, Carley floats, ASW quarterdeck & guardrails.
  deckEquipment(
    slots,
    lod,
    TRIBAL_DIMENSIONS,
    TRIBAL_SECTION_PROFILE,
    TRIBAL_CLASS_DESTROYER_DEPTH_CHARGES,
    3.25,
    51,
    47.78,
  );

  return finalizeLod(slots);
}

let cachedTribalModel: DestroyerModelData | null = null;

/** Builds (and caches) the deterministic procedural Royal Navy Tribal-class destroyer model. */
export function buildTribalModel(): DestroyerModelData {
  if (cachedTribalModel) return cachedTribalModel;
  const propData = propeller(1.45);
  const rudderData = rudder(2.15, 2.5);
  const animatedParts: readonly DestroyerAnimatedPart[] = [
    { id: 'propellerStbd', pivot: [2.25, -2.95, -49.8], material: 'palette', data: propData },
    { id: 'propellerPort', pivot: [-2.25, -2.95, -49.8], material: 'palette', data: propData },
    { id: 'rudder', pivot: [0, -2.65, -54.2], material: 'palette', data: rudderData },
  ];
  cachedTribalModel = {
    lods: [buildLod(0), buildLod(1), buildLod(2)],
    animatedParts,
    gunMounts: buildBattery(TRIBAL_CLASS_DESTROYER_ARTILLERY),
    breachMesh: buildTribalBreachMesh(),
    scorchQuadMesh: buildTribalScorchMesh(),
  };
  return cachedTribalModel;
}

/** Analytic Tribal-class cross-section for breach cutting, interior liners and fracture faces. */
export const TRIBAL_SECTION_PROFILE: HullSectionProfile = Object.freeze({
  halfWidth: tribalHalfWidth,
  deckY: tribalDeckY,
  keelY: (z: number) => keelYAt(z),
});

/** Ragged tear amplitude along the Tribal-class hull girder, m. */
export const TRIBAL_FRACTURE_AMPLITUDE_M = 1.55;

const tribalBreakupCache = new Map<string, DestroyerBreakupModel>();

export function splitTribalLod(
  lod: DestroyerLodData,
  breakZ: number,
  seed: number,
): DestroyerHalfLod {
  const aft: DestroyerModelMesh[] = [];
  const fore: DestroyerModelMesh[] = [];
  let aftTris = 0;
  let foreTris = 0;
  for (const sub of lod.meshes) {
    const split = splitMeshAtCut(sub.data, breakZ, TRIBAL_FRACTURE_AMPLITUDE_M, seed);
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

/** Splits the prepared Tribal-class LODs at a broken girder joint (cached per break position). */
export function buildTribalBreakup(breakZ: number, seed: number): DestroyerBreakupModel {
  const key = `${breakZ.toFixed(2)}:${seed}`;
  const cached = tribalBreakupCache.get(key);
  if (cached) return cached;
  const model = buildTribalModel();
  const amp = TRIBAL_FRACTURE_AMPLITUDE_M;
  const result: DestroyerBreakupModel = {
    breakZ,
    lods: [
      splitTribalLod(model.lods[0], breakZ, seed),
      splitTribalLod(model.lods[1], breakZ, seed),
      splitTribalLod(model.lods[2], breakZ, seed),
    ],
    aftFace: buildFractureFace(TRIBAL_SECTION_PROFILE, breakZ, 1, amp, seed),
    foreFace: buildFractureFace(TRIBAL_SECTION_PROFILE, breakZ, -1, amp, seed),
  };
  tribalBreakupCache.set(key, result);
  return result;
}

const TRIBAL_INTERIOR_KINDS: Readonly<Record<string, InteriorKind>> = Object.freeze({
  stern: 'steering',
  aft: 'magazine',
  engineRoom: 'engineRoom',
  boilerRooms: 'boilerRoom',
  forward: 'accommodation',
  bow: 'stores',
});

/** Tribal-class interior: one compartment per watertight section of `TRIBAL_CLASS_DESTROYER_STRUCTURE`. */
export const TRIBAL_INTERIOR_SPEC: ShipInteriorSpec = Object.freeze({
  id: 'tribalClassDestroyer',
  profile: TRIBAL_SECTION_PROFILE,
  compartments: TRIBAL_CLASS_DESTROYER_STRUCTURE.sections.map((s) => ({
    id: s.id,
    zMinM: Math.max(s.zMinM, -56.2),
    zMaxM: Math.min(s.zMaxM, 54.6),
    kind: TRIBAL_INTERIOR_KINDS[s.id] ?? 'stores',
  })),
  tweenDeckFraction: 0.52,
  tankTopM: 0.72,
  seed: 103,
});
