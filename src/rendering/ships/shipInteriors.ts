import { createRng } from '../proceduralTextures.ts';
import {
  MeshBuilder,
  box,
  cross,
  cylinder,
  dot,
  sub,
  tube,
  vec3,
  type MeshData,
  type Vec3,
} from '../uboat/meshBuilder.ts';
import type { HullSectionProfile } from './hullFracture.ts';

/**
 * Simplified WWII ship interiors exposed through hull breaches (pure TypeScript, Babylon-free).
 *
 * Each watertight compartment becomes two cached meshes in model space:
 * - `structure`: inner shell liner, tank top, tween deck, deckhead, transverse bulkheads,
 *   frames and deck beams. Every face points into the compartment, so it is back-face culled
 *   when seen from outside through an opening. Seen from inside, it is opaque, so a breach
 *   never shows the sea through the far side of the hull.
 * - `fittings`: what the compartment holds (cargo, machinery, boilers, pipework, cabins).
 *   The view culls it by distance.
 *
 * Views enable only the compartments that an opening exposes. Intact ships draw nothing.
 * Shading is baked into vertex colours: the centreline and the bilge are darker than the
 * plating near the shell, so the interior reads darker than the sunlit exterior.
 */

export type InteriorKind =
  'cargoHold' | 'engineRoom' | 'boilerRoom' | 'steering' | 'accommodation' | 'magazine' | 'stores';

export interface InteriorCompartmentSpec {
  readonly id: string;
  readonly zMinM: number;
  readonly zMaxM: number;
  readonly kind: InteriorKind;
}

export interface ShipInteriorSpec {
  /** Cache key; one interior per spec id. */
  readonly id: string;
  readonly profile: HullSectionProfile;
  readonly compartments: readonly InteriorCompartmentSpec[];
  /** Tween deck height as a fraction from the tank top to the deckhead. */
  readonly tweenDeckFraction: number;
  /** Double-bottom height above the keel, m. */
  readonly tankTopM: number;
  readonly seed: number;
}

/** Provisional interior presentation settings. */
export const SHIP_INTERIOR_CONFIG = Object.freeze({
  /** Liner inset inside the outer shell, m (no z-fighting with the hull). */
  linerInsetM: 0.24,
  /** Deckhead below the weather deck, m. */
  deckheadDropM: 0.34,
  stationSpacingM: 2.4,
  linerRows: 6,
  frameSpacingM: 2.1,
  frameDepthM: 0.34,
  /** Fittings beyond this camera distance are culled (LOD), m. */
  fittingsCullDistanceM: 420,
  /** Extra longitudinal reach of an opening when deciding which compartments it exposes, m. */
  exposureMarginM: 1.2,
  /** Baked light: darkest factor at the centreline bilge, brightest at the shell. */
  occlusionMin: 0.34,
});

export interface InteriorCompartmentMesh {
  readonly id: string;
  readonly kind: InteriorKind;
  readonly zMinM: number;
  readonly zMaxM: number;
  readonly structure: MeshData;
  readonly fittings: MeshData;
}

type Rgb = readonly [number, number, number];

/** Albedo multipliers: dirty red-lead and grey paint, timber, rust, lagging and coal. */
const PALETTE = Object.freeze({
  liner: [0.46, 0.38, 0.32] as Rgb,
  bulkhead: [0.4, 0.37, 0.33] as Rgb,
  floor: [0.24, 0.21, 0.19] as Rgb,
  deckhead: [0.44, 0.42, 0.39] as Rgb,
  frame: [0.36, 0.3, 0.26] as Rgb,
  crate: [0.5, 0.36, 0.21] as Rgb,
  crateDark: [0.34, 0.25, 0.15] as Rgb,
  sack: [0.48, 0.42, 0.3] as Rgb,
  barrelOlive: [0.27, 0.29, 0.19] as Rgb,
  barrelRust: [0.42, 0.22, 0.12] as Rgb,
  machinery: [0.29, 0.33, 0.3] as Rgb,
  machineryDark: [0.16, 0.17, 0.16] as Rgb,
  lagging: [0.6, 0.57, 0.5] as Rgb,
  pipe: [0.33, 0.28, 0.24] as Rgb,
  pipeLagged: [0.55, 0.52, 0.46] as Rgb,
  coal: [0.05, 0.05, 0.05] as Rgb,
  wood: [0.42, 0.33, 0.23] as Rgb,
  bunk: [0.37, 0.36, 0.32] as Rgb,
  ammo: [0.33, 0.33, 0.22] as Rgb,
});

/** Interior of a compartment between its tank top and its deckhead at station `z`. */
interface Section {
  readonly floorY: number;
  readonly ceilY: number;
  readonly tweenY: number;
  /** Liner half-width at height y. */
  halfWidth(y: number): number;
}

const cache = new Map<string, readonly InteriorCompartmentMesh[]>();

/** Builds (and caches per spec id) the interior of every compartment. One-time cost. */
export function buildShipInterior(spec: ShipInteriorSpec): readonly InteriorCompartmentMesh[] {
  const cached = cache.get(spec.id);
  if (cached) return cached;
  const result = spec.compartments.map((c, i) => buildCompartment(spec, c, spec.seed * 131 + i));
  cache.set(spec.id, result);
  return result;
}

