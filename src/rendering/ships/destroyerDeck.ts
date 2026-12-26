import type { DepthChargeLayout } from '../../simulation/vesselClasses.ts';
import {
  box,
  cylinder,
  lathe,
  loft,
  type MeshBuilder,
  tube,
  vec3,
  type Vec3,
} from '../uboat/meshBuilder.ts';
import {
  block,
  paintSwatch,
  rod,
  sides,
  type BuilderSlots,
  type DetailLevel,
  type DestroyerDimensions,
} from './destroyerConstruction.ts';
import type { HullSectionProfile } from './hullFracture.ts';

/** White Ensign at the gaff. Two faces share the reserved bottom strip of the fittings atlas. */
export function ensign(p: MeshBuilder, gaffY: number, gaffZ: number, lod: DetailLevel): void {
  if (lod === 2) return;
  const rows = [];
  const count = lod === 0 ? 10 : 4;
  for (let j = 0; j <= 2; j++) {
    const edge = [];
    for (let i = 0; i <= count; i++) {
      const t = i / count;
      edge.push(
        vec3(
          t * (0.41 + 0.22 * Math.sin(10 * t + j * 0.53)),
          gaffY - 0.04 - j * 0.61 - 0.39 * t + 0.095 * t * Math.sin(7 * t),
          gaffZ - 2.42 * t,
        ),
      );
    }
    rows.push(edge);
  }
  for (const flip of [true, false])
    loft(p, rows, { flip, uv: (r, c) => [0.018 + (0.46 * c) / count, 0.766 + (0.218 * r) / 2] });
  rod(
    p,
    'wireRope',
    0.021,
    vec3(0, gaffY, gaffZ),
    vec3(0, gaffY - 1.31, gaffZ),
    vec3(0, gaffY - 4, gaffZ + 2.52),
  );
}

/** Halyards return to the signal deck. Small wire stays are culled at periscope range. */
export function signalYard(
  p: MeshBuilder,
  y: number,
  z: number,
  span: number,
  deckY: number,
  deckZ: number,
): void {
  for (const s of sides) {
    const end = vec3(s * span, y, z);
    rod(p, 'wireRope', 0.03, vec3(0, y + 2.1, z - 0.18), end, vec3(0, y - 1.6, z + 0.13));
    for (const k of [0.6, 0.86, 1]) {
      rod(p, 'wireRope', 0.021, vec3(s * span * k, y, z), vec3(s * (1.9 + k), deckY, deckZ));
    }
    rod(p, 'mastGrey', 0.045, vec3(s * span * 0.8, y - 2.7, z + 0.26), vec3(0, y - 2.7, z + 0.26));
    rod(p, 'wireRope', 0.022, vec3(s * span * 0.8, y - 2.7, z + 0.26), vec3(0, y - 1.4, z + 0.14));
  }
}

/** Whaler and motor cutter. Open thwarts, gunwales and paired falls on curved davits. */
function boat(p: MeshBuilder, x: number, z: number, y: number, lod: DetailLevel): void {
  const sign = Math.sign(x);
  const hull: Vec3[][] = [],
    inside: Vec3[][] = [];
  const edge: Vec3[][] = [[], []];
  for (const [dz, w, lift] of [
    [-3.78, 0.075, 0.27],
    [-3, 0.58, 0.12],
    [-1.62, 0.84, 0.025],
    [0, 0.88, 0],
    [1.76, 0.78, 0.062],
    [3, 0.49, 0.19],
    [3.79, 0.035, 0.43],
  ] as const) {
    const v = (dx: number, dy: number) => vec3(x + w * dx, y + dy + lift, z + dz);
    const rim = [v(1, 0.54), v(-1, 0.54)];
    hull.push([
      rim[0]!,
      v(0.89, 0.15),
      v(0.56, -0.1),
      v(0, -0.23),
      v(-0.56, -0.1),
      v(-0.89, 0.15),
      rim[1]!,
    ]);
    inside.push([rim[0]!, v(0.68, 0.09), v(-0.68, 0.09), rim[1]!]);
    for (let i = 0; i < 2; i++) edge[i]!.push(rim[i]!);
  }
  const first = loft(p, hull, { flip: true });
  paintSwatch(p, first, 'boatWhite');
  p.shade((_x, py) => (py < y + 0.15 ? 0.48 : 0.89), first);
  paintSwatch(p, loft(p, inside), 'boatWood');
  if (!lod) {
    for (const path of edge) rod(p, 'admiraltyDark', 0.047, ...path);
    for (let i = -2; i <= 2; i++)
      block(p, 'carleyBuff', x, y + 0.42, z + i * 1.14, 1.56 - 0.1 * Math.abs(i), 0.085, 0.25);
    if (sign < 0) {
      block(p, 'admiraltyGrey', x, y + 0.57, z - 0.32, 1.12, 0.52, 1.92);
      block(p, 'canvasDodger', x, y + 0.89, z - 0.37, 1.17, 0.16, 2.01);
    }
  }
  for (const dz of [-2.46, 2.46]) {
    const at = z + dz;
    rod(
      p,
      'admiraltyGrey',
      0.091,
      vec3(x - sign * 1.14, 2.52, at),
      vec3(x - sign * 1.08, y + 0.64, at),
      vec3(x - sign * 0.74, y + 1.38, at),
      vec3(x - sign * 0.39, y + 1.55, at),
      vec3(x, y + 1.52, at),
    );
    for (const s of sides)
      rod(p, 'wireRope', 0.033, vec3(x, y + 1.53, at), vec3(x + s * 0.6, y + 0.68, at));
    block(p, 'darkSteel', x, y + 1.34, at, 0.15, 0.23, 0.17);
  }
}

