# Ocean stability in the free camera

- What: mid/far ocean no longer shows longitudinal bands, moiré or patterns that swim with the
  camera. Each Gerstner wave is displaced only where the local grid spacing samples it; the rest
  is shaded per pixel from the same world-anchored spectrum, faded by pixel footprint. A slow
  macro mask breaks the visible repeat of the ripple normal map.
- Why: owner report of artefacts in free-roam camera (bands, tiling, horizon instability).
- Root cause: the camera-following grid stretches cubically (High: 57 m cells at 180 m, 220 m at
  600 m; Low: 77 m cells at 140 m) but waves faded by a fixed distance (λ·10–26 m, swell to
  ~2.3 km), so they were sampled far below Nyquist. Outer vertices are not world-grid aligned, so
  every snap of the grid re-sampled the aliased waves at new points (swimming), and the separable
  layout left axis-aligned fine strips (the bands). Not caused by UVs (already world-space), the
  near/far planes, fog or the free camera itself.
- Where: `src/rendering/oceanGrid.ts` (layout, conservative cell size, `OCEAN_WAVE_LOD`),
  `oceanWaveGlsl.ts` (`oceanGridCellSize`, `OCEAN_RESIDUAL_WAVE_GLSL`; distance fades removed),
  `ocean.ts` (vertex/fragment, `uOceanGrid`, `uPixelAngle`), `ships/scorchWaterline.ts`.
- Verified: `npm run check` (75 files, 629 tests), `npm run build`; dev browser on High: shaders
  compile, free camera at the vsync cap (60 FPS, 16.7 ms). Owner to check flying fast/high,
  360° turns and diving in free roam, and Low quality on a phone.
- Learned: geometry now carries less short chop near the boat (waves under 2 samples per cell were
  already aliased); CPU buoyancy still uses the full spectrum (differences are a few cm).
