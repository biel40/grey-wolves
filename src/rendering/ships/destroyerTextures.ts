import type { NavalShipState } from '../../simulation/types.ts';
import { paintHeight } from './destroyerHull.ts';
import type { HullSectionProfile } from './hullFracture.ts';
import {
  DESTROYER_DIMENSIONS,
  DESTROYER_SECTION_PROFILE,
  type DestroyerDimensions,
} from './destroyerGeometry.ts';
import { clamp } from '../../simulation/math.ts';
import { generateTileableHeightField, heightFieldToNormalMap } from '../proceduralTextures.ts';
import {
  G_PENNANTS,
  DESTROYER_PALETTE_COLS,
  DESTROYER_PALETTE_ROWS,
  DESTROYER_SWATCHES,
} from './destroyerConstruction.ts';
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

export interface DestroyerPaint {
  dimensions: DestroyerDimensions;
  profile: HullSectionProfile;
  pennant: 'H31' | 'G03';
  centre: number;
  hawseZ: number;
}

const griffin: DestroyerPaint = {
  dimensions: DESTROYER_DIMENSIONS,
  profile: DESTROYER_SECTION_PROFILE,
  pennant: 'H31',
  centre: 22,
  hawseZ: 43.2,
};

export function getDestroyerTextures(size: number): DestroyerTextureBundle {
  return shipPaint(size, griffin, bundleCache);
}

export function shipPaint(
  size: number,
  paint: DestroyerPaint,
  cache: Map<number, DestroyerTextureBundle>,
): DestroyerTextureBundle {
  const cached = cache.get(size);
  if (cached) return cached;
  const shared = getMerchantTextures(size);
  const panelSize = Math.max(64, Math.min(512, size));
  const bundle = {
    hull: buildHullTextures(size, paint),
    superstructure: buildSuperstructureTextures(panelSize, paint.pennant === 'G03'),
    deck: buildDeckTextures(panelSize),
    palette: buildPaletteTextures(Math.max(64, Math.min(256, size))),
    damage: shared.damage,
    detail: shared.detail,
    scorch: shared.scorch,
  };
  cache.set(size, bundle);
  return bundle;
}

/** A strip has both faces. The patrols share Griffin's GPU material and geometry.
 * Select on spawn, before any subsequent breach or split can rebuild the hull. */
export function hullPaintStrip(ship: Pick<NavalShipState, 'name' | 'shipClass'>): number {
  if (ship.shipClass !== 'gClassDestroyer') return 0;
  if (ship.name.startsWith('HMS Greyhound')) return 1;
  if (ship.name.startsWith('HMS Garland')) return 2;
  return 0;
}

/** Narrow RN block lettering in metres. Signed distance to the paint, in the local
 * upright reading direction. Filtering the edge avoids a pixel staircase on low. */
function mark(text: string, x: number, y: number, footprint: number): number {
  const i = Math.round(x / 1.26);
  if (Math.abs(i) > 1 || Math.abs(y) > 0.94) return 0;
  const ch = text[i + 1];
  const u = x - i * 1.26;
  const a = Math.abs(u),
    b = Math.abs(y);
  const edge = Math.max(a - 0.485, b - 0.86, (a + b - 1.17) * 0.707);
  let dist = 0;
  if (ch === 'H') dist = Math.max(edge, Math.min(0.306 - a, b - 0.09));
  else if (ch === '1')
    dist = Math.max(
      b - 0.86,
      Math.min(a - 0.091, Math.max(Math.abs(y - u - 0.82) - 0.09, -u - 0.34, u)),
    );
  else {
    const ring = Math.abs(edge + 0.093) - 0.093;
    if (ch === '0') dist = ring;
    else if (ch === '5') {
      dist = Math.min(Math.max(ring, Math.min(0.74 - b, u * y)), Math.max(b - 0.086, a - 0.384));
    } else if (ch === '7') {
      dist = Math.min(
        Math.max(a - 0.48, Math.abs(y - 0.77) - 0.09),
        Math.max(b - 0.85, Math.abs(u - 0.38 * y - 0.064) - 0.091),
      );
    } else if (ch === '3') {
      dist = Math.min(
        Math.max(ring, Math.min(-u, 0.74 - b)),
        Math.max(b - 0.09, a - 0.38, -u - 0.21),
      );
    } else {
      dist = Math.min(
        Math.max(ring, Math.min(u - 0.28, 0.54 - y, y + 0.012)),
        Math.max(b - 0.071, a - 0.45, -u + 0.025),
      );
    }
  }
  return clamp(0.5 - dist / footprint, 0, 1);
}

