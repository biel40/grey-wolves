import { clamp } from '../../simulation/math.ts';
import {
  createRng,
  generateTileableHeightField,
  heightFieldToNormalMap,
} from '../proceduralTextures.ts';
import {
  MERCHANT_PALETTE_COLS,
  MERCHANT_PALETTE_ROWS,
  MERCHANT_SWATCHES,
} from './merchantGeometry.ts';

export interface MerchantTextureLayer {
  readonly size: number;
  readonly albedo: Uint8Array;
  readonly normal: Uint8Array | null;
  readonly orm: Uint8Array;
}

export interface MerchantTextureBundle {
  readonly hull: MerchantTextureLayer;
  readonly superstructure: MerchantTextureLayer;
  readonly palette: MerchantTextureLayer;
}

const bundleCache = new Map<number, MerchantTextureBundle>();

/**
 * Generates deterministic offline PBR textures for the WWII merchant cargo ship:
 * - hull: anti-fouling red-oxide bottom, black boot-topping waterline band, weathered
 *   Admiralty grey hull plates, rivet/plate seams, scupper rust streaks and grime.
 * - superstructure: weathered naval buff-grey steel plates with subtle seam shading.
 * - palette: 8x4 PBR swatch grid for funnel, tarps, lifeboats, glass, bronze & steel.
 */
export function getMerchantTextures(size: number): MerchantTextureBundle {
  const cached = bundleCache.get(size);
  if (cached) return cached;

  const hull = buildHullTextures(size);
  const superstructure = buildSuperstructureTextures(Math.max(64, Math.min(256, size)));
  const palette = buildPaletteTextures(Math.max(64, Math.min(128, size)));
  const bundle: MerchantTextureBundle = { hull, superstructure, palette };
  bundleCache.set(size, bundle);
  return bundle;
}

function buildHullTextures(size: number): MerchantTextureLayer {
  const albedo = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);
  const grimeNoise = generateTileableHeightField(size, 1942, 4, 8);
  const rustNoise = generateTileableHeightField(size, 1943, 4, 16);
  const rng = createRng(1944);

  // Scupper rust streak columns along the hull length.
  const streaks = new Float32Array(size);
  for (let i = 0; i < 22; i++) {
    const cx = Math.floor(rng() * size);
    const width = 1 + Math.floor(rng() * Math.max(2, size / 96));
    const strength = 0.35 + rng() * 0.55;
    for (let dx = -width; dx <= width; dx++) {
      const idx = (cx + dx + size) % size;
      const falloff = 1 - Math.abs(dx) / (width + 1);
      streaks[idx] = Math.min(1, (streaks[idx] ?? 0) + strength * falloff);
    }
  }

  // UV v = (y - (-7.2)) / (8.2 - (-7.2)) = (y + 7.2) / 15.4.
  // Waterline y = 0 sits at v = 7.2 / 15.4 ~= 0.4675.
  const waterlineV = 7.2 / 15.4;
  const bootLowV = waterlineV - 0.035;
  const bootHighV = waterlineV + 0.04;
  const plateCols = 32;
  const plateRows = 12;

  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const idx = y * size + x;
      const g = grimeNoise[idx] ?? 0.5;
      const rn = rustNoise[idx] ?? 0.5;

      // Steel hull plating grid with subtle weld seam indentation.
      const cellU = (u * plateCols) % 1;
      const cellV = (v * plateRows) % 1;
      const seam = cellU < 0.035 || cellV < 0.045 ? 1 : 0;
      const plateVar =
        (((Math.floor(u * plateCols) * 17 + Math.floor(v * plateRows) * 31) % 7) - 3) * 0.015;
      height[idx] = 0.5 + (g - 0.5) * 0.16 - seam * 0.25;

      let r: number;
      let gr: number;
      let b: number;
      let rough = 0.68;
      let metal = 0.16;

      if (v < bootLowV) {
        // Red-oxide anti-fouling below waterline.
        r = 104 + (g - 0.5) * 20;
        gr = 40 + (g - 0.5) * 12;
        b = 34 + (g - 0.5) * 10;
        rough = 0.74;
        metal = 0.08;
      } else if (v < bootHighV) {
        // Dark charcoal waterline boot-topping + salt/algae band.
        const salt = Math.max(0, 1 - Math.abs(v - waterlineV) / 0.022) * rn * 0.35;
        r = 34 + salt * 65 + (g - 0.5) * 12;
        gr = 38 + salt * 70 + (g - 0.5) * 12;
        b = 40 + salt * 65 + (g - 0.5) * 12;
        rough = 0.62;
        metal = 0.1;
      } else {
        // Weathered wartime Admiralty dark grey topsides.
        const tone = 72 + plateVar * 120 + (g - 0.5) * 18;
        r = tone;
        gr = tone + 6;
        b = tone + 11;
        rough = 0.66 + (g - 0.5) * 0.14;
        metal = 0.18;

        // Vertical rust streaks running down from deck scuppers & hawsepipes.
        const streak =
          (streaks[x] ?? 0) * clamp((v - bootHighV) / 0.45, 0, 1) * clamp(rn * 1.4, 0, 1);
        if (streak > 0.12) {
          const s = clamp((streak - 0.12) * 0.9, 0, 0.75);
          r = r * (1 - s) + 108 * s;
          gr = gr * (1 - s) + 56 * s;
          b = b * (1 - s) + 34 * s;
          rough = Math.min(0.92, rough + s * 0.22);
          metal = Math.max(0.05, metal * (1 - s * 0.6));
        }
      }

      if (seam) {
        r *= 0.84;
        gr *= 0.84;
        b *= 0.84;
      }

      const o = idx * 4;
      albedo[o] = clampByte(r);
      albedo[o + 1] = clampByte(gr);
      albedo[o + 2] = clampByte(b);
      albedo[o + 3] = 255;

      // ORM: R=AO, G=Roughness, B=Metallic.
      orm[o] = clampByte((1 - seam * 0.22) * 255);
      orm[o + 1] = clampByte(rough * 255);
      orm[o + 2] = clampByte(metal * 255);
      orm[o + 3] = 255;
    }
  }

  return {
    size,
    albedo,
    normal: heightFieldToNormalMap(height, size, 4.5),
    orm,
  };
}

