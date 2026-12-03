import { ATLAS, boxUv, swatchUv, towerUv, type SwatchName } from './atlas.ts';
import {
  box,
  cap,
  cylinder,
  lathe,
  loft,
  MeshBuilder,
  tube,
  vec3,
  type Vec3,
} from './meshBuilder.ts';
import { BRIDGE_TOP_Y, deckYAt, smoothstep, TOWER } from './typeVIIC.ts';

/**
 * Plan outline of the main forward Turm 0 bridge tower at one height:
 * rounded bullet-nose front + twin cylindrical side-cheek fairings (air-intake /
 * exhaust blisters) + rounded aft shoulders.
 */
export interface PlanShape {
  readonly y: number;
  readonly front: number;
  readonly aft: number;
  readonly halfWidth: number;
  /** Extra outward bulge of the twin cylindrical side cheeks (metres). */
  readonly cheekBulge: number;
  readonly cheekCentreZ: number;
  readonly cheekHalfLen: number;
  readonly widest: number;
  readonly nFront: number;
  readonly nAft: number;
  readonly nSide: number;
}

const TOWER_DECK_Y = deckYAt(1.5);

/** Forward main bridge outer skin levels (deck -> bulwark top). */
export const TOWER_LEVELS: readonly PlanShape[] = [
  {
    y: TOWER_DECK_Y - 0.03,
    front: TOWER.baseFrontZ + 0.55,
    aft: TOWER.bulwarkAftZ,
    halfWidth: 1.28,
    cheekBulge: 0.28,
    cheekCentreZ: 1.42,
    cheekHalfLen: 0.96,
    widest: 0.44,
    nFront: 2.15,
    nAft: 2.35,
    nSide: 2.3,
  },
  {
    y: TOWER_DECK_Y + 0.14,
    front: 5.92,
    aft: TOWER.bulwarkAftZ + 0.02,
    halfWidth: 1.22,
    cheekBulge: 0.27,
    cheekCentreZ: 1.42,
    cheekHalfLen: 0.94,
    widest: 0.44,
    nFront: 2.12,
    nAft: 2.3,
    nSide: 2.3,
  },
  {
    y: TOWER.sprayDeflectorY - 0.06,
    front: 5.55,
    aft: TOWER.bulwarkAftZ + 0.05,
    halfWidth: 1.16,
    cheekBulge: 0.25,
    cheekCentreZ: 1.42,
    cheekHalfLen: 0.92,
    widest: 0.44,
    nFront: 2.08,
    nAft: 2.22,
    nSide: 2.25,
  },
  {
    y: TOWER.floorY,
    front: 5.46,
    aft: TOWER.bulwarkAftZ + 0.07,
    halfWidth: 1.13,
    cheekBulge: 0.23,
    cheekCentreZ: 1.42,
    cheekHalfLen: 0.9,
    widest: 0.44,
    nFront: 2.05,
    nAft: 2.16,
    nSide: 2.22,
  },
  {
    y: 4.15,
    front: 5.39,
    aft: TOWER.bulwarkAftZ + 0.09,
    halfWidth: 1.11,
    cheekBulge: 0.21,
    cheekCentreZ: 1.42,
    cheekHalfLen: 0.88,
    widest: 0.44,
    nFront: 2.02,
    nAft: 2.12,
    nSide: 2.2,
  },
];

/** Upper bridge bulwark levels (floor -> rim top). */
export const BULWARK_LEVELS: readonly PlanShape[] = [
  TOWER_LEVELS[3]!,
  TOWER_LEVELS[4]!,
  {
    y: BRIDGE_TOP_Y,
    front: TOWER.topFrontZ,
    aft: TOWER.bulwarkAftZ + 0.12,
    halfWidth: 1.08,
    cheekBulge: 0.2,
    cheekCentreZ: 1.42,
    cheekHalfLen: 0.86,
    widest: 0.44,
    nFront: 2.0,
    nAft: 2.08,
    nSide: 2.18,
  },
];

const BULWARK_THICKNESS_M = 0.085;
const WALKTHROUGH_HALF_W = 0.4;

/** Smoothly evaluates a point on the Turm 0 bridge plan outline for angle `phi` (0 = bow, PI = aft). */
export function planPoint(shape: PlanShape, phi: number): { x: number; z: number } {
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  const zc = shape.front - shape.widest * (shape.front - shape.aft);
  const len = c >= 0 ? shape.front - zc : zc - shape.aft;
  const n = c >= 0 ? shape.nFront : shape.nAft;
  const z = zc + Math.sign(c) * len * Math.pow(Math.abs(c), 2 / n);
  let x = shape.halfWidth * Math.sign(s) * Math.pow(Math.abs(s), 2 / shape.nSide);

  // Twin cylindrical side cheek fairings (prominent stepped side blisters on Turm 0).
  if (shape.cheekBulge > 0 && Math.abs(s) > 0.12) {
    const dz = Math.abs(z - shape.cheekCentreZ) / shape.cheekHalfLen;
    if (dz < 1) {
      // Rounded cylinder-drum profile with crisp shoulders.
      const axial = Math.pow(1 - dz * dz, 0.42);
      const lateral = smoothstep(0.15, 0.55, Math.abs(s));
      x += Math.sign(s) * shape.cheekBulge * axial * lateral;
    }
  }
  return { x, z };
}

function inset(shape: PlanShape, d: number): PlanShape {
  return {
    ...shape,
    front: shape.front - d,
    aft: shape.aft + d,
    halfWidth: Math.max(0.2, shape.halfWidth - d),
    cheekBulge: Math.max(0, shape.cheekBulge - d * 0.25),
  };
}

