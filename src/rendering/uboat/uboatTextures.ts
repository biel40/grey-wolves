import { createRng, generateTileableHeightField } from '../proceduralTextures.ts';
import {
  ATLAS,
  HULL_GIRTH_M,
  PALETTE_GRID,
  SWATCHES,
  TOWER_UV_BASE_Y,
  TOWER_UV_HEIGHT_M,
  type AtlasRegion,
} from './atlas.ts';
import { halfSection, surfacePoint } from './hullGeometry.ts';
import { planPoint, TOWER_LEVELS, BULWARK_LEVELS, type PlanShape } from './towerGeometry.ts';
import {
  ANCHOR,
  BOW_TORPEDO_ROWS,
  DRAINAGE_AREA,
  deckYAt,
  EXHAUST,
  EXHAUST_Z,
  HULL_BOW_STATION_Z,
  HULL_STERN_STATION_Z,
  PAINT,
  SADDLE_TANK,
  STERN_TIP_Z,
  TOWER,
  TYPE_VIIC_DIMENSIONS,
  vents,
  type Side,
  type Vent,
} from './typeVIIC.ts';

/**
 * Procedural PBR textures for the Type VIIC, generated once per size and cached.
 * Everything derives from the same spec as the geometry: the paint split sits on the
 * design waterline, vents are baked where the hull has them, streaks run down from
 * real sources (vents, deck edge, exhaust, tower fittings). Weathering follows the AMP
 * colours article (rust on saddle-tank tops and at the tower foot, salt streaks, soot
 * aft of the exhaust, scum line, no boot-topping) and is kept deliberately restrained.
 *
 * Channel conventions: albedo RGBA8 sRGB; normal RGBA8 tangent space (+Y = +v);
 * ORM RGBA8 with R = ambient occlusion, G = roughness, B = metallic.
 */

export interface TextureSet {
  readonly size: number;
  readonly albedo: Uint8Array;
  readonly normal: Uint8Array;
  readonly orm: Uint8Array;
}

export interface UboatTextures {
  readonly paint: TextureSet;
  readonly wood: TextureSet;
  readonly palette: TextureSet;
  /** Tiling micro detail for painted steel (Babylon detail map layout). */
  readonly detail: { readonly size: number; readonly data: Uint8Array };
}

type Rgb = readonly [number, number, number];
const srgb = (c: readonly [number, number, number]): Rgb => [c[0] / 255, c[1] / 255, c[2] / 255];

const UPPER = srgb(PAINT.dunkelgrau51);
const PRIMER = srgb(PAINT.primerGrey);
const LOWER = srgb(PAINT.schiffsboden3Grau);
const RUST = srgb(PAINT.rust);
const RUST_DARK = srgb(PAINT.rustDark);
const RUST_LIGHT = srgb(PAINT.rustLight);
const SALT = srgb(PAINT.salt);
const SOOT = srgb(PAINT.soot);
const HATCH = srgb(PAINT.hatchBlack);

/** A weathering material: albedo, roughness, metalness and its weathering-mask weight. */
interface Weathering {
  readonly color: Rgb;
  readonly rough: number;
  readonly metal: number;
  readonly mask: number;
}

/** Fresh orange-brown surface rust: matte, dielectric oxide. */
const W_RUST: Weathering = { color: RUST, rough: 0.88, metal: 0, mask: 1 };
/** Old, dark weeping rust in seams and lips. */
const W_RUST_DARK: Weathering = { color: RUST_DARK, rough: 0.92, metal: 0, mask: 1 };
/** Thin rust wash in streaks. */
const W_RUST_LIGHT: Weathering = { color: RUST_LIGHT, rough: 0.84, metal: 0, mask: 0.85 };
/** Dried sea-salt crust: chalky, rough, porous. */
const W_SALT: Weathering = { color: SALT, rough: 0.9, metal: 0, mask: 0.8 };
/** Blue-green copper carbonate bloom on long-immersed bronze: matte, dielectric. */
const W_VERDIGRIS: Weathering = { color: srgb([82, 112, 94]), rough: 0.86, metal: 0.08, mask: 1 };
/** Dark brown-black cuprous oxide tarnish on bronze. */
const W_BRONZE_TARNISH: Weathering = {
  color: srgb([58, 42, 30]),
  rough: 0.78,
  metal: 0.3,
  mask: 1,
};
/** Zinc-lead primer under a chipped top coat. */
const W_PRIMER: Weathering = { color: PRIMER, rough: 0.62, metal: 0, mask: 0.45 };
/** Bare steel worn bright at a chip core or a scuffed edge. */
const W_STEEL: Weathering = { color: [0.42, 0.42, 0.41], rough: 0.4, metal: 0.75, mask: 0.6 };
/** Soot and accumulated dirt in recesses. */
const W_GRIME: Weathering = { color: [0.2, 0.19, 0.16], rough: 0.8, metal: 0, mask: 0.35 };

/**
 * Art direction for localized hull wear (an operational boat a few weeks into an Atlantic
 * patrol: roughly 90-95 % of the painted surface intact). Provisional, tune here.
 */
export const HULL_WEAR = Object.freeze({
  /** Chip probability per 15 cm cell anywhere above the waterline. */
  chipBase: 0.06,
  chipBow: 0.35,
  chipStern: 0.25,
  chipDeckEdge: 0.4,
  chipWaterline: 0.2,
  chipAnchor: 0.6,
  /** Half-width (m) of the corroding band along a weld bead. */
  seamReachM: 0.035,
  /** Noise threshold above which a stretch of seam corrodes (higher = rarer). */
  seamThreshold: 0.6,
  /** Reach (m) of the rusted rim around a free-flooding slot, and its strength. */
  ventLipM: 0.06,
  ventLipStrength: 0.8,
  /** Dirt laid into occluded recesses. */
  grime: 0.6,
  /** Overall strength of the gravity streaks (rust, salt, soot) under their sources. */
  streakStrength: 1.3,
  /** Amplitude of the vertical rain and spray wash that breaks up the flat paint tone. */
  rainWash: 0.22,
});

/** 0..1 corrosion along a seam at coordinate `a` (m along the seam), patchy, never uniform. */
function seamCorrosion(a: number, salt: number, mid: Float32Array): number {
  return smooth01((sample(mid, NOISE_N, a * 2.6, salt * 13.1) - HULL_WEAR.seamThreshold) / 0.12);
}

/** Weathering-mask weight of the Teerfirnis deck planks. */
const WOOD_POROSITY = 0.55;

/** Deterministic 0..1 hash of an integer cell. */
function cellHash(a: number, b: number, salt: number): number {
  const h = Math.sin(a * 127.1 + b * 311.7 + salt * 74.7) * 43758.5453;
  return h - Math.floor(h);
}

/**
 * Small paint chips on a jittered cell grid (cell `cellM` metres): one candidate per cell, kept
 * with probability `density`. Returns 0 outside, 0..1 inside a chip: < 0.5 is the rusted or bare
 * core, 0.5..1 the primer rim. Most chips are small, a few larger; each is stretched along the
 * surface (horizontal knocks from waves, lines and fenders) with a lobed, warped outline, so they
 * never read as round stamps. The caller clusters them by modulating `density`.
 */
function chipAt(
  aM: number,
  bM: number,
  density: number,
  cellM: number,
  warp: number,
  salt: number,
): number {
  if (density <= 0) return 0;
  const ca = Math.floor(aM / cellM);
  const cb = Math.floor(bM / cellM);
  if (cellHash(ca, cb, salt) > density) return 0;
  const size = cellHash(ca, cb, salt + 1);
  const rB = cellM * 0.2 * (0.25 + 0.75 * size * size);
  const stretch = 1.2 + cellHash(ca, cb, salt + 2) * 1.0;
  const rA = rB * stretch;
  const cxA = (ca + 0.5) * cellM + (cellHash(ca, cb, salt + 3) - 0.5) * (cellM - 2 * rA);
  const cxB = (cb + 0.5) * cellM + (cellHash(ca, cb, salt + 4) - 0.5) * (cellM - 2 * rB);
  const da = (aM - cxA) / rA;
  const db = (bM - cxB) / rB;
  const theta = Math.atan2(db, da);
  const phase = cellHash(ca, cb, salt + 5) * 6.283;
  const lobes = 1 + 0.28 * Math.sin(3 * theta + phase) + 0.16 * Math.sin(5 * theta + 2 * phase);
  const edge = (Math.hypot(da, db) / lobes) * (0.78 + 0.44 * warp);
  return edge < 1 ? Math.max(0.001, edge) : 0;
}

