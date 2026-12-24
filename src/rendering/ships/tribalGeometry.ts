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
import { pchip, smoothstep } from '../uboat/typeVIIC.ts';
import {
  TRIBAL_CLASS_DESTROYER_ARTILLERY,
  TRIBAL_CLASS_DESTROYER_STRUCTURE,
  type ArtilleryLayout,
  type GunMountLayout,
} from '../../simulation/vesselClasses.ts';
import {
  DESTROYER_MATERIAL_SLOTS,
  DESTROYER_PALETTE_COLS,
  DESTROYER_PALETTE_ROWS,
  DESTROYER_SWATCHES,
  type DestroyerAnimatedPart,
  type DestroyerBreakupModel,
  type DestroyerDimensions,
  type DestroyerFunnelSpec,
  type DestroyerGunPart,
  type DestroyerHalfLod,
  type DestroyerLodData,
  type DestroyerModelData,
  type DestroyerModelMesh,
  type DestroyerSwatchName,
} from './destroyerGeometry.ts';
import { buildFractureFace, splitMeshAtCut, type HullSectionProfile } from './hullFracture.ts';
import type { InteriorKind, ShipInteriorSpec } from './shipInteriors.ts';

/**
 * Procedural Royal Navy Tribal-class Fleet Destroyer (1941 configuration, HMS Cossack F03 archetype).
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
  foreFunnelTopY: 15.8,
  aftFunnelTopY: 13.5,
  foremastTopY: 23.8,
  mainmastTopY: 15.4,
});

/** Iconic Tribal-class funnels: massive broad No. 1 funnel, shorter/slimmer No. 2 funnel. */
export const TRIBAL_FUNNELS: readonly DestroyerFunnelSpec[] = Object.freeze([
  {
    z: 9.4,
    baseY: 4.3,
    topY: TRIBAL_DIMENSIONS.foreFunnelTopY,
    rx: 1.38,
    rz: 2.48,
    rakeRad: 0.095,
  },
  {
    z: -6.2,
    baseY: 3.75,
    topY: TRIBAL_DIMENSIONS.aftFunnelTopY,
    rx: 0.92,
    rz: 1.48,
    rakeRad: 0.095,
  },
]);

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
// Analytical Tribal-class hull lines (114.9 m LOA x 11.13 m beam x 3.96 m draught)
// ---------------------------------------------------------------------------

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
  [56.0, 0.22],
  [57.45, 0.04],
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

/** Raked clipper bow stem profile: stem sweeps smoothly forward toward the high sheerhead. */
function bowCutoffZ(y: number): number {
  if (y >= 5.85) return 57.45;
  if (y <= -3.75) return 50.6;
  const t = (y + 3.75) / 9.6;
  return 50.6 + 6.85 * Math.pow(t, 0.8);
}

/** Analytical hull half-beam at longitudinal station `z` and height `y` (metres). */
export function tribalHalfWidth(z: number, y: number): number {
  if (z < -57.45 || z > 57.45) return 0;
  const deckY = tribalDeckY(z);
  const keelY = keelYAt(z);
  if (y <= keelY || y > deckY + 0.05) return 0;

  const wlW = Math.max(0.03, wlHalfBeamAt(z));
  const dkW = Math.max(0.05, deckHalfBeamAt(z));

  if (y >= 0) {
    // Strong convex bow flare typical of Tribal-class destroyers to throw Atlantic seas clear.
    const u = Math.max(0, Math.min(1, y / Math.max(0.4, deckY)));
    const flareExp = z > 16.5 ? 1.62 : 1.18;
    let w = wlW + (dkW - wlW) * Math.pow(u, flareExp);
    const maxZ = bowCutoffZ(y);
    if (z > maxZ - 2.8) {
      w *= smoothstep(maxZ, maxZ - 2.8, z);
    }
    return Math.max(0.02, w);
  }

  const u = Math.max(0, Math.min(1, (y - keelY) / Math.max(0.2, -keelY)));
  const fullness = z > 26 ? 0.7 : z < -32 ? 0.64 : 0.42;
  return Math.max(0.02, wlW * Math.pow(u, fullness));
}

// ---------------------------------------------------------------------------
// Builder slots & hull construction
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