function railing(
  p: MeshBuilder,
  profile: HullSectionProfile,
  side: number,
  start: number,
  end: number,
  lod: DetailLevel,
): void {
  const n = Math.ceil((end - start) / (lod ? 5.4 : 2.08));
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const z = start + ((end - start) * i) / n,
      y = profile.deckY(z);
    const x = side * (profile.halfWidth(z, y) - 0.114);
    const top = vec3(x, y + 0.94, z);
    pts.push(top);
    if (!lod || i % 2 === 0 || i === n) rod(p, 'mastGrey', 0.038, vec3(x, y - 0.04, z), top);
  }
  rod(p, 'mastGrey', 0.034, ...pts);
  if (lod === 0) rod(p, 'admiraltyGrey', 0.025, ...pts.map((v) => vec3(v.x, v.y - 0.44, v.z)));
}

/** Paired stockless anchors seated at the hawse, chain leads inboard to the cable holders. */
function groundTackle(
  p: MeshBuilder,
  profile: HullSectionProfile,
  side: number,
  z: number,
  lod: DetailLevel,
): void {
  const y = profile.deckY(z) - 1.04;
  const x = side * (profile.halfWidth(z, y) + 0.095);
  const hawse = cylinder(p, 0.36, -0.21, 0.17, 9, true);
  p.place({ x, y, z, rz: Math.PI / 2 }, hawse);
  paintSwatch(p, hawse, 'darkSteel');
  const foot = vec3(x - side * 0.15, y - 1.03, z - 0.13);
  rod(p, 'gunSteel', 0.133, vec3(x + side * 0.16, y, z), foot);
  for (const s of sides) {
    const end = vec3(foot.x - side * s * 0.16, foot.y + 0.48, foot.z + s * 0.56);
    rod(
      p,
      'darkSteel',
      0.118,
      foot,
      vec3(foot.x - side * s * 0.1, foot.y + 0.09, foot.z + s * 0.39),
      end,
    );
    block(p, 'admiraltyDark', end.x, end.y, end.z, 0.235, 0.38, 0.28, side * 0.33);
  }
  if (lod) return;
  const capZ = z - 1.02,
    capY = profile.deckY(capZ) + 0.09;
  const v = lathe(
    p,
    [
      [0.42, 0],
      [0.42, 0.22],
      [0.26, 0.28],
      [0.26, 0.51],
      [0.38, 0.54],
      [0.38, 0.63],
      [0.01, 0.63],
    ],
    8,
  );
  p.place({ x: side * 0.65, y: capY, z: capZ }, v);
  paintSwatch(p, v, 'admiraltyDark');
  for (let i = 0; i < 14; i++) {
    const cz = capZ + 0.31 + i * 0.155;
    const cx = side * (0.66 + i * 0.027),
      cy = profile.deckY(cz) + 0.204;
    const loop: Vec3[] = [];
    for (let j = 0; j <= 6; j++) {
      const a = (j * Math.PI) / 3,
        offset = Math.sin(a) * 0.078;
      loop.push(
        vec3(cx + (i % 2 ? offset : 0), cy + (i % 2 ? 0 : offset), cz + Math.cos(a) * 0.133),
      );
    }
    rod(p, 'gunSteel', 0.029, ...loop);
  }
  const pipe = cylinder(p, 0.276, 0, 0.14, 8, true);
  p.place({ x: side * 1.02, y: profile.deckY(z + 1.32) + 0.078, z: z + 1.32 }, pipe);
  paintSwatch(p, pipe, 'darkSteel');
}

