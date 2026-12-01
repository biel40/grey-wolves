import { clamp } from '../../simulation/math.ts';
import { generateTileableHeightField, heightFieldToNormalMap } from '../proceduralTextures.ts';
import {
  DESTROYER_PALETTE_COLS,
  DESTROYER_PALETTE_ROWS,
  DESTROYER_SWATCHES,
} from './destroyerGeometry.ts';
import {
  getMerchantTextures,
  type MerchantDetailTexture,
  type MerchantScorchTexture,
  type MerchantTextureLayer,
} from './merchantTextures.ts';

export interface DestroyerTextureBundle {
  readonly hull: MerchantTextureLayer;
  readonly superstructure: MerchantTextureLayer;
  readonly deck: MerchantTextureLayer;
  readonly palette: MerchantTextureLayer;
  readonly damage: MerchantTextureLayer;
  readonly detail: MerchantDetailTexture;
  readonly scorch: MerchantScorchTexture;
}

const bundleCache = new Map<number, DestroyerTextureBundle>();

const NOISE_N = 256;
const NOISE_MASK = NOISE_N - 1;
let noiseCache: {
  low: Float32Array;
  mid: Float32Array;
  fine: Float32Array;
  rust: Float32Array;
} | null = null;

function getNoise() {
  noiseCache ??= {
    low: generateTileableHeightField(NOISE_N, 1936, 4, 4),
    mid: generateTileableHeightField(NOISE_N, 1937, 4, 12),
    fine: generateTileableHeightField(NOISE_N, 1938, 3, 40),
    rust: generateTileableHeightField(NOISE_N, 1939, 4, 16),
  };
  return noiseCache;
}

function sampleNoise(field: Float32Array, u: number, v: number, repeatU = 1, repeatV = 1): number {
  const x = ((((u * repeatU) % 1) + 1) % 1) * NOISE_N;
  const y = ((((v * repeatV) % 1) + 1) % 1) * NOISE_N;
  const x0 = Math.floor(x) & NOISE_MASK;
  const y0 = Math.floor(y) & NOISE_MASK;
  const x1 = (x0 + 1) & NOISE_MASK;
  const y1 = (y0 + 1) & NOISE_MASK;
  const tx = x - Math.floor(x);
  const ty = y - Math.floor(y);
  const r0 = y0 * NOISE_N;
  const r1 = y1 * NOISE_N;
  const a = field[r0 + x0] ?? 0.5;
  const b = field[r0 + x1] ?? 0.5;
  const c = field[r1 + x0] ?? 0.5;
  const d = field[r1 + x1] ?? 0.5;
  return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
}

function hash2(ix: number, iy: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 5x7 crisp bitmap stencils for painting the historical pennant number ("H31") on the bow. */
const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
};

function samplePennantMask(u: number, v: number): number {
  // Hull UV: u = (z + 49.25) / 98.5 (bow ~ 0.65..1.0), v = (y + 3.8) / 9.4 (waterline v = 0.404).
  // Place "H31" on the forecastle hull side just forward of the break (z ~ +22..+31 m -> u ~ 0.72..0.81).
  const u0 = 0.725;
  const u1 = 0.805;
  const v0 = 0.52;
  const v1 = 0.74;
  if (u < u0 || u > u1 || v < v0 || v > v1) return 0;

  const text = 'H31';
  const charCount = text.length;
  const lu = (u - u0) / (u1 - u0);
  // Flip V because texture v=0 is keel and v=1 is deck, so glyph top is near v1.
  const lv = 1 - (v - v0) / (v1 - v0);
  const slot = lu * charCount;
  const ci = Math.floor(slot);
  const ch = text[ci];
  const glyph = ch ? GLYPHS[ch] : undefined;
  if (!glyph) return 0;
  const inCharU = slot - ci;
  if (inCharU < 0.08 || inCharU > 0.9) return 0;
  const gx = Math.min(4, Math.floor(((inCharU - 0.08) / 0.82) * 5));
  const gy = Math.min(6, Math.floor(lv * 7));
  return glyph[gy]?.[gx] === '1' ? 1 : 0;
}

/**
 * Generates deterministic offline PBR textures for the Royal Navy G-class destroyer:
 * - hull: Admiralty 507B/507C Home Fleet grey topsides, dark red-oxide anti-fouling,
 *   black boot-topping with Atlantic salt crust & algae, riveted plate strakes, porthole
 *   rows, rust streaks and historical bow pennant number H31.
 * - superstructure: weathered Admiralty grey riveted steel bulkheads & rain streaks.
 * - deck: Royal Navy dark blue-grey corticine / non-slip steel deck plating.
 * - palette: 8x4 PBR swatch atlas for guns, funnels, boats, bronze screws and fittings.
 * Reuses shared damage, micro-detail and blast-scorch layers from `getMerchantTextures`.
 */