export interface InteriorOpening {
  readonly zM: number;
  /** Longitudinal half-extent of the opening, m. */
  readonly radiusM: number;
}

/** Flags the compartments an opening exposes (allocation-free when `out` is reused). */
export function exposedCompartments(
  compartments: readonly InteriorCompartmentSpec[],
  openings: readonly InteriorOpening[],
  out: boolean[] = [],
): boolean[] {
  const margin = SHIP_INTERIOR_CONFIG.exposureMarginM;
  out.length = compartments.length;
  for (let i = 0; i < compartments.length; i++) {
    const c = compartments[i]!;
    let hit = false;
    for (const o of openings) {
      if (o.zM + o.radiusM + margin >= c.zMinM && o.zM - o.radiusM - margin <= c.zMaxM) {
        hit = true;
        break;
      }
    }
    out[i] = hit;
  }
  return out;
}

/** Compartment index containing model z, or -1. */
export function compartmentIndexAt(
  compartments: readonly InteriorCompartmentSpec[],
  z: number,
): number {
  for (let i = 0; i < compartments.length; i++) {
    const c = compartments[i]!;
    if (z >= c.zMinM && z <= c.zMaxM) return i;
  }
  return -1;
}

// ---------------------------------------------------------------------------------------------

function sectionAt(spec: ShipInteriorSpec, z: number): Section {
  const p = spec.profile;
  const inset = SHIP_INTERIOR_CONFIG.linerInsetM;
  const keel = p.keelY(z);
  const deck = p.deckY(z);
  const floorY = keel + Math.min(spec.tankTopM, (deck - keel) * 0.2);
  const ceilY = deck - SHIP_INTERIOR_CONFIG.deckheadDropM;
  return {
    floorY,
    ceilY,
    tweenY: floorY + (ceilY - floorY) * spec.tweenDeckFraction,
    halfWidth: (y: number) => {
      const yy = Math.min(deck - 0.06, Math.max(keel + 0.06, y));
      const hw = p.halfWidth(z, yy);
      return Math.max(Math.min(0.25, hw * 0.5), hw - inset);
    },
  };
}

function stations(z0: number, z1: number, spacing: number): number[] {
  const n = Math.max(1, Math.ceil((z1 - z0) / spacing));
  return Array.from({ length: n + 1 }, (_, i) => z0 + ((z1 - z0) * i) / n);
}

/** Quad facing `hint` (winding and normal set from the geometry, flipped toward the hint). */
function facingQuad(b: MeshBuilder, q: readonly Vec3[], hint: Vec3): void {
  let n = cross(sub(q[1]!, q[0]!), sub(q[2]!, q[0]!));
  const flip = dot(n, hint) < 0;
  if (flip) n = vec3(-n.x, -n.y, -n.z);
  const len = Math.hypot(n.x, n.y, n.z) || 1;
  const first = b.vertexCount;
  for (let k = 0; k < 4; k++) {
    const p = q[k]!;
    const i = b.vertex(p.x, p.y, p.z, k === 1 || k === 2 ? 1 : 0, k >= 2 ? 1 : 0);
    b.setNormal(i, n.x / len, n.y / len, n.z / len);
  }
  if (flip) b.quad(first + 3, first + 2, first + 1, first);
  else b.quad(first, first + 1, first + 2, first + 3);
}

/** First vertex of every placed object, per builder (fitted inside the liner at the end). */
const objectStarts = new WeakMap<MeshBuilder, number[]>();

function track(b: MeshBuilder, first: number): void {
  let starts = objectStarts.get(b);
  if (!starts) {
    starts = [];
    objectStarts.set(b, starts);
  }
  starts.push(first);
}

/**
 * Keeps every placed object inside the liner: an object crossing the shell, the tank top or
 * the deckhead is moved inboard, then shrunk about its centre if it still does not fit.
 */
function fitObjects(b: MeshBuilder, spec: ShipInteriorSpec): void {
  const starts = objectStarts.get(b) ?? [];
  const p = b.positions;
  for (let o = 0; o < starts.length; o++) {
    const first = starts[o]!;
    const end = o + 1 < starts.length ? starts[o + 1]! : b.vertexCount;
    for (let attempt = 0; attempt < 6; attempt++) {
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (let v = first; v < end; v++) {
        cx += p[v * 3]!;
        cy += p[v * 3 + 1]!;
        cz += p[v * 3 + 2]!;
      }
      const n = Math.max(1, end - first);
      cx /= n;
      cy /= n;
      cz /= n;
      let side = 0;
      let below = 0;
      let above = 0;
      for (let v = first; v < end; v++) {
        const x = p[v * 3]!;
        const y = p[v * 3 + 1]!;
        const s = sectionAt(spec, p[v * 3 + 2]!);
        side = Math.max(side, Math.abs(x) - s.halfWidth(y));
        below = Math.max(below, s.floorY - y);
        above = Math.max(above, y - s.ceilY);
      }
      if (side <= 0.01 && below <= 0.01 && above <= 0.01) break;
      const shift = attempt < 2;
      const k = 0.8;
      for (let v = first; v < end; v++) {
        if (shift) {
          p[v * 3] = p[v * 3]! - Math.sign(cx) * Math.max(0, side + 0.03);
          p[v * 3 + 1] = p[v * 3 + 1]! + Math.max(0, below + 0.01) - Math.max(0, above + 0.01);
        } else {
          p[v * 3] = cx + (p[v * 3]! - cx) * k;
          p[v * 3 + 1] = cy + (p[v * 3 + 1]! - cy) * k;
          p[v * 3 + 2] = cz + (p[v * 3 + 2]! - cz) * k;
        }
      }
      if (attempt === 5) {
        // Does not fit at all: collapse it (degenerate, never drawn visibly).
        for (let v = first; v < end; v++) {
          p[v * 3] = cx;
          p[v * 3 + 1] = cy;
          p[v * 3 + 2] = cz;
        }
      }
    }
  }
}

