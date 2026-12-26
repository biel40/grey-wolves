import { cylinder, extrude, lathe, type MeshBuilder, vec3 } from '../uboat/meshBuilder.ts';
import {
  block,
  ladder,
  paintSwatch,
  plan,
  rod,
  screen,
  sides,
  tier,
  type BuilderSlots,
  type DetailLevel,
  type Plan,
} from './destroyerConstruction.ts';

/** Wheelhouse front, canted corners and side lights. Sills and mullions follow the deck plan. */
export function wheelhouse(
  { palette: p, superstructure: sup, deck }: BuilderSlots,
  lod: DetailLevel,
  body: Plan,
  wing: Plan,
  floor: number,
  top: number,
): void {
  tier(sup, body, floor, top);
  tier(deck, wing, top, top + 0.15);
  screen(sup, wing, top + 0.13, 1.03, lod === 0);
  for (let i = 0; i < body.length; i++) {
    const [x, z] = body[i]!,
      [xx, zz] = body[(i + 1) % body.length]!;
    const l = Math.hypot(xx - x, zz - z);
    const angle = Math.atan2(z - zz, xx - x);
    if ((zz + z) / 2 < body[2]![1] + 1) continue;
    const count = lod === 0 ? Math.ceil(l / 0.81) : 1;
    for (let j = 0; j < count; j++) {
      const u = (j + 0.5) / count;
      // Leave the rear of the wheelhouse and the door under the wings solid.
      if (Math.abs(x - xx) < 0.01 && z + (zz - z) * u < body[3]![1] - 2.12) continue;
      const px = x + (xx - x) * u + ((zz - z) * 0.034) / l,
        pz = z + (zz - z) * u - ((xx - x) * 0.034) / l;
      block(p, 'glass', px, top - 0.63, pz, l / count - 0.115, 0.52, 0.085, angle);
      if (!lod) block(p, 'mastGrey', px, top - 0.32, pz, l / count - 0.04, 0.065, 0.23, angle);
    }
  }
  if (lod === 2) return;
  const width = wing[2]![0],
    inner = body[2]![0];
  const mid = (wing[3]![1] + wing[2]![1]) / 2;
  for (const sign of sides) {
    for (const dz of [-1.44, -0.25]) {
      const b = extrude(
        sup,
        [
          [inner - 0.12, top - 1.08],
          [width - 0.04, top],
          [inner - 0.12, top],
        ],
        0.105,
      );
      sup.place({ ry: sign < 0 ? Math.PI : 0, z: mid + dz }, b);
      sup.shade(() => 0.63, b);
    }
    const x = sign * (width - 0.59);
    const pedestal = cylinder(p, 0.12, top + 0.12, top + 1.24, 6, true);
    p.place({ x, z: mid + 0.38 }, pedestal);
    paintSwatch(p, pedestal, 'admiraltyDark');
    block(p, 'gunSteel', x, top + 1.28, mid + 0.38, 0.43, 0.22, 0.52);
    if (!lod) {
      block(p, 'admiraltyDark', sign * (width + 0.055), top + 0.94, mid + 1, 0.18, 0.4, 0.55);
      for (const dz of [-1.2, -0.4, 0.4, 1.2])
        block(p, 'mastGrey', sign * (width + 0.04), top + 0.68, mid + dz, 0.09, 0.9, 0.085);
    }
  }
}

/** Steel dogged doors, scuppers and intake louvres fixed to a vertical bulkhead. */
export function doorway(p: MeshBuilder, side: number, y: number, z: number): void {
  const sign = Math.sign(side);
  const plate = (w: number, h: number, offset: number) => {
    const first = extrude(p, plan(w, y, y + h, 0.135), 0.065);
    p.place({ x: side + sign * offset, z, ry: Math.PI / 2 }, first);
    paintSwatch(p, first, offset > 0.04 ? 'mastGrey' : 'admiraltyDark');
  };
  plate(0.48, 1.83, 0.022);
  plate(0.404, 1.765, 0.082);
  for (const dy of [0.4, 1.35])
    block(p, 'darkSteel', side + 0.14 * sign, y + dy, z + 0.36, 0.08, 0.08, 0.19);
  block(p, 'gunSteel', side + 0.15 * sign, y + 0.88, z - 0.27, 0.11, 0.06, 0.25);
  const scuttle = cylinder(p, 0.146, 0, 0.03, 8, true);
  p.place({ x: side + sign * 0.116, y: y + 1.39, z, rz: (-sign * Math.PI) / 2 }, scuttle);
  paintSwatch(p, scuttle, 'glass');
}
export function intake(p: MeshBuilder, x: number, y: number, z: number, w = 1.55): void {
  block(p, 'darkSteel', x, y, z, 0.135, 0.89, w);
  for (let i = -2; i <= 2; i++)
    block(p, 'admiraltyGrey', x + Math.sign(x) * 0.085, y + i * 0.18, z, 0.12, 0.083, w + 0.04);
}

