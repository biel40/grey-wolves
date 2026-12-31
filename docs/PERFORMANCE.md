# Performance

**Targets (not results):** 60 FPS on PC, ≥30 FPS stable on modest phones.

## Budget

- Pixel ratio capped by graphics quality profile (`1.0` low / `1.25` medium / `1.5` high in
  `src/rendering/quality.ts`, applied by `src/rendering/engine.ts`).
- U-boat uses 4 distance-switched LODs (~69k / 23k / 7k / 2.9k triangles) across 3 PBR materials
  (3 static draw calls; LOD0 also mounts separate pivoted meshes for animated fittings, plus 3
  tiny emissive nav lights enabled only at overcast/sunset/night).
- High-res U-boat PBR textures (512 / 1024 / 2048 px) are generated in a Web Worker and cached on
  the main thread; a 256 px initial set renders immediately so startup never stalls the main thread.
- Intact destroyers use four static meshes per detail level. The G class has 15,800 / 4,484 / 1,648
  static triangles and the Tribal 17,526 / 4,898 / 1,812. Guns, screws and rudder are additional.
  Identical mountings and screws use instances within each ship. See the
  [desktop comparison](changes/2026-12-26-destroyer-models.md) for whole-scene draw calls.
- Displaced ocean is 1 draw call (`ShaderMaterial` on a non-uniform grid: 48 / 80 / 112 subdivisions
  per side). Sky dome is 1 draw call. Bow foam and curved stern wake add at most 2 draw calls when
  moving on the surface (disabled on `low` quality or when submerged).
- No real-time shadow maps or GPU particle systems; allocation-free per-frame render and wave paths.
- The ocean refraction pass (medium and high) redraws what is in view. Fill its list through
  `collectRefractionMeshes`: `push` on a Babylon render list re-lights every material in the scene.
- Wolfpack draws distant ships as instances of one mesh per silhouette and builds at most one full
  hull per frame. Destroyer paint is baked while the mission loads.
- Naval effects: pooled CPU particle systems with fixed capacities (`NAVAL_FX_CONFIG.capacity`:
  8 core `naval*` systems + `shipFireEmbers`, plus idle-stopped `ImpactEffects` systems), emission
  scaled by `navalFxScale`, optical-magnification-aware distance LOD and off-frustum dampening; at
  most 6 concurrent explosions (oldest recycled). Water columns + surface shock-vapor skirts share
  1 thin-instanced draw call (`WaterPlumes`); foam, ripples and up to 4 burning-ship fire
  reflections (`uNavalFire[4]`) cost no extra draw call inside the ocean shader; strictly 2
  prewarmed dynamic point lights (`navalFlash` + `shipFireLight`) stay enabled at intensity 0 so
  lit materials (`maxSimultaneousLights = 4`) never recompile mid-battle. The debug overlay shows
  live explosions/particles.

## How to measure

Open the app with `?debug` (or press `` ` ``) in a **visible** window — hidden or background tabs
throttle rAF and give meaningless numbers. Test `?quality=high`, `?quality=medium` and
`?quality=low`. Record: hardware, browser, resolution, DPR, FPS, frame time avg/max, meshes,
dropped ticks, GPU string.

## Measurements

| Date       | Hardware / browser                                                                                               | Resolution × DPR       | FPS                            | Frame avg / max                                                                                       | Notes                                                                                                                                                                                                                                 |
| ---------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| —          | Not measured yet                                                                                                 |                        |                                |                                                                                                       | Needs visible browser check (Chrome remote debugging was unavailable during integration)                                                                                                                                              |
| 2026-11-29 | Old HUD, hidden in-app pane (~1 FPS)                                                                             | 800×450                | —                              | —                                                                                                     | 155 UI nodes; 3.1 DOM mutations per (throttled) frame while turning, accelerating and diving                                                                                                                                          |
| 2026-11-29 | Naval HUD, NullEngine + happy-dom, 600 frames                                                                    | —                      | —                              | 0.34 ms per full frame (sim + render + HUD)                                                           | 611 UI nodes (lazy station panels excluded); 1.0 DOM mutation per frame in the same manoeuvre. Real FPS still needs a visible browser                                                                                                 |
| 2026-12-03 | Navigation overhaul, NullEngine + happy-dom                                                                      | —                      | —                              | 0.34–0.43 ms per full frame at 30/60/120                                                              | Route + dive manoeuvre; simulation tick 24 µs. Sampled churn ~71 KiB/frame, mostly Babylon mesh/material evaluation; navigation code allocates no per-frame objects (engine mix now reused). Real FPS still needs a visible browser   |
| 2026-12-15 | Naval destruction overhaul (5 damaged ships + 3 simultaneous torpedo blasts), NullEngine + happy-dom, 240 frames | —                      | —                              | BEFORE: 1.033 / 3.739 ms · AFTER: 0.973 / 3.174 ms                                                    | 3 merchants + 2 destroyers burning + 3 blasts (`tests/integration/navalDestructionOverhaul.test.ts`); `totalMeshes=317`, `lights=2` (capped), 0 leaks on dispose. Real WebGL FPS & GPU fill-rate still need visible browser profiling |
| 2026-12-26 | Wolfpack, 50 ships, headless Brave, Radeon RX 9070 XT, high, periscope zoomed in inside the convoy               | 1450×810 × 1           | BEFORE: 29 · AFTER: 60 (vsync) | BEFORE: 34 / 517 ms · AFTER: 6 / 78 ms (CPU per frame / worst frame after zooming)                    | Same camera, without HUD. Draw calls 555 → 77. With merchants filling the view: 6.4 ms and 144 draws. Low quality: about 2 ms before and after. Loading takes one 0.7–0.8 s frame                                                     |
| 2026-12-27 | Hull collisions, simulation only, Node on the development PC                                                     | —                      | —                              | 10 µs per tick with the 50-ship Wolfpack convoy; 2 ms with 50 ships packed hull to hull (77 contacts) | Whole convoy tick 0.54 ms. The browser and phones were not profiled for this change                                                                                                                                                   |
| 2026-12-31 | Four allied boats within 400 m of the camera, in-app browser, Radeon RX 9070 XT, medium                          | 1068×1287 (scale 0.80) | 60 (vsync)                     | 16.9 / 18.4 ms (median / p95)                                                                         | 129 active meshes. The free patrol with one boat gave 16.7 / 17.3 ms and 60 meshes. Capped by vsync, so the GPU margin is unknown. Phones were not measured                                                                           |
| 2026-12-31 | Allied boats, simulation only, Node on the development PC                                                        | —                      | —                              | 0.78 ms per tick with the pack, 0.63 ms without                                                       | Average over 20 simulated minutes of the 50-ship battle                                                                                                                                                                               |