/** Low-frequency clustering of chips into worn patches (0 = none, 1 = full density). */
function chipCluster(low: Float32Array, aM: number, bM: number): number {
  return smooth01((sample(low, NOISE_N, aM * 1.9, bM * 1.9) - 0.42) / 0.22);
}

function smooth01(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

/** Float working buffers for one atlas. */
class Canvas {
  readonly size: number;
  readonly r: Float32Array;
  readonly g: Float32Array;
  readonly b: Float32Array;
  readonly height: Float32Array;
  readonly rough: Float32Array;
  readonly metal: Float32Array;
  readonly ao: Float32Array;
  /** Weathering mask (ORM alpha): 0 intact paint, 1 rust, salt crust or bare steel. */
  readonly mask: Float32Array;
  constructor(size: number) {
    this.size = size;
    const n = size * size;
    this.r = new Float32Array(n);
    this.g = new Float32Array(n);
    this.b = new Float32Array(n);
    this.height = new Float32Array(n);
    this.rough = new Float32Array(n).fill(0.6);
    this.metal = new Float32Array(n);
    this.ao = new Float32Array(n).fill(1);
    this.mask = new Float32Array(n);
  }
  /**
   * Lays a weathering material over the paint: colour blend, physical roughness (rust and salt
   * are matte, never polished), dielectric response and the porous-surface mask the hull wetness
   * shader reads.
   */
  weather(i: number, w: Weathering, t: number): void {
    if (t <= 0) return;
    const k = Math.min(1, t);
    this.mix(i, w.color, k);
    this.rough[i] = this.rough[i]! + (w.rough - this.rough[i]!) * k;
    this.metal[i] = this.metal[i]! + (w.metal - this.metal[i]!) * k;
    this.mask[i] = Math.max(this.mask[i]!, k * w.mask);
  }
  set(i: number, c: Rgb): void {
    this.r[i] = c[0];
    this.g[i] = c[1];
    this.b[i] = c[2];
  }
  mix(i: number, c: Rgb, t: number): void {
    if (t <= 0) return;
    const k = Math.min(1, t);
    this.r[i] = this.r[i]! + (c[0] - this.r[i]!) * k;
    this.g[i] = this.g[i]! + (c[1] - this.g[i]!) * k;
    this.b[i] = this.b[i]! + (c[2] - this.b[i]!) * k;
  }
  scale(i: number, k: number): void {
    this.r[i] = this.r[i]! * k;
    this.g[i] = this.g[i]! * k;
    this.b[i] = this.b[i]! * k;
  }
  toSet(normalStrength: number): TextureSet {
    const n = this.size * this.size;
    const albedo = new Uint8Array(n * 4);
    const orm = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      albedo[i * 4] = byte(this.r[i]!);
      albedo[i * 4 + 1] = byte(this.g[i]!);
      albedo[i * 4 + 2] = byte(this.b[i]!);
      albedo[i * 4 + 3] = 255;
      orm[i * 4] = byte(this.ao[i]!);
      orm[i * 4 + 1] = byte(this.rough[i]!);
      orm[i * 4 + 2] = byte(this.metal[i]!);
      orm[i * 4 + 3] = byte(this.mask[i]!);
    }
    return {
      size: this.size,
      albedo,
      normal: heightToNormal(this.height, this.size, normalStrength),
      orm,
    };
  }
}

const byte = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 255);

function heightToNormal(h: Float32Array, size: number, strength: number): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(size - 1, y + 1);
    for (let x = 0; x < size; x++) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(size - 1, x + 1);
      const dx = (h[y * size + x1]! - h[y * size + x0]!) * strength;
      const dy = (h[y1 * size + x]! - h[y0 * size + x]!) * strength;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      out[i] = byte(-dx / len / 2 + 0.5);
      out[i + 1] = byte(-dy / len / 2 + 0.5);
      out[i + 2] = byte(1 / len / 2 + 0.5);
      out[i + 3] = 255;
    }
  }
  return out;
}

const NOISE_N = 256;
const NOISE_MASK = NOISE_N - 1;

/** Bilinear sample of a wrapping 256x256 field at (x, y) in field cells. */
function sample(field: Float32Array, _n: number, x: number, y: number): number {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const tx = x - fx;
  const ty = y - fy;
  const x0 = fx & NOISE_MASK;
  const y0 = fy & NOISE_MASK;
  const x1 = (x0 + 1) & NOISE_MASK;
  const y1 = ((y0 + 1) & NOISE_MASK) << 8;
  const r0 = y0 << 8;
  const a = field[r0 + x0]!;
  const b = field[r0 + x1]!;
  const c = field[y1 + x0]!;
  const d = field[y1 + x1]!;
  return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
}
let noiseCache: { low: Float32Array; mid: Float32Array; fine: Float32Array } | null = null;
function noise(): { low: Float32Array; mid: Float32Array; fine: Float32Array } {
  noiseCache ??= {
    low: generateTileableHeightField(NOISE_N, 4101, 4, 4),
    mid: generateTileableHeightField(NOISE_N, 4102, 4, 16),
    fine: generateTileableHeightField(NOISE_N, 4103, 3, 64),
  };
  return noiseCache;
}

// ---------------------------------------------------------------------------
// Paint atlas.
// ---------------------------------------------------------------------------

interface Streak {
  readonly z: number;
  readonly top: number;
  readonly length: number;
  readonly halfWidth: number;
  readonly color: Rgb;
  readonly strength: number;
  readonly rough: number;
}

interface PlacedStreak extends Streak {
  readonly w: Weathering;
}

/** Furthest a meandering streak strays from its source line, in half-widths. */
const STREAK_MEANDER_REACH = 1.45;

function placeStreak(s: Streak): PlacedStreak {
  const mask = s.color === SALT ? W_SALT.mask : s.color === SOOT ? W_GRIME.mask : 1;
  return { ...s, w: { color: s.color, rough: s.rough, metal: 0, mask } };
}

/**
 * Coverage of a gravity streak at hull point (z, y): water wanders as it runs down (meander),
 * the trail thins and fades with length, and it breaks and re-forms along the way.
 */
function streakWeight(s: Streak, z: number, y: number, nMid: number, mid: Float32Array): number {
  if (y > s.top || y < s.top - s.length) return 0;
  const along = (s.top - y) / s.length;
  const meander = Math.sin(y * 6.3 + s.z * 17.1) * 0.3 + Math.sin(y * 17 + s.z * 5.3) * 0.12;
  const hw = s.halfWidth * (1 - 0.45 * along);
  const across = 1 - Math.abs(z - s.z - meander * s.halfWidth) / hw;
  if (across <= 0) return 0;
  const breakUp = smooth01((sample(mid, NOISE_N, s.z * 9.7, y * 4.1) - 0.28) / 0.34);
  return (
    HULL_WEAR.streakStrength *
    s.strength *
    Math.pow(across, 0.8) *
    Math.pow(1 - along, 1.2) *
    (0.45 + 0.55 * breakUp) *
    (0.6 + 0.8 * nMid)
  );
}

function regionPixels(
  r: AtlasRegion,
  size: number,
): { x0: number; x1: number; y0: number; y1: number } {
  return {
    x0: Math.floor(r.u0 * size),
    x1: Math.ceil(r.u1 * size),
    y0: Math.floor(r.v0 * size),
    y1: Math.ceil(r.v1 * size),
  };
}

/** Per-column lookup: texel row -> height y on the hull half-section at that station. */
function columnHeights(
  side: Side,
  z: number,
  region: AtlasRegion,
  size: number,
  y0: number,
  rows: number,
): Float32Array {
  const section = halfSection(side, z, [40, 30, 8, 14]);
  const out = new Float32Array(rows);
  let j = 0;
  for (let row = 0; row < rows; row++) {
    const s = region.inv(0, (y0 + row + 0.5) / size)[1] * HULL_GIRTH_M;
    if (s < 0) {
      out[row] = section[0]!.y;
      continue;
    }
    while (j < section.length - 2 && section[j + 1]!.s < s) j++;
    const a = section[j]!;
    const b = section[j + 1]!;
    if (s >= section[section.length - 1]!.s) {
      out[row] = Number.NaN; // beyond the deck margin: unused texels
      continue;
    }
    const t = b.s > a.s ? Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s))) : 0;
    out[row] = a.y + (b.y - a.y) * t;
  }
  return out;
}