/** Starboard half-breadth of a plan shape at z (bisection on the starboard half). */
export function planHalfWidthAt(shape: PlanShape, z: number): number {
  let lo = 0;
  let hi = Math.PI;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (planPoint(shape, mid).z > z) lo = mid;
    else hi = mid;
  }
  return planPoint(shape, (lo + hi) / 2).x;
}

export interface TowerLod {
  readonly ringPoints: number;
  readonly deflectors: boolean;
  readonly interior: boolean;
  readonly details: boolean;
  readonly railings: boolean;
}

export const TOWER_LODS: readonly TowerLod[] = [
  { ringPoints: 96, deflectors: true, interior: true, details: true, railings: true },
  { ringPoints: 52, deflectors: true, interior: true, details: false, railings: true },
  { ringPoints: 26, deflectors: true, interior: false, details: false, railings: false },
  { ringPoints: 14, deflectors: false, interior: false, details: false, railings: false },
];

export interface TowerBuild {
  readonly paint: MeshBuilder;
  readonly wood: MeshBuilder;
  readonly palette: MeshBuilder;
}

/** Ring angles start at the aft centreline (PI) so the texture seam sits inside the walkthrough. */
function ringAngles(n: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < n; k++) out.push(Math.PI + (2 * Math.PI * k) / n);
  return out;
}

const ringAt = (shape: PlanShape, angles: readonly number[], y = shape.y): Vec3[] =>
  angles.map((a) => {
    const p = planPoint(shape, a);
    return vec3(p.x, y, p.z);
  });

/**
 * Angles forming the U-shaped bridge bulwark, leaving an open central walkthrough at
 * the rear (|x| < WALKTHROUGH_HALF_W and z < 1.1) leading onto the Wintergarten.
 */
function bulwarkIndices(angles: readonly number[]): number[] {
  const top = BULWARK_LEVELS[2]!;
  return angles
    .map((a, i) => [i, planPoint(top, a)] as const)
    .filter(([, p]) => p.z > 1.1 || Math.abs(p.x) >= WALKTHROUGH_HALF_W)
    .map(([i]) => i);
}

function swatch(b: MeshBuilder, first: number, name: SwatchName): void {
  const [su, sv] = swatchUv(name);
  b.mapUvs(
    (px, py, pz) => [
      su + Math.sin(px * 7.1 + pz * 3.3) * 0.025,
      sv + Math.cos(py * 6.7 + pz * 2.1) * 0.025,
    ],
    first,
  );
}

function uniquePoints(pts: readonly Vec3[]): Vec3[] {
  return pts.filter(
    (p, i) =>
      i === 0 || Math.hypot(p.x - pts[i - 1]!.x, p.y - pts[i - 1]!.y, p.z - pts[i - 1]!.z) > 1e-4,
  );
}

/**
 * Builds the detailed Type VIIC (Turm 0) conning tower:
 * - Forward bullet-nose bridge with twin cylindrical side cheek blisters
 * - Sleek aerodynamic bow magnetic-compass dome with side vent grille
 * - Mid-height spray deflector with hooded port/starboard nav lights
 * - Upper flared wind deflector + curved inner bow cowling slot + horizontal grab rails
 * - Narrow recessed aft spine with climbing rungs + cantilevered circular Wintergarten
 * - Outward-flaring conical Wintergarten basket railing, curved wood benches and flagstaff
 * - Detailed open bridge interior: wooden wall slats, UZO pedestal, brass compass repeater,
 *   conning hatch, periscope standards, shoulder ventilator grates and port lifebuoy.
 */