export function raft(p: MeshBuilder, x: number, y: number, z: number): void {
  const pts = [];
  for (let i = 0; i <= 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    pts.push(vec3(x, y + Math.sin(a) * 0.59, z + Math.cos(a) * 1.24));
  }
  rod(p, 'carleyBuff', 0.17, ...pts);
  for (let i = -3; i <= 3; i++)
    rod(p, 'boatWood', 0.048, vec3(x, y - 0.51, z + i * 0.27), vec3(x, y + 0.51, z + i * 0.27));
  for (const dz of sides) {
    rod(
      p,
      'wireRope',
      0.036,
      vec3(x, y - 0.78, z + dz * 0.46),
      vec3(x + Math.sign(x) * 0.18, y - 0.48, z + dz * 0.46),
      vec3(x + Math.sign(x) * 0.18, y + 0.48, z + dz * 0.46),
      vec3(x, y + 0.78, z + dz * 0.46),
    );
  }
}

export function bridgeDirector(
  slots: BuilderSlots,
  z: number,
  base: number,
  radar: boolean,
  lod: DetailLevel,
): void {
  const { palette: p, superstructure: sup } = slots;
  const first = lathe(
    sup,
    [
      [1.21, base],
      [0.97, base + 0.5],
      [0.97, base + 1.33],
      [1.28, base + 1.43],
    ],
    lod ? 8 : 12,
  );
  sup.place({ z }, first);
  sup.shade((_x, y) => (y > base + 1.25 ? 0.74 : 0.88), first);
  tier(sup, plan(1.23, z - 1.17, z + 1.17, 0.65), base + 1.39, base + 2.68);
  const h = base + 2.31;
  const bar = cylinder(p, 0.21, -2.27, 2.27, lod ? 6 : 9, true);
  p.place({ z, y: h, rz: Math.PI / 2 }, bar);
  paintSwatch(p, bar, 'admiraltyDark');
  if (lod === 2) return;
  for (const sign of sides) {
    block(p, 'mastGrey', sign * 2.18, h, z, 0.48, 0.56, 0.63);
    block(p, 'glass', sign * 2.18, h, z + 0.32, 0.31, 0.25, 0.055);
    block(p, 'glass', sign * 0.31, h, z + 1.18, 0.44, 0.17, 0.06);
  }
  if (radar) {
    rod(p, 'wireRope', 0.055, vec3(-1.51, h + 0.99, z), vec3(1.51, h + 0.99, z));
    for (let i = -2; i <= 2; i++) {
      rod(p, 'gunSteel', 0.04, vec3(i * 0.66, h + 0.36, z), vec3(i * 0.66, h + 1.42, z));
      if (!lod)
        rod(
          p,
          'wireRope',
          0.03,
          vec3(i * 0.66, h + 1.15, z - 0.33),
          vec3(i * 0.66, h + 1.15, z + 0.46),
        );
    }
  }
}

export function vickers(
  slots: BuilderSlots,
  x: number,
  y: number,
  z: number,
  lod: DetailLevel,
): void {
  const { superstructure: sup, palette: p } = slots;
  const base = cylinder(sup, 1.04, y - 0.2, y, 10, true);
  sup.place({ x, z }, base);
  if (lod !== 2) {
    const rim = cylinder(sup, 1.02, y, y + 0.72, 10, false);
    sup.place({ x, z }, rim);
    rod(p, 'admiraltyDark', 0.13, vec3(x, y, z), vec3(x, y + 0.97, z));
  }
  block(p, 'darkSteel', x, y + 1, z, 0.7, 0.52, 0.62);
  if (lod === 0)
    for (let i = 0; i < 4; i++)
      rod(
        p,
        'gunSteel',
        0.047,
        vec3(x, y + 0.83 + i * 0.123, z),
        vec3(x + Math.sign(x) * 1.12, y + 1.25 + i * 0.123, z + 0.23),
      );
}

