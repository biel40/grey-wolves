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

/** Tiling micro-detail texture in Babylon's `detailMap` layout (R=diffuse, G=nX, B=rough, A=nY). */
export interface MerchantDetailTexture {
  readonly size: number;
  readonly data: Uint8Array;
}

/** Alpha-masked blast scorch & soot halo applied over the hull around torpedo breaches. */
export interface MerchantScorchTexture {
  readonly size: number;
  readonly data: Uint8Array;
}

export interface MerchantTextureBundle {
  readonly hull: MerchantTextureLayer;
  readonly superstructure: MerchantTextureLayer;
  readonly deck: MerchantTextureLayer;
  readonly palette: MerchantTextureLayer;
  readonly damage: MerchantTextureLayer;
  readonly detail: MerchantDetailTexture;
  readonly scorch: MerchantScorchTexture;
}

const bundleCache = new Map<number, MerchantTextureBundle>();

// Shared 256x256 tileable noise cache (keeps 1024px texture generation fast: ~15 ms once).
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

/**
 * Generates deterministic offline PBR textures for the WWII merchant cargo ship:
 * - hull: staggered riveted steel strakes, red-oxide anti-fouling, boot-topping with salt
 *   crust & algae, weathered Admiralty grey topsides, scupper/hawsepipe rust streaks,
 *   Plimsoll load line & bow/stern draft marks.
 * - superstructure: staggered weathered naval grey steel bulkhead panels & rain weathering.
 * - deck: weathered timber/steel deck planking with caulked seams, wear and rust spots.
 * - palette: 8x4 PBR swatch atlas with per-material tactile micro-relief & normal map.
 * - damage: scorched, blackened torn steel & charred hull ribs for breaches and fractures.
 * - detail: tiling painted-steel micro-pitting detail map for close-up inspection.
 * - scorch: alpha-masked upward-fanning blast scorch & soot halo around torpedo breaches.
 */
export function getMerchantTextures(size: number): MerchantTextureBundle {
  const cached = bundleCache.get(size);
  if (cached) return cached;

  const subSize = Math.max(64, Math.min(512, size));
  const smallSize = Math.max(64, Math.min(256, size));
  const detailSize = size <= 64 ? 64 : 256;

  const bundle: MerchantTextureBundle = {
    hull: buildHullTextures(size),
    superstructure: buildSuperstructureTextures(subSize),
    deck: buildDeckTextures(subSize),
    palette: buildPaletteTextures(smallSize),
    damage: buildDamageTextures(smallSize),
    detail: buildDetailTexture(detailSize),
    scorch: buildScorchTexture(detailSize),
  };
  bundleCache.set(size, bundle);
  return bundle;
}

// ---------------------------------------------------------------------------
// 1. Hull PBR textures (staggered riveted strakes, weathering, Plimsoll & draft marks).
// ---------------------------------------------------------------------------