export function buildTower(lod: TowerLod): TowerBuild {
  const paint = new MeshBuilder();
  const wood = new MeshBuilder();
  const palette = new MeshBuilder();
  const n = lod.ringPoints;
  const angles = ringAngles(n);
  const u = (col: number): number => col / n;

  // 1. Main lower bridge fairing (closed ring from deck to bridge floor).
  const lowerLevels = TOWER_LEVELS.slice(0, 4);
  const lowerRings = lowerLevels.map((s) => ringAt(s, angles));
  const lowerFirst = loft(paint, lowerRings, {
    closed: true,
    uv: (_r, col, p) => towerUv(u(col), p.y),
  });
  paint.shade((_x, y) => (y < TOWER_DECK_Y + 0.28 ? 0.78 : 1), lowerFirst);

  // 2. Open bridge bulwark (outer skin up, rim over, inner skin down to bridge floor).
  const bIdx = bulwarkIndices(angles);
  const bAngles = bIdx.map((i) => angles[i]!);
  const outer = BULWARK_LEVELS.map((s) => ringAt(s, bAngles));
  const innerTop = ringAt(inset(BULWARK_LEVELS[2]!, BULWARK_THICKNESS_M), bAngles);
  const innerMid = ringAt(inset(BULWARK_LEVELS[1]!, BULWARK_THICKNESS_M), bAngles);
  const innerFloor = ringAt(
    inset(BULWARK_LEVELS[0]!, BULWARK_THICKNESS_M),
    bAngles,
    TOWER.floorY + 0.01,
  );
  const bulwarkRows = [
    outer[0]!,
    outer[1]!,
    outer[2]!,
    outer[2]!,
    innerTop,
    innerTop,
    innerMid,
    innerFloor,
  ];
  const interiorUv = boxUv(ATLAS.genericPaint, 8, 1.3);
  const bulwarkFirst = loft(paint, bulwarkRows, {
    uv: (row, col, p) =>
      row <= 2 ? towerUv(u(bIdx[col]!), p.y) : interiorUv(p.x, p.y, p.z, 1, 0, 0),
  });
  paint.shade((x, y, z) => {
    const inside =
      Math.abs(x) < planHalfWidthAt(BULWARK_LEVELS[1]!, z) - 0.04 && y < BRIDGE_TOP_Y - 0.02;
    return inside ? 0.52 + 0.42 * Math.min(1, (y - TOWER.floorY) / 1.5) : 1;
  }, bulwarkFirst);

  // Cap the two rear walkthrough cheeks of the bulwark.
  for (const col of [0, bAngles.length - 1]) {
    const pts = bulwarkRows.map((r) => r[col]!);
    cap(paint, uniquePoints(pts), vec3(0, 0, -1), (p) => interiorUv(p.x, p.y, p.z, 0, 0, 1));
  }

  // Bridge interior floor (dark wooden grating well inside the bulwark).
  const floorRing = ringAt(inset(TOWER_LEVELS[3]!, 0.06), angles, TOWER.floorY + 0.015);
  const floorFirst = cap(wood, floorRing, vec3(0, 1, 0), (p) => [p.x / 2 + 0.25, p.z / 2.5]);
  wood.shade(() => 0.68, floorFirst);

  // 3. Narrow recessed lower aft spine + cantilevered circular Wintergarten platform.
  buildAftSpineAndWintergarten(paint, palette, lod);

  // 4. Wind deflector, spray deflector, bow cowling and grab rails.
  if (lod.deflectors) {
    // Upper wind deflector flange around the top of the bridge bulwark.
    flange(paint, BULWARK_LEVELS[2]!, bAngles, BRIDGE_TOP_Y - 0.02, 0.16, 0.06, bIdx.map(u));
    // Forward curved inner cowling / wind-slot deck inside the bow of the bridge.
    if (lod.interior) buildBowCowling(paint, bAngles);

    // Mid-height spray deflector wrapping ONLY around the forward hull nose (stopping cleanly
    // right at the front of the twin cylindrical side cheeks, z >= 2.25).
    const sprayIdx = angles
      .map((a, i) => [i, planPoint(TOWER_LEVELS[2]!, a).z] as const)
      .filter(([, z]) => z >= 2.22)
      .map(([i]) => i);
    flange(
      paint,
      TOWER_LEVELS[2]!,
      sprayIdx.map((i) => angles[i]!),
      TOWER.sprayDeflectorY + 0.02,
      0.24,
      -0.045,
      sprayIdx.map(u),
    );
  }

  // 5. Aerodynamic forward magnetic compass fairing (present on LOD0–LOD2 for true silhouette).
  if (lod.deflectors) buildCompassFairing(paint, palette, lod.details);

  // 6. Bridge interior fittings (UZO, wooden wall slats, brass dial, hatch, periscope standards).
  if (lod.interior) buildBridgeInterior(paint, palette, wood, lod);

  // 7. Exterior fine details (hooded nav lights, grab rails, shoulder grates, lifebuoy, ladder rungs).
  if (lod.details) buildTowerDetails(paint, palette, angles);

  // 8. Flared conical Wintergarten basket railing, curved wood benches and angled flagstaff.
  if (lod.railings) buildWintergartenRailing(palette, lod.details);

  return { paint, wood, palette };
}

/**
 * Narrow recessed aft lower fairing ("boat tail") rising from the deck under the
 * large cantilevered circular Wintergarten deck, with under-deck support brackets.
 */