function hullStreaks(side: Side, rng: () => number): PlacedStreak[] {
  const streaks: Streak[] = [];
  for (const v of vents()) {
    if (v.side !== side || v.y < 0.05) continue;
    const roll = rng();
    if (roll < 0.46) {
      // Rust weeping from the cut steel lip of a free-flooding slot (thin, long, irregular).
      streaks.push({
        z: v.z + (rng() - 0.5) * v.length * 0.3,
        top: v.y - v.height / 2,
        length: 0.35 + rng() * 1.3,
        halfWidth: v.length * (0.12 + rng() * 0.18),
        color: rng() < 0.3 ? RUST_DARK : RUST,
        strength: 0.32 + rng() * 0.34,
        rough: 0.88,
      });
    } else if (roll < 0.78) {
      streaks.push({
        z: v.z + (rng() - 0.5) * v.length * 0.4,
        top: v.y - v.height / 2,
        length: 0.3 + rng() * 1.3,
        halfWidth: v.length * (0.2 + rng() * 0.25),
        color: SALT,
        strength: 0.06 + rng() * 0.1,
        rough: 0.72,
      });
    }
  }
  // Water and rust running off the deck edge and down the saddle-tank tops.
  for (let z = HULL_STERN_STATION_Z + 1; z < HULL_BOW_STATION_Z - 1; z += 0.35 + rng() * 0.9) {
    const rust = rng() < 0.3;
    streaks.push({
      z,
      top: deckYAt(z) - 0.03,
      length: 0.2 + rng() * (rust ? 0.8 : 1.6),
      halfWidth: 0.02 + rng() * 0.06,
      color: rust ? RUST : SALT,
      strength: rust ? 0.12 + rng() * 0.18 : 0.04 + rng() * 0.08,
      rough: rust ? 0.82 : 0.7,
    });
  }
  for (let z = SADDLE_TANK.aftZ + 1.5; z < SADDLE_TANK.foreZ - 1.5; z += 0.25 + rng() * 0.6) {
    const rust = rng() < 0.4;
    streaks.push({
      z,
      top: DRAINAGE_AREA.bottomY - 0.02,
      length: 0.5 + rng() * 1.4,
      halfWidth: 0.02 + rng() * 0.09,
      color: rust ? RUST_LIGHT : SALT,
      strength: rust ? 0.1 + rng() * 0.18 : 0.08 + rng() * 0.14,
      rough: rust ? 0.8 : 0.78,
    });
  }
  // Rust streaks dripping from the anchor hawsepipe and stern overhang/rudder glands.
  if (side === ANCHOR.side) {
    for (let k = 0; k < 4; k++) {
      streaks.push({
        z: ANCHOR.z - 0.35 + k * 0.24,
        top: ANCHOR.y - 0.12,
        length: 0.7 + rng() * 0.9,
        halfWidth: 0.04 + rng() * 0.05,
        color: RUST,
        strength: 0.28 + rng() * 0.22,
        rough: 0.86,
      });
    }
  }
  // Rust and mineral water streaks dripping from each bow torpedo shutter hinge and lower sill.
  for (const row of BOW_TORPEDO_ROWS) {
    streaks.push({
      z: row.aftZ + 0.03,
      top: row.y + row.heightM * 0.42,
      length: 0.9 + rng() * 0.5,
      halfWidth: 0.045,
      color: RUST,
      strength: 0.34,
      rough: 0.86,
    });
    for (let k = 0; k < 3; k++) {
      const f = 0.2 + k * 0.3;
      streaks.push({
        z: row.aftZ + (row.foreZ - row.aftZ) * f,
        top: row.y - row.heightM * 0.48,
        length: 0.55 + rng() * 0.65,
        halfWidth: 0.05 + rng() * 0.04,
        color: k === 1 ? SOOT : RUST,
        strength: 0.24 + rng() * 0.14,
        rough: 0.85,
      });
    }
  }
  for (let k = 0; k < 10; k++) {
    streaks.push({
      z: -32.8 + k * 0.45 + (rng() - 0.5) * 0.15,
      top: -0.35 - (k > 5 ? 0.15 : 0),
      length: 0.45 + rng() * 0.85,
      halfWidth: 0.04 + rng() * 0.07,
      color: k % 3 === 0 ? RUST_LIGHT : RUST,
      strength: 0.16 + rng() * 0.22,
      rough: 0.84,
    });
  }
  return streaks.sort((a, b) => a.z - b.z).map(placeStreak);
}

/** Deterministic 0..1 hash for discrete steel hull plate variation. */
function plateHash(row: number, col: number): number {
  const h = Math.sin(row * 127.1 + col * 311.7) * 43758.5453;
  return h - Math.floor(h);
}

interface ProjectedVent extends Vent {
  /** Local |n.x| so surface arc-height stays true on curved upper casing shoulders. */
  readonly cosSlope: number;
}

/**
 * Signed distance (metres on hull surface) to a Type VIIC stamped horizontal stadium/oval
 * or circular flood slot (< 0 inside the opening, 0 on the cut steel edge).
 */
function ventSignedDistance(v: ProjectedVent, z: number, y: number): number {
  const halfL = v.length * 0.5;
  const halfH = v.height * 0.5;
  const dz = Math.abs(z - v.z);
  const dy = Math.abs(y - v.y) / v.cosSlope;
  if (dz > halfL + 0.08 || dy > halfH + 0.08) return 9;
  if (v.shape === 'round' || halfL <= halfH) {
    return Math.hypot(dz, dy) - halfH;
  }
  const flatHalf = halfL - halfH;
  const qz = Math.max(0, dz - flatHalf);
  return Math.hypot(qz, dy) - halfH;
}

const PLATE_SEAMS_Y = [-3.2, -1.9, -0.55, 0.78];