export function getDestroyerTextures(size: number): DestroyerTextureBundle {
  const cached = bundleCache.get(size);
  if (cached) return cached;

  const shared = getMerchantTextures(size);
  const subSize = Math.max(64, Math.min(512, size));
  const smallSize = Math.max(64, Math.min(256, size));

  const bundle: DestroyerTextureBundle = {
    hull: buildHullTextures(size),
    superstructure: buildSuperstructureTextures(subSize),
    deck: buildDeckTextures(subSize),
    palette: buildPaletteTextures(smallSize),
    damage: shared.damage,
    detail: shared.detail,
    scorch: shared.scorch,
  };
  bundleCache.set(size, bundle);
  return bundle;
}

function buildHullTextures(size: number): MerchantTextureLayer {
  const n = getNoise();
  const albedo = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);

  // Waterline sits at y = 0 -> v = 3.8 / 9.4 = 0.404.
  const wlV = 3.8 / 9.4;

  for (let py = 0; py < size; py++) {
    const v = (py + 0.5) / size;
    const plateRow = Math.floor(v * 14);
    const rowFrac = (v * 14) % 1;
    const rowSeam = rowFrac < 0.045 || rowFrac > 0.955 ? 1 : 0;

    for (let px = 0; px < size; px++) {
      const u = (px + 0.5) / size;
      const stagger = (plateRow & 1) * 0.5;
      const plateCol = Math.floor(u * 28 + stagger);
      const colFrac = (u * 28 + stagger) % 1;
      const colSeam = colFrac < 0.032 || colFrac > 0.968 ? 1 : 0;
      const seam = Math.max(rowSeam, colSeam);

      const plateVar = (hash2(plateCol, plateRow) - 0.5) * 9;
      const lo = sampleNoise(n.low, u, v, 3, 2);
      const md = sampleNoise(n.mid, u, v, 8, 4);
      const fn = sampleNoise(n.fine, u, v, 20, 10);
      const rs = sampleNoise(n.rust, u, v, 10, 4);

      // Base hull paint zones: anti-fouling red below WL, dark boot-top at WL, Admiralty 507B/C grey above.
      let r = 122 + plateVar + (lo - 0.5) * 14 + (md - 0.5) * 8;
      let g = 131 + plateVar + (lo - 0.5) * 14 + (md - 0.5) * 8;
      let b = 138 + plateVar + (lo - 0.5) * 14 + (md - 0.5) * 8;
      let rough = 0.62 + (md - 0.5) * 0.14;
      let metal = 0.2;
      let ao = seam ? 0.78 : 0.96;
      let h = 0.52 + (fn - 0.5) * 0.06 - seam * 0.22;

      const bootLo = wlV - 0.06;
      const bootHi = wlV + 0.035;
      if (v < bootLo) {
        // Dark anti-fouling red oxide underwater hull.
        r = 102 + plateVar * 0.6 + (lo - 0.5) * 16;
        g = 38 + (lo - 0.5) * 10;
        b = 33 + (lo - 0.5) * 8;
        rough = 0.72;
        metal = 0.08;
      } else if (v <= bootHi) {
        // Dark charcoal boot-topping with Atlantic salt/algae waterline crust.
        const saltBand = Math.exp(-Math.pow((v - (wlV + 0.015)) / 0.018, 2));
        r = 30 + saltBand * 52 * rs;
        g = 34 + saltBand * 54 * rs;
        b = 36 + saltBand * 44 * rs;
        rough = 0.44 + saltBand * 0.3;
        metal = 0.12;
      } else {
        // Subtle waterline dampness & vertical hawsepipe/scupper rust streaks.
        const aboveWl = v - bootHi;
        if (aboveWl < 0.08) {
          const damp = 1 - aboveWl / 0.08;
          r *= 1 - damp * 0.16;
          g *= 1 - damp * 0.15;
          b *= 1 - damp * 0.14;
          rough *= 1 - damp * 0.32;
        }
        // Subtle vertical weather streaks & anchor hawsepipe rust near bow (u ~ 0.93).
        const streak = sampleNoise(n.rust, u * 18, v * 1.4, 1, 1);
        const hawseDist = Math.abs(u - 0.935);
        const hawseRust = hawseDist < 0.018 && v < 0.78 ? (1 - hawseDist / 0.018) * 0.55 : 0;
        const rustAmt = clamp((streak - 0.68) * 1.4 + hawseRust, 0, 0.65);
        if (rustAmt > 0.01) {
          r = r * (1 - rustAmt) + 104 * rustAmt;
          g = g * (1 - rustAmt) + 56 * rustAmt;
          b = b * (1 - rustAmt) + 38 * rustAmt;
          rough = clamp(rough + rustAmt * 0.25, 0.2, 0.95);
        }

        // Crisp Royal Navy hull porthole rows (forecastle + waist).
        const portRowFore = u > 0.65 && u < 0.92 && Math.abs(v - 0.67) < 0.018;
        const portRowLower = u > 0.08 && u < 0.88 && Math.abs(v - 0.53) < 0.014;
        if (portRowFore || portRowLower) {
          const spacing = portRowFore ? 52 : 44;
          const pu = (u * spacing) % 1;
          const pv = portRowFore ? (v - 0.67) / 0.018 : (v - 0.53) / 0.014;
          const dist = Math.hypot((pu - 0.5) * 2.1, pv);
          if (dist < 0.52) {
            r = 22;
            g = 28;
            b = 34;
            rough = 0.14;
            metal = 0.25;
            ao = 0.55;
            h = 0.18;
          } else if (dist < 0.72) {
            r *= 0.82;
            g *= 0.82;
            b *= 0.82;
            h = 0.64;
          }
        }

        // Historical dark-grey painted bow pennant number ("H31").
        const pennant = samplePennantMask(u, v);
        if (pennant > 0) {
          const wear = 0.86 + 0.14 * md;
          r = r * (1 - wear) + 28 * wear;
          g = g * (1 - wear) + 32 * wear;
          b = b * (1 - wear) + 36 * wear;
          rough = 0.74;
        }
      }

      const idx = py * size + px;
      const o = idx * 4;
      albedo[o] = clamp(Math.round(r), 0, 255);
      albedo[o + 1] = clamp(Math.round(g), 0, 255);
      albedo[o + 2] = clamp(Math.round(b), 0, 255);
      albedo[o + 3] = 255;

      orm[o] = clamp(Math.round(ao * 255), 0, 255);
      orm[o + 1] = clamp(Math.round(rough * 255), 0, 255);
      orm[o + 2] = clamp(Math.round(metal * 255), 0, 255);
      orm[o + 3] = 255;

      height[idx] = clamp(h, 0, 1);
    }
  }

  return {
    size,
    albedo,
    normal: heightFieldToNormalMap(height, size, 1.9),
    orm,
  };
}