function buildAftSpineAndWintergarten(
  paint: MeshBuilder,
  palette: MeshBuilder,
  lod: TowerLod,
): void {
  const generic = boxUv(ATLAS.genericPaint, 7, 1.9);
  const dark = boxUv(ATLAS.darkPaint, 5, 0.7);
  const seg = lod.details ? 36 : lod.railings ? 22 : 12;

  // Narrow lower spine: sleek oval/capsule box from z = +0.65 back to z = -3.15,
  // half-width ~0.68 m at base tapering to 0.60 m under the Wintergarten (much narrower
  // than the 1.48 m radius circular Wintergarten above it!).
  const spineLevels: Array<{ y: number; front: number; aft: number; hw: number }> = [
    { y: TOWER_DECK_Y - 0.03, front: 0.95, aft: TOWER.baseAftZ, hw: 0.72 },
    { y: TOWER_DECK_Y + 0.35, front: 0.9, aft: TOWER.baseAftZ + 0.04, hw: 0.68 },
    { y: TOWER.platformY - 0.06, front: 0.85, aft: TOWER.baseAftZ + 0.16, hw: 0.62 },
  ];
  const spineAngles = ringAngles(seg);
  const spineRings = spineLevels.map((lv) =>
    spineAngles.map((a) => {
      const c = Math.cos(a);
      const s = Math.sin(a);
      const zMid = (lv.front + lv.aft) * 0.5;
      const halfL = (lv.front - lv.aft) * 0.5;
      // Boxy-rounded sides with semicircular aft end.
      const nZ = c >= 0 ? 3.0 : 2.2;
      const z = zMid + Math.sign(c) * halfL * Math.pow(Math.abs(c), 2 / nZ);
      const x = lv.hw * Math.sign(s) * Math.pow(Math.abs(s), 2 / 2.6);
      return vec3(x, lv.y, z);
    }),
  );
  const spineFirst = loft(paint, spineRings, {
    closed: true,
    uv: (_r, col, p) => towerUv(col / seg, p.y),
  });
  paint.shade((_x, y) => (y < TOWER_DECK_Y + 0.3 ? 0.74 : 0.9), spineFirst);
  // Top cap of the spine beneath the Wintergarten.
  cap(paint, spineRings[2]!, vec3(0, 1, 0), (p) => dark(p.x, p.y, p.z, 0, 1, 0));

  // Transition bridge walkway deck connecting the bridge aft walkthrough (z ~ 0.4)
  // smoothly into the circular Wintergarten platform (z = -1.65, radius 1.48).
  const pY = TOWER.platformY;
  const pR = TOWER.platformRadius;
  const pZ = TOWER.platformCentreZ;
  const rimThick = 0.075;

  // Outer circular cantilevered deck plate + beveled rim.
  const deckFirst = cylinder(paint, pR, pY - rimThick, pY, seg);
  paint.place({ z: pZ }, deckFirst);
  paint.mapUvs(generic, deckFirst);

  // Raised steel coaming ring around the edge of the Wintergarten.
  const rimPts: Vec3[] = [];
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    rimPts.push(vec3(Math.sin(a) * (pR - 0.02), pY + 0.025, pZ + Math.cos(a) * (pR - 0.02)));
  }
  const rimFirst = tube(paint, rimPts, 0.032, lod.details ? 6 : 4);
  paint.mapUvs(generic, rimFirst);

  // Perforated dark steel grating top disk on the Wintergarten (slightly proud of the rim base).
  const grateFirst = cylinder(palette, pR - 0.04, pY - 0.005, pY + 0.015, seg);
  palette.place({ z: pZ }, grateFirst);
  swatch(palette, grateFirst, 'gratingDark');

  // Bridge-to-Wintergarten connecting deck ramp / threshold floor.
  const bridgeRamp = box(palette, 1.45, 0.06, 1.35);
  palette.place({ y: pY - 0.01, z: 0.0 }, bridgeRamp);
  swatch(palette, bridgeRamp, 'gratingDark');

  // Swept sloped transition side fairings descending from aft bridge shoulders to Wintergarten deck.
  for (const side of [1, -1]) {
    const f0 = box(paint, 0.14, 0.72, 0.95, 0.03, 1);
    paint.place({ x: side * 0.74, y: pY + 0.34, z: 0.25, rx: 0.58 }, f0);
    paint.mapUvs(generic, f0);
  }

  // Concentric & radial grating ribs on LOD0 for crisp visual detail from top-down angles.
  if (lod.details) {
    for (const r of [0.55, 0.98, 1.34]) {
      const ring: Vec3[] = [];
      for (let i = 0; i <= 28; i++) {
        const a = (i / 28) * Math.PI * 2;
        ring.push(vec3(Math.sin(a) * r, pY + 0.02, pZ + Math.cos(a) * r));
      }
      const rf = tube(palette, ring, 0.012, 4);
      swatch(palette, rf, 'greyPaint');
    }
    // Under-deck cantilevered support ribs linking the circular platform edge back to the narrow spine.
    for (const angDeg of [-145, -110, -75, 75, 110, 145, 180]) {
      const a = (angDeg * Math.PI) / 180;
      const sx = Math.sin(a);
      const cz = Math.cos(a);
      const outerPt = vec3(sx * (pR - 0.08), pY - rimThick, pZ + cz * (pR - 0.08));
      const innerPt = vec3(sx * 0.58, pY - 0.42, pZ + cz * 0.72);
      const bf = tube(paint, [outerPt, innerPt], 0.035, 5, true);
      paint.mapUvs(generic, bf);
      paint.shade(() => 0.65, bf);
    }
  }
}

/**
 * Sleek aerodynamic teardrop/bullet magnetic compass fairing at the forward foot of
 * the tower (hugging the deck cleanly, with base weld flange and side vent grille).
 */
function buildCompassFairing(paint: MeshBuilder, palette: MeshBuilder, detailed: boolean): void {
  const generic = boxUv(ATLAS.genericPaint, 5, 2.3);
  const baseZ = TOWER.baseFrontZ - 0.12;
  const noseLen = 1.55;
  const maxHW = 0.64;
  const maxH = 0.72;
  const zSteps = detailed ? 14 : 6;
  const arcSteps = detailed ? 18 : 8;

  const rings: Vec3[][] = [];
  for (let iz = 0; iz <= zSteps; iz++) {
    const t = iz / zSteps; // 0 = rear join at tower, 1 = rounded nose tip
    const z = baseZ + t * noseLen;
    // Smooth elliptical bullet profile along length.
    const profile = Math.pow(Math.max(0.002, 1 - t * t), 0.58);
    const hw = maxHW * profile;
    const h = maxH * Math.pow(Math.max(0.002, 1 - t * t), 0.5);
    const ring: Vec3[] = [];
    for (let ia = 0; ia <= arcSteps; ia++) {
      // Semicircle from port deck edge over top to starboard deck edge.
      const a = (ia / arcSteps) * Math.PI;
      const x = -Math.cos(a) * hw;
      const y = TOWER_DECK_Y + Math.sin(a) * h;
      ring.push(vec3(x, y, z));
    }
    rings.push(ring);
  }
  const first = loft(paint, rings, {
    flip: true,
    uv: (_r, _c, p) => generic(p.x, p.y, p.z, 0, 1, 0),
  });
  paint.shade((_x, y) => (y < TOWER_DECK_Y + 0.14 ? 0.78 : 1), first);

  // Subtle flush horizontal louvered inspection vent on the compass fairing flanks (LOD0).
  if (detailed) {
    for (const side of [1, -1]) {
      const vz = baseZ + 0.62;
      const vy = TOWER_DECK_Y + 0.24;
      const vx = side * 0.545;
      const vf = box(palette, 0.02, 0.095, 0.24);
      palette.place({ x: vx, y: vy, z: vz, ry: side * -0.22 }, vf);
      swatch(palette, vf, 'blackPaint');
      for (const dy of [-0.024, 0.024]) {
        const slat = box(paint, 0.032, 0.014, 0.245);
        paint.place({ x: vx + side * 0.004, y: vy + dy, z: vz, ry: side * -0.22 }, slat);
        paint.mapUvs(generic, slat);
      }
    }
  }
}

