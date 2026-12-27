import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import type { Scene } from '@babylonjs/core/scene';
import { type TextureData } from './naval/navalTextures.ts';
import { createRng, generateTileableHeightField } from './proceduralTextures.ts';
import { clamp } from '../simulation/math.ts';

export function atlasToTexture(name: string, atlas: TextureData, scene: Scene): RawTexture {
  const tex = RawTexture.CreateRGBATexture(
    atlas.data,
    atlas.width,
    atlas.height,
    scene,
    true,
    false,
    Texture.TRILINEAR_SAMPLINGMODE,
  );
  tex.name = name;
  tex.hasAlpha = true;
  tex.wrapU = Texture.CLAMP_ADDRESSMODE;
  tex.wrapV = Texture.CLAMP_ADDRESSMODE;
  return tex;
}

/**
 * 4x4 procedural RGBA8 atlas (16 distinct organic cells) of irregular underwater bubble clusters,
 * micro-bubble wisps and refracting single air pockets. Strictly zero alpha near cell borders
 * to eliminate any visible square particle silhouettes or atlas bleed.
 */
export function createUnderwaterBubbleClusterAtlas(cellSize: number, seed: number): TextureData {
  const grid = 4;
  const size = cellSize * grid;
  const data = new Uint8Array(size * size * 4);
  const rng = createRng(seed);

  for (let cell = 0; cell < grid * grid; cell++) {
    const ox = (cell % grid) * cellSize;
    const oy = Math.floor(cell / grid) * cellSize;
    const noise = generateTileableHeightField(cellSize, seed + cell * 131, 3, 5);

    // Vary cluster archetypes across the 16 cells: single crisp bubbles, tight trios, irregular
    // 5-9 bubble clusters and faint aerated micro-bubble wisps.
    const count = cell < 3 ? 1 : cell < 7 ? 3 + (cell % 3) : 6 + (cell % 5);
    const bubbles: Array<{ x: number; y: number; r: number; soft: number }> = [];
    for (let i = 0; i < count; i++) {
      if (count === 1) {
        bubbles.push({
          x: (rng() - 0.5) * 0.14,
          y: (rng() - 0.5) * 0.14,
          r: 0.54 + rng() * 0.16,
          soft: 0.025,
        });
      } else {
        const angle = rng() * Math.PI * 2;
        const dist = Math.pow(rng(), 0.75) * 0.56;
        const r = i === 0 ? 0.24 + rng() * 0.14 : 0.09 + Math.pow(rng(), 1.4) * 0.18;
        bubbles.push({
          x: Math.cos(angle) * dist * (0.85 - r * 0.5),
          y: Math.sin(angle) * dist * (0.85 - r * 0.5),
          r,
          soft: 0.03 + rng() * 0.02,
        });
      }
    }

    for (let y = 0; y < cellSize; y++) {
      for (let x = 0; x < cellSize; x++) {
        const u = ((x + 0.5) / cellSize) * 2 - 1;
        const v = ((y + 0.5) / cellSize) * 2 - 1;
        const radialMask = clamp((0.88 - Math.hypot(u, v)) / 0.16, 0, 1);
        const n = noise[y * cellSize + x] ?? 0.5;
        let alpha = 0;
        let lum = 0.85;

        if (radialMask > 0) {
          for (let b = 0; b < bubbles.length; b++) {
            const bub = bubbles[b]!;
            const dx = u - bub.x;
            const dy = v - bub.y;
            const d = Math.hypot(dx, dy) / bub.r;
            if (d >= 1.15) continue;
            // Smooth refractive bubble rim + soft watery interior + upper-left specular crescent.
            const rim = Math.exp(-((d - 0.82) ** 2) / bub.soft);
            const core = d < 1 ? (1 - d * d) * 0.18 : 0;
            const gx = dx / bub.r + 0.32;
            const gy = dy / bub.r + 0.34;
            const glint = Math.exp(-(gx * gx + gy * gy) / 0.045);
            const a = clamp(rim * 0.78 + glint * 0.65 + core, 0, 1);
            if (a > alpha) {
              alpha = a;
              lum = clamp(0.76 + glint * 0.24 + rim * 0.12 - dy * 0.15, 0.55, 1);
            }
          }
          // Subtle connecting aerated fizz mist inside multi-bubble clusters.
          if (count >= 5) {
            const mistR = Math.hypot(u, v);
            const mist = clamp((0.68 - mistR) / 0.45, 0, 1);
            const fizz = mist * mist * n * 0.22;
            alpha = Math.max(alpha, fizz);
          }
          alpha *= radialMask;
        }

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
