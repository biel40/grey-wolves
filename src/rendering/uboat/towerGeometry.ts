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
import { BRIDGE_TOP_Y, deckYAt, TOWER } from './typeVIIC.ts';

/** Plan outline of the tower at one height (superellipse halves fore and aft of `widest`). */
export interface PlanShape {
  readonly y: number;
  readonly front: number;
  readonly aft: number;
  readonly halfWidth: number;
  /** Fraction of the length, from the front, where the outline is widest. */
  readonly widest: number;
  readonly nFront: number;
  readonly nAft: number;
  readonly nSide: number;
}

const TOWER_DECK_Y = deckYAt(1.5);

/** Outer skin levels, deck -> floor (Turm 0; proportions estimated from photographs). */
export const TOWER_LEVELS: readonly PlanShape[] = [
  {
    y: TOWER_DECK_Y - 0.02,
    front: TOWER.baseFrontZ,
    aft: TOWER.baseAftZ,
    halfWidth: TOWER.baseHalfWidth,
    widest: 0.42,
    nFront: 2.2,
    nAft: 2.4,
    nSide: 2.6,
  },
  {
    y: TOWER_DECK_Y + 0.12,
    front: 5.93,
    aft: -2.93,
    halfWidth: 1.53,
    widest: 0.42,
    nFront: 2.15,
    nAft: 2.3,
    nSide: 2.6,
  },
  {
    y: TOWER_DECK_Y + 0.32,
    front: 5.84,
    aft: -2.84,
    halfWidth: 1.49,
    widest: 0.42,
    nFront: 2.1,
    nAft: 2.25,
    nSide: 2.6,
  },
  {
    y: TOWER.sprayDeflectorY - 0.08,
    front: 5.62,
    aft: -2.55,
    halfWidth: 1.43,
    widest: 0.42,
    nFront: 2.05,
    nAft: 2.2,
    nSide: 2.55,
  },
  {
    y: TOWER.floorY,
    front: 5.48,
    aft: -2.25,
    halfWidth: 1.34,
    widest: 0.42,
    nFront: 2.0,
    nAft: 2.1,
    nSide: 2.5,
  },
];

/** Bulwark (front and sides only; the platform aft of it has a railing). */
export const BULWARK_LEVELS: readonly PlanShape[] = [
  TOWER_LEVELS[TOWER_LEVELS.length - 1]!,
  {
    y: 4.05,
    front: 5.38,
    aft: -2.2,
    halfWidth: 1.3,
    widest: 0.42,
    nFront: 2.0,
    nAft: 2.1,
    nSide: 2.5,
  },
  {
    y: BRIDGE_TOP_Y,
    front: TOWER.topFrontZ,
    aft: -2.1,
    halfWidth: TOWER.topHalfWidth,
    widest: 0.42,
    nFront: 2.0,
    nAft: 2.1,
    nSide: 2.5,
  },
];

const BULWARK_THICKNESS_M = 0.06;

export function planPoint(shape: PlanShape, phi: number): { x: number; z: number } {
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  const zc = shape.front - shape.widest * (shape.front - shape.aft);
  const len = c >= 0 ? shape.front - zc : zc - shape.aft;
  const n = c >= 0 ? shape.nFront : shape.nAft;
  return {
    x: shape.halfWidth * Math.sign(s) * Math.pow(Math.abs(s), 2 / shape.nSide),
    z: zc + Math.sign(c) * len * Math.pow(Math.abs(c), 2 / n),
  };
}

function inset(shape: PlanShape, d: number): PlanShape {
  return { ...shape, front: shape.front - d, aft: shape.aft + d, halfWidth: shape.halfWidth - d };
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
  { ringPoints: 88, deflectors: true, interior: true, details: true, railings: true },
  { ringPoints: 48, deflectors: true, interior: true, details: false, railings: true },
  { ringPoints: 24, deflectors: true, interior: false, details: false, railings: false },
  { ringPoints: 12, deflectors: false, interior: false, details: false, railings: false },
];

export interface TowerBuild {
  readonly paint: MeshBuilder;
  readonly wood: MeshBuilder;
  readonly palette: MeshBuilder;
}