function buildSuperstructureTextures(size: number): MerchantTextureLayer {
  const albedo = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);
  const noise = generateTileableHeightField(size, 1945, 4, 6);

  const panels = 8;
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const idx = y * size + x;
      const n = noise[idx] ?? 0.5;
      const seam = (u * panels) % 1 < 0.04 || (v * panels) % 1 < 0.04 ? 1 : 0;
      height[idx] = 0.5 + (n - 0.5) * 0.14 - seam * 0.2;

      // Sober wartime weathered light steel-grey superstructure paint.
      const base = 136 + (n - 0.5) * 22 - seam * 18;
      const o = idx * 4;
      albedo[o] = clampByte(base + 3);
      albedo[o + 1] = clampByte(base + 5);
      albedo[o + 2] = clampByte(base + 4);
      albedo[o + 3] = 255;

      orm[o] = clampByte((1 - seam * 0.18) * 255);
      orm[o + 1] = clampByte(clamp(0.72 + (n - 0.5) * 0.15, 0.4, 0.95) * 255);
      orm[o + 2] = clampByte(0.1 * 255);
      orm[o + 3] = 255;
    }
  }

  return {
    size,
    albedo,
    normal: heightFieldToNormalMap(height, size, 3.0),
    orm,
  };
}

function buildPaletteTextures(size: number): MerchantTextureLayer {
  const albedo = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const noise = generateTileableHeightField(size, 1946, 3, 12);

  // Fill neutral default first.
  for (let i = 0; i < size * size; i++) {
    const o = i * 4;
    albedo[o] = 90;
    albedo[o + 1] = 94;
    albedo[o + 2] = 96;
    albedo[o + 3] = 255;
    orm[o] = 255;
    orm[o + 1] = 180;
    orm[o + 2] = 30;
    orm[o + 3] = 255;
  }

  const cellW = size / MERCHANT_PALETTE_COLS;
  const cellH = size / MERCHANT_PALETTE_ROWS;
  for (const sw of Object.values(MERCHANT_SWATCHES)) {
    const cx = sw.cell % MERCHANT_PALETTE_COLS;
    const cy = Math.floor(sw.cell / MERCHANT_PALETTE_COLS);
    const x0 = Math.floor(cx * cellW);
    const x1 = Math.floor((cx + 1) * cellW);
    const y0 = Math.floor(cy * cellH);
    const y1 = Math.floor((cy + 1) * cellH);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const idx = y * size + x;
        const n = (noise[idx] ?? 0.5) - 0.5;
        const o = idx * 4;
        albedo[o] = clampByte(sw.color[0] + n * 14);
        albedo[o + 1] = clampByte(sw.color[1] + n * 14);
        albedo[o + 2] = clampByte(sw.color[2] + n * 14);
        albedo[o + 3] = 255;

        orm[o] = 255;
        orm[o + 1] = clampByte(clamp(sw.roughness + n * 0.08, 0.04, 1) * 255);
        orm[o + 2] = clampByte(sw.metallic * 255);
        orm[o + 3] = 255;
      }
    }
  }

  return { size, albedo, normal: null, orm };
}

function clampByte(v: number): number {
  return Math.round(Math.min(255, Math.max(0, v)));
}