/**
 * Curved inner bow cowling shelf and recessed air-deflector slot inside the front of
 * the bridge (matches the curved forward upper deck lip in the reference photo).
 */
function buildBowCowling(paint: MeshBuilder, bAngles: readonly number[]): void {
  const topOuter = inset(BULWARK_LEVELS[2]!, BULWARK_THICKNESS_M);
  const bowAngles = bAngles.filter((a) => planPoint(topOuter, a).z >= 4.1);
  if (bowAngles.length < 3) return;
  const innerLip = inset(topOuter, 0.32);
  const yTop = BRIDGE_TOP_Y - 0.14;
  const rowOut = ringAt(topOuter, bowAngles, yTop);
  const rowIn = ringAt(innerLip, bowAngles, yTop - 0.02);
  const rowDrop = ringAt(innerLip, bowAngles, yTop - 0.24);
  const generic = boxUv(ATLAS.genericPaint, 6, 0.9);
  const first = loft(paint, [rowOut, rowIn, rowDrop], {
    uv: (_r, _c, p) => generic(p.x, p.y, p.z, 0, 1, 0),
  });
  paint.shade(() => 0.72, first);
}

/**
 * Flange along an outline (open curve): leaves the wall at `y`, reaches `out` metres
 * outward and `rise` metres up (negative = down), 2.5 cm thick.
 */
function flange(
  paint: MeshBuilder,
  shape: PlanShape,
  angles: readonly number[],
  y: number,
  out: number,
  rise: number,
  us: readonly number[],
): void {
  const profile: Array<[number, number]> = [
    [0, 0],
    [out * 0.45, rise * 0.6],
    [out, rise],
    [out, rise - 0.028],
    [out * 0.45, rise * 0.6 - 0.032],
    [0, -0.055],
  ];
  const base = angles.map((a) => {
    const p = planPoint(shape, a);
    const q = planPoint(shape, a + 0.002);
    const tx = q.x - p.x;
    const tz = q.z - p.z;
    const len = Math.hypot(tx, tz) || 1;
    return { x: p.x, z: p.z, nx: -tz / len, nz: tx / len };
  });
  const rows = profile.map(([o, dy]) =>
    base.map((b) => vec3(b.x + b.nx * o, y + dy, b.z + b.nz * o)),
  );
  loft(paint, rows, { flip: true, uv: (_r, col, p) => towerUv(us[col] ?? 0, p.y) });
}

/**
 * Open bridge interior: slatted wooden inner wall lining, UZO armored pedestal,
 * port-forward DF/mast pipe, brass compass repeater dial, conning hatch,
 * aft attack periscope armored standard and shoulder ventilator grates.
 */