/** Ring angles start at the aft tip so the texture seam is hidden at the back. */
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

/** Indices of ring angles inside the bulwark (front and sides down to bulwarkAftZ). */
function bulwarkRange(angles: readonly number[]): number[] {
  const floor = TOWER_LEVELS[TOWER_LEVELS.length - 1]!;
  return angles
    .map((a, i) => [i, planPoint(floor, a).z] as const)
    .filter(([, z]) => z >= TOWER.bulwarkAftZ)
    .map(([i]) => i);
}

export function buildTower(lod: TowerLod): TowerBuild {
  const paint = new MeshBuilder();
  const wood = new MeshBuilder();
  const palette = new MeshBuilder();
  const n = lod.ringPoints;
  const angles = ringAngles(n);
  const u = (col: number): number => col / n;

  // Lower skin, closed around the plan outline.
  const lowerRings = TOWER_LEVELS.map((s) => ringAt(s, angles));
  const lowerFirst = loft(paint, lowerRings, {
    closed: true,
    uv: (_r, col, p) => towerUv(u(col), p.y),
  });
  // Rust-prone, water-slapped foot of the tower is a little darker (baked occlusion).
  paint.shade((_x, y) => (y < TOWER_DECK_Y + 0.25 ? 0.8 : 1), lowerFirst);

  // Bulwark: outer skin up, rim, inner skin down; one strip so the rim stays closed.
  const idx = bulwarkRange(angles);
  const bAngles = idx.map((i) => angles[i]!);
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
  const interiorUv = boxUv(ATLAS.genericPaint, 9, 1.3);
  const bulwarkFirst = loft(paint, bulwarkRows, {
    uv: (row, col, p) =>
      row <= 2 ? towerUv(u(idx[col]!), p.y) : interiorUv(p.x, p.y, p.z, 1, 0, 0),
  });
  // Inside of the bridge: darker toward the floor.
  paint.shade((x, y, z) => {
    const inside =
      Math.abs(x) < planHalfWidthAt(BULWARK_LEVELS[1]!, z) - 0.02 && y < BRIDGE_TOP_Y - 0.01;
    return inside ? 0.55 + 0.4 * Math.min(1, (y - TOWER.floorY) / 1.4) : 1;
  }, bulwarkFirst);
  // Bulwark end caps (aft edges of the U).
  for (const col of [0, bAngles.length - 1]) {
    const pts = bulwarkRows.map((r) => r[col]!);
    cap(paint, uniquePoints(pts), vec3(0, 0, -1), (p) => interiorUv(p.x, p.y, p.z, 0, 0, 1));
  }

  // Floor (wooden gratings) over the whole top of the lower skin.
  const floorRing = ringAt(
    inset(TOWER_LEVELS[TOWER_LEVELS.length - 1]!, 0.02),
    angles,
    TOWER.floorY + 0.012,
  );
  const floorFirst = cap(wood, floorRing, vec3(0, 1, 0), (p) => [p.x / 2 + 0.25, p.z / 2.5]);
  wood.shade(() => 0.75, floorFirst);

  if (lod.deflectors) {
    // Wind deflector: outward-flared flange around the bulwark top (fitted to U 96 by Apr 1941).
    flange(paint, BULWARK_LEVELS[2]!, bAngles, BRIDGE_TOP_Y - 0.03, 0.3, 0.17, idx.map(u));
    // Spray deflector halfway up the tower (every VIIC): front and sides.
    const sprayIdx = angles
      .map((a, i) => [i, planPoint(TOWER_LEVELS[3]!, a).z] as const)
      .filter(([, z]) => z > -1.7)
      .map(([i]) => i);
    flange(
      paint,
      TOWER_LEVELS[3]!,
      sprayIdx.map((i) => angles[i]!),
      TOWER.sprayDeflectorY + 0.04,
      0.15,
      -0.07,
      sprayIdx.map(u),
    );
  }

  if (lod.interior) buildBridgeInterior(paint, palette, wood, lod);
  if (lod.details) buildTowerDetails(paint, palette);
  if (lod.railings) buildPlatformRailing(palette, wood, angles, lod.details);
  return { paint, wood, palette };
}