function buildHullTextures(size: number): MerchantTextureLayer {
  const albedo = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);
  const nz = getNoise();
  const rng = createRng(1945);

  // Structural rust-streak sources (scuppers along well decks, bow hawsepipes, midships drains).
  interface RustSource {
    readonly u: number;
    readonly vTop: number;
    readonly halfW: number;
    readonly lenV: number;
    readonly strength: number;
  }
  const sources: RustSource[] = [
    // Heavy bow hawsepipe & anchor rub streaks (z ~= 49.6 -> u ~= 0.942).
    { u: 0.942, vTop: 0.8, halfW: 0.012, lenV: 0.34, strength: 0.9 },
    { u: 0.934, vTop: 0.78, halfW: 0.008, lenV: 0.28, strength: 0.65 },
    // Stern hawse / freeing ports.
    { u: 0.06, vTop: 0.84, halfW: 0.006, lenV: 0.25, strength: 0.45 },
  ];
  // Well-deck scuppers (forward u: 0.64..0.85, aft u: 0.14..0.37) + midships drains.
  for (let i = 0; i < 24; i++) {
    const u = 0.08 + (i / 23) * 0.83 + (rng() - 0.5) * 0.018;
    const isMid = u > 0.38 && u < 0.63;
    sources.push({
      u,
      vTop: isMid ? 0.77 : 0.82,
      halfW: 0.0025 + rng() * 0.0045,
      lenV: 0.14 + rng() * 0.24,
      strength: (isMid ? 0.3 : 0.42) + rng() * 0.38,
    });
  }

  // UV v = (y + 7.2) / 15.4 => waterline y = 0 sits at v = 0.4675.
  const waterlineV = 7.2 / 15.4;
  const bootLowV = waterlineV - 0.036; // y ~= -0.55 m
  const bootHighV = waterlineV + 0.056; // y ~= +0.86 m
  const strakeRows = 16;
  const platesPerRow = 18;

  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    const rowF = v * strakeRows;
    const rowIdx = Math.floor(rowF);
    const cellV = rowF - rowIdx;
    // Stagger vertical butt joints every other horizontal strake (authentic riveted merchant plating).
    const rowStagger = (rowIdx % 2) * 0.5 + (hash2(rowIdx, 7) - 0.5) * 0.14;
    // Subtle clinker/lap relief: lower edge of each strake sits slightly proud.
    const lapStep = cellV < 0.06 ? -0.18 : (1 - cellV) * 0.07;

    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const idx = y * size + x;

      const lowN = sampleNoise(nz.low, u, v, 3, 1);
      const midN = sampleNoise(nz.mid, u, v, 6, 2);
      const fineN = sampleNoise(nz.fine, u, v, 10, 4);
      const rustN = sampleNoise(nz.rust, u, v, 8, 3);

      const colF = u * platesPerRow + rowStagger;
      const colIdx = Math.floor(colF);
      const cellU = colF - colIdx;

      // Subtle plate seam grooves + faint transverse hull frame oil-canning every ~2.6 m.
      const horizSeam = cellV < 0.032 ? 1 - cellV / 0.032 : 0;
      const vertSeam = cellU < 0.022 ? 1 - cellU / 0.022 : 0;
      const seam = Math.max(horizSeam, vertSeam * 0.72);
      const frameRib = Math.sin(u * 46 * Math.PI * 2) * 0.5 + 0.5;
      const oilCan = (frameRib - 0.5) * 0.045;

      // Subtle rivet bumps right beside horizontal strake overlaps.
      const nearLap = cellV > 0.04 && cellV < 0.11;
      const rivetDot = nearLap && (u * 260) % 1 < 0.35 ? 0.06 : 0;

      // Gentle per-plate tonal difference (restrained — no checkerboard look!).
      const plateShift = (hash2(colIdx, rowIdx) - 0.5) * 11;
      height[idx] =
        0.5 +
        lapStep +
        oilCan +
        rivetDot +
        (midN - 0.5) * 0.12 +
        (fineN - 0.5) * 0.08 -
        seam * 0.24;

      let r: number;
      let g: number;
      let b: number;
      let rough = 0.68;
      let metal = 0.16;
      let ao = 1 - seam * 0.22 - (1 - frameRib) * 0.03;

      if (v < bootLowV) {
        // Red-oxide anti-fouling lower hull with blotchy marine fouling & keel shadow.
        const keelShade = clamp(0.76 + (v / bootLowV) * 0.26, 0.74, 1.02);
        const foul = clamp((lowN - 0.48) * 1.4, 0, 0.55);
        r = (108 + plateShift * 0.5 + (midN - 0.5) * 18) * keelShade;
        g = (40 + plateShift * 0.3 + (midN - 0.5) * 10 + foul * 18) * keelShade;
        b = (33 + plateShift * 0.25 + (midN - 0.5) * 8 + foul * 8) * keelShade;
        rough = 0.76 + (fineN - 0.5) * 0.12;
        metal = 0.07;
      } else if (v < bootHighV) {
        // Dark charcoal boot-topping band with non-repeating organic salt-crust and algae waterline.
        const wlDist = Math.abs(v - waterlineV);
        const organicSalt = sampleNoise(nz.low, u, v, 1.4, 1) * 0.65 + midN * 0.35;
        const saltBand =
          Math.exp(-((v - (waterlineV + 0.012)) ** 2) / 0.00018) * (0.25 + 0.75 * organicSalt);
        const algaeBand =
          Math.exp(-((v - (waterlineV - 0.014)) ** 2) / 0.00022) * (0.3 + 0.7 * organicSalt);
        r = 32 + plateShift * 0.3 + (midN - 0.5) * 10;
        g = 36 + plateShift * 0.3 + (midN - 0.5) * 10;
        b = 39 + plateShift * 0.3 + (midN - 0.5) * 10;
        // Greenish-brown algae film right below waterline.
        r = r * (1 - algaeBand * 0.38) + 48 * algaeBand * 0.38;
        g = g * (1 - algaeBand * 0.42) + 64 * algaeBand * 0.42;
        b = b * (1 - algaeBand * 0.35) + 38 * algaeBand * 0.35;
        // Dried salt-spray tide crust just above waterline.
        const salt = clamp(saltBand * 0.54, 0, 0.52);
        r = r * (1 - salt) + 148 * salt;
        g = g * (1 - salt) + 152 * salt;
        b = b * (1 - salt) + 150 * salt;
        rough = wlDist < 0.018 ? 0.46 : 0.66;
        metal = 0.1;
      } else {
        // Weathered wartime Admiralty slate-grey topsides with organic ocean weathering.
        const heightGrad = clamp((v - bootHighV) / (1 - bootHighV), 0, 1);
        const bleach = clamp((lowN - 0.45) * 1.1, 0, 0.4) * (0.4 + 0.6 * heightGrad);
        const tone = 72 + plateShift + (midN - 0.5) * 16 + (fineN - 0.5) * 7 + bleach * 22;
        r = tone - 2;
        g = tone + 4;
        b = tone + 9;
        rough = clamp(0.64 + (midN - 0.5) * 0.18 + bleach * 0.12, 0.42, 0.92);
        metal = 0.18;

        // Subtle dark grime tucked directly below the gunwale lip.
        if (v > 0.93) {
          const lip = (v - 0.93) / 0.07;
          ao *= 1 - lip * 0.16;
        }

        // Targeted organic rust & salt streaks descending from real scuppers & bow hawsepipes.
        const uWavy = u + (midN - 0.5) * 0.0028;
        let rustAmt = 0;
        for (let s = 0; s < sources.length; s++) {
          const src = sources[s]!;
          const du = Math.abs(uWavy - src.u);
          if (du > src.halfW * 2.5 || v > src.vTop || v < src.vTop - src.lenV) continue;
          const down = (src.vTop - v) / src.lenV;
          const width = src.halfW * (0.65 + down * 0.95);
          if (du >= width) continue;
          const across = 1 - du / width;
          const tail = Math.pow(1 - down, 0.85);
          rustAmt = Math.max(
            rustAmt,
            across * across * tail * src.strength * (0.55 + 0.65 * rustN),
          );
        }

        // Subtle weld-seam orange-brown rust specks along strake overlaps.
        if (horizSeam > 0.2 && rustN > 0.56) {
          rustAmt = Math.max(rustAmt, (rustN - 0.56) * 1.15 * horizSeam);
        }

        if (rustAmt > 0.04) {
          const k = clamp(rustAmt, 0, 0.78);
          const rustBright = 0.82 + 0.35 * fineN;
          r = r * (1 - k) + 114 * rustBright * k;
          g = g * (1 - k) + 56 * rustBright * k;
          b = b * (1 - k) + 33 * rustBright * k;
          rough = Math.min(0.95, rough + k * 0.24);
          metal = Math.max(0.04, metal * (1 - k * 0.65));
        }

        // Darkened iron-oxide anchor-rub scrape patch right below bow hawsepipes.
        const rubDist = Math.hypot((u - 0.942) * 3.8, (v - 0.74) * 1.4);
        if (rubDist < 0.09) {
          const rub = (1 - rubDist / 0.09) * (0.5 + 0.5 * midN) * 0.45;
          r *= 1 - rub * 0.5;
          g *= 1 - rub * 0.58;
          b *= 1 - rub * 0.62;
          rough = Math.min(0.94, rough + rub * 0.25);
        }
      }

      // Painted white Plimsoll load-line mark amidships (u ~= 0.50, v ~= 0.555).
      const plimsoll = samplePlimsollMark(u, v);
      // Painted white bow & stern draft marks along the waterline.
      const draftMark = sampleDraftMarks(u, v);
      const paintWhite = clamp((plimsoll + draftMark) * (0.72 + 0.28 * fineN), 0, 0.85);
      if (paintWhite > 0.02) {
        r = r * (1 - paintWhite) + 204 * paintWhite;
        g = g * (1 - paintWhite) + 206 * paintWhite;
        b = b * (1 - paintWhite) + 198 * paintWhite;
        rough = rough * (1 - paintWhite) + 0.78 * paintWhite;
      }

      // Soft seam darkening & subtle lap shadow.
      const seamShade = 1 - seam * 0.15;
      const o = idx * 4;
      albedo[o] = clampByte(r * seamShade);
      albedo[o + 1] = clampByte(g * seamShade);
      albedo[o + 2] = clampByte(b * seamShade);
      albedo[o + 3] = 255;

      orm[o] = clampByte(clamp(ao, 0.4, 1) * 255);
      orm[o + 1] = clampByte(clamp(rough, 0.08, 0.98) * 255);
      orm[o + 2] = clampByte(clamp(metal, 0, 1) * 255);
      orm[o + 3] = 255;
    }
  }

  return {
    size,
    albedo,
    normal: heightFieldToNormalMap(height, size, 3.6),
    orm,
  };
}

