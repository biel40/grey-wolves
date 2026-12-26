import {
  cap,
  lathe,
  loft,
  MeshBuilder,
  vec3,
  type MeshData,
  type Vec3,
} from '../uboat/meshBuilder.ts';
import { smoothstep } from '../uboat/typeVIIC.ts';
import type { HullSectionProfile } from './hullFracture.ts';
import {
  paintSwatch,
  sides,
  type BuilderSlots,
  type DestroyerDimensions,
  type DetailLevel,
} from './destroyerConstruction.ts';

/** Use the very same offset table for plating, the gunwale, impact FX and fracture liners. */
export function hullOffsets(
  d: DestroyerDimensions,
  deck: (z: number) => number,
  keel: (z: number) => number,
  waterline: (z: number) => number,
  sheer: (z: number) => number,
  flare: number,
) {
  return (z: number, y: number): number => {
    const l = d.halfLengthM;
    if (Math.abs(z) > l || y <= keel(z) || y > deck(z) + 0.05) return 0;
    // Round counter with a short flat for the stern light. Tuck the waterlines under the overhang.
    const aft = Math.min(1, (z + l) / 3.3);
    const counter = 0.1 + 0.9 * Math.sqrt(aft * (2 - aft));
    const wl = waterline(z) * counter * smoothstep(0, -0.7, keel(z));
    if (y >= 0) {
      const stem = Math.max(0, keel(z));
      const t = Math.min(1, (y - stem) / (deck(z) - stem));
      const f = smoothstep(0.35, 0.91, z / l);
      return wl + (sheer(z) * counter - wl) * Math.pow(t, 1.08 + f * flare);
    }
    const depth = Math.min(1, y / keel(z));
    // A broad turn of bilge amidships, sharpening gradually to V sections at both ends.
    const fine = smoothstep(0.35, 0.94, Math.abs(z / l));
    return wl * Math.pow(1 - Math.pow(depth, 2.4 - 1.28 * fine), 0.4 + 0.34 * fine);
  };
}

export function paintHeight(d: DestroyerDimensions, p: HullSectionProfile): number {
  return p.deckY(d.halfLengthM) + d.draughtM + 0.2;
}

export function shell(
  slots: BuilderSlots,
  lod: DetailLevel,
  d: DestroyerDimensions,
  p: HullSectionProfile,
  aft: readonly number[],
  fore: readonly number[],
  paintStrips = 1,
): void {
  const { halfLengthM: l, forecastleBreakZ: step } = d;
  const height = paintHeight(d, p);
  const rows = [10, 6, 4][lod]!;
  const uvY = (y: number) => (y + d.draughtM) / height;
  const top = (z: number, high: boolean) => p.deckY(high ? z : Math.min(step - 0.001, z));
  const edge = (z: number, high: boolean) => {
    const y = top(z, high),
      w = p.halfWidth(z, y);
    return [-1, -0.5, 0, 0.5, 1].map((t) =>
      vec3(w * t, y + 0.135 * (1 - t * t) * Math.min(1, w), z),
    );
  };
  for (const stations of [aft, fore]) {
    const high = stations === fore;
    const profiles: Vec3[][] = [];
    for (const z of stations) {
      const deck = top(z, high),
        keel = p.keelY(z);
      const ring: Vec3[] = [];
      // Explicit waterline row. The same row heights meet across the forecastle break.
      const extra = high ? (lod === 0 ? 3 : 1) : 0;
      const waist = high ? top(step, false) : deck;
      for (let i = -extra; i <= rows; i++) {
        const t = i / rows;
        let y: number;
        if (keel >= 0) y = deck + ((keel - deck) * (i + extra)) / (rows + extra);
        else if (i < 0) y = waist - ((deck - waist) * i) / extra;
        else if (t < 0.5) y = waist * (1 - t * 2);
        else y = keel * (1 - (2 - 2 * t) ** 1.55);
        ring.push(vec3(i === rows ? 0 : p.halfWidth(z, y), y, z));
      }
      profiles.push(ring);
    }
    // Independent UV islands keep the pennant legible from either side. Never interpolate
    // between islands, even at the keel (also important for the mesh cutter).
    for (const sign of sides) {
      const rings = profiles.map((r) => r.map((v) => vec3(sign * v.x, v.y, v.z)));
      const first = loft(slots.hull, rings, {
        flip: sign > 0,
        uv: (_r, _c, v) => [
          v.z / d.lengthOverallM + 0.5,
          (((sign < 0 ? 1 : 0) + uvY(v.y)) * 0.5) / paintStrips,
        ],
      });
      slots.hull.shade(
        (_x, y, z) =>
          y < 0
            ? 1 - 0.19 * Math.min(1, -y / d.draughtM)
            : 0.99 - 0.14 * smoothstep(top(z, high) - 0.32, top(z, high), y),
        first,
      );
    }
    const decks = stations.map((z) => edge(z, high));
    const first = loft(slots.deck, decks, {
      flip: true,
      uv: (_r, _c, v) => [v.x / 10 + 0.5, (v.z + l) / 12],
    });
    slots.deck.shade(
      (x, _y, z) =>
        0.7 +
        0.3 * smoothstep(0.3, 2, Math.abs(x)) -
        0.12 * smoothstep(0.8, 1, Math.abs(x) / Math.max(0.1, p.halfWidth(z, top(z, high)))),
      first,
    );
    const ring = profiles[high ? profiles.length - 1 : 0]!;
    cap(
      slots.hull,
      [
        ...ring,
        ...ring
          .slice(0, -1)
          .reverse()
          .map((v) => vec3(-v.x, v.y, v.z)),
        ...decks[high ? decks.length - 1 : 0]!.slice(1, -1),
      ],
      vec3(0, 0, high ? 1 : -1),
      (v) => [0.02 + v.x / d.lengthOverallM, (uvY(v.y) * 0.5) / paintStrips],
    );
  }
  cap(
    slots.superstructure,
    [...edge(step, true), ...edge(step, false).reverse()],
    vec3(0, 0, -1),
    (v) => [v.x / 8, v.y / 8],
  );
}