function uniquePoints(pts: readonly Vec3[]): Vec3[] {
  return pts.filter(
    (p, i) =>
      i === 0 || Math.hypot(p.x - pts[i - 1]!.x, p.y - pts[i - 1]!.y, p.z - pts[i - 1]!.z) > 1e-4,
  );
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
    [out, rise - 0.025],
    [out * 0.45, rise * 0.6 - 0.03],
    [0, -0.05],
  ];
  const base = angles.map((a) => {
    const p = planPoint(shape, a);
    const q = planPoint(shape, a + 0.001);
    // Outward normal of the plan outline: at the front tip the outline runs toward +X
    // and the outside is +Z.
    const tx = q.x - p.x;
    const tz = q.z - p.z;
    const len = Math.hypot(tx, tz) || 1;
    return { x: p.x, z: p.z, nx: -tz / len, nz: tx / len };
  });
  const rows = profile.map(([o, dy]) =>
    base.map((b) => vec3(b.x + b.nx * o, y + dy, b.z + b.nz * o)),
  );
  // The profile walks the top surface outward first: flip so it faces up.
  loft(paint, rows, { flip: true, uv: (_r, col, p) => towerUv(us[col] ?? 0, p.y) });
}

function swatch(b: MeshBuilder, first: number, name: SwatchName): void {
  const [su, sv] = swatchUv(name);
  b.mapUvs(
    (px, py, pz) => [
      su + Math.sin(px * 7.1 + pz * 3.3) * 0.03,
      sv + Math.cos(py * 6.7 + pz * 2.1) * 0.03,
    ],
    first,
  );
}

/** Periscope standards, UZO, D/F loop, hatch and coping inside the bridge. */
function buildBridgeInterior(
  paint: MeshBuilder,
  palette: MeshBuilder,
  wood: MeshBuilder,
  lod: TowerLod,
): void {
  const seg = lod.details ? 20 : 10;
  const generic = boxUv(ATLAS.genericPaint, 6, 0.4);
  const floor = TOWER.floorY;
  // Sky (navigation) periscope standard, forward.
  let first = lathe(
    paint,
    [
      [0.3, floor],
      [0.29, floor + 0.3],
      [0.24, floor + 1.1],
      [0.21, 5.35],
      [0.2, 5.75],
      [0, 5.76],
    ],
    seg,
  );
  paint.place({ z: TOWER.skyPeriscopeZ }, first);
  paint.mapUvs(generic, first);
  // Attack periscope standard, aft: the early base was wider and simpler.
  first = lathe(
    paint,
    [
      [0.36, floor],
      [0.34, floor + 0.35],
      [0.22, floor + 1.25],
      [0.16, 5.55],
      [0.15, 5.95],
      [0, 5.96],
    ],
    seg,
  );
  paint.place({ z: TOWER.attackPeriscopeZ }, first);
  paint.mapUvs(generic, first);
  // Conning tower hatch (raised coaming and lid) in the floor.
  first = cylinder(paint, 0.4, floor, floor + 0.12, seg);
  paint.place({ z: TOWER.hatchZ }, first);
  paint.mapUvs(generic, first);
  // UZO post and binocular head at the front of the bridge.
  first = cylinder(palette, 0.06, floor, 4.5, 10);
  palette.place({ z: TOWER.uzoZ }, first);
  swatch(palette, first, 'greyPaint');
  first = box(palette, 0.36, 0.12, 0.16, 0.04, 2);
  palette.place({ y: 4.6, z: TOWER.uzoZ }, first);
  swatch(palette, first, 'blackPaint');
  // D/F loop on its retractable mast, starboard (position from general VIIC references).
  first = cylinder(palette, 0.07, floor, 5.1, 10);
  palette.place({ x: 0.62, z: 3.7 }, first);
  swatch(palette, first, 'greyPaint');
  const loop: Vec3[] = [];
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    loop.push(vec3(0.62, 5.42 + Math.cos(a) * 0.27, 3.7 + Math.sin(a) * 0.27));
  }
  first = tube(palette, loop, 0.022, 6);
  swatch(palette, first, 'greyPaint');
  // Coping: round bar along the inside top edge, at the front only (earliest VIICs).
  const top = inset(BULWARK_LEVELS[2]!, BULWARK_THICKNESS_M + 0.02);
  const coping: Vec3[] = [];
  for (let a = -1.1; a <= 1.1001; a += 0.1) {
    const p = planPoint(top, a);
    coping.push(vec3(p.x, BRIDGE_TOP_Y - 0.03, p.z));
  }
  first = tube(paint, coping, 0.025, 6);
  paint.mapUvs(generic, first);
  // Wooden strips at the front of the bulwark: only a few short ones before July 1941.
  if (lod.details) {
    for (const a of [-0.5, -0.25, 0, 0.25, 0.5]) {
      const p = planPoint(inset(BULWARK_LEVELS[1]!, BULWARK_THICKNESS_M + 0.012), a);
      first = box(wood, 0.04, 0.45, 0.025, 0.008, 1);
      wood.place({ x: p.x, y: 4.45, z: p.z, ry: a }, first);
    }
  }
}