function samplePlimsollMark(u: number, v: number): number {
  const du = (u - 0.5) * 118; // metres along hull
  const dv = (v - 0.56) * 15.4; // metres vertically
  if (Math.abs(du) > 1.8 || Math.abs(dv) > 1.0) return 0;
  // Plimsoll circle (radius 0.32 m, ring thickness 0.07 m) + horizontal bisecting bar.
  const rad = Math.hypot(du, dv);
  const ring = Math.abs(rad - 0.32) < 0.065 ? 1 : 0;
  const bar = Math.abs(dv) < 0.055 && Math.abs(du) < 0.52 ? 1 : 0;
  // Load-line ladder just forward of the circle.
  const ladderSpine = Math.abs(du - 0.75) < 0.05 && Math.abs(dv) < 0.36 ? 1 : 0;
  const rungs =
    du > 0.75 &&
      du < 1.08 &&
      (Math.abs(dv - 0.3) < 0.045 || Math.abs(dv) < 0.045 || Math.abs(dv + 0.3) < 0.045)
      ? 1
      : 0;
  return Math.max(ring, bar, ladderSpine, rungs);
}

function sampleDraftMarks(u: number, v: number): number {
  const nearBow = Math.abs(u - 0.962) < 0.0045;
  const nearStern = Math.abs(u - 0.038) < 0.0045;
  if (!nearBow && !nearStern) return 0;
  if (v < 0.32 || v > 0.66) return 0;
  // Crisp horizontal white draft gauge hash marks spaced every ~0.5 m vertically.
  const step = ((v - 0.32) * 32) % 1;
  return step < 0.28 ? 0.85 : 0;
}