/** Reinforcing fins are attached to the local turn of the bilge, including at the tapered ends. */
export function bilgeKeel(
  p: MeshBuilder,
  profile: HullSectionProfile,
  side: number,
  length: number,
  y: number,
): void {
  const rings: Vec3[][] = [];
  for (let i = 0; i <= 8; i++) {
    const z = length * (i / 8 - 0.5) - 2;
    const x = profile.halfWidth(z, y);
    const w = i === 0 || i === 8 ? 0.08 : 0.42;
    rings.push([
      vec3(side * (x - 0.12), y + 0.08, z),
      vec3(side * (x + w), y - w * 0.58, z),
      vec3(side * (x + w), y - w * 0.58 - 0.06, z),
      vec3(side * (x - 0.12), y - 0.04, z),
    ]);
  }
  paintSwatch(p, loft(p, rings, { closed: true, orientOutward: true }), 'hullRed');
}

/** One bronze screw, pitched foil sections swept back toward the tapered tips. */
export function propeller(radius: number): MeshData {
  const b = new MeshBuilder();
  const hub = lathe(
    b,
    [
      [0.018, -0.53],
      [0.18, -0.34],
      [0.245, -0.12],
      [0.245, 0.24],
      [0.14, 0.42],
      [0.02, 0.42],
    ],
    10,
  );
  b.place({ rx: Math.PI / 2 }, hub);
  for (let i = 0; i < 3; i++) {
    const rings: Vec3[][] = [];
    for (const [r, chord, sweep] of [
      [0.13, 0.14, 0],
      [0.32, 0.24, 0],
      [0.61, 0.305, 0.042],
      [0.81, 0.26, 0.115],
      [0.94, 0.165, 0.2],
      [0.98, 0.026, 0.26],
    ] as const) {
      const angle = 1.13 - r * 0.74;
      const ring: Vec3[] = [];
      for (let j = 0; j < 8; j++) {
        const phase = (j * Math.PI) / 4;
        const u = Math.sin(phase) * chord,
          v = Math.cos(phase) * (0.056 - 0.033 * r);
        ring.push(
          vec3(
            sweep + u * Math.cos(angle) - v * Math.sin(angle),
            r * radius,
            u * Math.sin(angle) + v * Math.cos(angle),
          ),
        );
      }
      rings.push(ring);
    }
    const first = loft(b, rings, { closed: true, orientOutward: true });
    cap(b, rings.at(-1)!, vec3(0, 1, 0));
    b.place({ rz: (i * 2 * Math.PI) / 3 }, first);
  }
  paintSwatch(b, 0, 'bronze');
  b.shade((x, y) => 0.55 + Math.min(1, Math.hypot(x, y) / radius) * 0.45);
  return b.toMeshData();
}

export function rudder(height: number, chord: number): MeshData {
  const b = new MeshBuilder();
  const rings: Vec3[][] = [];
  for (const [h, scale] of [
    [-0.5, 0.62],
    [-0.37, 0.965],
    [0.35, 1],
    [0.5, 0.87],
  ] as const) {
    const ring: Vec3[] = [];
    for (const [x, z] of [
      [0, 0.21],
      [0.105, 0.157],
      [0.135, 0.018],
      [0.042, -0.61],
      [0.015, -0.79],
      [-0.015, -0.79],
      [-0.042, -0.61],
      [-0.135, 0.018],
      [-0.105, 0.157],
    ] as const) {
      ring.push(vec3(x * scale, h * height, z * scale * chord));
    }
    rings.push(ring);
  }
  loft(b, rings, { closed: true, orientOutward: true });
  cap(b, rings[0]!, vec3(0, -1, 0));
  cap(b, rings.at(-1)!, vec3(0, 1, 0));
  paintSwatch(b, 0, 'hullRed');
  return b.toMeshData();
}