function buildSuperstructureTextures(size: number): MerchantTextureLayer {
  const n = getNoise();
  const albedo = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);

  for (let py = 0; py < size; py++) {
    const v = (py + 0.5) / size;
    const row = Math.floor(v * 8);
    const rf = (v * 8) % 1;
    const rSeam = rf < 0.04 || rf > 0.96 ? 1 : 0;

    for (let px = 0; px < size; px++) {
      const u = (px + 0.5) / size;
      const col = Math.floor(u * 8 + (row & 1) * 0.5);
      const cf = (u * 8 + (row & 1) * 0.5) % 1;
      const cSeam = cf < 0.04 || cf > 0.96 ? 1 : 0;
      const seam = Math.max(rSeam, cSeam);

      const pv = (hash2(col, row) - 0.5) * 10;
      const lo = sampleNoise(n.low, u, v, 2, 2);
      const md = sampleNoise(n.mid, u, v, 6, 6);
      const streak = sampleNoise(n.rust, u * 10, v * 1.5, 1, 1);
      const grime = clamp((streak - 0.64) * 0.9, 0, 0.35);

      const baseR = 128 + pv + (lo - 0.5) * 12;
      const baseG = 136 + pv + (lo - 0.5) * 12;
      const baseB = 142 + pv + (lo - 0.5) * 12;

      const r = baseR * (1 - grime) + 84 * grime;
      const g = baseG * (1 - grime) + 74 * grime;
      const b = baseB * (1 - grime) + 66 * grime;

      const idx = py * size + px;
      const o = idx * 4;
      albedo[o] = clamp(Math.round(r), 0, 255);
      albedo[o + 1] = clamp(Math.round(g), 0, 255);
      albedo[o + 2] = clamp(Math.round(b), 0, 255);
      albedo[o + 3] = 255;

      orm[o] = seam ? 205 : 245;
      orm[o + 1] = clamp(Math.round((0.62 + (md - 0.5) * 0.14 + grime * 0.2) * 255), 0, 255);
      orm[o + 2] = 48;
      orm[o + 3] = 255;

      height[idx] = clamp(0.54 - seam * 0.22 + (md - 0.5) * 0.06, 0, 1);
    }
  }

  return {
    size,
    albedo,
    normal: heightFieldToNormalMap(height, size, 1.5),
    orm,
  };
}