/** Angular panels running obliquely across the strakes. Not a traced camouflage photograph. */
function disruptive(u: number, y: number): boolean {
  const p = u * 100;
  return (
    (p > 5 + y * 1.46 && p < 13 + y * 0.53) ||
    (p > 20 - y * 0.3 && p < 24 + y * 1.48) ||
    (p > 38 + y * 1.83 && p < 53 - y * 0.91) ||
    (p > 57 + y * 0.82 && p < 62 + y * 1.32) ||
    (p > 72 + y * 1.45 && p < 81 + y * 0.25 && y < 3.49 + (p - 78) * 0.42) ||
    p > 95 - y * 1.81
  );
}

function buildHullTextures(size: number, paint: DestroyerPaint): MerchantTextureLayer {
  const { dimensions: d, profile, centre, hawseZ, pennant } = paint;
  const h = paintHeight(d, profile);
  const tribal = pennant === 'G03';
  const pixel = d.lengthOverallM / size;
  const inkCentre = Math.round((centre / pixel) * 2) * pixel * 0.5;
  const n = getNoise();
  const albedo = new Uint8Array(size * size * 4),
    orm = new Uint8Array(size * size * 4),
    height = new Float32Array(size * size);
  const strips = tribal ? 1 : G_PENNANTS.length;
  // A pair of strips per ship. All distances including welds and scuttles are
  // measured on the hull, so an 11:1 aspect ratio cannot distort the markings.
  for (let px = 0; px < size; px++) {
    const u = (px + 0.5) / size,
      z = (u - 0.5) * d.lengthOverallM;
    const deck = profile.deckY(z);
    const upper = z > d.forecastleBreakZ + 0.32 && z < hawseZ - 1.48;
    const lower = u > 0.063 && u < 0.866;
    const upperY = deck - 0.76;
    const pitch = tribal ? 1.67 : 1.75;
    const upperDz = z - Math.round(z / pitch) * pitch;
    const lowerDz = z - (Math.round((z - 0.57) / 2.13) * 2.13 + 0.57);
    const runs = hash2(Math.floor(z * 4.4), 33);
    const hawse = Math.abs(z - hawseZ);
    const boot = 0.29 + 0.055 * sampleNoise(n.mid, u, 0.21, 4);
    for (let py = 0; py < size; py++) {
      const strip = ((py + 0.5) * strips) / size;
      const port = strip % 1 >= 0.5;
      const v = (strip * 2) % 1;
      const y = v * h - d.draughtM;
      const course = (y + 4.4) / 1.21,
        row = Math.floor(course);
      const plate = (z + 60) / 5.65 + (row % 2) * 0.5;
      const join = Math.abs(plate - Math.round(plate)) * 5.65;
      const seam = Math.abs(course - Math.round(course)) * 1.21;
      const weld = Math.max(
        0.88 * clamp(1 - seam / 0.045, 0, 1),
        0.59 * clamp(1 - join / Math.max(0.062, pixel), 0, 1),
      );
      const rivets =
        seam > 0.054 && seam < 0.09 && Math.abs(z / 0.23 - Math.round(z / 0.23)) < 0.158;
      const panel = hash2(Math.floor(plate), row) - 0.5;
      const coarse = sampleNoise(n.low, u, v, 1, 1);
      const grit = sampleNoise(n.fine, u, v, 8, 2);
      const rain = sampleNoise(n.rust, u, v, 18, 0.54);
      const damp = clamp(1 - (y - boot) / 1.03, 0, 1);
      const lipSeam = Math.abs(y - deck + 0.22) < 0.055;
      const tone =
        panel * 10 +
        (coarse - 0.5) * 22 +
        (grit - 0.5) * 12 +
        (rain - 0.5) * 19 -
        weld * 19 -
        (rivets ? 13 : 0) -
        (lipSeam ? 18 : 0);
      let grey = tribal ? (disruptive(u, y) ? 83 : 133) : 121;
      if (!tribal && (u < 0.19 - y * 0.019 || u > 0.87 + y * 0.02)) grey -= 17;
      let r = grey + tone,
        g = r + 11,
        b = r + 19;
      let rough = 0.701 + panel * 0.095 + (grit - 0.5) * 0.11;
      let metal = 0.115,
        ao = 0.98 - weld * 0.127;
      let relief = 0.52 - weld * 0.082 + (rivets ? 0.043 : 0) + (grit - 0.5) * 0.052;
      if (y < -0.61) {
        r = 91 + tone;
        g = 37 + tone * 0.71;
        b = 31 + tone * 0.55;
        rough = 0.78;
        metal = 0.07;
      } else if (y < boot) {
        const crust = Math.max(0, 1 - Math.abs(y - 0.14) * 4.3) * rain;
        r = 35 + tone * 0.35 + crust * 46;
        g = r + 4;
        b = r + 6 - crust * 15;
        rough = 0.38 + crust * 0.17;
      } else {
        const dy = upper && y > 2.65 ? upperY - y : 1.45 - y;
        const dx = upper && y > 2.65 ? upperDz : lowerDz;
        const scuttle = (upper && y > 2.65) || (lower && y <= 2.65);
        const radius = Math.sqrt(dx * dx + dy * dy);
        const fromHawse = deck - 1.04 - y;
        const fromLip = deck - y;
        const streak = clamp((rain - 0.31) * 3.2, 0, 1);
        const anchor =
          fromHawse > 0
            ? Math.max(0, 1 - hawse / 0.61) *
              Math.max(0, 1 - fromHawse / 3) *
              (0.17 + 0.62 * streak)
            : 0;
        const weep =
          scuttle && dy > 0.1
            ? Math.max(0, 1 - dy / 1.32) * Math.max(0, 1 - Math.abs(dx) / 0.17)
            : 0;
        const rust = clamp(
          anchor +
            (0.66 * weep +
              Math.max(0, runs - 0.68) * Math.max(0, 1 - fromLip / 2.1) +
              0.14 * damp) *
              streak,
          0,
          0.63,
        );
        const salt =
          (rain - 0.5) * damp * 29 +
          Math.max(0, streak - 0.47) * Math.max(0, 1 - fromLip / 4.5) * 15;
        r += (119 - r) * rust - damp * 19 + salt;
        g += (58 - g) * rust - damp * 20 + salt;
        b += (29 - b) * rust - damp * 24 + salt;
        rough += rust * 0.22 - damp * 0.25;
        metal -= rust * 0.09;
        if (scuttle && radius < 0.208) {
          const rim = radius > 0.139;
          r = rim ? r * 0.94 : 16;
          g = rim ? g * 0.94 : 23;
          b = rim ? b * 0.94 : 28;
          ao = rim ? 0.94 : 0.49;
          relief = rim ? 0.675 : 0.27;
          rough = rim ? 0.59 : 0.31;
        }
        if (Math.abs(z - centre) < 2.06) {
          const ink =
            mark(
              tribal ? pennant : G_PENNANTS[Math.floor(strip)]!,
              (z - inkCentre) * (port ? -1 : 1),
              y - (tribal ? 2.65 : 2.55),
              pixel,
            ) *
            (0.88 + 0.12 * grit);
          r += (222 - r) * ink;
          g += (225 - g) * ink;
          b += (216 - b) * ink;
        }
      }
      const i = py * size + px,
        o = i * 4;
      albedo[o] = r;
      albedo[o + 1] = g;
      albedo[o + 2] = b;
      albedo[o + 3] = 255;
      orm[o] = ao * 255;
      orm[o + 1] = clamp(rough, 0.22, 0.93) * 255;
      orm[o + 2] = metal * 255;
      orm[o + 3] = 255;
      height[i] = relief;
    }
  }
  return { size, albedo, orm, normal: heightFieldToNormalMap(height, size, 1.32) };
}
function buildSuperstructureTextures(size: number, tribal: boolean): MerchantTextureLayer {
  const n = getNoise();
  const albedo = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);

  for (let py = 0; py < size; py++) {
    const v = (py + 0.5) / size;
    const row = Math.floor(v * 5);
    const rf = (v * 5) % 1;
    const rSeam = rf < 0.012 || rf > 0.988 ? 1 : 0;

    for (let px = 0; px < size; px++) {
      const u = (px + 0.5) / size;
      const col = Math.floor(u * 3 + (row & 1) * 0.5);
      const cf = (u * 3 + (row & 1) * 0.5) % 1;
      const cSeam = cf < 0.008 || cf > 0.992 ? 1 : 0;
      const seam = Math.max(rSeam, cSeam);

      const pv = (hash2(col, row) - 0.5) * 10;
      const lo = sampleNoise(n.low, u, v, 2, 2);
      const md = sampleNoise(n.mid, u, v, 6, 6);
      const streak = sampleNoise(n.rust, u * 10, v * 1.5, 1, 1);
      const grime = clamp((streak - 0.51) * 0.88, 0, 0.34);

      const baseR = (tribal ? 133 : 126) + pv + (lo - 0.5) * 12;
      const baseG = baseR + 10;
      const baseB = baseR + 17;

      const r = baseR * (1 - grime) + 84 * grime;
      const g = baseG * (1 - grime) + 74 * grime;
      const b = baseB * (1 - grime) + 66 * grime;

      const idx = py * size + px;
      const o = idx * 4;
      albedo[o] = clamp(Math.round(r), 0, 255);
      albedo[o + 1] = clamp(Math.round(g), 0, 255);
      albedo[o + 2] = clamp(Math.round(b), 0, 255);
      albedo[o + 3] = 255;

      orm[o] = seam ? 224 : 248;
      orm[o + 1] = clamp(Math.round((0.705 + (md - 0.5) * 0.14 + grime * 0.2) * 255), 0, 255);
      orm[o + 2] = 26;
      orm[o + 3] = 255;

      height[idx] = clamp(0.54 - seam * 0.085 + (md - 0.5) * 0.06, 0, 1);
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
    const row = Math.floor(v * 7);
    const rf = (v * 7) % 1;
    const rSeam = rf < 0.014 || rf > 0.986 ? 1 : 0;

    for (let px = 0; px < size; px++) {
      const u = (px + 0.5) / size;
      const col = Math.floor(u * 3);
      const cf = (u * 3) % 1;
      const cSeam = cf < 0.009 || cf > 0.991 ? 1 : 0;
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

      orm[o] = seam ? 220 : 242;
      orm[o + 1] = clamp(Math.round((0.76 + (fn - 0.5) * 0.12) * 255), 0, 255);
      orm[o + 2] = 34;
      orm[o + 3] = 255;

      height[idx] = clamp(0.55 - seam * 0.1 + (fn - 0.5) * 0.1, 0, 1);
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
      // Bottom half-row is a 2:1 White Ensign: St George's cross and Union canton.
      let cloth = sw;
      if (row === 3 && col < 4) {
        const x = u * 2,
          y = (v - 0.75) * 4;
        const { ensignWhite: white, ensignRed: red, ensignBlue: blue } = DESTROYER_SWATCHES;
        cloth = Math.abs(x - 0.5) < 0.029 || Math.abs(y - 0.5) < 0.057 ? red : white;
        if (x < 0.471 && y < 0.443) {
          const a = x / 0.471 - 0.5,
            b = y / 0.443 - 0.5,
            diag = Math.abs(Math.abs(a) - Math.abs(b));
          const saltire = a * b > 0 ? b - a : a + b;
          cloth =
            Math.abs(a) < 0.053 || Math.abs(b) < 0.106
              ? red
              : Math.abs(a) < 0.083 || Math.abs(b) < 0.167
                ? white
                : diag < 0.104
                  ? saltire * a > 0 && diag < 0.074
                    ? red
                    : white
                  : blue;
        }
      }
      const delta = (fn - 0.5) * 14;

      const idx = py * size + px;
      const o = idx * 4;
      albedo[o] = clamp(Math.round(cloth.color[0] + delta), 0, 255);
      albedo[o + 1] = clamp(Math.round(cloth.color[1] + delta), 0, 255);
      albedo[o + 2] = clamp(Math.round(cloth.color[2] + delta), 0, 255);
      albedo[o + 3] = 255;

      orm[o] = 245;
      orm[o + 1] = clamp(Math.round((cloth.roughness + (fn - 0.5) * 0.08) * 255), 0, 255);
      orm[o + 2] = clamp(Math.round(cloth.metallic * 255), 0, 255);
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
