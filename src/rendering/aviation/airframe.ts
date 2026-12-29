import { AIRFRAMES, type Model } from '../../simulation/aviationConfig.ts';
import { MeshBuilder, loft, tube, vec3, type Vec3 } from '../uboat/meshBuilder.ts';

// Sections run aft to forward. Span stations go from the aircraft centre to the tip.
const profiles = {
  sunderland: {
    width: 1.55,
    height: 1.96,
    wing: 1.3,
    root: 5.95,
    tip: 2.08,
    sweep: 1.8,
    rise: 0.75,
    tail: 1.36,
    fin: 5.35,
    engines: [3.8, 8.05],
    prop: 1.78,
    deck: 0.27,
  },
  hudson: {
    width: 0.91,
    height: 1.09,
    wing: -0.41,
    root: 3.85,
    tip: 1.4,
    sweep: 1.45,
    rise: 0.94,
    tail: 0.42,
    fin: 2.18,
    engines: [2.87],
    prop: 1.51,
    deck: 0.25,
  },
  catalina: {
    width: 1.18,
    height: 1.43,
    wing: 2.13,
    root: 3.65,
    tip: 1.68,
    sweep: 0.48,
    rise: 0.4,
    tail: 1.04,
    fin: 4.22,
    engines: [3.35],
    prop: 1.75,
    deck: 0.3,
  },
  condor: {
    width: 1.32,
    height: 1.41,
    wing: -0.66,
    root: 5.62,
    tip: 1.42,
    sweep: 2.06,
    rise: 1.28,
    tail: 0.48,
    fin: 4.5,
    engines: [3.98, 7.99],
    prop: 1.77,
    deck: 0.34,
  },
};
const glass = 0x253d48,
  metal = 0x323535,
  ice = 0xd5d9cd,
  rubber = 0x202426;

function paint(
  b: MeshBuilder,
  first: number,
  color: number | ((x: number, y: number, z: number) => number),
) {
  for (let i = first; i < b.vertexCount; i++) {
    const c =
      typeof color === 'number'
        ? color
        : color(b.positions[3 * i]!, b.positions[3 * i + 1]!, b.positions[3 * i + 2]!);
    b.colors[i * 4] = (c >> 16) / 255;
    b.colors[i * 4 + 1] = ((c >> 8) & 255) / 255;
    b.colors[i * 4 + 2] = (c & 255) / 255;
  }
}

function oval(
  b: MeshBuilder,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  l: number,
  color: number,
  n = 10,
) {
  const rings = [-0.999, -0.8, -0.35, 0.35, 0.8, 0.999].map((t) =>
    Array.from({ length: n }, (_, i) => {
      const a = (i * Math.PI * 2) / n,
        r = Math.sqrt(1 - t * t);
      return vec3(x + w * r * Math.cos(a), y + h * r * Math.sin(a), z + l * t);
    }),
  );
  paint(b, loft(b, rings, { closed: true, orientOutward: true }), color);
}

function propeller(radius: number) {
  const b = new MeshBuilder();
  for (let i = 0; i < 3; i++) {
    const first = b.vertexCount;
    const rings = [0.06, 0.24, 0.56, 0.88, 0.94, 1].map((t, j) =>
      Array.from({ length: 8 }, (_, k) => {
        const angle = (k * Math.PI) / 4;
        const chord = [0.048, 0.069, 0.082, 0.061, 0.049, 0.003][j]! * radius;
        const x = Math.cos(angle) * chord;
        return vec3(x + t * t * 0.04, t * radius, Math.sin(angle) * 0.024 + x * (0.78 - t * 0.65));
      }),
    );
    paint(b, loft(b, rings, { closed: true, orientOutward: true }), (_, y) =>
      y > radius * 0.92 ? 0xeabc59 : rubber,
    );
    b.place({ rz: (i * 2 * Math.PI) / 3 }, first);
  }
  oval(b, 0, 0, 0.05, 0.2, 0.2, 0.32, metal);
  return b.toMeshData();
}

