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
import { halfSection } from './hullGeometry.ts';
import { planPoint, TOWER_LEVELS, BULWARK_LEVELS, type PlanShape } from './towerGeometry.ts';
import {
  ANCHOR,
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
const LOWER = srgb(PAINT.schiffsboden3Grau);
const RUST = srgb(PAINT.rust);
const RUST_LIGHT = srgb(PAINT.rustLight);
const SALT = srgb(PAINT.salt);
const SOOT = srgb(PAINT.soot);
const HATCH = srgb(PAINT.hatchBlack);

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
      orm[i * 4 + 3] = 255;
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

function hullStreaks(side: Side, rng: () => number): Streak[] {
  const streaks: Streak[] = [];
  for (const v of vents()) {
    if (v.side !== side || v.y < 0.05) continue;
    const roll = rng();
    if (roll < 0.33) {
      streaks.push({
        z: v.z + (rng() - 0.5) * v.length * 0.3,
        top: v.y - v.height / 2,
        length: 0.25 + rng() * 1.0,
        halfWidth: v.length * (0.15 + rng() * 0.2),
        color: RUST,
        strength: 0.18 + rng() * 0.25,
        rough: 0.82,
      });
    } else if (roll < 0.7) {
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
    const rust = rng() < 0.18;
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
  return streaks.sort((a, b) => a.z - b.z);
}

/** Superellipse distance (<1 inside); cheap early-out far from the vent. */
function insideVent(v: Vent, z: number, y: number): number {
  const dz = Math.abs((z - v.z) / (v.length / 2));
  const dy = Math.abs((y - v.y) / (v.height / 2));
  if (dz > 1.3 || dy > 1.3) return 9;
  if (v.shape === 'round') return dz * dz + dy * dy;
  return Math.pow(dz, 3.2) + Math.pow(dy, 3.2);
}

const PLATE_SEAMS_Y = [-3.2, -1.9, -0.55, 0.78];

function paintHullBand(c: Canvas, side: Side, region: AtlasRegion, seed: number): void {
  const { x0, x1, y0, y1 } = regionPixels(region, c.size);
  const rows = y1 - y0;
  const rng = createRng(seed);
  const { low, mid, fine } = noise();
  const sideVents = vents().filter((v) => v.side === side);
  const streaks = hullStreaks(side, rng);
  const exhaustY = deckYAt(EXHAUST_Z) - EXHAUST.offsetBelowDeck;
  const exhaust: Vent = {
    side,
    z: EXHAUST_Z,
    y: exhaustY,
    length: EXHAUST.length,
    height: EXHAUST.height,
    shape: 'oval',
  };
  const extras: Vent[] = [exhaust];
  if (side === ANCHOR.side)
    extras.push({ side, z: ANCHOR.z, y: ANCHOR.y, length: 0.95, height: 0.75, shape: 'oval' });
  const doors: Vent[] = [
    { side, z: 29.95, y: -1.35, length: 1.05, height: 0.58, shape: 'oval' },
    { side, z: 29.75, y: -2.55, length: 1.0, height: 0.55, shape: 'oval' },
  ];
  const drain = DRAINAGE_AREA[side];
  let si = 0;
  for (let px = x0; px < x1; px++) {
    const u = (px + 0.5) / c.size;
    const z = STERN_TIP_Z + region.inv(u, 0)[0] * TYPE_VIIC_DIMENSIONS.lengthOverallM;
    const zc = Math.min(HULL_BOW_STATION_Z, Math.max(HULL_STERN_STATION_Z, z));
    const heights = columnHeights(side, zc, region, c.size, y0, rows);
    const deckY = deckYAt(zc);
    const nearVents = sideVents.filter((v) => Math.abs(v.z - zc) < v.length / 2 + 0.03);
    while (si < streaks.length && streaks[si]!.z < zc - 0.2) si++;
    const nearStreaks: Streak[] = [];
    for (let k = si; k < streaks.length && streaks[k]!.z < zc + 0.2; k++) {
      if (Math.abs(streaks[k]!.z - zc) < streaks[k]!.halfWidth) nearStreaks.push(streaks[k]!);
    }
    const inDrain = zc >= drain.aftZ && zc <= drain.foreZ;
    const nearExtras = extras.filter((v) => zc < v.z + v.length && zc > v.z - 2.7);
    const nearDoors = doors.filter((v) => Math.abs(zc - v.z) < v.length / 2 + 0.02);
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
      // Paint split on the design waterline (no boot-topping), slightly irregular edge.
      const split = 0.004 * Math.sin(zc * 9.1) + (nMid - 0.5) * 0.012;
      const below = y < split;
      c.set(i, below ? LOWER : UPPER);
      c.scale(i, 0.95 + nLow * 0.09 + (nFine - 0.5) * 0.03);
      c.rough[i] = (below ? 0.72 : 0.6) + (nMid - 0.5) * 0.1;
      // Sun-faded upper surfaces, slightly lighter.
      if (y > deckY - 0.5) c.scale(i, 1.0 + 0.04 * Math.min(1, (y - deckY + 0.5) / 0.5));
      // Scum lines at the usual trims, faint.
      const scum =
        Math.max(0, 1 - Math.abs(y - 0.015) / 0.035) * 0.22 +
        Math.max(0, 1 - Math.abs(y - 0.2) / 0.02) * 0.08;
      c.mix(i, [0.24, 0.22, 0.18], scum * (0.6 + nMid * 0.8));
      // Below the waterline: anti-fouling mottling and faint growth near the waterline.
      if (below) {
        c.mix(i, [0.17, 0.2, 0.18], Math.max(0, 1 - (split - y) / 0.6) * 0.18 * nLow);
      }
      // Paint wear at the bow near the waterline (restrained).
      if (zc > 27 && Math.abs(y - 0.1) < 0.6 && nMid > 0.72) {
        c.mix(i, [0.55, 0.56, 0.55], (nMid - 0.72) * 2.2);
        c.rough[i] = 0.55;
      }
      // Plate seams (welded beads): horizontal strakes and staggered butts.
      let h = (nFine - 0.5) * 0.15;
      for (const sy of PLATE_SEAMS_Y) h += Math.max(0, 1 - Math.abs(y - sy) / 0.012) * 0.6;
      const strake = y < -1.9 ? 0 : y < -0.55 ? 1 : y < 0.78 ? 2 : 3;
      const butt = (((zc + strake * 1.4) % 3.05) + 3.05) % 3.05;
      if (butt < 0.012 || butt > 3.038) h += 0.5;
      // Drainage area: dark free-flooding interior.
      if (inDrain && y > DRAINAGE_AREA.bottomY - 0.005 && y < DRAINAGE_AREA.topY + 0.005) {
        c.scale(i, 0.3);
        c.ao[i] = 0.35;
        c.rough[i] = 0.85;
        h -= 1.5;
      }
      // Vents, outlets, anchor pocket: dark holes with a slightly raised lip.
      for (const v of nearVents) {
        const d = insideVent(v, zc, y);
        if (d < 1) {
          c.set(i, [0.025, 0.027, 0.028]);
          c.ao[i] = 0.15;
          c.rough[i] = 0.9;
          h -= 2;
        } else if (d < 1.6) h += 0.6 * (1.6 - d);
      }
      for (const v of nearExtras) {
        const d = insideVent(v, zc, y);
        if (d < 1) {
          c.set(i, v === exhaust ? [0.02, 0.02, 0.02] : [0.06, 0.065, 0.068]);
          c.ao[i] = 0.25;
          h -= 2;
        } else if (v === exhaust && zc < v.z + 0.2 && zc > v.z - 2.6 && Math.abs(y - v.y) < 0.45) {
          // Soot staining around and aft of the exhaust outlet.
          const t = 1 - (v.z - zc) / 2.6;
          const fall = Math.max(0, 1 - Math.abs(y - v.y + 0.05) / 0.45);
          c.mix(i, SOOT, 0.55 * t * fall * (0.7 + nMid * 0.5));
          c.rough[i] = 0.75;
        }
      }
      for (const v of nearDoors) {
        const d = insideVent(v, zc, y);
        if (d > 0.88 && d < 1.0) {
          h -= 0.8;
          c.scale(i, 0.6);
        }
      }
      // Streaks running down from their sources.
      for (const s of nearStreaks) {
        if (y > s.top || y < s.top - s.length) continue;
        const along = (s.top - y) / s.length;
        const across = 1 - Math.abs(zc - s.z) / s.halfWidth;
        const t = s.strength * Math.pow(across, 0.7) * (1 - along) * (0.6 + 0.8 * nMid);
        c.mix(i, s.color, t);
        c.rough[i] = c.rough[i]! + (s.rough - c.rough[i]!) * Math.min(1, t * 2);
      }
      // Under the deck edge: occlusion.
      if (y > deckY - 0.08) c.ao[i] = Math.min(c.ao[i]!, 0.85);
      c.height[i] = h;
    }
  }
}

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
      color: rng() < 0.25 ? RUST : SALT,
      strength: 0.05 + rng() * 0.12,
    });
  }
  for (let k = 0; k < 40; k++) {
    sources.push({
      phi: rng() * Math.PI * 2,
      top: TOWER.sprayDeflectorY - 0.1,
      length: 0.2 + rng() * 0.9,
      width: 0.01 + rng() * 0.04,
      color: rng() < 0.35 ? RUST : SALT,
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
      c.scale(i, 0.92 + nLow * 0.14 + (nFine - 0.5) * 0.04);
      // Subtle salt-faded lightening on the upper flanks (matches weathered Atlantic grey).
      if (y > TOWER.sprayDeflectorY + 0.2 && nLow > 0.55) {
        c.mix(i, SALT, (nLow - 0.55) * 0.18);
      }
      c.rough[i] = 0.62 + (nMid - 0.5) * 0.12;
      let h = (nFine - 0.5) * 0.16;
      // Rust along the deck-to-tower weld flange where seawater pools.
      const deckY = deckYAt(1.5);
      if (y < deckY + 0.32) {
        const t = (1 - Math.max(0, y - deckY) / 0.32) * (0.35 + nMid * 0.55);
        c.mix(i, RUST, t * 0.7);
        c.rough[i] = 0.84;
        c.ao[i] = 0.74;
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
      }
      // Shadow & slight rust staining under the spray deflector.
      if (y < TOWER.sprayDeflectorY - 0.02 && y > TOWER.sprayDeflectorY - 0.28) {
        const k = (TOWER.sprayDeflectorY - 0.02 - y) / 0.26;
        c.ao[i] = Math.min(c.ao[i]!, 0.62 + k * 0.38);
        c.mix(i, RUST, (1 - k) * 0.14 * nMid);
      }
      for (const s of near) {
        if (y > s.top || y < s.top - s.length) continue;
        const along = (s.top - y) / s.length;
        const across = 1 - angularDistance(s.phi, phiN) / (s.width * 0.6);
        c.mix(i, s.color, s.strength * across * (1 - along) * (0.6 + 0.8 * nMid));
      }
      c.height[i] = h;
    }
  }
}

function angularDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % (2 * Math.PI);
  return d > Math.PI ? 2 * Math.PI - d : d;
}

function paintGeneric(c: Canvas, region: AtlasRegion, base: Rgb, wear: number, seed: number): void {
  const { x0, x1, y0, y1 } = regionPixels(region, c.size);
  const { low, mid, fine } = noise();
  const off = seed * 13.7;
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const i = py * c.size + px;
      const nx = px * 0.09 + off;
      const ny = py * 0.09 + off;
      const nLow = sample(low, NOISE_N, nx * 0.2, ny * 0.2);
      const nMid = sample(mid, NOISE_N, nx, ny);
      const nFine = sample(fine, NOISE_N, nx * 3, ny * 3);
      c.set(i, base);
      c.scale(i, 0.94 + nLow * 0.1 + (nFine - 0.5) * 0.04);
      c.rough[i] = 0.62 + (nMid - 0.5) * 0.12;
      if (nMid * nLow > 1 - wear) {
        c.mix(i, RUST, 0.5);
        c.rough[i] = 0.85;
      }
      c.height[i] = (nFine - 0.5) * 0.2;
    }
  }
}

function buildPaintAtlas(size: number): TextureSet {
  const c = new Canvas(size);
  paintHullBand(c, 'port', ATLAS.hullPort, 9601);
  paintHullBand(c, 'starboard', ATLAS.hullStarboard, 9602);
  paintTower(c, 9603);
  paintGeneric(c, ATLAS.genericPaint, UPPER, 0.04, 1);
  paintGeneric(c, ATLAS.darkPaint, HATCH, 0.06, 2);
  paintGeneric(c, ATLAS.weatheredPaint, UPPER, 0.1, 3);
  return c.toSet(size / 512);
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
  const brown: Rgb = [0.3, 0.22, 0.15];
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
      const gap = f < 0.045 || f > 0.955;
      const grain = sample(fine, NOISE_N, u * 4 * 64, v * 64);
      const streak = sample(mid, NOISE_N, u * 2 * 16 + plank * 3.1, v * 4);
      const wear = sample(low, NOISE_N, u * 8, v * 8);
      c.set(i, base);
      c.mix(i, brown, 0.3 + wear * 0.55);
      c.scale(i, tone[plank * 2 + segment]! * (0.85 + grain * 0.3 + (streak - 0.5) * 0.2));
      // Salt bleaching in small patches.
      if (wear > 0.72 && grain > 0.6) c.mix(i, [0.5, 0.48, 0.44], (wear - 0.72) * 1.4);
      c.rough[i] = 0.78 + grain * 0.12;
      let h = 0.6 + (grain - 0.5) * 0.25;
      // Rounded plank edges, gaps and butt joints.
      const edge = Math.min(f, 1 - f);
      if (edge < 0.1) h -= (0.1 - edge) * 6;
      if (gap) {
        c.set(i, [0.02, 0.02, 0.018]);
        c.ao[i] = 0.2;
        c.rough[i] = 0.95;
        h = -1;
      }
      if (dj < 0.003) {
        c.scale(i, 0.35);
        h -= 0.6;
      }
      // Characteristic Type VIIC casing flooding slots/grating strips along outer planks & centreline.
      const slotZ = (v * 6) % 1;
      const inOuterSlotBand = plank === 1 || plank === 2 || plank === 11 || plank === 12;
      const inCenterSlotBand = plank === 6 || plank === 7;
      if (
        (inOuterSlotBand && slotZ > 0.16 && slotZ < 0.84 && edge > 0.12 && edge < 0.36) ||
        (inCenterSlotBand && slotZ > 0.28 && slotZ < 0.72 && edge > 0.22)
      ) {
        c.set(i, [0.022, 0.022, 0.02]);
        c.ao[i] = 0.18;
        c.rough[i] = 0.92;
        h = -1.2;
      }
      c.height[i] = h;
    }
  }
  return c.toSet(size / 256);
}

