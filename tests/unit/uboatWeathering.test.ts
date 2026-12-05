import { describe, expect, it } from 'vitest';
import { ATLAS, type AtlasRegion } from '../../src/rendering/uboat/atlas.ts';
import { generateUboatTextures, type TextureSet } from '../../src/rendering/uboat/uboatTextures.ts';
import {
  DEFAULT_HULL_WETNESS_CONFIG,
  splashBandM,
} from '../../src/rendering/uboat/hullWetnessPlugin.ts';
import { hullHalfWidth } from '../../src/rendering/uboat/typeVIIC.ts';

// 1024 px: the smallest atlas that resolves chips and slot lips (medium quality).
const SIZE = 1024;
const tex = generateUboatTextures(SIZE, false);

/** Fraction of texels in rows [b0, b1) of a region whose weathering mask exceeds `threshold`. */
function coverage(set: TextureSet, r: AtlasRegion, b0: number, b1: number, threshold: number) {
  const { size, orm } = set;
  const x0 = Math.ceil(r.u0 * size);
  const x1 = Math.floor(r.u1 * size);
  const y0 = Math.ceil((r.v0 + (r.v1 - r.v0) * b0) * size);
  const y1 = Math.floor((r.v0 + (r.v1 - r.v0) * b1) * size);
  let hit = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      total++;
      if (orm[(y * size + x) * 4 + 3]! > threshold * 255) hit++;
    }
  }
  return hit / total;
}

describe('Type VIIC hull weathering', () => {
  it('keeps 90-95 % of the topside paint intact with visible, localized wear', () => {
    // Topside girth of each hull band (saddle-tank tops, drainage area and casing sides).
    for (const r of [ATLAS.hullPort, ATLAS.hullStarboard]) {
      const worn = coverage(tex.paint, r, 0.55, 0.8, 0.1);
      expect(worn).toBeGreaterThan(0.025);
      expect(worn).toBeLessThan(0.1);
    }
    const towerWorn = coverage(tex.paint, ATLAS.tower, 0, 1, 0.1);
    expect(towerWorn).toBeGreaterThan(0.03);
    expect(towerWorn).toBeLessThan(0.1);
  });

  it('stores a porous-surface mask only where the paint is weathered', () => {
    // Generic paint swatch: mostly intact paint, mask near zero.
    expect(coverage(tex.paint, ATLAS.genericPaint, 0, 1, 0.5)).toBeLessThan(0.1);
    // Deck timber is uniformly porous; fittings palette has no mask.
    expect(tex.wood.orm[3]).toBeGreaterThan(100);
    expect(tex.palette.orm[3]).toBe(0);
  });

  it('never makes rust or salt metallic (they must not shine like polished steel)', () => {
    const { size, orm } = tex.paint;
    let rustyMetal = 0;
    for (let i = 0; i < size * size; i++) {
      const mask = orm[i * 4 + 3]!;
      const rough = orm[i * 4 + 1]!;
      const metal = orm[i * 4 + 2]!;
      // Heavily weathered texels that are matte (rust, salt) carry no metalness.
      if (mask > 230 && rough > 210 && metal > 40) rustyMetal++;
    }
    expect(rustyMetal).toBe(0);
  });

  it('gives the hull a fuller section amidships for the same 6.2 m beam', () => {
    // Area of the half section at z = 0 (keel to deck), integrated numerically.
    let area = 0;
    for (let y = -4.74; y < 1.15; y += 0.01) area += hullHalfWidth(0, y) * 0.01;
    // The previous lines (elliptical saddle bean, upper fullness 2.1) enclosed 27.52 m².
    expect(area * 2).toBeGreaterThan(27.75);
  });
});

describe('Type VIIC hull wet film', () => {
  it('soaks a band above the waves that climbs with speed and stays bounded', () => {
    const cfg = DEFAULT_HULL_WETNESS_CONFIG;
    expect(splashBandM(0)).toBeCloseTo(cfg.splashBandM, 6);
    expect(splashBandM(6)).toBeGreaterThan(splashBandM(2));
    expect(splashBandM(-4)).toBeCloseTo(splashBandM(4), 6);
    expect(splashBandM(100)).toBe(cfg.maxSplashBandM);
    // Under the deck at full speed (about 17.7 kn): the deck edge sits 1.15 m above the sea.
    expect(splashBandM(9.1)).toBeLessThan(1.15);
  });

  it('darkens porous surfaces more than paint and keeps them duller when wet', () => {
    const cfg = DEFAULT_HULL_WETNESS_CONFIG;
    expect(cfg.porousDarken).toBeLessThan(cfg.paintDarken);
    expect(cfg.paintDarken).toBeLessThan(1);
    expect(cfg.porousRoughness).toBeGreaterThan(cfg.paintRoughness);
    expect(cfg.porousRoughness).toBeLessThanOrEqual(1);
  });
});