export function buildAircraft(model: Model, detail: boolean) {
  const b = new MeshBuilder(),
    spec = AIRFRAMES[model],
    shape = profiles[model];
  const L = spec.length,
    S = spec.span / 2,
    W = shape.width,
    H = shape.height;
  const hudson = model === 'hudson',
    german = model === 'condor',
    cat = model === 'catalina',
    boat = cat || model === 'sunderland';
  const top = german ? 0x41493e : cat ? 0x485f6c : 0x5b6255;
  const underside = boat ? 0xcbd1c7 : german ? 0x929f9d : 0x8e9c9b;
  const camouflage = (x: number, z: number) =>
    Math.sin(x * 0.81 + Math.cos(z * 1.3)) + Math.sin(z * 1.12 + x * 0.35) > 0
      ? top
      : german
        ? 0x333e3c
        : cat
          ? 0x4c6069
          : 0x49535a;
  const rod = (a: Vec3, d: Vec3, r: number, color = metal) =>
    paint(b, tube(b, [a, d], r, detail ? 6 : 4), color);
  const props: Vec3[] = [];
  const n = detail ? 20 : 8;
  // Flying boats have a deep V forebody, a planing step and a raised, narrowing afterbody.
  const stations = [
    [-0.5, 0.02, 0.02, shape.tail],
    [-0.465, 0.21, 0.23, shape.tail],
    [-0.37, 0.37, 0.4, shape.tail * 0.88],
    [-0.2, 0.7, 0.69, shape.tail * 0.39],
    [-0.06, 0.97, boat ? 0.76 : 0.95, boat ? 0.24 : 0],
    [-0.053, 0.98, 1, 0],
    [0.16, 1, 1, 0],
    [0.29, 0.98, 0.98, 0],
    [0.38, 0.87, 0.79, -0.06],
    [0.45, 0.61, 0.54, boat ? -0.08 : -0.2],
    [0.487, 0.29, 0.28, -0.12],
    [0.5, 0.01, 0.01, -0.07],
  ] as const;
  const hull = stations.map(([z, w, h, y]) =>
    Array.from({ length: n }, (_, i) => {
      const a = (i * 2 * Math.PI) / n,
        c = Math.cos(a),
        s = Math.sin(a);
      const chine = boat && s < 0;
      return vec3(
        W * w * c * (chine ? 1.08 : 1),
        y + H * h * (chine ? s * (1 - 0.47 * Math.abs(c)) : s),
        z * L,
      );
    }),
  );
  paint(b, loft(b, hull, { closed: true, orientOutward: true }), (x, y, z) =>
    y < -(boat ? 0.75 : 0.41) * H
      ? boat
        ? 0x627175
        : underside
      : y < H * (boat ? 0.48 : 0.07)
        ? underside
        : camouflage(x, z),
  );
  const wingZ = L * 0.085;
  // Closed cambered aerofoil sections, with a round leading edge and fine trailing edge.
  const section = (chord: number, depth: number, point: (u: number, v: number) => Vec3) =>
    Array.from({ length: detail ? 16 : 6 }, (_, i) => {
      const a = (2 * Math.PI * i) / (detail ? 16 : 6),
        c = Math.cos(a);
      return point(chord * c * 0.5, depth * Math.sin(a) * (1 + 0.38 * c));
    });
  const height = (t: number) => shape.wing + shape.rise * t;
  const chord = (t: number) =>
    shape.root + (shape.tip - shape.root) * (cat ? Math.max(0, (t - 0.56) / 0.44) : t);
  const tailSpan = S * (hudson ? 0.39 : 0.35);
  for (const side of [-1, 1]) {
    const wing = (t: number) =>
      section(
        chord(t) * (t > 0.95 ? Math.sqrt(Math.max(0.001, 1 - ((t - 0.95) / 0.05) ** 2)) : 1),
        chord(t) * 0.067 * (t > 0.99 ? 0.08 : 1),
        (u, v) => vec3(side * S * t, height(t) + v, wingZ - shape.sweep * t + u),
      );
    const sections = detail
      ? [0, 0.12, 0.26, 0.43, 0.56, 0.68, 0.77, 0.82, 0.9, 0.95, 0.98, 0.995, 1]
      : [0, 0.56, 0.94, 1];
    paint(b, loft(b, sections.map(wing), { closed: true, orientOutward: true }), (x, y, z) =>
      y < height(Math.abs(x) / S) ? underside : camouflage(x, z),
    );
    const tail = [0, 0.6, 0.9, 0.98, 1].map((t) =>
      section(L * 0.126 * (1 - t * t * 0.99), 0.145 * (1 - 0.98 * t), (u, v) =>
        vec3(side * tailSpan * t, shape.tail + v, -L * (0.403 + 0.033 * t) + u),
      ),
    );
    paint(b, loft(b, tail, { closed: true, orientOutward: true }), top);
    if (hudson || side === 1) {
      const fin = [0, 0.27, 0.63, 0.82, 0.94, 1].map((t) =>
        section(
          L * (hudson ? 0.164 : 0.183) * (1 - 0.58 * t) * (t > 0.94 ? 0.04 : 1),
          W * 0.145 * (1 - t * 0.91),
          (u, v) =>
            vec3(
              (hudson ? side * tailSpan * 0.83 : 0) + v,
              shape.tail + (hudson ? -0.57 : 0) + shape.fin * t,
              -L * (0.397 + t * 0.065) + u,
            ),
        ),
      );
      paint(b, loft(b, fin, { closed: true, orientOutward: true }), top);
    }
    for (const ex of shape.engines) {
      const x = side * ex,
        y = height(ex / S) + (boat ? 0.14 : 0.39),
        z = wingZ - (shape.sweep * ex) / S + chord(ex / S) * 0.51;
      const r = hudson ? 0.66 : 0.78;
      const rings = [
        [-2.8, 0.05],
        [-1.85, 0.76],
        [-0.5, 1],
        [0.36, 1],
        [0.52, 0.95],
        [0.55, 0.79],
        [0.41, 0.69],
        [0.41, 0.01],
      ].map(([f, d]) =>
        Array.from({ length: detail ? 16 : 6 }, (_, i) => {
          const a = (2 * Math.PI * i) / (detail ? 16 : 6);
          return vec3(x + r * d! * Math.cos(a), y + r * d! * Math.sin(a), z + f!);
        }),
      );
      paint(b, loft(b, rings, { closed: true, orientOutward: true }), (px, py, pz) =>
        pz >= z + 0.38
          ? Math.hypot(px - x, py - y) < 0.7 * r
            ? rubber
            : metal
          : py < y
            ? underside
            : top,
      );
      props.push(vec3(x, y, z + 0.76));
      if (detail) {
        for (let j = 0; j < 9; j++) {
          const a = (j * 2 * Math.PI) / 9;
          rod(
            vec3(x, y, z + 0.48),
            vec3(x + Math.cos(a) * r * 0.67, y + Math.sin(a) * r * 0.67, z + 0.48),
            0.068,
            0x535856,
          );
        }
        rod(vec3(x, y, z + 0.4), vec3(x, y, z + 0.76), 0.14);
      }
    }
    if (cat) {
      for (const dz of [-1, 1])
        rod(
          vec3(side * W * 0.73, 0.5, wingZ + dz * 0.82),
          vec3(side * 5.2, height(0.33), wingZ + dz * 1.1),
          0.077,
          underside,
        );
      oval(b, side * (S - 1.42), height(1), wingZ - 0.68, 1.42, 0.32, 0.56, top, 8);
    } else if (boat) {
      const x = side * S * 0.78;
      oval(b, x, -0.95, 0.7, 0.5, 0.53, 2.1, ice, 8);
      for (const dz of [-1, 1])
        rod(vec3(x, -0.66, 0.7 + dz * 0.88), vec3(x, height(0.78), 0.7 + dz * 1.07), 0.083, top);
    }
    if (!detail) continue;
    // Aileron hinge lines follow taper and dihedral, with chordwise joints.
    const hinge = (t: number) =>
      vec3(side * S * t, height(t) + chord(t) * 0.037, wingZ - shape.sweep * t - chord(t) * 0.35);
    rod(hinge(0.56), hinge(0.94), 0.025);
    for (const t of [0.56, 0.94])
      rod(hinge(t), vec3(side * S * t, height(t), wingZ - shape.sweep * t - 0.5 * chord(t)), 0.024);
    rod(
      vec3(side * 0.5, shape.tail + 0.08, -L * 0.45),
      vec3(side * tailSpan * 0.82, shape.tail + 0.04, -L * 0.446),
      0.019,
    );
    const cockpit = L * shape.deck;
    for (const dz of [-0.72, 0, 0.72]) {
      const frame = Array.from({ length: 8 }, (_, j) => {
        const a = (j * Math.PI) / 14;
        const s = Math.sqrt(1 - (dz / 1.65) ** 2);
        return vec3(
          side * W * 0.86 * Math.cos(a) * s,
          H * (0.91 + 0.44 * Math.sin(a) * s),
          cockpit + dz,
        );
      });
      paint(b, tube(b, frame, 0.044, 5), top);
    }
    for (let i = 0; i < (boat ? 10 : 6); i++) {
      const f = i / (boat ? 10 : 6),
        z = L * (0.245 - f * 0.37);
      oval(
        b,
        side * W * (0.995 - Math.max(0, f - 0.68) * 0.45),
        0.16,
        z,
        0.064,
        boat ? 0.13 : 0.21,
        boat ? 0.13 : 0.23,
        glass,
        8,
      );
    }
    if (cat) oval(b, side * W * 0.79, 0.52, -L * 0.15, 0.58, 0.69, 1.04, glass);
    const x = side * S * 0.75,
      z = wingZ - shape.sweep * 0.75,
      y = height(0.75) + chord(0.75) * 0.072;
    if (german) {
      for (const width of [0.26, 0.14]) {
        const layer = y + (width < 0.2 ? 0.014 : 0);
        for (const [w, l] of [
          [width, 0.78],
          [0.78, width],
        ] as const) {
          const first = b.vertex(x - w, layer, z - l);
          b.vertex(x - w, layer, z + l);
          b.vertex(x + w, layer, z + l);
          b.vertex(x + w, layer, z - l);
          b.quad(first, first + 1, first + 2, first + 3);
          for (let i = first; i < b.vertexCount; i++) b.setNormal(i, 0, 1, 0);
          paint(b, first, width < 0.2 ? rubber : ice);
        }
      }
    } else {
      const r = chord(0.75) * 0.28;
      for (const [scale, color] of [
        [1, 0x1a324e],
        [0.41, 0x973731],
      ] as const) {
        const size = r * scale;
        const yy = y + (1 - scale) * 0.05;
        const disk = Array.from({ length: 28 }, (_, i) =>
          vec3(
            x + size * Math.cos((i * Math.PI) / 14),
            yy,
            z + size * Math.sin((i * Math.PI) / 14),
          ),
        );
        const first = b.vertexCount;
        const centre = b.vertex(x, yy, z);
        for (const v of disk) b.vertex(v.x, v.y, v.z);
        for (let i = 0; i < disk.length; i++)
          b.triangle(centre, centre + 1 + ((i + 1) % disk.length), centre + 1 + i);
        for (let i = first; i < b.vertexCount; i++) b.setNormal(i, 0, 1, 0);
        paint(b, first, color);
      }
    }
  }
  if (cat) oval(b, 0, 1.52, wingZ, 0.67, 0.86, 1.43, top);
  if (german) oval(b, 0, -1.23, 0.38, 0.76, 0.74, 5.4, 0x697571);
  if (detail) {
    const z = L * shape.deck;
    oval(b, 0, H * 0.91, z, W * 0.84, H * 0.43, 1.65, glass, 18);
    oval(b, 0, H * 1.265, z - 0.15, W * 0.59, 0.12, 0.88, top);
    rod(vec3(0, H * 0.8, z + 1.66), vec3(0, H * 1.32, z + 0.43), 0.044, metal);
    if (!german) {
      oval(b, 0, boat ? H * 0.39 : 0.05, L * 0.444, 0.6, 0.57, L * 0.054, glass);
      rod(
        vec3(0, boat ? H * 0.39 : 0.05, L * 0.498),
        vec3(0, boat ? H * 0.39 + 0.59 : 0.64, L * 0.45),
        0.042,
        ice,
      );
      if (boat) rod(vec3(0, H * 0.39, L * 0.465), vec3(0, H * 0.4, L * 0.527), 0.047);
    }
    oval(b, 0, H * 0.85, -L * 0.125, 0.65, 0.63, 0.78, glass);
    rod(vec3(0, H, 0), vec3(0, H + 1, 0), 0.042);
    rod(
      vec3(0, H + 1, 0),
      vec3(
        hudson ? tailSpan * 0.83 : 0,
        shape.tail + shape.fin * 0.9 - (hudson ? 0.57 : 0),
        -L * 0.45,
      ),
      0.013,
    );
  }
  return { body: b.toMeshData(), props, blade: detail ? propeller(shape.prop) : null };
}