// ---------------------------------------------------------------------------
// 2. Superstructure PBR textures (staggered light-grey steel bulkhead panels).
// ---------------------------------------------------------------------------

function buildSuperstructureTextures(size: number): MerchantTextureLayer {
  const albedo = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);
  const nz = getNoise();

  const rows = 6;
  const cols = 4;
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    const rowF = v * rows;
    const rowIdx = Math.floor(rowF);
    const cellV = rowF - rowIdx;
    const stagger = (rowIdx % 2) * 0.5;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const idx = y * size + x;
      const lowN = sampleNoise(nz.low, u, v, 1, 1);
      const midN = sampleNoise(nz.mid, u, v, 2, 2);
      const fineN = sampleNoise(nz.fine, u, v, 4, 4);
      const streakN = sampleNoise(nz.rust, u, v * 0.25, 6, 1);

      const colF = u * cols + stagger;
      const colIdx = Math.floor(colF);
      const cellU = colF - colIdx;

      const seamH = cellV < 0.032 ? 1 - cellV / 0.032 : 0;
      const seamV = cellU < 0.028 ? 1 - cellU / 0.028 : 0;
      const seam = Math.max(seamH, seamV * 0.8);
      const panelVar = (hash2(colIdx, rowIdx) - 0.5) * 9;

      // Subtle vertical rainwater & rust-tinge streaks running down bulkhead plates.
      const drip = clamp((streakN - 0.58) * 2.1, 0, 0.55) * (1 - cellV * 0.5);

      height[idx] = 0.5 + (midN - 0.5) * 0.1 + (fineN - 0.5) * 0.06 - seam * 0.22;

      const base = 136 + panelVar + (lowN - 0.5) * 14 + (midN - 0.5) * 12 - seam * 15;
      let r = base + 3;
      let g = base + 6;
      let b = base + 6;

      if (drip > 0.05) {
        const d = drip * 0.24;
        r = r * (1 - d) + 104 * d;
        g = g * (1 - d) + 78 * d;
        b = b * (1 - d) + 64 * d;
      }

      const o = idx * 4;
      albedo[o] = clampByte(r);
      albedo[o + 1] = clampByte(g);
      albedo[o + 2] = clampByte(b);
      albedo[o + 3] = 255;

      orm[o] = clampByte((1 - seam * 0.2) * 255);
      orm[o + 1] = clampByte(clamp(0.72 + (midN - 0.5) * 0.16 + drip * 0.14, 0.42, 0.96) * 255);
      orm[o + 2] = clampByte(0.11 * 255);
      orm[o + 3] = 255;
    }
  }

  return {
    size,
    albedo,
    normal: heightFieldToNormalMap(height, size, 2.8),
    orm,
  };
}