/** The shelter deck below X and the light platform are separate structures on both ships. */
export function afterworks(
  slots: BuilderSlots,
  lod: DetailLevel,
  lightZ: number,
  aft: number,
  fore: number,
  half: number,
  roof: number,
): void {
  const { superstructure: sup, deck, palette: p } = slots;
  tier(sup, plan(half, aft, fore, 1, 0.75), 2.41, roof - 0.09);
  tier(deck, plan(half + 0.13, aft - 0.16, fore + 0.16, 0.98, 0.75), roof - 0.1, roof + 0.04);
  if (lod === 0) {
    shelter(slots, half, half + 0.065, roof, aft + 1, fore - 1);
    scuttles(p, half, roof - 0.71, [aft + 3.58]);
  }
  const base = roof - 0.18;
  tier(sup, plan(1.57, lightZ - 1.86, lightZ + 1.86, 0.74), 2.42, base);
  tier(deck, plan(2.16, lightZ - 1.94, lightZ + 1.94, 1.02), base, base + 0.17);
  const mount = lathe(
    sup,
    [
      [0.84, base],
      [0.44, base + 0.75],
      [0.44, base + 1.19],
      [0.71, base + 1.28],
    ],
    8,
  );
  sup.place({ z: lightZ }, mount);
  const y = base + 1.94;
  const lamp = lathe(
    p,
    [
      [0.36, -0.61],
      [0.56, -0.39],
      [0.57, 0.31],
      [0.63, 0.37],
      [0.61, 0.53],
      [0.5, 0.53],
    ],
    lod ? 8 : 12,
  );
  p.place({ y, z: lightZ, rx: Math.PI / 2 }, lamp);
  paintSwatch(p, lamp, 'admiraltyDark');
  const glass = cylinder(p, 0.515, 0.42, 0.49, 10, true);
  p.place({ y, z: lightZ, rx: Math.PI / 2 }, glass);
  paintSwatch(p, glass, 'glass');
  if (lod === 2) return;
  for (const sign of sides) {
    const x = sign * half;
    rod(
      p,
      'mastGrey',
      0.078,
      vec3(0.35 * sign, base + 1.24, lightZ),
      vec3(0.64 * sign, base + 1.33, lightZ),
      vec3(0.64 * sign, y, lightZ),
    );
    if (lod === 0) {
      ladder(p, x + sign * 0.16, aft + 1.34, 2.56, roof);
      doorway(p, x, 2.68, aft + 2.61);
      raft(p, x + 0.18 * sign, 3.8, fore - 2.27);
      intake(p, sign * 1.6, base - 0.89, lightZ);
      for (let i = -1; i <= 1; i++)
        rod(
          p,
          'mastGrey',
          0.036,
          vec3(sign * 2.12, base + 0.16, lightZ + i * 0.89),
          vec3(sign * 2.12, base + 1.14, lightZ + i * 0.89),
        );
      for (const dy of [0.72, 1.13])
        rod(
          p,
          'mastGrey',
          0.032,
          vec3(sign * 2.12, base + dy, lightZ - 0.89),
          vec3(sign * 2.12, base + dy, lightZ + 0.89),
        );
    }
  }
}

/** Narrow steel walkways along the gun shelters, with cantilever brackets and scuttles
 * in the accommodation below. Keep the end of the shelter clear for the gun's traverse. */
export function shelter(
  slots: BuilderSlots,
  wall: number,
  width: number,
  roof: number,
  start: number,
  end: number,
): void {
  const p = slots.palette;
  const n = Math.ceil((end - start) / 1.52);
  for (const s of sides) {
    const x = s * width;
    for (let i = 0; i <= n; i++) {
      const z = start + ((end - start) * i) / n;
      rod(p, 'mastGrey', 0.031, vec3(x, roof - 0.08, z), vec3(x, roof + 0.83, z));
      if (width - wall > 0.28)
        rod(p, 'admiraltyDark', 0.061, vec3(x, roof - 0.13, z), vec3(s * wall, roof - 0.81, z));
    }
    for (const h of [0.41, 0.84])
      rod(p, 'mastGrey', 0.029, vec3(x, roof + h, start), vec3(x, roof + h, end));
  }
}

export function scuttles(
  p: MeshBuilder,
  wall: number,
  y: number,
  stations: readonly number[],
): void {
  for (const s of sides)
    for (const z of stations) {
      const frame = lathe(
        p,
        [
          [0.206, -0.02],
          [0.2, 0.055],
          [0.143, 0.055],
          [0.141, 0.005],
        ],
        9,
      );
      p.place({ x: s * wall, y, z, rz: (-s * Math.PI) / 2 }, frame);
      paintSwatch(p, frame, 'admiraltyDark');
      const glass = cylinder(p, 0.145, 0, 0.022, 8, true);
      p.place({ x: s * wall, y, z, rz: (-s * Math.PI) / 2 }, glass);
      paintSwatch(p, glass, 'glass');
    }
}