/** Multiplies vertex colours from `first` on by `rgb`, with a small per-call variation. */
function paint(b: MeshBuilder, first: number, rgb: Rgb, rng: () => number, jitter = 0.12): void {
  const k = 1 - jitter * 0.5 + jitter * rng();
  for (let v = first; v < b.vertexCount; v++) {
    for (let c = 0; c < 3; c++) b.colors[v * 4 + c] = b.colors[v * 4 + c]! * rgb[c]! * k;
  }
}

function block(
  b: MeshBuilder,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  rgb: Rgb,
  rng: () => number,
  rot: { rx?: number; ry?: number; rz?: number } = {},
): void {
  const first = box(b, w, h, d);
  track(b, first);
  b.place({ x, y, z, ...rot }, first);
  paint(b, first, rgb, rng);
}

/** Cylinder of radius r between two points (any orientation). */
function drum(
  b: MeshBuilder,
  a: Vec3,
  c: Vec3,
  r: number,
  rgb: Rgb,
  rng: () => number,
  seg = 10,
): void {
  const first = tube(b, [a, c], r, seg, true);
  track(b, first);
  paint(b, first, rgb, rng);
}

function uprightDrum(
  b: MeshBuilder,
  x: number,
  y: number,
  z: number,
  r: number,
  h: number,
  rgb: Rgb,
  rng: () => number,
): void {
  const first = cylinder(b, r, 0, h, 9);
  track(b, first);
  b.place({ x, y, z }, first);
  paint(b, first, rgb, rng);
}

function buildCompartment(
  spec: ShipInteriorSpec,
  c: InteriorCompartmentSpec,
  seed: number,
): InteriorCompartmentMesh {
  const rng = createRng(seed >>> 0);
  const structure = new MeshBuilder();
  const fittings = new MeshBuilder();
  buildShell(structure, spec, c, rng);
  switch (c.kind) {
    case 'cargoHold':
      buildCargoHold(fittings, spec, c, rng);
      break;
    case 'engineRoom':
      buildEngineRoom(fittings, spec, c, rng);
      break;
    case 'boilerRoom':
      buildBoilerRoom(fittings, spec, c, rng);
      break;
    case 'steering':
      buildSteering(fittings, spec, c, rng);
      break;
    case 'accommodation':
      buildAccommodation(structure, fittings, spec, c, rng);
      break;
    case 'magazine':
      buildMagazine(fittings, spec, c, rng);
      break;
    case 'stores':
      buildStores(fittings, spec, c, rng);
      break;
  }
  buildPipework(fittings, spec, c, rng);
  for (const b of [structure, fittings]) {
    fitObjects(b, spec);
    finish(b, spec);
  }
  return {
    id: c.id,
    kind: c.kind,
    zMinM: c.zMinM,
    zMaxM: c.zMaxM,
    structure: structure.toMeshData(),
    fittings: fittings.toMeshData(),
  };
}

/** Bakes the interior light gradient and maps detail UVs (box projection, 2.5 m tiles). */
function finish(b: MeshBuilder, spec: ShipInteriorSpec): void {
  const min = SHIP_INTERIOR_CONFIG.occlusionMin;
  b.shade((x, y, z) => {
    const s = sectionAt(spec, z);
    const h = Math.min(1, Math.max(0, (y - s.floorY) / Math.max(0.5, s.ceilY - s.floorY)));
    const c = Math.min(1, Math.abs(x) / Math.max(0.5, s.halfWidth(y)));
    return min + (1 - min) * (0.45 * h + 0.55 * c * c);
  });
  b.mapUvs((x, y, z, nx, ny, nz) => {
    const ax = Math.abs(nx);
    const ay = Math.abs(ny);
    const az = Math.abs(nz);
    if (ax >= ay && ax >= az) return [z / 2.5, y / 2.5];
    if (ay >= az) return [x / 2.5, z / 2.5];
    return [x / 2.5, y / 2.5];
  });
}