function buildBridgeInterior(
  paint: MeshBuilder,
  palette: MeshBuilder,
  wood: MeshBuilder,
  lod: TowerLod,
): void {
  const seg = lod.details ? 20 : 10;
  const generic = boxUv(ATLAS.genericPaint, 6, 0.4);
  const floor = TOWER.floorY;

  // 1. Armored UZO pedestal column (prominent stepped cylinder in forward bridge center).
  let first = lathe(
    paint,
    [
      [0.29, floor],
      [0.27, floor + 0.08],
      [0.22, floor + 0.14],
      [0.2, floor + 0.72],
      [0.24, floor + 0.77],
      [0.24, floor + 0.88],
      [0.19, floor + 0.94],
      [0.17, floor + 1.15],
      [0.12, floor + 1.24],
      [0, floor + 1.25],
    ],
    seg,
  );
  paint.place({ z: TOWER.uzoZ }, first);
  paint.mapUvs(generic, first);

  // UZO binocular head & ring collar atop the pedestal.
  first = cylinder(palette, 0.15, floor + 1.22, floor + 1.32, 12);
  palette.place({ z: TOWER.uzoZ }, first);
  swatch(palette, first, 'greyPaint');
  first = box(palette, 0.28, 0.11, 0.16, 0.03, 1);
  palette.place({ y: floor + 1.36, z: TOWER.uzoZ + 0.02 }, first);
  swatch(palette, first, 'blackPaint');

  // 2. Port-forward retractable DF / voice-mast pipe inside the forward bridge bow.
  first = cylinder(paint, 0.055, floor, BRIDGE_TOP_Y + 0.18, 10);
  paint.place({ x: -0.52, z: 4.52 }, first);
  paint.mapUvs(generic, first);
  first = cylinder(paint, 0.11, floor + 0.72, floor + 0.88, 10);
  paint.place({ x: -0.52, z: 4.52 }, first);
  paint.mapUvs(generic, first);

  // 3. Conning tower hatch (raised circular coaming in the bridge deck).
  first = cylinder(paint, 0.42, floor, floor + 0.16, seg);
  paint.place({ z: TOWER.hatchZ }, first);
  paint.mapUvs(generic, first);
  first = cylinder(palette, 0.35, floor + 0.15, floor + 0.17, seg);
  palette.place({ z: TOWER.hatchZ }, first);
  swatch(palette, first, 'blackPaint');

  // 4. Aft Attack Periscope armored standard (sculpted housing at rear bridge well).
  first = lathe(
    paint,
    [
      [0.34, floor],
      [0.32, floor + 0.28],
      [0.24, floor + 1.05],
      [0.2, 4.78],
      [0.18, 5.05],
      [0, 5.06],
    ],
    seg,
  );
  paint.place({ z: TOWER.attackPeriscopeZ }, first);
  paint.mapUvs(generic, first);

  // Retracted Sky Periscope low armored housing collar (just forward of attack periscope).
  first = lathe(
    paint,
    [
      [0.24, floor],
      [0.22, floor + 0.2],
      [0.18, floor + 0.95],
      [0.16, 4.45],
      [0, 4.46],
    ],
    seg,
  );
  paint.place({ z: TOWER.skyPeriscopeZ }, first);
  paint.mapUvs(generic, first);

  // 5. Iconic Brass Target Bearing Repeater / Steering Compass Wheel (starboard-mid interior).
  first = box(paint, 0.24, 0.08, 0.14);
  paint.place({ x: 0.74, y: 4.02, z: 2.38 }, first);
  paint.mapUvs(generic, first);
  const compassRing: Vec3[] = [];
  for (let i = 0; i <= 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    compassRing.push(vec3(0.56 + Math.cos(a) * 0.17, 4.18, 2.38 + Math.sin(a) * 0.17));
  }
  first = tube(palette, compassRing, 0.032, 8);
  swatch(palette, first, 'brass');
  first = cylinder(palette, 0.145, 4.14, 4.17, 14);
  palette.place({ x: 0.56, z: 2.38 }, first);
  swatch(palette, first, 'blackPaint');
  for (const ang of [0, Math.PI / 2]) {
    first = box(palette, 0.28, 0.022, 0.022);
    palette.place({ x: 0.56, y: 4.185, z: 2.38, ry: ang }, first);
    swatch(palette, first, 'brass');
  }

  // 6. Perforated steel ventilator shoulder grates on the aft bridge bulwark top corners.
  for (const side of [1, -1]) {
    first = box(palette, 0.36, 0.07, 0.62, 0.015, 1);
    palette.place({ x: side * 0.82, y: BRIDGE_TOP_Y - 0.02, z: 1.05 }, first);
    swatch(palette, first, 'gratingDark');
  }

  // 7. Inner bridge wall vertical wooden slats (properly inset INSIDE the inner bulwark wall
  //    so they NEVER poke through the outer hull!).
  if (lod.details) {
    const innerWall = inset(BULWARK_LEVELS[1]!, BULWARK_THICKNESS_M + 0.055);
    for (let i = 0; i < 34; i++) {
      // Sweep around the forward and side inner walls (skip aft walkthrough).
      const a = -2.15 + (i / 33) * 4.3;
      const p = planPoint(innerWall, a);
      const q = planPoint(innerWall, a + 0.02);
      const yaw = Math.atan2(q.x - p.x, q.z - p.z);
      first = box(wood, 0.025, 0.85, 0.055);
      wood.place({ x: p.x, y: floor + 0.62, z: p.z, ry: yaw }, first);
    }
    // Inner coping pipe along the forward top inside edge.
    const copingShape = inset(BULWARK_LEVELS[2]!, BULWARK_THICKNESS_M + 0.03);
    const coping: Vec3[] = [];
    for (let a = -1.6; a <= 1.601; a += 0.1) {
      const p = planPoint(copingShape, a);
      coping.push(vec3(p.x, BRIDGE_TOP_Y - 0.04, p.z));
    }
    first = tube(paint, coping, 0.022, 6);
    paint.mapUvs(generic, first);
  }
}

/**
 * Exterior details of Turm 0:
 * - Hooded navigation lights seated cleanly ON TOP of the spray deflector
 * - Two curved horizontal grab-rails on the forward bridge flank
 * - Side access hatch panel, port red-orange lifebuoy with canvas straps
 * - Recessed vertical climbing ladder footholds behind the side cheek leading to Wintergarten
 * - Rear navigation light and forward jumping-wire shackles.
 */