function paintHullBand(c: Canvas, side: Side, region: AtlasRegion, seed: number): void {
  const { x0, x1, y0, y1 } = regionPixels(region, c.size);
  const rows = y1 - y0;
  const rng = createRng(seed);
  const { low, mid, fine } = noise();
  const projectVent = (v: Vent): ProjectedVent => ({
    ...v,
    cosSlope: Math.max(0.5, Math.abs(surfacePoint(v.side, v.z, v.y).n.x)),
  });
  const sideVents = vents()
    .filter((v) => v.side === side)
    .map(projectVent);
  const streaks = hullStreaks(side, rng);
  const exhaustY = deckYAt(EXHAUST_Z) - EXHAUST.offsetBelowDeck;
  const exhaust: ProjectedVent = projectVent({
    side,
    z: EXHAUST_Z,
    y: exhaustY,
    length: EXHAUST.length,
    height: EXHAUST.height,
    shape: 'oval',
  });
  const extras: ProjectedVent[] = [exhaust];
  if (side === ANCHOR.side)
    extras.push(
      projectVent({ side, z: ANCHOR.z, y: ANCHOR.y, length: 0.95, height: 0.75, shape: 'oval' }),
    );
  const doors = BOW_TORPEDO_ROWS.map((row) => ({
    aftZ: row.aftZ,
    foreZ: row.foreZ,
    centerZ: (row.aftZ + row.foreZ) * 0.5,
    halfLen: (row.foreZ - row.aftZ) * 0.5,
    y: row.y,
    halfH: row.heightM * 0.5,
    cornerR: 0.14,
  }));
  const drain = DRAINAGE_AREA[side];
  let si = 0;
  for (let px = x0; px < x1; px++) {
    const u = (px + 0.5) / c.size;
    const z = STERN_TIP_Z + region.inv(u, 0)[0] * TYPE_VIIC_DIMENSIONS.lengthOverallM;
    const zc = Math.min(HULL_BOW_STATION_Z, Math.max(HULL_STERN_STATION_Z, z));
    const heights = columnHeights(side, zc, region, c.size, y0, rows);
    const deckY = deckYAt(zc);
    const nearVents = sideVents.filter(
      (v) => Math.abs(v.z - zc) < v.length / 2 + HULL_WEAR.ventLipM,
    );
    while (si < streaks.length && streaks[si]!.z < zc - 0.2) si++;
    const nearStreaks: PlacedStreak[] = [];
    for (let k = si; k < streaks.length && streaks[k]!.z < zc + 0.2; k++) {
      if (Math.abs(streaks[k]!.z - zc) < streaks[k]!.halfWidth * STREAK_MEANDER_REACH) {
        nearStreaks.push(streaks[k]!);
      }
    }
    const inDrain = zc >= drain.aftZ && zc <= drain.foreZ;
    const nearExtras = extras.filter((v) => zc < v.z + v.length && zc > v.z - 2.7);
    const nearDoors = doors.filter((d) => Math.abs(zc - d.centerZ) < d.halfLen + 0.14);
    for (let py = y0; py < y1; py++) {
      const i = py * c.size + px;
      const y = heights[py - y0]!;
      if (Number.isNaN(y)) {
        c.set(i, LOWER);
        continue;
      }
      const nx = zc * 3.1;
      const ny = (py - y0) * 0.11;
      const nLow = sample(low, NOISE_N, nx * 0.35, ny * 0.35);
      const nMid = sample(mid, NOISE_N, nx * 1.7, ny * 1.7);
      const nFine = sample(fine, NOISE_N, nx * 6, ny * 6);
      // Paint split on the design waterline (no boot-topping), softly anti-aliased so the
      // compressed stern girth stays crisp without stair-stepping.
      const split = 0.004 * Math.sin(zc * 9.1) + (nMid - 0.5) * 0.01;
      const below = y < split;
      const splitT = Math.min(1, Math.max(0, (y - split + 0.018) / 0.036));
      const strake = y < -3.2 ? 0 : y < -1.9 ? 1 : y < -0.55 ? 2 : y < 0.02 ? 3 : y < 0.78 ? 4 : 5;
      const plateCol = Math.floor((zc + strake * 1.37) / 3.05);
      const pVar = plateHash(strake, plateCol);

      c.set(i, LOWER);
      c.mix(i, UPPER, splitT);
      // Physical waterline roughness gradient: sun-chalked matte upper casing vs. damp satin lower hull.
      const baseRough = below
        ? 0.45 + Math.min(0.16, Math.max(0, (split - y) * 0.055))
        : 0.59 + Math.min(0.09, Math.max(0, y * 0.05));
      c.rough[i] = baseRough + (pVar - 0.5) * 0.08 + (nMid - 0.5) * 0.1;
      // Anisotropic vertical Atlantic rain/salt runoff patina & multi-scale steel mottling.
      const vStreak = sample(mid, NOISE_N, zc * 6.8, y * 0.95);
      const vFine = sample(fine, NOISE_N, zc * 19.5, y * 2.4);
      const patina =
        (vStreak - 0.5) * HULL_WEAR.rainWash + (vFine - 0.5) * 0.075 + (nLow - 0.5) * 0.1;
      // Subtle shipyard plate variation + organic marine grime/chalking (no flat plastic panels).
      // Plates were painted and touched up at different times: a visible, still subtle, tonal step
      // between neighbouring plates.
      c.scale(i, 0.93 + pVar * 0.08 + patina);
      c.rough[i] = Math.min(0.92, Math.max(0.24, c.rough[i]! + (vStreak - 0.5) * 0.12));
      // Sun-faded upper casing shoulders and dried salt spray haze.
      if (y > deckY - 0.55) {
        const topFade = Math.min(1, (y - deckY + 0.55) / 0.55);
        c.scale(i, 1.0 + 0.04 * topFade);
        if (nLow > 0.54) c.weather(i, W_SALT, (nLow - 0.54) * 0.2 * topFade);
      }
      // Scum & dried mineral tide line along the operating waterline.
      const scum =
        Math.max(0, 1 - Math.abs(y - 0.015) / 0.052) * 0.34 +
        Math.max(0, 1 - Math.abs(y - 0.22) / 0.032) * 0.14;
      c.mix(i, [0.27, 0.26, 0.2], scum * (0.55 + nMid * 0.9));
      // Subtle dried sea-salt crust & chalk flecks just above the splash zone.
      if (!below && y > 0.15 && y < 1.05 && nMid > 0.6 && nLow > 0.44) {
        const saltBand = Math.sin(((y - 0.15) / 0.9) * Math.PI);
        c.weather(i, W_SALT, (nMid - 0.6) * 0.68 * saltBand);
      }
      // Patchy marine rust blooms along saddle-tank shoulders and upper casing weld pockets.
      if (!below && y > 0.05 && y < 1.15 && nMid > 0.74 && vStreak > 0.58) {
        const bloom = Math.min(0.42, (nMid - 0.74) * 1.8 * (vStreak - 0.5));
        c.weather(i, nFine > 0.55 ? W_RUST_DARK : W_RUST, bloom);
      }
      // Wave wash keeps the lowest strake damp: gently darker and glossier, fading upward
      // (irregular edge from the low-frequency field so it never reads as a painted stripe).
      if (!below && y < 0.65) {
        const damp = Math.pow(1 - y / 0.65, 2) * (0.7 + 0.6 * nLow);
        c.scale(i, 1 - 0.07 * damp);
        c.rough[i] = Math.max(0.28, c.rough[i]! - 0.18 * damp);
      }
      // Below the waterline: anti-fouling mottling, marine algae patina and subtle stern overhang rust.
      if (below) {
        c.mix(i, [0.23, 0.27, 0.25], Math.max(0, 1 - (split - y) / 0.75) * 0.24 * nLow);
        if (zc < -29.8 && y < -0.9 && nMid > 0.5) {
          c.weather(i, W_RUST, Math.min(0.48, (nMid - 0.5) * 0.88 * ((-29.8 - zc) / 3.6)));
        }
      }
      // Worn zinc-lead primer on the bow stem and deck margin (broad, soft abrasion).
      const bowWear = zc > 25.5 && Math.abs(y - 0.25) < 0.85 && nMid > 0.68;
      const edgeWear = y > deckY - 0.14 && nMid > 0.74 && nFine > 0.55;
      if (bowWear || edgeWear) {
        const chip = Math.min(1, (nMid - (bowWear ? 0.68 : 0.74)) * 2.6);
        c.weather(i, W_PRIMER, chip * 0.72);
      }
      // Small paint chips, concentrated where the boat takes knocks: bow and stern, the deck
      // margin, the wave-impact band at the waterline and around the anchor.
      const girthM = ((py - y0 + 0.5) / rows) * HULL_GIRTH_M;
      const chipDensity =
        HULL_WEAR.chipBase +
        HULL_WEAR.chipBow * smooth01((zc - 22) / 6) +
        HULL_WEAR.chipStern * smooth01((-26 - zc) / 5) +
        HULL_WEAR.chipDeckEdge * smooth01((y - deckY + 0.3) / 0.2) +
        HULL_WEAR.chipWaterline * Math.max(0, 1 - Math.abs(y - 0.25) / 0.4) +
        (side === ANCHOR.side
          ? HULL_WEAR.chipAnchor * Math.max(0, 1 - Math.hypot(zc - ANCHOR.z, y - ANCHOR.y) / 1.3)
          : 0);
      const chip = below
        ? 0
        : chipAt(zc, girthM, chipDensity * chipCluster(low, zc, girthM), 0.15, nFine, seed);
      if (chip > 0) {
        if (chip < 0.5) c.weather(i, nMid > 0.32 ? W_RUST_DARK : W_STEEL, 0.9 - chip * 0.6);
        else c.weather(i, W_PRIMER, 0.85 * (1 - (chip - 0.5) * 1.6));
      }

      // Steel plate oil-canning ("starving-horse" slight hull rippling between 60 cm internal
      // frames). sin² keeps the ripple smooth across each frame line: |sin| creased every frame
      // into a regular light/dark corrugation that read as a stripe pattern along the hull.
      const framePos = (((zc / TYPE_VIIC_DIMENSIONS.frameSpacingM) % 1) + 1) % 1;
      const frameRipple = Math.sin(framePos * Math.PI);
      const oilCan = frameRipple * frameRipple * (0.05 + 0.05 * nLow) * (pVar > 0.5 ? 1 : 0.7);
      // Painted-steel unevenness, sampled isotropically in metres (girth from the row, so it
      // does not change scale with texture size) from the smooth `mid` field. The `fine` field's
      // per-cell top octave, bilinearly interpolated and amplified by the normal strength, read
      // as diagonal brushed hatching across the hull.
      const unevenness = sample(mid, NOISE_N, zc * 11, girthM * 11) - 0.5;
      let h = unevenness * 0.06 + oilCan;
      // A chip is a shallow pit through the paint film.
      if (chip > 0) h -= chip < 0.5 ? 0.35 : 0.12;

      // Plate seams (welded beads): horizontal strakes, stern chine seam and staggered butts.
      for (const sy of PLATE_SEAMS_Y) {
        const dSeam = Math.abs(y - sy);
        if (dSeam < 0.022) {
          h += (1 - dSeam / 0.022) * 0.82;
          if (y < sy) c.ao[i] = Math.min(c.ao[i]!, 0.84 + (dSeam / 0.022) * 0.16);
        }
        // Weld beads above the waterline corrode in patches and weep a short trail downward.
        if (sy > 0 && dSeam < HULL_WEAR.seamReachM + 0.4) {
          const gate = seamCorrosion(zc, sy, mid);
          if (gate > 0) {
            if (dSeam < HULL_WEAR.seamReachM) {
              c.weather(i, W_RUST_DARK, gate * 0.55 * (1 - dSeam / HULL_WEAR.seamReachM));
            } else if (y < sy) {
              const drip = 1 - (sy - y - HULL_WEAR.seamReachM) / 0.4;
              const lane = Math.pow(Math.max(0, Math.sin(zc * 41 + sy * 7)), 6);
              c.weather(i, W_RUST, gate * 0.3 * drip * lane);
            }
          }
        }
      }
      // Crisp horizontal stern chine lap-weld seam matching U-995.
      if (zc < -26.0) {
        const chineY = -0.38 - 0.24 * Math.min(1, Math.max(0, (zc - HULL_STERN_STATION_Z) / 7.365));
        const dChine = Math.abs(y - chineY);
        if (dChine < 0.028) {
          h += (1 - dChine / 0.028) * 1.05;
          if (y < chineY) {
            c.ao[i] = Math.min(c.ao[i]!, 0.78 + (dChine / 0.028) * 0.22);
            c.mix(i, RUST, (1 - dChine / 0.028) * 0.16 * nMid);
          }
        }
      }
      const butt = (((zc + strake * 1.37) % 3.05) + 3.05) % 3.05;
      if (butt < 0.018 || butt > 3.032) {
        h += 0.65;
        c.ao[i] = Math.min(c.ao[i]!, 0.88);
      }
      const dButt = Math.min(butt, 3.05 - butt);
      if (!below && dButt < HULL_WEAR.seamReachM) {
        const gate = seamCorrosion(y * 1.6, plateCol + strake * 0.37, mid);
        c.weather(i, W_RUST_DARK, gate * 0.5 * (1 - dButt / HULL_WEAR.seamReachM));
      }
      // Rivet rows along outer free-flooding upper casing frame seams.
      if (y > 0.08 && y < deckY - 0.06) {
        const nearFrame = Math.min(framePos, 1 - framePos);
        if (nearFrame < 0.04) {
          const rivetPulse = Math.pow(Math.max(0, Math.sin(y * 56)), 10);
          if (rivetPulse > 0.35) {
            h += 0.16 * rivetPulse;
            c.ao[i] = Math.min(c.ao[i]!, 0.9);
          }
        }
      }
      // Drainage area: dark free-flooding interior.
      if (inDrain && y > DRAINAGE_AREA.bottomY - 0.005 && y < DRAINAGE_AREA.topY + 0.005) {
        c.scale(i, 0.3);
        c.ao[i] = 0.35;
        c.rough[i] = 0.85;
        h -= 1.5;
      }
      // Stamped Type VIIC free-flooding slots: deep interior opening with a crisp inward steel bevel.
      for (const v of nearVents) {
        const sd = ventSignedDistance(v, zc, y);
        if (sd <= 0) {
          c.set(i, [0.028, 0.031, 0.034]);
          c.ao[i] = 0.14;
          c.rough[i] = 0.92;
          h -= 2.1;
        } else {
          if (sd < 0.018) {
            const edgeT = 1 - sd / 0.018;
            h -= 0.85 * edgeT;
            c.ao[i] = Math.min(c.ao[i]!, 1 - 0.38 * edgeT);
          }
          // Water pools on the lower lip of each slot: the cut edge corrodes there first.
          if (sd < HULL_WEAR.ventLipM) {
            const lip = Math.pow(1 - sd / HULL_WEAR.ventLipM, 1.5) * (y < v.y ? 1 : 0.25);
            const gate = 0.35 + 0.65 * smooth01((nMid - 0.3) / 0.4);
            c.weather(i, sd < 0.02 ? W_RUST_DARK : W_RUST, lip * gate * HULL_WEAR.ventLipStrength);
          }
        }
      }
      for (const v of nearExtras) {
        const sd = ventSignedDistance(v, zc, y);
        if (sd <= 0) {
          c.set(i, v === exhaust ? [0.02, 0.02, 0.02] : [0.06, 0.065, 0.068]);
          c.ao[i] = 0.22;
          h -= 2.1;
        } else if (v === exhaust && zc < v.z + 0.2 && zc > v.z - 2.6 && Math.abs(y - v.y) < 0.45) {
          // Soot staining around and aft of the exhaust outlet.
          const t = 1 - (v.z - zc) / 2.6;
          const fall = Math.max(0, 1 - Math.abs(y - v.y + 0.05) / 0.45);
          c.mix(i, SOOT, 0.55 * t * fall * (0.7 + nMid * 0.5));
          c.rough[i] = 0.75;
        }
      }
      // Outer bow torpedo shutters (Mündungsklappen): deep perimeter seam, bolted steel surround,
      // riveted flange and distinct weathered door panel matching Type VIIC bow plating.
      for (const door of nearDoors) {
        const dz = Math.abs(zc - door.centerZ);
        const dy = Math.abs(y - door.y);
        if (dy > door.halfH + 0.14) continue;
        const qz = dz - (door.halfLen - door.cornerR);
        const qy = dy - (door.halfH - door.cornerR);
        const sdf =
          Math.hypot(Math.max(0, qz), Math.max(0, qy)) +
          Math.min(0, Math.max(qz, qy)) -
          door.cornerR;

        if (sdf >= -0.022 && sdf <= 0.02) {
          // Deep dark watertight gap around the outer shutter door.
          c.scale(i, 0.2);
          c.ao[i] = 0.15;
          c.rough[i] = 0.92;
          h -= 2.3;
        } else if (sdf > 0.02 && sdf < 0.09) {
          // Bolted outer coaming surround ring with periodic perimeter bolts/rivets.
          const ringT = 1 - Math.abs(sdf - 0.052) / 0.038;
          h += 0.65 * Math.max(0, ringT);
          c.ao[i] = Math.min(c.ao[i]!, 0.74);
          // Perimeter rivets spaced ~0.11 m around the surround.
          const alongEdge = dz > door.halfLen - door.cornerR ? y : zc;
          const rivet = Math.pow(Math.max(0, Math.sin(alongEdge * 28.5)), 10);
          if (rivet > 0.3 && Math.abs(sdf - 0.052) < 0.022) {
            h += 0.75 * rivet;
            c.scale(i, 1.08);
            c.metal[i] = Math.max(c.metal[i]!, 0.35);
          }
          if (sdf > 0.075) c.ao[i] = Math.min(c.ao[i]!, 0.65);
        } else if (sdf < -0.022) {
          // Hinged shutter face: subtle weathered tonal separation, chamfered rim & stiffening seam.
          c.scale(i, 0.9);
          c.rough[i] = Math.max(0.42, c.rough[i]! - 0.04);
          if (sdf > -0.055) {
            // Crisp beveled door lip catching underwater light.
            h += 0.6;
            c.scale(i, 1.12);
            c.metal[i] = Math.max(c.metal[i]!, 0.25);
          }
          // Recessed horizontal stiffening seam across door mid-line + aft hinge strap rivets.
          if (Math.abs(y - door.y) < 0.015 && dz < door.halfLen - 0.08) {
            h -= 0.45;
            c.ao[i] = Math.min(c.ao[i]!, 0.8);
          }
          if (zc < door.aftZ + 0.14 && Math.abs(y - door.y) < door.halfH - 0.05) {
            h += 0.38;
            c.scale(i, 0.88);
            c.ao[i] = Math.min(c.ao[i]!, 0.78);
          }
        }
      }
      // Streaks running down from their sources.
      for (const s of nearStreaks) {
        const t = streakWeight(s, zc, y, nMid, mid);
        if (t > 0) c.weather(i, s.w, t);
      }
      // Under the deck edge: occlusion.
      if (y > deckY - 0.08) c.ao[i] = Math.min(c.ao[i]!, 0.85);
      // Dirt settles where water and air do not scour: seams, slot bevels, under the deck edge.
      const occluded = 1 - c.ao[i]!;
      if (!below && occluded > 0.05 && occluded < 0.6) {
        c.weather(i, W_GRIME, occluded * HULL_WEAR.grime * (0.6 + 0.6 * nMid));
      }
      c.height[i] = h;
    }
  }
}