/** Liner, tank top, deckhead, bulkheads, frames and beams (all facing into the compartment). */
function buildShell(
  b: MeshBuilder,
  spec: ShipInteriorSpec,
  c: InteriorCompartmentSpec,
  rng: () => number,
): void {
  const cfg = SHIP_INTERIOR_CONFIG;
  const zs = stations(c.zMinM, c.zMaxM, cfg.stationSpacingM);
  const rows = cfg.linerRows;
  const up = vec3(0, 1, 0);
  const down = vec3(0, -1, 0);

  // Shell liner, both sides, facing inboard.
  for (const side of [1, -1] as const) {
    const first = b.vertexCount;
    for (let i = 0; i + 1 < zs.length; i++) {
      const za = zs[i]!;
      const zb = zs[i + 1]!;
      const sa = sectionAt(spec, za);
      const sb = sectionAt(spec, zb);
      for (let r = 0; r < rows; r++) {
        const ya0 = sa.floorY + ((sa.ceilY - sa.floorY) * r) / rows;
        const ya1 = sa.floorY + ((sa.ceilY - sa.floorY) * (r + 1)) / rows;
        const yb0 = sb.floorY + ((sb.ceilY - sb.floorY) * r) / rows;
        const yb1 = sb.floorY + ((sb.ceilY - sb.floorY) * (r + 1)) / rows;
        facingQuad(
          b,
          [
            vec3(side * sa.halfWidth(ya0), ya0, za),
            vec3(side * sb.halfWidth(yb0), yb0, zb),
            vec3(side * sb.halfWidth(yb1), yb1, zb),
            vec3(side * sa.halfWidth(ya1), ya1, za),
          ],
          vec3(-side, 0, 0),
        );
      }
    }
    paint(b, first, PALETTE.liner, rng, 0.05);
  }

  // Tank top, deckhead and (per kind) tween deck.
  const tween = c.kind === 'engineRoom' || c.kind === 'boilerRoom' ? 'gratings' : 'deck';
  for (let i = 0; i + 1 < zs.length; i++) {
    const za = zs[i]!;
    const zb = zs[i + 1]!;
    const sa = sectionAt(spec, za);
    const sb = sectionAt(spec, zb);
    let first = b.vertexCount;
    const wa = sa.halfWidth(sa.floorY);
    const wb = sb.halfWidth(sb.floorY);
    facingQuad(
      b,
      [
        vec3(-wa, sa.floorY, za),
        vec3(wa, sa.floorY, za),
        vec3(wb, sb.floorY, zb),
        vec3(-wb, sb.floorY, zb),
      ],
      up,
    );
    paint(b, first, PALETTE.floor, rng, 0.08);
    first = b.vertexCount;
    const ca = sa.halfWidth(sa.ceilY);
    const cb = sb.halfWidth(sb.ceilY);
    facingQuad(
      b,
      [
        vec3(-ca, sa.ceilY, za),
        vec3(ca, sa.ceilY, za),
        vec3(cb, sb.ceilY, zb),
        vec3(-cb, sb.ceilY, zb),
      ],
      down,
    );
    paint(b, first, PALETTE.deckhead, rng, 0.06);

    // Tween deck: side platforms around a central hatchway in holds, narrow gratings in
    // machinery spaces, a full deck elsewhere. Both faces are drawn.
    const ta = sa.halfWidth(sa.tweenY);
    const tb = sb.halfWidth(sb.tweenY);
    const inner = c.kind === 'cargoHold' ? 0.42 : tween === 'gratings' ? 0.68 : 0;
    for (const side of inner > 0 ? ([1, -1] as const) : ([0] as const)) {
      first = b.vertexCount;
      const xa0 = side === 0 ? -ta : side * ta * inner;
      const xb0 = side === 0 ? -tb : side * tb * inner;
      const xa1 = side === 0 ? ta : side * ta;
      const xb1 = side === 0 ? tb : side * tb;
      const quad = [
        vec3(xa0, sa.tweenY, za),
        vec3(xa1, sa.tweenY, za),
        vec3(xb1, sb.tweenY, zb),
        vec3(xb0, sb.tweenY, zb),
      ];
      facingQuad(b, quad, up);
      facingQuad(
        b,
        quad.map((p) => vec3(p.x, p.y - 0.12, p.z)),
        down,
      );
      paint(b, first, tween === 'gratings' ? PALETTE.frame : PALETTE.floor, rng, 0.08);
    }
  }

  // Transverse bulkheads closing both ends, facing into the compartment, with stiffeners.
  for (const [z, facing] of [
    [c.zMinM, 1],
    [c.zMaxM, -1],
  ] as const) {
    const s = sectionAt(spec, z);
    const rim: Vec3[] = [];
    for (let r = 0; r <= rows; r++) {
      const y = s.floorY + ((s.ceilY - s.floorY) * r) / rows;
      rim.push(vec3(s.halfWidth(y), y, z));
    }
    for (let r = rows; r >= 0; r--) {
      const y = s.floorY + ((s.ceilY - s.floorY) * r) / rows;
      rim.push(vec3(-s.halfWidth(y), y, z));
    }
    let first = b.vertexCount;
    // Starboard rows k..k+1 joined to the matching port rows (rim runs up, then down).
    for (let k = 0; k < rows; k++) {
      const pa = rim[rim.length - 1 - k]!;
      const pb = rim[rim.length - 2 - k]!;
      facingQuad(b, [rim[k]!, rim[k + 1]!, pb, pa], vec3(0, 0, facing));
    }
    paint(b, first, PALETTE.bulkhead, rng, 0.06);
    first = b.vertexCount;
    const w = s.halfWidth(s.tweenY);
    const h = s.ceilY - s.floorY;
    for (let x = -w + 0.7; x < w - 0.5; x += 0.85 + rng() * 0.2) {
      const ww = s.halfWidth(s.floorY + h * 0.5);
      if (Math.abs(x) > ww - 0.4) continue;
      block(b, x, s.floorY + h * 0.5, z + facing * 0.14, 0.09, h * 0.94, 0.26, PALETTE.frame, rng);
    }
  }

  // Frames (webs following the liner) and deck beams under the deckhead.
  const frames = stations(c.zMinM + 0.6, c.zMaxM - 0.6, cfg.frameSpacingM);
  for (const z of frames) {
    const s = sectionAt(spec, z);
    const first = b.vertexCount;
    for (const side of [1, -1] as const) {
      for (let r = 0; r < rows; r++) {
        const y0 = s.floorY + ((s.ceilY - s.floorY) * r) / rows;
        const y1 = s.floorY + ((s.ceilY - s.floorY) * (r + 1)) / rows;
        const x0 = side * s.halfWidth(y0);
        const x1 = side * s.halfWidth(y1);
        const d = side * cfg.frameDepthM;
        const web = [vec3(x0, y0, z), vec3(x1, y1, z), vec3(x1 - d, y1, z), vec3(x0 - d, y0, z)];
        facingQuad(b, web, vec3(0, 0, 1));
        facingQuad(b, web, vec3(0, 0, -1));
      }
    }
    const w = s.halfWidth(s.ceilY);
    block(b, 0, s.ceilY - 0.17, z, w * 2 - 0.1, 0.3, 0.14, PALETTE.frame, rng);
    if (c.kind === 'cargoHold' || c.kind === 'stores') {
      for (const side of [1, -1] as const) {
        const x = side * s.halfWidth(s.tweenY) * 0.42;
        block(
          b,
          x,
          (s.floorY + s.ceilY) / 2,
          z,
          0.22,
          s.ceilY - s.floorY,
          0.22,
          PALETTE.frame,
          rng,
        );
      }
    }
    paint(b, first, PALETTE.frame, rng, 0.1);
  }
}