// ---------------------------------------------------------------------------
// 3. Dedicated Weather Deck PBR textures (weathered steel/timber deck planking).
// ---------------------------------------------------------------------------

function buildDeckTextures(size: number): MerchantTextureLayer {
  const albedo = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);
  const nz = getNoise();

  const plankCols = 24; // athwartships plank strips
  const buttRows = 5; // longitudinal plank end joints
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const idx = y * size + x;

      const lowN = sampleNoise(nz.low, u, v, 1, 1);
      const midN = sampleNoise(nz.mid, u, v, 2, 2);
      const fineN = sampleNoise(nz.fine, u, v, 3, 6);
      const grainN = sampleNoise(nz.fine, u * 4, v * 0.4, 2, 1);
      const rustN = sampleNoise(nz.rust, u, v, 2, 2);

      const pColF = u * plankCols;
      const pCol = Math.floor(pColF);
      const cellU = pColF - pCol;

      const buttShift = hash2(pCol, 19);
      const pRowF = v * buttRows + buttShift;
      const pRow = Math.floor(pRowF);
      const cellV = pRowF - pRow;

      // Dark pitched oakum caulk seams between planks & staggered butt ends.
      const caulkU = cellU < 0.09 ? 1 - cellU / 0.09 : 0;
      const caulkV = cellV < 0.026 ? 1 - cellV / 0.026 : 0;
      const caulk = Math.max(caulkU, caulkV);

      const plankTone = (hash2(pCol, pRow) - 0.5) * 18;
      height[idx] = 0.5 + (grainN - 0.5) * 0.1 + (fineN - 0.5) * 0.06 - caulk * 0.34;

      // Weathered grey-brown salt-washed North Atlantic merchant timber/steel deck.
      const saltWear = clamp((lowN - 0.42) * 1.1, 0, 0.45);
      let r = 88 + plankTone + (grainN - 0.5) * 14 + saltWear * 26;
      let g = 82 + plankTone * 0.92 + (grainN - 0.5) * 12 + saltWear * 25;
      let b = 71 + plankTone * 0.85 + (grainN - 0.5) * 10 + saltWear * 22;

      // Oil/cargo dark patches & rusty steel deck fitting stains.
      const grease = clamp((0.36 - midN) * 2.2, 0, 0.48);
      r *= 1 - grease * 0.45;
      g *= 1 - grease * 0.46;
      b *= 1 - grease * 0.44;

      const rustSpot = clamp((rustN - 0.68) * 2.4, 0, 0.52);
      if (rustSpot > 0.02) {
        r = r * (1 - rustSpot) + 102 * rustSpot;
        g = g * (1 - rustSpot) + 56 * rustSpot;
        b = b * (1 - rustSpot) + 36 * rustSpot;
      }

      // Dark caulking seams.
      if (caulk > 0.05) {
        const c = caulk * 0.62;
        r *= 1 - c;
        g *= 1 - c;
        b *= 1 - c;
      }

      const o = idx * 4;
      albedo[o] = clampByte(r);
      albedo[o + 1] = clampByte(g);
      albedo[o + 2] = clampByte(b);
      albedo[o + 3] = 255;

      orm[o] = clampByte((1 - caulk * 0.32) * 255);
      orm[o + 1] = clampByte(clamp(0.82 - grease * 0.25 + (fineN - 0.5) * 0.12, 0.35, 0.97) * 255);
      orm[o + 2] = clampByte(0.05 * 255);
      orm[o + 3] = 255;
    }
  }

  return {
    size,
    albedo,
    normal: heightFieldToNormalMap(height, size, 3.8),
    orm,
  };
}

