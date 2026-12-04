import { clamp } from '../../simulation/math.ts';
import { createRng, generateTileableHeightField } from '../proceduralTextures.ts';

/**
 * Procedural RGBA8 particle textures for naval effects (pure, deterministic, no image files).
 * Atlases are 2 x 2 cells so particles pick a random cell and avoid repeating shapes.
 */
export interface TextureData {
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
}

type CellShader = (u: number, v: number, noise: number, cell: number) => readonly [number, number];

/** Builds a 2 x 2 atlas; `shade(u, v, noise, cell)` returns [luminance, alpha] in [0, 1]. */
function atlas(cellSize: number, seed: number, shade: CellShader, baseCells = 4): TextureData {
  const size = cellSize * 2;
  const data = new Uint8Array(size * size * 4);
  for (let cell = 0; cell < 4; cell++) {
    const noise = generateTileableHeightField(cellSize, seed + cell * 97, 4, baseCells);
    const ox = (cell % 2) * cellSize;
    const oy = Math.floor(cell / 2) * cellSize;
    for (let y = 0; y < cellSize; y++) {
      for (let x = 0; x < cellSize; x++) {
        const u = ((x + 0.5) / cellSize) * 2 - 1;
        const v = ((y + 0.5) / cellSize) * 2 - 1;
        const [lum, alpha] = shade(u, v, noise[y * cellSize + x] ?? 0, cell);
        const o = ((oy + y) * size + ox + x) * 4;
        const l = Math.round(clamp(lum, 0, 1) * 255);
        data[o] = l;
        data[o + 1] = l;
        data[o + 2] = l;
        data[o + 3] = Math.round(clamp(alpha, 0, 1) * 255);
      }
    }
  }
  return { data, width: size, height: size };
}

/**
 * Billowing smoke / mist puffs: lumpy cauliflower edge, soft core, self-shadowed underside.
 * The cell border is fully transparent so atlas bleeding never shows.
 */
export function cloudAtlas(cellSize = 64, seed = 4101): TextureData {
  return atlas(cellSize, seed, (u, v, n, cell) => {
    const r = Math.hypot(u * (1 + cell * 0.06), v);
    const edge = 0.62 + (n - 0.5) * 0.7;
    const body = clamp((edge - r) / 0.32, 0, 1);
    const alpha = body * body * (0.55 + 0.45 * n);
    // Lit from above: the lower half of each puff is darker (v grows downward).
    const lum = 0.78 + 0.22 * n - 0.2 * clamp(v * 0.5 + 0.25, 0, 1);
    return [lum, alpha];
  });
}

/**
 * Thrown water: ragged clumps of droplets with a torn, noisy edge, never a clean circle
 * or a thin streak.
 */
export function sprayAtlas(cellSize = 64, seed = 4202): TextureData {
  return atlas(
    cellSize,
    seed,
    (u, v, n, cell) => {
      const squeeze = 1 + cell * 0.12;
      const r = Math.hypot(u * squeeze, v) + (n - 0.5) * 0.45;
      const clumps = clamp((n - 0.3) / 0.35, 0, 1);
      const core = clamp((0.92 - r) / 0.5, 0, 1);
      const alpha = core * core * (0.3 + 0.7 * clumps);
      return [0.84 + 0.16 * n, alpha];
    },
    6,
  );
}

/** Flame tongues: a teardrop narrowing upward (−V), torn by noise. */
export function flameAtlas(cellSize = 64, seed = 4303): TextureData {
  return atlas(cellSize, seed, (u, v, n) => {
    const up = clamp((1 - v) / 2, 0, 1); // 0 at the bottom, 1 at the top
    const width = 0.75 * (1 - up * 0.8) + (n - 0.5) * 0.35;
    const across = Math.abs(u) / Math.max(0.05, width);
    const body = clamp(1 - across, 0, 1) * clamp((1 - Math.abs(v)) / 0.35, 0, 1);
    const alpha = Math.pow(body, 1.3) * (0.6 + 0.4 * n);
    return [0.75 + 0.25 * (1 - up), alpha];
  });
}

/** Air bubbles: a bright rim and a glint, plus small clusters in two cells. */
export function bubbleAtlas(cellSize = 32, seed = 4404): TextureData {
  const rng = createRng(seed);
  const clusters: number[][] = [];
  for (let cell = 0; cell < 4; cell++) {
    const count = cell < 2 ? 1 : 4 + cell;
    const list: number[] = [];
    for (let i = 0; i < count; i++) {
      const radius = count === 1 ? 0.8 : 0.18 + rng() * 0.22;
      const spread = count === 1 ? 0 : 0.55;
      list.push((rng() * 2 - 1) * spread, (rng() * 2 - 1) * spread, radius);
    }
    clusters.push(list);
  }
  return atlas(cellSize, seed, (u, v, _n, cell) => {
    const list = clusters[cell] ?? [];
    let alpha = 0;
    for (let i = 0; i < list.length; i += 3) {
      const r = Math.hypot(u - (list[i] ?? 0), v - (list[i + 1] ?? 0)) / (list[i + 2] ?? 1);
      if (r > 1) continue;
      const rim = Math.exp(-((r - 0.82) ** 2) / 0.014);
      const glint = Math.exp(
        -(
          (u - (list[i] ?? 0) + 0.3 * (list[i + 2] ?? 1)) ** 2 +
          (v - (list[i + 1] ?? 0) + 0.3 * (list[i + 2] ?? 1)) ** 2
        ) / 0.01,
      );
      alpha = Math.max(alpha, rim * 0.85 + glint * 0.7 + 0.06);
    }
    return [1, alpha];
  });
}