/** Crates, barrels and sacks, stacked on the tank top and stowed on the tween deck. */
function buildCargoHold(
  b: MeshBuilder,
  spec: ShipInteriorSpec,
  c: InteriorCompartmentSpec,
  rng: () => number,
): void {
  const cell = 2.1;
  for (let z = c.zMinM + 1.1; z < c.zMaxM - 1; z += cell) {
    const s = sectionAt(spec, z);
    const w = s.halfWidth(s.floorY + 0.6) - 0.6;
    for (let x = -w + cell * 0.5; x < w; x += cell) {
      const roll = rng();
      if (roll < 0.18) continue;
      const jx = x + (rng() - 0.5) * 0.4;
      const jz = z + (rng() - 0.5) * 0.4;
      if (roll < 0.62) {
        // Crate stack; the top crate of some stacks has shifted or toppled.
        let y = s.floorY;
        const levels = 1 + Math.floor(rng() * 3);
        for (let l = 0; l < levels && y < s.tweenY - 0.9; l++) {
          const cw = 1.1 + rng() * 0.6;
          const ch = 0.8 + rng() * 0.6;
          const cd = 1.0 + rng() * 0.6;
          const toppled = l === levels - 1 && rng() < 0.3;
          block(
            b,
            jx,
            y + ch / 2,
            jz,
            cw,
            ch,
            cd,
            rng() < 0.3 ? PALETTE.crateDark : PALETTE.crate,
            rng,
            {
              ry: (rng() - 0.5) * 0.35,
              rz: toppled ? (rng() - 0.5) * 0.9 : 0,
            },
          );
          y += ch;
        }
      } else if (roll < 0.86) {
        // Cluster of four upright drums.
        const colour = rng() < 0.5 ? PALETTE.barrelOlive : PALETTE.barrelRust;
        for (let k = 0; k < 4; k++) {
          uprightDrum(
            b,
            jx + (k % 2 === 0 ? -0.36 : 0.36),
            s.floorY,
            jz + (k < 2 ? -0.36 : 0.36),
            0.31,
            0.9,
            colour,
            rng,
          );
        }
      } else {
        // Sacks of grain or flour.
        for (let k = 0; k < 3; k++) {
          const first = box(b, 0.9, 0.36, 0.55, 0.14, 1);
          track(b, first);
          b.place(
            { x: jx + (rng() - 0.5) * 0.6, y: s.floorY + 0.18 + k * 0.34, z: jz, ry: rng() * 3 },
            first,
          );
          paint(b, first, PALETTE.sack, rng);
        }
      }
    }
    // Cargo stowed in the tween deck wings.
    for (const side of [1, -1] as const) {
      if (rng() < 0.3) continue;
      const tw = s.halfWidth(s.tweenY + 0.5);
      const x = side * (tw * 0.42 + tw * 0.58 * (0.35 + rng() * 0.3));
      const ch = 0.7 + rng() * 0.7;
      block(b, x, s.tweenY + ch / 2, z, 1.2, ch, 1.4, PALETTE.crate, rng, {
        ry: (rng() - 0.5) * 0.3,
      });
    }
  }
}