/** Approximate Turm 0 skin girth (m): scales chips around the tower band. */
const TOWER_PERIMETER_M = 2 * (TOWER.baseFrontZ - TOWER.baseAftZ) + Math.PI * TOWER.baseHalfWidth;

function paintTower(c: Canvas, seed: number): void {
  const region = ATLAS.tower;
  const { x0, x1, y0, y1 } = regionPixels(region, c.size);
  const rng = createRng(seed);
  const { low, mid, fine } = noise();
  // Streak sources: under the rim, nav lights, rungs, grills, deflector (z, y on the skin).
  const sources: Array<{
    phi: number;
    top: number;
    length: number;
    width: number;
    color: Rgb;
    strength: number;
  }> = [];
  for (let k = 0; k < 70; k++) {
    sources.push({
      phi: rng() * Math.PI * 2,
      top: 4.84,
      length: 0.3 + rng() * 1.4,
      width: 0.01 + rng() * 0.03,
      color: rng() < 0.4 ? RUST : SALT,
      strength: 0.05 + rng() * 0.12,
    });
  }
  for (let k = 0; k < 40; k++) {
    sources.push({
      phi: rng() * Math.PI * 2,
      top: TOWER.sprayDeflectorY - 0.1,
      length: 0.2 + rng() * 0.9,
      width: 0.01 + rng() * 0.04,
      color: rng() < 0.5 ? RUST : SALT,
      strength: 0.05 + rng() * 0.12,
    });
  }
  const phiAtZ = (shape: PlanShape, z: number, starboard: boolean): number => {
    let lo = 0;
    let hi = Math.PI;
    for (let i = 0; i < 30; i++) {
      const m = (lo + hi) / 2;
      if (planPoint(shape, m).z > z) lo = m;
      else hi = m;
    }
    const a = (lo + hi) / 2;
    return starboard ? a : 2 * Math.PI - a;
  };
  for (const starboard of [true, false]) {
    sources.push({
      phi: phiAtZ(TOWER_LEVELS[2]!, 2.36, starboard),
      top: TOWER.sprayDeflectorY + 0.02,
      length: 0.95,
      width: 0.06,
      color: RUST,
      strength: 0.24,
    });
    sources.push({
      phi: phiAtZ(TOWER_LEVELS[2]!, 1.42, starboard),
      top: 4.5,
      length: 1.8,
      width: 0.12,
      color: [0.22, 0.22, 0.2],
      strength: 0.16,
    });
    sources.push({
      phi: phiAtZ(BULWARK_LEVELS[1]!, 0.75, starboard),
      top: 4.2,
      length: 1.1,
      width: 0.16,
      color: RUST,
      strength: 0.16,
    });
  }
  const verticalSeams = [0.09, 0.21, 0.34, 0.44, 0.56, 0.66, 0.79, 0.91];
  for (let px = x0; px < x1; px++) {
    const u = (px + 0.5) / c.size;
    const a = region.inv(u, 0)[0];
    const phi = Math.PI + a * 2 * Math.PI;
    const phiN = ((phi % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const near = sources.filter((s) => angularDistance(s.phi, phiN) < s.width * 0.6);
    for (let py = y0; py < y1; py++) {
      const i = py * c.size + px;
      const b = region.inv(0, (py + 0.5) / c.size)[1];
      const y = TOWER_UV_BASE_Y + b * TOWER_UV_HEIGHT_M;
      const nx = a * 220;
      const ny = b * 43;
      const nLow = sample(low, NOISE_N, nx * 0.4, ny * 0.4);
      const nMid = sample(mid, NOISE_N, nx * 1.5, ny * 1.5);
      const nFine = sample(fine, NOISE_N, nx * 5, ny * 5);
      c.set(i, UPPER);
      c.rough[i] = 0.58 + (nMid - 0.5) * 0.12;
      // Vertical rain/sea-spray streaks & weathered steel patina across the tower skin.
      const tStreak = sample(mid, NOISE_N, a * 175, y * 1.15);
      const tFine = sample(fine, NOISE_N, a * 420, y * 2.8);
      c.scale(
        i,
        0.94 + (tStreak - 0.5) * HULL_WEAR.rainWash + (tFine - 0.5) * 0.075 + (nLow - 0.5) * 0.09,
      );
      c.rough[i] = Math.min(0.9, Math.max(0.3, c.rough[i]! + (tStreak - 0.5) * 0.12));
      // Salt-faded lightening and spray haze on upper flanks & cheeks.
      if (y > TOWER.sprayDeflectorY + 0.15 && nLow > 0.5) {
        c.weather(i, W_SALT, (nLow - 0.5) * 0.24 * (0.6 + tStreak * 0.6));
      }
      // Worn primer along the spray deflector lip and upper rim.
      const atDeflector = Math.abs(y - TOWER.sprayDeflectorY) < 0.06;
      if ((atDeflector || y > 4.65) && nMid > 0.66 && nFine > 0.46) {
        c.weather(i, W_PRIMER, Math.min(1, (nMid - 0.66) * 2.5) * 0.64);
      }
      // Smooth `mid` unevenness (see paintHullBand: the `fine` field hatches in the normal map).
      let h = (sample(mid, NOISE_N, nx * 2, ny * 2) - 0.5) * 0.07;
      // Organic, patchy corrosion along the deck-to-tower weld flange (never a flat orange stripe).
      const deckY = deckYAt(1.5);
      if (y < deckY + 0.3) {
        const baseProximity = 1 - Math.max(0, y - deckY) / 0.3;
        const patch = smooth01((nMid * 0.6 + tStreak * 0.5 - 0.4) / 0.46);
        const rustT = baseProximity * baseProximity * patch * 0.62;
        c.weather(i, nFine > 0.38 ? W_RUST_DARK : W_RUST, rustT);
        c.ao[i] = Math.min(c.ao[i]!, 1 - baseProximity * 0.22);
      }
      // Paint chips where boots, lines and the sea hit: the rim, the deflector lip, the foot.
      const chipDensity =
        HULL_WEAR.chipBase +
        (atDeflector || y > 4.6 ? HULL_WEAR.chipDeckEdge : 0) +
        (y < deckY + 0.5 ? HULL_WEAR.chipStern : 0);
      const chip = chipAt(
        a * TOWER_PERIMETER_M,
        y,
        chipDensity * chipCluster(low, a * TOWER_PERIMETER_M, y),
        0.12,
        nFine,
        seed,
      );
      if (chip > 0) {
        if (chip < 0.5) c.weather(i, nMid > 0.32 ? W_RUST_DARK : W_STEEL, 0.9 - chip * 0.6);
        else c.weather(i, W_PRIMER, 0.85 * (1 - (chip - 0.5) * 1.6));
        h -= chip < 0.5 ? 0.35 : 0.12;
      }
      // Horizontal weld/lap plate seams.
      h += Math.max(0, 1 - Math.abs(y - TOWER.floorY) / 0.012) * 0.65;
      h += Math.max(0, 1 - Math.abs(y - (TOWER.sprayDeflectorY - 0.02)) / 0.012) * 0.6;
      h += Math.max(0, 1 - Math.abs(y - 4.18) / 0.01) * 0.45;
      // Vertical plate seams with fine rivet columns beside each seam.
      const rivetWave = Math.pow(Math.max(0, Math.sin(y * 38)), 8);
      for (const joint of verticalSeams) {
        const da = Math.abs(a - joint);
        if (da < 0.0012) {
          h -= 0.55;
          c.ao[i] = Math.min(c.ao[i]!, 0.82);
        } else if (Math.abs(da - 0.0032) < 0.0012 && rivetWave > 0.3) {
          h += 0.65 * rivetWave;
          c.ao[i] = Math.min(c.ao[i]!, 0.86);
        }
        // Rivet lines and lap joints weep rust in places.
        if (da < 0.004) {
          const gate = seamCorrosion(y * 1.4, joint * 31, mid);
          c.weather(i, W_RUST_DARK, gate * 0.45 * (1 - da / 0.004));
        }
      }
      // Shadow & rust staining under the spray deflector, where spray collects and dries.
      if (y < TOWER.sprayDeflectorY - 0.02 && y > TOWER.sprayDeflectorY - 0.28) {
        const k = (TOWER.sprayDeflectorY - 0.02 - y) / 0.26;
        c.ao[i] = Math.min(c.ao[i]!, 0.62 + k * 0.38);
        c.weather(i, W_RUST_LIGHT, (1 - k) * 0.2 * nMid);
      }
      for (const s of near) {
        if (y > s.top || y < s.top - s.length) continue;
        const along = (s.top - y) / s.length;
        const across = 1 - angularDistance(s.phi, phiN) / (s.width * 0.6);
        const w = s.color === RUST ? W_RUST : s.color === SALT ? W_SALT : W_GRIME;
        c.weather(
          i,
          w,
          HULL_WEAR.streakStrength * s.strength * across * (1 - along) * (0.6 + 0.8 * nMid),
        );
      }
      const occluded = 1 - c.ao[i]!;
      if (occluded > 0.05 && occluded < 0.6) {
        c.weather(i, W_GRIME, occluded * HULL_WEAR.grime * (0.6 + 0.6 * nMid));
      }
      c.height[i] = h;
    }
  }
}

function angularDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % (2 * Math.PI);
  return d > Math.PI ? 2 * Math.PI - d : d;
}

function paintGeneric(
  c: Canvas,
  region: AtlasRegion,
  base: Rgb,
  wear: number,
  seed: number,
  baseRoughness = 0.62,
  underwaterPatina = false,
): void {
  const { x0, x1, y0, y1 } = regionPixels(region, c.size);
  const { low, mid, fine } = noise();
  const off = seed * 13.7;
  const w = Math.max(1, x1 - x0);
  const hSpan = Math.max(1, y1 - y0);
  for (let py = y0; py < y1; py++) {
    const lv = (py - y0) / hSpan;
    for (let px = x0; px < x1; px++) {
      const lu = (px - x0) / w;
      const i = py * c.size + px;
      const nx = px * 0.09 + off;
      const ny = py * 0.09 + off;
      const nLow = sample(low, NOISE_N, nx * 0.2, ny * 0.2);
      const nMid = sample(mid, NOISE_N, nx, ny);
      const nFine = sample(fine, NOISE_N, nx * 3, ny * 3);
      // Discrete welded steel plate grid so appendages & fittings look fabricated, not flat plastic.
      const row = Math.floor(lv * 4);
      const col = Math.floor((lu * 3 + row * 0.35) % 3);
      const pVar = plateHash(row + seed * 7, col);
      c.set(i, base);
      const gStreak = sample(mid, NOISE_N, nx * 2.2, ny * 0.42);
      c.scale(
        i,
        0.92 + pVar * 0.055 + (gStreak - 0.5) * 0.12 + (nLow - 0.5) * 0.1 + (nFine - 0.5) * 0.055,
      );
      c.rough[i] = Math.min(
        0.92,
        Math.max(0.28, baseRoughness + (pVar - 0.5) * 0.08 + (nMid - 0.5) * 0.12),
      );
      if (underwaterPatina) {
        c.mix(i, [0.22, 0.26, 0.24], nLow * 0.2);
      }
      // Soft-edged corrosion patches on fittings (no hard-edged round blotches).
      const rustT = smooth01((nMid * nLow - (1 - wear)) / 0.06) * 0.55;
      if (rustT > 0) c.weather(i, nFine > 0.52 ? W_RUST_DARK : W_RUST, rustT);
      // Smooth `mid` unevenness (see paintHullBand: the `fine` field hatches in the normal map).
      let h = (sample(mid, NOISE_N, nx * 1.5, ny * 1.5) - 0.5) * 0.08;
      const fracV = (lv * 4) % 1;
      const fracU = (lu * 3 + row * 0.35) % 1;
      if (fracV < 0.018 || fracV > 0.982 || fracU < 0.016 || fracU > 0.984) {
        h += 0.52;
        c.ao[i] = Math.min(c.ao[i]!, 0.85);
      }
      c.height[i] = h;
    }
  }
}

function buildPaintAtlas(size: number): TextureSet {
  const c = new Canvas(size);
  paintHullBand(c, 'port', ATLAS.hullPort, 9601);
  paintHullBand(c, 'starboard', ATLAS.hullStarboard, 9602);
  paintTower(c, 9603);
  paintGeneric(c, ATLAS.genericPaint, UPPER, 0.05, 1, 0.62, false);
  paintGeneric(c, ATLAS.lowerHullPaint, LOWER, 0.11, 4, 0.52, true);
  paintGeneric(c, ATLAS.darkPaint, HATCH, 0.06, 2, 0.66, false);
  paintGeneric(c, ATLAS.weatheredPaint, UPPER, 0.12, 3, 0.64, false);
  return c.toSet((size / 512) * 1.35);
}

// ---------------------------------------------------------------------------
// Wooden deck (tiling: 2 m across x 4 m along). Black Teerfirnis preservative,
// weathered to charcoal with a brown tinge; walkways worn lighter and browner.
// ---------------------------------------------------------------------------

const PLANKS_ACROSS = 14;

function buildWood(size: number): TextureSet {
  const c = new Canvas(size);
  const { low, mid, fine } = noise();
  const rng = createRng(1941);
  const joints: number[][] = [];
  for (let p = 0; p < PLANKS_ACROSS; p++) joints.push([rng(), (rng() + 0.5) % 1]);
  const tone = Array.from({ length: PLANKS_ACROSS * 2 }, () => 0.85 + rng() * 0.3);
  const base = srgb(PAINT.blackPreservative);
  const weatheredTeak: Rgb = [0.39, 0.36, 0.31];
  const saltDriftwood: Rgb = [0.54, 0.53, 0.49];
  for (let py = 0; py < size; py++) {
    const v = py / size;
    for (let px = 0; px < size; px++) {
      const u = px / size;
      const i = py * size + px;
      const pu = u * PLANKS_ACROSS;
      const plank = Math.floor(pu);
      const f = pu - plank;
      const [j0, j1] = joints[plank]!;
      const segment = v < j0! || v >= j1! ? 0 : 1;
      const dj = Math.min(
        Math.abs(v - j0!),
        Math.abs(v - j1!),
        1 - Math.abs(v - j0!),
        1 - Math.abs(v - j1!),
      );
      // Open drainage gaps between the slats (the casing floods through them).
      const gap = f < 0.03 || f > 0.97;
      // Longitudinal wood grain fibers running strictly along plank length (v axis).
      const fiber = sample(fine, NOISE_N, u * 256 + plank * 17.3, v * 12);
      const streak = sample(mid, NOISE_N, u * 72 + plank * 5.7, v * 3.5);
      const wear = sample(low, NOISE_N, u * 10, v * 5);
      // Foot-traffic wear lightens central walkway planks; outer margins stay damper/darker.
      const centerWalk = Math.max(0, 1 - Math.abs(u - 0.5) * 2.1);
      c.set(i, base);
      c.mix(i, weatheredTeak, 0.34 + wear * 0.36 + centerWalk * 0.18);
      c.scale(i, tone[plank * 2 + segment]! * (0.84 + fiber * 0.26 + (streak - 0.5) * 0.24));
      // Salt-bleached silver-grey driftwood ridges along sun- and spray-exposed fibers.
      if (wear > 0.5 && fiber > 0.5) {
        c.mix(i, saltDriftwood, Math.min(0.58, (wear - 0.5) * 1.1 * (0.55 + fiber * 0.55)));
      }
      c.rough[i] = 0.72 + fiber * 0.14 - centerWalk * 0.04;
      let h = 0.6 + (fiber - 0.5) * 0.34 + (streak - 0.5) * 0.12;
      // Rounded plank edges, caulked gaps and staggered butt joints.
      const edge = Math.min(f, 1 - f);
      if (edge < 0.1) h -= (0.1 - edge) * 6;
      if (gap) {
        c.set(i, [0.055, 0.052, 0.048]);
        c.ao[i] = 0.28;
        c.rough[i] = 0.94;
        h = -1;
      }
      if (dj < 0.003) {
        c.scale(i, 0.42);
        h -= 0.6;
      }
      c.height[i] = h;
    }
  }
  // Weathered timber is porous: it darkens more than paint when wet (hull wetness shader).
  c.mask.fill(WOOD_POROSITY);
  return c.toSet(size / 256);
}

// ---------------------------------------------------------------------------
// Fittings palette and paint micro detail.
// ---------------------------------------------------------------------------

function buildPalette(size: number): TextureSet {
  const c = new Canvas(size);
  const { mid, fine } = noise();
  const cell = size / PALETTE_GRID;
  const byCell = new Map(Object.entries(SWATCHES).map(([name, s]) => [s.cell, { name, ...s }]));
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const i = py * size + px;
      const cellIdx = Math.floor(py / cell) * PALETTE_GRID + Math.floor(px / cell);
      const s = byCell.get(cellIdx);
      const lx = (px % cell) / cell;
      const ly = (py % cell) / cell;
      const n = sample(fine, NOISE_N, px * 0.7, py * 0.7);
      const nMid = sample(mid, NOISE_N, px * 0.35, py * 0.35);
      if (!s) {
        c.set(i, [0.5, 0.5, 0.5]);
        continue;
      }
      c.set(i, srgb(s.color as [number, number, number]));
      c.scale(i, 0.92 + n * 0.14);
      c.rough[i] = Math.min(1, Math.max(0.05, s.roughness + (n - 0.5) * 0.1));
      c.metal[i] = s.metallic;

      let h = (n - 0.5) * 0.18;
      if (s.name === 'gratingDark') {
        // Real perforated steel grating holes with dark AO recess (Wintergarten deck & vents).
        const gx = ((lx * 6) % 1) - 0.5;
        const gy = ((ly * 6) % 1) - 0.5;
        const hole = Math.hypot(gx, gy) < 0.28;
        if (hole) {
          c.scale(i, 0.22);
          c.ao[i] = 0.25;
          c.rough[i] = 0.92;
          h = -1.1;
        } else {
          h = 0.45 + (n - 0.5) * 0.15;
        }
      } else if (s.name === 'bronze' || s.name === 'brass') {
        // Sea-dulled brushed marine bronze with subtle oxidation mottling.
        const brush = sample(fine, NOISE_N, px * 0.25, py * 2.2);
        c.scale(i, 0.94 + brush * 0.12);
        c.mix(i, [0.22, 0.24, 0.18], Math.max(0, nMid - 0.62) * 0.45);
        c.rough[i] = Math.min(0.82, s.roughness + (nMid - 0.5) * 0.16);
        h = (brush - 0.5) * 0.32;
      } else if (s.name === 'propellerBronze') {
        // Aged screw bronze: tarnish clouds, verdigris blooms, salt specks and pitting. Sampled
        // finer than the cell so the propeller UV spread shows several patches per blade.
        const cloud = sample(mid, NOISE_N, px * 2.4, py * 2.4);
        const bloom = sample(fine, NOISE_N, px * 0.9 + 97, py * 0.9 + 41);
        const streak = sample(fine, NOISE_N, px * 0.4, py * 2.6);
        c.weather(i, W_BRONZE_TARNISH, 0.2 + Math.max(0, cloud - 0.4) * 2.2);
        c.weather(i, W_VERDIGRIS, Math.max(0, bloom - 0.52) * 2.8);
        c.scale(i, 0.86 + streak * 0.2);
        if (n > 0.86) c.weather(i, W_SALT, (n - 0.86) * 4);
        c.ao[i] = 0.82 + cloud * 0.18;
        h = (streak - 0.5) * 0.3 - Math.max(0, n - 0.8) * 1.2;
      } else if (s.name === 'gunSteel' || s.name === 'bareSteel' || s.name === 'periscopeSteel') {
        const brush = sample(fine, NOISE_N, px * 0.3, py * 1.9);
        h = (brush - 0.5) * 0.28;
      } else if (s.name === 'benchWood' || s.name === 'darkWood') {
        const grain = sample(fine, NOISE_N, px * 2.4, py * 0.35);
        c.scale(i, 0.88 + grain * 0.22);
        h = (grain - 0.5) * 0.45;
      } else if (s.name === 'rustySteel') {
        c.mix(i, RUST, nMid * 0.45);
        h = (n - 0.5) * 0.65;
      } else if (s.name === 'wireRope') {
        const twist = Math.sin((lx + ly) * Math.PI * 16);
        h = twist * 0.35;
      }
      c.height[i] = h;
    }
  }
  return c.toSet(size / 256);
}