/** Splintered plating and planking: irregular dark polygons. */
export function debrisAtlas(cellSize = 32, seed = 4505): TextureData {
  const rng = createRng(seed);
  const shapes: number[][] = [];
  for (let cell = 0; cell < 4; cell++) {
    const corners = 4 + Math.floor(rng() * 3);
    const radii: number[] = [];
    for (let i = 0; i < corners; i++) radii.push(0.35 + rng() * 0.6);
    shapes.push(radii);
  }
  return atlas(cellSize, seed, (u, v, n, cell) => {
    const radii = shapes[cell] ?? [1];
    const angle = (Math.atan2(v, u) / (Math.PI * 2) + 1) % 1;
    const f = angle * radii.length;
    const i = Math.floor(f);
    const a = radii[i % radii.length] ?? 1;
    const b = radii[(i + 1) % radii.length] ?? 1;
    const limit = a + (b - a) * (f - i);
    const inside = Math.hypot(u, v) < limit ? 1 : 0;
    return [0.35 + 0.4 * n, inside];
  });
}

/**
 * Directional glowing metal spark streak: incandescent hot head tapering cleanly along Y so
 * stretched billboards read as flying molten steel sparks instead of round dots.
 */
export function sparkTexture(size = 64): TextureData {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const v = ((y + 0.5) / size) * 2 - 1; // -1..1 along streak
    for (let x = 0; x < size; x++) {
      const u = ((x + 0.5) / size) * 2 - 1; // -1..1 across streak
      const lengthProfile = clamp(1 - Math.abs(v), 0, 1);
      const halfWidth = 0.08 + 0.16 * Math.pow(lengthProfile, 1.3);
      const across = Math.abs(u) / halfWidth;
      const core = Math.exp(-across * across * 2.4) * Math.pow(lengthProfile, 0.75);
      const hotTip = Math.exp(-((u * 3.8) ** 2 + ((v - 0.15) * 2.2) ** 2)) * 0.9;
      const alpha = clamp(core + hotTip, 0, 1);
      const o = (y * size + x) * 4;
      data[o] = 255;
      data[o + 1] = Math.round(clamp(0.72 + 0.28 * hotTip, 0, 1) * 255);
      data[o + 2] = Math.round(clamp(0.32 + 0.65 * hotTip, 0, 1) * 255);
      data[o + 3] = Math.round(alpha * 255);
    }
  }
  return { data, width: size, height: size };
}

/**
 * Turbulent dark blast / soot smoke 2x2 atlas with jagged convective edges and heavy
 * underside self-shadowing (distinct from soft white clouds).
 */
export function blastSmokeAtlas(cellSize = 64, seed = 4606): TextureData {
  return atlas(
    cellSize,
    seed,
    (u, v, n, cell) => {
      const stretch = 1 + (cell % 2) * 0.14;
      const r = Math.hypot(u * stretch, v * (1.08 - (cell >> 1) * 0.1));
      const ragged = 0.54 + (n - 0.5) * 0.78;
      const body = clamp((ragged - r) / 0.26, 0, 1);
      const alpha = Math.pow(body, 1.4) * (0.62 + 0.38 * n);
      const lum = 0.58 + 0.36 * n - 0.26 * clamp(v * 0.55 + 0.3, 0, 1);
      return [lum, alpha];
    },
    5,
  );
}

/**
 * Radial scorch & shell-impact hull damage texture: dark jagged inner breach surrounded by
 * radially streaked carbon soot and blistered steel paint edge (transparent outside).
 */
export function hullScorchTexture(size = 128, seed = 4707): TextureData {
  const noise = generateTileableHeightField(size, seed, 4, 6);
  const fine = generateTileableHeightField(size, seed + 53, 3, 12);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = ((x + 0.5) / size) * 2 - 1;
      const v = ((y + 0.5) / size) * 2 - 1;
      const r = Math.hypot(u, v);
      const angle = Math.atan2(v, u);
      const n = noise[y * size + x] ?? 0.5;
      const f = fine[y * size + x] ?? 0.5;
      // Radial soot streaks blasting outward from the strike point.
      const ray = 0.5 + 0.5 * Math.sin(angle * 11 + n * 5.2) * Math.cos(angle * 7 - f * 4.1);
      const outerLimit = 0.76 + (n - 0.5) * 0.36 + (ray - 0.5) * 0.22;
      const soot = clamp((outerLimit - r) / 0.42, 0, 1);
      const breachRim = Math.exp(-((r - (0.28 + (n - 0.5) * 0.14)) ** 2) / 0.008);
      const breachCore = clamp((0.26 + (n - 0.5) * 0.12 - r) / 0.1, 0, 1);

      // Dark charcoal outer soot, slightly metallic scraped steel rim, near-black breach core.
      const sootTone = 0.07 + 0.07 * f;
      const rimTone = 0.28 + 0.14 * f;
      const coreTone = 0.025;
      const base =
        sootTone * (1 - breachCore) * (1 - breachRim * 0.65) +
        rimTone * breachRim * 0.75 +
        coreTone * breachCore;
      const alpha = clamp(Math.pow(soot, 1.35) * (0.65 + 0.35 * ray) + breachCore * 0.96, 0, 1);
      const o = (y * size + x) * 4;
      data[o] = Math.round(clamp(base * 1.08, 0, 1) * 255);
      data[o + 1] = Math.round(clamp(base * 0.96, 0, 1) * 255);
      data[o + 2] = Math.round(clamp(base * 0.88, 0, 1) * 255);
      data[o + 3] = Math.round(alpha * 255);
    }
  }
  return { data, width: size, height: size };
}