/** Reciprocating engine (wide hulls) or twin geared turbines (narrow hulls), shafts. */
function buildEngineRoom(
  b: MeshBuilder,
  spec: ShipInteriorSpec,
  c: InteriorCompartmentSpec,
  rng: () => number,
): void {
  const zc = (c.zMinM + c.zMaxM) / 2;
  const len = Math.min(8, (c.zMaxM - c.zMinM) * 0.6);
  const s = sectionAt(spec, zc);
  const w = s.halfWidth(s.tweenY);
  const height = s.tweenY - s.floorY;
  if (w > 4) {
    // Triple-expansion engine: bedplate, columns, cylinder block and three cylinder heads.
    block(b, 0, s.floorY + 0.35, zc, 3.4, 0.7, len, PALETTE.machineryDark, rng);
    for (let k = -1; k <= 1; k++) {
      for (const side of [1, -1]) {
        block(
          b,
          side * 1.2,
          s.floorY + 0.7 + height * 0.35,
          zc + k * len * 0.3,
          0.35,
          height * 0.7,
          0.35,
          PALETTE.machinery,
          rng,
        );
      }
      drum(
        b,
        vec3(0, s.floorY + 0.7 + height * 0.7, zc + k * len * 0.3),
        vec3(0, s.floorY + 0.7 + height * 1.25, zc + k * len * 0.3),
        0.75 + 0.15 * (k + 1),
        PALETTE.lagging,
        rng,
        12,
      );
    }
    block(b, 0, s.floorY + 0.7 + height * 0.7, zc, 2.8, 0.5, len * 0.9, PALETTE.machinery, rng);
    // Condenser alongside.
    drum(
      b,
      vec3(2.7, s.floorY + 1.2, zc - len * 0.4),
      vec3(2.7, s.floorY + 1.2, zc + len * 0.4),
      0.8,
      PALETTE.machinery,
      rng,
      12,
    );
  } else {
    for (const side of [1, -1]) {
      drum(
        b,
        vec3(side * w * 0.42, s.floorY + 1.0, zc - len * 0.45),
        vec3(side * w * 0.42, s.floorY + 1.0, zc + len * 0.2),
        0.75,
        PALETTE.machinery,
        rng,
        12,
      );
      block(
        b,
        side * w * 0.42,
        s.floorY + 0.5,
        zc + len * 0.35,
        1.3,
        1.2,
        1.6,
        PALETTE.machineryDark,
        rng,
      );
    }
  }
  // Propeller shafts toward the stern.
  for (const x of w > 4 ? [0] : [-w * 0.42, w * 0.42]) {
    drum(
      b,
      vec3(x, s.floorY + 0.4, c.zMinM + 0.3),
      vec3(x, s.floorY + 0.4, zc - len * 0.4),
      0.2,
      PALETTE.pipe,
      rng,
      8,
    );
  }
  // Auxiliary pumps and a workbench on the gratings.
  for (let k = 0; k < 4; k++) {
    const side = k % 2 === 0 ? 1 : -1;
    const z = c.zMinM + 1.2 + rng() * (c.zMaxM - c.zMinM - 2.4);
    block(b, side * (w - 0.9), s.floorY + 0.55, z, 0.8, 1.1, 0.9, PALETTE.machinery, rng);
  }
}

/** Scotch boilers with coal bunkers (wide hulls) or water-tube boilers and uptakes. */
function buildBoilerRoom(
  b: MeshBuilder,
  spec: ShipInteriorSpec,
  c: InteriorCompartmentSpec,
  rng: () => number,
): void {
  const zc = (c.zMinM + c.zMaxM) / 2;
  const len = (c.zMaxM - c.zMinM) * 0.55;
  const s = sectionAt(spec, zc);
  const w = s.halfWidth(s.tweenY);
  if (w > 4) {
    const r = Math.min(1.9, (s.tweenY - s.floorY) * 0.42);
    for (const x of [-r * 2.15, 0, r * 2.15]) {
      if (Math.abs(x) + r > w - 0.4) continue;
      drum(
        b,
        vec3(x, s.floorY + r + 0.3, zc - len / 2),
        vec3(x, s.floorY + r + 0.3, zc + len / 2),
        r,
        PALETTE.lagging,
        rng,
        14,
      );
      // Furnace fronts.
      for (const dx of [-r * 0.45, r * 0.45]) {
        drum(
          b,
          vec3(x + dx, s.floorY + r * 0.75, zc + len / 2),
          vec3(x + dx, s.floorY + r * 0.75, zc + len / 2 + 0.12),
          r * 0.28,
          PALETTE.machineryDark,
          rng,
          10,
        );
      }
    }
    // Coal bunkers and spilled coal along both sides.
    for (const side of [1, -1]) {
      block(
        b,
        side * (w - 0.8),
        s.floorY + 1.1,
        zc,
        1.4,
        2.2,
        len * 1.2,
        PALETTE.machineryDark,
        rng,
      );
      for (let k = 0; k < 6; k++) {
        block(
          b,
          side * (w - 1.8 - rng() * 1.2),
          s.floorY + 0.12,
          zc + (rng() - 0.5) * len,
          0.5 + rng() * 0.5,
          0.24,
          0.5 + rng() * 0.5,
          PALETTE.coal,
          rng,
          { ry: rng() * 3 },
        );
      }
    }
  } else {
    for (const side of [1, -1]) {
      const x = side * w * 0.4;
      const h = (s.ceilY - s.floorY) * 0.6;
      block(b, x, s.floorY + h / 2, zc, w * 0.62, h, len, PALETTE.lagging, rng);
      block(
        b,
        x,
        s.floorY + h * 0.35,
        zc + len / 2 + 0.1,
        w * 0.5,
        h * 0.5,
        0.12,
        PALETTE.machineryDark,
        rng,
      );
      drum(
        b,
        vec3(x, s.floorY + h, zc),
        vec3(x * 0.6, s.ceilY, zc - 0.6),
        0.55,
        PALETTE.lagging,
        rng,
        10,
      );
    }
  }
}

