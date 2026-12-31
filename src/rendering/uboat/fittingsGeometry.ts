import { ATLAS, boxUv, swatchUv, type SwatchName } from './atlas.ts';
import { surfaceHalfWidth, surfacePoint, type BowTorpedoOpening } from './hullGeometry.ts';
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
  JUMPING_WIRE_TOWER_FORE_HALF_SPREAD,
  JUMPING_WIRE_TOWER_FORE_Z,
} from './towerGeometry.ts';
import {
  ANCHOR,
  BOW_PLANES,
  BOW_TIP_Z,
  BRIDGE_TOP_Y,
  DECK_GUN_Z,
  deckPointAtWorldZ,
  HULL_BOW_STATION_Z,
  hullStation,
  NET_CUTTER,
  PROPELLERS,
  rakeShift,
  RUDDERS,
  STERN_PLANES,
  STERN_TORPEDO_SHUTTER,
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
const lowerHull = boxUv(ATLAS.lowerHullPaint, 4.2, 1.3);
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
 * Tapered multi-station horizontal foil spanning along X (stations ordered from inner
 * to outer, or port to starboard), built with NACA 00xx sections.
 */
function taperedHorizontalFoil(
  b: MeshBuilder,
  stations: readonly {
    readonly x: number;
    readonly zLe: number;
    readonly y: number;
    readonly chord: number;
    readonly thickness: number;
  }[],
  pts: number,
): number {
  const rings = stations.map((st) =>
    foilSection(st.chord, st.thickness, pts).map(([dz, dy]) => vec3(st.x, st.y + dy, st.zLe + dz)),
  );
  const first = loft(b, rings, { closed: true, orientOutward: true });
  const sign = Math.sign(stations[stations.length - 1]!.x - stations[0]!.x) || 1;
  cap(b, rings[rings.length - 1]!, vec3(sign, 0, 0));
  cap(b, rings[0]!, vec3(-sign, 0, 0));
  return first;
}

/**
 * Tapered multi-station vertical foil spanning along Y (stations ordered bottom -> top),
 * built with NACA 00xx sections for authentic Type VIIC spade rudders.
 */
function taperedVerticalFoil(
  b: MeshBuilder,
  x: number,
  stations: readonly {
    readonly y: number;
    readonly zLe: number;
    readonly chord: number;
    readonly thickness: number;
  }[],
  pts: number,
): number {
  const rings = stations.map((st) =>
    foilSection(st.chord, st.thickness, pts).map(([dz, dx]) => vec3(x + dx, st.y, st.zLe + dz)),
  );
  const first = loft(b, rings, { closed: true, orientOutward: true });
  cap(b, rings[rings.length - 1]!, vec3(0, 1, 0));
  cap(b, rings[0]!, vec3(0, -1, 0));
  return first;
}

/**
 * Three-bladed broad-tip WWII Type VIIC manganese-bronze propeller centred at the origin,
 * axis +Z (broad skewed cloverleaf blades + tapered conical aft spinner cap).
 */
function propeller(b: MeshBuilder, detail: number, handed: 1 | -1): number {
  const first = b.vertexCount;
  const { radius, blades } = PROPELLERS;
  const seg = detail === 0 ? 18 : 8;
  // Conical aft spinner nut + machined bronze boss.
  const hub = lathe(
    b,
    [
      [0, -0.34],
      [0.09, -0.27],
      [0.155, -0.14],
      [0.175, -0.02],
      [0.17, 0.14],
      [0.135, 0.25],
      [0.1, 0.3],
      [0, 0.31],
    ],
    seg,
  );
  b.place({ rx: Math.PI / 2 }, hub);
  const sections = detail === 0 ? 11 : detail === 1 ? 6 : 4;
  const around = detail === 0 ? 12 : detail === 1 ? 6 : 5;
  const pitch = 1.48; // metres per turn (P/D ~ 0.97)
  for (let k = 0; k < blades; k++) {
    const rings: Vec3[][] = [];
    for (let i = 0; i <= sections; i++) {
      const t = i / sections;
      const r = 0.14 + t * (radius - 0.14);
      // Broad rounded elliptical paddle planform matching U-995 Type VIIC bronze screws.
      const envelope = Math.pow(Math.sin(Math.PI * (0.17 + 0.78 * t)), 0.68);
      const chord = 0.56 * envelope * (1 - 0.1 * t * t) + 0.04;
      const thick = 0.048 * (1 - 0.8 * t) + 0.008;
      const beta = Math.atan2(pitch, 2 * Math.PI * r) * handed;
      const skewTangential = 0.065 * t * t * handed;
      const rakeAft = -0.055 * t;
      const ring: Vec3[] = [];
      for (let j = 0; j < around; j++) {
        const a = (j / around) * Math.PI * 2;
        const cx = (Math.cos(a) * chord) / 2;
        const cy = (Math.sin(a) * thick) / 2;
        // Blade section in the plane tangent to the circle of radius r, rotated by pitch.
        const along = cx * Math.cos(beta) - cy * Math.sin(beta) + skewTangential;
        const axial = cx * Math.sin(beta) + cy * Math.cos(beta) + rakeAft;
        ring.push(vec3(along, r, axial));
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
// Weapons (8.8 cm SK C/35 deck gun + 2 cm Flak C/30).
// ---------------------------------------------------------------------------

/**
 * 8.8 cm SK C/35 L/45 deck gun:
 * - pedestal (static on foredeck)
 * - carriage (`deckGunTraverse`: turntable, cheeks, handwheels, shoulder braces)
 * - cradle (`deckGunElevation`: recoil sleeve, hydraulic cylinders, elevating optical sight)
 * - barrel (`deckGunRecoil`: recoiling 88 mm tube, breech block, operating lever)
 * - breech (`deckGunBreech`: wedge block and lever, opens after each shot)
 * - tampion (`deckGunTampion`: removable muzzle plug shown when stowed/submerged)
 */
function deckGun(
  detail: number,
  s: MaterialBuilders,
  carriage: MaterialBuilders,
  cradle: MaterialBuilders,
  barrel: MaterialBuilders,
  breech: MaterialBuilders,
  tampion: MaterialBuilders,
): void {
  const seg = detail === 0 ? 24 : detail === 1 ? 14 : 8;
  // 1. Static armored pedestal bolted to the foredeck at DECK_GUN_Z.
  const base = deckTop(DECK_GUN_Z);
  let first = lathe(
    s.paint,
    [
      [0.5, 0],
      [0.49, 0.045],
      [0.37, 0.11],
      [0.27, 0.52],
      [0.28, 0.61],
      [0.33, 0.66],
      [0, 0.661],
    ],
    seg,
  );
  s.paint.place({ y: base.y, z: DECK_GUN_Z }, first);
  s.paint.mapUvs(weathered, first);
  if (detail === 0) {
    // Deck flange bolts and upper bronze/steel training gear ring.
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      first = cylinder(s.palette, 0.018, base.y + 0.04, base.y + 0.075, 6);
      s.palette.place({ x: Math.cos(a) * 0.43, z: DECK_GUN_Z + Math.sin(a) * 0.43 }, first);
      swatch(s.palette, first, 'gunSteel');
    }
    first = cylinder(s.palette, 0.34, base.y + 0.615, base.y + 0.655, 20);
    s.palette.place({ z: DECK_GUN_Z }, first);
    swatch(s.palette, first, 'gunSteel');
  }

  // 2. Traversing carriage (relative to traverse pivot at top of pedestal).
  first = cylinder(carriage.paint, 0.34, 0, 0.075, seg);
  carriage.paint.mapUvs(weathered, first);
  for (const side of [1, -1]) {
    // Twin armored trunnion side cheeks.
    first = extrude(
      carriage.paint,
      [
        [-0.4, 0.06],
        [0.38, 0.06],
        [0.17, 0.68],
        [-0.19, 0.68],
      ],
      0.048,
    );
    carriage.paint.place({ ry: -Math.PI / 2, x: side * 0.21 }, first);
    carriage.paint.mapUvs(weathered, first);
    if (detail <= 1) {
      // Trunnion bearing cap on top of each cheek (centered at y = DECK_GUN_TRUNNION_HEIGHT).
      first = cylinder(carriage.palette, 0.082, -0.045, 0.045, 10);
      carriage.palette.place(
        { rz: Math.PI / 2, x: side * 0.21, y: DECK_GUN_TRUNNION_HEIGHT },
        first,
      );
      swatch(carriage.palette, first, 'gunSteel');
      // Handwheels: training (starboard) and elevation (port), with gear housing and spoke hub.
      first = box(carriage.paint, 0.08, 0.14, 0.14, 0.015, 1);
      carriage.paint.place({ x: side * 0.27, y: 0.37, z: -0.14 }, first);
      carriage.paint.mapUvs(weathered, first);
      const wheel: Vec3[] = [];
      for (let i = 0; i <= 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        wheel.push(vec3(side * 0.49, 0.37 + Math.cos(a) * 0.14, -0.14 + Math.sin(a) * 0.14));
      }
      first = tube(carriage.palette, wheel, 0.014, 5);
      swatch(carriage.palette, first, 'blackPaint');
      first = beam(
        carriage.paint,
        vec3(side * 0.24, 0.37, -0.14),
        vec3(side * 0.49, 0.37, -0.14),
        0.036,
        0.036,
      );
      carriage.paint.mapUvs(weathered, first);
      // Tubular shoulder-brace arms and padded shoulder rests for the gunlayers.
      first = tube(
        carriage.paint,
        [
          vec3(side * 0.22, 0.48, -0.24),
          vec3(side * 0.41, 0.62, -0.48),
          vec3(side * 0.43, 0.7, -0.66),
        ],
        0.02,
        6,
      );
      carriage.paint.mapUvs(weathered, first);
      first = box(carriage.palette, 0.055, 0.21, 0.24, 0.028, 2);
      carriage.palette.place({ x: side * 0.43, y: 0.72, z: -0.68 }, first);
      swatch(carriage.palette, first, 'rubber');
    }
  }
  if (detail === 0) {
    // Transverse tie bar and rear shell-casing deflector guard beneath the breech.
    first = box(carriage.paint, 0.38, 0.06, 0.16, 0.01, 1);
    carriage.paint.place({ y: 0.26, z: 0.18 }, first);
    carriage.paint.mapUvs(weathered, first);
    first = tube(
      carriage.palette,
      [
        vec3(-0.22, 0.24, -0.34),
        vec3(-0.22, 0.22, -0.78),
        vec3(0.22, 0.22, -0.78),
        vec3(0.22, 0.24, -0.34),
      ],
      0.015,
      5,
    );
    swatch(carriage.palette, first, 'gunSteel');
  }

  // 3. Elevating recoil cradle and articulated optical sight (relative to trunnion pivot).
  // Outer tubular cradle sleeve housing the sliding barrel jacket.
  first = cylinder(cradle.paint, 0.158, -0.56, 0.86, seg);
  cradle.paint.place({ rx: Math.PI / 2 }, first);
  cradle.paint.mapUvs(weathered, first);
  // Twin hydraulic recoil & recuperator cylinders beneath the cradle sleeve.
  for (const side of [1, -1]) {
    first = cylinder(cradle.paint, 0.058, -0.5, 1.06, Math.max(8, seg / 2));
    cradle.paint.place({ rx: Math.PI / 2, x: side * 0.082, y: -0.18 }, first);
    cradle.paint.mapUvs(weathered, first);
    if (detail === 0) {
      first = cylinder(cradle.palette, 0.064, 1.04, 1.11, 10);
      cradle.palette.place({ rx: Math.PI / 2, x: side * 0.082, y: -0.18 }, first);
      swatch(cradle.palette, first, 'bronze');
    }
  }
  if (detail <= 1) {
    // Elevation toothed quadrant arc under the port cheek.
    const arc: Vec3[] = [];
    for (let i = 0; i <= 10; i++) {
      const a = -0.55 + (i / 10) * 0.95;
      arc.push(vec3(-0.18, -Math.cos(a) * 0.34, -0.04 + Math.sin(a) * 0.34));
    }
    first = tube(cradle.palette, arc, 0.016, 4);
    swatch(cradle.palette, first, 'gunSteel');

    // Articulated U-boot-Zielfernrohr optical sight mounted on port side of cradle (elevates with barrel).
    first = beam(cradle.paint, vec3(-0.14, 0.06, -0.08), vec3(-0.35, 0.18, -0.12), 0.036, 0.042);
    cradle.paint.mapUvs(weathered, first);
    first = box(cradle.paint, 0.1, 0.13, 0.34, 0.018, 1);
    cradle.paint.place({ x: -0.36, y: 0.19, z: -0.14 }, first);
    cradle.paint.mapUvs(weathered, first);
    // Optical telescope tube + objective hood + rubber brow/eyecup.
    first = cylinder(cradle.palette, 0.034, -0.42, 0.24, 10);
    cradle.palette.place({ rx: Math.PI / 2, x: -0.36, y: 0.27, z: -0.1 }, first);
    swatch(cradle.palette, first, 'blackPaint');
    first = cylinder(cradle.palette, 0.042, 0.2, 0.28, 10);
    cradle.palette.place({ rx: Math.PI / 2, x: -0.36, y: 0.27, z: -0.1 }, first);
    swatch(cradle.palette, first, 'gunSteel');
    first = cylinder(cradle.palette, 0.038, -0.47, -0.41, 10);
    cradle.palette.place({ rx: Math.PI / 2, x: -0.36, y: 0.27, z: -0.1 }, first);
    swatch(cradle.palette, first, 'rubber');
    // Brass deflection / range elevation drum.
    first = cylinder(cradle.palette, 0.032, -0.04, 0.04, 8);
    cradle.palette.place({ rz: Math.PI / 2, x: -0.43, y: 0.21, z: -0.14 }, first);
    swatch(cradle.palette, first, 'bronze');
  }

  // 4. Recoiling barrel & sliding-wedge breech block (`deckGunRecoil`, slides along local -Z).
  // Historically proportioned 8.8 cm SK C/35 L/45 tube (muzzle at z = +2.95 m).
  first = lathe(
    barrel.palette,
    [
      [0, -0.62],
      [0.132, -0.6],
      [0.126, 0.82],
      [0.104, 0.88],
      [0.092, 1.55],
      [0.072, 2.82],
      [0.084, 2.87],
      [0.084, 2.94],
      [0.072, 2.95],
      [0.044, 2.95],
      [0.044, 2.76],
      [0, 2.755],
    ],
    seg,
  );
  barrel.palette.place({ rx: Math.PI / 2 }, first);
  swatch(barrel.palette, first, 'gunSteel');
  // Breech ring & horizontal sliding-wedge breech block (Keilverschluss).
  first = box(barrel.palette, 0.34, 0.31, 0.36, 0.028, 2);
  barrel.palette.place({ z: -0.78 }, first);
  swatch(barrel.palette, first, 'gunSteel');
  if (detail <= 1) {
    // Breech operating crank lever (starboard) and recoil lug connecting to hydraulic rods.
    first = beam(breech.palette, vec3(0.18, 0.06, -0.78), vec3(0.32, 0.16, -0.84), 0.024, 0.024);
    swatch(breech.palette, first, 'bronze');
    // Wedge block (`deckGunBreech`, slides to starboard) covering the chamber mouth.
    first = box(breech.palette, 0.22, 0.17, 0.16, 0.012, 1);
    breech.palette.place({ z: -0.91 }, first);
    swatch(breech.palette, first, 'gunSteel');
    first = cylinder(barrel.palette, 0.062, 0.955, 0.963, 14);
    barrel.palette.place({ rx: -Math.PI / 2 }, first);
    swatch(barrel.palette, first, 'blackPaint');
    first = box(barrel.palette, 0.24, 0.15, 0.12, 0.015, 1);
    barrel.palette.place({ y: -0.18, z: -0.68 }, first);
    swatch(barrel.palette, first, 'gunSteel');
  }

  // 5. Removable watertight muzzle tampion (shown only when stowed / submerged).
  first = cylinder(tampion.palette, 0.064, 2.93, 2.99, 10);
  tampion.palette.place({ rx: Math.PI / 2 }, first);
  swatch(tampion.palette, first, 'blackPaint');
}

export const DECK_GUN_TRAVERSE_PIVOT = (): Vec3 =>
  vec3(0, deckTop(DECK_GUN_Z).y + 0.66, DECK_GUN_Z);
export const DECK_GUN_TRUNNION_HEIGHT = 0.62;
/** Local +Z muzzle tip offset from the elevation/recoil pivot (m). Matches DEFAULT_DECK_GUN_CONFIG.barrelLengthM. */
export const DECK_GUN_MUZZLE_Z = 2.95;
/** Local optical sight eyepiece offset from `deckGunElevation` pivot (m). */
export const DECK_GUN_SIGHT_EYE_LOCAL: Vec3 = Object.freeze(vec3(-0.36, 0.27, -0.6));
/** Local normal gunner eye offset from `deckGunTraverse` pivot (m). */
export const DECK_GUN_GUNNER_EYE_LOCAL: Vec3 = Object.freeze(vec3(-0.44, 1.04, -1.62));

/** 2 cm Flak C/30 on its Sockel C/30 pedestal in the centre of the circular Wintergarten. */
function flak(
  detail: number,
  s: MaterialBuilders,
  mount: MaterialBuilders,
  gun: MaterialBuilders,
  recoil: MaterialBuilders,
  bolt: MaterialBuilders,
  magazine: MaterialBuilders,
): void {
  const seg = detail === 0 ? 18 : 8;
  // Conical Sockel C/30 pedestal bolted to the cantilevered Wintergarten grating.
  let first = lathe(
    s.paint,
    [
      [0.34, 0],
      [0.33, 0.05],
      [0.22, 0.14],
      [0.14, 0.3],
      [0.115, 0.92],
      [0.145, 0.98],
      [0, 0.982],
    ],
    seg,
  );
  s.paint.place({ y: TOWER.platformY, z: TOWER.platformCentreZ }, first);
  s.paint.mapUvs(weathered, first);

  // Traversing yoke, side cheeks, elevation handwheel and curved shoulder-rest braces.
  first = cylinder(mount.paint, 0.15, 0, 0.07, seg);
  mount.paint.mapUvs(weathered, first);
  for (const side of [1, -1]) {
    first = box(mount.paint, 0.045, 0.34, 0.28, 0.012, 1);
    mount.paint.place({ x: side * 0.13, y: 0.17 }, first);
    mount.paint.mapUvs(weathered, first);
    if (detail === 0) {
      // Twin curved tubular shoulder braces with padded leather/orange rests (matching reference).
      first = tube(
        mount.palette,
        [
          vec3(side * 0.14, 0.24, -0.06),
          vec3(side * 0.3, 0.14, -0.44),
          vec3(side * 0.28, -0.06, -0.58),
        ],
        0.017,
        5,
      );
      swatch(mount.palette, first, 'greyPaint');
      first = box(mount.palette, 0.06, 0.16, 0.09, 0.02, 1);
      mount.palette.place({ x: side * 0.28, y: -0.06, z: -0.58 }, first);
      swatch(mount.palette, first, 'rustySteel');
      // Training/elevation handwheel on each side.
      const wheel: Vec3[] = [];
      for (let i = 0; i <= 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        wheel.push(vec3(side * 0.24, 0.18 + Math.cos(a) * 0.09, 0.02 + Math.sin(a) * 0.09));
      }
      first = tube(mount.palette, wheel, 0.011, 4);
      swatch(mount.palette, first, 'blackPaint');
    }
  }

  // Elevating 2 cm C/30 receiver, recoil cradle, side magazine, barrel and flash hider.
  first = box(gun.paint, 0.18, 0.22, 0.78, 0.025, 1);
  gun.paint.mapUvs(weathered, first);
  first = cylinder(recoil.palette, 0.055, -0.22, 0.56, 10);
  recoil.palette.place({ rx: Math.PI / 2, y: 0.06 }, first);
  swatch(recoil.palette, first, 'gunSteel');
  // Long slender 2 cm barrel + conical flash suppressor.
  first = lathe(
    recoil.palette,
    [
      [0.036, 0.42],
      [0.028, 0.95],
      [0.023, 1.72],
      [0.036, 1.78],
      [0.044, 1.92],
      [0.028, 1.93],
      [0, 1.931],
    ],
    detail === 0 ? 12 : 8,
  );
  recoil.palette.place({ rx: Math.PI / 2, y: 0.05 }, first);
  swatch(recoil.palette, first, 'gunSteel');
  // Cocking handle on the starboard side of the receiver.
  first = box(bolt.palette, 0.05, 0.03, 0.1, 0.008, 1);
  bolt.palette.place({ x: 0.105, y: 0.075, z: 0.16 }, first);
  swatch(bolt.palette, first, 'gunSteel');
  first = cylinder(bolt.palette, 0.012, 0.12, 0.19, 6);
  bolt.palette.place({ rz: -Math.PI / 2, y: 0.075, z: 0.16 }, first);
  swatch(bolt.palette, first, 'bronze');
  // 20-round side box magazine (port side).
  first = box(magazine.palette, 0.06, 0.24, 0.18, 0.01, 1);
  magazine.palette.place({ x: -0.14, y: 0.02, z: 0.12 }, first);
  swatch(magazine.palette, first, 'gunSteel');
  if (detail === 0) {
    // Open spider-web AA ring sight.
    const ring: Vec3[] = [];
    for (let i = 0; i <= 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      ring.push(vec3(0.08 + Math.cos(a) * 0.085, 0.23 + Math.sin(a) * 0.085, 0.48));
    }
    first = tube(gun.palette, ring, 0.007, 4);
    swatch(gun.palette, first, 'gunSteel');
  }
}

export const FLAK_TRAVERSE_PIVOT = (): Vec3 =>
  vec3(0, TOWER.platformY + 0.98, TOWER.platformCentreZ);
export const FLAK_TRUNNION_HEIGHT = 0.22;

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
  const pts = detail === 0 ? 9 : detail === 1 ? 5 : 3;
  for (const side of [1, -1] as const) {
    const root = surfaceHalfWidth(side > 0 ? 'starboard' : 'port', z, y) - 0.12;
    const first = taperedHorizontalFoil(
      b.paint,
      [
        { x: side * root, zLe: z + chordM * 0.52, y, chord: chordM * 1.04, thickness: 0.13 },
        {
          x: side * (root + spanM * 0.68),
          zLe: z + chordM * 0.48,
          y,
          chord: chordM * 0.92,
          thickness: 0.115,
        },
        {
          x: side * (root + spanM),
          zLe: z + chordM * 0.34,
          y,
          chord: chordM * 0.62,
          thickness: 0.095,
        },
      ],
      pts,
    );
    b.paint.place({ x: -origin.x, y: -origin.y, z: -origin.z }, first);
    b.paint.mapUvs(lowerHull, first);
    if (detail <= 1) {
      // Cast fold-hinge knuckle at the root of each bow hydroplane.
      const hinge = cylinder(b.paint, 0.11, -0.18, 0.18, detail === 0 ? 10 : 6);
      b.paint.place(
        { rx: Math.PI / 2, x: side * (root + 0.08) - origin.x, y: y - origin.y, z: z - origin.z },
        hinge,
      );
      b.paint.mapUvs(lowerHull, hinge);
    }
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
    b.paint.mapUvs(lowerHull, first);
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

/**
 * Stockless Kriegsmarine bower anchor stowed in its starboard hawse pocket. The pocket is the
 * dark recess baked into the hull texture; the collar and the anchor follow the curved, raked
 * bow plating (station-by-station surface points and the local plan slope) so they sit flush
 * instead of standing off the narrowing bow as a flat disc.
 */
function anchor(b: MaterialBuilders): void {
  const side = ANCHOR.side;
  const sign = side === 'starboard' ? 1 : -1;
  const hullX = (stationZ: number, y: number): number => sign * surfaceHalfWidth(side, stationZ, y);
  const worldZ = (stationZ: number, y: number): number => stationZ + rakeShift(stationZ, y);
  // Plan slope of the plating at the pocket: yaw that lays parts along the bow surface.
  const slope = (hullX(ANCHOR.z + 0.1, ANCHOR.y) - hullX(ANCHOR.z - 0.1, ANCHOR.y)) / 0.2;
  const ry = Math.atan(slope);

  // Slim hawse-pocket rim, flush with the plating all the way round the oval.
  const rimPts: Vec3[] = [];
  for (let i = 0; i <= 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    const zs = ANCHOR.z + Math.cos(a) * 0.45;
    const y = ANCHOR.y + Math.sin(a) * 0.37;
    rimPts.push(vec3(hullX(zs, y) + sign * 0.008, y, worldZ(zs, y)));
  }
  let first = tube(b.paint, rimPts, 0.022, 6);
  b.paint.mapUvs(weathered, first);

  // Parts sit just proud of the pocket floor (dark painted forged steel, light rust only).
  const seat = (y: number, proud: number): { x: number; z: number } => ({
    x: hullX(ANCHOR.z, y) + sign * proud,
    z: worldZ(ANCHOR.z, y),
  });
  // Heavy forged shank seated upward into the hawsepipe.
  first = box(b.palette, 0.085, 0.56, 0.095, 0.02, 1);
  const shank = seat(ANCHOR.y + 0.06, 0.03);
  b.palette.place({ ...shank, y: ANCHOR.y + 0.06, rx: -0.14, ry }, first);
  swatch(b.palette, first, 'gratingDark');
  // Crown block at base of the stockless anchor.
  first = box(b.palette, 0.13, 0.14, 0.44, 0.035, 2);
  const crown = seat(ANCHOR.y - 0.22, 0.045);
  b.palette.place({ ...crown, y: ANCHOR.y - 0.22, ry }, first);
  swatch(b.palette, first, 'gratingDark');
  // Twin swept triangular flukes hugging the bow plating.
  for (const dz of [-0.18, 0.18]) {
    first = extrude(
      b.palette,
      [
        [-0.08, -0.04],
        [0.08, -0.04],
        [0.055, 0.34],
        [0, 0.42],
        [-0.055, 0.34],
      ],
      0.048,
    );
    const zs = ANCHOR.z + dz;
    const y = ANCHOR.y - 0.18;
    b.palette.place(
      {
        ry: sign * (Math.PI / 2) + ry,
        rx: dz > 0 ? 0.18 : -0.18,
        x: hullX(zs, y) + sign * 0.035,
        y,
        z: worldZ(zs, y),
      },
      first,
    );
    swatch(b.palette, first, 'gratingDark');
  }
}

/** Ordered perimeter of a hull patch, starting at its lower aft corner. */
function openingRim(rings: readonly (readonly Vec3[])[]): Vec3[] {
  const rim = rings.map((ring) => ring[0]!);
  rim.push(...rings.at(-1)!.slice(1));
  for (let row = rings.length - 2; row >= 0; row--) rim.push(rings[row]!.at(-1)!);
  const aft = rings[0]!;
  for (let col = aft.length - 2; col > 0; col--) rim.push(aft[col]!);
  return rim;
}

function muzzleRing(center: Vec3, normal: Vec3, radius: number, inset = 0): Vec3[] {
  const ring: Vec3[] = [];
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    const across = Math.cos(a) * radius;
    ring.push(
      vec3(
        center.x + normal.z * across - normal.x * inset,
        center.y + Math.sin(a) * radius,
        center.z - normal.x * across - normal.z * inset,
      ),
    );
  }
  return ring;
}

const MUZZLE_RADIUS_M = 0.25;
const MUZZLE_RIM_RADIUS_M = 0.285;

function torpedoMuzzle(
  b: MeshBuilder,
  center: Vec3,
  normal: Vec3,
  depthM: number,
  innerRadius = MUZZLE_RADIUS_M,
  rimRadius = MUZZLE_RIM_RADIUS_M,
  detailed = true,
): void {
  const outer = muzzleRing(center, normal, rimRadius);
  const gasketOuter = muzzleRing(center, normal, innerRadius + (rimRadius - innerRadius) * 0.42);
  const inner = muzzleRing(center, normal, innerRadius);
  const throat = muzzleRing(center, normal, innerRadius, Math.min(0.32, depthM * 0.24));
  const midBore = muzzleRing(center, normal, innerRadius * 0.985, Math.min(0.92, depthM * 0.62));
  const bottom = muzzleRing(center, normal, innerRadius * 0.96, depthM);

  // Machined bare-steel muzzle face flange + recessed watertight rubber sealing ring.
  let first = loft(b, [outer, gasketOuter], { closed: true });
  swatch(b, first, 'bareSteel');
  first = loft(b, [gasketOuter, inner], { closed: true });
  swatch(b, first, 'rubber');

  // Thickened outer collar sleeve so the muzzle catches glancing light inside the recess.
  const collarBack = muzzleRing(center, normal, rimRadius + 0.008, 0.1);
  first = loft(b, [collarBack, outer], { closed: true });
  swatch(b, first, 'gunSteel');

  // Multi-zone recessed cylindrical bore (graduated shading instead of a flat black void).
  first = loft(b, [inner, throat], { closed: true });
  swatch(b, first, 'gunSteel');
  b.shade(() => 0.92, first);

  first = loft(b, [throat, midBore], { closed: true });
  swatch(b, first, 'gunSteel');
  b.shade(() => 0.62, first);

  first = loft(b, [midBore, bottom], { closed: true });
  swatch(b, first, 'blackPaint');
  b.shade(() => 0.48, first);

  // Rear inner breech bulkhead cap with raised circular breech boss.
  first = cap(b, bottom, normal);
  swatch(b, first, 'gunSteel');
  b.shade(() => 0.36, first);

  if (detailed) {
    // Four internal circumferential machined stiffening / guide rings catching depth light in the bore.
    for (const inset of [0.16, 0.42, 0.72, 1.05]) {
      if (inset >= depthM - 0.14) continue;
      const rA = muzzleRing(center, normal, innerRadius * 0.978, inset);
      const rB = muzzleRing(center, normal, innerRadius * 0.942, inset + 0.012);
      const rC = muzzleRing(center, normal, innerRadius * 0.942, inset + 0.038);
      const rD = muzzleRing(center, normal, innerRadius * 0.978, inset + 0.05);
      const ribFirst = loft(b, [rA, rB, rC, rD], { closed: true });
      swatch(b, ribFirst, 'bareSteel');
      const shadeVal = Math.max(0.28, 0.82 - inset * 0.34);
      b.shade(() => shadeVal, ribFirst);
    }

    // Recessed circular breech door boss at the far rear end of the tube bore.
    const breechCenter = vec3(
      center.x - normal.x * (depthM - 0.03),
      center.y,
      center.z - normal.z * (depthM - 0.03),
    );
    const breechRing = muzzleRing(breechCenter, normal, innerRadius * 0.42);
    const breechBack = muzzleRing(breechCenter, normal, innerRadius * 0.48, 0.035);
    const breechFirst = loft(b, [breechBack, breechRing], { closed: true });
    cap(b, breechRing, normal);
    swatch(b, breechFirst, 'bareSteel');
    b.shade(() => 0.44, breechFirst);

    // Top and bottom machined bronze torpedo guide rails inside the 533 mm tube bore.
    const railLen = Math.min(depthM * 0.78, 1.25);
    const railMid = vec3(
      center.x - normal.x * (railLen * 0.5 + 0.045),
      center.y,
      center.z - normal.z * (railLen * 0.5 + 0.045),
    );
    const yaw = Math.atan2(normal.x, normal.z);
    for (const ry of [-1, 1]) {
      const rail = box(b, 0.034, 0.022, railLen);
      b.place(
        {
          ry: yaw,
          x: railMid.x,
          y: railMid.y + ry * (innerRadius - 0.015),
          z: railMid.z,
        },
        rail,
      );
      swatch(b, rail, 'bronze');
    }

    // 10 machined hex flange bolts around the outer muzzle ring.
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * Math.PI * 2 + Math.PI / 10;
      const rBolt = innerRadius + (rimRadius - innerRadius) * 0.72;
      const across = Math.cos(a) * rBolt;
      const bx = center.x + normal.z * across + normal.x * 0.008;
      const by = center.y + Math.sin(a) * rBolt;
      const bz = center.z - normal.x * across + normal.z * 0.008;
      const bolt = box(b, 0.016, 0.016, 0.012);
      b.place({ x: bx, y: by, z: bz }, bolt);
      swatch(b, bolt, 'bareSteel');
    }
  }
}

function buildBowTorpedoDoor(
  opening: BowTorpedoOpening,
  staticParts: MaterialBuilders,
  group: (name: string, pivot: Vec3) => MaterialBuilders,
  detail: number,
): void {
  const {
    rings,
    uv,
    side,
    hinge,
    aftZ,
    foreZ,
    y,
    tubeLateralM,
    tubeForwardM,
    innerRadiusM,
    rimRadiusM,
  } = opening;
  const port = side === 'port';
  const sign = port ? -1 : 1;
  const rim = openingRim(rings);

  // Carve the compact armored launch recess cleanly to the centerline longitudinal bulkhead
  // so the 533 mm circular torpedo tube mouth fills the aperture as the clear focal point.
  const recess = rim.map((p) => vec3(sign * Math.min(0.028, Math.abs(p.x) * 0.45), p.y, p.z));
  const acrossHull = vec3(sign, 0, 0);

  const liner = staticParts.palette;
  // Tight machined steel surround bezel framing the recessed tube aperture.
  const rimInset = rim.map((p) => vec3(p.x - sign * 0.022, p.y, p.z));
  let first = loft(liner, [rim, rimInset], { closed: true, flip: !port });
  swatch(liner, first, 'bareSteel');
  liner.shade(() => 0.72, first);

  first = loft(liner, [rimInset, recess], { closed: true, flip: !port });
  swatch(liner, first, 'gunSteel');
  liner.shade(() => 0.7, first);

  first = cap(liner, recess, acrossHull);
  swatch(liner, first, 'gunSteel');
  liner.shade(() => 0.52, first);

  // Exact forward-facing (+Z) 533 mm torpedo tube muzzle seated prominently in the compact recess.
  const tubeX = sign * tubeLateralM;
  const tubeZ = tubeForwardM;
  const forwardNormal = vec3(0, 0, 1);
  torpedoMuzzle(
    liner,
    vec3(tubeX, y, tubeZ),
    forwardNormal,
    1.75,
    innerRadiusM,
    rimRadiusM,
    detail === 0,
  );

  if (detail === 0) {
    // Recessed vertical structural ribs along the inner centerline bulkhead & hull-hugging guide tracks.
    const midRow = rings[Math.floor(rings.length / 2)]!;
    const botY = midRow[0]!.y;
    const topY = midRow[midRow.length - 1]!.y;
    const troughH = Math.max(0.36, topY - botY - 0.06);
    for (const frac of [0.25, 0.52, 0.78]) {
      const sz = aftZ + (foreZ - aftZ) * frac;
      const sp = surfacePoint(side, sz, y).p;
      const rib = box(liner, 0.026, troughH, 0.036, 0.005, 1);
      liner.place({ x: sign * 0.042, y, z: sp.z }, rib);
      swatch(liner, rib, 'bareSteel');
      liner.shade(() => 0.64, rib);
    }

    // Curved upper & lower stainless shutter guide rails hugging the bow hull across full retraction travel.
    const railStartZ = aftZ + opening.retractDzM * 0.96;
    const railEndZ = foreZ - 0.04;
    const railSamples = 6;
    for (const railY of [botY + 0.022, topY - 0.022]) {
      const railPts: Vec3[] = [];
      for (let i = 0; i <= railSamples; i++) {
        const rz = railStartZ + ((railEndZ - railStartZ) * i) / railSamples;
        const sp = surfacePoint(side, rz, railY);
        railPts.push(vec3(sp.p.x + sign * 0.007, sp.p.y, sp.p.z));
      }
      const rail = tube(liner, railPts, 0.011, 6, true);
      swatch(liner, rail, 'gunSteel');
    }

    // Compact fore locking-dog catch lug tucked inside the forward rim.
    const forePt = surfacePoint(side, foreZ, y).p;
    const catchLug = box(liner, 0.026, 0.065, 0.036, 0.006, 1);
    liner.place({ x: forePt.x - sign * 0.018, y, z: forePt.z + 0.014 }, catchLug);
    swatch(liner, catchLug, 'gunSteel');
  }

  // Top-hinged recessed circular inner pressure door (Mündungsklappe) at LOD0.
  // Swings cleanly UPWARD strictly inside the recessed bay ceiling (zero outward projection).
  if (detail === 0) {
    const innerDoorRadius = innerRadiusM * 0.96;
    const innerPivot = vec3(tubeX, y + rimRadiusM + 0.008, tubeZ + 0.02);
    const innerDoor = group(opening.innerName, innerPivot);
    const backZ = tubeZ + 0.006;
    const frontZ = tubeZ + 0.032;
    const domeZ = tubeZ + 0.042;
    const backRing = muzzleRing(vec3(tubeX, y, backZ), forwardNormal, innerDoorRadius);
    const frontRing = muzzleRing(vec3(tubeX, y, frontZ), forwardNormal, innerDoorRadius);
    const domeRing = muzzleRing(vec3(tubeX, y, domeZ), forwardNormal, innerDoorRadius * 0.7);

    const innerStart = innerDoor.palette.vertexCount;
    const rimSide = loft(innerDoor.palette, [backRing, frontRing], { closed: true });
    swatch(innerDoor.palette, rimSide, 'bareSteel');
    const bevelFace = loft(innerDoor.palette, [frontRing, domeRing], { closed: true });
    swatch(innerDoor.palette, bevelFace, 'gunSteel');
    const domeCap = cap(innerDoor.palette, domeRing, forwardNormal);
    swatch(innerDoor.palette, domeCap, 'gunSteel');
    const backCap = cap(innerDoor.palette, backRing, vec3(0, 0, -1));
    swatch(innerDoor.palette, backCap, 'rubber');
    // Bronze central spindle nut + recessed cross stiffeners.
    const hub = cylinder(innerDoor.palette, 0.042, domeZ - 0.004, domeZ + 0.018, 10);
    innerDoor.palette.place({ rx: Math.PI / 2, x: tubeX, y }, hub);
    swatch(innerDoor.palette, hub, 'bronze');
    for (const rotZ of [0, Math.PI / 2]) {
      const bar = box(innerDoor.palette, innerDoorRadius * 1.28, 0.022, 0.014, 0.003, 1);
      innerDoor.palette.place({ rz: rotZ, x: tubeX, y, z: domeZ + 0.003 }, bar);
      swatch(innerDoor.palette, bar, 'blackPaint');
    }
    // Compact horizontal top hinge barrel on the upper rim of the inner pressure door.
    const topHinge = cylinder(innerDoor.palette, 0.016, -0.075, 0.075, 8);
    innerDoor.palette.place(
      { rz: Math.PI / 2, x: innerPivot.x, y: innerPivot.y, z: innerPivot.z },
      topHinge,
    );
    swatch(innerDoor.palette, topHinge, 'bareSteel');

    innerDoor.palette.place({ x: -innerPivot.x, y: -innerPivot.y, z: -innerPivot.z }, innerStart);
  }

  // Compact flush external hull shutter (Außenklappe) that unseats subtly and retracts aft
  // tightly along the curved bow plating (zero wing-like lateral projection).
  const pivot = vec3(hinge.x, hinge.y, hinge.z);
  const door = group(opening.name, pivot);
  const thickness = 0.036;
  const inner = rings.map((ring) => ring.map((p) => vec3(p.x - sign * thickness, p.y, p.z)));
  first = loft(door.paint, rings, { flip: port, uv: (row, col) => uv[row]![col]! });
  // Match surrounding bow hull shading (1.0) so closed shutters blend seamlessly into the hull.
  door.paint.shade(() => 1.0, first);
  const innerFirst = loft(door.palette, inner, { flip: !port });
  swatch(door.palette, innerFirst, 'gunSteel');
  const edgeFirst = loft(door.palette, [rim, openingRim(inner)], { closed: true, flip: port });
  swatch(door.palette, edgeFirst, 'bareSteel');

  if (detail === 0) {
    // Slim spline-curved inner stiffening ribs and guide shoes strictly inside the door thickness.
    const rowCount = rings.length;
    const colCount = rings[0]?.length ?? 0;
    const ribInset = thickness + 0.012;
    if (rowCount >= 2 && colCount >= 3) {
      for (const colFrac of [0.25, 0.75]) {
        const colIdx = Math.max(1, Math.min(colCount - 2, Math.round((colCount - 1) * colFrac)));
        const ribPath: Vec3[] = [];
        for (let r = 0; r < rowCount; r++) {
          const p = rings[r]![colIdx]!;
          ribPath.push(vec3(p.x - sign * ribInset, p.y, p.z));
        }
        const rib = tube(door.palette, ribPath, 0.012, 6, true);
        swatch(door.palette, rib, 'blackPaint');
      }
      for (const rowFrac of [0.3, 0.7]) {
        const rowIdx = Math.max(1, Math.min(rowCount - 2, Math.round((rowCount - 1) * rowFrac)));
        const gussetPath: Vec3[] = [];
        for (let c = 1; c < colCount - 1; c++) {
          const p = rings[rowIdx]![c]!;
          gussetPath.push(vec3(p.x - sign * ribInset, p.y, p.z));
        }
        if (gussetPath.length >= 2) {
          const gusset = tube(door.palette, gussetPath, 0.012, 6, true);
          swatch(door.palette, gusset, 'blackPaint');
        }
      }
    }
  }

  const offset = { x: -pivot.x, y: -pivot.y, z: -pivot.z };
  door.paint.place(offset, first);
  door.palette.place(offset, innerFirst);
}

/**
 * Integrated centerline stern deadwood, Tube V (Hecktorpedorohr) fairing and lower
 * aft-hydroplane skeg emerging seamlessly from the underside of the cruiser stern hull.
 */
function sternTubeHousingAndSkeg(detail: number, b: MaterialBuilders): void {
  const { z, y, radiusM } = STERN_TORPEDO_SHUTTER;
  const segs = detail === 0 ? 18 : 10;
  // Streamlined Tube V cylindrical housing tucked tightly against the stern belly (keelY ~ -1.60).
  const tubeRing = (rz: number, r: number, yShift = 0): Vec3[] => {
    const ring: Vec3[] = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      ring.push(vec3(Math.cos(a) * r, y + yShift + Math.sin(a) * r, rz));
    }
    return ring;
  };
  const rear = tubeRing(z, radiusM);
  const midAft = tubeRing(z + 0.85, radiusM + 0.025, 0.02);
  const mid = tubeRing(z + 2.2, radiusM + 0.06, 0.04);
  const fore = tubeRing(-27.6, radiusM + 0.1, 0.06);
  // Faces point outward: an inside-out fairing is culled from outside and bares the bore.
  const first = loft(b.paint, [rear, midAft, mid, fore], { closed: true, orientOutward: true });
  b.paint.mapUvs(lowerHull, first);
  b.paint.shade(() => 0.84, first);

  // Subtle painted muzzle bevel bridging outer fairing rim inward to the recessed steel muzzle.
  const rimInner: Vec3[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    rimInner.push(
      vec3(Math.cos(a) * MUZZLE_RIM_RADIUS_M, y + Math.sin(a) * MUZZLE_RIM_RADIUS_M, z),
    );
  }
  const bevel = loft(b.paint, [rear, rimInner], { closed: true, flip: true });
  b.paint.mapUvs(lowerHull, bevel);

  // Fairing fillet blending the upper flanks of Tube V smoothly into the curved hull underside.
  const upperStations = [-31.7, -30.7, -29.4, -27.8];
  const upperRings: Vec3[][] = upperStations.map((sz) => {
    const keelY = hullStation(sz).keelY;
    const topY = Math.max(y + 0.25, keelY + 0.26);
    const botY = y + 0.04;
    const hw = sz < -30.5 ? 0.27 : sz < -29.0 ? 0.32 : 0.38;
    return [
      vec3(-hw, botY, sz),
      vec3(hw, botY, sz),
      vec3(hw * 0.9, topY, sz),
      vec3(-hw * 0.9, topY, sz),
    ];
  });
  const upperFirst = loft(b.paint, upperRings, { closed: true, orientOutward: true });
  b.paint.mapUvs(lowerHull, upperFirst);
  b.paint.shade(() => 0.82, upperFirst);

  // Slim lower centerline deadwood / hydroplane drive skeg dropping below Tube V to the plane shaft.
  const planeY = STERN_PLANES.y;
  const planeZ = STERN_PLANES.z;
  // Top edge stays 12 cm inside the keel line so the skeg never floats below the hull.
  const seat = (sz: number): number => hullStation(sz).keelY + 0.12;
  const skegStations = [
    { sz: planeZ + 2.6, botY: -3.28, topY: seat(planeZ + 2.6), hw: 0.2 },
    { sz: planeZ + 1.4, botY: -3.18, topY: seat(planeZ + 1.4), hw: 0.16 },
    { sz: planeZ + 0.5, botY: -3.1, topY: seat(planeZ + 0.5), hw: 0.13 },
    { sz: planeZ - 0.18, botY: planeY - 0.16, topY: seat(planeZ - 0.18), hw: 0.11 },
    { sz: planeZ - 0.42, botY: planeY - 0.08, topY: seat(planeZ - 0.42), hw: 0.05 },
  ];
  const skegRings = skegStations.map((st) => [
    vec3(-st.hw * 0.75, st.botY, st.sz),
    vec3(st.hw * 0.75, st.botY, st.sz),
    vec3(st.hw, (st.botY + st.topY) * 0.5, st.sz),
    vec3(st.hw * 0.85, st.topY, st.sz),
    vec3(-st.hw * 0.85, st.topY, st.sz),
    vec3(-st.hw, (st.botY + st.topY) * 0.5, st.sz),
  ]);
  const skegFirst = loft(b.paint, skegRings, { closed: true, orientOutward: true });
  cap(b.paint, skegRings[skegRings.length - 1]!, vec3(0, 0, -1));
  b.paint.mapUvs(lowerHull, skegFirst);
  b.paint.shade(() => 0.8, skegFirst);
}

/** Single aft-facing muzzle & flush dark-painted hinged outer shutter door on Tube V. */
function buildSternTorpedoDoor(
  staticParts: MaterialBuilders,
  group: (name: string, pivot: Vec3) => MaterialBuilders,
  detail: number,
): void {
  const { name, z, y, radiusM } = STERN_TORPEDO_SHUTTER;
  const normal = vec3(0, 0, -1);
  const center = vec3(0, y, z);
  torpedoMuzzle(
    staticParts.palette,
    center,
    normal,
    0.72,
    MUZZLE_RADIUS_M,
    MUZZLE_RIM_RADIUS_M,
    detail === 0,
  );

  // Seat the circular hinged pressure shutter cleanly aft of the static muzzle face (z = -31.85)
  // so there is zero flange interpenetration when closed and clear rudder spacing when open.
  const coverRadius = radiusM - 0.008;
  const backZ = z - 0.006;
  const outerZ = z - 0.048;
  const domeZ = z - 0.062;
  const pivot = vec3(-coverRadius - 0.016, y, z - 0.022);

  // Heavy cast vertical port hinge knuckles & starboard locking catch block.
  for (const hy of [-0.14, 0.14]) {
    const k = cylinder(
      staticParts.palette,
      0.022,
      y + hy - 0.036,
      y + hy + 0.036,
      detail === 0 ? 10 : 6,
    );
    staticParts.palette.place({ x: pivot.x, z: pivot.z }, k);
    swatch(staticParts.palette, k, 'gunSteel');
    if (detail === 0) {
      const pin = cylinder(staticParts.palette, 0.011, y + hy - 0.046, y + hy + 0.046, 6);
      staticParts.palette.place({ x: pivot.x, z: pivot.z }, pin);
      swatch(staticParts.palette, pin, 'bareSteel');
    }
  }
  const latch = box(staticParts.palette, 0.042, 0.075, 0.048, 0.008, 1);
  staticParts.palette.place({ x: coverRadius + 0.014, y, z: z - 0.018 }, latch);
  swatch(staticParts.palette, latch, 'gunSteel');

  const door = group(name, pivot);
  const face = muzzleRing(vec3(0, y, outerZ), normal, coverRadius);
  const dome = muzzleRing(vec3(0, y, domeZ), normal, coverRadius * 0.72);
  const back = muzzleRing(vec3(0, y, backZ), normal, coverRadius);
  const paintUv = (p: Vec3): [number, number] =>
    ATLAS.lowerHullPaint.uv(0.5 + p.x, 0.5 + (p.y - y));
  // Beveled painted outer pressure dish matching Tube V housing shading (0.84).
  const first = loft(door.paint, [face, dome], { closed: true, flip: true });
  door.paint.mapUvs((px, py) => ATLAS.lowerHullPaint.uv(0.5 + px, 0.5 + (py - y)), first);
  cap(door.paint, dome, normal, paintUv);
  door.paint.shade(() => 0.84, first);

  const edgeFirst = loft(door.palette, [face, back], { closed: true, orientOutward: true });
  swatch(door.palette, edgeFirst, 'bareSteel');
  const backCap = cap(door.palette, back, vec3(0, 0, 1));
  swatch(door.palette, backCap, 'rubber');
  if (detail === 0) {
    // Recessed inner structural cross-ribs (strictly aft of static muzzle face) & hinge straps.
    const hRib = box(door.palette, coverRadius * 1.38, 0.032, 0.012, 0.003, 1);
    door.palette.place({ x: 0, y, z: backZ - 0.002 }, hRib);
    swatch(door.palette, hRib, 'gunSteel');
    const vRib = box(door.palette, 0.032, coverRadius * 1.38, 0.012, 0.003, 1);
    door.palette.place({ x: 0, y, z: backZ - 0.002 }, vRib);
    swatch(door.palette, vRib, 'gunSteel');
    for (const hy of [-0.14, 0.14]) {
      const strap = box(door.palette, 0.15, 0.036, 0.024, 0.006, 1);
      door.palette.place({ x: pivot.x + 0.08, y: y + hy, z: pivot.z - 0.004 }, strap);
      swatch(door.palette, strap, 'gunSteel');
    }
  }
  const offset = { x: -pivot.x, y: -pivot.y, z: -pivot.z };
  door.paint.place(offset, first);
  door.palette.place(offset, edgeFirst);
}

// ---------------------------------------------------------------------------
// Stern: shaft bossings, sleek A-bracket struts, rudder glands, planes, rudders.
// Matches U-995 / Type VIIC anatomy: cantilevered twin rudders directly under
// the broad cruiser stern overhang, tapered aft hydroplanes right behind the
// twin bronze screws, no boxy external stern truss frame.
// ---------------------------------------------------------------------------

function shafts(detail: number, b: MaterialBuilders): void {
  const seg = detail === 0 ? 12 : 6;
  for (const side of [1, -1] as const) {
    const sideName = side > 0 ? 'starboard' : 'port';
    const hub = vec3(side * PROPELLERS.x, PROPELLERS.y, PROPELLERS.z + 0.28);
    // Streamlined shaft bossing emerging from the lower aft quarter (z = -24.2 -> -28.6).
    const entryZ = -24.2;
    const entryY = PROPELLERS.y + 0.36;
    const entry = vec3(
      side * Math.min(PROPELLERS.x - 0.14, surfaceHalfWidth(sideName, entryZ, entryY) - 0.36),
      entryY,
      entryZ,
    );
    const path = [
      entry,
      lerpVec(entry, hub, 0.38),
      lerpVec(entry, hub, 0.66),
      lerpVec(entry, hub, 0.8),
    ];
    let first = tube(b.paint, path, (i) => [0.3, 0.23, 0.16, 0.115][i]!, seg, true);
    b.paint.mapUvs(lowerHull, first);
    b.paint.shade(() => 0.84, first);

    // Exposed machined bare-steel propeller shaft running into the bronze screw hub.
    first = tube(b.palette, [lerpVec(entry, hub, 0.78), hub], 0.082, seg, false);
    swatch(b.palette, first, 'bareSteel');

    // Sleek hydrodynamically profiled angled shaft strut (matching U-995 upper A-bracket strut).
    const strutAt = lerpVec(entry, hub, 0.9);
    const hullTop = vec3(side * (PROPELLERS.x - 0.24), -1.78, strutAt.z + 0.26);
    first = beam(b.paint, hullTop, strutAt, 0.072, 0.28, 0.025);
    b.paint.mapUvs(lowerHull, first);
    b.paint.shade(() => 0.84, first);

    // Subtle lower horizontal stabilizer strut tying the shaft barrel cleanly to the lower skeg.
    const skegIn = vec3(side * 0.08, PROPELLERS.y - 0.04, strutAt.z + 0.08);
    first = beam(b.paint, skegIn, strutAt, 0.055, 0.2, 0.02);
    b.paint.mapUvs(lowerHull, first);
    b.paint.shade(() => 0.8, first);

    // Streamlined cylindrical shaft bearing barrel around the strut junction.
    first = lathe(
      b.paint,
      [
        [0.095, -0.26],
        [0.132, -0.18],
        [0.132, 0.18],
        [0.105, 0.26],
      ],
      detail === 0 ? 12 : 6,
    );
    b.paint.place({ rx: Math.PI / 2, x: strutAt.x, y: strutAt.y, z: strutAt.z }, first);
    b.paint.mapUvs(lowerHull, first);
  }
}

/**
 * Heavy cast cylindrical rudder stock glands emerging directly from the curved stern
 * hull underside, plus the aft hydroplane shaft housing on the lower skeg.
 */
function sternAppendageMounts(detail: number, b: MaterialBuilders): void {
  const seg = detail === 0 ? 16 : 8;
  const planeY = STERN_PLANES.y;
  const planeZ = STERN_PLANES.z;

  // Twin cast cylindrical rudder stock bossings & lower gland collars embedded in the stern hull.
  for (const side of [1, -1] as const) {
    const rx = side * RUDDERS.x;
    const rz = RUDDERS.z;
    const gland = lathe(
      b.paint,
      [
        [0.125, RUDDERS.topY - 0.02],
        [0.168, RUDDERS.topY + 0.02],
        [0.168, RUDDERS.topY + 0.1],
        [0.148, RUDDERS.topY + 0.14],
        [0.155, -1.12],
        [0.19, -0.92],
        [0.19, -0.78],
      ],
      seg,
    );
    b.paint.place({ x: rx, z: rz }, gland);
    b.paint.mapUvs(lowerHull, gland);
    b.paint.shade((_x, y) => (y < RUDDERS.topY + 0.12 ? 0.72 : 0.84), gland);

    if (detail === 0) {
      // Cast steering-gland bolt flange ring right beneath the hull underside.
      const ringPts: Vec3[] = [];
      for (let i = 0; i <= 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        ringPts.push(vec3(rx + Math.cos(a) * 0.165, RUDDERS.topY + 0.06, rz + Math.sin(a) * 0.165));
      }
      const flange = tube(b.palette, ringPts, 0.018, 5);
      swatch(b.palette, flange, 'rustySteel');
    }
  }

  // Horizontal bearing housing sleeve on the centerline skeg for the aft hydroplane stock.
  const skegSleeve = cylinder(b.paint, 0.135, -0.24, 0.24, detail === 0 ? 12 : 6);
  b.paint.place({ rz: Math.PI / 2, y: planeY, z: planeZ + 0.06 }, skegSleeve);
  b.paint.mapUvs(lowerHull, skegSleeve);
  b.paint.shade(() => 0.82, skegSleeve);
}

/** Tapered Type VIIC aft hydroplanes with streamlined underside shaft tube and upper stop lugs. */
function sternPlanes(detail: number, b: MaterialBuilders, local: boolean): void {
  const { z, y, chordM, halfSpanM } = STERN_PLANES;
  const pts = detail === 0 ? 10 : detail === 1 ? 5 : 3;
  for (const side of [1, -1] as const) {
    const stations = [
      { x: side * 0.06, zLe: z + chordM * 0.5, y, chord: chordM * 1.03, thickness: 0.145 },
      { x: side * 1.32, zLe: z + chordM * 0.47, y, chord: chordM * 0.92, thickness: 0.128 },
      {
        x: side * (halfSpanM - 0.24),
        zLe: z + chordM * 0.36,
        y,
        chord: chordM * 0.64,
        thickness: 0.11,
      },
      { x: side * halfSpanM, zLe: z + chordM * 0.22, y, chord: chordM * 0.36, thickness: 0.09 },
    ];
    const first = taperedHorizontalFoil(b.paint, stations, pts);
    if (local) b.paint.place({ y: -y, z: -z }, first);
    b.paint.mapUvs(lowerHull, first);
    b.paint.shade(() => 0.88, first);

    if (detail === 0) {
      // Streamlined horizontal torque shaft bulge along the underside inboard span (visible on U-995).
      const shaft = cylinder(b.paint, 0.068, 0.12, halfSpanM - 0.26, 8);
      b.paint.place(
        {
          rz: -side * (Math.PI / 2),
          x: local ? 0 : 0,
          y: (local ? 0 : y) - 0.055,
          z: (local ? 0 : z) + 0.14,
        },
        shaft,
      );
      b.paint.mapUvs(lowerHull, shaft);

      // Small upper-surface stop/linkage lugs and zinc anode tabs along the plane (U-995 photo).
      for (const lx of [1.22, 1.68, 2.02]) {
        const lug = box(b.palette, 0.032, 0.075, 0.085, 0.008, 1);
        b.palette.place(
          { x: side * lx, y: (local ? 0 : y) + 0.072, z: (local ? 0 : z) + 0.04 },
          lug,
        );
        swatch(b.palette, lug, 'greyPaint');
      }
      // Rounded outer tip fairing cap.
      const tipCap = cylinder(b.paint, 0.042, -0.14, 0.16, 8);
      b.paint.place(
        {
          rx: Math.PI / 2,
          x: side * (halfSpanM - 0.01),
          y: local ? 0 : y,
          z: (local ? 0 : z) + 0.04,
        },
        tipCap,
      );
      b.paint.mapUvs(lowerHull, tipCap);
    }
  }
}

/**
 * Cantilevered Type VIIC spade rudder (free-hanging bottom tip, beveled top-aft shoulder,
 * thick downward-tapering NACA foil, painted dark lower-hull grey matching U-995).
 */
function rudder(detail: number, b: MaterialBuilders, side: 1 | -1, local: boolean): void {
  const { z, x, bottomY, topY, chordM } = RUDDERS;
  const pts = detail === 0 ? 10 : detail === 1 ? 5 : 3;
  const rx = side * x;
  const stations = [
    { y: bottomY, zLe: z + chordM * 0.26, chord: chordM * 0.64, thickness: 0.15 },
    { y: bottomY + 0.82, zLe: z + chordM * 0.3, chord: chordM * 0.84, thickness: 0.175 },
    { y: topY - 0.28, zLe: z + chordM * 0.33, chord: chordM * 1.02, thickness: 0.195 },
    { y: topY, zLe: z + chordM * 0.33, chord: chordM * 0.72, thickness: 0.21 },
  ];
  const first = taperedVerticalFoil(b.paint, rx, stations, pts);
  if (local) b.paint.place({ x: -rx, z: -z }, first);
  b.paint.mapUvs(lowerHull, first);
  b.paint.shade((_px, py) => (py > topY - 0.22 ? 0.78 : 0.88), first);

  // Recessed machined steel rudder stock spindle extending cleanly up into the hull bossing.
  const stock = cylinder(b.palette, 0.072, topY - 0.04, topY + 0.16, detail === 0 ? 10 : 6);
  if (!local) b.palette.place({ x: rx, z }, stock);
  swatch(b.palette, stock, 'gunSteel');

  if (detail === 0) {
    // Subtle welded horizontal access-cover / pintle reinforcement pads on both faces of the blade.
    for (const face of [1, -1]) {
      for (const py of [topY - 0.52, bottomY + 0.72]) {
        const pad = box(b.paint, 0.02, 0.11, 0.16, 0.005, 1);
        b.paint.place(
          { x: (local ? 0 : rx) + face * 0.088, y: py, z: (local ? 0 : z) - 0.12 },
          pad,
        );
        b.paint.mapUvs(lowerHull, pad);
      }
    }
  }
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
  const forePeak = vec3(0, NET_CUTTER.peakY + 0.05, NET_CUTTER.peakZ - 0.05);
  // Twin-fork forward jumping wire: single cable from bow net cutter splitting into
  // port and starboard branches at a Y-shackle ahead of the bridge, with ovoid porcelain
  // insulators on each branch (matching Turm 0 reference).
  const forkJunction = vec3(0, BRIDGE_TOP_Y + 0.06, 8.6);
  wire(b.palette, forePeak, forkJunction, 0.24, detail, false);
  if (detail === 0) {
    insulatorChain(b.palette, forePeak, forkJunction, detail);
  }
  for (const side of [1, -1]) {
    const corner = vec3(
      side * JUMPING_WIRE_TOWER_FORE_HALF_SPREAD,
      BRIDGE_TOP_Y + 0.04,
      JUMPING_WIRE_TOWER_FORE_Z,
    );
    const pts = bezier(
      forkJunction,
      lerpVec(forkJunction, corner, 0.5),
      corner,
      detail === 0 ? 12 : 6,
    );
    const first = tube(b.palette, pts, detail === 0 ? 0.009 : 0.013, detail === 0 ? 4 : 3);
    swatch(b.palette, first, 'wireRope');
    if (detail === 0) {
      // Two spaced brown porcelain insulators along each forward fork branch.
      const dir = normalize(sub(corner, forkJunction));
      const pitch = Math.atan2(-dir.y, Math.hypot(dir.x, dir.z));
      const yaw = Math.atan2(dir.x, dir.z);
      for (const t of [0.36, 0.72]) {
        const c = lerpVec(forkJunction, corner, t);
        const ins = lathe(
          b.palette,
          [
            [0, -0.09],
            [0.038, -0.065],
            [0.058, 0],
            [0.038, 0.065],
            [0, 0.09],
          ],
          10,
        );
        b.palette.place({ rx: Math.PI / 2 }, ins);
        b.palette.place({ rx: pitch, ry: yaw, x: c.x, y: c.y, z: c.z }, ins);
        swatch(b.palette, ins, 'porcelain');
      }
    }
  }

  // Stern A-frame jumping-wire post and the two aft jumping wires sweeping over the Wintergarten rail.
  const post = deckTop(STERN_WIRE_POST_Z);
  const postTop = vec3(0, post.y + 0.86, STERN_WIRE_POST_Z);
  const legSeg = detail === 0 ? 8 : 5;
  for (const side of [1, -1]) {
    const foot = vec3(side * Math.max(0.18, post.halfWidth - 0.05), post.y, STERN_WIRE_POST_Z);
    const leg = tube(b.palette, [foot, postTop], 0.028, legSeg, true);
    swatch(b.palette, leg, 'greyPaint');
  }
  let first = cylinder(b.palette, 0.025, postTop.y - 0.05, postTop.y + 0.22, legSeg);
  b.palette.place({ z: STERN_WIRE_POST_Z }, first);
  swatch(b.palette, first, 'greyPaint');
  if (detail === 0) {
    const aftFoot = deckTop(-32.7);
    const aftStay = tube(b.palette, [postTop, vec3(0, aftFoot.y, -32.7)], 0.012, 4);
    swatch(b.palette, aftStay, 'wireRope');
  }
  for (const side of [1, -1]) {
    const start = vec3(
      side * JUMPING_WIRE_TOWER_AFT_HALF_SPREAD,
      JUMPING_WIRE_TOWER_AFT_Y,
      JUMPING_WIRE_TOWER_AFT_Z,
    );
    const railGuide = vec3(side * 1.48, TOWER.platformY + 1.12, TOWER.platformCentreZ - 0.15);
    // Short span from bridge shoulder out to Wintergarten outer rail guide.
    first = tube(b.palette, [start, railGuide], detail === 0 ? 0.009 : 0.013, detail === 0 ? 4 : 3);
    swatch(b.palette, first, 'wireRope');
    // Main aft span from Wintergarten rail guide down to the stern post with porcelain insulators.
    wire(b.palette, railGuide, postTop, 0.3, detail, true);
    if (side < 0 && detail === 0) {
      const d = normalize(sub(postTop, railGuide));
      const s0 = vec3(
        railGuide.x + d.x * 0.25 - 0.05,
        railGuide.y + d.y * 0.25 + 0.04,
        railGuide.z + d.z * 0.25,
      );
      const s1 = vec3(
        railGuide.x + d.x * 1.35 - 0.05,
        railGuide.y + d.y * 1.35 + 0.03,
        railGuide.z + d.z * 1.35,
      );
      first = tube(b.palette, [s0, s1], 0.006, 3);
      swatch(b.palette, first, 'wireRope');
    }
  }
}

/** Early VIIC deck railings beside the gun and the tower, joined by wires (Feb 1941 mid bar). */
function deckRailings(detail: number, b: MaterialBuilders): void {
  const sides = detail === 0 ? 6 : 4;
  const front = [13.35, 11.9, 10.45, 9.0];
  const aft = [-3.6, -5.0, -6.4];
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
  const seg = detail === 0 ? 14 : 8;
  // Oblong watertight deck loading hatches (coaming rim + domed lid + hinge & dog-bar).
  const oblongHatches: Array<[number, number, number, number]> = [
    [0, 16.4, 1.55, 0.82], // forward torpedo loading hatch
    [0, -15.2, 1.38, 0.78], // aft torpedo loading hatch
    [0, -28.4, 0.74, 0.54], // aft steering-gear / stern tube access hatch
  ];
  for (const [x, z, len, w] of oblongHatches) {
    const d = deckTop(z);
    // Raised steel coaming collar.
    let first = box(b.palette, w, 0.065, len, 0.025, 1);
    b.palette.place({ x, y: d.y + 0.032, z }, first);
    swatch(b.palette, first, 'blackPaint');
    // Slightly inset beveled watertight lid.
    first = box(b.palette, w - 0.06, 0.036, len - 0.06, 0.015, 1);
    b.palette.place({ x, y: d.y + 0.072, z }, first);
    swatch(b.palette, first, 'gunSteel');
    if (detail === 0) {
      // Hinge bar & dog-clamp lugs.
      first = cylinder(b.palette, 0.02, -w * 0.36, w * 0.36, 6);
      b.palette.place({ rz: Math.PI / 2, x, y: d.y + 0.085, z: z - len * 0.46 }, first);
      swatch(b.palette, first, 'bareSteel');
      first = cylinder(b.palette, 0.095, d.y + 0.085, d.y + 0.115, 8);
      b.palette.place({ x, z }, first);
      swatch(b.palette, first, 'blackPaint');
    }
  }
  // Circular galley & escape hatch behind the tower.
  {
    const gz = -7.6;
    const d = deckTop(gz);
    let first = lathe(
      b.palette,
      [
        [0.44, 0],
        [0.44, 0.07],
        [0.4, 0.09],
        [0.37, 0.11],
        [0, 0.125],
      ],
      seg,
    );
    b.palette.place({ y: d.y, z: gz }, first);
    swatch(b.palette, first, 'blackPaint');
    if (detail === 0) {
      const wheel: Vec3[] = [];
      for (let i = 0; i <= 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        wheel.push(vec3(Math.cos(a) * 0.14, d.y + 0.145, gz + Math.sin(a) * 0.14));
      }
      first = tube(b.palette, wheel, 0.012, 4);
      swatch(b.palette, first, 'bareSteel');
    }
  }
  // Pressure-tight cylindrical 8.8 cm ready-use ammunition container (port, ahead of the gun).
  {
    const az = DECK_GUN_Z + 1.5;
    const d = deckTop(az);
    const first = lathe(
      b.palette,
      [
        [0.24, 0],
        [0.24, 0.22],
        [0.26, 0.25],
        [0.22, 0.29],
        [0, 0.31],
      ],
      seg,
    );
    b.palette.place({ x: -0.74, y: d.y, z: az }, first);
    swatch(b.palette, first, 'blackPaint');
  }
  // Bollards, in pairs, plus mooring cleats on LOD0.
  for (const z of [26.3, 10.6, -24.8, -29.0]) {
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
  // Stern & bow mooring fairleads (Panama chocks) on the steel deck ends.
  if (detail === 0) {
    for (const chockZ of [-32.95, 31.4]) {
      const chockDeck = deckTop(chockZ);
      const base = box(b.palette, 0.24, 0.07, 0.16, 0.02, 1);
      b.palette.place({ y: chockDeck.y + 0.035, z: chockZ }, base);
      swatch(b.palette, base, 'blackPaint');
      for (const sx of [-0.075, 0.075]) {
        const horn = cylinder(b.palette, 0.028, chockDeck.y + 0.05, chockDeck.y + 0.16, 6);
        b.palette.place({ x: sx, z: chockZ }, horn);
        swatch(b.palette, horn, 'gunSteel');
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

export function buildFittings(
  lod: FittingsLod,
  bowTorpedoOpenings: readonly BowTorpedoOpening[],
): {
  static: MaterialBuilders;
  animated: AnimatedBuild[];
} {
  const s = builders();
  const animated: AnimatedBuild[] = [];
  const d = lod.detail;
  const group = (
    name: string,
    pivot: Vec3,
    parent: string | null = null,
    separate = lod.separateAnimated,
  ): MaterialBuilders => {
    if (!separate) return s;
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

  // Deck gun: pedestal static, carriage traverses, cradle elevates, barrel recoils (animated at LOD0 & LOD1).
  if (d <= 2) {
    const tPivot = DECK_GUN_TRAVERSE_PIVOT();
    const ePivot = vec3(tPivot.x, tPivot.y + DECK_GUN_TRUNNION_HEIGHT, tPivot.z);
    const animateGun = lod.separateAnimated || d === 1;
    const carriage = animateGun ? group('deckGunTraverse', tPivot, null, true) : builders();
    const cradle = animateGun
      ? group('deckGunElevation', ePivot, 'deckGunTraverse', true)
      : builders();
    const barrel = animateGun
      ? group('deckGunRecoil', ePivot, 'deckGunElevation', true)
      : builders();
    const breech = animateGun ? group('deckGunBreech', ePivot, 'deckGunRecoil', true) : builders();
    const tampion = animateGun
      ? group('deckGunTampion', ePivot, 'deckGunRecoil', true)
      : builders();
    deckGun(d, s, carriage, cradle, barrel, breech, tampion);
    if (!animateGun) {
      placeAll(carriage, tPivot);
      placeAll(cradle, ePivot);
      placeAll(barrel, ePivot);
      placeAll(breech, ePivot);
      placeAll(tampion, ePivot);
      appendAll(s, carriage);
      appendAll(s, cradle);
      appendAll(s, barrel);
      appendAll(s, breech);
      appendAll(s, tampion);
    }
  }
  // Flak on the tower platform.
  if (d <= 1) {
    const tPivot = FLAK_TRAVERSE_PIVOT();
    const ePivot = vec3(tPivot.x, tPivot.y + FLAK_TRUNNION_HEIGHT, tPivot.z);
    if (lod.separateAnimated) {
      flak(
        d,
        s,
        group('flakTraverse', tPivot),
        group('flakElevation', ePivot, 'flakTraverse'),
        group('flakRecoil', ePivot, 'flakElevation'),
        group('flakBolt', ePivot, 'flakElevation'),
        group('flakMagazine', ePivot, 'flakElevation'),
      );
    } else {
      const mount = builders();
      const gun = builders();
      flak(d, s, mount, gun, gun, gun, gun);
      // Default elevation (barrel raised) and aft traverse baked into the static copy.
      for (const key of ['paint', 'palette', 'wood'] as const) {
        mount[key].place({ ry: Math.PI });
        gun[key].place({ rx: -FLAK_DEFAULT_ELEVATION, ry: Math.PI });
      }
      placeAll(mount, tPivot);
      placeAll(gun, ePivot);
      appendAll(s, mount);
      appendAll(s, gun);
    }
  } else if (d === 2) {
    const first = cylinder(s.paint, 0.12, TOWER.platformY, TOWER.platformY + 1.0, 6);
    s.paint.place({ z: TOWER.platformCentreZ }, first);
    s.paint.mapUvs(generic, first);
  }
  // Periscopes: both include a lower mast shaft deep enough to remain seated inside
  // their armored tower standards across the full extension travel (no floating gap).
  if (d <= 2) {
    const skyBaseY = PERISCOPE_REST_Y.sky;
    const sky = group('skyPeriscope', vec3(0, skyBaseY, TOWER.skyPeriscopeZ));
    const skyMark = mark(sky);
    let first = cylinder(sky.palette, 0.085, -2.7, 0.28, d === 0 ? 14 : 8);
    swatch(sky.palette, first, 'periscopeSteel');
    first = box(sky.palette, 0.2, 0.18, 0.22, 0.04, d === 0 ? 2 : 1);
    sky.palette.place({ y: 0.34 }, first);
    swatch(sky.palette, first, 'periscopeSteel');
    first = box(sky.palette, 0.12, 0.09, 0.03);
    sky.palette.place({ y: 0.34, z: 0.11 }, first);
    swatch(sky.palette, first, 'glass');
    moveBack(sky, skyMark, vec3(0, skyBaseY, TOWER.skyPeriscopeZ));

    const attackBaseY = PERISCOPE_REST_Y.attack;
    const attack = group('attackPeriscope', vec3(0, attackBaseY, TOWER.attackPeriscopeZ));
    const atMark = mark(attack);
    first = lathe(
      attack.palette,
      [
        [0, -3.2],
        [0.098, -3.2],
        [0.098, -0.15],
        [0.095, 0],
        [0.088, 0.45],
        [0.072, 1.15],
        [0.056, 1.78],
        [0.042, 2.02],
        [0.048, 2.12],
        [0.038, 2.2],
        [0, 2.21],
      ],
      d === 0 ? 14 : 6,
    );
    swatch(attack.palette, first, 'periscopeSteel');
    first = box(attack.palette, 0.05, 0.07, 0.04);
    attack.palette.place({ y: 2.12, z: 0.045 }, first);
    swatch(attack.palette, first, 'glass');
    if (d === 0) {
      // Anti-vibration wire wound round the upper attack periscope tube.
      const spiral: Vec3[] = [];
      for (let i = 0; i <= 48; i++) {
        const t = i / 48;
        const a = i * 0.72;
        const r = 0.085 - t * 0.032;
        spiral.push(vec3(Math.cos(a) * r, 0.25 + t * 1.45, Math.sin(a) * r));
      }
      first = tube(attack.palette, spiral, 0.005, 3);
      swatch(attack.palette, first, 'wireRope');
    }
    moveBack(attack, atMark, vec3(0, attackBaseY, TOWER.attackPeriscopeZ));
  }
  if (d <= 2) netCutters(d, s);
  if (bowTorpedoOpenings.length > 0) {
    const shutter = (name: string, pivot: Vec3) => group(name, pivot, null, true);
    for (const opening of bowTorpedoOpenings) {
      buildBowTorpedoDoor(opening, s, shutter, d);
    }
    buildSternTorpedoDoor(s, shutter, d);
  }
  // Bow planes.
  {
    const pivot = vec3(0, BOW_PLANES.y, BOW_PLANES.z);
    const g = group('bowPlanes', pivot);
    bowPlanes(d, g, lod.separateAnimated);
    if (d <= 1) bowPlaneGuards(d, s);
  }
  // Stern: integrated Tube V deadwood, shaft bossings & struts, rudder glands, screws, planes, rudders.
  if (d <= 2) {
    sternTubeHousingAndSkeg(d, s);
    shafts(d, s);
    sternAppendageMounts(d, s);
  }
  for (const side of [1, -1] as const) {
    const pivot = vec3(side * PROPELLERS.x, PROPELLERS.y, PROPELLERS.z);
    const g = group(side > 0 ? 'propellerStarboard' : 'propellerPort', pivot);
    const m = mark(g);
    const first = propeller(g.palette, d, side);
    // Disc projection across most of the aged-bronze cell (screws are built around the origin,
    // axis +Z), so tarnish and verdigris vary over each blade instead of one flat swatch colour.
    const [su, sv] = swatchUv('propellerBronze');
    const spread = 0.05 / PROPELLERS.radius;
    g.palette.mapUvs(
      (px, py, pz) => [su + px * spread * side, sv + py * spread + pz * 0.02],
      first,
    );
    // Fouled, darker roots and boss; flow-scoured tips stay a touch brighter.
    g.palette.shade(
      (px, py) => 0.62 + 0.38 * Math.min(1, Math.hypot(px, py) / PROPELLERS.radius),
      first,
    );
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

export const FLAK_DEFAULT_ELEVATION = 0.88;

/** Retracted pivot Y (model space) of each periscope; heads sit stowed above their standards. */
export const PERISCOPE_REST_Y = Object.freeze({
  attack: 3.55,
  sky: 4.44,
});

/** Maximum vertical travel (m) of each periscope from retracted to fully raised. */
export const PERISCOPE_TRAVEL_M = Object.freeze({
  attack: 4.0,
  sky: 2.2,
});

function placeAll(g: MaterialBuilders, p: Vec3): void {
  for (const key of ['paint', 'palette', 'wood'] as const) g[key].place({ x: p.x, y: p.y, z: p.z });
}

function appendAll(target: MaterialBuilders, src: MaterialBuilders): void {
  for (const key of ['paint', 'palette', 'wood'] as const) target[key].append(src[key]);
}