function buildTowerDetails(
  paint: MeshBuilder,
  palette: MeshBuilder,
  angles: readonly number[],
): void {
  const generic = boxUv(ATLAS.genericPaint, 6, 2.1);

  // 1. Two curved horizontal grab-rails wrapping the forward outer wall between deflectors.
  const railShape = TOWER_LEVELS[3]!;
  const frontAngles = angles.filter((a) => planPoint(railShape, a).z >= 2.38);
  for (const ry of [3.58, 4.18]) {
    for (const side of [1, -1]) {
      const sidePts = frontAngles
        .map((a) => planPoint(railShape, a))
        .filter((p) => p.x * side > 0.18)
        .sort((p, q) => q.z - p.z)
        .map((p) => vec3(p.x + side * 0.035, ry, p.z + 0.02));
      if (sidePts.length >= 2) {
        const rf = tube(paint, sidePts, 0.02, 5, true);
        paint.mapUvs(generic, rf);
      }
    }
  }

  for (const side of [1, -1]) {
    // 2. Navigation light seated directly ON TOP of the spray deflector, tucked against
    //    the front shoulder of the cylindrical side cheek bulge, with curved top hood!
    const lz = 2.36;
    const lx = side * (planHalfWidthAt(TOWER_LEVELS[2]!, lz) + 0.11);
    const ly = TOWER.sprayDeflectorY + 0.02;
    // Lower housing base.
    let first = cylinder(paint, 0.075, ly, ly + 0.04, 10);
    paint.place({ x: lx, z: lz }, first);
    paint.mapUvs(generic, first);
    // Coloured glass lens cylinder (red port, green starboard).
    first = cylinder(palette, 0.055, ly + 0.04, ly + 0.15, 10);
    palette.place({ x: lx, z: lz }, first);
    swatch(palette, first, side > 0 ? 'lensGreen' : 'lensRed');
    // Curved overhanging half-round metal hood on top of the nav light.
    first = cylinder(paint, 0.095, ly + 0.15, ly + 0.19, 10);
    paint.place({ x: lx, z: lz }, first);
    paint.mapUvs(generic, first);
    first = box(paint, 0.16, 0.19, 0.1, 0.02, 1);
    paint.place({ x: lx - side * 0.04, y: ly + 0.095, z: lz - 0.06 }, first);
    paint.mapUvs(generic, first);

    // 3. Lower forward side inspection hatch frame near the deck.
    const hz = 3.72;
    const hx = side * (planHalfWidthAt(TOWER_LEVELS[1]!, hz) + 0.015);
    first = box(paint, 0.025, 0.44, 0.34);
    paint.place({ x: hx, y: TOWER_DECK_Y + 0.38, z: hz, ry: side * -0.14 }, first);
    paint.mapUvs(generic, first);
    paint.shade(() => 0.78, first);

    // 4. Individual small recessed climbing footholds (Trittstufen) & slim rungs along the
    //    tapered aft spine leading up to the Wintergarten (never a solid black slab).
    const ladderZ = -0.12;
    const spineWallX = (y: number): number => {
      const y0 = TOWER_DECK_Y - 0.03;
      const y1 = TOWER_DECK_Y + 0.35;
      const y2 = TOWER.platformY - 0.06;
      const hw =
        y <= y1
          ? 0.72 + ((y - y0) / (y1 - y0)) * (0.68 - 0.72)
          : 0.68 + ((y - y1) / (y2 - y1)) * (0.62 - 0.68);
      return hw * 0.982;
    };
    for (let r = 0; r < 4; r++) {
      const ry = TOWER_DECK_Y + 0.36 + r * 0.38;
      const wx = side * spineWallX(ry);
      // Small recessed dark foothold pocket flush with the grey steel spine plating.
      first = box(palette, 0.016, 0.085, 0.22);
      palette.place({ x: wx + side * 0.002, y: ry + 0.025, z: ladderZ }, first);
      swatch(palette, first, 'blackPaint');
      // Slim painted steel step bar across the foothold.
      first = tube(
        palette,
        [
          vec3(wx - side * 0.005, ry - 0.01, ladderZ - 0.12),
          vec3(wx + side * 0.055, ry - 0.01, ladderZ - 0.1),
          vec3(wx + side * 0.055, ry - 0.01, ladderZ + 0.1),
          vec3(wx - side * 0.005, ry - 0.01, ladderZ + 0.12),
        ],
        0.012,
        5,
      );
      swatch(palette, first, 'greyPaint');
    }

    // 5. Forward jumping-wire corner shackle brackets at the top bow corners of the bridge.
    const shackleZ = 5.05;
    const shackleX = side * (planHalfWidthAt(BULWARK_LEVELS[2]!, shackleZ) + 0.04);
    first = box(paint, 0.05, 0.14, 0.1, 0.01, 1);
    paint.place({ x: shackleX, y: BRIDGE_TOP_Y + 0.03, z: shackleZ }, first);
    paint.mapUvs(generic, first);
  }

  // 6. Iconic red-orange ring lifebuoy mounted vertically on the aft port cheek (matching reference).
  const buoyX = -(planHalfWidthAt(TOWER_LEVELS[3]!, 0.78) + 0.04);
  const buoyY = 3.55;
  const buoyZ = 0.78;
  const buoyPts: Vec3[] = [];
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    buoyPts.push(vec3(buoyX, buoyY + Math.cos(a) * 0.25, buoyZ + Math.sin(a) * 0.25));
  }
  let first = tube(palette, buoyPts, 0.058, 8);
  swatch(palette, first, 'lifebuoyOrange');
  // Four white canvas securing bands around the lifebuoy ring.
  for (const ang of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
    first = box(palette, 0.13, 0.06, 0.06, 0.01, 1);
    palette.place(
      { x: buoyX, y: buoyY + Math.cos(ang) * 0.25, z: buoyZ + Math.sin(ang) * 0.25 },
      first,
    );
    swatch(palette, first, 'canvasWhite');
  }

  // 7. Rear stern navigation light housing under the aft edge of the Wintergarten.
  first = box(paint, 0.18, 0.18, 0.14, 0.025, 1);
  paint.place(
    { y: TOWER.platformY - 0.18, z: TOWER.platformCentreZ - TOWER.platformRadius + 0.02 },
    first,
  );
  paint.mapUvs(generic, first);
}

/**
 * Outward-flaring conical Wintergarten basket railing (3 horizontal rings + leaning
 * stanchions + forward S-curve joins to the bridge bulwark), curved weathered wooden
 * bench seats and the aft angled whip flagstaff.
 */