/** Steering engine, quadrant, shaft tunnel and stores aft. */
function buildSteering(
  b: MeshBuilder,
  spec: ShipInteriorSpec,
  c: InteriorCompartmentSpec,
  rng: () => number,
): void {
  const zc = (c.zMinM + c.zMaxM) / 2;
  const s = sectionAt(spec, zc);
  const w = s.halfWidth(s.tweenY);
  block(b, 0, s.tweenY + 0.55, zc - 1.5, 1.6, 1.1, 1.8, PALETTE.machinery, rng);
  drum(
    b,
    vec3(0, s.tweenY + 0.1, zc - 3.6),
    vec3(0, s.tweenY + 0.3, zc - 3.6),
    Math.min(1.4, w * 0.5),
    PALETTE.machineryDark,
    rng,
    14,
  );
  // Shaft tunnel along the bottom.
  const tunnelLength = (c.zMaxM - c.zMinM) * 0.5;
  block(
    b,
    0,
    s.floorY + 0.9,
    c.zMaxM - 0.2 - tunnelLength / 2,
    1.6,
    1.8,
    tunnelLength,
    PALETTE.bulkhead,
    rng,
  );
  for (let k = 0; k < 6; k++) {
    const side = k % 2 === 0 ? 1 : -1;
    const z = c.zMinM + 1 + rng() * (c.zMaxM - c.zMinM - 2);
    const ww = sectionAt(spec, z).halfWidth(s.tweenY + 0.4);
    if (ww < 1.4) continue;
    block(b, side * (ww - 0.8), s.tweenY + 0.4, z, 1, 0.8, 1, PALETTE.crate, rng, {
      ry: rng() * 0.4,
    });
  }
}

/** Corridor walls and cabin partitions (structure); bunks, lockers and mess tables. */
function buildAccommodation(
  structure: MeshBuilder,
  b: MeshBuilder,
  spec: ShipInteriorSpec,
  c: InteriorCompartmentSpec,
  rng: () => number,
): void {
  const corridor = 0.85;
  const levels = [
    { y0: (z: number) => sectionAt(spec, z).floorY, y1: (z: number) => sectionAt(spec, z).tweenY },
    { y0: (z: number) => sectionAt(spec, z).tweenY, y1: (z: number) => sectionAt(spec, z).ceilY },
  ];
  for (const level of levels) {
    const zc = (c.zMinM + c.zMaxM) / 2;
    const y0 = level.y0(zc);
    const h = level.y1(zc) - y0;
    // Corridor walls with door gaps.
    for (const side of [1, -1]) {
      for (let z = c.zMinM + 0.4; z < c.zMaxM - 0.4; z += 2.6) {
        const segment = Math.min(1.8, c.zMaxM - 0.4 - z);
        if (segment > 0.3) {
          block(
            structure,
            side * corridor,
            y0 + h / 2,
            z + segment / 2,
            0.07,
            h,
            segment,
            PALETTE.bulkhead,
            rng,
          );
        }
      }
    }
    // Cabin partitions to the shell and furniture in each cabin.
    for (let z = c.zMinM + 2.6; z < c.zMaxM - 0.4; z += 2.6) {
      const w = sectionAt(spec, z).halfWidth(y0 + h / 2);
      if (w < corridor + 0.9) continue;
      for (const side of [1, -1]) {
        const span = w - corridor;
        block(
          structure,
          side * (corridor + span / 2),
          y0 + h / 2,
          z,
          span,
          h,
          0.07,
          PALETTE.bulkhead,
          rng,
        );
        const bunkX = side * (w - 0.5);
        for (const by of [0.45, 1.35]) {
          if (by + 0.2 > h) continue;
          block(b, bunkX, y0 + by, z - 1.3, 0.85, 0.16, 1.9, PALETTE.bunk, rng);
        }
        block(
          b,
          side * (corridor + 0.35),
          y0 + 0.9,
          z - 0.5,
          0.5,
          1.8 > h ? h * 0.9 : 1.8,
          0.5,
          PALETTE.machinery,
          rng,
        );
      }
    }
  }
  // Mess table on the lower level.
  const zc = (c.zMinM + c.zMaxM) / 2;
  const s = sectionAt(spec, zc);
  block(b, 0, s.floorY + 0.75, zc, 0.6, 0.06, 2.2, PALETTE.wood, rng);
}