// ---------------------------------------------------------------------------
// 4. Palette PBR swatch atlas (with per-material tactile micro-relief & normal map).
// ---------------------------------------------------------------------------

function buildPaletteTextures(size: number): MerchantTextureLayer {
  const albedo = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size).fill(0.5);
  const nz = getNoise();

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
      const lv = (y - y0 + 0.5) / Math.max(1, y1 - y0);
      for (let x = x0; x < x1; x++) {
        const lu = (x - x0 + 0.5) / Math.max(1, x1 - x0);
        const idx = y * size + x;
        const n = sampleNoise(nz.mid, lu, lv, 2, 2) - 0.5;
        const f = sampleNoise(nz.fine, lu, lv, 4, 4) - 0.5;

        let hMod = n * 0.14;
        let lumMod = n * 16;
        let roughMod = n * 0.08;
        let ao = 1;

        switch (sw.pattern) {
          case 'canvas': {
            // Woven heavy canvas tarpaulin + subtle diagonal cloth creases.
            const weave = Math.sin(lu * Math.PI * 16) * Math.sin(lv * Math.PI * 16) * 0.06;
            const fold = Math.sin((lu * 2.2 + lv * 1.4) * Math.PI * 2) * 0.08;
            hMod = weave + fold + n * 0.1;
            lumMod = fold * 65 + n * 18;
            ao = 0.94 + fold * 0.4;
            break;
          }
          case 'wood': {
            // Directional plank grain + slat seams.
            const grain = (sampleNoise(nz.fine, lu * 3, lv * 0.5, 2, 1) - 0.5) * 0.2;
            const slat = (lu * 4) % 1 < 0.08 ? -0.22 : 0;
            hMod = grain + slat;
            lumMod = grain * 80 + slat * 90;
            ao = slat < 0 ? 0.78 : 0.98;
            break;
          }
          case 'funnel': {
            // Vertical soot streaking + riveted steel band shimmer.
            const soot = (sampleNoise(nz.rust, lu * 3, lv * 0.5, 2, 1) - 0.5) * 0.25;
            hMod = soot * 0.4 + f * 0.08;
            lumMod = soot * 35;
            roughMod = soot * 0.15;
            break;
          }
          case 'glass':
            hMod = 0;
            lumMod = (lv - 0.5) * 14;
            roughMod = 0;
            break;
          case 'rust':
            hMod = n * 0.3 + f * 0.25;
            lumMod = n * 28 + f * 18;
            roughMod = 0.05;
            break;
          case 'metal':
            hMod = f * 0.06;
            lumMod = n * 12;
            break;
          default: {
            // Painted marine steel: subtle plate seam + brush texture.
            const seam = lv < 0.08 || lu < 0.08 ? -0.14 : 0;
            hMod = n * 0.14 + f * 0.08 + seam;
            lumMod = n * 18 + seam * 45;
            break;
          }
        }

        height[idx] = clamp(0.5 + hMod, 0, 1);
        const o = idx * 4;
        albedo[o] = clampByte(sw.color[0] + lumMod);
        albedo[o + 1] = clampByte(sw.color[1] + lumMod);
        albedo[o + 2] = clampByte(sw.color[2] + lumMod);
        albedo[o + 3] = 255;

        orm[o] = clampByte(clamp(ao, 0.5, 1) * 255);
        orm[o + 1] = clampByte(clamp(sw.roughness + roughMod, 0.04, 0.98) * 255);
        orm[o + 2] = clampByte(sw.metallic * 255);
        orm[o + 3] = 255;
      }
    }
  }

  return {
    size,
    albedo,
    normal: heightFieldToNormalMap(height, size, 2.4),
    orm,
  };
}