function buildWintergartenRailing(palette: MeshBuilder, detailed: boolean): void {
  const seg = detailed ? 6 : 4;
  const pZ = TOWER.platformCentreZ;
  const pY = TOWER.platformY;
  const rBot = TOWER.platformRadius - 0.03;
  const rMid = rBot + 0.18;
  const rTop = rBot + 0.36;
  const yBot = pY + 0.03;
  const yMid = pY + 0.56;
  const yTop = pY + 1.08;

  // Sweep around the circular Wintergarten from port bridge shoulder (-0.52 rad from +Z)
  // around the stern (PI) to starboard bridge shoulder (+0.52 rad from +Z).
  // Angle 0 = +Z (toward bridge), PI = -Z (stern).
  const arcStart = 0.62;
  const arcEnd = Math.PI * 2 - 0.62;
  const steps = detailed ? 32 : 16;

  const ringCurve = (radius: number, y: number): Vec3[] => {
    const pts: Vec3[] = [];
    for (let i = 0; i <= steps; i++) {
      const a = arcStart + ((arcEnd - arcStart) * i) / steps;
      pts.push(vec3(Math.sin(a) * radius, y, pZ + Math.cos(a) * radius));
    }
    return pts;
  };

  let first = tube(palette, ringCurve(rTop, yTop), 0.024, seg);
  swatch(palette, first, 'greyPaint');
  first = tube(palette, ringCurve(rMid, yMid), 0.017, seg);
  swatch(palette, first, 'greyPaint');
  first = tube(palette, ringCurve(rBot + 0.05, yBot + 0.14), 0.014, seg);
  swatch(palette, first, 'greyPaint');

  // Outward-leaning stanchions around the circular Wintergarten basket.
  const stanchions = detailed ? 11 : 7;
  for (let i = 0; i < stanchions; i++) {
    const a = arcStart + ((arcEnd - arcStart) * i) / (stanchions - 1);
    const sx = Math.sin(a);
    const cz = Math.cos(a);
    first = tube(
      palette,
      [vec3(sx * rBot, yBot, pZ + cz * rBot), vec3(sx * rTop, yTop, pZ + cz * rTop)],
      0.018,
      seg,
      true,
    );
    swatch(palette, first, 'greyPaint');
  }

  // Sleek curved forward transition rails joining the flared Wintergarten top rail
  // upward into the rear upper corners of the bridge bulwark!
  for (const side of [1, -1]) {
    const aEnd = side > 0 ? arcStart : arcEnd;
    const startPt = vec3(Math.sin(aEnd) * rTop, yTop, pZ + Math.cos(aEnd) * rTop);
    const midPt = vec3(side * 1.18, yTop + 0.25, 0.05);
    const bridgePt = vec3(side * 1.12, BRIDGE_TOP_Y - 0.08, 0.58);
    first = tube(palette, [startPt, midPt, bridgePt], 0.022, seg, true);
    swatch(palette, first, 'greyPaint');
  }

  // Curved weathered wooden bench seats mounted along the port and starboard arcs inside the rail.
  if (detailed) {
    for (const side of [1, -1]) {
      const seatSegs = 8;
      const a0 = side > 0 ? 1.05 : Math.PI * 2 - 2.35;
      const a1 = side > 0 ? 2.35 : Math.PI * 2 - 1.05;
      const seatR = rMid - 0.16;
      const seatY = yMid - 0.04;
      for (let i = 0; i < seatSegs; i++) {
        const am = a0 + ((a1 - a0) * (i + 0.5)) / seatSegs;
        const arcLen = ((a1 - a0) / seatSegs) * seatR + 0.02;
        first = box(palette, 0.24, 0.042, arcLen, 0.008, 1);
        palette.place(
          { x: Math.sin(am) * seatR, y: seatY, z: pZ + Math.cos(am) * seatR, ry: am },
          first,
        );
        swatch(palette, first, 'benchWood');
      }
    }
  }

  // Aft angled flagstaff / whip aerial pole leaning cleanly aft from the rear Wintergarten rail.
  const staffAngle = Math.PI - 0.32;
  const staffBase = vec3(Math.sin(staffAngle) * rBot, pY + 0.05, pZ + Math.cos(staffAngle) * rBot);
  const staffMid = vec3(Math.sin(staffAngle) * rTop, yTop, pZ + Math.cos(staffAngle) * rTop);
  const staffTip = vec3(staffMid.x + Math.sin(staffAngle) * 0.45, yTop + 1.55, staffMid.z - 0.95);
  first = tube(
    palette,
    [staffBase, staffMid, staffTip],
    (i) => [0.024, 0.02, 0.011][i]!,
    seg,
    true,
  );
  swatch(palette, first, 'greyPaint');
}

/** Jumping-wire attachment points on the bridge (twin-fork bow + twin aft corners). */
export const JUMPING_WIRE_TOWER_FORE = vec3(0, BRIDGE_TOP_Y + 0.14, TOWER.topFrontZ + 0.12);
export const JUMPING_WIRE_TOWER_FORE_HALF_SPREAD = 0.86;
export const JUMPING_WIRE_TOWER_FORE_Z = 5.05;
export const JUMPING_WIRE_TOWER_AFT_HALF_SPREAD = 1.12;
export const JUMPING_WIRE_TOWER_AFT_Z = 0.65;
export const JUMPING_WIRE_TOWER_AFT_Y = BRIDGE_TOP_Y - 0.06;

/** Exact coordinates of the port/starboard hooded nav lights and stern light for emissive glow. */
export function towerNavLightPositions(): ReadonlyArray<{
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}> {
  const lz = 2.36;
  const hw = planHalfWidthAt(TOWER_LEVELS[2]!, lz) + 0.11;
  const ly = TOWER.sprayDeflectorY + 0.115;
  return [
    { name: 'navLightStbd', x: hw, y: ly, z: lz + 0.02 },
    { name: 'navLightPort', x: -hw, y: ly, z: lz + 0.02 },
    {
      name: 'navLightStern',
      x: 0,
      y: TOWER.platformY - 0.18,
      z: TOWER.platformCentreZ - TOWER.platformRadius - 0.055,
    },
  ];
}