/** Ammunition boxes and shell racks. */
function buildMagazine(
  b: MeshBuilder,
  spec: ShipInteriorSpec,
  c: InteriorCompartmentSpec,
  rng: () => number,
): void {
  for (let z = c.zMinM + 0.9; z < c.zMaxM - 0.8; z += 1.5) {
    const s = sectionAt(spec, z);
    const w = s.halfWidth(s.floorY + 0.6) - 0.5;
    for (let x = -w + 0.5; x < w - 0.3; x += 1.1) {
      if (Math.abs(x) < 0.5) continue;
      const stack = 1 + Math.floor(rng() * 4);
      for (let k = 0; k < stack; k++) {
        block(b, x, s.floorY + 0.2 + k * 0.4, z, 0.9, 0.36, 0.55, PALETTE.ammo, rng, {
          ry: (rng() - 0.5) * 0.2,
        });
      }
    }
    // Shell racks on the tween deck.
    for (const side of [1, -1]) {
      const tw = s.halfWidth(s.tweenY + 0.6);
      block(b, side * (tw - 0.45), s.tweenY + 0.6, z, 0.6, 1.2, 1.2, PALETTE.frame, rng);
      for (let k = 0; k < 3; k++) {
        drum(
          b,
          vec3(side * (tw - 0.75), s.tweenY + 0.3 + k * 0.35, z - 0.4),
          vec3(side * (tw - 0.15), s.tweenY + 0.3 + k * 0.35, z - 0.4),
          0.1,
          PALETTE.barrelRust,
          rng,
          7,
        );
      }
    }
  }
}

/** Shelving, crates, rope coils and the chain locker. */
function buildStores(
  b: MeshBuilder,
  spec: ShipInteriorSpec,
  c: InteriorCompartmentSpec,
  rng: () => number,
): void {
  for (let z = c.zMinM + 0.8; z < c.zMaxM - 0.8; z += 1.8) {
    const s = sectionAt(spec, z);
    for (const side of [1, -1]) {
      const w = s.halfWidth(s.tweenY + 0.9);
      if (w < 1) continue;
      for (const y of [0.2, 0.9, 1.6]) {
        block(b, side * (w - 0.35), s.tweenY + y, z, 0.6, 0.05, 1.5, PALETTE.wood, rng);
        if (rng() < 0.7) {
          block(
            b,
            side * (w - 0.35),
            s.tweenY + y + 0.22,
            z + (rng() - 0.5) * 0.6,
            0.45,
            0.38,
            0.5,
            PALETTE.crate,
            rng,
          );
        }
      }
    }
    if (rng() < 0.6) {
      const ring: Vec3[] = [];
      for (let k = 0; k <= 10; k++) {
        const a = (k / 10) * Math.PI * 2;
        ring.push(vec3(Math.cos(a) * 0.45, s.tweenY + 0.08, z + Math.sin(a) * 0.45));
      }
      const first = tube(b, ring, 0.08, 6);
      track(b, first);
      paint(b, first, PALETTE.sack, rng);
    }
  }
  // Chain locker in the bottom of the compartment.
  const zc = (c.zMinM + c.zMaxM) / 2;
  const s = sectionAt(spec, zc);
  for (const side of [1, -1]) {
    uprightDrum(
      b,
      side * 0.7,
      s.floorY,
      zc,
      0.55,
      Math.max(0.6, s.tweenY - s.floorY - 0.2),
      PALETTE.machineryDark,
      rng,
    );
  }
}

/** Steam, water and ventilation runs along the shell and under the deckhead. */
function buildPipework(
  b: MeshBuilder,
  spec: ShipInteriorSpec,
  c: InteriorCompartmentSpec,
  rng: () => number,
): void {
  const machinery = c.kind === 'engineRoom' || c.kind === 'boilerRoom';
  const runs = machinery ? 5 : 2;
  const z0 = c.zMinM + 0.25;
  const z1 = c.zMaxM - 0.25;
  for (let k = 0; k < runs; k++) {
    const side = k % 2 === 0 ? 1 : -1;
    const frac = 0.55 + 0.4 * rng();
    const r = machinery ? 0.08 + rng() * 0.12 : 0.06 + rng() * 0.05;
    const path: Vec3[] = [];
    for (const z of stations(z0, z1, 3)) {
      const s = sectionAt(spec, z);
      const y = s.floorY + (s.ceilY - s.floorY) * frac;
      path.push(vec3(side * (s.halfWidth(y) - 0.25 - r - k * 0.1), y, z));
    }
    const first = tube(b, path, r, 7);
    track(b, first);
    paint(b, first, machinery && rng() < 0.5 ? PALETTE.pipeLagged : PALETTE.pipe, rng);
  }
  // Overhead main and a few vertical drops.
  const zc = (c.zMinM + c.zMaxM) / 2;
  const s = sectionAt(spec, zc);
  drum(
    b,
    vec3(-0.6, s.ceilY - 0.5, z0),
    vec3(-0.6, s.ceilY - 0.5, z1),
    machinery ? 0.22 : 0.12,
    machinery ? PALETTE.pipeLagged : PALETTE.pipe,
    rng,
    8,
  );
  if (machinery) {
    for (let k = 0; k < 3; k++) {
      const z = z0 + (z1 - z0) * (0.2 + 0.3 * k);
      const x = (rng() - 0.5) * s.halfWidth(s.tweenY);
      drum(b, vec3(x, s.ceilY - 0.3, z), vec3(x, s.floorY + 0.4, z), 0.12, PALETTE.pipe, rng, 7);
    }
  }
}