/** Babylon detail map: R albedo, G normal Y, B roughness, A normal X (0.5 = neutral). */
function buildDetail(size: number): { size: number; data: Uint8Array } {
  // Two octaves only: a 2-texel top octave survives anisotropic filtering at grazing angles
  // and, tiled 32x, reads as diagonal moire hatching across the hull.
  const field = generateTileableHeightField(size, 777, 2, 32);
  const pits = generateTileableHeightField(size, 778, 2, 64);
  const scratches = scratchField(size, 779);
  const data = new Uint8Array(size * size * 4);
  const h = (x: number, y: number): number => {
    const k = ((y + size) % size) * size + ((x + size) % size);
    return field[k]! * 0.7 + (pits[k]! > 0.8 ? -(pits[k]! - 0.8) * 3 : 0) - scratches[k]! * 0.5;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const dx = (h(x + 1, y) - h(x - 1, y)) * 1.6;
      const dy = (h(x, y + 1) - h(x, y - 1)) * 1.6;
      const scratch = scratches[y * size + x]!;
      // A scratch scatters light (paler) and breaks the satin paint film (rougher).
      data[i] = byte(0.5 + (field[y * size + x]! - 0.5) * 0.25 + scratch * 0.16);
      data[i + 1] = byte(0.5 - dy * 0.5);
      data[i + 2] = byte(0.5 + (field[y * size + x]! - 0.5) * 0.3 + scratch * 0.12);
      data[i + 3] = byte(0.5 - dx * 0.5);
    }
  }
  return { size, data };
}