/** Builds the 114.9 m Tribal-class lofted hull, cambered decks, transom, break bulkhead & underwater gear. */
function buildTribalHull(slots: BuilderSlots, lod: 0 | 1 | 2): void {
  const hull = slots.hull;
  const deck = slots.deck;
  const brk = TRIBAL_DIMENSIONS.forecastleBreakZ;
  const halfLen = TRIBAL_DIMENSIONS.halfLengthM;
  const loa = TRIBAL_DIMENSIONS.lengthOverallM;

  const aftStations =
    lod === 0
      ? [-57.45, -54.8, -50.8, -45.5, -39.0, -31.5, -22.5, -12.0, 0.0, 9.5, 14.5, brk]
      : lod === 1
        ? [-57.45, -51.0, -41.5, -28.0, -12.0, 4.5, brk]
        : [-57.45, -42.0, -16.0, 6.0, brk];

  const foreStations =
    lod === 0
      ? [brk, 21.0, 27.0, 33.5, 39.5, 45.0, 49.8, 53.4, 55.6, 57.0, 57.45]
      : lod === 1
        ? [brk, 25.0, 35.5, 45.0, 51.8, 55.8, 57.45]
        : [brk, 32.0, 47.0, 55.0, 57.45];

  const profileRows = lod === 0 ? 11 : lod === 1 ? 7 : 5;

  const loftHullSection = (stations: readonly number[], useForecastleHeight: boolean): void => {
    const rings: Vec3[][] = [];
    for (let s = 0; s < stations.length; s++) {
      const z = stations[s]!;
      const dkY = useForecastleHeight
        ? tribalDeckY(Math.max(z, brk))
        : tribalDeckY(Math.min(z, brk - 0.001));
      const klY = keelYAt(z);
      const isBowTip = z >= 57.38;
      const ring: Vec3[] = [];
      for (let r = 0; r < profileRows; r++) {
        const t = r / (profileRows - 1);
        const y = dkY + (klY - dkY) * t;
        const w = isBowTip ? 0.04 * (1 - t * 0.5) : tribalHalfWidth(z, Math.min(y, dkY));
        ring.push(vec3(w, y, z));
      }
      for (let r = profileRows - 2; r >= 0; r--) {
        const t = r / (profileRows - 1);
        const y = dkY + (klY - dkY) * t;
        const w = isBowTip ? 0.04 * (1 - t * 0.5) : tribalHalfWidth(z, Math.min(y, dkY));
        ring.push(vec3(-w, y, z));
      }
      rings.push(ring);
    }

    // Hull UV spans u in [0, 1] stern->bow, v in [0, 1] keel (-3.96 m) -> stemhead (+6.24 m), span 10.2 m.
    loft(hull, rings, {
      closed: false,
      flip: true,
      uv: (_row, _col, p) => [(p.z + halfLen) / loa, Math.max(0, Math.min(1, (p.y + 3.96) / 10.2))],
    });

    const deckRings: Vec3[][] = [];
    for (let s = 0; s < stations.length; s++) {
      const z = stations[s]!;
      const dkY = useForecastleHeight
        ? tribalDeckY(Math.max(z, brk))
        : tribalDeckY(Math.min(z, brk - 0.001));
      const w = z >= 57.38 ? 0.05 : tribalHalfWidth(z, dkY - 0.02);
      deckRings.push([
        vec3(-w, dkY, z),
        vec3(-w * 0.5, dkY + 0.1, z),
        vec3(0, dkY + 0.14, z),
        vec3(w * 0.5, dkY + 0.1, z),
        vec3(w, dkY, z),
      ]);
    }
    loft(deck, deckRings, {
      closed: false,
      flip: true,
      uv: (_row, _col, p) => [(p.x + 5.7) / 11.4, (p.z + halfLen) / 12.0],
    });
  };

  loftHullSection(aftStations, false);
  loftHullSection(foreStations, true);

  // Stern transom cap (-Z facing) at z = -57.45.
  const sternDkY = tribalDeckY(-halfLen);
  const sternKlY = keelYAt(-halfLen);
  const transomPts: Vec3[] = [];
  for (let r = 0; r < profileRows; r++) {
    const t = r / (profileRows - 1);
    const y = sternDkY + (sternKlY - sternDkY) * t;
    transomPts.push(vec3(tribalHalfWidth(-halfLen, y), y, -halfLen));
  }
  for (let r = profileRows - 2; r >= 0; r--) {
    const t = r / (profileRows - 1);
    const y = sternDkY + (sternKlY - sternDkY) * t;
    transomPts.push(vec3(-tribalHalfWidth(-halfLen, y), y, -halfLen));
  }
  cap(hull, transomPts, vec3(0, 0, -1), (p) => [
    (p.x + 5.7) / 11.4,
    Math.max(0, Math.min(1, (p.y + 3.96) / 10.2)),
  ]);

  // Forecastle break step-down bulkhead (-Z facing) at z = +16.5 m.
  const waistAtBreak = tribalDeckY(brk - 0.01);
  const fcAtBreak = tribalDeckY(brk);
  const wTop = tribalHalfWidth(brk, fcAtBreak - 0.02);
  const wBot = tribalHalfWidth(brk, waistAtBreak);
  cap(
    slots.superstructure,
    [
      vec3(-wTop, fcAtBreak, brk),
      vec3(wTop, fcAtBreak, brk),
      vec3(wBot, waistAtBreak, brk),
      vec3(-wBot, waistAtBreak, brk),
    ],
    vec3(0, 0, -1),
    (p) => [(p.x + 5.7) / 11.4, (p.y - waistAtBreak) / 2.2],
  );

  // Underwater deadwood skeg, long bilge keels, twin propeller shafts and A-brackets (LOD0 & LOD1).
  if (lod <= 1) {
    const pal = slots.palette;
    const skegV = box(pal, 0.38, 1.65, 9.2);
    pal.place({ x: 0, y: -2.55, z: -48.0 }, skegV);
    paintSwatch(pal, skegV, 'hullRed');

    for (const side of [-1, 1] as const) {
      const bkV = box(pal, 0.44, 0.14, 40.0);
      pal.place({ x: side * 4.72, y: -2.78, z: -2.0, rz: side * -0.58 }, bkV);
      paintSwatch(pal, bkV, 'hullRed');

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

/**
 * Builds one trainable Tribal-class twin turret part:
 * - A, B, Y mounts (`caliberMm = 120`): boxy chamfered CP Mk XIX twin 4.7-inch Mk XII turret
 *   with sloped front glacis, broad side walls, rear overhang bustle, sighting hoods and twin
 *   45-calibre barrels (`barrelSpacingM = 0.72 m`).
 * - X mount (`caliberMm = 102`, 1941 AA refit): narrower, taller twin 4-inch Mk XVI HA/LA
 *   dual-purpose gunhouse with high-angle roof slit and twin 4-inch barrels (`barrelSpacingM = 0.56 m`).
 */
function buildTribalTurretPart(layout: ArtilleryLayout, mount: GunMountLayout): DestroyerGunPart {
  const isHaLa4In = (mount.caliberMm ?? 120) <= 105;
  const barrelLen = mount.barrelLengthM ?? layout.barrelLengthM;
  const spacing = mount.barrelSpacingM ?? 0.72;
  const halfGap = spacing * 0.5;

  const shield = new MeshBuilder();
  if (isHaLa4In) {
    // Twin 4-inch Mk XVI HA/LA turret: tall, compact dual-purpose gunhouse with sloped face.
    const glacisV = box(shield, 2.25, 1.72, 0.16);
    shield.place({ x: 0, y: 1.15, z: 1.12, rx: -0.22 }, glacisV);
    const roofV = box(shield, 2.25, 0.14, 1.85);
    shield.place({ x: 0, y: 1.98, z: -0.05, rx: 0.05 }, roofV);
    for (const s of [-1, 1] as const) {
      const sideV = box(shield, 0.14, 1.74, 2.38);
      shield.place({ x: s * 1.1, y: 1.14, z: -0.02 }, sideV);
    }
    const basePlinthV = cylinder(shield, 1.08, 0.05, 0.42, 10, true);
    shield.place({ x: 0, z: 0 }, basePlinthV);
    // Side aiming hood on starboard cheek.
    const hoodV = box(shield, 0.34, 0.46, 0.56);
    shield.place({ x: 1.24, y: 1.48, z: 0.42 }, hoodV);
  } else {
    // Boxy chamfered CP Mk XIX twin 4.7-inch Mk XII turret (iconic Tribal silhouette!).
    const bodyV = box(shield, 2.95, 1.62, 2.95);
    shield.place({ x: 0, y: 1.1, z: -0.18 }, bodyV);
    // Sloped armoured front face.
    const frontV = box(shield, 2.86, 1.54, 0.38);
    shield.place({ x: 0, y: 1.08, z: 1.38, rx: -0.26 }, frontV);
    // Angled top bevel & slightly crowned roof.
    const roofV = box(shield, 2.75, 0.18, 2.85);
    shield.place({ x: 0, y: 1.94, z: -0.08, rx: 0.04 }, roofV);
    // Rear turret bustle overhang.
    const bustleV = box(shield, 2.55, 1.24, 0.85);
    shield.place({ x: 0, y: 1.28, z: -1.85 }, bustleV);
    // Twin gunlayer/trainer side sight blisters.
    for (const s of [-1, 1] as const) {
      const blisterV = box(shield, 0.34, 0.52, 0.72);
      shield.place({ x: s * 1.56, y: 1.46, z: 0.45 }, blisterV);
    }
    const baseCollarV = cylinder(shield, 1.42, 0.04, 0.38, 12, true);
    shield.place({ x: 0, z: 0 }, baseCollarV);
  }
  shield.mapUvs((px, py, pz) => [(px + pz) * 0.24, py * 0.24]);

  // Single barrel assembly at X = 0; DestroyerShip instances it at each `barrelOffsetsX` for independent recoil!
  const barrel = new MeshBuilder();
  const rBase = isHaLa4In ? 0.145 : 0.168;
  const rMid = isHaLa4In ? 0.105 : 0.122;
  const rTip = isHaLa4In ? 0.082 : 0.098;
  const breechV = box(barrel, 0.34, 0.38, 1.1);
  barrel.place({ x: 0, y: -0.02, z: -0.36 }, breechV);
  paintSwatch(barrel, breechV, 'darkSteel');

  const tubeV = lathe(
    barrel,
    [
      [rBase, 0],
      [rBase * 0.92, barrelLen * 0.34],
      [rMid, barrelLen * 0.68],
      [rTip, barrelLen - 0.12],
      [rTip * 1.14, barrelLen],
      [rTip * 0.62, barrelLen],
    ],
    8,
  );
  barrel.place({ x: 0, y: 0, z: 0, rx: Math.PI / 2 }, tubeV);
  paintSwatch(barrel, tubeV, 'gunSteel');

  // Under-barrel hydraulic recuperator cylinder + blast sleeve.
  const recV = cylinder(barrel, isHaLa4In ? 0.075 : 0.092, 0.1, 1.85, 6, true);
  barrel.place({ x: 0, y: -0.2, z: 0.25, rx: Math.PI / 2 }, recV);
  paintSwatch(barrel, recV, 'admiraltyDark');

  return {
    id: mount.id,
    mount,
    shield: shield.toMeshData(),
    barrel: barrel.toMeshData(),
    trunnion: [0, layout.trunnionHeightM, 0.52],
    muzzleZ: barrelLen,
    barrelOffsetsX: [-halfGap, halfGap],
  };
}

/** Builds one raked elliptical Tribal-class funnel with sloped black cap, dual bands, open dark flue & pipes. */
function buildTribalFunnel(
  slots: BuilderSlots,
  f: DestroyerFunnelSpec,
  isForward: boolean,
  lod: 0 | 1 | 2,
): void {
  const sup = slots.superstructure;
  const pal = slots.palette;
  const segs = lod === 0 ? 22 : lod === 1 ? 12 : 8;
  const height = f.topY - f.baseY;

  const makeOvalRing = (h: number, scaleX: number, scaleZ: number, capSlope = 0): Vec3[] => {
    const zShift = -Math.sin(f.rakeRad) * h;
    const ring: Vec3[] = [];
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const cosA = Math.cos(a);
      // Slight historical upward slope toward the forward lip of the funnel cowl.
      const slopeY = capSlope * cosA * f.rz;
      ring.push(
        vec3(
          Math.sin(a) * f.rx * scaleX,
          f.baseY + h + slopeY,
          f.z + zShift + cosA * f.rz * scaleZ,
        ),
      );
    }
    return ring;
  };

  // Main Admiralty-grey funnel trunk.
  const cowlStart = height * 0.85;
  loft(
    sup,
    [
      makeOvalRing(-0.2, 1.05, 1.05),
      makeOvalRing(height * 0.28, 1.0, 1.0),
      makeOvalRing(cowlStart, 0.94, 0.94, 0.05),
    ],
    { closed: true, uv: (row, col) => [col / segs, row * 0.5] },
  );

  // Dual dark identification bands on the huge No. 1 funnel (matching reference photo of HMS Cossack!).
  if (lod <= 1 && isForward) {
    for (const [loFrac, hiFrac] of [
      [0.64, 0.71],
      [0.75, 0.81],
    ] as const) {
      const bV = loft(
        pal,
        [
          makeOvalRing(height * loFrac, 0.972, 0.972, 0.03),
          makeOvalRing(height * hiFrac, 0.964, 0.964, 0.04),
        ],
        { closed: true },
      );
      paintSwatch(pal, bV, 'funnelBand');
    }
  } else if (lod <= 1) {
    const bV = loft(
      pal,
      [
        makeOvalRing(height * 0.74, 0.965, 0.965, 0.03),
        makeOvalRing(height * 0.8, 0.958, 0.958, 0.04),
      ],
      { closed: true },
    );
    paintSwatch(pal, bV, 'funnelBand');
  }

  // Matte-black cowl cap & deep open flue.
  const cowlV = loft(
    pal,
    [
      makeOvalRing(cowlStart, 0.965, 0.965, 0.05),
      makeOvalRing(height * 0.95, 0.94, 0.94, 0.06),
      makeOvalRing(height, 0.9, 0.9, 0.065),
    ],
    { closed: true },
  );
  paintSwatch(pal, cowlV, 'funnelBlack');

  const lipRing = makeOvalRing(height, 0.9, 0.9, 0.065);
  const innerTop = makeOvalRing(height, 0.8, 0.8, 0.055);
  const innerBot = makeOvalRing(height - (lod === 0 ? 1.8 : 0.95), 0.77, 0.77, 0);
  const lipV = loft(pal, [lipRing, innerTop], { closed: true });
  paintSwatch(pal, lipV, 'funnelBlack');
  const wallV = loft(pal, [innerTop, innerBot], { closed: true });
  paintSwatch(pal, wallV, 'flueInterior');
  const flueV = cap(pal, innerBot, vec3(0, 1, 0));
  paintSwatch(pal, flueV, 'flueInterior');

  // External steam waste pipes & siren brackets (LOD0).
  if (lod === 0) {
    const pipeX = f.rx * 0.18;
    const pipeZBase = f.z + f.rz * 1.03;
    const pipeZTop = f.z - Math.sin(f.rakeRad) * (height * 0.9) + f.rz * 0.95;
    for (const sx of [-1, 1] as const) {
      const pV = tube(
        pal,
        [
          vec3(sx * pipeX, f.baseY + 0.15, pipeZBase),
          vec3(sx * pipeX, f.baseY + height * 0.92, pipeZTop),
        ],
        0.085,
        6,
        true,
      );
      paintSwatch(pal, pV, 'admiraltyDark');
    }
    if (isForward) {
      // Twin fog siren horn bracket on forward lip of No. 1 funnel.
      const sirenV = box(pal, 0.55, 0.35, 0.45);
      pal.place(
        { x: 0, y: f.baseY + height * 0.82, z: f.z - Math.sin(f.rakeRad) * height * 0.82 + f.rz },
        sirenV,
      );
      paintSwatch(pal, sirenV, 'brass');
    }
  }
}

/** Builds the Tribal-class bridge, DCT + Type 285 radar, casings, pom-pom bandstand, searchlight & aft house. */
function buildTribalSuperstructure(slots: BuilderSlots, lod: 0 | 1 | 2): void {
  const sup = slots.superstructure;
  const dk = slots.deck;
  const pal = slots.palette;
  const fcBaseY = 4.78;

  // B-turret raised shelter deck / forward barbette (z = +29.5 to +36.2 m, top y = 7.15 m).
  const bHouseV = box(sup, 5.4, 2.38, 6.7);
  sup.place({ x: 0, y: fcBaseY + 1.16, z: 32.85 }, bHouseV);
  const bDeckV = box(dk, 5.55, 0.12, 6.85);
  dk.place({ x: 0, y: 7.15, z: 32.85 }, bDeckV);

  // Lower bridge & operations deckhouse (z = +16.5 to +29.6 m, y = 4.6 to 7.35 m).
  const lowerV = box(sup, 6.4, 2.8, 13.1);
  sup.place({ x: 0, y: 5.95, z: 23.05 }, lowerV);
  const lowerRoofV = box(dk, 6.5, 0.12, 13.2);
  dk.place({ x: 0, y: 7.36, z: 23.05 }, lowerRoofV);

  // Upper bridge / wheelhouse (z = +19.6 to +27.8 m, y = 7.35 to 9.55 m) with characteristic Tribal prow.
  const upperV = box(sup, 5.6, 2.22, 8.2);
  sup.place({ x: 0, y: 8.45, z: 23.7 }, upperV);
  const prowV = box(sup, 3.9, 2.2, 1.75);
  sup.place({ x: 0, y: 8.45, z: 28.45 }, prowV);

  // Open compass platform deck & wide overhanging bridge wings (y = 9.58 m).
  const compDeckV = box(dk, 8.4, 0.14, 6.0);
  dk.place({ x: 0, y: 9.58, z: 24.6 }, compDeckV);

  if (lod <= 1) {
    // Wing supporting brackets under overhanging bridge wings.
    for (const s of [-1, 1] as const) {
      const wingSupp = box(sup, 1.45, 1.05, 4.6);
      sup.place({ x: s * 3.42, y: 8.98, z: 24.5 }, wingSupp);
    }
    // Darkened wheelhouse scuttles / bridge front windows.
    const winV = box(pal, 3.4, 0.44, 0.14);
    pal.place({ x: 0, y: 8.85, z: 29.36 }, winV);
    paintSwatch(pal, winV, 'glass');
    for (const s of [-1, 1] as const) {
      const sideWin = box(pal, 0.14, 0.38, 2.6);
      pal.place({ x: s * 2.82, y: 8.85, z: 26.2 }, sideWin);
      paintSwatch(pal, sideWin, 'glass');
    }
  }

  // Compass platform sloped armoured splinter screen & canvas dodgers.
  const frontScr = box(sup, 8.2, 1.24, 0.24);
  sup.place({ x: 0, y: 10.24, z: 27.52, rx: -0.2 }, frontScr);
  for (const s of [-1, 1] as const) {
    const sideScr = box(sup, 0.22, 1.14, 5.8);
    sup.place({ x: s * 4.1, y: 10.18, z: 24.6 }, sideScr);
    if (lod === 0) {
      const dodgerV = box(pal, 0.08, 0.84, 5.0);
      pal.place({ x: s * 4.24, y: 10.22, z: 24.6 }, dodgerV);
      paintSwatch(pal, dodgerV, 'canvasDodger');
    }
  }
  const aftScr = box(sup, 5.8, 1.04, 0.22);
  sup.place({ x: 0, y: 10.12, z: 21.65 }, aftScr);

  // Quad 0.5-inch Vickers AA gun tubs on aft bridge wing extensions (LOD0 & LOD1).
  if (lod <= 1) {
    for (const s of [-1, 1] as const) {
      const sponson = box(sup, 1.7, 0.42, 2.4);
      sup.place({ x: s * 3.7, y: 9.28, z: 20.4 }, sponson);
      const tub = cylinder(sup, 0.82, 9.48, 10.28, 8, false);
      sup.place({ x: s * 3.85, z: 20.4 }, tub);
      const vickers = box(pal, 0.72, 0.62, 1.02);
      pal.place({ x: s * 3.85, y: 10.18, z: 20.4 }, vickers);
      paintSwatch(pal, vickers, 'gunSteel');
    }
  }

  // Director Control Tower (DCT) & transverse rangefinder + 1941 Type 285 fire-control radar!
  const dctPedV = cylinder(sup, 1.28, 9.5, 11.2, lod === 0 ? 12 : 8, true);
  sup.place({ z: 22.8 }, dctPedV);
  const dctCabV = box(sup, 2.25, 1.48, 2.55, lod === 0 ? 0.16 : 0, 1);
  sup.place({ x: 0, y: 11.9, z: 22.8 }, dctCabV);
  const rfBarV = cylinder(pal, 0.18, -2.25, 2.25, lod === 0 ? 8 : 6, true);
  pal.place({ x: 0, y: 12.25, z: 22.65, rz: Math.PI / 2 }, rfBarV);
  paintSwatch(pal, rfBarV, 'admiraltyDark');
  if (lod === 0) {
    for (const s of [-1, 1] as const) {
      const rfCap = box(pal, 0.3, 0.42, 0.4);
      pal.place({ x: s * 2.24, y: 12.25, z: 22.65 }, rfCap);
      paintSwatch(pal, rfCap, 'admiraltyGrey');
    }
    // 1941 Type 285 "fishbone" gunnery radar dipoles atop DCT hood.
    const radarBar = tube(
      pal,
      [vec3(-1.35, 13.18, 22.85), vec3(1.35, 13.18, 22.85)],
      0.045,
      5,
      true,
    );
    paintSwatch(pal, radarBar, 'mastGrey');
    for (const rx of [-1.1, -0.55, 0, 0.55, 1.1]) {
      const dip = tube(pal, [vec3(rx, 12.75, 22.85), vec3(rx, 13.55, 22.85)], 0.025, 4, false);
      paintSwatch(pal, dip, 'wireRope');
    }
  }

  // Forward boiler-room casing under massive No. 1 funnel (joins forecastle break at z = 16.5).
  const foreCasing = box(sup, 4.4, 1.85, 11.7);
  sup.place({ x: 0, y: 3.55, z: 10.65 }, foreCasing);
  const foreCasingRoof = box(dk, 4.5, 0.1, 11.75);
  dk.place({ x: 0, y: 4.5, z: 10.65 }, foreCasingRoof);

  // Midships pom-pom shelter & raised octagonal bandstand between funnels (z = -1.6 to +4.8 m).
  const midHouse = box(sup, 3.8, 1.65, 6.4);
  sup.place({ x: 0, y: 3.42, z: 1.6 }, midHouse);
  const pomBase = cylinder(sup, 1.85, 4.2, 4.92, lod === 0 ? 8 : 6, true);
  sup.place({ x: 0, z: 1.4 }, pomBase);
  buildQuadPomPom(slots, 1.4, 4.92, lod);

  // Aft boiler-room casing under slim No. 2 funnel (z = -10.5 to -1.6 m).
  const aftCasing = box(sup, 3.6, 1.42, 8.9);
  sup.place({ x: 0, y: 3.22, z: -6.05 }, aftCasing);

  // 36-inch Searchlight Platform Tower abaft the torpedo tubes (z = -22.2 m).
  const slHouse = box(sup, 3.4, 2.55, 4.4);
  sup.place({ x: 0, y: 3.82, z: -22.2 }, slHouse);
  const slDeck = box(dk, 4.6, 0.14, 3.8);
  dk.place({ x: 0, y: 5.12, z: -22.2 }, slDeck);
  const slPed = cylinder(sup, 0.98, 5.15, 6.38, lod === 0 ? 10 : 6, true);
  sup.place({ z: -22.2 }, slPed);
  const slDrum = cylinder(pal, 0.6, -0.48, 0.48, lod === 0 ? 10 : 6, true);
  pal.place({ x: 0, y: 6.96, z: -22.2, rx: Math.PI / 2 }, slDrum);
  paintSwatch(pal, slDrum, 'admiraltyDark');
  if (lod === 0) {
    const slLens = cylinder(pal, 0.49, 0, 0.08, 10, true);
    pal.place({ x: 0, y: 6.96, z: -21.7, rx: Math.PI / 2 }, slLens);
    paintSwatch(pal, slLens, 'glass');
  }

  // Aft deckhouse / shelter deck supporting superfiring X turret (z = -37.2 to -27.4 m).
  const aftHouse = box(sup, 5.0, 2.75, 9.8);
  sup.place({ x: 0, y: 3.82, z: -32.3 }, aftHouse);
  const aftDeck = box(dk, 5.15, 0.14, 9.95);
  dk.place({ x: 0, y: 5.22, z: -32.3 }, aftDeck);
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

/** Builds the midships quadruple 21-inch Mk IX torpedo tube mount (abaf No. 2 funnel). */
function buildTribalTorpedoMount(
  slots: BuilderSlots,
  z: number,
  deckY: number,
  lod: 0 | 1 | 2,
): void {
  const pal = slots.palette;
  const baseV = cylinder(pal, 1.48, deckY - 0.1, deckY + 0.48, lod === 0 ? 12 : 8, true);
  pal.place({ z }, baseV);
  paintSwatch(pal, baseV, 'admiraltyDark');

  if (lod === 2) {
    const blkV = box(pal, 2.45, 0.95, 6.4);
    pal.place({ x: 0, y: deckY + 0.96, z }, blkV);
    paintSwatch(pal, blkV, 'admiraltyGrey');
    return;
  }

  const offsets = [-0.99, -0.33, 0.33, 0.99];
  const segs = lod === 0 ? 10 : 6;
  for (const ox of offsets) {
    const tubeV = cylinder(pal, 0.3, -3.45, 3.45, segs, true);
    pal.place({ x: ox, y: deckY + 0.92, z, rx: Math.PI / 2 }, tubeV);
    paintSwatch(pal, tubeV, 'admiraltyGrey');
  }

  const barV = box(pal, 2.65, 0.24, 1.3);
  pal.place({ x: 0, y: deckY + 0.68, z }, barV);
  paintSwatch(pal, barV, 'admiraltyDark');

  const hoodV = box(pal, 0.92, 0.88, 1.22);
  pal.place({ x: 0, y: deckY + 1.54, z: z - 0.32 }, hoodV);
  paintSwatch(pal, hoodV, 'admiraltyGrey');
}

/** Builds the tripod foremast with 1941 Type 286M radar, cut-down 1941 aft mainmast & aerial rigging. */
function buildTribalMastsAndRigging(slots: BuilderSlots, lod: 0 | 1 | 2): void {
  const pal = slots.palette;
  const sup = slots.superstructure;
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
    const rFrame = box(pal, 2.2, 0.72, 0.12);
    pal.place({ x: 0, y: 22.65, z: 15.95 }, rFrame);
    paintSwatch(pal, rFrame, 'admiraltyDark');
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
      [vec3(1.85, 19.6, 16.22), vec3(0.45, 15.1, -28.4), 0.85],
      [vec3(-1.85, 19.6, 16.22), vec3(-0.45, 15.1, -28.4), 0.85],
      [vec3(0, 23.1, 15.88), vec3(0, 15.25, -28.42), 1.0],
      // Forestay down to bow stemhead.
      [vec3(0, 22.8, 15.92), vec3(0, 6.18, 56.6), 0.42],
      // Aft backstay to quarterdeck edge.
      [vec3(0, 14.9, -28.4), vec3(0, 2.6, -51.2), 0.25],
    ];
    for (const [a, b, sag] of wires) {
      const mid = vec3((a.x + b.x) * 0.5, (a.y + b.y) * 0.5 - sag, (a.z + b.z) * 0.5);
      const wV = tube(pal, bezier(a, mid, b, 6), 0.025, 4, false);
      paintSwatch(pal, wV, 'wireRope');
    }
  }
}

/** Builds deck fittings: boats in davits, breakwater, windlass, anchors, Carley floats, ASW stern, railings. */
function buildTribalDeckFittings(slots: BuilderSlots, lod: 0 | 1 | 2): void {
  if (lod === 2) return;
  const pal = slots.palette;
  const sup = slots.superstructure;

  // Forecastle vee breakwater ahead of A turret (z = +47.8 m).
  for (const s of [-1, 1] as const) {
    const bwV = box(sup, 2.55, 0.72, 0.18);
    sup.place({ x: s * 1.16, y: tribalDeckY(47.8) + 0.34, z: 47.8, ry: s * 0.42 }, bwV);
  }

  // Anchor windlass, cable holders & jackstaff.
  const windlassV = cylinder(pal, 0.52, tribalDeckY(50.6), tribalDeckY(50.6) + 0.78, 8, true);
  pal.place({ x: 0, z: 50.6 }, windlassV);
  paintSwatch(pal, windlassV, 'darkSteel');

  const jackV = cylinder(pal, 0.048, tribalDeckY(56.8), tribalDeckY(56.8) + 3.0, 6, true);
  pal.place({ x: 0, z: 56.8 }, jackV);
  paintSwatch(pal, jackV, 'mastGrey');

  // Stern ensign staff.
  const ensignBaseY = tribalDeckY(-56.8);
  const staffV = cylinder(pal, 0.048, ensignBaseY, ensignBaseY + 3.2, 6, true);
  pal.place({ x: 0, z: -56.8, rx: -0.18 }, staffV);
  paintSwatch(pal, staffV, 'mastGrey');

  // Stern ASW suite: twin depth-charge chutes (z = -54.2 m) + 4 K-gun throwers (z = -49.0 & -51.8 m).
  const dcY = tribalDeckY(-54.2);
  for (const s of [-1, 1] as const) {
    const railV = box(pal, 0.74, 0.6, 5.4);
    pal.place({ x: s * 1.25, y: dcY + 0.34, z: -54.0 }, railV);
    paintSwatch(pal, railV, 'admiraltyDark');

    if (lod === 0) {
      // Six Mk VII cylindrical depth charges per stern rail.
      for (let i = 0; i < 6; i++) {
        const dcV = cylinder(pal, 0.25, -0.34, 0.34, 8, true);
        pal.place({ x: s * 1.25, y: dcY + 0.56, z: -51.9 - i * 0.84, rz: Math.PI / 2 }, dcV);
        paintSwatch(pal, dcV, 'depthChargeGrey');
      }
      // Two pairs of K-gun depth-charge throwers + ready-use reload racks on quarterdeck flanks.
      for (const kz of [-49.0, -51.8] as const) {
        const kY = tribalDeckY(kz);
        const kgunV = cylinder(pal, 0.17, 0, 1.02, 6, true);
        pal.place({ x: s * 3.15, y: kY + 0.22, z: kz, rz: s * -0.78 }, kgunV);
        paintSwatch(pal, kgunV, 'gunSteel');
        const rackV = box(pal, 0.56, 0.5, 1.35);
        pal.place({ x: s * 2.55, y: kY + 0.28, z: kz }, rackV);
        paintSwatch(pal, rackV, 'depthChargeGrey');
      }
    }
  }

  if (lod === 0) {
    // Stockless bow anchors tucked against port & starboard hawsepipes.
    for (const s of [-1, 1] as const) {
      const yAnch = 3.75;
      const wAnch = tribalHalfWidth(50.8, yAnch);
      const anchV = box(pal, 0.3, 1.38, 0.78);
      pal.place({ x: s * (wAnch + 0.06), y: yAnch, z: 50.8, ry: s * -0.2 }, anchV);
      paintSwatch(pal, anchV, 'darkSteel');
    }

    // Ship's boats (27 ft whaler stbd & 25 ft motor boat port) in curved davits between the funnels.
    const buildBoatOnDavits = (side: -1 | 1, bz: number, lengthScale: number): void => {
      const bx = side * 4.55;
      const by = 4.65;
      const hl = 3.6 * lengthScale;
      const boatRings: Vec3[][] = [
        [vec3(0, 0, -hl), vec3(0.08, 0.46, -hl), vec3(0, 0.54, -hl), vec3(-0.08, 0.46, -hl)],
        [
          vec3(0, -0.24, -hl * 0.44),
          vec3(0.82 * lengthScale, 0.4, -hl * 0.44),
          vec3(0, 0.44, -hl * 0.44),
          vec3(-0.82 * lengthScale, 0.4, -hl * 0.44),
        ],
        [
          vec3(0, -0.26, hl * 0.06),
          vec3(0.9 * lengthScale, 0.42, hl * 0.06),
          vec3(0, 0.46, hl * 0.06),
          vec3(-0.9 * lengthScale, 0.42, hl * 0.06),
        ],
        [
          vec3(0, -0.18, hl * 0.56),
          vec3(0.72 * lengthScale, 0.44, hl * 0.56),
          vec3(0, 0.48, hl * 0.56),
          vec3(-0.72 * lengthScale, 0.44, hl * 0.56),
        ],
        [vec3(0, 0.06, hl), vec3(0.08, 0.52, hl), vec3(0, 0.56, hl), vec3(-0.08, 0.52, hl)],
      ];
      const boatV = loft(pal, boatRings, { closed: true, orientOutward: true });
      pal.place({ x: bx, y: by, z: bz }, boatV);
      paintSwatch(pal, boatV, 'boatWhite');

      const dBaseY = tribalDeckY(bz);
      for (const dz of [-hl * 0.8, hl * 0.8] as const) {
        const davV = tube(
          pal,
          [
            vec3(side * 3.55, dBaseY, bz + dz),
            vec3(side * 3.78, 5.25, bz + dz),
            vec3(side * 4.65, 5.82, bz + dz),
          ],
          0.08,
          6,
          true,
        );
        paintSwatch(pal, davV, 'admiraltyGrey');
      }
    };

    buildBoatOnDavits(1, 1.2, 1.0);
    buildBoatOnDavits(-1, 1.2, 0.96);
    // Secondary 16 ft motor dinghy abreast the aft funnel on port side.
    buildBoatOnDavits(-1, -7.8, 0.68);

    // Oval Carley life floats lashed along boiler casings and aft shelter deckhouse.
    const carleyPlacements: ReadonlyArray<readonly [number, number, number]> = [
      [2.26, 3.65, 13.0],
      [-2.26, 3.65, 13.0],
      [1.86, 3.4, -4.2],
      [-1.86, 3.4, -4.2],
      [2.56, 3.85, -30.2],
      [-2.56, 3.85, -30.2],
      [2.56, 3.85, -34.6],
      [-2.56, 3.85, -34.6],
    ];
    for (const [cx, cy, cz] of carleyPlacements) {
      const cfV = box(pal, 0.34, 1.38, 2.2, 0.12, 1);
      pal.place({ x: cx, y: cy, z: cz }, cfV);
      paintSwatch(pal, cfV, 'carleyBuff');
    }

    // Ventilator cowls & bollards along forecastle and waist.
    for (const [vx, vz] of [
      [2.6, 15.2],
      [-2.6, 15.2],
      [2.3, -9.8],
      [-2.3, -9.8],
      [2.8, -38.5],
      [-2.8, -38.5],
    ] as const) {
      const vBase = tribalDeckY(vz);
      const cowlV = cylinder(pal, 0.25, vBase, vBase + 1.2, 7, true);
      pal.place({ x: vx, z: vz }, cowlV);
      paintSwatch(pal, cowlV, 'admiraltyGrey');
    }

    // Continuous double-tier stanchioned guardrails along forecastle and waist/quarterdeck edges.
    for (const s of [-1, 1] as const) {
      const foreZ = [17.0, 26.0, 36.0, 46.0, 53.0, 56.6];
      for (const hOff of [0.52, 0.98] as const) {
        const pts: Vec3[] = [];
        for (const rz of foreZ) {
          const dkY = tribalDeckY(rz);
          pts.push(vec3(s * (tribalHalfWidth(rz, dkY - 0.04) - 0.08), dkY + hOff, rz));
        }
        const rV = tube(pal, pts, 0.026, 4, false);
        paintSwatch(pal, rV, 'mastGrey');
      }
      // Vertical guardrail stanchions along forecastle.
      for (const rz of foreZ) {
        const dkY = tribalDeckY(rz);
        const rx = s * (tribalHalfWidth(rz, dkY - 0.04) - 0.08);
        const stV = tube(pal, [vec3(rx, dkY, rz), vec3(rx, dkY + 0.98, rz)], 0.025, 4, false);
        paintSwatch(pal, stV, 'mastGrey');
      }

      const waistZ = [-56.2, -46.0, -34.0, -22.0, -10.0, 2.0, 15.6];
      for (const hOff of [0.52, 0.98] as const) {
        const pts: Vec3[] = [];
        for (const rz of waistZ) {
          const dkY = tribalDeckY(rz);
          pts.push(vec3(s * (tribalHalfWidth(rz, dkY - 0.04) - 0.08), dkY + hOff, rz));
        }
        const rV = tube(pal, pts, 0.026, 4, false);
        paintSwatch(pal, rV, 'mastGrey');
      }
      for (const rz of waistZ) {
        const dkY = tribalDeckY(rz);
        const rx = s * (tribalHalfWidth(rz, dkY - 0.04) - 0.08);
        const stV = tube(pal, [vec3(rx, dkY, rz), vec3(rx, dkY + 0.98, rz)], 0.025, 4, false);
        paintSwatch(pal, stV, 'mastGrey');
      }
    }
  }
}

/** Builds a 3-bladed bronze Tribal-class propeller (~3.1 m diameter, rotates about Z). */
function buildTribalPropellerMesh(): MeshData {
  const b = new MeshBuilder();
  const hubV = lathe(
    b,
    [
      [0.02, -0.56],
      [0.27, -0.2],
      [0.27, 0.28],
      [0.15, 0.46],
      [0.02, 0.46],
    ],
    8,
  );
  b.place({ rx: Math.PI / 2 }, hubV);

  for (let i = 0; i < 3; i++) {
    const angle = (i / 3) * Math.PI * 2;
    const blade = new MeshBuilder();
    const blV = box(blade, 0.54, 1.32, 0.08);
    blade.place({ x: 0, y: 0.78, z: 0, ry: 0.48 }, blV);
    blade.place({ rz: angle });
    b.append(blade);
  }
  paintSwatch(b, 0, 'bronze');
  return b.toMeshData();
}

/** Builds the balanced Tribal-class centerline rudder blade (rotates about Y at pivot). */
function buildTribalRudderMesh(): MeshData {
  const b = new MeshBuilder();
  const bladeV = box(b, 0.25, 2.15, 2.5);
  b.place({ x: 0, y: 0, z: -0.72 }, bladeV);
  paintSwatch(b, 0, 'hullRed');
  return b.toMeshData();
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
  buildTribalHull(slots, lod);
  buildTribalSuperstructure(slots, lod);

  // Two sharply differentiated raked elliptical funnels (wide tall No. 1, shorter slim No. 2).
  buildTribalFunnel(slots, TRIBAL_FUNNELS[0]!, true, lod);
  buildTribalFunnel(slots, TRIBAL_FUNNELS[1]!, false, lod);

  // Static barbettes for the four twin turrets (A, B, X, Y).
  for (const mount of TRIBAL_CLASS_DESTROYER_ARTILLERY.mounts) {
    const r = (mount.caliberMm ?? 120) <= 105 ? 1.4 : 1.75;
    buildTwinTurretBarbette(slots, mount.localZ, mount.baseHeightM, r, lod);
  }

  // Single midships quadruple 21-inch torpedo tube bank abaft No. 2 funnel.
  buildTribalTorpedoMount(slots, -14.8, tribalDeckY(-14.8), lod);

  // Tripod foremast with Type 286M radar, 1941 cut-down aft mainmast & aerial rigging.
  buildTribalMastsAndRigging(slots, lod);

  // Boats in davits, breakwater, windlass, anchors, Carley floats, ASW quarterdeck & guardrails.
  buildTribalDeckFittings(slots, lod);

  return finalizeLod(slots);
}

let cachedTribalModel: DestroyerModelData | null = null;

/** Builds (and caches) the deterministic procedural Royal Navy Tribal-class destroyer model. */
export function buildTribalModel(): DestroyerModelData {
  if (cachedTribalModel) return cachedTribalModel;
  const propData = buildTribalPropellerMesh();
  const rudderData = buildTribalRudderMesh();
  const animatedParts: readonly DestroyerAnimatedPart[] = [
    { id: 'propellerStbd', pivot: [2.25, -2.95, -49.8], material: 'palette', data: propData },
    { id: 'propellerPort', pivot: [-2.25, -2.95, -49.8], material: 'palette', data: propData },
    { id: 'rudder', pivot: [0, -2.65, -54.2], material: 'palette', data: rudderData },
  ];
  cachedTribalModel = {
    lods: [buildLod(0), buildLod(1), buildLod(2)],
    animatedParts,
    gunMounts: TRIBAL_CLASS_DESTROYER_ARTILLERY.mounts.map((m) =>
      buildTribalTurretPart(TRIBAL_CLASS_DESTROYER_ARTILLERY, m),
    ),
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
