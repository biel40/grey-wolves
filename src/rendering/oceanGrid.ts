/**
 * Layout of the camera-following ocean grid and the wave level-of-detail rule that keeps the
 * Gerstner spectrum inside what that grid can sample. Pure maths, mirrored by `OCEAN_GRID_GLSL`.
 */

/** Outer cells stretch as `inner + linear * u + extra * u^p` toward the mesh edge. */
export const OCEAN_GRID_OUTER_EXPONENT = 3.2;

/**
 * Wave level of detail, in samples per wavelength (provisional, tune freely).
 * Geometry keeps a wave at full height while the local grid cell fits `geometryFullSamples`
 * times in its wavelength and drops it by the Nyquist limit `geometryMinSamples`; the fragment
 * shader shades the dropped part per pixel with the same rule against the pixel footprint.
 */
export const OCEAN_WAVE_LOD = Object.freeze({
  geometryFullSamples: 4,
  geometryMinSamples: 2,
  pixelFullSamples: 4,
  pixelMinSamples: 2,
  /** Lowest |view.y| used to stretch the footprint at grazing angles (horizon stability). */
  minGrazingSin: 0.02,
});

export interface OceanGridLayout {
  readonly innerRadiusM: number;
  readonly innerSteps: number;
  readonly outerSteps: number;
  readonly cellSizeM: number;
  readonly linearOuterM: number;
  readonly extraOuterM: number;
}

export function computeOceanGridLayout(
  sizeM: number,
  innerRadiusM: number,
  subdivisions: number,
): OceanGridLayout {
  const halfSubdivs = subdivisions / 2;
  const innerSteps = Math.max(8, Math.round(halfSubdivs * 0.72));
  const outerSteps = Math.max(1, halfSubdivs - innerSteps);
  const cellSizeM = innerRadiusM / innerSteps;
  const linearOuterM = outerSteps * cellSizeM;
  const extraOuterM = Math.max(0, Math.max(0, sizeM * 0.5 - innerRadiusM) - linearOuterM);
  return { innerRadiusM, innerSteps, outerSteps, cellSizeM, linearOuterM, extraOuterM };
}

/** Signed offset (m) of grid line `step` (counted from the centre line) along one axis. */
export function oceanGridAxisOffsetM(layout: OceanGridLayout, step: number): number {
  const a = Math.abs(step);
  if (a <= layout.innerSteps) return step * layout.cellSizeM;
  const u = (a - layout.innerSteps) / layout.outerSteps;
  return (
    Math.sign(step) *
    (layout.innerRadiusM +
      u * layout.linearOuterM +
      layout.extraOuterM * Math.pow(u, OCEAN_GRID_OUTER_EXPONENT))
  );
}

/**
 * Local grid spacing (m) at an offset from the grid centre, conservative: read one cell
 * outward (convex mapping) so it bounds the outer neighbouring cell and stays continuous. The grid is
 * separable, so the coarser axis is the one farther out (Chebyshev distance).
 */
export function oceanGridCellSizeM(layout: OceanGridLayout, dx: number, dz: number): number {
  const c = Math.max(Math.abs(dx), Math.abs(dz));
  return spacingAt(layout, c + spacingAt(layout, c));
}

/**
 * Derivative of the axis mapping at distance `offsetM`. Newton from above converges
 * monotonically because the outer mapping is convex; the GLSL mirror runs the same 3 steps.
 */
function spacingAt(layout: OceanGridLayout, offsetM: number): number {
  const c = offsetM - layout.innerRadiusM;
  if (c <= 0) return layout.cellSizeM;
  const p = OCEAN_GRID_OUTER_EXPONENT;
  const lin = layout.linearOuterM;
  const extra = Math.max(layout.extraOuterM, 1e-4);
  let u = Math.min(1, c / lin, Math.pow(c / extra, 1 / p));
  for (let i = 0; i < 3; i++) {
    const up = Math.pow(u, p - 1);
    u = Math.max(0, u - (lin * u + extra * up * u - c) / (lin + p * extra * up));
  }
  u = Math.min(u, 1);
  return layout.cellSizeM * (1 + ((p * extra) / lin) * Math.pow(u, p - 1));
}

/** Fraction of a wave's height the grid displaces at a given local spacing (0..1). */
export function oceanGeometryWaveWeight(wavelengthM: number, cellSizeM: number): number {
  return smoothstep(
    OCEAN_WAVE_LOD.geometryMinSamples,
    OCEAN_WAVE_LOD.geometryFullSamples,
    wavelengthM / cellSizeM,
  );
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