/**
 * Tileable micro-scratches (0..1) for the detail map: short, thin, mostly horizontal strokes
 * (lines, boots and gear dragged along the casing), varied in length and depth.
 */
function scratchField(size: number, seed: number): Float32Array {
  const out = new Float32Array(size * size);
  const rng = createRng(seed);
  const count = Math.round(size * 0.3);
  for (let k = 0; k < count; k++) {
    const angle = (rng() - 0.5) * 0.9 + (rng() < 0.15 ? Math.PI / 2 : 0);
    const length = size * (0.04 + rng() * 0.14);
    const depth = 0.35 + rng() * 0.65;
    const x0 = rng() * size;
    const y0 = rng() * size;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    for (let t = 0; t < length; t += 0.5) {
      const fade = Math.sin((t / length) * Math.PI);
      const px = ((Math.round(x0 + dx * t) % size) + size) % size;
      const py = ((Math.round(y0 + dy * t) % size) + size) % size;
      const idx = py * size + px;
      out[idx] = Math.max(out[idx]!, depth * fade);
    }
  }
  return out;
}

const cache = new Map<number, UboatTextures>();

/** Generates (or returns cached) textures; `paintSize` is the atlas edge (power of two). */
export function generateUboatTextures(paintSize: number, useCache = true): UboatTextures {
  if (useCache) {
    const hit = cache.get(paintSize);
    if (hit) return hit;
  }
  const textures: UboatTextures = {
    paint: buildPaintAtlas(paintSize),
    wood: buildWood(Math.max(256, paintSize / 2)),
    palette: buildPalette(paintSize >= 512 ? 256 : 128),
    detail: buildDetail(256),
  };
  if (useCache) cache.set(paintSize, textures);
  return textures;
}