function asw(
  p: MeshBuilder,
  profile: HullSectionProfile,
  layout: DepthChargeLayout,
  side: number,
  lod: DetailLevel,
): void {
  const z = layout.chuteLocalZ,
    x = side * 1.08,
    y = profile.deckY(z) + 0.1;
  block(p, 'admiraltyDark', x, y + 0.11, z, 0.82, 0.22, 4.16);
  for (const sign of sides) block(p, 'mastGrey', x + sign * 0.4, y + 0.38, z, 0.074, 0.31, 4.2);
  if (lod === 0)
    for (let i = -2; i <= 2; i++) {
      const v = cylinder(p, 0.31, -0.34, 0.34, 9, true);
      p.place({ x, y: y + 0.51, z: z + i * 0.77, rz: Math.PI / 2 }, v);
      paintSwatch(p, v, 'depthChargeGrey');
    }
  const k = layout.throwerLocalZ;
  if (k === undefined || layout.throwerLateralM === undefined) return;
  const tx = side * layout.throwerLateralM;
  rod(p, 'gunSteel', 0.176, vec3(tx - side * 0.73, profile.deckY(k), k), vec3(tx, y + 0.82, k));
  const charge = cylinder(p, 0.28, -0.35, 0.35, 8, true);
  p.place({ x: tx, y: y + 0.86, z: k, rx: Math.PI / 2 }, charge);
  paintSwatch(p, charge, 'depthChargeGrey');
}

export function deckEquipment(
  slots: BuilderSlots,
  lod: DetailLevel,
  d: DestroyerDimensions,
  profile: HullSectionProfile,
  layout: DepthChargeLayout,
  boatZ: number,
  hawseZ: number,
  breakerZ: number,
): void {
  if (lod === 2) return;
  const { palette: p, superstructure: sup } = slots;
  const l = d.halfLengthM;
  for (const s of sides) {
    const breaker = box(sup, 2.79, 0.75, 0.105);
    sup.place(
      { x: s * 1.28, y: profile.deckY(breakerZ) + 0.42, z: breakerZ, ry: s * 0.41 },
      breaker,
    );
    groundTackle(p, profile, s, hawseZ, lod);
    boat(p, s * (d.halfBeamM - 1.03), boatZ, 4.55, lod);
    asw(p, profile, layout, s, lod);
    railing(p, profile, s, -l + 1.36, d.forecastleBreakZ - 0.2, lod);
    railing(p, profile, s, d.forecastleBreakZ + 0.14, l - 1.18, lod);
    if (lod === 0) {
      for (const z of [-l + 6.6, -l * 0.39, 0.19 * l, 0.65 * l, breakerZ - 1.82]) {
        const y = profile.deckY(z),
          x = s * (profile.halfWidth(z, y) - 0.79);
        block(p, 'admiraltyDark', x, y + 0.076, z, 0.49, 0.14, 1.28);
        for (const dz of [-0.35, 0.35]) {
          const v = lathe(
            p,
            [
              [0.129, 0.09],
              [0.129, 0.44],
              [0.184, 0.46],
              [0.184, 0.52],
              [0.01, 0.52],
            ],
            6,
          );
          p.place({ x, y, z: z + dz }, v);
          paintSwatch(p, v, 'gunSteel');
        }
      }
      const z = d.forecastleBreakZ - 1.18,
        x = s * 3.23;
      const cowl = tube(
        p,
        [vec3(x, 2.57, z), vec3(x, 3.54, z), vec3(x, 3.88, z - 0.29), vec3(x, 3.94, z - 0.64)],
        (i) => (i === 3 ? 0.37 : 0.25),
        8,
        false,
      );
      paintSwatch(p, cowl, 'admiraltyGrey');
      const mouth = cylinder(p, 0.34, -0.03, 0.024, 8, true);
      p.place({ x, y: 3.94, z: z - 0.62, rx: Math.PI / 2 }, mouth);
      paintSwatch(p, mouth, 'flueInterior');
      for (const hz of [breakerZ - 2.08, (layout.throwerLocalZ ?? layout.chuteLocalZ) + 1.81]) {
        const y = profile.deckY(hz) + 0.13;
        block(p, 'admiraltyDark', s * 1.78, y, hz, 0.86, 0.27, 1.24);
        block(p, 'mastGrey', s * 1.78, y + 0.17, hz, 0.94, 0.12, 1.31);
        rod(
          p,
          'gunSteel',
          0.046,
          vec3(s * 1.78 - 0.18, y + 0.23, hz),
          vec3(s * 1.78 + 0.18, y + 0.23, hz),
        );
      }
    }
  }
  rod(
    p,
    'mastGrey',
    0.047,
    vec3(0, profile.deckY(l - 0.52), l - 0.52),
    vec3(0, profile.deckY(l - 0.52) + 2.7, l - 0.52),
  );
  rod(p, 'mastGrey', 0.047, vec3(0, profile.deckY(-l + 0.87), -l + 0.87), vec3(0, 5.64, -l + 0.15));
}