/** Exterior details of the tower skin. */
function buildTowerDetails(paint: MeshBuilder, palette: MeshBuilder): void {
  const generic = boxUv(ATLAS.genericPaint, 6, 2.1);
  // Magnetic compass fairing at the foot of the tower front (early style).
  let first = box(paint, 0.82, 0.78, 1.0, 0.3, 3);
  paint.place({ y: TOWER_DECK_Y + 0.35, z: TOWER.baseFrontZ - 0.05 }, first);
  paint.mapUvs(generic, first);
  for (const side of [1, -1]) {
    // Slat air-intake grill SG1, high up near the rear: 7 slats, centre bar, square borders.
    const gz = 0.55;
    const gy = 4.2;
    const shape = BULWARK_LEVELS[1]!;
    const x = side * (planHalfWidthAt(shape, gz) + 0.01);
    first = box(paint, 0.05, 0.46, 0.64);
    paint.place({ x, y: gy, z: gz }, first);
    paint.mapUvs(generic, first);
    paint.shade(() => 0.2, first);
    for (let i = 0; i < 7; i++) {
      first = box(paint, 0.04, 0.018, 0.6);
      paint.place({ x: x + side * 0.04, y: gy - 0.2 + (i + 0.5) * (0.4 / 7), z: gz }, first);
      paint.mapUvs(generic, first);
    }
    first = box(paint, 0.05, 0.44, 0.03);
    paint.place({ x: x + side * 0.035, y: gy, z: gz }, first);
    paint.mapUvs(generic, first);
    // Curved lip below the grill.
    first = box(paint, 0.1, 0.03, 0.66, 0.012, 1);
    paint.place({ x: x + side * 0.04, y: gy - 0.25, z: gz, rz: side * 0.35 }, first);
    paint.mapUvs(generic, first);
    // Side navigation light above the spray deflector: wide channel, no hood (U 96).
    const lz = 3.55;
    const lx = side * (planHalfWidthAt(TOWER_LEVELS[4]!, lz) + 0.06);
    first = box(paint, 0.14, 0.26, 0.34, 0.03, 2);
    paint.place({ x: lx, y: 3.28, z: lz }, first);
    paint.mapUvs(generic, first);
    first = box(palette, 0.06, 0.12, 0.06);
    palette.place({ x: lx + side * 0.02, y: 3.28, z: lz + 0.16 }, first);
    swatch(palette, first, side > 0 ? 'lensGreen' : 'lensRed');
    // Climbing rungs on the lower tower near the rear.
    for (let r = 0; r < 4; r++) {
      const ry = TOWER_DECK_Y + 0.45 + r * 0.36;
      const rz = -1.75;
      const rx = side * planHalfWidthAt(TOWER_LEVELS[2]!, rz);
      first = tube(
        palette,
        [
          vec3(rx, ry, rz - 0.17),
          vec3(rx + side * 0.11, ry, rz - 0.15),
          vec3(rx + side * 0.11, ry, rz + 0.15),
          vec3(rx, ry, rz + 0.17),
        ],
        0.014,
        5,
      );
      swatch(palette, first, 'bareSteel');
    }
  }
  // Rear navigation light, directly at the rear below the railing.
  first = box(paint, 0.24, 0.22, 0.14, 0.03, 2);
  paint.place({ y: TOWER.floorY - 0.2, z: TOWER_LEVELS[4]!.aft - 0.04 }, first);
  paint.mapUvs(generic, first);
  // Forward radio aerial inlet above the spray deflector, offset to starboard (U 93-U 98:
  // no surrounding hole), and the jumping-wire fitting on the bridge front.
  const fz = planPoint(TOWER_LEVELS[4]!, 0.25).z;
  first = lathe(
    palette,
    [
      [0.035, 0],
      [0.04, 0.06],
      [0.02, 0.12],
      [0, 0.13],
    ],
    8,
  );
  palette.place({ x: 0.33, y: 3.12, z: fz + 0.02, rx: Math.PI / 2 }, first);
  swatch(palette, first, 'porcelain');
  first = box(paint, 0.06, 0.26, 0.12, 0.015, 1);
  paint.place({ y: BRIDGE_TOP_Y + 0.12, z: TOWER.topFrontZ + 0.22 }, first);
  paint.mapUvs(generic, first);
  // Flagstaff socket at the rear of the platform (no ensign is modelled).
  first = tube(
    palette,
    [vec3(0, TOWER.floorY, -2.12), vec3(0, TOWER.floorY + 2.1, -2.42)],
    0.022,
    6,
    true,
  );
  swatch(palette, first, 'darkWood');
}