// ---------------------------------------------------------------------------
// 5. Scorched Torn-Steel & Fracture Interior PBR texture (`damage` slot).
// ---------------------------------------------------------------------------

function buildDamageTextures(size: number): MerchantTextureLayer {
  const albedo = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);
  const nz = getNoise();

  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const idx = y * size + x;
      const lowN = sampleNoise(nz.low, u, v, 2, 2);
      const midN = sampleNoise(nz.mid, u, v, 4, 4);
      const fineN = sampleNoise(nz.fine, u, v, 6, 6);
      const rustN = sampleNoise(nz.rust, u, v, 3, 3);

      // Jagged crinkled torn-steel ridges & blackened scorched pockets.
      const crinkle = Math.abs(midN - 0.5) * 2;
      height[idx] = clamp(0.25 + crinkle * 0.5 + fineN * 0.25, 0, 1);

      // Base charred soot steel with rusty scorched ridges & bare torn metal glints.
      const heatRust = clamp((rustN - 0.52) * 2.2, 0, 0.75);
      const bareEdge = clamp((crinkle - 0.72) * 3.0, 0, 0.45);
      const r = 20 + lowN * 18 + heatRust * 78 + bareEdge * 62;
      const g = 19 + lowN * 15 + heatRust * 34 + bareEdge * 60;
      const b = 19 + lowN * 14 + heatRust * 18 + bareEdge * 64;

      const o = idx * 4;
      albedo[o] = clampByte(r);
      albedo[o + 1] = clampByte(g);
      albedo[o + 2] = clampByte(b);
      albedo[o + 3] = 255;

      const ao = clamp(0.32 + crinkle * 0.65, 0.25, 1);
      orm[o] = clampByte(ao * 255);
      orm[o + 1] = clampByte(clamp(0.92 - bareEdge * 0.45, 0.38, 0.98) * 255);
      orm[o + 2] = clampByte(clamp(0.18 + bareEdge * 0.65, 0.08, 0.85) * 255);
      orm[o + 3] = 255;
    }
  }

  return {
    size,
    albedo,
    normal: heightFieldToNormalMap(height, size, 5.2),
    orm,
  };
}

