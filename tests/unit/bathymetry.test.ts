import { describe, expect, it } from 'vitest';
import {
  BATHYMETRY_PRESETS,
  DEFAULT_BATHYMETRY_CONFIG,
  getSeabedDepthAt,
  sampleSeabedAt,
  type BathymetryConfig,
} from '../../src/simulation/bathymetry.ts';
import {
  buildSeabedChunkBuffers,
  COARSE_EDGE_NONE,
  COARSE_EDGE_POS_X,
  COARSE_EDGE_POS_Z,
} from '../../src/rendering/seabed.ts';

describe('procedural bathymetry', () => {
  it('is strictly deterministic for identical world seeds and varies across seeds', () => {
    const a: BathymetryConfig = { preset: 'continentalShelf', worldSeed: 4242 };
    const b: BathymetryConfig = { preset: 'continentalShelf', worldSeed: 4242 };
    const c: BathymetryConfig = { preset: 'continentalShelf', worldSeed: 9999 };

    const pts: ReadonlyArray<readonly [number, number]> = [
      [0, 0],
      [145, -310],
      [-620, 480],
      [1234.5, -876.25],
    ];
    for (const [x, z] of pts) {
      expect(getSeabedDepthAt(x, z, a)).toBe(getSeabedDepthAt(x, z, b));
    }
    const diffs = pts.filter(
      ([x, z]) => Math.abs(getSeabedDepthAt(x, z, a) - getSeabedDepthAt(x, z, c)) > 0.5,
    );
    expect(diffs.length).toBeGreaterThan(0);
  });

  it('produces variable ocean relief within each preset depth range (no uniform flat plane)', () => {
    for (const presetId of ['shallow', 'continentalShelf', 'deep'] as const) {
      const cfg: BathymetryConfig = { preset: presetId, worldSeed: 194104 };
      const preset = BATHYMETRY_PRESETS[presetId];
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      for (let x = -2400; x <= 2400; x += 240) {
        for (let z = -2400; z <= 2400; z += 240) {
          const d = getSeabedDepthAt(x, z, cfg);
          expect(d).toBeGreaterThanOrEqual(preset.minDepthM - 0.01);
          expect(d).toBeLessThanOrEqual(preset.maxDepthM + 0.01);
          if (d < min) min = d;
          if (d > max) max = d;
        }
      }
      // Significant natural relief exists across plains, slopes, ridges and depressions.
      expect(max - min).toBeGreaterThan(
        presetId === 'shallow' ? 12 : presetId === 'continentalShelf' ? 30 : 120,
      );
    }
  });

  it('produces normalized upward surface normals and valid sand/mud/rock substrate weights', () => {
    const sample = sampleSeabedAt(180, -240, DEFAULT_BATHYMETRY_CONFIG);
    expect(Math.hypot(sample.normalX, sample.normalY, sample.normalZ)).toBeCloseTo(1, 6);
    expect(sample.normalY).toBeGreaterThan(0);
    expect(sample.rockiness + sample.sandiness + sample.muddiness).toBeCloseTo(1, 6);
    expect(sample.softness).toBeCloseTo(1 - sample.rockiness, 6);
  });

  it('default North Atlantic training origin sits in deep water (> 240 m) for pressure testing', () => {
    const d0 = getSeabedDepthAt(0, 0, DEFAULT_BATHYMETRY_CONFIG);
    expect(d0).toBeGreaterThan(240);
  });
});

describe('seamless seabed terrain chunk boundaries', () => {
  const cfg: BathymetryConfig = { preset: 'continentalShelf', worldSeed: 194104 };
  const size = 160;

  it('same-LOD neighboring chunks match vertex heights and normals identically along shared edges', () => {
    const sub = 16;
    const n = sub + 1;
    const left = buildSeabedChunkBuffers(0, 0, size, sub, cfg, COARSE_EDGE_NONE);
    const right = buildSeabedChunkBuffers(1, 0, size, sub, cfg, COARSE_EDGE_NONE);
    const top = buildSeabedChunkBuffers(0, 1, size, sub, cfg, COARSE_EDGE_NONE);

    // +X edge of (0,0) must match -X edge of (1,0) vertex-for-vertex.
    for (let j = 0; j < n; j++) {
      const a = (j * n + sub) * 3;
      const b = (j * n + 0) * 3;
      expect(left.positions[a + 1]).toBeCloseTo(right.positions[b + 1]!, 6);
      expect(left.normals[a]).toBeCloseTo(right.normals[b]!, 6);
      expect(left.normals[a + 1]).toBeCloseTo(right.normals[b + 1]!, 6);
      expect(left.normals[a + 2]).toBeCloseTo(right.normals[b + 2]!, 6);
    }

    // +Z edge of (0,0) must match -Z edge of (0,1) vertex-for-vertex.
    for (let i = 0; i < n; i++) {
      const a = (sub * n + i) * 3;
      const b = i * 3;
      expect(left.positions[a + 1]).toBeCloseTo(top.positions[b + 1]!, 6);
      expect(left.normals[a]).toBeCloseTo(top.normals[b]!, 6);
      expect(left.normals[a + 1]).toBeCloseTo(top.normals[b + 1]!, 6);
      expect(left.normals[a + 2]).toBeCloseTo(top.normals[b + 2]!, 6);
    }
  });

  it('2:1 mixed-LOD chunks stitch odd border vertices to eliminate T-junction gaps', () => {
    const fineSub = 16;
    const coarseSub = 8;
    const fineN = fineSub + 1;
    const coarseN = coarseSub + 1;

    const fine = buildSeabedChunkBuffers(
      0,
      0,
      size,
      fineSub,
      cfg,
      COARSE_EDGE_POS_X | COARSE_EDGE_POS_Z,
    );
    const coarseRight = buildSeabedChunkBuffers(1, 0, size, coarseSub, cfg, COARSE_EDGE_NONE);
    const coarseTop = buildSeabedChunkBuffers(0, 1, size, coarseSub, cfg, COARSE_EDGE_NONE);

    // Even vertices match coarse edge exactly; odd vertices sit at exact midpoint of coarse segment.
    for (let j = 0; j <= coarseSub; j++) {
      const fyEven = fine.positions[(j * 2 * fineN + fineSub) * 3 + 1]!;
      const cy = coarseRight.positions[(j * coarseN + 0) * 3 + 1]!;
      expect(fyEven).toBeCloseTo(cy, 6);
    }
    for (let j = 0; j < coarseSub; j++) {
      const fyOdd = fine.positions[((j * 2 + 1) * fineN + fineSub) * 3 + 1]!;
      const cy = coarseRight.positions[(j * coarseN + 0) * 3 + 1]!;
      const cyNext = coarseRight.positions[((j + 1) * coarseN + 0) * 3 + 1]!;
      expect(fyOdd).toBeCloseTo((cy + cyNext) * 0.5, 4);
    }

    for (let i = 0; i <= coarseSub; i++) {
      const fyEven = fine.positions[(fineSub * fineN + i * 2) * 3 + 1]!;
      const cy = coarseTop.positions[i * 3 + 1]!;
      expect(fyEven).toBeCloseTo(cy, 5);
    }
    for (let i = 0; i < coarseSub; i++) {
      const fyOdd = fine.positions[(fineSub * fineN + i * 2 + 1) * 3 + 1]!;
      const cy = coarseTop.positions[i * 3 + 1]!;
      const cyNext = coarseTop.positions[(i + 1) * 3 + 1]!;
      expect(fyOdd).toBeCloseTo((cy + cyNext) * 0.5, 4);
    }
  });
});