function buildDeckTextures(size: number): MerchantTextureLayer {
  const n = getNoise();
  const albedo = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);

  for (let py = 0; py < size; py++) {
    const v = (py + 0.5) / size;
    const row = Math.floor(v * 12);
    const rf = (v * 12) % 1;
    const rSeam = rf < 0.045 || rf > 0.955 ? 1 : 0;

    for (let px = 0; px < size; px++) {
      const u = (px + 0.5) / size;
      const col = Math.floor(u * 8);
      const cf = (u * 8) % 1;
      const cSeam = cf < 0.045 || cf > 0.955 ? 1 : 0;
      const seam = Math.max(rSeam, cSeam);

      const pv = (hash2(col, row) - 0.5) * 8;
      const lo = sampleNoise(n.low, u, v, 3, 3);
      const fn = sampleNoise(n.fine, u, v, 16, 16);

      // Royal Navy dark grey-blue corticine / non-slip steel weather deck.
      const r = 64 + pv + (lo - 0.5) * 14 + (fn - 0.5) * 8 - seam * 12;
      const g = 72 + pv + (lo - 0.5) * 14 + (fn - 0.5) * 8 - seam * 12;
      const b = 78 + pv + (lo - 0.5) * 14 + (fn - 0.5) * 8 - seam * 12;

      const idx = py * size + px;
      const o = idx * 4;
      albedo[o] = clamp(Math.round(r), 0, 255);
      albedo[o + 1] = clamp(Math.round(g), 0, 255);
      albedo[o + 2] = clamp(Math.round(b), 0, 255);
      albedo[o + 3] = 255;

      orm[o] = seam ? 196 : 242;
      orm[o + 1] = clamp(Math.round((0.76 + (fn - 0.5) * 0.12) * 255), 0, 255);
      orm[o + 2] = 34;
      orm[o + 3] = 255;

      height[idx] = clamp(0.55 - seam * 0.24 + (fn - 0.5) * 0.1, 0, 1);
    }
  }

  return {
    size,
    albedo,
    normal: heightFieldToNormalMap(height, size, 1.4),
    orm,
  };
}

function buildPaletteTextures(size: number): MerchantTextureLayer {
  const n = getNoise();
  const albedo = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);

  const byCell = new Map<number, (typeof DESTROYER_SWATCHES)[keyof typeof DESTROYER_SWATCHES]>();
  for (const sw of Object.values(DESTROYER_SWATCHES)) {
    byCell.set(sw.cell, sw);
  }

  for (let py = 0; py < size; py++) {
    const v = (py + 0.5) / size;
    const row = Math.min(DESTROYER_PALETTE_ROWS - 1, Math.floor(v * DESTROYER_PALETTE_ROWS));
    for (let px = 0; px < size; px++) {
      const u = (px + 0.5) / size;
      const col = Math.min(DESTROYER_PALETTE_COLS - 1, Math.floor(u * DESTROYER_PALETTE_COLS));
      const cell = row * DESTROYER_PALETTE_COLS + col;
      const sw = byCell.get(cell) ?? DESTROYER_SWATCHES.admiraltyGrey;
      const fn = sampleNoise(n.fine, u, v, 14, 14);
      const delta = (fn - 0.5) * 14;

      const idx = py * size + px;
      const o = idx * 4;
      albedo[o] = clamp(Math.round(sw.color[0] + delta), 0, 255);
      albedo[o + 1] = clamp(Math.round(sw.color[1] + delta), 0, 255);
      albedo[o + 2] = clamp(Math.round(sw.color[2] + delta), 0, 255);
      albedo[o + 3] = 255;

      orm[o] = 245;
      orm[o + 1] = clamp(Math.round((sw.roughness + (fn - 0.5) * 0.08) * 255), 0, 255);
      orm[o + 2] = clamp(Math.round(sw.metallic * 255), 0, 255);
      orm[o + 3] = 255;

      height[idx] = clamp(0.5 + (fn - 0.5) * 0.14, 0, 1);
    }
  }

  return {
    size,
    albedo,
    normal: heightFieldToNormalMap(height, size, 1.0),
    orm,
  };
}