// ---------------------------------------------------------------------------
// 6. Tiling micro-detail texture (Babylon detailMap format: R=diff, G=nX, B=rough, A=nY).
// ---------------------------------------------------------------------------

function buildDetailTexture(size: number): MerchantDetailTexture {
  const field = generateTileableHeightField(size, 1949, 4, 16);
  const data = new Uint8Array(size * size * 4);
  const h = (x: number, y: number): number =>
    field[((y + size) % size) * size + ((x + size) % size)] ?? 0.5;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const c = h(x, y);
      const dx = (h(x + 1, y) - h(x - 1, y)) * 2.2;
      const dy = (h(x, y + 1) - h(x, y - 1)) * 2.2;
      const o = (y * size + x) * 4;
      data[o] = clampByte(128 + (c - 0.5) * 42); // subtle diffuse grain
      data[o + 1] = clampByte(128 - dx * 120); // normal X
      data[o + 2] = clampByte(128 + (0.5 - c) * 44); // roughness grain
      data[o + 3] = clampByte(128 - dy * 120); // normal Y
    }
  }
  return { size, data };
}

// ---------------------------------------------------------------------------
// 7. Alpha-masked upward-fanning blast scorch & soot halo around torpedo breaches.
// ---------------------------------------------------------------------------

function buildScorchTexture(size: number): MerchantScorchTexture {
  const data = new Uint8Array(size * size * 4);
  const nz = getNoise();

  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size; // 0 = bottom, 1 = top (upward soot plume)
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const n1 = sampleNoise(nz.mid, u, v, 3, 3);
      const n2 = sampleNoise(nz.fine, u, v, 7, 7);
      const streak = sampleNoise(nz.rust, u * 1.8, v * 0.45, 4, 1);

      // Blast origin sits slightly below center (u=0.5, v=0.38); soot fans upward toward v=0.95.
      const dx = (u - 0.5) * 2.15;
      const dyRaw = v - 0.38;
      // Asymmetric ellipse: tighter below the waterline, stretched flame/soot plume upward.
      const dy = dyRaw < 0 ? dyRaw * 2.9 : dyRaw * 1.42;
      const fanWidth = dyRaw > 0 ? 1 + dyRaw * 0.65 : 1;
      const dist = Math.hypot(dx / fanWidth, dy);

      // Ragged torn blast edge using multi-octave noise + upward smoke tongues.
      const edgeNoise =
        (n1 - 0.5) * 0.42 + (n2 - 0.5) * 0.22 + (dyRaw > 0 ? (streak - 0.5) * 0.35 : 0);
      const rim = 0.86 + edgeNoise;
      // Clean border fade so edges never clip against the quad perimeter.
      const borderFade =
        clamp(Math.min(u, 1 - u) / 0.14, 0, 1) * clamp(Math.min(v, 1 - v) / 0.14, 0, 1);
      const body = clamp((rim - dist) / 0.42, 0, 1);
      const alpha = Math.pow(body, 1.35) * borderFade * (0.72 + 0.28 * n1);

      // Deep blackened char core transitioning into brown-rust scorched/blistered paint fringe.
      const charCore = clamp(1 - dist / 0.58, 0, 1);
      const blisterRing = clamp(1 - Math.abs(dist - 0.56) / 0.24, 0, 1) * (0.4 + 0.6 * n2);
      const r = 14 + (1 - charCore) * 32 + blisterRing * 64;
      const g = 13 + (1 - charCore) * 24 + blisterRing * 28;
      const b = 13 + (1 - charCore) * 22 + blisterRing * 16;

      const o = (y * size + x) * 4;
      data[o] = clampByte(r);
      data[o + 1] = clampByte(g);
      data[o + 2] = clampByte(b);
      data[o + 3] = clampByte(alpha * 242);
    }
  }
  return { size, data };
}

function clampByte(v: number): number {
  return Math.round(Math.min(255, Math.max(0, v)));
}
