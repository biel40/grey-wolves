import { describe, expect, it } from 'vitest';
import { DEFAULT_OCEAN_OPTIONS } from '../../src/rendering/ocean.ts';
import {
  computeOceanGridLayout,
  OCEAN_GRID_OUTER_EXPONENT,
  OCEAN_WAVE_LOD,
  oceanGeometryWaveWeight,
  oceanGridAxisOffsetM,
  oceanGridCellSizeM,
} from '../../src/rendering/oceanGrid.ts';
import { OCEAN_RESIDUAL_WAVE_GLSL, OCEAN_WAVE_GLSL } from '../../src/rendering/oceanWaveGlsl.ts';
import { QUALITY_PROFILES } from '../../src/rendering/quality.ts';
import { DEFAULT_WAVE_COMPONENTS } from '../../src/rendering/waves.ts';

const { sizeM, innerRadiusM } = DEFAULT_OCEAN_OPTIONS;
const PROFILES = Object.values(QUALITY_PROFILES);

describe('ocean grid layout', () => {
  it('spans the mesh edge with a uniform inner zone on every quality', () => {
    for (const profile of PROFILES) {
      const layout = computeOceanGridLayout(sizeM, innerRadiusM, profile.oceanSubdivisions);
      const half = profile.oceanSubdivisions / 2;
      expect(oceanGridAxisOffsetM(layout, half)).toBeCloseTo(sizeM / 2, 6);
      expect(oceanGridAxisOffsetM(layout, -half)).toBeCloseTo(-sizeM / 2, 6);
      expect(oceanGridAxisOffsetM(layout, layout.innerSteps)).toBeCloseTo(innerRadiusM, 9);
      expect(oceanGridAxisOffsetM(layout, 3)).toBeCloseTo(3 * layout.cellSizeM, 9);
    }
  });

  it('bounds the real outer spacing at every grid line without over-coarsening', () => {
    for (const profile of PROFILES) {
      const layout = computeOceanGridLayout(sizeM, innerRadiusM, profile.oceanSubdivisions);
      for (let step = 0; step < profile.oceanSubdivisions / 2; step++) {
        const a = oceanGridAxisOffsetM(layout, step);
        const outerSpacing = oceanGridAxisOffsetM(layout, step + 1) - a;
        const ratio = oceanGridCellSizeM(layout, a, 0) / outerSpacing;
        expect(ratio).toBeGreaterThan(0.95);
        expect(ratio).toBeLessThan(2.5);
      }
    }
  });

  it('varies continuously and monotonically with distance (no LOD rings)', () => {
    const layout = computeOceanGridLayout(
      sizeM,
      innerRadiusM,
      QUALITY_PROFILES.high.oceanSubdivisions,
    );
    let previous = oceanGridCellSizeM(layout, 0, 0);
    for (let d = 0.25; d <= sizeM / 2; d += 0.25) {
      const cell = oceanGridCellSizeM(layout, d, 0);
      expect(cell).toBeGreaterThanOrEqual(previous);
      // Lipschitz-bounded: a quarter-metre step never jumps the spacing (no visible ring).
      expect(cell - previous).toBeLessThan(1);
      previous = cell;
    }
  });

  it('uses the coarser axis, so the separable grid never leaves axis-aligned fine strips', () => {
    const layout = computeOceanGridLayout(
      sizeM,
      innerRadiusM,
      QUALITY_PROFILES.high.oceanSubdivisions,
    );
    expect(oceanGridCellSizeM(layout, 2000, 5)).toBe(oceanGridCellSizeM(layout, 2000, 1500));
    expect(oceanGridCellSizeM(layout, -5, 2000)).toBe(oceanGridCellSizeM(layout, 2000, 0));
    expect(oceanGridCellSizeM(layout, 10, -10)).toBe(layout.cellSizeM);
  });
});

describe('ocean wave level of detail', () => {
  it('never displaces a wave the local grid samples below the Nyquist limit', () => {
    const aliased: string[] = [];
    for (const profile of PROFILES) {
      const layout = computeOceanGridLayout(sizeM, innerRadiusM, profile.oceanSubdivisions);
      for (let step = 0; step < profile.oceanSubdivisions / 2; step++) {
        const offset = oceanGridAxisOffsetM(layout, step);
        // Worst real spacing touching this grid line (the outer neighbour).
        const spacing = oceanGridAxisOffsetM(layout, step + 1) - offset;
        const cell = oceanGridCellSizeM(layout, offset, 0);
        for (const wave of DEFAULT_WAVE_COMPONENTS) {
          const samples = wave.wavelengthM / spacing;
          const displaced = oceanGeometryWaveWeight(wave.wavelengthM, cell) > 0;
          if (displaced && samples <= OCEAN_WAVE_LOD.geometryMinSamples * 0.95) {
            aliased.push(`${profile.id} line ${step}: ${wave.wavelengthM} m`);
          }
        }
      }
    }
    expect(aliased).toEqual([]);
  });

  it('keeps well-sampled waves at full height and fades smoothly in between', () => {
    expect(oceanGeometryWaveWeight(88, 3)).toBe(1);
    expect(oceanGeometryWaveWeight(4.1, 3)).toBe(0);
    const mid = oceanGeometryWaveWeight(9, 3);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
  });

  it('keeps the primary swell geometric around the boat on every quality', () => {
    const swell = Math.max(...DEFAULT_WAVE_COMPONENTS.map((wave) => wave.wavelengthM));
    for (const profile of PROFILES) {
      const layout = computeOceanGridLayout(sizeM, innerRadiusM, profile.oceanSubdivisions);
      expect(oceanGeometryWaveWeight(swell, oceanGridCellSizeM(layout, 60, 60))).toBe(1);
    }
  });

  it('mirrors the grid maths and thresholds in the shared GLSL', () => {
    expect(OCEAN_WAVE_GLSL).toContain(`const float p = ${OCEAN_GRID_OUTER_EXPONENT}`);
    expect(OCEAN_WAVE_GLSL).toContain('oceanGridCellSize(vec2 offsetXZ)');
    expect(OCEAN_WAVE_GLSL).not.toContain('radialDistance');
    expect(OCEAN_RESIDUAL_WAVE_GLSL).toContain('freq.w / footprint');
  });

  it('takes the whitecap height from every wave, whatever the grid displaces', () => {
    const height = OCEAN_RESIDUAL_WAVE_GLSL.indexOf('height +=');
    expect(height).toBeGreaterThan(-1);
    expect(height).toBeLessThan(OCEAN_RESIDUAL_WAVE_GLSL.indexOf('oceanGeometryWaveWeight'));
  });
});