/** Platform (Wintergarten) railing with one long seat per side (early Germaniawerft). */
function buildPlatformRailing(
  palette: MeshBuilder,
  wood: MeshBuilder,
  angles: readonly number[],
  detailed: boolean,
): void {
  const floorShape = inset(TOWER_LEVELS[TOWER_LEVELS.length - 1]!, 0.05);
  const aft = angles.filter((a) => planPoint(floorShape, a).z < TOWER.bulwarkAftZ + 0.05);
  // Order from the port bulwark end around the back to the starboard end.
  const pts = aft
    .map((a) => planPoint(floorShape, a))
    .sort(
      (p, q) =>
        Math.atan2(p.x, -(p.z - TOWER.platformCentreZ)) -
        Math.atan2(q.x, -(q.z - TOWER.platformCentreZ)),
    );
  const railTop = TOWER.floorY + 1.0;
  const railMid = TOWER.floorY + 0.5;
  const top = pts.map((p) => vec3(p.x, railTop, p.z));
  const mid = pts.map((p) => vec3(p.x, railMid, p.z));
  let first = tube(palette, top, 0.022, detailed ? 6 : 4);
  swatch(palette, first, 'greyPaint');
  first = tube(palette, mid, 0.016, detailed ? 6 : 4);
  swatch(palette, first, 'greyPaint');
  const step = Math.max(1, Math.floor(pts.length / 7));
  for (let i = 0; i < pts.length; i += step) {
    const p = pts[i]!;
    first = cylinder(palette, 0.02, TOWER.floorY, railTop, detailed ? 6 : 4, false);
    palette.place({ x: p.x, z: p.z }, first);
    swatch(palette, first, 'greyPaint');
  }
  if (!detailed) return;
  for (const side of [1, -1]) {
    first = box(wood, 0.24, 0.05, 1.35, 0.015, 1);
    wood.place({ x: side * (floorShape.halfWidth - 0.2), y: TOWER.floorY + 0.45, z: -0.9 }, first);
  }
}

/** Plan point helper exported for wires: front-top fitting and aft railing joins. */
export const JUMPING_WIRE_TOWER_FORE = vec3(0, BRIDGE_TOP_Y + 0.24, TOWER.topFrontZ + 0.22);
export const JUMPING_WIRE_TOWER_AFT_HALF_SPREAD = 0.42;
export const JUMPING_WIRE_TOWER_AFT_Z = -2.05;
export const JUMPING_WIRE_TOWER_AFT_Y = TOWER.floorY + 1.0;
