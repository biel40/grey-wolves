import { ATLAS, boxUv, swatchUv, type SwatchName } from './atlas.ts';
import { surfaceHalfWidth } from './hullGeometry.ts';
import {
  bezier,
  box,
  cap,
  cylinder,
  extrude,
  lathe,
  lerpVec,
  loft,
  MeshBuilder,
  normalize,
  sub,
  tube,
  vec3,
  type Vec3,
} from './meshBuilder.ts';
import {
  JUMPING_WIRE_TOWER_AFT_HALF_SPREAD,
  JUMPING_WIRE_TOWER_AFT_Y,
  JUMPING_WIRE_TOWER_AFT_Z,
  JUMPING_WIRE_TOWER_FORE,
} from './towerGeometry.ts';
import {
  ANCHOR,
  BOW_PLANES,
  BOW_TIP_Z,
  DECK_GUN_Z,
  deckPointAtWorldZ,
  HULL_BOW_STATION_Z,
  NET_CUTTER,
  PROPELLERS,
  rakeShift,
  RUDDERS,
  STERN_PLANES,
  STERN_WIRE_POST_Z,
  TOWER,
} from './typeVIIC.ts';
import { DECK_PLANK_THICKNESS_M } from './hullGeometry.ts';

export interface MaterialBuilders {
  readonly paint: MeshBuilder;
  readonly palette: MeshBuilder;
  readonly wood: MeshBuilder;
}

/** A movable exterior component, built relative to its pivot (animation-ready). */
export interface AnimatedBuild extends MaterialBuilders {
  readonly name: string;
  readonly pivot: Vec3;
  readonly parent: string | null;
}

export interface FittingsLod {
  readonly detail: 0 | 1 | 2 | 3;
  /** Keep movable parts as separate pivoted meshes (closest LOD only). */
  readonly separateAnimated: boolean;
}

const builders = (): MaterialBuilders => ({
  paint: new MeshBuilder(),
  palette: new MeshBuilder(),
  wood: new MeshBuilder(),
});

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

const weathered = boxUv(ATLAS.weatheredPaint, 4.5, 0.7);
const generic = boxUv(ATLAS.genericPaint, 6, 3.1);

/** World deck-top point at world z on the centreline (wood surface). */
function deckTop(zw: number): { y: number; halfWidth: number } {
  const d = deckPointAtWorldZ(zw);
  return { y: d.y + DECK_PLANK_THICKNESS_M, halfWidth: d.halfWidth };
}

/** Box spanning from a to b (centre line), `w` wide (x) and `h` high (local y). */
function beam(b: MeshBuilder, a: Vec3, c: Vec3, w: number, h: number, radius = 0): number {
  const d = sub(c, a);
  const len = Math.hypot(d.x, d.y, d.z);
  const first = box(b, w, h, len, radius, 1);
  const pitch = Math.atan2(-d.y, Math.hypot(d.x, d.z));
  const yaw = Math.atan2(d.x, d.z);
  const mid = lerpVec(a, c, 0.5);
  b.place({ rx: pitch, ry: yaw, x: mid.x, y: mid.y, z: mid.z }, first);
  return first;
}

// ---------------------------------------------------------------------------
// Foils (hydroplanes, rudders) and propellers.
// ---------------------------------------------------------------------------

