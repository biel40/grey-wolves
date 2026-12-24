import { clamp } from '../../simulation/math.ts';
import { generateTileableHeightField, heightFieldToNormalMap } from '../proceduralTextures.ts';
import {
  DESTROYER_PALETTE_COLS,
  DESTROYER_PALETTE_ROWS,
  DESTROYER_SWATCHES,
} from './destroyerGeometry.ts';
import type { DestroyerTextureBundle } from './destroyerTextures.ts';
import { getMerchantTextures, type MerchantTextureLayer } from './merchantTextures.ts';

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
    low: generateTileableHeightField(NOISE_N, 1941, 4, 4),
    mid: generateTileableHeightField(NOISE_N, 1942, 4, 12),
    fine: generateTileableHeightField(NOISE_N, 1943, 3, 40),
    rust: generateTileableHeightField(NOISE_N, 1944, 4, 16),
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

/** 5x7 crisp bitmap stencils for HMS Cossack's iconic pennant number ("F03") on the forecastle hull. */
const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
};

function samplePennantMask(u: number, v: number): number {
  // Hull UV: u = (z + 57.45) / 114.9, v = (y + 3.96) / 10.2 (waterline v = 0.388).
  // Place "F03" just forward of the forecastle break (z ~ +22..+32 m -> u ~ 0.69..0.78), matching HMS Cossack!
  const u0 = 0.695;
  const u1 = 0.775;
  const v0 = 0.49;
  const v1 = 0.7;
  if (u < u0 || u > u1 || v < v0 || v > v1) return 0;

  const text = 'F03';
  const charCount = text.length;
  const lu = (u - u0) / (u1 - u0);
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
 * Generates deterministic offline PBR textures for the 1941 Royal Navy Tribal-class destroyer
 * (HMS Cossack F03 archetype):
 * - hull: 1941 Admiralty AP 507A Dark Home Fleet Grey + subtle AP 507C disruptive contrast panels,
 *   dark oxide anti-fouling below waterline, charcoal boot-topping with Atlantic salt/algae crust,
 *   riveted hull plate strakes with metallic variation, localized rust streaks from scuppers &
 *   bow hawsepipes, double row of scuttles/portholes, and weathered pennant number "F03".
 * - superstructure: 1941 Admiralty grey-blue riveted steel bulkheads with rain/soot weathering.
 * - deck: dark blue-grey Royal Navy semtex/corticine non-slip weather deck plating.
 * - palette: 8x4 PBR swatch atlas tuned for 1941 Home Fleet dark grey fittings.
 * Reuses shared damage, micro-detail and blast-scorch textures from `getMerchantTextures`.
 */
export function getTribalTextures(size: number): DestroyerTextureBundle {
  const cached = bundleCache.get(size);
  if (cached) return cached;

  const shared = getMerchantTextures(size);
  const subSize = Math.max(64, Math.min(512, size));
  const smallSize = Math.max(64, Math.min(256, size));

  const bundle: DestroyerTextureBundle = {
    hull: buildTribalHullTextures(size),
    superstructure: buildTribalSuperstructureTextures(subSize),
    deck: buildTribalDeckTextures(subSize),
    palette: buildTribalPaletteTextures(smallSize),
    damage: shared.damage,
    detail: shared.detail,
    scorch: shared.scorch,
  };
  bundleCache.set(size, bundle);
  return bundle;
}

function buildTribalHullTextures(size: number): MerchantTextureLayer {
  const n = getNoise();
  const albedo = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);

  // Waterline at y = 0 -> v = 3.96 / 10.2 = 0.388.
  const wlV = 3.96 / 10.2;

  for (let py = 0; py < size; py++) {
    const v = (py + 0.5) / size;
    const plateRow = Math.floor(v * 15);
    const rowFrac = (v * 15) % 1;
    const rowSeam = rowFrac < 0.042 || rowFrac > 0.958 ? 1 : 0;

    for (let px = 0; px < size; px++) {
      const u = (px + 0.5) / size;
      const stagger = (plateRow & 1) * 0.5;
      const plateCol = Math.floor(u * 32 + stagger);
      const colFrac = (u * 32 + stagger) % 1;
      const colSeam = colFrac < 0.03 || colFrac > 0.97 ? 1 : 0;
      const seam = Math.max(rowSeam, colSeam);

      const plateVar = (hash2(plateCol, plateRow) - 0.5) * 10;
      const plateMetalVar = (hash2(plateCol + 41, plateRow + 17) - 0.5) * 0.08;
      const lo = sampleNoise(n.low, u, v, 3, 2);
      const md = sampleNoise(n.mid, u, v, 8, 4);
      const fn = sampleNoise(n.fine, u, v, 22, 11);
      const rs = sampleNoise(n.rust, u, v, 11, 4);

      // 1941 Admiralty 507A Dark Home Fleet Grey with subtle 507B/C disruptive panels
      // (historically worn on North Atlantic Tribals — distinctly richer & deeper than G-class 507C).
      const darkPanel =
        (u > 0.22 && u < 0.56 && v < 0.62 + (u - 0.35) * 0.35) ||
        (u > 0.8 && u < 0.95 && v > 0.45 && v < 0.78);
      const baseR = darkPanel ? 86 : 112;
      const baseG = darkPanel ? 96 : 122;
      const baseB = darkPanel ? 106 : 130;

      let r = baseR + plateVar + (lo - 0.5) * 14 + (md - 0.5) * 8;
      let g = baseG + plateVar + (lo - 0.5) * 14 + (md - 0.5) * 8;
      let b = baseB + plateVar + (lo - 0.5) * 14 + (md - 0.5) * 8;
      let rough = clamp(0.6 + (md - 0.5) * 0.16, 0.24, 0.92);
      let metal = clamp(0.24 + plateMetalVar, 0.12, 0.42);
      let ao = seam ? 0.76 : 0.96;
      let h = 0.52 + (fn - 0.5) * 0.06 - seam * 0.22;

      const bootLo = wlV - 0.058;
      const bootHi = wlV + 0.034;
      if (v < bootLo) {
        // Red-oxide anti-fouling bottom plating with weathered salt/barnacle variation.
        r = 98 + plateVar * 0.6 + (lo - 0.5) * 16;
        g = 36 + (lo - 0.5) * 10;
        b = 32 + (lo - 0.5) * 8;
        rough = 0.74;
        metal = 0.08;
      } else if (v <= bootHi) {
        // Dark charcoal boot-topping with North Atlantic brine/salt crust & waterline algae.
        const saltBand = Math.exp(-Math.pow((v - (wlV + 0.014)) / 0.017, 2));
        r = 26 + saltBand * 56 * rs;
        g = 30 + saltBand * 58 * rs;
        b = 34 + saltBand * 48 * rs;
        rough = 0.42 + saltBand * 0.34;
        metal = 0.14;
      } else {
        // Spray-dampened lower topsides right above boot-topping.
        const aboveWl = v - bootHi;
        if (aboveWl < 0.09) {
          const damp = 1 - aboveWl / 0.09;
          r *= 1 - damp * 0.18;
          g *= 1 - damp * 0.17;
          b *= 1 - damp * 0.15;
          rough *= 1 - damp * 0.34;
        }
        // Localized Atlantic rust weeping from scuppers, waterline spray and anchor hawsepipe (u ~ 0.94).
        const streak = sampleNoise(n.rust, u * 20, v * 1.35, 1, 1);
        const hawseDist = Math.abs(u - 0.942);
        const hawseRust = hawseDist < 0.02 && v < 0.78 ? (1 - hawseDist / 0.02) * 0.68 : 0;
        const wlRust = aboveWl < 0.07 ? (1 - aboveWl / 0.07) * Math.max(0, rs - 0.52) * 0.9 : 0;
        const rustAmt = clamp((streak - 0.65) * 1.45 + hawseRust + wlRust, 0, 0.72);
        if (rustAmt > 0.01) {
          r = r * (1 - rustAmt) + 108 * rustAmt;
          g = g * (1 - rustAmt) + 54 * rustAmt;
          b = b * (1 - rustAmt) + 34 * rustAmt;
          rough = clamp(rough + rustAmt * 0.28, 0.22, 0.96);
          metal *= 1 - rustAmt * 0.45;
        }

        // Signature double rows of Tribal-class hull scuttles/portholes (clearly visible on HMS Cossack!).
        const portRowUpper = u > 0.63 && u < 0.92 && Math.abs(v - 0.67) < 0.015;
        const portRowLower = u > 0.07 && u < 0.89 && Math.abs(v - 0.51) < 0.013;
        if (portRowUpper || portRowLower) {
          const spacing = portRowUpper ? 58 : 48;
          const pu = (u * spacing) % 1;
          const pv = portRowUpper ? (v - 0.67) / 0.015 : (v - 0.51) / 0.013;
          const dist = Math.hypot((pu - 0.5) * 2.15, pv);
          if (dist < 0.5) {
            r = 20;
            g = 26;
            b = 32;
            rough = 0.14;
            metal = 0.25;
            ao = 0.52;
            h = 0.16;
          } else if (dist < 0.72) {
            r *= 0.8;
            g *= 0.8;
            b *= 0.8;
            h = 0.64;
          }
        }

        // Historical weathered pennant number ("F03") on forecastle hull side.
        const pennant = samplePennantMask(u, v);
        if (pennant > 0) {
          const wear = 0.84 + 0.16 * md;
          r = r * (1 - wear) + 24 * wear;
          g = g * (1 - wear) + 28 * wear;
          b = b * (1 - wear) + 32 * wear;
          rough = 0.76;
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
    normal: heightFieldToNormalMap(height, size, 2.0),
    orm,
  };
}

function buildTribalSuperstructureTextures(size: number): MerchantTextureLayer {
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

      const pv = (hash2(col, row) - 0.5) * 11;
      const lo = sampleNoise(n.low, u, v, 2, 2);
      const md = sampleNoise(n.mid, u, v, 6, 6);
      const streak = sampleNoise(n.rust, u * 11, v * 1.4, 1, 1);
      const grime = clamp((streak - 0.62) * 0.95, 0, 0.38);

      // Slightly cooler 1941 Home Fleet blue-grey upperworks with weathered rain/rust streaks.
      const baseR = 114 + pv + (lo - 0.5) * 12;
      const baseG = 124 + pv + (lo - 0.5) * 12;
      const baseB = 132 + pv + (lo - 0.5) * 12;

      const r = baseR * (1 - grime) + 86 * grime;
      const g = baseG * (1 - grime) + 68 * grime;
      const b = baseB * (1 - grime) + 58 * grime;

      const idx = py * size + px;
      const o = idx * 4;
      albedo[o] = clamp(Math.round(r), 0, 255);
      albedo[o + 1] = clamp(Math.round(g), 0, 255);
      albedo[o + 2] = clamp(Math.round(b), 0, 255);
      albedo[o + 3] = 255;

      orm[o] = seam ? 202 : 245;
      orm[o + 1] = clamp(Math.round((0.6 + (md - 0.5) * 0.16 + grime * 0.22) * 255), 0, 255);
      orm[o + 2] = 56;
      orm[o + 3] = 255;

      height[idx] = clamp(0.54 - seam * 0.22 + (md - 0.5) * 0.06, 0, 1);
    }
  }

  return {
    size,
    albedo,
    normal: heightFieldToNormalMap(height, size, 1.55),
    orm,
  };
}

function buildTribalDeckTextures(size: number): MerchantTextureLayer {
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

      const pv = (hash2(col, row) - 0.5) * 9;
      const lo = sampleNoise(n.low, u, v, 3, 3);
      const fn = sampleNoise(n.fine, u, v, 16, 16);

      // Deeper Royal Navy 1941 blue-slate non-slip steel weather deck.
      const r = 56 + pv + (lo - 0.5) * 14 + (fn - 0.5) * 8 - seam * 11;
      const g = 66 + pv + (lo - 0.5) * 14 + (fn - 0.5) * 8 - seam * 11;
      const b = 74 + pv + (lo - 0.5) * 14 + (fn - 0.5) * 8 - seam * 11;

      const idx = py * size + px;
      const o = idx * 4;
      albedo[o] = clamp(Math.round(r), 0, 255);
      albedo[o + 1] = clamp(Math.round(g), 0, 255);
      albedo[o + 2] = clamp(Math.round(b), 0, 255);
      albedo[o + 3] = 255;

      orm[o] = seam ? 194 : 242;
      orm[o + 1] = clamp(Math.round((0.74 + (fn - 0.5) * 0.14) * 255), 0, 255);
      orm[o + 2] = 40;
      orm[o + 3] = 255;

      height[idx] = clamp(0.55 - seam * 0.24 + (fn - 0.5) * 0.1, 0, 1);
    }
  }

  return {
    size,
    albedo,
    normal: heightFieldToNormalMap(height, size, 1.45),
    orm,
  };
}

function buildTribalPaletteTextures(size: number): MerchantTextureLayer {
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
      // Slightly deeper 1941 Home Fleet slate tone on grey steel swatches.
      const tint = sw.pattern === 'steel' && sw.cell <= 7 ? 0.92 : 1.0;

      const idx = py * size + px;
      const o = idx * 4;
      albedo[o] = clamp(Math.round(sw.color[0] * tint + delta), 0, 255);
      albedo[o + 1] = clamp(Math.round(sw.color[1] * tint + delta), 0, 255);
      albedo[o + 2] = clamp(Math.round(sw.color[2] * (tint === 1 ? 1 : 0.96) + delta), 0, 255);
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
    normal: heightFieldToNormalMap(height, size, 1.05),
    orm,
  };
}