// ---------------------------------------------------------------------------
// Fittings palette and paint micro detail.
// ---------------------------------------------------------------------------

function buildPalette(size: number): TextureSet {
  const c = new Canvas(size);
  const { fine } = noise();
  const cell = size / PALETTE_GRID;
  const byCell = new Map(Object.values(SWATCHES).map((s) => [s.cell, s]));
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const i = py * size + px;
      const s = byCell.get(Math.floor(py / cell) * PALETTE_GRID + Math.floor(px / cell));
      const n = sample(fine, NOISE_N, px * 0.7, py * 0.7);
      if (!s) {
        c.set(i, [0.5, 0.5, 0.5]);
        continue;
      }
      c.set(i, srgb(s.color as [number, number, number]));
      c.scale(i, 0.94 + n * 0.12);
      c.rough[i] = Math.min(1, s.roughness + (n - 0.5) * 0.08);
      c.metal[i] = s.metallic;
    }
  }
  return c.toSet(0);
}

/** Babylon detail map: R albedo, G normal Y, B roughness, A normal X (0.5 = neutral). */
function buildDetail(size: number): { size: number; data: Uint8Array } {
  const field = generateTileableHeightField(size, 777, 3, 32);
  const pits = generateTileableHeightField(size, 778, 2, 64);
  const data = new Uint8Array(size * size * 4);
  const h = (x: number, y: number): number => {
    const k = ((y + size) % size) * size + ((x + size) % size);
    return field[k]! * 0.7 + (pits[k]! > 0.8 ? -(pits[k]! - 0.8) * 3 : 0);
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const dx = (h(x + 1, y) - h(x - 1, y)) * 2.5;
      const dy = (h(x, y + 1) - h(x, y - 1)) * 2.5;
      data[i] = byte(0.5 + (field[y * size + x]! - 0.5) * 0.25);
      data[i + 1] = byte(0.5 - dy * 0.5);
      data[i + 2] = byte(0.5 + (field[y * size + x]! - 0.5) * 0.3);
      data[i + 3] = byte(0.5 - dx * 0.5);
    }
  }
  return { size, data };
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
    palette: buildPalette(128),
    detail: buildDetail(256),
  };
  if (useCache) cache.set(paintSize, textures);
  return textures;
}