function foilSection(chord: number, thickness: number, points: number): Array<[number, number]> {
  // NACA 00xx half-thickness; returns (z offset from the leading edge backward, y).
  const half = (x: number): number =>
    5 *
    thickness *
    (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
  const upper: Array<[number, number]> = [];
  for (let i = 0; i <= points; i++) {
    const x = (1 - Math.cos((i / points) * Math.PI)) / 2;
    upper.push([-x * chord, half(x) * chord]);
  }
  const lower = upper
    .slice(1, -1)
    .reverse()
    .map(([z, y]) => [z, -y] as [number, number]);
  return [...upper, ...lower];
}

/**
 * Horizontal foil spanning along +X from `x0` to `x1` (|x| grows outward), leading
 * edge at `zLe`, centred on `y`.
 */
function horizontalFoil(
  b: MeshBuilder,
  x0: number,
  x1: number,
  zLe: number,
  y: number,
  chord: number,
  thickness: number,
  pts: number,
): number {
  const section = foilSection(chord, thickness, pts);
  const rings = [x0, x1].map((x) => section.map(([dz, dy]) => vec3(x, y + dy, zLe + dz)));
  const first = loft(b, rings, { closed: true, orientOutward: true });
  const tipNormal = vec3(Math.sign(x1 - x0), 0, 0);
  cap(b, rings[1]!, tipNormal);
  cap(b, rings[0]!, vec3(-tipNormal.x, 0, 0));
  return first;
}

function verticalFoil(
  b: MeshBuilder,
  x: number,
  y0: number,
  y1: number,
  zLe: number,
  chord: number,
  thickness: number,
  pts: number,
): number {
  const section = foilSection(chord, thickness, pts);
  const rings = [y0, y1].map((y) => section.map(([dz, dx]) => vec3(x + dx, y, zLe + dz)));
  const first = loft(b, rings, { closed: true, orientOutward: true });
  cap(b, rings[1]!, vec3(0, 1, 0));
  cap(b, rings[0]!, vec3(0, -1, 0));
  return first;
}

/** Three-bladed propeller centred at the origin, axis +Z. */
function propeller(b: MeshBuilder, detail: number, handed: 1 | -1): number {
  const first = b.vertexCount;
  const { radius, blades } = PROPELLERS;
  const seg = detail === 0 ? 16 : 8;
  const hub = lathe(
    b,
    [
      [0, -0.28],
      [0.13, -0.25],
      [0.17, -0.12],
      [0.17, 0.12],
      [0.1, 0.26],
      [0, 0.32],
    ],
    seg,
  );
  b.place({ rx: Math.PI / 2 }, hub);
  const sections = detail === 0 ? 9 : 5;
  const around = detail === 0 ? 10 : 6;
  const pitch = 1.45; // metres per turn (P/D ~ 0.9, estimated)
  for (let k = 0; k < blades; k++) {
    const rings: Vec3[][] = [];
    for (let i = 0; i <= sections; i++) {
      const t = i / sections;
      const r = 0.15 + t * (radius - 0.15);
      const chord = 0.46 * Math.sin(Math.PI * (0.25 + 0.6 * t)) * (1 - 0.35 * t * t) + 0.04;
      const thick = 0.045 * (1 - t) + 0.008;
      const beta = Math.atan2(pitch, 2 * Math.PI * r) * handed;
      const ring: Vec3[] = [];
      for (let j = 0; j < around; j++) {
        const a = (j / around) * Math.PI * 2;
        const cx = (Math.cos(a) * chord) / 2;
        const cy = (Math.sin(a) * thick) / 2;
        // Blade section in the plane tangent to the circle of radius r, rotated by pitch.
        const along = cx * Math.cos(beta) - cy * Math.sin(beta); // tangential
        const axial = cx * Math.sin(beta) + cy * Math.cos(beta); // along the shaft
        ring.push(vec3(along, r, axial - 0.05 * t));
      }
      rings.push(ring);
    }
    const blade = loft(b, rings, { closed: true, orientOutward: true });
    cap(b, rings[sections]!, vec3(0, 1, 0));
    b.place({ rz: (k / blades) * Math.PI * 2 }, blade);
  }
  return first;
}

// ---------------------------------------------------------------------------
// Weapons (visual, non-functional).
// ---------------------------------------------------------------------------

/** 8.8 cm SK C/35: pedestal (static), carriage (traverse), cradle and barrel (elevation). */
function deckGun(
  detail: number,
  s: MaterialBuilders,
  carriage: MaterialBuilders,
  cradle: MaterialBuilders,
): void {
  const seg = detail === 0 ? 24 : detail === 1 ? 14 : 8;
  // Pedestal, in model space.
  const base = deckTop(DECK_GUN_Z);
  let first = lathe(
    s.paint,
    [
      [0.46, 0],
      [0.45, 0.04],
      [0.33, 0.11],
      [0.26, 0.52],
      [0.27, 0.62],
      [0.31, 0.66],
      [0, 0.661],
    ],
    seg,
  );
  s.paint.place({ y: base.y, z: DECK_GUN_Z }, first);
  s.paint.mapUvs(weathered, first);
  // Carriage, relative to the traverse pivot (top of the pedestal).
  first = cylinder(carriage.paint, 0.33, 0, 0.07, seg);
  carriage.paint.mapUvs(weathered, first);
  for (const side of [1, -1]) {
    first = extrude(
      carriage.paint,
      [
        [-0.38, 0.06],
        [0.36, 0.06],
        [0.16, 0.66],
        [-0.18, 0.66],
      ],
      0.045,
    );
    carriage.paint.place({ ry: -Math.PI / 2, x: side * 0.2 }, first);
    carriage.paint.mapUvs(weathered, first);
    if (detail <= 1) {
      // Handwheels: training (right) and elevation (left).
      const wheel: Vec3[] = [];
      for (let i = 0; i <= 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        wheel.push(vec3(side * 0.47, 0.36 + Math.cos(a) * 0.13, -0.12 + Math.sin(a) * 0.13));
      }
      first = tube(carriage.palette, wheel, 0.014, 5);
      swatch(carriage.palette, first, 'blackPaint');
      first = beam(
        carriage.paint,
        vec3(side * 0.22, 0.36, -0.12),
        vec3(side * 0.47, 0.36, -0.12),
        0.04,
        0.04,
      );
      carriage.paint.mapUvs(weathered, first);
      // Shoulder rests.
      first = box(carriage.palette, 0.05, 0.2, 0.26, 0.03, 2);
      carriage.palette.place({ x: side * 0.42, y: 0.72, z: -0.62 }, first);
      swatch(carriage.palette, first, 'rubber');
    }
  }
  if (detail <= 1) {
    // Sight box on the left of the cradle.
    first = box(carriage.paint, 0.09, 0.12, 0.38, 0.02, 1);
    carriage.paint.place({ x: -0.3, y: 0.74, z: 0.05 }, first);
    carriage.paint.mapUvs(weathered, first);
    first = cylinder(carriage.palette, 0.035, -0.18, 0.18, 8);
    carriage.palette.place({ rx: Math.PI / 2, x: -0.3, y: 0.84, z: 0.08 }, first);
    swatch(carriage.palette, first, 'blackPaint');
  }
  // Cradle and barrel, relative to the trunnions (elevation pivot); barrel along +Z.
  first = cylinder(cradle.paint, 0.15, -0.6, 0.78, seg);
  cradle.paint.place({ rx: Math.PI / 2 }, first);
  cradle.paint.mapUvs(weathered, first);
  for (const side of [1, -1]) {
    first = cylinder(cradle.paint, 0.055, -0.45, 0.98, Math.max(8, seg / 2));
    cradle.paint.place({ rx: Math.PI / 2, x: side * 0.075, y: -0.17 }, first);
    cradle.paint.mapUvs(weathered, first);
  }
  first = lathe(
    cradle.palette,
    [
      [0, -0.62],
      [0.13, -0.6],
      [0.12, 0.78],
      [0.098, 0.82],
      [0.085, 1.4],
      [0.072, 2.62],
      [0.08, 2.67],
      [0.08, 2.73],
      [0.066, 2.75],
      [0, 2.751],
    ],
    seg,
  );
  cradle.palette.place({ rx: Math.PI / 2 }, first);
  swatch(cradle.palette, first, 'gunSteel');
  // Breech block.
  first = box(cradle.palette, 0.34, 0.32, 0.4, 0.03, 2);
  cradle.palette.place({ z: -0.8 }, first);
  swatch(cradle.palette, first, 'gunSteel');
  // Watertight tampion in the muzzle.
  first = cylinder(cradle.palette, 0.062, 2.73, 2.78, 10);
  cradle.palette.place({ rx: Math.PI / 2 }, first);
  swatch(cradle.palette, first, 'blackPaint');
}

export const DECK_GUN_TRAVERSE_PIVOT = (): Vec3 =>
  vec3(0, deckTop(DECK_GUN_Z).y + 0.66, DECK_GUN_Z);
export const DECK_GUN_TRUNNION_HEIGHT = 0.6;

/** 2 cm Flak C/30 on its Sockel C/30 pedestal on the tower platform. */
function flak(
  detail: number,
  s: MaterialBuilders,
  mount: MaterialBuilders,
  gun: MaterialBuilders,
): void {
  const seg = detail === 0 ? 16 : 8;
  let first = lathe(
    s.paint,
    [
      [0.26, 0],
      [0.25, 0.04],
      [0.12, 0.13],
      [0.09, 0.78],
      [0.11, 0.84],
      [0, 0.841],
    ],
    seg,
  );
  s.paint.place({ y: TOWER.floorY, z: TOWER.platformCentreZ }, first);
  s.paint.mapUvs(weathered, first);
  for (const side of [1, -1]) {
    first = box(mount.paint, 0.035, 0.26, 0.2, 0.01, 1);
    mount.paint.place({ x: side * 0.11, y: 0.12 }, first);
    mount.paint.mapUvs(weathered, first);
    if (detail === 0) {
      first = tube(
        mount.palette,
        [
          vec3(side * 0.12, 0.2, -0.05),
          vec3(side * 0.3, 0.12, -0.42),
          vec3(side * 0.3, 0.02, -0.55),
        ],
        0.016,
        5,
      );
      swatch(mount.palette, first, 'greyPaint');
    }
  }
  first = box(gun.palette, 0.12, 0.16, 0.72, 0.02, 1);
  swatch(gun.palette, first, 'gunSteel');
  first = cylinder(gun.palette, 0.022, 0.36, 1.36, 8);
  gun.palette.place({ rx: Math.PI / 2 }, first);
  swatch(gun.palette, first, 'gunSteel');
  first = lathe(
    gun.palette,
    [
      [0.024, 1.34],
      [0.036, 1.38],
      [0.03, 1.48],
      [0, 1.481],
    ],
    10,
  );
  gun.palette.place({ rx: Math.PI / 2 }, first);
  swatch(gun.palette, first, 'gunSteel');
  first = box(gun.palette, 0.05, 0.19, 0.14, 0.01, 1);
  gun.palette.place({ x: -0.1, y: -0.03, z: 0.06 }, first);
  swatch(gun.palette, first, 'gunSteel');
  if (detail === 0) {
    const ring: Vec3[] = [];
    for (let i = 0; i <= 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      ring.push(vec3(Math.cos(a) * 0.075, 0.17 + Math.sin(a) * 0.075, 0.5));
    }
    first = tube(gun.palette, ring, 0.006, 4);
    swatch(gun.palette, first, 'gunSteel');
  }
}

export const FLAK_TRAVERSE_PIVOT = (): Vec3 => vec3(0, TOWER.floorY + 0.84, TOWER.platformCentreZ);
export const FLAK_TRUNNION_HEIGHT = 0.14;

// ---------------------------------------------------------------------------
// Bow: net cutters, planes, anchor.
// ---------------------------------------------------------------------------

function netCutters(detail: number, b: MaterialBuilders): void {
  const tip = deckTop(BOW_TIP_Z - 0.12);
  const a = vec3(0, tip.y + 0.06, BOW_TIP_Z - 0.12);
  const p = vec3(0, NET_CUTTER.peakY, NET_CUTTER.peakZ);
  // Saw bar from the stem head up to the peak.
  let first = beam(b.paint, a, p, 0.05, 0.12);
  b.paint.mapUvs(weathered, first);
  if (detail <= 1) {
    const d = sub(a, p);
    const len = Math.hypot(d.y, d.z);
    const pitch = Math.atan2(-d.y, d.z);
    const n = Math.floor(len / 0.17);
    for (let i = 1; i < n; i++) {
      first = extrude(
        b.palette,
        [
          [0, 0],
          [0.11, 0],
          [0.01, 0.1],
        ],
        0.03,
      );
      b.palette.place({ ry: -Math.PI / 2, y: 0.06, z: -len / 2 + i * 0.17 }, first);
      const mid = lerpVec(a, p, 0.5);
      b.palette.place({ rx: pitch, x: mid.x, y: mid.y, z: mid.z }, first);
      swatch(b.palette, first, 'bareSteel');
    }
  }
  // Inverted-V supports: mid-bar pair and rear legs, five deck brackets in all.
  const m = lerpVec(a, p, NET_CUTTER.midT);
  const legs: Array<[Vec3, number]> = [
    [m, m.z],
    [p, NET_CUTTER.rearLegZ],
  ];
  for (const [top, footZ] of legs) {
    const deck = deckTop(footZ);
    for (const side of [1, -1]) {
      const foot = vec3(side * (deck.halfWidth - 0.06), deck.y, footZ);
      first = tube(b.paint, [top, foot], 0.035, detail === 0 ? 8 : 5, true);
      b.paint.mapUvs(weathered, first);
      if (detail === 0) {
        first = box(b.paint, 0.12, 0.08, 0.16, 0.01, 1);
        b.paint.place({ x: foot.x, y: foot.y + 0.04, z: foot.z }, first);
        b.paint.mapUvs(weathered, first);
      }
    }
  }
  // Lower net cutter on the stem, below and just above the waterline.
  const stem: Vec3[] = [];
  for (let y = 0.45; y >= -0.85; y -= 0.13)
    stem.push(vec3(0, y, HULL_BOW_STATION_Z + rakeShift(HULL_BOW_STATION_Z, y) + 0.03));
  first = tube(b.palette, stem, 0.03, detail === 0 ? 6 : 4, true);
  swatch(b.palette, first, 'rustySteel');
  if (detail === 0) {
    for (let i = 1; i < stem.length - 1; i++) {
      first = extrude(
        b.palette,
        [
          [0, -0.05],
          [0.1, 0.03],
          [0, 0.05],
        ],
        0.025,
      );
      b.palette.place({ ry: -Math.PI / 2, x: 0, y: stem[i]!.y, z: stem[i]!.z }, first);
      swatch(b.palette, first, 'rustySteel');
    }
  }
}

function bowPlanes(detail: number, b: MaterialBuilders, local: boolean): void {
  const { z, y, chordM, spanM } = BOW_PLANES;
  const origin = local ? vec3(0, y, z) : vec3(0, 0, 0);
  const pts = detail === 0 ? 8 : 5;
  for (const side of [1, -1] as const) {
    const root = surfaceHalfWidth(side > 0 ? 'starboard' : 'port', z, y) - 0.1;
    const first = horizontalFoil(
      b.paint,
      side * root,
      side * (root + spanM),
      z + chordM / 2,
      y,
      chordM,
      0.12,
      pts,
    );
    b.paint.place({ x: -origin.x, y: -origin.y, z: -origin.z }, first);
    b.paint.mapUvs(weathered, first);
  }
}

function bowPlaneGuards(detail: number, b: MaterialBuilders): void {
  const { z, y, spanM } = BOW_PLANES;
  for (const side of [1, -1] as const) {
    const sideName = side > 0 ? 'starboard' : 'port';
    const root = surfaceHalfWidth(sideName, z, y);
    const tip = side * (root + spanM + 0.12);
    const path = [
      vec3(side * (surfaceHalfWidth(sideName, z + 1.2, y + 0.1) - 0.02), y + 0.1, z + 1.2),
      vec3(tip, y + 0.05, z + 0.75),
      vec3(tip, y, z - 0.3),
      vec3(side * (surfaceHalfWidth(sideName, z - 0.95, y) - 0.02), y, z - 0.95),
    ];
    let first = tube(b.paint, path, 0.04, detail === 0 ? 8 : 5);
    b.paint.mapUvs(weathered, first);
    if (detail === 0) {
      // Foreplane tensioner wire (earliest VIICs): plane edge to the pressure hull.
      const hullY = y + 1.15;
      first = tube(
        b.palette,
        [
          vec3(side * (root + spanM - 0.2), y + 0.07, z - 0.3),
          vec3(side * (surfaceHalfWidth(sideName, z - 0.6, hullY) - 0.01), hullY, z - 0.6),
        ],
        0.008,
        4,
      );
      swatch(b.palette, first, 'wireRope');
    }
  }
}

function anchor(b: MaterialBuilders): void {
  const sign = ANCHOR.side === 'starboard' ? 1 : -1;
  const x = sign * (surfaceHalfWidth(ANCHOR.side, ANCHOR.z, ANCHOR.y) + 0.02);
  const z = ANCHOR.z + rakeShift(ANCHOR.z, ANCHOR.y);
  let first = box(b.palette, 0.1, 0.62, 0.1, 0.02, 1);
  b.palette.place({ x, y: ANCHOR.y + 0.1, z }, first);
  swatch(b.palette, first, 'blackPaint');
  first = box(b.palette, 0.14, 0.12, 0.5, 0.04, 2);
  b.palette.place({ x, y: ANCHOR.y - 0.22, z }, first);
  swatch(b.palette, first, 'blackPaint');
}

// ---------------------------------------------------------------------------
// Stern: shafts, propellers, planes, rudders.
// ---------------------------------------------------------------------------

function shafts(detail: number, b: MaterialBuilders): void {
  const seg = detail === 0 ? 12 : 6;
  for (const side of [1, -1]) {
    const sideName = side > 0 ? 'starboard' : 'port';
    const hub = vec3(side * PROPELLERS.x, PROPELLERS.y, PROPELLERS.z + 0.3);
    // Shaft line converges forward into the hull; the bossing fairs it in (estimated).
    const entryZ = -24.8;
    const entryY = PROPELLERS.y + 0.35;
    const entry = vec3(side * (surfaceHalfWidth(sideName, entryZ, entryY) - 0.35), entryY, entryZ);
    const path = [
      entry,
      lerpVec(entry, hub, 0.35),
      lerpVec(entry, hub, 0.7),
      lerpVec(entry, hub, 0.88),
    ];
    let first = tube(b.paint, path, (i) => [0.34, 0.27, 0.17, 0.11][i]!, seg, true);
    b.paint.mapUvs(weathered, first);
    first = tube(b.palette, [lerpVec(entry, hub, 0.86), hub], 0.085, seg, false);
    swatch(b.palette, first, 'bareSteel');
    // Shaft bracket (strut) from the hull bottom to the shaft just ahead of the propeller.
    const strutAt = lerpVec(entry, hub, 0.82);
    first = beam(b.paint, vec3(side * 0.25, strutAt.y + 0.55, strutAt.z), strutAt, 0.06, 0.28);
    b.paint.mapUvs(weathered, first);
  }
}

function sternPlanes(detail: number, b: MaterialBuilders, local: boolean): void {
  const { z, y, chordM, halfSpanM } = STERN_PLANES;
  const pts = detail === 0 ? 8 : 5;
  const first = horizontalFoil(
    b.paint,
    -halfSpanM,
    halfSpanM,
    z + chordM / 2,
    y,
    chordM,
    0.12,
    pts,
  );
  if (local) b.paint.place({ y: -y, z: -z }, first);
  b.paint.mapUvs(weathered, first);
}

function rudder(detail: number, b: MaterialBuilders, side: 1 | -1, local: boolean): void {
  const { z, x, bottomY, topY, chordM } = RUDDERS;
  const pts = detail === 0 ? 8 : 5;
  const first = verticalFoil(b.paint, side * x, bottomY, topY, z + chordM * 0.3, chordM, 0.13, pts);
  if (local) b.paint.place({ x: -side * x, z: -z }, first);
  b.paint.mapUvs(weathered, first);
}

// ---------------------------------------------------------------------------
// Deck: jumping wires, railings, bollards, hatches, KDB, stern wire post.
// ---------------------------------------------------------------------------

function insulatorChain(b: MeshBuilder, from: Vec3, toward: Vec3, detail: number): void {
  const dir = normalize(sub(toward, from));
  const pitch = Math.atan2(-dir.y, Math.hypot(dir.x, dir.z));
  const yaw = Math.atan2(dir.x, dir.z);
  for (let i = 0; i < 3; i++) {
    const c = vec3(
      from.x + dir.x * (0.35 + i * 0.2),
      from.y + dir.y * (0.35 + i * 0.2),
      from.z + dir.z * (0.35 + i * 0.2),
    );
    const first = lathe(
      b,
      [
        [0, -0.075],
        [0.03, -0.06],
        [0.048, 0],
        [0.03, 0.06],
        [0, 0.075],
      ],
      detail === 0 ? 10 : 6,
    );
    b.place({ rx: Math.PI / 2 }, first);
    b.place({ rx: pitch, ry: yaw, x: c.x, y: c.y, z: c.z }, first);
    swatch(b, first, 'porcelain');
  }
}

function wire(
  b: MeshBuilder,
  a: Vec3,
  c: Vec3,
  sag: number,
  detail: number,
  insulators: boolean,
): void {
  const mid = lerpVec(a, c, 0.5);
  const pts = bezier(a, vec3(mid.x, mid.y - sag, mid.z), c, detail === 0 ? 24 : 10);
  const first = tube(b, pts, detail === 0 ? 0.009 : 0.014, detail === 0 ? 4 : 3);
  swatch(b, first, 'wireRope');
  if (insulators && detail === 0) {
    insulatorChain(b, a, pts[2]!, detail);
    insulatorChain(b, c, pts[pts.length - 3]!, detail);
  }
}

function jumpingWires(detail: number, b: MaterialBuilders): void {
  const fore = vec3(0, NET_CUTTER.peakY + 0.05, NET_CUTTER.peakZ - 0.05);
  wire(b.palette, fore, JUMPING_WIRE_TOWER_FORE, 0.3, detail, true);
  // Lead-in from the forward wire down to the aerial inlet on the tower front.
  const lead = lerpVec(JUMPING_WIRE_TOWER_FORE, fore, 0.2);
  if (detail === 0)
    wire(
      b.palette,
      vec3(lead.x, lead.y - 0.02, lead.z),
      vec3(0.33, 3.12, 5.5),
      0.02,
      detail,
      false,
    );
  // Stern post and the two aft wires.
  const post = deckTop(STERN_WIRE_POST_Z);
  const postTop = vec3(0, post.y + 0.62, STERN_WIRE_POST_Z);
  let first = cylinder(b.palette, 0.04, post.y, postTop.y, detail === 0 ? 8 : 5);
  b.palette.place({ z: STERN_WIRE_POST_Z }, first);
  swatch(b.palette, first, 'greyPaint');
  for (const side of [1, -1]) {
    const start = vec3(
      side * JUMPING_WIRE_TOWER_AFT_HALF_SPREAD,
      JUMPING_WIRE_TOWER_AFT_Y,
      JUMPING_WIRE_TOWER_AFT_Z,
    );
    wire(b.palette, start, postTop, 0.35, detail, true);
    if (side < 0 && detail === 0) {
      // U 93 - U 98: extra wires around the insulator blocks of the port aft wire.
      const d = normalize(sub(postTop, start));
      const s0 = vec3(start.x + d.x * 0.2 - 0.05, start.y + d.y * 0.2 + 0.04, start.z + d.z * 0.2);
      const s1 = vec3(start.x + d.x * 1.3 - 0.05, start.y + d.y * 1.3 + 0.03, start.z + d.z * 1.3);
      first = tube(b.palette, [s0, s1], 0.006, 3);
      swatch(b.palette, first, 'wireRope');
    }
  }
}

/** Early VIIC deck railings beside the gun and the tower, joined by wires (Feb 1941 mid bar). */
function deckRailings(detail: number, b: MaterialBuilders): void {
  const sides = detail === 0 ? 6 : 4;
  const front = [13.35, 11.9, 10.45, 9.0];
  const aft = [-3.4, -4.8, -6.2];
  const top = 0.95;
  const midH = 0.5;
  for (const side of [1, -1]) {
    const post = (z: number, h: number): Vec3 => {
      const d = deckTop(z);
      return vec3(side * (d.halfWidth - 0.1), d.y + h, z);
    };
    for (const group of [front, aft]) {
      for (const z of group) {
        const first = cylinder(b.palette, 0.021, 0, 1, sides, false);
        b.palette.place({ x: post(z, 0).x, z }, first);
        // Stretch from deck to rail height.
        const base = post(z, 0).y;
        for (let v = first; v < b.palette.vertexCount; v++)
          b.palette.positions[v * 3 + 1] = base + b.palette.positions[v * 3 + 1]! * top;
        swatch(b.palette, first, 'greyPaint');
      }
      let first = tube(
        b.palette,
        group.map((z) => post(z, top)),
        0.022,
        sides,
      );
      swatch(b.palette, first, 'greyPaint');
      first = tube(
        b.palette,
        group.map((z) => post(z, midH)),
        0.017,
        sides,
      );
      swatch(b.palette, first, 'greyPaint');
    }
    if (detail === 0) {
      for (const h of [top, midH])
        wire(b.palette, post(front[front.length - 1]!, h), post(aft[0]!, h), 0.12, detail, false);
    }
  }
}

function deckHardware(detail: number, b: MaterialBuilders): void {
  // Metal deck hatches painted black (AMP colours article); positions estimated.
  const hatches: Array<[number, number, number, number]> = [
    // x, z, length, width
    [0, 16.4, 1.6, 0.85], // forward torpedo loading hatch
    [-0.75, DECK_GUN_Z - 1.6, 0.55, 0.45], // pressure-tight 8.8 cm ammunition container (port)
    [0, -7.6, 0.8, 0.8], // galley hatch
    [0, -15.2, 1.4, 0.8], // aft torpedo loading hatch
  ];
  for (const [x, z, len, w] of hatches) {
    const d = deckTop(z);
    const first = box(b.palette, w, 0.05, len, 0.02, 1);
    b.palette.place({ x, y: d.y + 0.02, z }, first);
    swatch(b.palette, first, 'blackPaint');
  }
  // Bollards, in pairs.
  for (const z of [26.3, 7.6, -24.8]) {
    const d = deckTop(z);
    for (const side of [1, -1]) {
      for (const dz of [-0.16, 0.16]) {
        const first = lathe(
          b.palette,
          [
            [0.075, 0],
            [0.07, 0.18],
            [0.09, 0.2],
            [0.09, 0.23],
            [0, 0.231],
          ],
          detail === 0 ? 10 : 6,
        );
        b.palette.place({ x: side * (d.halfWidth - 0.32), y: d.y, z: z + dz }, first);
        swatch(b.palette, first, 'greyPaint');
      }
    }
  }
  // KDB (rotating T on the forward deck, retractable): shown raised.
  const k = deckTop(21.4);
  let first = cylinder(b.palette, 0.2, k.y, k.y + 0.04, 12);
  b.palette.place({ z: 21.4 }, first);
  swatch(b.palette, first, 'greyPaint');
  first = cylinder(b.palette, 0.055, k.y, k.y + 0.42, 8);
  b.palette.place({ z: 21.4 }, first);
  swatch(b.palette, first, 'greyPaint');
  first = cylinder(b.palette, 0.07, -0.28, 0.28, 10);
  b.palette.place({ rz: Math.PI / 2, y: k.y + 0.46, z: 21.4 }, first);
  swatch(b.palette, first, 'greyPaint');
}

// ---------------------------------------------------------------------------
// Assembly.
// ---------------------------------------------------------------------------

export function buildFittings(lod: FittingsLod): {
  static: MaterialBuilders;
  animated: AnimatedBuild[];
} {
  const s = builders();
  const animated: AnimatedBuild[] = [];
  const d = lod.detail;
  const group = (name: string, pivot: Vec3, parent: string | null = null): MaterialBuilders => {
    if (!lod.separateAnimated) return s;
    const g: AnimatedBuild = { name, pivot, parent, ...builders() };
    animated.push(g);
    return g;
  };
  // Animated groups are built relative to their pivot; when merged (far LODs) they are
  // translated back to model space below.
  const moveBack = (g: MaterialBuilders, from: number[], pivot: Vec3): void => {
    if (lod.separateAnimated) return;
    for (const [i, key] of (['paint', 'palette', 'wood'] as const).entries())
      g[key].place({ x: pivot.x, y: pivot.y, z: pivot.z }, from[i]!);
  };
  const mark = (g: MaterialBuilders): number[] => [
    g.paint.vertexCount,
    g.palette.vertexCount,
    g.wood.vertexCount,
  ];

  // Deck gun: pedestal static, carriage traverses, cradle elevates.
  if (d <= 2) {
    const tPivot = DECK_GUN_TRAVERSE_PIVOT();
    const ePivot = vec3(tPivot.x, tPivot.y + DECK_GUN_TRUNNION_HEIGHT, tPivot.z);
    const carriage = lod.separateAnimated ? group('deckGunTraverse', tPivot) : builders();
    const cradle = lod.separateAnimated
      ? group('deckGunElevation', ePivot, 'deckGunTraverse')
      : builders();
    deckGun(d, s, carriage, cradle);
    if (!lod.separateAnimated) {
      placeAll(carriage, tPivot);
      placeAll(cradle, ePivot);
      appendAll(s, carriage);
      appendAll(s, cradle);
    }
  }
  // Flak on the tower platform.
  if (d <= 1) {
    const tPivot = FLAK_TRAVERSE_PIVOT();
    const ePivot = vec3(tPivot.x, tPivot.y + FLAK_TRUNNION_HEIGHT, tPivot.z);
    if (lod.separateAnimated) {
      flak(d, s, group('flakTraverse', tPivot), group('flakElevation', ePivot, 'flakTraverse'));
    } else {
      const mount = builders();
      const gun = builders();
      flak(d, s, mount, gun);
      placeAll(mount, tPivot);
      // Default elevation (barrel raised) baked into the static copy.
      for (const key of ['paint', 'palette', 'wood'] as const)
        gun[key].place({ rx: -FLAK_DEFAULT_ELEVATION });
      placeAll(gun, ePivot);
      appendAll(s, mount);
      appendAll(s, gun);
    }
  } else if (d === 2) {
    const first = cylinder(s.paint, 0.12, TOWER.floorY, TOWER.floorY + 0.9, 6);
    s.paint.place({ z: TOWER.platformCentreZ }, first);
    s.paint.mapUvs(generic, first);
  }
  // Periscopes (lowered): tubes above the standards; raise by translating the node.
  if (d <= 2) {
    const sky = group('skyPeriscope', vec3(0, 5.75, TOWER.skyPeriscopeZ));
    const skyMark = mark(sky);
    let first = cylinder(sky.palette, 0.1, 0, 0.5, d === 0 ? 14 : 8);
    swatch(sky.palette, first, 'periscopeSteel');
    first = box(sky.palette, 0.24, 0.22, 0.26, 0.05, d === 0 ? 2 : 1);
    sky.palette.place({ y: 0.6 }, first);
    swatch(sky.palette, first, 'periscopeSteel');
    first = box(sky.palette, 0.15, 0.12, 0.03);
    sky.palette.place({ y: 0.6, z: 0.13 }, first);
    swatch(sky.palette, first, 'glass');
    moveBack(sky, skyMark, vec3(0, 5.75, TOWER.skyPeriscopeZ));
    const attack = group('attackPeriscope', vec3(0, 5.95, TOWER.attackPeriscopeZ));
    const atMark = mark(attack);
    first = lathe(
      attack.palette,
      [
        [0.07, 0],
        [0.07, 0.45],
        [0.05, 0.62],
        [0.042, 0.72],
        [0, 0.73],
      ],
      d === 0 ? 12 : 6,
    );
    swatch(attack.palette, first, 'periscopeSteel');
    if (d === 0) {
      // Anti-vibration wire wound round the top of the attack periscope (fitted during 1940).
      const spiral: Vec3[] = [];
      for (let i = 0; i <= 40; i++) {
        const a = i * 0.7;
        spiral.push(vec3(Math.cos(a) * 0.075, 0.1 + i * 0.008, Math.sin(a) * 0.075));
      }
      first = tube(attack.palette, spiral, 0.006, 3);
      swatch(attack.palette, first, 'wireRope');
    }
    moveBack(attack, atMark, vec3(0, 5.95, TOWER.attackPeriscopeZ));
  }
  if (d <= 2) netCutters(d, s);
  // Bow planes.
  {
    const pivot = vec3(0, BOW_PLANES.y, BOW_PLANES.z);
    const g = group('bowPlanes', pivot);
    bowPlanes(d, g, lod.separateAnimated);
    if (d <= 1) bowPlaneGuards(d, s);
  }
  // Stern: shafts, propellers, planes, rudders.
  if (d <= 2) shafts(d, s);
  for (const side of [1, -1] as const) {
    const pivot = vec3(side * PROPELLERS.x, PROPELLERS.y, PROPELLERS.z);
    const g = group(side > 0 ? 'propellerStarboard' : 'propellerPort', pivot);
    const m = mark(g);
    const first = propeller(g.palette, d, side);
    swatch(g.palette, first, 'bronze');
    moveBack(g, m, pivot);
  }
  {
    const pivot = vec3(0, STERN_PLANES.y, STERN_PLANES.z);
    sternPlanes(d, group('sternPlanes', pivot), lod.separateAnimated);
  }
  for (const side of [1, -1] as const) {
    const pivot = vec3(side * RUDDERS.x, 0, RUDDERS.z);
    rudder(
      d,
      group(side > 0 ? 'rudderStarboard' : 'rudderPort', pivot),
      side,
      lod.separateAnimated,
    );
  }
  if (d <= 1) {
    jumpingWires(d, s);
    deckRailings(d, s);
    deckHardware(d, s);
    anchor(s);
  }
  return { static: s, animated };
}

export const FLAK_DEFAULT_ELEVATION = 0.45;

function placeAll(g: MaterialBuilders, p: Vec3): void {
  for (const key of ['paint', 'palette', 'wood'] as const) g[key].place({ x: p.x, y: p.y, z: p.z });
}

function appendAll(target: MaterialBuilders, src: MaterialBuilders): void {
  for (const key of ['paint', 'palette', 'wood'] as const) target[key].append(src[key]);
}
